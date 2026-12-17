use anyhow::{anyhow, Result};
use chromiumoxide::cdp::browser_protocol::dom::{
    GetDocumentParams, QuerySelectorParams, SetFileInputFilesParams,
};
use chromiumoxide::cdp::browser_protocol::input::{
    DispatchKeyEventParams, DispatchKeyEventType, InsertTextParams,
};
use chromiumoxide::Page;
use std::path::PathBuf;
use std::time::Duration;
use tauri::{AppHandle, Emitter};
use tokio::time::sleep;

use super::chrome::{
    backup_cookies, decode_data_url_to_temp_file, launch_chrome, profile_dir_for, restore_cookies,
    validate_publish_task_affiliate, LoginCheckResult, PublishController, PublishResult,
    PublishTask,
};

const NAVER_COOKIE_FILE: &str = ".naver_cookies.json";
const NAVER_DOMAINS: &[&str] = &["naver.com"];

fn emit_log(app: &AppHandle, msg: impl Into<String>) {
    let text = msg.into();
    let _ = app.emit("publish-log", &text);
}

async fn insert_text_cdp(page: &Page, text: &str) -> Result<()> {
    for (i, line) in text.split('\n').enumerate() {
        if i > 0 {
            press_enter(page).await?;
        }
        if !line.is_empty() {
            page.execute(InsertTextParams::new(line)).await?;
            sleep(Duration::from_millis(25)).await;
        }
    }
    Ok(())
}

async fn press_enter(page: &Page) -> Result<()> {
    let down = DispatchKeyEventParams::builder()
        .r#type(DispatchKeyEventType::KeyDown)
        .key("Enter")
        .code("Enter")
        .windows_virtual_key_code(13)
        .native_virtual_key_code(13)
        .build()
        .map_err(|e| anyhow!("{}", e))?;
    let up = DispatchKeyEventParams::builder()
        .r#type(DispatchKeyEventType::KeyUp)
        .key("Enter")
        .code("Enter")
        .windows_virtual_key_code(13)
        .native_virtual_key_code(13)
        .build()
        .map_err(|e| anyhow!("{}", e))?;
    page.execute(down).await?;
    page.execute(up).await?;
    sleep(Duration::from_millis(45)).await;
    Ok(())
}

async fn dismiss_editor_popups(page: &Page) {
    let js = r#"(() => {
        const sels = [
            '.se-popup-WriteDraft .se-popup-button-cancel',
            '.se-popup-alert-confirm .se-popup-button-cancel',
            '.se-popup-button-cancel',
            '.se-popup-close-button',
            '.se-help-panel-close-button'
        ];
        for (const s of sels) {
            document.querySelectorAll(s).forEach(el => { try { el.click(); } catch(_) {} });
        }
    })()"#;
    let _ = page.evaluate(js).await;
    sleep(Duration::from_millis(350)).await;
}

async fn upload_images_to_naver(page: &Page, files: &[PathBuf]) -> Result<()> {
    if files.is_empty() {
        return Ok(());
    }

    // 1) 이미지 툴바 버튼 클릭 (hidden input[type="file"] 생성 유도)
    let _ = page
        .evaluate(
            r#"(() => {
                const btn = document.querySelector('button.se-image-toolbar-button, button[data-name="image"]');
                if (btn) btn.click();
            })()"#,
        )
        .await;
    sleep(Duration::from_millis(500)).await;

    // 2) DOM에서 input[type="file"] 찾기
    let doc = page
        .execute(GetDocumentParams::builder().depth(-1).build())
        .await?;
    let q = page
        .execute(QuerySelectorParams::new(
            doc.result.root.node_id,
            "input[type='file'][accept*='image'], input[type='file']",
        ))
        .await?;

    if *q.result.node_id.inner() == 0 {
        return Err(anyhow!("네이버 에디터의 이미지 업로드 입력창을 찾지 못했습니다."));
    }

    let file_strings: Vec<String> = files
        .iter()
        .map(|p| p.to_string_lossy().to_string())
        .collect();

    page.execute(
        SetFileInputFilesParams::builder()
            .files(file_strings)
            .node_id(q.result.node_id)
            .build()
            .map_err(|e| anyhow!("{}", e))?,
    )
    .await?;

    // 업로드 로딩 완료 대기 (최대 25초)
    for _ in 0..50 {
        sleep(Duration::from_millis(500)).await;
        let loading: bool = page
            .evaluate(
                r#"(() => !!document.querySelector('.se-loading, .se-image-loading, .se-is-loading'))()"#,
            )
            .await
            .ok()
            .and_then(|v| v.into_value().ok())
            .unwrap_or(false);
        if !loading {
            break;
        }
    }
    sleep(Duration::from_millis(600)).await;

    // 이미지 아래로 커서 이동
    let _ = page
        .evaluate(
            r#"(() => {
                const comps = document.querySelectorAll('.se-component.se-image, .se-component.se-imageGroup');
                const last = comps[comps.length - 1];
                if (last) {
                    const edge = last.querySelector('.se-component-edge-button-bottom, .se-edge-button-bottom');
                    if (edge) edge.click();
                }
            })()"#,
        )
        .await;
    sleep(Duration::from_millis(300)).await;
    Ok(())
}

fn is_reserved_naver_segment(seg: &str) -> bool {
    let lower = seg.to_lowercase();
    let base = lower.split('.').next().unwrap_or(&lower);
    matches!(
        base,
        "" | "bloghome"
            | "myblog"
            | "postlist"
            | "postview"
            | "postwrite"
            | "postwriteform"
            | "nblogtop"
            | "buddylist"
            | "themepost"
            | "recommendation"
            | "section"
            | "search"
            | "prologue"
            | "manage"
            | "admin"
    )
}

fn extract_blog_id_from_url(url_str: &str) -> Option<String> {
    let parsed = url::Url::parse(url_str).ok()?;
    let host = parsed.host_str()?.to_lowercase();
    // 쿼리 파라미터 blogId 우선 확인
    for (k, v) in parsed.query_pairs() {
        if k.eq_ignore_ascii_case("blogId") {
            let cand = v.trim();
            if !cand.is_empty() && !is_reserved_naver_segment(cand) {
                return Some(cand.to_string());
            }
        }
    }
    // section.blog.naver.com 의 경로(BlogHome 등)는 제외하고 blog.naver.com / m.blog.naver.com 만 허용
    if host == "blog.naver.com" || host == "m.blog.naver.com" {
        if let Some(seg) = parsed.path_segments().and_then(|mut s| s.next()) {
            let clean = seg.trim();
            if !clean.is_empty() && !clean.contains('.') && !is_reserved_naver_segment(clean) {
                return Some(clean.to_string());
            }
        }
    }
    None
}

async fn detect_naver_blog_id(page: &Page) -> Option<String> {
    // 1) MyBlog.naver 로 이동하면 네이버가 https://blog.naver.com/{실제아이디} 로 리다이렉트
    let _ = page.goto("https://blog.naver.com/MyBlog.naver").await;
    for _ in 0..8 {
        sleep(Duration::from_millis(400)).await;
        let cur = page.url().await.ok().flatten().unwrap_or_default();
        if let Some(id) = extract_blog_id_from_url(&cur) {
            return Some(id);
        }
    }
    // 2) 페이지 DOM 내 blogId 파라미터 / 내 블로그 링크 폴백
    if let Ok(val) = page
        .evaluate(
            r#"(() => {
                const links = Array.from(document.querySelectorAll('a[href]')).map(a => a.href);
                for (const href of links) {
                    const q = href.match(/[?&]blogId=([A-Za-z0-9_-]{3,40})/i);
                    if (q) return q[1];
                }
                if (typeof window.blogId === 'string' && window.blogId) return window.blogId;
                return '';
            })()"#,
        )
        .await
    {
        if let Ok(s) = val.into_value::<String>() {
            let trimmed = s.trim();
            if !trimmed.is_empty() && !is_reserved_naver_segment(trimmed) {
                return Some(trimmed.to_string());
            }
        }
    }
    None
}

pub async fn open_naver_login_window(profile_id: &str) -> Result<LoginCheckResult> {
    let dir = profile_dir_for("naver", profile_id)?;
    let (mut browser, handle) = launch_chrome(&dir, false).await?;
    let page = browser.new_page("about:blank").await?;
    let _ = restore_cookies(&page, &dir, NAVER_COOKIE_FILE).await;
    let _ = page
        .goto("https://nid.naver.com/nidlogin.login?url=https%3A%2F%2Fblog.naver.com%2FMyBlog.naver")
        .await;

    // 최대 3분간 사용자가 직접 로그인 완료할 때까지 대기
    let mut logged_in = false;
    let mut account_id: Option<String> = None;

    for _ in 0..180 {
        sleep(Duration::from_secs(1)).await;
        let url_str = page.url().await.ok().flatten().unwrap_or_default();
        if url_str.is_empty() {
            break;
        }
        if url_str.contains("blog.naver.com") && !url_str.contains("nidlogin") {
            logged_in = true;
            account_id = extract_blog_id_from_url(&url_str);
            if account_id.is_none() {
                account_id = detect_naver_blog_id(&page).await;
            }
            let _ = backup_cookies(&page, &dir, NAVER_COOKIE_FILE, NAVER_DOMAINS).await;
            break;
        }
    }

    let _ = browser.close().await;
    handle.abort();

    Ok(LoginCheckResult {
        logged_in,
        account_id,
        blogs: vec![],
        message: if logged_in {
            "네이버 로그인 세션이 저장되었습니다.".to_string()
        } else {
            "로그인이 완료되지 않았거나 시간이 초과되었습니다.".to_string()
        },
    })
}

pub async fn check_naver_login(
    profile_id: &str,
    expected_blog_id: Option<String>,
) -> Result<LoginCheckResult> {
    let dir = profile_dir_for("naver", profile_id)?;
    let cookie_path = dir.join(NAVER_COOKIE_FILE);
    if !cookie_path.exists() {
        return Ok(LoginCheckResult {
            logged_in: false,
            account_id: None,
            blogs: vec![],
            message: "저장된 네이버 로그인 세션이 없습니다. 먼저 [네이버 로그인 연결]을 진행해 주세요.".to_string(),
        });
    }

    let (mut browser, handle) = launch_chrome(&dir, true).await?;
    let page = browser.new_page("https://www.naver.com").await?;
    let _ = restore_cookies(&page, &dir, NAVER_COOKIE_FILE).await;
    let account_id = detect_naver_blog_id(&page).await;

    let url_str = page.url().await.ok().flatten().unwrap_or_default();
    let logged_in = (url_str.contains("blog.naver.com") && !url_str.contains("nidlogin"))
        || account_id.is_some();

    if logged_in {
        let _ = backup_cookies(&page, &dir, NAVER_COOKIE_FILE, NAVER_DOMAINS).await;
    }

    let _ = browser.close().await;
    handle.abort();

    let expected = expected_blog_id
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty() && !is_reserved_naver_segment(s));

    let (final_ok, message) = if !logged_in {
        (
            false,
            "네이버 로그인이 만료되었거나 연결되지 않았습니다. 다시 로그인해 주세요.".to_string(),
        )
    } else if let (Some(exp), Some(actual)) = (&expected, &account_id) {
        if exp.eq_ignore_ascii_case(actual) {
            (
                true,
                format!("로그인 확인 완료 — 블로그 ID({}) 일치 · 발행 가능", actual),
            )
        } else {
            (
                false,
                format!(
                    "계정 불일치: 로그인된 네이버 ID는 '{}'인데 입력된 블로그 ID는 '{}'입니다.",
                    actual, exp
                ),
            )
        }
    } else if let Some(actual) = &account_id {
        (
            true,
            format!("로그인 확인 완료 — 감지된 네이버 블로그 ID: {}", actual),
        )
    } else {
        (
            true,
            "네이버 로그인 세션이 유효합니다. (블로그 ID를 입력하고 저장해 주세요.)".to_string(),
        )
    };

    Ok(LoginCheckResult {
        logged_in: final_ok,
        account_id,
        blogs: vec![],
        message,
    })
}

pub async fn publish_to_naver(
    app: &AppHandle,
    ctrl: &PublishController,
    task: PublishTask,
) -> PublishResult {
    ctrl.reset();
    match publish_to_naver_inner(app, ctrl, &task).await {
        Ok(res) => res,
        Err(err) => PublishResult {
            success: false,
            manual_action_required: false,
            platform: "naver".to_string(),
            mode: task.mode,
            post_url: None,
            message: "네이버 발행 중 오류가 발생했습니다.".to_string(),
            error: Some(err.to_string()),
        },
    }
}

async fn publish_to_naver_inner(
    app: &AppHandle,
    ctrl: &PublishController,
    task: &PublishTask,
) -> Result<PublishResult> {
    let blog_id = task.blog_id.trim();
    if blog_id.is_empty() {
        return Err(anyhow!("네이버 블로그 ID가 설정되지 않았습니다."));
    }
    validate_publish_task_affiliate(task)?;

    let dir = profile_dir_for("naver", &task.profile_id)?;
    let temp_dir = tempfile::tempdir()?;

    // 이미지 임시 파일로 저장
    emit_log(app, "사진 파일 준비 중...");
    let mut photo_files: Vec<PathBuf> = Vec::new();
    for (idx, p) in task.photos.iter().enumerate() {
        if let Ok(path) = decode_data_url_to_temp_file(&p.data_url, temp_dir.path(), idx) {
            photo_files.push(path);
        }
    }
    let card_file = task
        .card_image_data_url
        .as_deref()
        .filter(|s| !s.is_empty())
        .and_then(|u| decode_data_url_to_temp_file(u, temp_dir.path(), 999).ok());

    emit_log(app, "Chrome 실행 및 네이버 글쓰기 에디터 열기...");
    let (mut browser, handle) = launch_chrome(&dir, false).await?;
    let page = browser.new_page("https://www.naver.com").await?;
    let _ = restore_cookies(&page, &dir, NAVER_COOKIE_FILE).await;

    let write_url = format!("https://blog.naver.com/{}/postwrite", blog_id);
    page.goto(&write_url).await?;
    sleep(Duration::from_secs(3)).await;

    if ctrl.is_cancelled() {
        let _ = browser.close().await;
        handle.abort();
        return Err(anyhow!("사용자가 발행을 취소했습니다."));
    }

    let current_url = page.url().await.ok().flatten().unwrap_or_default();
    if current_url.contains("nidlogin") {
        let _ = browser.close().await;
        handle.abort();
        return Err(anyhow!(
            "네이버 로그인이 필요합니다. 먼저 [네이버 로그인 연결]을 진행해 주세요."
        ));
    }

    // 에디터 로드 대기 (실제 준비 여부 확인)
    let mut editor_ready = false;
    for _ in 0..25 {
        let ready: bool = page
            .evaluate("() => !!document.querySelector('.se-title-text')")
            .await
            .ok()
            .and_then(|v| v.into_value().ok())
            .unwrap_or(false);
        if ready {
            editor_ready = true;
            break;
        }
        sleep(Duration::from_millis(500)).await;
    }
    if !editor_ready {
        let _ = browser.close().await;
        handle.abort();
        return Err(anyhow!(
            "네이버 스마트에디터가 준비되지 않았습니다. 로그인 상태 또는 네트워크를 확인해 주세요."
        ));
    }

    dismiss_editor_popups(&page).await;

    // 1) 제목 입력
    emit_log(app, format!("제목 입력 중: {}", task.title));
    let title_focused: bool = page
        .evaluate("() => { const el = document.querySelector('.se-title-text'); if (!el) return false; el.click(); return true; }")
        .await
        .ok()
        .and_then(|v| v.into_value().ok())
        .unwrap_or(false);
    if !title_focused {
        let _ = browser.close().await;
        handle.abort();
        return Err(anyhow!("네이버 에디터 제목 영역에 포커스하지 못했습니다."));
    }
    sleep(Duration::from_millis(300)).await;
    insert_text_cdp(&page, &task.title).await?;
    sleep(Duration::from_millis(300)).await;

    // 2) 본문 포커스
    let body_focused: bool = page
        .evaluate(
            r#"(() => {
                const p = document.querySelector('.se-main-container .se-component.se-text .se-text-paragraph');
                if (!p) return false;
                p.click();
                return true;
            })()"#,
        )
        .await
        .ok()
        .and_then(|v| v.into_value().ok())
        .unwrap_or(false);
    if !body_focused {
        let _ = browser.close().await;
        handle.abort();
        return Err(anyhow!("네이버 에디터 본문 영역에 포커스하지 못했습니다."));
    }
    sleep(Duration::from_millis(350)).await;

    // 2-1) 공정위 대가성 고지문 (본문 최상단 고정 삽입)
    if let Some(disc) = task
        .affiliate_disclosure
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        emit_log(app, "공정위 대가성 고지문을 본문 최상단에 입력 중...");
        insert_text_cdp(&page, disc).await?;
        press_enter(&page).await?;
        press_enter(&page).await?;
    }

    // 3) 도입부 입력
    emit_log(app, "도입부 및 핵심 요약 입력 중...");
    for para in &task.intro_paragraphs {
        if ctrl.is_cancelled() {
            return Err(anyhow!("사용자가 발행을 취소했습니다."));
        }
        insert_text_cdp(&page, para).await?;
        press_enter(&page).await?;
        press_enter(&page).await?;
    }

    // 4) 핵심 요약 포인트
    if !task.spec_summary.is_empty() {
        insert_text_cdp(&page, "▶ 핵심 요약 포인트").await?;
        press_enter(&page).await?;
        for item in &task.spec_summary {
            insert_text_cdp(&page, &format!("• {}", item)).await?;
            press_enter(&page).await?;
        }
        press_enter(&page).await?;
    }

    // 5) 섹션별 소제목 + 사진 + 본문 입력
    for (s_idx, sec) in task.sections.iter().enumerate() {
        if ctrl.is_cancelled() {
            return Err(anyhow!("사용자가 발행을 취소했습니다."));
        }
        emit_log(
            app,
            format!("섹션 {}/{} 작성 중...", s_idx + 1, task.sections.len()),
        );

        if !sec.subtitle.trim().is_empty() {
            insert_text_cdp(&page, &sec.subtitle).await?;
            press_enter(&page).await?;
            press_enter(&page).await?;
        }

        let sec_files: Vec<PathBuf> = sec
            .photo_indices
            .iter()
            .filter_map(|&idx| photo_files.get(idx).cloned())
            .collect();
        if !sec_files.is_empty() {
            emit_log(
                app,
                format!("섹션 {} 사진 {}장 업로드 중...", s_idx + 1, sec_files.len()),
            );
            if let Err(e) = upload_images_to_naver(&page, &sec_files).await {
                emit_log(app, format!("사진 업로드 경고: {}", e));
            }
            press_enter(&page).await?;
        }

        for para in &sec.paragraphs {
            insert_text_cdp(&page, para).await?;
            press_enter(&page).await?;
            press_enter(&page).await?;
        }
    }

    // 6) Q&A 섹션
    if !task.qa_list.is_empty() {
        emit_log(app, "자주 묻는 질문(Q&A) 입력 중...");
        insert_text_cdp(&page, "▶ 자주 묻는 질문 (Q&A)").await?;
        press_enter(&page).await?;
        for qa in &task.qa_list {
            insert_text_cdp(&page, &format!("Q. {}", qa.question)).await?;
            press_enter(&page).await?;
            insert_text_cdp(&page, &format!("A. {}", qa.answer)).await?;
            press_enter(&page).await?;
            press_enter(&page).await?;
        }
    }

    // 7) 맺음말 및 하단 배너/명함
    emit_log(app, "맺음말 및 하단 정보 입력 중...");
    for para in &task.closing_paragraphs {
        insert_text_cdp(&page, para).await?;
        press_enter(&page).await?;
        press_enter(&page).await?;
    }
    if !task.affiliate_links.is_empty() {
        emit_log(app, "제휴 상품 링크 입력 중...");
        insert_text_cdp(&page, "▶ 추천 상품 바로가기").await?;
        press_enter(&page).await?;
        for item in &task.affiliate_links {
            let label = item.cta_label.trim();
            let prod = item.product_name.trim();
            let heading = if label.is_empty() {
                format!("• {}", prod)
            } else {
                format!("• {} — {}", prod, label)
            };
            insert_text_cdp(&page, &heading).await?;
            press_enter(&page).await?;
            insert_text_cdp(&page, item.url.trim()).await?;
            press_enter(&page).await?;
            sleep(Duration::from_millis(900)).await;
        }
        press_enter(&page).await?;
    }
    if let Some(footer) = &task.author_footer {
        if !footer.trim().is_empty() {
            insert_text_cdp(&page, footer).await?;
            press_enter(&page).await?;
        }
    }
    if !task.social_links.is_empty() {
        press_enter(&page).await?;
        insert_text_cdp(&page, "▶ 공식 채널 바로가기").await?;
        press_enter(&page).await?;
        for item in &task.social_links {
            if item.url.trim().is_empty() {
                continue;
            }
            insert_text_cdp(&page, &format!("• {} :", item.label)).await?;
            press_enter(&page).await?;
            insert_text_cdp(&page, item.url.trim()).await?;
            press_enter(&page).await?;
            sleep(Duration::from_millis(250)).await;
        }
    } else if let Some(link) = &task.contact_link {
        if !link.trim().is_empty() {
            insert_text_cdp(&page, link).await?;
            press_enter(&page).await?;
        }
    }
    if let Some(cf) = card_file {
        let _ = upload_images_to_naver(&page, &[cf]).await;
    }

    // 7-1) 제휴/고지 원고 DOM 사후 검증 게이트 (최상단 고지문 + 클릭 가능한 링크 확인)
    let expected_disc = task
        .affiliate_disclosure
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty());
    if expected_disc.is_some() || !task.affiliate_links.is_empty() {
        emit_log(app, "에디터 DOM에서 최상단 고지문 및 제휴 링크 반영 여부를 검증 중...");
        let expected_urls: Vec<String> = task
            .affiliate_links
            .iter()
            .map(|l| l.url.trim().to_string())
            .collect();
        let verify_payload = serde_json::json!({
            "disclosure": expected_disc.unwrap_or(""),
            "urls": expected_urls
        });
        let verify_js = format!(
            r#"(() => {{
                const p = {};
                const root = document.querySelector('.se-main-container') || document.body;
                const fullText = (root && root.innerText) ? root.innerText : '';
                const headText = fullText.slice(0, 500);
                const hasDisclosure = !p.disclosure || headText.includes(p.disclosure);
                const anchors = Array.from(root.querySelectorAll('a[href]')).map(a => a.getAttribute('href') || a.href || '');
                const ogCards = root.querySelectorAll('.se-component.se-oglink, .se-oglink-info').length;
                const allClickable = p.urls.every(u => anchors.some(h => h.includes(u)) || ogCards > 0);
                return {{ hasDisclosure, allClickable }};
            }})()"#,
            verify_payload
        );
        let (has_disc, all_clickable) = page
            .evaluate(verify_js)
            .await
            .ok()
            .and_then(|v| v.into_value::<serde_json::Value>().ok())
            .map(|obj| {
                (
                    obj.get("hasDisclosure").and_then(|b| b.as_bool()).unwrap_or(false),
                    obj.get("allClickable").and_then(|b| b.as_bool()).unwrap_or(false),
                )
            })
            .unwrap_or((false, false));

        if !has_disc || !all_clickable {
            let mut reasons = Vec::new();
            if !has_disc {
                reasons.push("본문 최상단 공정위 고지문 확인 실패");
            }
            if !all_clickable {
                reasons.push("제휴 링크가 클릭 가능한 링크/카드로 변환되지 않음");
            }
            let reason_str = reasons.join(", ");
            emit_log(
                app,
                format!("사후 검증 경고({}) — 자동 발행을 중단하고 Chrome 창을 유지합니다.", reason_str),
            );
            let _ = backup_cookies(&page, &dir, NAVER_COOKIE_FILE, NAVER_DOMAINS).await;
            handle.abort();
            std::mem::forget(browser);
            return Ok(PublishResult {
                success: true,
                manual_action_required: true,
                platform: "naver".to_string(),
                mode: task.mode.clone(),
                post_url: Some(write_url),
                message: format!(
                    "자동 발행 전 에디터 검증에서 확인이 필요한 항목({})이 발견되어 발행을 보류했습니다. 열려 있는 Chrome 창에서 고지문 위치와 제휴 링크 클릭 동작을 직접 확인한 뒤 [저장] 또는 [발행]을 눌러 주세요.",
                    reason_str
                ),
                error: None,
            });
        }
    }

    // 8) 발행 또는 임시저장
    let is_draft = task.mode == "draft";
    if is_draft {
        emit_log(app, "네이버 임시저장 버튼 탐색 및 클릭 중...");
        // 클릭 전 임시저장 카운트 읽기
        let before_count: i64 = page
            .evaluate(
                r#"(() => {
                    const cnt = document.querySelector('.save_btn__bzc5B .num, button[class*="save_btn"] span, .se-save-count');
                    const m = cnt ? (cnt.textContent || '').match(/\d+/) : null;
                    return m ? parseInt(m[0], 10) : -1;
                })()"#,
            )
            .await
            .ok()
            .and_then(|v| v.into_value().ok())
            .unwrap_or(-1);

        // 다중 셀렉터 + 상단 헤더의 '저장' 텍스트 버튼 정밀 탐색
        let clicked: bool = page
            .evaluate(
                r#"(() => {
                    const sels = [
                        'button.save_btn__bzc5B',
                        'button[class*="save_btn"]:not([class*="save_list"])',
                        'button[data-click-area*="save"]'
                    ];
                    for (const s of sels) {
                        const el = document.querySelector(s);
                        if (el && el.offsetParent !== null) {
                            el.click();
                            return true;
                        }
                    }
                    const btns = Array.from(document.querySelectorAll('header button, .header button, [class*="header"] button, button'));
                    const target = btns.find(b => {
                        if (b.offsetParent === null) return false;
                        const rect = b.getBoundingClientRect();
                        if (rect.top > 140) return false;
                        const txt = (b.textContent || '').replace(/\d+/g, '').replace(/\s+/g, '').trim();
                        return txt === '저장' || txt === '임시저장';
                    });
                    if (target) {
                        target.click();
                        return true;
                    }
                    return false;
                })()"#,
            )
            .await
            .ok()
            .and_then(|v| v.into_value().ok())
            .unwrap_or(false);

        let mut confirmed = false;
        if clicked {
            for _ in 0..8 {
                sleep(Duration::from_millis(450)).await;
                let ok: bool = page
                    .evaluate(format!(
                        r#"(() => {{
                            const bodyText = document.body ? (document.body.innerText || '') : '';
                            if (bodyText.includes('저장되었습니다') || bodyText.includes('임시저장 완료')) return true;
                            const cnt = document.querySelector('.save_btn__bzc5B .num, button[class*="save_btn"] span, .se-save-count');
                            const m = cnt ? (cnt.textContent || '').match(/\d+/) : null;
                            const now = m ? parseInt(m[0], 10) : -1;
                            if ({} >= 0 && now > {}) return true;
                            return false;
                        }})()"#,
                        before_count, before_count
                    ))
                    .await
                    .ok()
                    .and_then(|v| v.into_value().ok())
                    .unwrap_or(false);
                if ok {
                    confirmed = true;
                    break;
                }
            }
        }

        let _ = backup_cookies(&page, &dir, NAVER_COOKIE_FILE, NAVER_DOMAINS).await;

        if !clicked || !confirmed {
            // 임시저장이 확실히 확인되지 않으면 작성된 글을 날리지 않도록 Chrome 창을 닫지 않고 유지!
            emit_log(app, "글 작성 완료 — 열려 있는 Chrome 창에서 [저장] 또는 [발행] 버튼을 직접 눌러 주세요.");
            handle.abort();
            std::mem::forget(browser);
            return Ok(PublishResult {
                success: true,
                manual_action_required: true,
                platform: "naver".to_string(),
                mode: "draft".to_string(),
                post_url: Some(write_url),
                message: "글 작성은 모두 완료되었으나 자동 임시저장 확인이 되지 않아 Chrome 창을 열어 두었습니다. 열려 있는 창 우측 상단의 [저장] 또는 [발행] 버튼만 눌러 마무리해 주세요.".to_string(),
                error: None,
            });
        }

        emit_log(app, "네이버 임시저장이 확인되었습니다.");
        let _ = browser.close().await;
        handle.abort();
        return Ok(PublishResult {
            success: true,
            manual_action_required: false,
            platform: "naver".to_string(),
            mode: "draft".to_string(),
            post_url: Some(write_url),
            message: "네이버 블로그 임시저장이 완료되었습니다.".to_string(),
            error: None,
        });
    }

    // 공개 발행 레이어 열기
    emit_log(app, "발행 설정 및 해시태그 입력 중...");
    let opened_layer: bool = page
        .evaluate(
            r#"(() => {
                const btn = document.querySelector('button.publish_btn__m9KHH, button[class*="publish_btn"], button.publish_btn');
                if (btn) { btn.click(); return true; }
                const btns = Array.from(document.querySelectorAll('header button, button'));
                const pub = btns.find(b => b.offsetParent !== null && (b.textContent || '').trim() === '발행');
                if (pub) { pub.click(); return true; }
                return false;
            })()"#,
        )
        .await
        .ok()
        .and_then(|v| v.into_value().ok())
        .unwrap_or(false);
    sleep(Duration::from_millis(1200)).await;

    // 해시태그 입력
    if opened_layer && !task.hashtags.is_empty() {
        let _ = page
            .evaluate(
                r#"(() => {
                    const inp = document.querySelector('input[placeholder*="태그"], .tag_input__P2k1A input, input[class*="tag"]');
                    if (inp) { inp.focus(); inp.click(); }
                })()"#,
            )
            .await;
        sleep(Duration::from_millis(300)).await;
        for tag in task.hashtags.iter().take(15) {
            let clean = tag.trim().trim_start_matches('#');
            if !clean.is_empty() {
                insert_text_cdp(&page, clean).await?;
                press_enter(&page).await?;
            }
        }
    }

    // 최종 발행 버튼 클릭
    emit_log(app, "최종 발행 버튼 클릭 중...");
    let pub_clicked: bool = if opened_layer {
        page.evaluate(
            r#"(() => {
                const sels = [
                    'button.confirm_btn__WEaBq',
                    'button[class*="confirm_btn"]',
                    'button[data-testid="seOnePublishBtn"]'
                ];
                for (const s of sels) {
                    const b = document.querySelector(s);
                    if (b && b.offsetParent !== null) { b.click(); return true; }
                }
                const btns = Array.from(document.querySelectorAll('button'));
                const pub = btns.reverse().find(b => b.offsetParent !== null && (b.textContent || '').trim() === '발행');
                if (pub) { pub.click(); return true; }
                return false;
            })()"#,
        )
        .await
        .ok()
        .and_then(|v| v.into_value().ok())
        .unwrap_or(false)
    } else {
        false
    };

    // 발행 완료 URL 이동 대기 (최대 15초)
    let mut final_url = None;
    if pub_clicked {
        for _ in 0..30 {
            sleep(Duration::from_millis(500)).await;
            let u = page.url().await.ok().flatten().unwrap_or_default();
            if !u.contains("postwrite") && u.contains("blog.naver.com") {
                final_url = Some(u);
                break;
            }
        }
    }

    let _ = backup_cookies(&page, &dir, NAVER_COOKIE_FILE, NAVER_DOMAINS).await;

    if final_url.is_none() {
        // 발행 완료 URL 이동이 확인되지 않으면 작성된 글을 보존하기 위해 Chrome 창을 열어 둔 채 안내!
        emit_log(app, "글 작성 완료 — 열려 있는 Chrome 창에서 [발행] 버튼만 눌러 마무리해 주세요.");
        handle.abort();
        std::mem::forget(browser);
        return Ok(PublishResult {
            success: true,
            manual_action_required: true,
            platform: "naver".to_string(),
            mode: "publish".to_string(),
            post_url: Some(write_url),
            message: "글 작성은 모두 완료되었으나 최종 발행 확인이 되지 않아 Chrome 창을 열어 두었습니다. 열려 있는 창에서 [발행] 버튼만 눌러 마무리해 주세요.".to_string(),
            error: None,
        });
    }

    let _ = browser.close().await;
    handle.abort();

    emit_log(app, "네이버 블로그 발행이 완료되었습니다.");
    Ok(PublishResult {
        success: true,
        manual_action_required: false,
        platform: "naver".to_string(),
        mode: "publish".to_string(),
        post_url: final_url,
        message: "네이버 블로그 공개 발행이 완료되었습니다.".to_string(),
        error: None,
    })
}
