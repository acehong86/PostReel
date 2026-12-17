use anyhow::{Context, Result};
use chrono::Utc;
use serde::{Deserialize, Serialize};
use std::fs;
use std::path::PathBuf;
use uuid::Uuid;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BlogProfile {
    pub id: String,
    pub profile_name: String,
    /// "business" | "reviewer"
    pub persona_mode: String,
    pub default_industry: String,
    pub brand_name: String,
    pub author_name: String,
    pub role_title: String,
    pub region: String,
    pub phone: String,
    pub link: String,
    #[serde(default)]
    pub kakao_link: String,
    #[serde(default)]
    pub youtube_link: String,
    #[serde(default)]
    pub instagram_link: String,
    #[serde(default)]
    pub homepage_link: String,
    pub cta_text: String,
    pub card_image_data_url: String,
    pub naver_blog_id: String,
    pub tistory_blog_name: String,
    #[serde(default)]
    pub threads_user_id: String,
    #[serde(default)]
    pub threads_handle: String,
    #[serde(default)]
    pub coupang_partner_link: String,
    #[serde(default)]
    pub coupang_sub_id: String,
    #[serde(default)]
    pub naver_creator_link: String,
    pub style_guide: String,
    pub style_source_url: String,
    pub card_theme: String,
    pub ai_watermark_text: String,
}

impl Default for BlogProfile {
    fn default() -> Self {
        Self {
            id: "default".to_string(),
            profile_name: "기본 블로그 프로필".to_string(),
            persona_mode: "business".to_string(),
            default_industry: "commerce".to_string(),
            brand_name: String::new(),
            author_name: String::new(),
            role_title: String::new(),
            region: String::new(),
            phone: String::new(),
            link: String::new(),
            kakao_link: String::new(),
            youtube_link: String::new(),
            instagram_link: String::new(),
            homepage_link: String::new(),
            cta_text: "자세한 내용은 댓글이나 링크로 편하게 문의해 주세요.".to_string(),
            card_image_data_url: String::new(),
            naver_blog_id: String::new(),
            tistory_blog_name: String::new(),
            threads_user_id: String::new(),
            threads_handle: String::new(),
            coupang_partner_link: String::new(),
            coupang_sub_id: String::new(),
            naver_creator_link: String::new(),
            style_guide: String::new(),
            style_source_url: String::new(),
            card_theme: "modern-dark".to_string(),
            ai_watermark_text: "AI 생성 이미지".to_string(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AppStateData {
    pub gemini_api_key: String,
    pub gemini_model: String,
    pub active_profile_id: String,
    pub publish_target: String, // "naver" | "tistory" | "both"
    pub profiles: Vec<BlogProfile>,
}

impl Default for AppStateData {
    fn default() -> Self {
        Self {
            gemini_api_key: String::new(),
            gemini_model: "gemini-3.5-flash-lite".to_string(),
            active_profile_id: "default".to_string(),
            publish_target: "naver".to_string(),
            profiles: vec![BlogProfile::default()],
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BlogDraftSummary {
    pub id: String,
    pub title: String,
    pub industry: String,
    pub category: String,
    pub profile_id: String,
    pub photo_count: usize,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BlogDraft {
    pub id: String,
    pub title: String,
    pub industry: String,
    pub category: String,
    pub topic: String,
    pub memo: String,
    pub profile_id: String,
    pub storyboard: serde_json::Value,
    pub photos: Vec<serde_json::Value>,
    #[serde(default)]
    pub affiliate: Option<serde_json::Value>,
    #[serde(default)]
    pub threads: Option<serde_json::Value>,
    pub updated_at: String,
}

pub fn app_data_dir() -> Result<PathBuf> {
    let base = dirs::data_local_dir()
        .or_else(dirs::home_dir)
        .context("로컬 데이터 경로를 찾을 수 없습니다.")?;
    let dir = base.join("PostReel");
    fs::create_dir_all(&dir)?;
    Ok(dir)
}

fn state_file_path() -> Result<PathBuf> {
    Ok(app_data_dir()?.join("app_state.json"))
}

fn drafts_dir() -> Result<PathBuf> {
    let dir = app_data_dir()?.join("drafts");
    fs::create_dir_all(&dir)?;
    Ok(dir)
}

pub fn load_app_state() -> Result<AppStateData> {
    let path = state_file_path()?;
    if !path.exists() {
        let def = AppStateData::default();
        save_app_state(&def)?;
        return Ok(def);
    }
    let raw = fs::read_to_string(&path)?;
    let mut state: AppStateData = serde_json::from_str(&raw).unwrap_or_default();
    if state.profiles.is_empty() {
        state.profiles.push(BlogProfile::default());
        state.active_profile_id = state.profiles[0].id.clone();
    }
    if !state.profiles.iter().any(|p| p.id == state.active_profile_id) {
        state.active_profile_id = state.profiles[0].id.clone();
    }
    Ok(state)
}

pub fn save_app_state(state: &AppStateData) -> Result<()> {
    let path = state_file_path()?;
    let json = serde_json::to_string_pretty(state)?;
    fs::write(path, json)?;
    Ok(())
}

pub fn list_drafts() -> Result<Vec<BlogDraftSummary>> {
    let dir = drafts_dir()?;
    let mut list = Vec::new();
    for entry in fs::read_dir(dir)? {
        let entry = entry?;
        let path = entry.path();
        if path.extension().and_then(|s| s.to_str()) != Some("json") {
            continue;
        }
        if let Ok(raw) = fs::read_to_string(&path) {
            if let Ok(draft) = serde_json::from_str::<BlogDraft>(&raw) {
                list.push(BlogDraftSummary {
                    id: draft.id,
                    title: draft.title,
                    industry: draft.industry,
                    category: draft.category,
                    profile_id: draft.profile_id,
                    photo_count: draft.photos.len(),
                    updated_at: draft.updated_at,
                });
            }
        }
    }
    list.sort_by(|a, b| b.updated_at.cmp(&a.updated_at));
    Ok(list)
}

pub fn save_draft(mut draft: BlogDraft) -> Result<BlogDraftSummary> {
    if draft.id.trim().is_empty() {
        draft.id = Uuid::new_v4().to_string();
    }
    draft.updated_at = Utc::now().to_rfc3339();
    let safe_id: String = draft
        .id
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || *c == '-' || *c == '_')
        .collect();
    let path = drafts_dir()?.join(format!("{}.json", safe_id));
    fs::write(&path, serde_json::to_string(&draft)?)?;
    Ok(BlogDraftSummary {
        id: draft.id,
        title: draft.title,
        industry: draft.industry,
        category: draft.category,
        profile_id: draft.profile_id,
        photo_count: draft.photos.len(),
        updated_at: draft.updated_at,
    })
}

pub fn load_draft(id: &str) -> Result<BlogDraft> {
    let safe_id: String = id
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || *c == '-' || *c == '_')
        .collect();
    let path = drafts_dir()?.join(format!("{}.json", safe_id));
    let raw = fs::read_to_string(&path).context("임시저장 원고를 찾을 수 없습니다.")?;
    let draft: BlogDraft = serde_json::from_str(&raw)?;
    Ok(draft)
}

pub fn delete_draft(id: &str) -> Result<()> {
    let safe_id: String = id
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || *c == '-' || *c == '_')
        .collect();
    let path = drafts_dir()?.join(format!("{}.json", safe_id));
    if path.exists() {
        fs::remove_file(path)?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn blog_draft_deserializes_legacy_json_without_affiliate_or_threads() {
        let legacy = r#"{
            "id": "legacy-1",
            "title": "기존 원고",
            "industry": "commerce",
            "category": "review",
            "topic": "테스트",
            "memo": "",
            "profileId": "default",
            "storyboard": {},
            "photos": [],
            "updatedAt": "2026-12-01T00:00:00Z"
        }"#;
        let parsed: BlogDraft = serde_json::from_str(legacy).expect("legacy draft must parse");
        assert_eq!(parsed.id, "legacy-1");
        assert!(parsed.affiliate.is_none());
        assert!(parsed.threads.is_none());
    }

    #[test]
    fn blog_draft_roundtrips_affiliate_and_threads_preserving_raw_url() {
        let raw_url = "https://link.coupang.com/a/abc123?lptag=AF12345&subid=test%201";
        let draft = BlogDraft {
            id: "aff-1".to_string(),
            title: "제휴 원고".to_string(),
            industry: "commerce".to_string(),
            category: "review".to_string(),
            topic: "상품 리뷰".to_string(),
            memo: String::new(),
            profile_id: "default".to_string(),
            storyboard: serde_json::json!({}),
            photos: vec![],
            affiliate: Some(serde_json::json!({
                "enabled": true,
                "keepDisclosureWithoutLink": false,
                "item": {
                    "program": "coupang",
                    "url": raw_url,
                    "productName": "테스트 상품",
                    "ctaLabel": "쿠팡에서 상품 확인하기",
                    "programConfirmed": true
                }
            })),
            threads: Some(serde_json::json!({
                "bodyText": "요약 본문",
                "replyText": "상품 링크입니다",
                "includeReplyLink": true
            })),
            updated_at: "2026-12-17T00:00:00Z".to_string(),
        };
        let serialized = serde_json::to_string(&draft).expect("serialize");
        let parsed: BlogDraft = serde_json::from_str(&serialized).expect("deserialize");
        assert_eq!(
            parsed.affiliate.as_ref().unwrap()["item"]["url"].as_str(),
            Some(raw_url)
        );
        assert_eq!(
            parsed.threads.as_ref().unwrap()["bodyText"].as_str(),
            Some("요약 본문")
        );
    }

    #[test]
    fn blog_draft_tolerates_unknown_or_corrupted_nested_affiliate_values() {
        let corrupted = r#"{
            "id": "corrupt-1",
            "title": "손상 테스트",
            "industry": "commerce",
            "category": "review",
            "topic": "",
            "memo": "",
            "profileId": "default",
            "storyboard": {},
            "photos": [],
            "affiliate": { "enabled": "invalid", "item": { "program": "unknown_enum" } },
            "threads": "not-an-object",
            "updatedAt": "2026-12-17T00:00:00Z"
        }"#;
        let parsed: BlogDraft = serde_json::from_str(corrupted)
            .expect("corrupted nested affiliate/threads must not drop draft");
        assert_eq!(parsed.id, "corrupt-1");
        assert!(parsed.affiliate.is_some());
    }
}
