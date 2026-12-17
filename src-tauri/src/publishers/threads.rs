use anyhow::{anyhow, Result};
use regex::Regex;
use serde::{Deserialize, Serialize};
use std::time::Duration;
use tokio::time::sleep;

const THREADS_GRAPH_BASE: &str = "https://graph.threads.net";
const KEYRING_SERVICE: &str = "PostReel.Threads";
const THREADS_MAX_CHARS: usize = 500;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ThreadsConnectionResult {
    pub ok: bool,
    pub user_id: Option<String>,
    pub username: Option<String>,
    pub post_quota_usage: Option<u64>,
    pub post_quota_total: Option<u64>,
    pub reply_quota_usage: Option<u64>,
    pub reply_quota_total: Option<u64>,
    pub message: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ThreadsContainerCreateResult {
    pub creation_id: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ThreadsContainerStatusResult {
    pub creation_id: String,
    pub status: String, // FINISHED | IN_PROGRESS | PUBLISHED | ERROR | EXPIRED | UNKNOWN
    pub error_message: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ThreadsPublishOutcome {
    /// "published" | "unknown" | "failed"
    pub status: String,
    pub post_id: Option<String>,
    pub recovered: bool,
    pub message: String,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ThreadsRefreshResult {
    pub ok: bool,
    pub expires_in_secs: Option<u64>,
    pub message: String,
}

fn keyring_account(profile_id: &str) -> Result<String> {
    let safe: String = profile_id
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || *c == '-' || *c == '_')
        .collect();
    if safe.is_empty() {
        return Err(anyhow!("유효하지 않은 프로필 ID입니다."));
    }
    Ok(format!("threads_token_{}", safe))
}

fn keyring_entry(profile_id: &str) -> Result<keyring::Entry> {
    let account = keyring_account(profile_id)?;
    keyring::Entry::new(KEYRING_SERVICE, &account)
        .map_err(|e| anyhow!("OS 자격 증명 저장소 초기화 실패: {}", e))
}

pub fn save_threads_token(profile_id: &str, token: &str) -> Result<()> {
    let trimmed = token.trim();
    if trimmed.is_empty() {
        return Err(anyhow!("액세스 토큰이 비어 있습니다."));
    }
    if trimmed.chars().any(|c| c.is_control() || c.is_whitespace()) {
        return Err(anyhow!("액세스 토큰에 공백이나 줄바꿈을 포함할 수 없습니다."));
    }
    let entry = keyring_entry(profile_id)?;
    entry
        .set_password(trimmed)
        .map_err(|e| anyhow!("OS 자격 증명 저장소에 토큰을 저장하지 못했습니다: {}", e))
}

pub fn delete_threads_token(profile_id: &str) -> Result<()> {
    let entry = keyring_entry(profile_id)?;
    match entry.delete_credential() {
        Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
        Err(e) => Err(anyhow!("OS 자격 증명 저장소에서 토큰을 삭제하지 못했습니다: {}", e)),
    }
}

pub fn has_threads_token(profile_id: &str) -> bool {
    keyring_entry(profile_id)
        .ok()
        .and_then(|e| e.get_password().ok())
        .map(|s| !s.trim().is_empty())
        .unwrap_or(false)
}

fn load_threads_token(profile_id: &str) -> Result<String> {
    let entry = keyring_entry(profile_id)?;
    let token = entry
        .get_password()
        .map_err(|_| anyhow!("저장된 Threads 액세스 토큰이 없습니다. [프로필 · 연동 설정]에서 토큰을 먼저 저장해 주세요."))?;
    let trimmed = token.trim().to_string();
    if trimmed.is_empty() {
        return Err(anyhow!("저장된 Threads 액세스 토큰이 비어 있습니다."));
    }
    Ok(trimmed)
}

/// 오류/로그 메시지에서 액세스 토큰과 URL 추적 쿼리 문자열(?...)을 제거합니다.
fn sanitize_message(raw: &str, secret_token: Option<&str>) -> String {
    let mut out = raw.to_string();
    if let Some(tok) = secret_token {
        if !tok.is_empty() {
            out = out.replace(tok, "[REDACTED_TOKEN]");
        }
    }
    if let Ok(re_query) = Regex::new(r"(https?://[^\s?]+)\?[^\s\x22\x27)]+") {
        out = re_query.replace_all(&out, "$1?[REDACTED_QUERY]").to_string();
    }
    if let Ok(re_tok) = Regex::new(r"(access_token=)[^&\s]+") {
        out = re_tok.replace_all(&out, "$1[REDACTED]").to_string();
    }
    out
}

fn is_emoji_scalar(ch: char) -> bool {
    let cp = ch as u32;
    matches!(
        cp,
        0x1F300..=0x1FAFF
            | 0x2600..=0x27BF
            | 0x1F1E6..=0x1F1FF
            | 0xFE00..=0xFE0F
            | 0x200D
    )
}

/// Meta Threads 500자 제한 보수적 계산 (이모지 스칼라는 UTF-8 바이트 수로 계산)
pub fn count_threads_chars(text: &str) -> usize {
    text.chars()
        .map(|ch| if is_emoji_scalar(ch) { ch.len_utf8() } else { 1 })
        .sum()
}

fn build_http_client(timeout_secs: u64) -> Result<reqwest::Client> {
    reqwest::Client::builder()
        .timeout(Duration::from_secs(timeout_secs))
        .user_agent("PostReel/0.1.7")
        .build()
        .map_err(|e| anyhow!("HTTP 클라이언트 생성 실패: {}", e))
}

fn extract_graph_error(body: &serde_json::Value, status: reqwest::StatusCode, token: &str) -> String {
    let msg = body
        .get("error")
        .and_then(|e| e.get("message"))
        .and_then(|m| m.as_str())
        .map(|s| s.to_string())
        .unwrap_or_else(|| format!("Threads API 요청 실패 (HTTP {})", status.as_u16()));
    let code = body
        .get("error")
        .and_then(|e| e.get("code"))
        .and_then(|c| c.as_i64());
    let formatted = match code {
        Some(190) => format!("액세스 토큰이 만료되었거나 유효하지 않습니다 (재인증 필요): {}", msg),
        Some(10) | Some(200) => format!("권한이 부족합니다 (threads_basic, threads_content_publish, threads_manage_replies 확인): {}", msg),
        Some(c) => format!("[코드 {}] {}", c, msg),
        None => msg,
    };
    sanitize_message(&formatted, Some(token))
}

pub async fn test_threads_connection(profile_id: &str) -> Result<ThreadsConnectionResult> {
    let token = load_threads_token(profile_id)?;
    let client = build_http_client(20)?;

    let me_url = format!("{}/v1.0/me?fields=id,username", THREADS_GRAPH_BASE);
    let me_resp = client
        .get(&me_url)
        .bearer_auth(&token)
        .send()
        .await
        .map_err(|e| anyhow!("{}", sanitize_message(&e.to_string(), Some(&token))))?;

    let me_status = me_resp.status();
    let me_json: serde_json::Value = me_resp.json().await.unwrap_or_default();
    if !me_status.is_success() {
        return Ok(ThreadsConnectionResult {
            ok: false,
            user_id: None,
            username: None,
            post_quota_usage: None,
            post_quota_total: None,
            reply_quota_usage: None,
            reply_quota_total: None,
            message: extract_graph_error(&me_json, me_status, &token),
        });
    }

    let user_id = me_json
        .get("id")
        .and_then(|v| v.as_str())
        .map(|s| s.to_string());
    let username = me_json
        .get("username")
        .and_then(|v| v.as_str())
        .map(|s| s.to_string());

    let mut post_quota_usage = None;
    let mut post_quota_total = None;
    let mut reply_quota_usage = None;
    let mut reply_quota_total = None;

    if let Some(uid) = &user_id {
        let limit_url = format!(
            "{}/v1.0/{}/threads_publishing_limit?fields=quota_usage,config,reply_quota_usage,reply_config",
            THREADS_GRAPH_BASE, uid
        );
        if let Ok(resp) = client.get(&limit_url).bearer_auth(&token).send().await {
            if resp.status().is_success() {
                if let Ok(j) = resp.json::<serde_json::Value>().await {
                    let row = j
                        .get("data")
                        .and_then(|d| d.as_array())
                        .and_then(|a| a.first())
                        .unwrap_or(&j);
                    post_quota_usage = row.get("quota_usage").and_then(|v| v.as_u64());
                    post_quota_total = row
                        .get("config")
                        .and_then(|c| c.get("quota_total"))
                        .and_then(|v| v.as_u64());
                    reply_quota_usage = row.get("reply_quota_usage").and_then(|v| v.as_u64());
                    reply_quota_total = row
                        .get("reply_config")
                        .and_then(|c| c.get("quota_total"))
                        .and_then(|v| v.as_u64());
                }
            }
        }
    }

    let handle_display = username
        .as_deref()
        .map(|u| format!("@{}", u))
        .unwrap_or_else(|| user_id.clone().unwrap_or_else(|| "알 수 없음".to_string()));
    let quota_note = match (post_quota_usage, post_quota_total) {
        (Some(u), Some(t)) => format!(" · 24시간 게시글 {}/{}", u, t),
        _ => String::new(),
    };
    let reply_note = match (reply_quota_usage, reply_quota_total) {
        (Some(u), Some(t)) => format!(", 답글 {}/{}", u, t),
        _ => String::new(),
    };

    Ok(ThreadsConnectionResult {
        ok: true,
        user_id,
        username,
        post_quota_usage,
        post_quota_total,
        reply_quota_usage,
        reply_quota_total,
        message: format!("연결 성공 — {}{}{}", handle_display, quota_note, reply_note),
    })
}

pub async fn refresh_threads_token(profile_id: &str) -> Result<ThreadsRefreshResult> {
    let token = load_threads_token(profile_id)?;
    let client = build_http_client(20)?;
    let url = format!("{}/refresh_access_token", THREADS_GRAPH_BASE);

    let resp = client
        .get(&url)
        .query(&[
            ("grant_type", "th_refresh_token"),
            ("access_token", token.as_str()),
        ])
        .send()
        .await
        .map_err(|e| anyhow!("{}", sanitize_message(&e.to_string(), Some(&token))))?;

    let status = resp.status();
    let json: serde_json::Value = resp.json().await.unwrap_or_default();
    if !status.is_success() {
        return Ok(ThreadsRefreshResult {
            ok: false,
            expires_in_secs: None,
            message: extract_graph_error(&json, status, &token),
        });
    }

    let new_token = json
        .get("access_token")
        .and_then(|v| v.as_str())
        .ok_or_else(|| anyhow!("갱신 응답에 새 액세스 토큰이 없습니다."))?;
    let expires_in = json.get("expires_in").and_then(|v| v.as_u64());

    save_threads_token(profile_id, new_token)?;

    let days = expires_in.map(|s| s / 86_400).unwrap_or(60);
    Ok(ThreadsRefreshResult {
        ok: true,
        expires_in_secs: expires_in,
        message: format!(
            "장기 토큰을 갱신해 OS 자격 증명 저장소에 반영했습니다 (약 {}일 유효 · 비공개 계정은 90일마다 재동의 필요).",
            days
        ),
    })
}

pub async fn create_threads_container(
    profile_id: &str,
    user_id: &str,
    text: &str,
    reply_to_id: Option<String>,
) -> Result<ThreadsContainerCreateResult> {
    let uid = user_id.trim();
    if uid.is_empty() || !uid.chars().all(|c| c.is_ascii_alphanumeric() || c == '_') {
        return Err(anyhow!("유효한 Threads 사용자 ID가 설정되지 않았습니다."));
    }
    let trimmed_text = text.trim();
    if trimmed_text.is_empty() {
        return Err(anyhow!("게시할 텍스트가 비어 있습니다."));
    }
    let char_count = count_threads_chars(trimmed_text);
    if char_count > THREADS_MAX_CHARS {
        return Err(anyhow!(
            "스레드 글자 수 제한({}자)을 초과했습니다 (현재 {}자).",
            THREADS_MAX_CHARS,
            char_count
        ));
    }

    let token = load_threads_token(profile_id)?;
    let client = build_http_client(25)?;
    let url = format!("{}/v1.0/{}/threads", THREADS_GRAPH_BASE, uid);

    let mut form: Vec<(&str, String)> = vec![
        ("media_type", "TEXT".to_string()),
        ("text", trimmed_text.to_string()),
    ];
    if let Some(reply_id) = reply_to_id {
        let clean_reply = reply_id.trim().to_string();
        if !clean_reply.is_empty() {
            form.push(("reply_to_id", clean_reply));
        }
    }

    let resp = client
        .post(&url)
        .bearer_auth(&token)
        .form(&form)
        .send()
        .await
        .map_err(|e| anyhow!("{}", sanitize_message(&e.to_string(), Some(&token))))?;

    let status = resp.status();
    let json: serde_json::Value = resp.json().await.unwrap_or_default();
    if !status.is_success() {
        return Err(anyhow!("{}", extract_graph_error(&json, status, &token)));
    }

    let creation_id = json
        .get("id")
        .and_then(|v| v.as_str())
        .map(|s| s.to_string())
        .ok_or_else(|| anyhow!("Threads 컨테이너 ID가 반환되지 않았습니다."))?;

    Ok(ThreadsContainerCreateResult { creation_id })
}

pub async fn check_threads_container(
    profile_id: &str,
    creation_id: &str,
) -> Result<ThreadsContainerStatusResult> {
    let cid = creation_id.trim();
    if cid.is_empty() {
        return Err(anyhow!("조회할 컨테이너 ID가 비어 있습니다."));
    }
    let token = load_threads_token(profile_id)?;
    let client = build_http_client(20)?;
    check_container_inner(&client, &token, cid).await
}

async fn check_container_inner(
    client: &reqwest::Client,
    token: &str,
    creation_id: &str,
) -> Result<ThreadsContainerStatusResult> {
    let url = format!(
        "{}/v1.0/{}?fields=status,error_message",
        THREADS_GRAPH_BASE, creation_id
    );
    let resp = client
        .get(&url)
        .bearer_auth(token)
        .send()
        .await
        .map_err(|e| anyhow!("{}", sanitize_message(&e.to_string(), Some(token))))?;

    let status_code = resp.status();
    let json: serde_json::Value = resp.json().await.unwrap_or_default();
    if !status_code.is_success() {
        return Err(anyhow!("{}", extract_graph_error(&json, status_code, token)));
    }

    let status = json
        .get("status")
        .and_then(|v| v.as_str())
        .unwrap_or("UNKNOWN")
        .to_uppercase();
    let error_message = json
        .get("error_message")
        .and_then(|v| v.as_str())
        .map(|s| sanitize_message(s, Some(token)));

    Ok(ThreadsContainerStatusResult {
        creation_id: creation_id.to_string(),
        status,
        error_message,
    })
}

async fn call_threads_publish(
    client: &reqwest::Client,
    token: &str,
    user_id: &str,
    creation_id: &str,
) -> Result<String> {
    let url = format!("{}/v1.0/{}/threads_publish", THREADS_GRAPH_BASE, user_id);
    let resp = client
        .post(&url)
        .bearer_auth(token)
        .form(&[("creation_id", creation_id)])
        .send()
        .await
        .map_err(|e| anyhow!("{}", sanitize_message(&e.to_string(), Some(token))))?;

    let status = resp.status();
    let json: serde_json::Value = resp.json().await.unwrap_or_default();
    if !status.is_success() {
        return Err(anyhow!("{}", extract_graph_error(&json, status, token)));
    }

    json.get("id")
        .and_then(|v| v.as_str())
        .map(|s| s.to_string())
        .ok_or_else(|| anyhow!("Threads 게시 응답에 게시물 ID가 없습니다."))
}

/// 컨테이너 상태를 조회한 뒤 FINISHED이면 게시, PUBLISHED이면 동일 creation_id로 기존 게시물 ID를 복구합니다.
/// 네트워크 타임아웃/응답 유실 시 status="unknown"을 반환하여 호출자가 중복 생성 없이 복구할 수 있게 합니다.
pub async fn publish_threads_container(
    profile_id: &str,
    user_id: &str,
    creation_id: &str,
) -> Result<ThreadsPublishOutcome> {
    let uid = user_id.trim();
    let cid = creation_id.trim();
    if uid.is_empty() || cid.is_empty() {
        return Err(anyhow!("Threads 사용자 ID 또는 컨테이너 ID가 비어 있습니다."));
    }

    let token = load_threads_token(profile_id)?;
    let client = build_http_client(30)?;

    // 제한된 재조회 루프 (IN_PROGRESS 대기: 최대 5회, 약 8초)
    let mut container_status = String::from("UNKNOWN");
    let mut container_err: Option<String> = None;

    for attempt in 0..5 {
        match check_container_inner(&client, &token, cid).await {
            Ok(info) => {
                container_status = info.status;
                container_err = info.error_message;
                if container_status != "IN_PROGRESS" {
                    break;
                }
            }
            Err(e) => {
                return Ok(ThreadsPublishOutcome {
                    status: "unknown".to_string(),
                    post_id: None,
                    recovered: false,
                    message: "컨테이너 상태 조회 중 응답을 확인하지 못했습니다. [상태 복구 확인]으로 다시 조회해 주세요."
                        .to_string(),
                    error: Some(e.to_string()),
                });
            }
        }
        if attempt < 4 {
            sleep(Duration::from_millis(1800)).await;
        }
    }

    match container_status.as_str() {
        "PUBLISHED" => match call_threads_publish(&client, &token, uid, cid).await {
            Ok(post_id) => Ok(ThreadsPublishOutcome {
                status: "published".to_string(),
                post_id: Some(post_id),
                recovered: true,
                message: "이미 게시된 컨테이너의 기존 게시물 ID를 복구했습니다 (중복 게시 방지).".to_string(),
                error: None,
            }),
            Err(e) => Ok(ThreadsPublishOutcome {
                status: "unknown".to_string(),
                post_id: None,
                recovered: false,
                message: "컨테이너는 PUBLISHED 상태이나 게시물 ID 복구에 실패했습니다.".to_string(),
                error: Some(e.to_string()),
            }),
        },
        "FINISHED" => match call_threads_publish(&client, &token, uid, cid).await {
            Ok(post_id) => Ok(ThreadsPublishOutcome {
                status: "published".to_string(),
                post_id: Some(post_id),
                recovered: false,
                message: "Threads 게시가 완료되었습니다.".to_string(),
                error: None,
            }),
            Err(e) => Ok(ThreadsPublishOutcome {
                status: "unknown".to_string(),
                post_id: None,
                recovered: false,
                message: "게시 요청 응답을 확정하지 못했습니다. 중복 게시를 막기 위해 [상태 복구 확인]을 먼저 눌러 주세요."
                    .to_string(),
                error: Some(e.to_string()),
            }),
        },
        "ERROR" | "EXPIRED" => Ok(ThreadsPublishOutcome {
            status: "failed".to_string(),
            post_id: None,
            recovered: false,
            message: format!("Threads 컨테이너 처리 실패 ({})", container_status),
            error: container_err.or_else(|| Some(format!("컨테이너 상태: {}", container_status))),
        }),
        "IN_PROGRESS" => Ok(ThreadsPublishOutcome {
            status: "unknown".to_string(),
            post_id: None,
            recovered: false,
            message: "컨테이너가 아직 처리 중(IN_PROGRESS)입니다. 잠시 후 [상태 복구 확인]을 눌러 게시를 이어가세요."
                .to_string(),
            error: None,
        }),
        other => Ok(ThreadsPublishOutcome {
            status: "unknown".to_string(),
            post_id: None,
            recovered: false,
            message: format!("예상치 못한 컨테이너 상태({})입니다. 상태를 확인해 주세요.", other),
            error: container_err,
        }),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sanitize_strips_secret_token_and_affiliate_query() {
        let raw = "failed GET https://link.coupang.com/a/abc?lptag=AF123&subid=foo with token SECRET_TOK_999";
        let clean = sanitize_message(raw, Some("SECRET_TOK_999"));
        assert!(!clean.contains("SECRET_TOK_999"));
        assert!(!clean.contains("lptag=AF123"));
        assert!(clean.contains("[REDACTED_TOKEN]"));
        assert!(clean.contains("[REDACTED_QUERY]"));
    }

    #[test]
    fn count_threads_chars_counts_emoji_by_utf8_bytes() {
        assert_eq!(count_threads_chars("가나다"), 3);
        assert_eq!(count_threads_chars("🔥"), 4);
        assert_eq!(count_threads_chars("안녕🔥"), 6);
    }
}
