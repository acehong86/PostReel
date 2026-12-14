use anyhow::Result;
use axum::{
    extract::{DefaultBodyLimit, Multipart, State},
    http::StatusCode,
    response::{Html, IntoResponse, Json},
    routing::{get, post},
    Router,
};
use base64::{engine::general_purpose::STANDARD as BASE64, Engine as _};
use chrono::Utc;
use qrcode::{render::svg, QrCode};
use serde::{Deserialize, Serialize};
use std::sync::{Arc, Mutex};
use tauri::{AppHandle, Emitter};
use tokio::net::TcpListener;
use uuid::Uuid;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RelayPhoto {
    pub name: String,
    pub mime_type: String,
    pub base64: String,
    pub data_url: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RelayPayload {
    pub id: String,
    pub topic: String,
    pub memo: String,
    pub industry: String,
    pub category: String,
    pub photos: Vec<RelayPhoto>,
    pub received_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RelayServerInfo {
    pub running: bool,
    pub url: String,
    pub qr_svg: String,
}

#[derive(Clone)]
struct RelayRouterState {
    app: AppHandle,
    queue: Arc<Mutex<Vec<RelayPayload>>>,
}

pub struct RelayManager {
    pub info: Mutex<Option<RelayServerInfo>>,
    pub queue: Arc<Mutex<Vec<RelayPayload>>>,
}

impl Default for RelayManager {
    fn default() -> Self {
        Self {
            info: Mutex::new(None),
            queue: Arc::new(Mutex::new(Vec::new())),
        }
    }
}

pub async fn start_or_get_relay(app: AppHandle, manager: &RelayManager) -> Result<RelayServerInfo> {
    if let Ok(guard) = manager.info.lock() {
        if let Some(info) = guard.as_ref() {
            return Ok(info.clone());
        }
    }

    let listener = TcpListener::bind("0.0.0.0:0").await?;
    let port = listener.local_addr()?.port();
    let local_ip = local_ip_address::local_ip()
        .map(|ip| ip.to_string())
        .unwrap_or_else(|_| "127.0.0.1".to_string());
    let url = format!("http://{}:{}", local_ip, port);

    let code = QrCode::new(url.as_bytes())?;
    let qr_svg = code
        .render::<svg::Color>()
        .min_dimensions(200, 200)
        .dark_color(svg::Color("#161A1F"))
        .light_color(svg::Color("#FFFFFF"))
        .build();

    let info = RelayServerInfo {
        running: true,
        url,
        qr_svg,
    };

    if let Ok(mut guard) = manager.info.lock() {
        *guard = Some(info.clone());
    }

    let state = RelayRouterState {
        app,
        queue: manager.queue.clone(),
    };

    let router = Router::new()
        .route("/", get(mobile_page))
        .route("/api/relay", post(handle_relay_upload))
        .layer(DefaultBodyLimit::max(80 * 1024 * 1024))
        .with_state(state);

    tokio::spawn(async move {
        let _ = axum::serve(listener, router).await;
    });

    Ok(info)
}

async fn mobile_page() -> Html<&'static str> {
    Html(MOBILE_RELAY_HTML)
}

async fn handle_relay_upload(
    State(state): State<RelayRouterState>,
    mut multipart: Multipart,
) -> impl IntoResponse {
    let mut topic = String::new();
    let mut memo = String::new();
    let mut industry = String::new();
    let mut category = String::new();
    let mut photos: Vec<RelayPhoto> = Vec::new();

    while let Ok(Some(field)) = multipart.next_field().await {
        let name = field.name().unwrap_or("").to_string();
        if name == "photos" {
            let filename = field.file_name().unwrap_or("photo.jpg").to_string();
            let content_type = field
                .content_type()
                .unwrap_or("image/jpeg")
                .to_string();
            if let Ok(bytes) = field.bytes().await {
                if !bytes.is_empty() {
                    let b64 = BASE64.encode(&bytes);
                    let data_url = format!("data:{};base64,{}", content_type, b64);
                    photos.push(RelayPhoto {
                        name: filename,
                        mime_type: content_type,
                        base64: b64,
                        data_url,
                    });
                }
            }
        } else if let Ok(text) = field.text().await {
            match name.as_str() {
                "topic" => topic = text.trim().to_string(),
                "memo" => memo = text.trim().to_string(),
                "industry" => industry = text.trim().to_string(),
                "category" => category = text.trim().to_string(),
                _ => {}
            }
        }
    }

    if topic.is_empty() && memo.is_empty() && photos.is_empty() {
        return (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({ "ok": false, "error": "사진 또는 내용을 하나 이상 입력해 주세요." })),
        );
    }

    let payload = RelayPayload {
        id: Uuid::new_v4().to_string(),
        topic,
        memo,
        industry,
        category,
        photos,
        received_at: Utc::now().to_rfc3339(),
    };

    if let Ok(mut q) = state.queue.lock() {
        q.insert(0, payload.clone());
        if q.len() > 20 {
            q.truncate(20);
        }
    }

    let _ = state.app.emit("relay-received", &payload);

    (
        StatusCode::OK,
        Json(serde_json::json!({ "ok": true, "id": payload.id, "photoCount": payload.photos.len() })),
    )
}

const MOBILE_RELAY_HTML: &str = r#"<!doctype html>
<html lang="ko">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=1" />
  <title>PostReel 모바일 → PC 전송</title>
  <style>
    * { box-sizing: border-box; }
    body { margin: 0; font-family: -apple-system, BlinkMacSystemFont, "Apple SD Gothic Neo", "Malgun Gothic", sans-serif; background: #F5F6F8; color: #161A1F; }
    .wrap { max-width: 520px; margin: 0 auto; padding: 20px 16px 40px; }
    h1 { font-size: 20px; margin: 0 0 6px; letter-spacing: -0.02em; }
    p.sub { margin: 0 0 18px; font-size: 13px; color: #5B6470; }
    .card { background: #FFF; border: 1px solid #E3E7ED; border-radius: 14px; padding: 16px; display: flex; flex-direction: column; gap: 14px; }
    label { font-size: 13px; font-weight: 600; color: #2B333E; display: block; margin-bottom: 6px; }
    input[type=text], textarea, select { width: 100%; border: 1px solid #D3DAE3; border-radius: 10px; padding: 11px 12px; font-size: 15px; font-family: inherit; background: #FFF; }
    textarea { min-height: 110px; resize: vertical; }
    .file-btn { display: block; text-align: center; padding: 14px; border: 1.5px dashed #B5C0CE; border-radius: 10px; background: #FAFBFC; font-weight: 600; color: #24303F; cursor: pointer; }
    #preview { display: grid; grid-template-columns: repeat(4, 1fr); gap: 6px; }
    #preview img { width: 100%; aspect-ratio: 1; object-fit: cover; border-radius: 8px; border: 1px solid #E3E7ED; }
    button.send { width: 100%; padding: 14px; border: 0; border-radius: 10px; background: #161A1F; color: #FFF; font-size: 15px; font-weight: 700; cursor: pointer; }
    button.send:disabled { opacity: 0.5; }
    #status { font-size: 13px; text-align: center; min-height: 20px; color: #1E6B45; font-weight: 600; }
  </style>
</head>
<body>
  <div class="wrap">
    <h1>PostReel 모바일 전송</h1>
    <p class="sub">스마트폰 사진과 메모를 PC의 PostReel 스튜디오로 바로 보냅니다.</p>
    <div class="card">
      <div>
        <label>사진 선택 (여러 장 가능)</label>
        <label class="file-btn" for="photos">사진첩에서 선택하기</label>
        <input id="photos" type="file" accept="image/*" multiple style="display:none" />
      </div>
      <div id="preview"></div>
      <div>
        <label for="topic">포스팅 핵심 주제</label>
        <input id="topic" type="text" placeholder="예: 성수동 신상 카페 내돈내산 후기" />
      </div>
      <div>
        <label for="memo">강조 포인트 · 메모</label>
        <textarea id="memo" placeholder="가격, 특징, 위치, 꼭 들어가야 할 포인트를 적어 주세요."></textarea>
      </div>
      <button class="send" id="btnSend" type="button">PC 스튜디오로 보내기</button>
      <div id="status"></div>
    </div>
  </div>
  <script>
    const input = document.getElementById('photos');
    const preview = document.getElementById('preview');
    const status = document.getElementById('status');
    const btn = document.getElementById('btnSend');
    let selectedFiles = [];

    input.addEventListener('change', () => {
      selectedFiles = Array.from(input.files || []);
      preview.innerHTML = '';
      selectedFiles.forEach(f => {
        const img = document.createElement('img');
        img.src = URL.createObjectURL(f);
        preview.appendChild(img);
      });
    });

    btn.addEventListener('click', async () => {
      btn.disabled = true;
      status.style.color = '#3A4656';
      status.textContent = 'PC로 전송하는 중...';
      try {
        const fd = new FormData();
        fd.append('topic', document.getElementById('topic').value);
        fd.append('memo', document.getElementById('memo').value);
        selectedFiles.forEach(f => fd.append('photos', f, f.name));
        const res = await fetch('/api/relay', { method: 'POST', body: fd });
        const data = await res.json();
        if (!res.ok || !data.ok) throw new Error(data.error || '전송 실패');
        status.style.color = '#1E6B45';
        status.textContent = `전송 완료! (사진 ${data.photoCount}장) PC 화면을 확인하세요.`;
        selectedFiles = [];
        input.value = '';
        preview.innerHTML = '';
        document.getElementById('topic').value = '';
        document.getElementById('memo').value = '';
      } catch (e) {
        status.style.color = '#B42318';
        status.textContent = '오류: ' + (e.message || e);
      } finally {
        btn.disabled = false;
      }
    });
  </script>
</body>
</html>
"#;
