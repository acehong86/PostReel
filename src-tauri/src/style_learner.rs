use anyhow::{anyhow, Result};
use regex::Regex;
use serde::{Deserialize, Serialize};
use std::time::Duration;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StyleSamplePost {
    pub title: String,
    pub url: String,
    pub text: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StyleSamplesResult {
    pub blog_id: String,
    pub samples: Vec<StyleSamplePost>,
}

pub fn extract_naver_blog_id(input: &str) -> Option<String> {
    let trimmed = input.trim();
    if trimmed.is_empty() {
        return None;
    }
    let id_re = Regex::new(r"^[A-Za-z0-9_-]{3,40}$").ok()?;
    if id_re.is_match(trimmed) {
        return Some(trimmed.to_string());
    }
    let url_re = Regex::new(r"(?i)blog\.naver\.com/([A-Za-z0-9_-]+)").ok()?;
    if let Some(cap) = url_re.captures(trimmed) {
        let cand = cap.get(1)?.as_str();
        if !matches!(
            cand.to_lowercase().as_str(),
            "postview.naver" | "postview.nhn" | "myblog.naver"
        ) {
            return Some(cand.to_string());
        }
    }
    let q_re = Regex::new(r"(?i)[?&]blogId=([A-Za-z0-9_-]+)").ok()?;
    if let Some(cap) = q_re.captures(trimmed) {
        return Some(cap.get(1)?.as_str().to_string());
    }
    None
}

fn extract_post_ref(input: &str) -> Option<(String, String)> {
    let path_re = Regex::new(r"(?i)blog\.naver\.com/([A-Za-z0-9_-]+)/(\d{5,})").ok()?;
    if let Some(cap) = path_re.captures(input) {
        return Some((cap[1].to_string(), cap[2].to_string()));
    }
    let bid_re = Regex::new(r"(?i)[?&]blogId=([A-Za-z0-9_-]+)").ok()?;
    let lno_re = Regex::new(r"(?i)[?&]logNo=(\d{5,})").ok()?;
    if let (Some(b), Some(l)) = (bid_re.captures(input), lno_re.captures(input)) {
        return Some((b[1].to_string(), l[1].to_string()));
    }
    None
}

fn strip_html_tags(input: &str) -> String {
    let tag_re = Regex::new(r"(?s)<[^>]+>").unwrap();
    let no_tags = tag_re.replace_all(input, " ");
    no_tags
        .replace("&nbsp;", " ")
        .replace("&amp;", "&")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&quot;", "\"")
        .replace("&#39;", "'")
        .replace('\u{200b}', "")
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
}

async fn fetch_mobile_post(
    client: &reqwest::Client,
    blog_id: &str,
    log_no: &str,
) -> Result<StyleSamplePost> {
    let url = format!("https://m.blog.naver.com/{}/{}", blog_id, log_no);
    let html = client
        .get(&url)
        .header(
            "User-Agent",
            "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1",
        )
        .send()
        .await?
        .text()
        .await?;

    let title_re = Regex::new(r#"(?i)<meta[^>]+property=["']og:title["'][^>]+content=["']([^"']+)["']"#)?;
    let title = title_re
        .captures(&html)
        .map(|c| strip_html_tags(&c[1]))
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| "제목 없음".to_string());

    // SmartEditor ONE 문단 추출
    let para_re = Regex::new(r#"(?s)<p[^>]*class=["'][^"']*se-text-paragraph[^"']*["'][^>]*>(.*?)</p>"#)?;
    let mut lines: Vec<String> = para_re
        .captures_iter(&html)
        .map(|c| strip_html_tags(&c[1]))
        .filter(|s| !s.is_empty())
        .collect();

    if lines.is_empty() {
        let generic_p = Regex::new(r"(?s)<p[^>]*>(.*?)</p>")?;
        lines = generic_p
            .captures_iter(&html)
            .map(|c| strip_html_tags(&c[1]))
            .filter(|s| s.chars().count() >= 10)
            .collect();
    }

    let text = lines.join("\n");
    if text.chars().count() < 80 {
        return Err(anyhow!("본문이 너무 짧아 문체 분석에 사용할 수 없습니다."));
    }

    let clipped: String = text.chars().take(2400).collect();
    Ok(StyleSamplePost {
        title,
        url,
        text: clipped,
    })
}

pub async fn collect_naver_style_samples(input: &str) -> Result<StyleSamplesResult> {
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(20))
        .build()?;

    if let Some((blog_id, log_no)) = extract_post_ref(input) {
        let post = fetch_mobile_post(&client, &blog_id, &log_no).await?;
        return Ok(StyleSamplesResult {
            blog_id,
            samples: vec![post],
        });
    }

    let blog_id = extract_naver_blog_id(input)
        .ok_or_else(|| anyhow!("올바른 네이버 블로그 주소 또는 블로그 ID를 입력해 주세요."))?;

    let rss_url = format!("https://rss.blog.naver.com/{}.xml", blog_id);
    let rss_xml = client
        .get(&rss_url)
        .header("User-Agent", "Mozilla/5.0 (Windows NT 10.0; Win64; x64)")
        .send()
        .await?
        .text()
        .await?;

    let link_re = Regex::new(r"<link>\s*(https?://blog\.naver\.com/[^<\s]+)\s*</link>")?;
    let mut refs = Vec::new();
    for cap in link_re.captures_iter(&rss_xml) {
        if let Some((bid, lno)) = extract_post_ref(&cap[1]) {
            if !refs.iter().any(|(_, existing)| existing == &lno) {
                refs.push((bid, lno));
            }
        }
        if refs.len() >= 10 {
            break;
        }
    }

    if refs.is_empty() {
        return Err(anyhow!(
            "블로그({})의 공개 글 목록(RSS)을 읽지 못했습니다. 비공개 블로그이거나 공개 글이 없을 수 있습니다.",
            blog_id
        ));
    }

    let mut samples = Vec::new();
    for (bid, lno) in refs {
        if let Ok(post) = fetch_mobile_post(&client, &bid, &lno).await {
            samples.push(post);
            if samples.len() >= 3 {
                break;
            }
        }
    }

    if samples.is_empty() {
        return Err(anyhow!(
            "문체를 분석할 수 있는 충분한 분량의 공개 글을 찾지 못했습니다."
        ));
    }

    Ok(StyleSamplesResult { blog_id, samples })
}
