mod coupang_api;
mod publishers;
mod relay_server;
mod storage;
mod style_learner;

use base64::{engine::general_purpose::STANDARD as BASE64, Engine as _};
use coupang_api::{CoupangApiState, CoupangApiStatus, CoupangDeeplinkResult, CoupangProductItem};
use publishers::chrome::{LoginCheckResult, PublishController, PublishResult, PublishTask};
use publishers::threads::{
    ThreadsConnectionResult, ThreadsContainerCreateResult, ThreadsContainerStatusResult,
    ThreadsPublishOutcome, ThreadsRefreshResult,
};
use publishers::{naver, threads, tistory};
use relay_server::{RelayManager, RelayPayload, RelayServerInfo};
use storage::{AppStateData, BlogDraft, BlogDraftSummary};
use style_learner::StyleSamplesResult;
use tauri::{AppHandle, LogicalSize, Manager, State};

#[tauri::command]
fn load_app_state() -> Result<AppStateData, String> {
    storage::load_app_state().map_err(|e| e.to_string())
}

#[tauri::command]
fn save_app_state(state: AppStateData) -> Result<(), String> {
    storage::save_app_state(&state).map_err(|e| e.to_string())
}

#[tauri::command]
fn list_drafts() -> Result<Vec<BlogDraftSummary>, String> {
    storage::list_drafts().map_err(|e| e.to_string())
}

#[tauri::command]
fn save_draft(draft: BlogDraft) -> Result<BlogDraftSummary, String> {
    storage::save_draft(draft).map_err(|e| e.to_string())
}

#[tauri::command]
fn load_draft(id: String) -> Result<BlogDraft, String> {
    storage::load_draft(&id).map_err(|e| e.to_string())
}

#[tauri::command]
fn delete_draft(id: String) -> Result<(), String> {
    storage::delete_draft(&id).map_err(|e| e.to_string())
}

#[tauri::command]
async fn fetch_naver_style_samples(input: String) -> Result<StyleSamplesResult, String> {
    style_learner::collect_naver_style_samples(&input)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn start_mobile_relay(
    app: AppHandle,
    relay: State<'_, RelayManager>,
) -> Result<RelayServerInfo, String> {
    relay_server::start_or_get_relay(app, &relay)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
fn list_relay_queue(relay: State<'_, RelayManager>) -> Vec<RelayPayload> {
    relay
        .queue
        .lock()
        .map(|q| q.clone())
        .unwrap_or_default()
}

#[tauri::command]
fn remove_relay_item(id: String, relay: State<'_, RelayManager>) {
    if let Ok(mut q) = relay.queue.lock() {
        q.retain(|item| item.id != id);
    }
}

#[tauri::command]
async fn open_naver_login(profile_id: String) -> Result<LoginCheckResult, String> {
    naver::open_naver_login_window(&profile_id)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn check_naver_login(
    profile_id: String,
    expected_blog_id: Option<String>,
) -> Result<LoginCheckResult, String> {
    naver::check_naver_login(&profile_id, expected_blog_id)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn publish_naver_post(
    app: AppHandle,
    ctrl: State<'_, PublishController>,
    task: PublishTask,
) -> Result<PublishResult, String> {
    Ok(naver::publish_to_naver(&app, &ctrl, task).await)
}

#[tauri::command]
async fn open_tistory_login(profile_id: String) -> Result<LoginCheckResult, String> {
    tistory::open_tistory_login_window(&profile_id)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn check_tistory_login(
    profile_id: String,
    expected_blog_name: Option<String>,
) -> Result<LoginCheckResult, String> {
    tistory::check_tistory_login(&profile_id, expected_blog_name)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn generate_free_ai_image(prompt: String, seed: Option<u64>) -> Result<String, String> {
    let trimmed = prompt.trim();
    if trimmed.is_empty() {
        return Err("이미지 프롬프트가 비어 있습니다.".to_string());
    }
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(45))
        .build()
        .map_err(|e| e.to_string())?;

    let encoded = url::form_urlencoded::byte_serialize(trimmed.as_bytes()).collect::<String>();
    let base_seed = seed.unwrap_or_else(|| (chrono::Utc::now().timestamp_millis() as u64) % 999_999);

    let mut last_err = String::new();
    for (idx, model) in ["flux", "turbo"].iter().enumerate() {
        let s = base_seed.wrapping_add((idx as u64) * 137);
        let req_url = format!(
            "https://image.pollinations.ai/prompt/{}?width=1024&height=768&model={}&nologo=true&enhance=false&seed={}",
            encoded, model, s
        );
        match client
            .get(&req_url)
            .header("User-Agent", "PostReel/0.1.6")
            .send()
            .await
        {
            Ok(resp) if resp.status().is_success() => {
                let ct = resp
                    .headers()
                    .get(reqwest::header::CONTENT_TYPE)
                    .and_then(|v| v.to_str().ok())
                    .unwrap_or("image/jpeg")
                    .split(';')
                    .next()
                    .unwrap_or("image/jpeg")
                    .to_string();
                if ct.starts_with("image/") {
                    if let Ok(bytes) = resp.bytes().await {
                        if bytes.len() > 4096 {
                            let b64 = BASE64.encode(&bytes);
                            return Ok(format!("data:{};base64,{}", ct, b64));
                        }
                    }
                }
                last_err = format!("유효하지 않은 이미지 응답 ({})", ct);
            }
            Ok(resp) => {
                last_err = format!("HTTP {}", resp.status());
            }
            Err(e) => {
                last_err = e.to_string();
            }
        }
    }

    Err(format!("무료 AI 이미지 생성 실패: {}", last_err))
}

#[tauri::command]
fn open_external_url(url: String) -> Result<(), String> {
    let trimmed = url.trim();
    if !trimmed.starts_with("https://") && !trimmed.starts_with("http://") {
        return Err("올바른 웹 주소(http/https)만 열 수 있습니다.".to_string());
    }
    #[cfg(target_os = "windows")]
    {
        std::process::Command::new("cmd")
            .args(["/C", "start", "", trimmed])
            .spawn()
            .map_err(|e| e.to_string())?;
    }
    #[cfg(target_os = "macos")]
    {
        std::process::Command::new("open")
            .arg(trimmed)
            .spawn()
            .map_err(|e| e.to_string())?;
    }
    #[cfg(target_os = "linux")]
    {
        std::process::Command::new("xdg-open")
            .arg(trimmed)
            .spawn()
            .map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[tauri::command]
async fn publish_tistory_post(
    app: AppHandle,
    ctrl: State<'_, PublishController>,
    task: PublishTask,
) -> Result<PublishResult, String> {
    Ok(tistory::publish_to_tistory(&app, &ctrl, task).await)
}

#[tauri::command]
fn cancel_publish(ctrl: State<'_, PublishController>) {
    ctrl.cancel();
}

#[tauri::command]
fn save_threads_token(profile_id: String, token: String) -> Result<(), String> {
    threads::save_threads_token(&profile_id, &token).map_err(|e| e.to_string())
}

#[tauri::command]
fn delete_threads_token(profile_id: String) -> Result<(), String> {
    threads::delete_threads_token(&profile_id).map_err(|e| e.to_string())
}

#[tauri::command]
fn has_threads_token(profile_id: String) -> bool {
    threads::has_threads_token(&profile_id)
}

#[tauri::command]
async fn test_threads_connection(profile_id: String) -> Result<ThreadsConnectionResult, String> {
    threads::test_threads_connection(&profile_id)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn refresh_threads_token(profile_id: String) -> Result<ThreadsRefreshResult, String> {
    threads::refresh_threads_token(&profile_id)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn create_threads_container(
    profile_id: String,
    user_id: String,
    text: String,
    reply_to_id: Option<String>,
) -> Result<ThreadsContainerCreateResult, String> {
    threads::create_threads_container(&profile_id, &user_id, &text, reply_to_id)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn check_threads_container(
    profile_id: String,
    creation_id: String,
) -> Result<ThreadsContainerStatusResult, String> {
    threads::check_threads_container(&profile_id, &creation_id)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn publish_threads_container(
    profile_id: String,
    user_id: String,
    creation_id: String,
) -> Result<ThreadsPublishOutcome, String> {
    threads::publish_threads_container(&profile_id, &user_id, &creation_id)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
fn save_coupang_api_keys(
    profile_id: String,
    access_key: String,
    secret_key: String,
) -> Result<CoupangApiStatus, String> {
    coupang_api::save_coupang_api_keys(&profile_id, &access_key, &secret_key)
        .map_err(|e| e.to_string())
}

#[tauri::command]
fn delete_coupang_api_keys(profile_id: String) -> Result<(), String> {
    coupang_api::delete_coupang_api_keys(&profile_id).map_err(|e| e.to_string())
}

#[tauri::command]
fn get_coupang_api_status(profile_id: String) -> CoupangApiStatus {
    coupang_api::get_coupang_api_status(&profile_id)
}

#[tauri::command]
async fn coupang_search_products(
    state: State<'_, CoupangApiState>,
    profile_id: String,
    keyword: String,
    limit: Option<u32>,
    sub_id: Option<String>,
) -> Result<Vec<CoupangProductItem>, String> {
    coupang_api::search_products(&state, &profile_id, &keyword, limit, sub_id)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn coupang_get_goldbox(
    state: State<'_, CoupangApiState>,
    profile_id: String,
    sub_id: Option<String>,
) -> Result<Vec<CoupangProductItem>, String> {
    coupang_api::get_goldbox_products(&state, &profile_id, sub_id)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn coupang_convert_deeplink(
    state: State<'_, CoupangApiState>,
    profile_id: String,
    coupang_url: String,
    sub_id: Option<String>,
) -> Result<CoupangDeeplinkResult, String> {
    coupang_api::convert_deeplink(&state, &profile_id, &coupang_url, sub_id)
        .await
        .map_err(|e| e.to_string())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_process::init())
        .setup(|app| {
            if let Some(win) = app.get_webview_window("main") {
                if let Ok(Some(monitor)) = win.current_monitor() {
                    let scale = monitor.scale_factor().max(1.0);
                    let phys = monitor.size();
                    let logical_w = (phys.width as f64) / scale;
                    let logical_h = (phys.height as f64) / scale;

                    // 모니터 논리 해상도(DPI 배율 반영)에 맞춰 여유 있게 창 크기 자동 조절
                    let target_w = (logical_w * 0.90).clamp(760.0, 1460.0);
                    let target_h = ((logical_h - 48.0) * 0.92).clamp(560.0, 940.0);
                    let _ = win.set_size(LogicalSize::new(target_w, target_h));
                    let _ = win.center();
                }
            }
            Ok(())
        })
        .manage(RelayManager::default())
        .manage(PublishController::default())
        .manage(CoupangApiState::default())
        .invoke_handler(tauri::generate_handler![
            load_app_state,
            save_app_state,
            list_drafts,
            save_draft,
            load_draft,
            delete_draft,
            fetch_naver_style_samples,
            start_mobile_relay,
            list_relay_queue,
            remove_relay_item,
            open_naver_login,
            check_naver_login,
            publish_naver_post,
            open_tistory_login,
            check_tistory_login,
            publish_tistory_post,
            cancel_publish,
            open_external_url,
            generate_free_ai_image,
            save_threads_token,
            delete_threads_token,
            has_threads_token,
            test_threads_connection,
            refresh_threads_token,
            create_threads_container,
            check_threads_container,
            publish_threads_container,
            save_coupang_api_keys,
            delete_coupang_api_keys,
            get_coupang_api_status,
            coupang_search_products,
            coupang_get_goldbox,
            coupang_convert_deeplink
        ])
        .run(tauri::generate_context!())
        .expect("PostReel Tauri 앱 실행 중 오류가 발생했습니다.");
}
