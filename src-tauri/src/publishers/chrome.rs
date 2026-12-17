use anyhow::{anyhow, Result};
use base64::{engine::general_purpose::STANDARD as BASE64, Engine as _};
use chromiumoxide::browser::{Browser, BrowserConfig};
use chromiumoxide::cdp::browser_protocol::network::{CookieParam, GetCookiesParams, SetCookiesParams};
use chromiumoxide::Page;
use futures::StreamExt;
use serde::{Deserialize, Serialize};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use tokio::task::JoinHandle;

use crate::storage::app_data_dir;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PublishPhoto {
    pub data_url: String,
    pub mime_type: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PublishQa {
    pub question: String,
    pub answer: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PublishSection {
    pub subtitle: String,
    pub paragraphs: Vec<String>,
    pub photo_indices: Vec<usize>,
    pub photo_layout: Option<String>, // "stack" | "collage" | "slide"
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SocialLink {
    pub kind: String,  // "kakao" | "youtube" | "instagram" | "homepage"
    pub label: String,
    pub url: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PublishAffiliateLink {
    pub program: String, // "coupang" | "naver_creator"
    pub product_name: String,
    pub cta_label: String,
    pub url: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PublishTask {
    pub profile_id: String,
    pub blog_id: String,        // 네이버 ID 또는 티스토리 블로그명
    pub mode: String,           // "publish" | "draft" | "private"
    pub category_name: Option<String>,
    pub title: String,
    pub intro_paragraphs: Vec<String>,
    pub spec_summary: Vec<String>,
    pub sections: Vec<PublishSection>,
    pub qa_list: Vec<PublishQa>,
    pub closing_paragraphs: Vec<String>,
    pub hashtags: Vec<String>,
    pub photos: Vec<PublishPhoto>,
    pub card_image_data_url: Option<String>,
    pub author_footer: Option<String>,
    pub contact_link: Option<String>,
    #[serde(default)]
    pub social_links: Vec<SocialLink>,
    #[serde(default)]
    pub affiliate_disclosure: Option<String>,
    #[serde(default)]
    pub affiliate_links: Vec<PublishAffiliateLink>,
}

/// 브라우저 실행 전에 제휴 링크 URL 보안 및 공정위 고지문 필수 포함 여부를 검증합니다.
pub fn validate_publish_task_affiliate(task: &PublishTask) -> Result<()> {
    if task.affiliate_links.is_empty() {
        return Ok(());
    }
    let disc = task
        .affiliate_disclosure
        .as_deref()
        .map(str::trim)
        .unwrap_or("");
    if disc.is_empty() {
        return Err(anyhow!(
            "제휴 링크가 포함된 원고에는 공정위 대가성 고지문이 반드시 필요합니다."
        ));
    }
    for item in &task.affiliate_links {
        if item.program != "coupang" && item.program != "naver_creator" {
            return Err(anyhow!("지원하지 않는 제휴 프로그램({})입니다.", item.program));
        }
        if item.product_name.trim().is_empty() {
            return Err(anyhow!("제휴 상품명이 비어 있습니다."));
        }
        let raw = item.url.trim();
        if raw.is_empty() || raw.chars().any(|c| c.is_control() || c.is_whitespace()) {
            return Err(anyhow!(
                "제휴 링크 URL에 공백, 줄바꿈 또는 제어문자를 포함할 수 없습니다."
            ));
        }
        let parsed = url::Url::parse(raw)
            .map_err(|_| anyhow!("올바른 제휴 링크 URL 형식이 아닙니다."))?;
        if parsed.scheme() != "https" {
            return Err(anyhow!("보안을 위해 제휴 링크는 https:// 주소만 허용됩니다."));
        }
        if !parsed.username().is_empty() || parsed.password().is_some() {
            return Err(anyhow!("사용자 인증 정보가 포함된 URL은 사용할 수 없습니다."));
        }
        let host = parsed.host_str().unwrap_or("");
        if host.is_empty() || !host.contains('.') {
            return Err(anyhow!("유효한 제휴 링크 도메인이 아닙니다."));
        }
    }
    Ok(())
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PublishResult {
    pub success: bool,
    pub manual_action_required: bool,
    pub platform: String,
    pub mode: String,
    pub post_url: Option<String>,
    pub message: String,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LoginCheckResult {
    pub logged_in: bool,
    pub account_id: Option<String>,
    pub blogs: Vec<String>,
    pub message: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct SavedCookie {
    name: String,
    value: String,
    domain: String,
    path: String,
    expires: f64,
    http_only: bool,
    secure: bool,
}

pub struct PublishController {
    pub cancel_flag: Arc<AtomicBool>,
}

impl Default for PublishController {
    fn default() -> Self {
        Self {
            cancel_flag: Arc::new(AtomicBool::new(false)),
        }
    }
}

impl PublishController {
    pub fn reset(&self) {
        self.cancel_flag.store(false, Ordering::SeqCst);
    }
    pub fn cancel(&self) {
        self.cancel_flag.store(true, Ordering::SeqCst);
    }
    pub fn is_cancelled(&self) -> bool {
        self.cancel_flag.load(Ordering::SeqCst)
    }
}

pub fn find_chrome_exe() -> Result<PathBuf> {
    let mut candidates: Vec<PathBuf> = Vec::new();
    #[cfg(target_os = "windows")]
    {
        if let Ok(local_app) = std::env::var("LOCALAPPDATA") {
            candidates.push(PathBuf::from(format!(
                "{}\\Google\\Chrome\\Application\\chrome.exe",
                local_app
            )));
        }
        candidates.push(PathBuf::from(
            "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
        ));
        candidates.push(PathBuf::from(
            "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
        ));
        candidates.push(PathBuf::from(
            "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
        ));
        candidates.push(PathBuf::from(
            "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe",
        ));
    }
    #[cfg(target_os = "macos")]
    {
        candidates.push(PathBuf::from(
            "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
        ));
        candidates.push(PathBuf::from(
            "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
        ));
        candidates.push(PathBuf::from(
            "/Applications/Brave Browser.app/Contents/MacOS/Brave Browser",
        ));
    }
    #[cfg(target_os = "linux")]
    {
        candidates.push(PathBuf::from("/usr/bin/google-chrome"));
        candidates.push(PathBuf::from("/usr/bin/chromium"));
        candidates.push(PathBuf::from("/usr/bin/chromium-browser"));
    }

    for c in candidates {
        if c.exists() {
            return Ok(c);
        }
    }
    Err(anyhow!(
        "설치된 Google Chrome 또는 Microsoft Edge 브라우저를 찾을 수 없습니다."
    ))
}

pub fn profile_dir_for(platform: &str, profile_id: &str) -> Result<PathBuf> {
    let safe_id: String = profile_id
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || *c == '-' || *c == '_')
        .collect();
    let safe_id = if safe_id.is_empty() {
        "default".to_string()
    } else {
        safe_id
    };
    let dir = app_data_dir()?
        .join("chrome-profiles")
        .join(platform)
        .join(safe_id);
    fs::create_dir_all(&dir)?;
    Ok(dir)
}

pub fn clean_singleton_locks(profile_dir: &Path) {
    for name in ["SingletonLock", "SingletonCookie", "SingletonSocket"] {
        let p = profile_dir.join(name);
        if p.exists() {
            let _ = fs::remove_file(p);
        }
    }
}

/// 해당 PostReel 전용 프로필 디렉터리만 점유 중인 잔여 Chrome 프로세스를 정리한다.
/// (사용자의 일반 개인 Chrome 창은 건드리지 않음)
pub fn kill_stale_chrome_for_profile(profile_dir: &Path) {
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x08000000;
        let escaped = profile_dir.to_string_lossy().replace('\'', "''");
        let ps = format!(
            "Get-CimInstance Win32_Process -Filter \"Name='chrome.exe' OR Name='msedge.exe'\" | Where-Object {{ $_.CommandLine -and $_.CommandLine.Contains('{}') }} | ForEach-Object {{ Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }}",
            escaped
        );
        let _ = std::process::Command::new("powershell")
            .args(["-NoProfile", "-NonInteractive", "-Command", &ps])
            .creation_flags(CREATE_NO_WINDOW)
            .output();
    }
    #[cfg(not(target_os = "windows"))]
    {
        let target = profile_dir.to_string_lossy().to_string();
        let _ = std::process::Command::new("pkill")
            .args(["-f", &target])
            .output();
    }
}

pub async fn launch_chrome(
    profile_dir: &Path,
    headless: bool,
) -> Result<(Browser, JoinHandle<()>)> {
    let exe = find_chrome_exe()?;

    for attempt in 0..2 {
        kill_stale_chrome_for_profile(profile_dir);
        clean_singleton_locks(profile_dir);
        if attempt > 0 {
            tokio::time::sleep(std::time::Duration::from_millis(700)).await;
        }

        let mut builder = BrowserConfig::builder()
            .chrome_executable(&exe)
            .user_data_dir(profile_dir)
            .port(0)
            .viewport(None)
            .window_size(1360, 920)
            .arg("--disable-blink-features=AutomationControlled")
            .arg("--no-first-run")
            .arg("--no-default-browser-check")
            .arg("--no-service-autorun")
            .arg("--password-store=basic")
            .arg("--disable-infobars");

        if headless {
            builder = builder.new_headless_mode();
        } else {
            builder = builder.with_head();
        }

        let config = builder
            .build()
            .map_err(|e| anyhow!("Chrome 실행 설정 생성 실패: {}", e))?;

        match Browser::launch(config).await {
            Ok((browser, mut handler)) => {
                let handle = tokio::spawn(async move {
                    while let Some(_evt) = handler.next().await {
                        // 최신 Chrome의 미지원 CDP 이벤트 파싱 오류(Err)를 무시하고 루프를 유지해야 oneshot canceled를 방지함
                    }
                });
                return Ok((browser, handle));
            }
            Err(e) if attempt == 0 => {
                let _ = e;
                continue;
            }
            Err(e) => {
                return Err(anyhow!(
                    "Chrome 실행 실패 (열려 있는 자동화 창이 있다면 닫고 다시 시도하세요): {}",
                    e
                ));
            }
        }
    }

    Err(anyhow!("Chrome 실행에 실패했습니다."))
}

pub async fn backup_cookies(
    page: &Page,
    profile_dir: &Path,
    file_name: &str,
    domain_patterns: &[&str],
) -> Result<usize> {
    let resp = page.execute(GetCookiesParams::default()).await?;
    let now_sec = chrono::Utc::now().timestamp() as f64;
    let keep_until = now_sec + 30.0 * 86400.0;

    let mut saved = Vec::new();
    for c in resp.result.cookies {
        let d = c.domain.to_lowercase();
        if !domain_patterns.iter().any(|p| d.ends_with(p)) {
            continue;
        }
        let exp = if c.expires <= 0.0 { keep_until } else { c.expires };
        if exp <= now_sec {
            continue;
        }
        saved.push(SavedCookie {
            name: c.name,
            value: c.value,
            domain: c.domain,
            path: c.path,
            expires: exp,
            http_only: c.http_only,
            secure: c.secure,
        });
    }

    let path = profile_dir.join(file_name);
    fs::write(path, serde_json::to_string(&saved)?)?;
    Ok(saved.len())
}

pub async fn restore_cookies(page: &Page, profile_dir: &Path, file_name: &str) -> Result<usize> {
    let path = profile_dir.join(file_name);
    if !path.exists() {
        return Ok(0);
    }
    let raw = fs::read_to_string(&path)?;
    let list: Vec<SavedCookie> = serde_json::from_str(&raw).unwrap_or_default();
    let now_sec = chrono::Utc::now().timestamp() as f64;

    let params: Vec<CookieParam> = list
        .into_iter()
        .filter(|c| c.expires > now_sec)
        .map(|c| {
            CookieParam::builder()
                .name(c.name)
                .value(c.value)
                .domain(c.domain)
                .path(c.path)
                .http_only(c.http_only)
                .secure(c.secure)
                .build()
                .unwrap()
        })
        .collect();

    let count = params.len();
    if count > 0 {
        let _ = page.execute(SetCookiesParams::new(params)).await;
    }
    Ok(count)
}

pub fn decode_data_url_to_temp_file(data_url: &str, temp_dir: &Path, idx: usize) -> Result<PathBuf> {
    let (meta, b64) = data_url
        .split_once(',')
        .ok_or_else(|| anyhow!("잘못된 이미지 데이터 형식입니다."))?;
    let ext = if meta.contains("image/png") {
        "png"
    } else if meta.contains("image/webp") {
        "webp"
    } else {
        "jpg"
    };
    let bytes = BASE64.decode(b64.trim())?;
    let path = temp_dir.join(format!("postreel_img_{:02}.{}", idx, ext));
    fs::write(&path, bytes)?;
    Ok(path)
}
