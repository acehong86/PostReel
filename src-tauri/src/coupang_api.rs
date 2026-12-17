use anyhow::{anyhow, Result};
use chrono::Utc;
use hmac::{Hmac, Mac};
use serde::{Deserialize, Serialize};
use sha2::Sha256;
use std::collections::HashMap;
use std::sync::Mutex;
use std::time::{Duration, Instant};

type HmacSha256 = Hmac<Sha256>;

const COUPANG_API_DOMAIN: &str = "https://api-gateway.coupang.com";
const KEYRING_SERVICE: &str = "PostReel.CoupangPartners";
const MIN_REQUEST_INTERVAL: Duration = Duration::from_millis(1200);
const CACHE_TTL: Duration = Duration::from_secs(600);

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CoupangApiStatus {
    pub configured: bool,
    pub access_key_masked: Option<String>,
    pub message: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CoupangProductItem {
    pub product_id: i64,
    pub product_name: String,
    pub product_price: i64,
    pub product_image: String,
    pub product_url: String,
    pub category_name: String,
    pub is_rocket: bool,
    pub is_free_shipping: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CoupangDeeplinkResult {
    pub original_url: String,
    pub shorten_url: String,
    pub landing_url: String,
}

struct CachedProducts {
    inserted_at: Instant,
    items: Vec<CoupangProductItem>,
}

pub struct CoupangApiState {
    last_call: Mutex<Option<Instant>>,
    cache: Mutex<HashMap<String, CachedProducts>>,
}

impl Default for CoupangApiState {
    fn default() -> Self {
        Self {
            last_call: Mutex::new(None),
            cache: Mutex::new(HashMap::new()),
        }
    }
}

impl CoupangApiState {
    fn check_rate_limit(&self) -> Result<()> {
        let mut guard = self
            .last_call
            .lock()
            .map_err(|_| anyhow!("내부 상태 잠금 오류"))?;
        if let Some(prev) = *guard {
            if prev.elapsed() < MIN_REQUEST_INTERVAL {
                return Err(anyhow!(
                    "쿠팡 파트너스 API 과다 호출 방지를 위해 잠시 후(1~2초 뒤) 다시 시도해 주세요."
                ));
            }
        }
        *guard = Some(Instant::now());
        Ok(())
    }

    fn get_cached(&self, key: &str) -> Option<Vec<CoupangProductItem>> {
        let mut guard = self.cache.lock().ok()?;
        if let Some(entry) = guard.get(key) {
            if entry.inserted_at.elapsed() < CACHE_TTL {
                return Some(entry.items.clone());
            }
            guard.remove(key);
        }
        None
    }

    fn put_cache(&self, key: String, items: Vec<CoupangProductItem>) {
        if let Ok(mut guard) = self.cache.lock() {
            if guard.len() > 30 {
                guard.retain(|_, v| v.inserted_at.elapsed() < CACHE_TTL);
            }
            guard.insert(
                key,
                CachedProducts {
                    inserted_at: Instant::now(),
                    items,
                },
            );
        }
    }
}

fn safe_profile_key(profile_id: &str) -> Result<String> {
    let safe: String = profile_id
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || *c == '-' || *c == '_')
        .collect();
    if safe.is_empty() {
        return Err(anyhow!("유효하지 않은 프로필 ID입니다."));
    }
    Ok(safe)
}

fn entry_for(profile_id: &str, suffix: &str) -> Result<keyring::Entry> {
    let key = format!("coupang_{}_{}", suffix, safe_profile_key(profile_id)?);
    keyring::Entry::new(KEYRING_SERVICE, &key)
        .map_err(|e| anyhow!("OS 자격 증명 저장소 초기화 실패: {}", e))
}

fn mask_key(k: &str) -> String {
    let chars: Vec<char> = k.chars().collect();
    if chars.len() <= 8 {
        return "****".to_string();
    }
    let head: String = chars[..4].iter().collect();
    let tail: String = chars[chars.len() - 4..].iter().collect();
    format!("{}****{}", head, tail)
}

pub fn save_coupang_api_keys(profile_id: &str, access_key: &str, secret_key: &str) -> Result<CoupangApiStatus> {
    let ak = access_key.trim();
    let sk = secret_key.trim();
    if ak.is_empty() || sk.is_empty() {
        return Err(anyhow!("Access Key와 Secret Key를 모두 입력해 주세요."));
    }
    if ak.chars().any(|c| c.is_control() || c.is_whitespace())
        || sk.chars().any(|c| c.is_control() || c.is_whitespace())
    {
        return Err(anyhow!("API 키에 공백이나 줄바꿈을 포함할 수 없습니다."));
    }
    entry_for(profile_id, "ak")?
        .set_password(ak)
        .map_err(|e| anyhow!("Access Key 저장 실패: {}", e))?;
    entry_for(profile_id, "sk")?
        .set_password(sk)
        .map_err(|e| anyhow!("Secret Key 저장 실패: {}", e))?;

    Ok(CoupangApiStatus {
        configured: true,
        access_key_masked: Some(mask_key(ak)),
        message: format!("쿠팡파트너스 API 키가 OS 자격 증명 저장소에 저장되었습니다 ({}).", mask_key(ak)),
    })
}

pub fn delete_coupang_api_keys(profile_id: &str) -> Result<()> {
    for suffix in ["ak", "sk"] {
        match entry_for(profile_id, suffix)?.delete_credential() {
            Ok(()) | Err(keyring::Error::NoEntry) => {}
            Err(e) => return Err(anyhow!("API 키 삭제 실패: {}", e)),
        }
    }
    Ok(())
}

pub fn get_coupang_api_status(profile_id: &str) -> CoupangApiStatus {
    let ak = entry_for(profile_id, "ak")
        .ok()
        .and_then(|e| e.get_password().ok())
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());
    let has_sk = entry_for(profile_id, "sk")
        .ok()
        .and_then(|e| e.get_password().ok())
        .map(|s| !s.trim().is_empty())
        .unwrap_or(false);

    match (ak, has_sk) {
        (Some(k), true) => {
            let masked = mask_key(&k);
            CoupangApiStatus {
                configured: true,
                access_key_masked: Some(masked.clone()),
                message: format!("연동됨 ({}) — Secret Key는 OS 자격 증명 저장소에 안전 보관 중", masked),
            }
        }
        _ => CoupangApiStatus {
            configured: false,
            access_key_masked: None,
            message: "미설정 — 쿠팡파트너스 최종 승인(매출 15만 원) 후 발급받은 Access/Secret Key를 입력하세요.".to_string(),
        },
    }
}

fn load_keys(profile_id: &str) -> Result<(String, String)> {
    let ak = entry_for(profile_id, "ak")?
        .get_password()
        .map_err(|_| anyhow!("저장된 쿠팡파트너스 API 키가 없습니다. [프로필 · 연동 설정]에서 먼저 저장해 주세요."))?;
    let sk = entry_for(profile_id, "sk")?
        .get_password()
        .map_err(|_| anyhow!("저장된 쿠팡파트너스 Secret Key가 없습니다. [프로필 · 연동 설정]에서 먼저 저장해 주세요."))?;
    Ok((ak.trim().to_string(), sk.trim().to_string()))
}

fn sanitize_err(raw: &str, ak: &str, sk: &str) -> String {
    let mut out = raw.to_string();
    if !sk.is_empty() {
        out = out.replace(sk, "[REDACTED_SECRET]");
    }
    if !ak.is_empty() {
        out = out.replace(ak, "[REDACTED_KEY]");
    }
    out
}

/// 쿠팡파트너스 공식 HMAC-SHA256 Authorization 헤더 생성
/// Format: CEA algorithm=HmacSHA256, access-key={ak}, signed-date={yyMMddTHHmmssZ}, signature={hex}
pub fn generate_hmac_auth(
    method: &str,
    path: &str,
    query: &str,
    access_key: &str,
    secret_key: &str,
    signed_date_override: Option<&str>,
) -> Result<String> {
    let signed_date = match signed_date_override {
        Some(d) => d.to_string(),
        None => Utc::now().format("%y%m%dT%H%M%SZ").to_string(),
    };
    let message = format!("{}{}{}{}", signed_date, method, path, query);
    let mut mac = HmacSha256::new_from_slice(secret_key.as_bytes())
        .map_err(|_| anyhow!("HMAC 키 초기화 실패"))?;
    mac.update(message.as_bytes());
    let signature = hex::encode(mac.finalize().into_bytes());
    Ok(format!(
        "CEA algorithm=HmacSHA256, access-key={}, signed-date={}, signature={}",
        access_key, signed_date, signature
    ))
}

fn build_client() -> Result<reqwest::Client> {
    reqwest::Client::builder()
        .timeout(Duration::from_secs(20))
        .user_agent("PostReel/0.1.7")
        .build()
        .map_err(|e| anyhow!("HTTP 클라이언트 생성 실패: {}", e))
}

fn parse_product_list(json: &serde_json::Value) -> Vec<CoupangProductItem> {
    let arr = json
        .get("data")
        .and_then(|d| {
            d.get("productData")
                .and_then(|p| p.as_array())
                .or_else(|| d.as_array())
        })
        .cloned()
        .unwrap_or_default();

    arr.into_iter()
        .filter_map(|v| {
            let url = v.get("productUrl")?.as_str()?.trim().to_string();
            let name = v.get("productName")?.as_str()?.trim().to_string();
            if url.is_empty() || name.is_empty() {
                return None;
            }
            Some(CoupangProductItem {
                product_id: v.get("productId").and_then(|x| x.as_i64()).unwrap_or(0),
                product_name: name,
                product_price: v.get("productPrice").and_then(|x| x.as_i64()).unwrap_or(0),
                product_image: v
                    .get("productImage")
                    .and_then(|x| x.as_str())
                    .unwrap_or("")
                    .to_string(),
                product_url: url,
                category_name: v
                    .get("categoryName")
                    .and_then(|x| x.as_str())
                    .unwrap_or("")
                    .to_string(),
                is_rocket: v.get("isRocket").and_then(|x| x.as_bool()).unwrap_or(false),
                is_free_shipping: v
                    .get("isFreeShipping")
                    .and_then(|x| x.as_bool())
                    .unwrap_or(false),
            })
        })
        .collect()
}

fn extract_api_error(json: &serde_json::Value, status: reqwest::StatusCode, ak: &str, sk: &str) -> String {
    let r_msg = json
        .get("rMessage")
        .or_else(|| json.get("message"))
        .and_then(|m| m.as_str())
        .unwrap_or("");
    let base = if status.as_u16() == 429 {
        "쿠팡 파트너스 API 호출 한도를 초과했습니다 (429). 잠시 후 다시 시도해 주세요.".to_string()
    } else if r_msg.contains("signature is expired") {
        "HMAC 서명 시간 만료 오류입니다. PC 시스템 시계가 정확한지 확인해 주세요.".to_string()
    } else if !r_msg.is_empty() {
        format!("쿠팡 API 오류 (HTTP {}): {}", status.as_u16(), r_msg)
    } else {
        format!("쿠팡 API 요청 실패 (HTTP {})", status.as_u16())
    };
    sanitize_err(&base, ak, sk)
}

pub async fn search_products(
    state: &CoupangApiState,
    profile_id: &str,
    keyword: &str,
    limit: Option<u32>,
    sub_id: Option<String>,
) -> Result<Vec<CoupangProductItem>> {
    let kw = keyword.trim();
    if kw.is_empty() {
        return Err(anyhow!("검색 키워드를 입력해 주세요."));
    }
    let lim = limit.unwrap_or(8).clamp(1, 10);
    let sub = sub_id.unwrap_or_default().trim().to_string();
    let cache_key = format!("search:{}:{}:{}:{}", profile_id, kw, lim, sub);
    if let Some(cached) = state.get_cached(&cache_key) {
        return Ok(cached);
    }

    state.check_rate_limit()?;
    let (ak, sk) = load_keys(profile_id)?;
    let path = "/v2/providers/affiliate_open_api/apis/openapi/products/search";

    let mut pairs: Vec<(&str, String)> = vec![
        ("keyword", kw.to_string()),
        ("limit", lim.to_string()),
    ];
    if !sub.is_empty() {
        pairs.push(("subId", sub));
    }
    let query: String = url::form_urlencoded::Serializer::new(String::new())
        .extend_pairs(&pairs)
        .finish();

    let auth = generate_hmac_auth("GET", path, &query, &ak, &sk, None)?;
    let full_url = format!("{}{}?{}", COUPANG_API_DOMAIN, path, query);

    let resp = build_client()?
        .get(&full_url)
        .header("Authorization", auth)
        .send()
        .await
        .map_err(|e| anyhow!("{}", sanitize_err(&e.to_string(), &ak, &sk)))?;

    let status = resp.status();
    let json: serde_json::Value = resp.json().await.unwrap_or_default();
    if !status.is_success() || json.get("rCode").and_then(|c| c.as_str()) != Some("0") {
        return Err(anyhow!("{}", extract_api_error(&json, status, &ak, &sk)));
    }

    let items = parse_product_list(&json);
    state.put_cache(cache_key, items.clone());
    Ok(items)
}

pub async fn get_goldbox_products(
    state: &CoupangApiState,
    profile_id: &str,
    sub_id: Option<String>,
) -> Result<Vec<CoupangProductItem>> {
    let sub = sub_id.unwrap_or_default().trim().to_string();
    let cache_key = format!("goldbox:{}:{}", profile_id, sub);
    if let Some(cached) = state.get_cached(&cache_key) {
        return Ok(cached);
    }

    state.check_rate_limit()?;
    let (ak, sk) = load_keys(profile_id)?;
    let path = "/v2/providers/affiliate_open_api/apis/openapi/products/goldbox";
    let query = if sub.is_empty() {
        String::new()
    } else {
        url::form_urlencoded::Serializer::new(String::new())
            .append_pair("subId", &sub)
            .finish()
    };

    let auth = generate_hmac_auth("GET", path, &query, &ak, &sk, None)?;
    let full_url = if query.is_empty() {
        format!("{}{}", COUPANG_API_DOMAIN, path)
    } else {
        format!("{}{}?{}", COUPANG_API_DOMAIN, path, query)
    };

    let resp = build_client()?
        .get(&full_url)
        .header("Authorization", auth)
        .send()
        .await
        .map_err(|e| anyhow!("{}", sanitize_err(&e.to_string(), &ak, &sk)))?;

    let status = resp.status();
    let json: serde_json::Value = resp.json().await.unwrap_or_default();
    if !status.is_success() || json.get("rCode").and_then(|c| c.as_str()) != Some("0") {
        return Err(anyhow!("{}", extract_api_error(&json, status, &ak, &sk)));
    }

    let items = parse_product_list(&json);
    state.put_cache(cache_key, items.clone());
    Ok(items)
}

pub async fn convert_deeplink(
    state: &CoupangApiState,
    profile_id: &str,
    coupang_url: &str,
    sub_id: Option<String>,
) -> Result<CoupangDeeplinkResult> {
    let raw = coupang_url.trim();
    if raw.is_empty() {
        return Err(anyhow!("변환할 쿠팡 상품 URL을 입력해 주세요."));
    }
    let parsed = url::Url::parse(raw).map_err(|_| anyhow!("올바른 URL 형식이 아닙니다."))?;
    if parsed.scheme() != "https" {
        return Err(anyhow!("https:// 로 시작하는 쿠팡 상품 URL만 변환할 수 있습니다."));
    }
    let host = parsed.host_str().unwrap_or("").to_lowercase();
    if host != "coupang.com" && !host.ends_with(".coupang.com") && host != "coupa.ng" {
        return Err(anyhow!(
            "쿠팡 도메인(coupang.com) 상품 URL만 딥링크로 변환할 수 있습니다."
        ));
    }

    state.check_rate_limit()?;
    let (ak, sk) = load_keys(profile_id)?;
    let path = "/v2/providers/affiliate_open_api/apis/openapi/v1/deeplink";
    let auth = generate_hmac_auth("POST", path, "", &ak, &sk, None)?;
    let full_url = format!("{}{}", COUPANG_API_DOMAIN, path);

    let sub = sub_id.unwrap_or_default().trim().to_string();
    let body = if sub.is_empty() {
        serde_json::json!({ "coupangUrls": [raw] })
    } else {
        serde_json::json!({ "coupangUrls": [raw], "subId": sub })
    };

    let resp = build_client()?
        .post(&full_url)
        .header("Authorization", auth)
        .json(&body)
        .send()
        .await
        .map_err(|e| anyhow!("{}", sanitize_err(&e.to_string(), &ak, &sk)))?;

    let status = resp.status();
    let json: serde_json::Value = resp.json().await.unwrap_or_default();
    if !status.is_success() || json.get("rCode").and_then(|c| c.as_str()) != Some("0") {
        return Err(anyhow!("{}", extract_api_error(&json, status, &ak, &sk)));
    }

    let first = json
        .get("data")
        .and_then(|d| d.as_array())
        .and_then(|a| a.first())
        .ok_or_else(|| anyhow!("딥링크 변환 결과가 비어 있습니다."))?;

    let shorten_url = first
        .get("shortenUrl")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .trim()
        .to_string();
    if shorten_url.is_empty() {
        return Err(anyhow!("딥링크 단축 URL이 반환되지 않았습니다."));
    }

    Ok(CoupangDeeplinkResult {
        original_url: first
            .get("originalUrl")
            .and_then(|v| v.as_str())
            .unwrap_or(raw)
            .to_string(),
        shorten_url,
        landing_url: first
            .get("landingUrl")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn hmac_header_matches_coupang_spec_format() {
        let auth = generate_hmac_auth(
            "POST",
            "/v2/providers/affiliate_open_api/apis/openapi/v1/deeplink",
            "",
            "TEST_ACCESS",
            "TEST_SECRET",
            Some("261217T100000Z"),
        )
        .expect("hmac generation");
        assert!(auth.starts_with(
            "CEA algorithm=HmacSHA256, access-key=TEST_ACCESS, signed-date=261217T100000Z, signature="
        ));
        let sig = auth.split("signature=").nth(1).unwrap();
        assert_eq!(sig.len(), 64);
    }
}
