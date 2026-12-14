use anyhow::{anyhow, Result};
use chromiumoxide::cdp::browser_protocol::input::{
    DispatchKeyEventParams, DispatchKeyEventType, InsertTextParams,
};
use chromiumoxide::Page;
use std::time::Duration;
use tauri::{AppHandle, Emitter};
use tokio::time::sleep;

use super::chrome::{
    backup_cookies, launch_chrome, profile_dir_for, restore_cookies, LoginCheckResult,
    PublishController, PublishResult, PublishTask,
};

const TISTORY_COOKIE_FILE: &str = ".tistory_cookies.json";
const TISTORY_DOMAINS: &[&str] = &["tistory.com", "kakao.com"];

fn emit_log(app: &AppHandle, msg: impl Into<String>) {
    let text = msg.into();
    let _ = app.emit("publish-log", &text);
}

pub fn extract_tistory_blog_name(input: &str) -> String {
    let raw = input.trim();
    if raw.is_empty() {
        return String::new();
    }
    let host = if raw.starts_with("http://") || raw.starts_with("https://") {
        url::Url::parse(raw)
            .ok()
            .and_then(|u| u.host_str().map(|s| s.to_string()))
            .unwrap_or_else(|| raw.to_string())
    } else {
        raw.split('/').next().unwrap_or(raw).to_string()
    }
    .to_lowercase();

    host.strip_suffix(".tistory.com")
        .unwrap_or(&host)
        .trim()
        .to_string()
}

async fn fetch_my_tistory_blogs_in_place(page: &Page) -> (bool, Vec<String>) {
    let res = page
        .evaluate(
            r#"(async () => {
                try {
                    const r = await fetch('https://www.tistory.com/legacy/member/blog/api/myBlogs', { credentials: 'include' });
                    const ct = r.headers.get('content-type') || '';
                    if (!r.ok || !ct.includes('json')) return { loggedIn: false, blogs: [] };
                    const j = await r.json();
                    const list = Array.isArray(j && j.data) ? j.data : [];
                    return { loggedIn: true, blogs: list.map(b => String(b.name || '')).filter(Boolean) };
                } catch (_) {
                    return { loggedIn: false, blogs: [] };
                }
            })()"#,
        )
        .await;

    if let Ok(val) = res {
        if let Ok(obj) = val.into_value::<serde_json::Value>() {
            let logged_in = obj
                .get("loggedIn")
                .and_then(|v| v.as_bool())
                .unwrap_or(false);
            let blogs = obj
                .get("blogs")
                .and_then(|v| v.as_array())
                .map(|arr| {
                    arr.iter()
                        .filter_map(|x| x.as_str().map(|s| s.to_string()))
                        .collect()
                })
                .unwrap_or_default();
            return (logged_in, blogs);
        }
    }
    (false, vec![])
}

async fn read_my_tistory_blogs(page: &Page) -> (bool, Vec<String>) {
    let _ = page.goto("https://www.tistory.com/").await;
    sleep(Duration::from_millis(1200)).await;
    fetch_my_tistory_blogs_in_place(page).await
}

pub async fn open_tistory_login_window(profile_id: &str) -> Result<LoginCheckResult> {
    let dir = profile_dir_for("tistory", profile_id)?;
    let (mut browser, handle) = launch_chrome(&dir, false).await?;
    let page = browser.new_page("about:blank").await?;
    let _ = restore_cookies(&page, &dir, TISTORY_COOKIE_FILE).await;
    let _ = page.goto("https://www.tistory.com/auth/login").await;

    // 사용자가 카카오 로그인을 완료하고 티스토리로 돌아올 때까지 페이지 이동(goto) 없이 조용히 대기
    let mut logged_in = false;
    let mut blogs = Vec::new();
    for _ in 0..180 {
        sleep(Duration::from_secs(2)).await;
        let u = page.url().await.ok().flatten().unwrap_or_default();
        if u.is_empty() {
            break; // 사용자가 창을 닫음
        }
        if u.contains("tistory.com") && !u.contains("/auth/login") && !u.contains("accounts.kakao.com") {
            let (ok, list) = fetch_my_tistory_blogs_in_place(&page).await;
            if ok {
                logged_in = true;
                blogs = list;
                let _ = backup_cookies(&page, &dir, TISTORY_COOKIE_FILE, TISTORY_DOMAINS).await;
                break;
            }
        }
    }

    let _ = browser.close().await;
    handle.abort();

    Ok(LoginCheckResult {
        logged_in,
        account_id: blogs.first().cloned(),
        blogs,
        message: if logged_in {
            "티스토리 로그인 세션이 저장되었습니다.".to_string()
        } else {
            "티스토리 로그인이 완료되지 않았습니다.".to_string()
        },
    })
}

pub async fn check_tistory_login(
    profile_id: &str,
    expected_blog_name: Option<String>,
) -> Result<LoginCheckResult> {
    let dir = profile_dir_for("tistory", profile_id)?;
    if !dir.join(TISTORY_COOKIE_FILE).exists() {
        return Ok(LoginCheckResult {
            logged_in: false,
            account_id: None,
            blogs: vec![],
            message: "저장된 티스토리 로그인 세션이 없습니다. 먼저 [티스토리 로그인 연결]을 진행해 주세요.".to_string(),
        });
    }

    let (mut browser, handle) = launch_chrome(&dir, true).await?;
    let page = browser.new_page("https://www.tistory.com/").await?;
    let _ = restore_cookies(&page, &dir, TISTORY_COOKIE_FILE).await;
    let (logged_in, blogs) = read_my_tistory_blogs(&page).await;
    if logged_in {
        let _ = backup_cookies(&page, &dir, TISTORY_COOKIE_FILE, TISTORY_DOMAINS).await;
    }

    let _ = browser.close().await;
    handle.abort();

    let expected = expected_blog_name
        .map(|s| extract_tistory_blog_name(&s))
        .filter(|s| !s.is_empty());

    let (final_ok, message) = if !logged_in {
        (
            false,
            "티스토리 로그인이 만료되었거나 연결되지 않았습니다. 다시 로그인해 주세요.".to_string(),
        )
    } else if let Some(exp) = &expected {
        if blogs.iter().any(|b| b.eq_ignore_ascii_case(exp)) {
            (
                true,
                format!("로그인 확인 완료 — {}.tistory.com 발행 가능", exp),
            )
        } else if blogs.is_empty() {
            (
                false,
                "티스토리에 로그인되었으나 운영 중인 블로그 목록을 찾지 못했습니다.".to_string(),
            )
        } else {
            (
                false,
                format!(
                    "블로그 불일치: 입력한 '{}'이 내 블로그 목록({})에 없습니다.",
                    exp,
                    blogs.join(", ")
                ),
            )
        }
    } else if !blogs.is_empty() {
        (
            true,
            format!("로그인 확인 완료 — 보유 블로그: {}", blogs.join(", ")),
        )
    } else {
        (true, "티스토리 로그인 세션이 유효합니다.".to_string())
    };

    Ok(LoginCheckResult {
        logged_in: final_ok,
        account_id: blogs.first().cloned(),
        blogs,
        message,
    })
}

fn escape_html(s: &str) -> String {
    s.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
}

pub async fn publish_to_tistory(
    app: &AppHandle,
    ctrl: &PublishController,
    task: PublishTask,
) -> PublishResult {
    ctrl.reset();
    match publish_to_tistory_inner(app, ctrl, &task).await {
        Ok(res) => res,
        Err(err) => PublishResult {
            success: false,
            manual_action_required: false,
            platform: "tistory".to_string(),
            mode: task.mode,
            post_url: None,
            message: "티스토리 발행 중 오류가 발생했습니다.".to_string(),
            error: Some(err.to_string()),
        },
    }
}

async fn publish_to_tistory_inner(
    app: &AppHandle,
    ctrl: &PublishController,
    task: &PublishTask,
) -> Result<PublishResult> {
    let blog_name = extract_tistory_blog_name(&task.blog_id);
    if blog_name.is_empty() {
        return Err(anyhow!("티스토리 블로그 이름이 설정되지 않았습니다."));
    }

    let dir = profile_dir_for("tistory", &task.profile_id)?;
    emit_log(app, "Chrome 실행 및 티스토리 글쓰기 화면 열기...");
    let (mut browser, handle) = launch_chrome(&dir, false).await?;
    let page = browser.new_page("https://www.tistory.com/").await?;
    let _ = restore_cookies(&page, &dir, TISTORY_COOKIE_FILE).await;

    let new_post_url = format!("https://{}.tistory.com/manage/newpost/", blog_name);
    page.goto(&new_post_url).await?;
    sleep(Duration::from_secs(3)).await;

    let cur = page.url().await.ok().flatten().unwrap_or_default();
    if cur.contains("/auth/login") || cur.contains("accounts.kakao.com") {
        let _ = browser.close().await;
        handle.abort();
        return Err(anyhow!(
            "티스토리 로그인이 필요합니다. 먼저 [티스토리 로그인 연결]을 진행해 주세요."
        ));
    }

    // 1) 이미지 업로드 (브라우저 세션 내 /manage/post/attach.json 호출)
    let mut uploaded_urls: Vec<Option<String>> = vec![None; task.photos.len()];
    for (idx, photo) in task.photos.iter().enumerate() {
        if ctrl.is_cancelled() {
            let _ = browser.close().await;
            handle.abort();
            return Err(anyhow!("사용자가 발행을 취소했습니다."));
        }
        emit_log(
            app,
            format!("티스토리 사진 업로드 중 ({}/{})...", idx + 1, task.photos.len()),
        );
        let payload_json = serde_json::json!({
            "dataUrl": photo.data_url,
            "filename": format!("postreel_{:02}.jpg", idx + 1)
        });
        let js = format!(
            r#"(async () => {{
                const p = {};
                const resp = await fetch(p.dataUrl);
                const blob = await resp.blob();
                const fd = new FormData();
                fd.append('file', blob, p.filename);
                const up = await fetch('/manage/post/attach.json', {{
                    method: 'POST',
                    body: fd,
                    credentials: 'include'
                }});
                if (!up.ok) return null;
                const j = await up.json();
                return j.url || (j.data && j.data.url) || null;
            }})()"#,
            payload_json
        );
        if let Ok(val) = page.evaluate(js).await {
            if let Ok(Some(u)) = val.into_value::<Option<String>>() {
                uploaded_urls[idx] = Some(u);
            }
        }
    }

    // 2) 본문 HTML 조립
    emit_log(app, "티스토리 본문 HTML 구성 및 에디터 입력 중...");
    let mut html = String::new();
    for p in &task.intro_paragraphs {
        html.push_str(&format!("<p>{}</p>", escape_html(p)));
    }
    if !task.spec_summary.is_empty() {
        html.push_str("<blockquote><p><strong>핵심 요약 포인트</strong></p><ul>");
        for item in &task.spec_summary {
            html.push_str(&format!("<li>{}</li>", escape_html(item)));
        }
        html.push_str("</ul></blockquote>");
    }
    for sec in &task.sections {
        if !sec.subtitle.trim().is_empty() {
            html.push_str(&format!("<h3>{}</h3>", escape_html(&sec.subtitle)));
        }
        for &idx in &sec.photo_indices {
            if let Some(Some(url)) = uploaded_urls.get(idx) {
                html.push_str(&format!(
                    r#"<figure class="imageblock alignCenter"><img src="{}" style="max-width:100%;height:auto;" /></figure>"#,
                    escape_html(url)
                ));
            }
        }
        for p in &sec.paragraphs {
            html.push_str(&format!("<p>{}</p>", escape_html(p)));
        }
    }
    if !task.qa_list.is_empty() {
        html.push_str("<h3>자주 묻는 질문 (Q&amp;A)</h3>");
        for qa in &task.qa_list {
            html.push_str(&format!(
                "<p><strong>Q. {}</strong><br/>A. {}</p>",
                escape_html(&qa.question),
                escape_html(&qa.answer)
            ));
        }
    }
    for p in &task.closing_paragraphs {
        html.push_str(&format!("<p>{}</p>", escape_html(p)));
    }
    if let Some(footer) = &task.author_footer {
        if !footer.trim().is_empty() {
            html.push_str(&format!("<p>{}</p>", escape_html(footer)));
        }
    }
    if !task.social_links.is_empty() {
        html.push_str(
            r#"<div style="margin:24px 0;padding:16px;border:1px solid #e2e8f0;border-radius:12px;background:#f8fafc;"><p style="margin:0 0 12px;font-weight:700;font-size:15px;color:#0d1526;">공식 채널 바로가기</p><div style="display:flex;flex-wrap:wrap;gap:8px;">"#,
        );
        for item in &task.social_links {
            if item.url.trim().is_empty() {
                continue;
            }
            let (bg, fg) = match item.kind.as_str() {
                "kakao" => ("#FEE500", "#191919"),
                "youtube" => ("#FF0000", "#FFFFFF"),
                "instagram" => ("#18181B", "#FFFFFF"),
                _ => ("#2563EB", "#FFFFFF"),
            };
            html.push_str(&format!(
                r#"<a href="{}" target="_blank" rel="noopener" style="display:inline-block;padding:9px 15px;border-radius:8px;background:{};color:{};font-weight:700;font-size:13px;text-decoration:none;">{}</a>"#,
                escape_html(item.url.trim()),
                bg,
                fg,
                escape_html(&item.label)
            ));
        }
        html.push_str("</div></div>");
    } else if let Some(link) = &task.contact_link {
        if !link.trim().is_empty() {
            html.push_str(&format!(
                r#"<p><a href="{0}" target="_blank" rel="noopener">{0}</a></p>"#,
                escape_html(link)
            ));
        }
    }

    // 3) 제목 및 TinyMCE 본문 주입
    let set_js = format!(
        r#"(() => {{
            const title = {};
            const body = {};
            const titleEl = document.querySelector('#post-title-inp, textarea[placeholder*="제목"], input[placeholder*="제목"]');
            if (titleEl) {{
                titleEl.value = title;
                titleEl.dispatchEvent(new Event('input', {{ bubbles: true }}));
                titleEl.dispatchEvent(new Event('change', {{ bubbles: true }}));
            }}
            if (window.tinymce) {{
                const ed = window.tinymce.get('editor-tistory') || window.tinymce.activeEditor;
                if (ed) {{ ed.setContent(body); ed.save(); }}
            }}
        }})()"#,
        serde_json::to_string(&task.title)?,
        serde_json::to_string(&html)?
    );
    let _ = page.evaluate(set_js).await;
    sleep(Duration::from_millis(600)).await;

    // 4) 태그 입력
    if !task.hashtags.is_empty() {
        let _ = page
            .evaluate("() => { const el = document.querySelector('#tagText'); if (el) el.focus(); }")
            .await;
        for tag in task.hashtags.iter().take(10) {
            let clean = tag.trim().trim_start_matches('#');
            if !clean.is_empty() {
                let _ = page.execute(InsertTextParams::new(clean)).await;
                let down = DispatchKeyEventParams::builder()
                    .r#type(DispatchKeyEventType::KeyDown)
                    .key("Enter")
                    .code("Enter")
                    .windows_virtual_key_code(13)
                    .build()
                    .unwrap();
                let _ = page.execute(down).await;
                sleep(Duration::from_millis(80)).await;
            }
        }
    }

    // 5) 완료 버튼 → 공개/비공개 → 발행
    emit_log(app, "티스토리 발행 레이어 열기 및 발행 진행...");
    let opened: bool = page
        .evaluate("() => { const b = document.querySelector('#publish-layer-btn'); if (b) { b.click(); return true; } return false; }")
        .await
        .ok()
        .and_then(|v| v.into_value().ok())
        .unwrap_or(false);
    sleep(Duration::from_millis(900)).await;

    let vis_sel = if task.mode == "draft" || task.mode == "private" {
        "#open0"
    } else {
        "#open20"
    };
    let _ = page
        .evaluate(format!(
            "() => {{ const r = document.querySelector('{}'); if (r) r.click(); }}",
            vis_sel
        ))
        .await;
    sleep(Duration::from_millis(400)).await;

    let clicked_pub: bool = if opened {
        page.evaluate("() => { const b = document.querySelector('#publish-btn'); if (b) { b.click(); return true; } return false; }")
            .await
            .ok()
            .and_then(|v| v.into_value().ok())
            .unwrap_or(false)
    } else {
        false
    };
    sleep(Duration::from_secs(3)).await;

    let after_url = page.url().await.ok().flatten().unwrap_or_default();
    let still_editing = after_url.contains("/manage/newpost");
    let _ = backup_cookies(&page, &dir, TISTORY_COOKIE_FILE, TISTORY_DOMAINS).await;

    if !clicked_pub || still_editing {
        emit_log(app, "티스토리 글 작성 완료 — 열려 있는 Chrome 창에서 [완료/발행] 버튼만 눌러 주세요.");
        handle.abort();
        std::mem::forget(browser);
        return Ok(PublishResult {
            success: true,
            manual_action_required: true,
            platform: "tistory".to_string(),
            mode: task.mode.clone(),
            post_url: Some(new_post_url),
            message: "티스토리 글 작성은 모두 완료되었으나 자동 발행 완료가 확인되지 않아 Chrome 창을 열어 두었습니다. 열려 있는 창에서 [완료] → [발행] 버튼만 눌러 마무리해 주세요.".to_string(),
            error: None,
        });
    }

    let _ = browser.close().await;
    handle.abort();

    let blog_home = format!("https://{}.tistory.com/", blog_name);
    emit_log(app, "티스토리 발행이 완료되었습니다.");

    Ok(PublishResult {
        success: true,
        manual_action_required: false,
        platform: "tistory".to_string(),
        mode: task.mode.clone(),
        post_url: Some(blog_home),
        message: if task.mode == "draft" || task.mode == "private" {
            "티스토리 비공개 발행이 완료되었습니다.".to_string()
        } else {
            "티스토리 공개 발행이 완료되었습니다.".to_string()
        },
        error: None,
    })
}
