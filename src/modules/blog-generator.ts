import type { BlogProfile, PhotoItem, RefPage, Storyboard, StyleSamplesResult } from './types';
import { tauriInvoke } from './types';
import { buildBlogPrompt, buildStyleAnalysisPrompt } from './prompts';

const PREFERRED_TEXT_MODELS = [
  'gemini-3.8-flash',
  'gemini-3.8-flash-lite',
  'gemini-3.5-flash',
  'gemini-3.5-flash-lite',
  'gemini-3.0-flash',
  'gemini-2.5-flash',
];

function sortByNewestGemini(models: string[]): string[] {
  const score = (name: string) => {
    const m = name.match(/gemini-(\d+(?:\.\d+)?)/i);
    const ver = m ? parseFloat(m[1]) : 0;
    const isFlash = /flash/i.test(name) ? 0.05 : 0;
    const isPreview = /preview|exp/i.test(name) ? -0.02 : 0;
    return ver + isFlash + isPreview;
  };
  return models.slice().sort((a, b) => score(b) - score(a));
}

export async function resolveTextModels(apiKey: string, preferred?: string): Promise<string[]> {
  const base = preferred?.trim() ? [preferred.trim(), ...PREFERRED_TEXT_MODELS] : [...PREFERRED_TEXT_MODELS];
  const unique = Array.from(new Set(base));
  try {
    const resp = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models?pageSize=200&key=${encodeURIComponent(apiKey)}`
    );
    if (!resp.ok) return unique;
    const data = await resp.json();
    const avail: string[] = sortByNewestGemini(
      (data.models || [])
        .filter(
          (m: { name?: string; supportedGenerationMethods?: string[] }) =>
            /gemini/i.test(m.name || '') &&
            !/image|tts|embedding|aqa|vision|robotics|computer-use/i.test(m.name || '') &&
            (m.supportedGenerationMethods || []).includes('generateContent')
        )
        .map((m: { name: string }) => m.name.replace(/^models\//, ''))
    );
    const ordered = unique.filter((m) => avail.includes(m));
    const extras = avail.filter((m) => !ordered.includes(m) && /flash/i.test(m));
    const merged = [...ordered, ...extras];
    return merged.length ? merged.slice(0, 8) : unique;
  } catch {
    return unique;
  }
}

export async function callGeminiJson<T>(opts: {
  apiKey: string;
  preferredModel?: string;
  parts: unknown[];
  temperature?: number;
}): Promise<{ data: T; model: string }> {
  const models = await resolveTextModels(opts.apiKey, opts.preferredModel);
  let lastErr: Error | null = null;

  for (const model of models) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 100000);
    try {
      const resp = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(opts.apiKey)}`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            contents: [{ parts: opts.parts }],
            generationConfig: {
              responseMimeType: 'application/json',
              temperature: opts.temperature ?? 0.4,
            },
          }),
          signal: ctrl.signal,
        }
      );

      if (!resp.ok) {
        const errBody = await resp.json().catch(() => ({}));
        const msg = errBody?.error?.message || `HTTP ${resp.status}`;
        lastErr = new Error(`[${model}] ${msg}`);
        if (/API_KEY_INVALID|API key not valid/i.test(msg)) break;
        continue;
      }

      const json = await resp.json();
      const rawText: string =
        json?.candidates?.[0]?.content?.parts
          ?.map((p: { text?: string }) => p.text || '')
          .join('')
          .trim() || '';
      if (!rawText) {
        lastErr = new Error(`[${model}] 빈 응답이 반환되었습니다.`);
        continue;
      }
      const cleaned = rawText.replace(/^```json\s*/i, '').replace(/```$/i, '').trim();
      const parsed = JSON.parse(cleaned) as T;
      return { data: parsed, model };
    } catch (err) {
      lastErr = err instanceof Error ? err : new Error(String(err));
    } finally {
      clearTimeout(timer);
    }
  }
  throw lastErr || new Error('Gemini 원고 생성에 실패했습니다.');
}

export async function callGeminiText(opts: {
  apiKey: string;
  preferredModel?: string;
  parts: unknown[];
  temperature?: number;
}): Promise<{ text: string; model: string }> {
  const models = await resolveTextModels(opts.apiKey, opts.preferredModel);
  let lastErr: Error | null = null;

  for (const model of models) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 60000);
    try {
      const resp = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(opts.apiKey)}`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            contents: [{ parts: opts.parts }],
            generationConfig: { temperature: opts.temperature ?? 0.4 },
          }),
          signal: ctrl.signal,
        }
      );
      if (!resp.ok) {
        const errBody = await resp.json().catch(() => ({}));
        const msg = errBody?.error?.message || `HTTP ${resp.status}`;
        lastErr = new Error(`[${model}] ${msg}`);
        if (/API_KEY_INVALID|API key not valid/i.test(msg)) break;
        continue;
      }
      const json = await resp.json();
      const text: string =
        json?.candidates?.[0]?.content?.parts
          ?.map((p: { text?: string }) => p.text || '')
          .join('')
          .trim() || '';
      if (text) return { text, model };
    } catch (err) {
      lastErr = err instanceof Error ? err : new Error(String(err));
    } finally {
      clearTimeout(timer);
    }
  }
  throw lastErr || new Error('Gemini 텍스트 응답 생성에 실패했습니다.');
}

function ensurePhotoDistribution(sb: Storyboard, photoCount: number): Storyboard {
  if (!Array.isArray(sb.sections) || sb.sections.length === 0) {
    sb.sections = [{ subtitle: '■ 1. 주요 내용', paragraphs: [''], photo_indices: [] }];
  }
  if (photoCount <= 0) {
    sb.sections.forEach((s) => (s.photo_indices = []));
    return sb;
  }

  const used = new Set<number>();
  sb.sections.forEach((sec) => {
    const clean: number[] = [];
    (sec.photo_indices || []).forEach((idx) => {
      if (Number.isInteger(idx) && idx >= 0 && idx < photoCount && !used.has(idx)) {
        used.add(idx);
        clean.push(idx);
      }
    });
    sec.photo_indices = clean;
  });

  // 누락된 사진은 사진이 적은 섹션부터 균등 배치
  for (let i = 0; i < photoCount; i++) {
    if (!used.has(i)) {
      let minIdx = 0;
      for (let s = 1; s < sb.sections.length; s++) {
        if (sb.sections[s].photo_indices.length < sb.sections[minIdx].photo_indices.length) {
          minIdx = s;
        }
      }
      sb.sections[minIdx].photo_indices.push(i);
    }
  }
  return sb;
}

export async function generateStoryboard(opts: {
  apiKey: string;
  preferredModel?: string;
  profile: BlogProfile;
  industryId: string;
  customIndustry: string;
  categoryId: string;
  topic: string;
  rawTopic: string;
  memo: string;
  photos: PhotoItem[];
  refPages: RefPage[];
}): Promise<{ storyboard: Storyboard; usedModel: string }> {
  const promptText = buildBlogPrompt({
    profile: opts.profile,
    industryId: opts.industryId,
    customIndustry: opts.customIndustry,
    categoryId: opts.categoryId,
    topic: opts.topic,
    rawTopic: opts.rawTopic,
    memo: opts.memo,
    photoCount: opts.photos.length,
    refPages: opts.refPages,
  });

  const parts: unknown[] = [{ text: promptText }];
  opts.photos.forEach((p, idx) => {
    parts.push({ text: `[사진 index ${idx}]` });
    parts.push({ inline_data: { mime_type: p.mimeType, data: p.base64 } });
  });
  opts.refPages.forEach((r) => {
    parts.push({ text: `[참고 자료: ${r.name}]` });
    parts.push({ inline_data: { mime_type: r.mimeType, data: r.base64 } });
  });

  const { data, model } = await callGeminiJson<Storyboard>({
    apiKey: opts.apiKey,
    preferredModel: opts.preferredModel,
    parts,
    temperature: 0.4,
  });

  const normalized = ensurePhotoDistribution(
    {
      detected_topic: data.detected_topic,
      photo_notes: data.photo_notes || [],
      title: data.title || opts.topic,
      intro_paragraphs: Array.isArray(data.intro_paragraphs) ? data.intro_paragraphs : [],
      spec_summary: Array.isArray(data.spec_summary) ? data.spec_summary : [],
      sections: Array.isArray(data.sections) ? data.sections : [],
      qa_list: Array.isArray(data.qa_list) ? data.qa_list : [],
      closing_paragraphs: Array.isArray(data.closing_paragraphs) ? data.closing_paragraphs : [],
      hashtags: Array.isArray(data.hashtags) ? data.hashtags : [],
    },
    opts.photos.length
  );

  return { storyboard: normalized, usedModel: model };
}

export interface GeminiConnectionResult {
  ok: boolean;
  model: string;
  availableCount: number;
  availableModels: string[];
  latencyMs: number;
  message: string;
}

export async function fetchAvailableTextModels(apiKey: string): Promise<string[]> {
  const key = apiKey.trim();
  if (!key) return [...PREFERRED_TEXT_MODELS];
  const resp = await fetch(
    `https://generativelanguage.googleapis.com/v1beta/models?pageSize=200&key=${encodeURIComponent(key)}`
  );
  if (!resp.ok) {
    const errBody = await resp.json().catch(() => ({}));
    throw new Error(errBody?.error?.message || `HTTP ${resp.status}`);
  }
  const data = await resp.json();
  return sortByNewestGemini(
    (data.models || [])
      .filter(
        (m: { name?: string; supportedGenerationMethods?: string[] }) =>
          /gemini/i.test(m.name || '') &&
          !/image|tts|embedding|aqa|vision|robotics|computer-use/i.test(m.name || '') &&
          (m.supportedGenerationMethods || []).includes('generateContent')
      )
      .map((m: { name: string }) => m.name.replace(/^models\//, ''))
  );
}

function friendlyGeminiError(model: string, rawMsg: string, status: number): string {
  if (/API_KEY_INVALID|API key not valid/i.test(rawMsg)) {
    return '유효하지 않은 Gemini API 키입니다. 키를 다시 확인해 주세요.';
  }
  if (/prepayment credits are depleted|billing|credit/i.test(rawMsg)) {
    return `Google AI Studio 선불 크레딧이 소진되었습니다 (${model}). ai.studio/projects에서 크레딧을 충전하거나 무료 등급 프로젝트 키를 사용해 주세요.`;
  }
  if (status === 429 || /quota|RESOURCE_EXHAUSTED/i.test(rawMsg)) {
    return `호출 한도(할당량)를 초과했습니다 (${model}). 잠시 후 다시 시도하거나 다른 모델을 선택해 주세요.`;
  }
  return `모델 호출 실패(${model}): ${rawMsg}`;
}

export async function testGeminiConnection(
  apiKey: string,
  preferredModel?: string
): Promise<GeminiConnectionResult> {
  const key = apiKey.trim();
  if (!key) {
    return {
      ok: false,
      model: '',
      availableCount: 0,
      availableModels: [],
      latencyMs: 0,
      message: 'API 키를 입력해 주세요.',
    };
  }

  const t0 = performance.now();
  try {
    // 1) 키 유효성 및 모델 목록 조회
    const listResp = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models?pageSize=200&key=${encodeURIComponent(key)}`
    );
    if (!listResp.ok) {
      const errBody = await listResp.json().catch(() => ({}));
      const rawMsg = errBody?.error?.message || `HTTP ${listResp.status}`;
      return {
        ok: false,
        model: '',
        availableCount: 0,
        availableModels: [],
        latencyMs: 0,
        message: friendlyGeminiError('models', rawMsg, listResp.status),
      };
    }

    const listData = await listResp.json();
    const avail: string[] = sortByNewestGemini(
      (listData.models || [])
        .filter(
          (m: { name?: string; supportedGenerationMethods?: string[] }) =>
            /gemini/i.test(m.name || '') &&
            !/image|tts|embedding|aqa|vision|robotics|computer-use/i.test(m.name || '') &&
            (m.supportedGenerationMethods || []).includes('generateContent')
        )
        .map((m: { name: string }) => m.name.replace(/^models\//, ''))
    );

    // 사용자가 직접 고른 모델이 있으면 최우선, 그다음 최신 3.x 권장 순으로 폴백 테스트
    const prefList = Array.from(
      new Set([
        ...(preferredModel?.trim() && avail.includes(preferredModel.trim()) ? [preferredModel.trim()] : []),
        ...PREFERRED_TEXT_MODELS.filter((m) => avail.includes(m)),
        ...avail.filter((m) => /flash/i.test(m)),
        ...avail,
      ])
    ).slice(0, 6);

    const candidates = prefList.length ? prefList : ['gemini-3.5-flash-lite', 'gemini-3.8-flash'];
    let lastModel = candidates[0];
    let lastMsg = '';
    let lastStatus = 0;

    for (const candidate of candidates) {
      lastModel = candidate;
      const pingResp = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(candidate)}:generateContent?key=${encodeURIComponent(key)}`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            contents: [{ parts: [{ text: 'Reply with OK only.' }] }],
            generationConfig: { maxOutputTokens: 8, temperature: 0 },
          }),
        }
      );

      const latencyMs = Math.round(performance.now() - t0);
      if (pingResp.ok) {
        return {
          ok: true,
          model: candidate,
          availableCount: avail.length,
          availableModels: avail,
          latencyMs,
          message: `연결 성공 (${candidate} · 사용 가능 모델 ${avail.length}개 · ${latencyMs}ms)`,
        };
      }

      const errBody = await pingResp.json().catch(() => ({}));
      lastStatus = pingResp.status;
      lastMsg = errBody?.error?.message || `HTTP ${pingResp.status}`;
      if (/API_KEY_INVALID|API key not valid|prepayment credits are depleted/i.test(lastMsg)) break;
    }

    const latencyMs = Math.round(performance.now() - t0);
    return {
      ok: false,
      model: lastModel,
      availableCount: avail.length,
      availableModels: avail,
      latencyMs,
      message: friendlyGeminiError(lastModel, lastMsg, lastStatus),
    };
  } catch (err) {
    return {
      ok: false,
      model: '',
      availableCount: 0,
      availableModels: [],
      latencyMs: 0,
      message: `네트워크 오류: ${err instanceof Error ? err.message : String(err)}`,
    };
  }
}

export async function learnNaverBlogStyle(opts: {
  blogInput: string;
  apiKey: string;
  preferredModel?: string;
}): Promise<{ blogId: string; sampleCount: number; styleGuide: string }> {
  const collected = await tauriInvoke<StyleSamplesResult>('fetch_naver_style_samples', {
    input: opts.blogInput,
  });
  const prompt = buildStyleAnalysisPrompt(collected.samples);
  const { text } = await callGeminiText({
    apiKey: opts.apiKey,
    preferredModel: opts.preferredModel,
    parts: [{ text: prompt }],
    temperature: 0.3,
  });
  return {
    blogId: collected.blogId,
    sampleCount: collected.samples.length,
    styleGuide: text,
  };
}
