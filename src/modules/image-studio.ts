import * as pdfjsLib from 'pdfjs-dist';
import pdfWorkerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import type { BlogProfile, CardThemeId, PhotoItem, RefPage, Storyboard } from './types';
import { isTauriEnv, tauriInvoke } from './types';
import { getIndustryPreset } from './prompts';

pdfjsLib.GlobalWorkerOptions.workerSrc = pdfWorkerUrl;

export interface CardThemePalette {
  id: CardThemeId;
  label: string;
  bgTop: string;
  bgBottom: string;
  border: string;
  accent: string;
  titleColor: string;
  bodyColor: string;
  subColor: string;
}

export const CARD_THEMES: Record<CardThemeId, CardThemePalette> = {
  'modern-dark': {
    id: 'modern-dark',
    label: '모던 다크',
    bgTop: '#1B2027',
    bgBottom: '#0B0E12',
    border: 'rgba(212, 175, 55, 0.45)',
    accent: '#D4AF37',
    titleColor: '#F5EFE0',
    bodyColor: '#E9EEF3',
    subColor: '#C8B98E',
  },
  'clean-white': {
    id: 'clean-white',
    label: '클린 화이트',
    bgTop: '#FFFFFF',
    bgBottom: '#F2F4F7',
    border: 'rgba(22, 26, 31, 0.14)',
    accent: '#1F4B99',
    titleColor: '#12161B',
    bodyColor: '#2E3742',
    subColor: '#5B6675',
  },
  'warm-editorial': {
    id: 'warm-editorial',
    label: '웜 에디토리얼',
    bgTop: '#F8F4EC',
    bgBottom: '#EFE7D8',
    border: 'rgba(130, 96, 62, 0.28)',
    accent: '#8C5A32',
    titleColor: '#241B14',
    bodyColor: '#3F3329',
    subColor: '#76614E',
  },
  'brand-navy': {
    id: 'brand-navy',
    label: '딥 네이비',
    bgTop: '#122238',
    bgBottom: '#0A1422',
    border: 'rgba(148, 189, 240, 0.3)',
    accent: '#7AB3F5',
    titleColor: '#F4F8FC',
    bodyColor: '#DCE6F2',
    subColor: '#9EB7D4',
  },
};

export const CARD_FONT = '"Pretendard", "Noto Sans KR", "Malgun Gothic", sans-serif';

export function plainText(s: string): string {
  return String(s || '').replace(/<[^>]*>/g, '').replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ').trim();
}

export function roundRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

export function wrapText(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number,
  maxLines: number
): string[] {
  const lines: string[] = [];
  let line = '';
  const pushLine = () => {
    lines.push(line);
    line = '';
  };
  plainText(text)
    .split(' ')
    .forEach((word) => {
      const candidate = line ? `${line} ${word}` : word;
      if (ctx.measureText(candidate).width <= maxWidth) {
        line = candidate;
        return;
      }
      if (line) pushLine();
      if (ctx.measureText(word).width <= maxWidth) {
        line = word;
        return;
      }
      for (const ch of word) {
        if (ctx.measureText(line + ch).width > maxWidth) pushLine();
        line += ch;
      }
    });
  if (line) pushLine();
  if (lines.length > maxLines) {
    const kept = lines.slice(0, maxLines);
    let last = kept[maxLines - 1];
    while (last && ctx.measureText(last + '…').width > maxWidth) last = last.slice(0, -1);
    kept[maxLines - 1] = last + '…';
    return kept;
  }
  return lines;
}

export function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = reject;
    img.src = src;
  });
}

function photoFromCanvas(canvas: HTMLCanvasElement, generated: 'ai' | 'card'): PhotoItem {
  const dataUrl = canvas.toDataURL('image/jpeg', 0.88);
  return {
    id: `gen-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    dataUrl,
    base64: dataUrl.split(',')[1] || '',
    mimeType: 'image/jpeg',
    generated,
  };
}

export function renderCardImage(
  kind: 'cover' | 'spec' | 'qa' | 'contact',
  opts: {
    themeId: CardThemeId;
    categoryLabel: string;
    title: string;
    items?: string[];
    question?: string;
    answer?: string;
    profile: BlogProfile;
  }
): PhotoItem {
  const theme = CARD_THEMES[opts.themeId] || CARD_THEMES['modern-dark'];
  const W = 1200;
  const H = 900;
  const PAD = 92;
  const TW = W - PAD * 2;

  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d')!;

  const bg = ctx.createLinearGradient(0, 0, 0, H);
  bg.addColorStop(0, theme.bgTop);
  bg.addColorStop(1, theme.bgBottom);
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, W, H);

  ctx.strokeStyle = theme.border;
  ctx.lineWidth = 2;
  ctx.strokeRect(40, 40, W - 80, H - 80);
  ctx.textBaseline = 'alphabetic';

  const drawText = (str: string, x: number, y: number, font: string, color: string) => {
    ctx.font = font;
    ctx.fillStyle = color;
    ctx.fillText(str, x, y);
  };
  const drawRule = (y: number) => {
    ctx.fillStyle = theme.accent;
    ctx.fillRect(PAD, y, 110, 4);
  };
  const drawFooter = () => {
    const who = [opts.profile.brandName, opts.profile.authorName, opts.profile.region]
      .filter(Boolean)
      .join(' · ');
    if (who) drawText(who, PAD, H - 92, `500 28px ${CARD_FONT}`, theme.subColor);
  };

  if (kind === 'cover') {
    drawText(opts.categoryLabel, PAD, 152, `600 30px ${CARD_FONT}`, theme.accent);
    ctx.font = `700 62px ${CARD_FONT}`;
    const lines = wrapText(ctx, opts.title, TW, 4);
    let y = 295;
    lines.forEach((l) => {
      drawText(l, PAD, y, `700 62px ${CARD_FONT}`, theme.titleColor);
      y += 84;
    });
    drawRule(y - 24);
    drawFooter();
  } else if (kind === 'spec') {
    drawText('핵심 요약', PAD, 168, `700 52px ${CARD_FONT}`, theme.titleColor);
    drawRule(198);
    let y = 286;
    (opts.items || []).slice(0, 5).forEach((item) => {
      ctx.font = `500 38px ${CARD_FONT}`;
      const lines = wrapText(ctx, item, TW - 48, 2);
      if (y + (lines.length - 1) * 54 > H - 150) return;
      drawText('•', PAD, y, `700 40px ${CARD_FONT}`, theme.accent);
      lines.forEach((l) => {
        drawText(l, PAD + 48, y, `500 38px ${CARD_FONT}`, theme.bodyColor);
        y += 54;
      });
      y += 28;
    });
    drawFooter();
  } else if (kind === 'qa') {
    drawText('자주 묻는 질문', PAD, 168, `700 52px ${CARD_FONT}`, theme.titleColor);
    drawRule(198);
    ctx.font = `700 44px ${CARD_FONT}`;
    let y = 300;
    wrapText(ctx, `Q. ${plainText(opts.question || '')}`, TW, 3).forEach((l) => {
      drawText(l, PAD, y, `700 44px ${CARD_FONT}`, theme.accent);
      y += 62;
    });
    y += 22;
    ctx.font = `400 36px ${CARD_FONT}`;
    const maxAnsLines = Math.max(1, Math.floor((H - 140 - y) / 54));
    wrapText(ctx, `A. ${plainText(opts.answer || '')}`, TW, maxAnsLines).forEach((l) => {
      drawText(l, PAD, y, `400 36px ${CARD_FONT}`, theme.bodyColor);
      y += 54;
    });
  } else {
    drawText(opts.profile.personaMode === 'business' ? '안내 및 문의' : '작성자 정보', PAD, 168, `600 32px ${CARD_FONT}`, theme.accent);
    const mainName = opts.profile.brandName || opts.profile.authorName || 'PostReel';
    drawText(mainName, PAD, 286, `700 68px ${CARD_FONT}`, theme.titleColor);
    const sub = [opts.profile.authorName !== mainName ? opts.profile.authorName : '', opts.profile.roleTitle, opts.profile.region]
      .filter(Boolean)
      .join(' · ');
    if (sub) drawText(sub, PAD, 354, `500 32px ${CARD_FONT}`, theme.subColor);
    drawRule(404);
    let y = 510;
    if (opts.profile.phone) {
      drawText(opts.profile.phone, PAD, y, `700 52px ${CARD_FONT}`, theme.accent);
      y += 76;
    }
    const cta = opts.profile.ctaText || '자세한 내용은 본문과 댓글로 편하게 문의해 주세요.';
    ctx.font = `400 32px ${CARD_FONT}`;
    wrapText(ctx, cta, TW, 2).forEach((l) => {
      drawText(l, PAD, y, `400 32px ${CARD_FONT}`, theme.bodyColor);
      y += 48;
    });
  }

  return photoFromCanvas(canvas, 'card');
}

const AI_IMAGE_MODEL_PREFS = ['gemini-3.1-flash-lite-image', 'gemini-3.1-flash-image', 'gemini-2.5-flash-image'];

async function resolveImageModels(apiKey: string): Promise<string[]> {
  try {
    const resp = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models?pageSize=200&key=${encodeURIComponent(apiKey)}`
    );
    if (resp.ok) {
      const data = await resp.json();
      const avail: string[] = (data.models || [])
        .filter(
          (m: { name?: string; supportedGenerationMethods?: string[] }) =>
            /image/i.test(m.name || '') &&
            !/imagen/i.test(m.name || '') &&
            (m.supportedGenerationMethods || []).includes('generateContent')
        )
        .map((m: { name: string }) => m.name.replace(/^models\//, ''));
      if (avail.length) {
        return AI_IMAGE_MODEL_PREFS.filter((m) => avail.includes(m)).concat(
          avail.filter((m) => !AI_IMAGE_MODEL_PREFS.includes(m) && /flash/i.test(m) && !/pro/i.test(m))
        );
      }
    }
  } catch {
    // fallback to default preference list
  }
  return [...AI_IMAGE_MODEL_PREFS];
}

async function generateGeminiAiImage(apiKey: string, prompt: string): Promise<string | null> {
  const models = await resolveImageModels(apiKey);
  for (const model of models) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 75000);
    try {
      const resp = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            contents: [{ parts: [{ text: prompt }] }],
            generationConfig: {
              responseModalities: ['IMAGE'],
              imageConfig: { aspectRatio: '4:3' },
            },
          }),
          signal: ctrl.signal,
        }
      );
      if (!resp.ok) {
        if (resp.status === 429 || resp.status === 403) return null;
        continue;
      }
      const json = await resp.json();
      const parts = json?.candidates?.[0]?.content?.parts || [];
      const imgPart = parts.find((p: { inlineData?: { data?: string }; inline_data?: { data?: string } }) => p.inlineData?.data || p.inline_data?.data);
      if (!imgPart) continue;
      const inline = imgPart.inlineData || imgPart.inline_data;
      return `data:${inline.mimeType || inline.mime_type || 'image/png'};base64,${inline.data}`;
    } catch {
      continue;
    } finally {
      clearTimeout(timer);
    }
  }
  return null;
}

async function finalizeAiImage(dataUrl: string, watermarkText: string): Promise<PhotoItem> {
  const img = await loadImage(dataUrl);
  const sw = Math.min(img.width, Math.round((img.height * 4) / 3));
  const sh = Math.min(img.height, Math.round((sw * 3) / 4));
  const scale = Math.min(1, 1200 / sw);
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(sw * scale);
  canvas.height = Math.round(sh * scale);
  const ctx = canvas.getContext('2d')!;
  ctx.drawImage(
    img,
    Math.round((img.width - sw) / 2),
    Math.round((img.height - sh) / 2),
    sw,
    sh,
    0,
    0,
    canvas.width,
    canvas.height
  );

  const label = watermarkText.trim();
  if (label) {
    const fs = Math.max(16, Math.round(canvas.width / 50));
    ctx.font = `600 ${fs}px ${CARD_FONT}`;
    const w = ctx.measureText(label).width + fs * 1.4;
    const h = fs * 1.85;
    const x = fs * 0.9;
    const y = canvas.height - h - fs * 0.9;
    ctx.fillStyle = 'rgba(0, 0, 0, 0.58)';
    roundRect(ctx, x, y, w, h, h / 2);
    ctx.fill();
    ctx.fillStyle = '#FFFFFF';
    ctx.textBaseline = 'middle';
    ctx.fillText(label, x + fs * 0.7, y + h / 2);
  }
  return photoFromCanvas(canvas, 'ai');
}

async function generateFreeFluxImage(prompt: string): Promise<string | null> {
  try {
    const seed = Math.floor(Math.random() * 900_000) + 1000;
    if (isTauriEnv()) {
      return await tauriInvoke<string>('generate_free_ai_image', { prompt, seed });
    }
    const url = `https://image.pollinations.ai/prompt/${encodeURIComponent(prompt)}?width=1024&height=768&model=flux&nologo=true&seed=${seed}`;
    const resp = await fetch(url);
    if (!resp.ok) return null;
    const blob = await resp.blob();
    return await new Promise<string>((resolve, reject) => {
      const fr = new FileReader();
      fr.onload = () => resolve(String(fr.result || ''));
      fr.onerror = reject;
      fr.readAsDataURL(blob);
    });
  } catch {
    return null;
  }
}

export async function generateSectionAiPhoto(opts: {
  apiKey: string;
  industryId: string;
  topic: string;
  subtitle: string;
  imagePrompt?: string;
  watermarkText: string;
  tryGemini?: boolean;
}): Promise<{ photo: PhotoItem | null; usedGemini: boolean; usedFree: boolean }> {
  const industry = getIndustryPreset(opts.industryId);
  const base = (opts.imagePrompt || `${opts.topic}, ${plainText(opts.subtitle)}`).trim();
  const prompt = `${base}. ${industry.photoStyleEn}, 4:3 aspect ratio. Photorealistic, clean composition, no text, no watermark, no logos, no recognizable human faces.`;

  let raw: string | null = null;
  let usedGemini = false;
  let usedFree = false;

  if (opts.tryGemini !== false && opts.apiKey.trim()) {
    raw = await generateGeminiAiImage(opts.apiKey.trim(), prompt);
    if (raw) usedGemini = true;
  }
  if (!raw) {
    raw = await generateFreeFluxImage(prompt);
    if (raw) usedFree = true;
  }
  if (!raw) {
    return { photo: null, usedGemini: false, usedFree: false };
  }
  const photo = await finalizeAiImage(raw, opts.watermarkText || 'AI 생성 이미지');
  return { photo, usedGemini, usedFree };
}

export async function buildNoPhotoImages(opts: {
  storyboard: Storyboard;
  profile: BlogProfile;
  apiKey: string;
  industryId: string;
  categoryLabel: string;
  topic: string;
  allowAiImage: boolean;
  onProgress?: (msg: string) => void;
}): Promise<{ photos: PhotoItem[]; aiCount: number }> {
  const { storyboard, profile, apiKey, industryId, categoryLabel, topic, allowAiImage, onProgress } = opts;
  const sections = storyboard.sections || [];
  const qa = storyboard.qa_list?.[0];
  const themeId = profile.cardTheme || 'modern-dark';

  const photos: PhotoItem[] = [];
  sections.forEach((s) => {
    s.photo_indices = [];
  });

  let geminiOk = allowAiImage && Boolean(apiKey.trim());
  let freeOk = allowAiImage;
  let aiCount = 0;
  const aiTargetTotal = Math.max(1, sections.length - 1);

  for (let i = 0; i < sections.length; i++) {
    const sec = sections[i];
    let photo: PhotoItem | null = null;

    if (i === sections.length - 1) {
      // 마지막 섹션은 브랜드·연락처·CTA 마무리 카드
      photo = renderCardImage('contact', {
        themeId,
        categoryLabel,
        title: storyboard.title,
        profile,
      });
    } else {
      // 섹션 1 ~ 4: 내용에 맞는 AI 사진 생성 (1순위 Gemini → 2순위 무료 FLUX)
      if (allowAiImage && (geminiOk || freeOk)) {
        onProgress?.(`내용에 맞는 AI 사진 생성 중 (${i + 1}/${aiTargetTotal})...`);
        const res = await generateSectionAiPhoto({
          apiKey: geminiOk ? apiKey : '',
          industryId,
          topic,
          subtitle: sec.subtitle,
          imagePrompt: sec.image_prompt,
          watermarkText: profile.aiWatermarkText || 'AI 생성 이미지',
          tryGemini: geminiOk,
        });
        if (!res.usedGemini) geminiOk = false; // 무료 키면 다음 섹션부터 바로 무료 FLUX 사용
        if (res.photo) {
          photo = res.photo;
          aiCount++;
        } else if (!geminiOk) {
          freeOk = false;
        }
      }

      // AI 사진 생성 실패 또는 옵션 해제 시 테마 카드로 안전 폴백
      if (!photo && i === 0) {
        photo = renderCardImage('cover', {
          themeId,
          categoryLabel,
          title: storyboard.title,
          profile,
        });
      } else if (!photo && i === 1 && storyboard.spec_summary?.length) {
        photo = renderCardImage('spec', {
          themeId,
          categoryLabel,
          title: storyboard.title,
          items: storyboard.spec_summary,
          profile,
        });
      } else if (!photo && i === 2 && qa) {
        photo = renderCardImage('qa', {
          themeId,
          categoryLabel,
          title: storyboard.title,
          question: qa.question,
          answer: qa.answer,
          profile,
        });
      }
    }

    if (photo) {
      photos.push(photo);
      sec.photo_indices = [photos.length - 1];
    }
  }

  return { photos, aiCount };
}

export async function fileToCompressedPhoto(file: File, maxDim = 1400): Promise<PhotoItem> {
  const dataUrl = await new Promise<string>((resolve, reject) => {
    const fr = new FileReader();
    fr.onload = () => resolve(String(fr.result || ''));
    fr.onerror = reject;
    fr.readAsDataURL(file);
  });
  const img = await loadImage(dataUrl);
  const scale = Math.min(1, maxDim / Math.max(img.width, img.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(img.width * scale));
  canvas.height = Math.max(1, Math.round(img.height * scale));
  const ctx = canvas.getContext('2d')!;
  ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
  const outUrl = canvas.toDataURL('image/jpeg', 0.86);
  return {
    id: `photo-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    name: file.name,
    dataUrl: outUrl,
    base64: outUrl.split(',')[1] || '',
    mimeType: 'image/jpeg',
  };
}

export async function parseReferenceFiles(files: FileList | File[]): Promise<RefPage[]> {
  const pages: RefPage[] = [];
  for (const file of Array.from(files)) {
    if (file.type === 'application/pdf' || file.name.toLowerCase().endsWith('.pdf')) {
      const buf = await file.arrayBuffer();
      const pdf = await pdfjsLib.getDocument({ data: buf }).promise;
      const limit = Math.min(pdf.numPages, 6);
      for (let p = 1; p <= limit; p++) {
        const page = await pdf.getPage(p);
        const textContent = await page.getTextContent();
        const text = textContent.items
          .map((it) => ('str' in it ? it.str : ''))
          .join(' ')
          .replace(/\s+/g, ' ')
          .trim();
        const viewport = page.getViewport({ scale: 1.2 });
        const canvas = document.createElement('canvas');
        canvas.width = Math.round(viewport.width);
        canvas.height = Math.round(viewport.height);
        await page.render({ canvasContext: canvas.getContext('2d')!, viewport }).promise;
        const dataUrl = canvas.toDataURL('image/jpeg', 0.82);
        pages.push({
          id: `ref-${Date.now()}-${p}-${Math.random().toString(36).slice(2, 6)}`,
          name: `${file.name} (${p}쪽)`,
          text,
          dataUrl,
          base64: dataUrl.split(',')[1] || '',
          mimeType: 'image/jpeg',
        });
      }
    } else if (file.type.startsWith('image/')) {
      const photo = await fileToCompressedPhoto(file, 1200);
      pages.push({
        id: photo.id,
        name: file.name,
        text: '',
        dataUrl: photo.dataUrl,
        base64: photo.base64,
        mimeType: photo.mimeType,
      });
    }
  }
  return pages;
}
