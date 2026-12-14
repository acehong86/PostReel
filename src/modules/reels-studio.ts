import type { BlogProfile, PhotoItem, Storyboard } from './types';
import { CARD_FONT, loadImage, plainText, roundRect, wrapText } from './image-studio';

export const REEL_W = 1080;
export const REEL_H = 1920;
const SAFE_TOP = 270;
const SAFE_BOTTOM = REEL_H - 670;
const SAFE_RIGHT = 230;
const PAD = 64;
const PHOTO_H = 1520;
const VOICE_DELAY = 0.15;
const TITLE_FONT = `"Pretendard", ${CARD_FONT}`;

export type ReelTemplateId = 'cinematic' | 'kinetic' | 'spec' | 'panel';
export type ReelPresetId = 'moment' | 'checklist' | 'timing';

export const REEL_TEMPLATES: { id: ReelTemplateId; label: string }[] = [
  { id: 'cinematic', label: '기본 · 시네마틱' },
  { id: 'kinetic', label: 'A · 키네틱 자막' },
  { id: 'spec', label: 'B · 스펙 카드' },
  { id: 'panel', label: 'D · 정보 패널' },
];

export const REEL_PRESETS: Record<
  ReelPresetId,
  { id: ReelPresetId; label: string; desc: string; hook: number; section: number; end: number; endNote: string }
> = {
  moment: { id: 'moment', label: '스토리 · 후기형', desc: '후기·소개·사례', hook: 2.6, section: 4.2, end: 3.0, endNote: '' },
  checklist: { id: 'checklist', label: '체크리스트형', desc: '꿀팁·가이드·비교', hook: 2.4, section: 3.8, end: 3.2, endNote: '저장해 두고 필요할 때 확인하세요' },
  timing: { id: 'timing', label: '혜택 · 알림형', desc: '프로모션·특가', hook: 2.2, section: 3.5, end: 3.2, endNote: '마감 전에 프로필 링크 확인' },
};

export const REEL_MUSIC: { id: string; label: string; file: string }[] = [
  { id: 'none', label: '배경음 없음', file: '' },
  { id: 'lounge', label: '고급스럽게 (Lounge)', file: '/vendor/music/lounge.mp3' },
  { id: 'piano', label: '잔잔하게 (Piano)', file: '/vendor/music/piano.mp3' },
  { id: 'cinematic', label: '웅장하게 (Cinematic)', file: '/vendor/music/cinematic.mp3' },
  { id: 'fresh', label: '산뜻하게 (Fresh)', file: '/vendor/music/fresh.mp3' },
  { id: 'sunshine', label: '밝고 경쾌하게 (Sunshine)', file: '/vendor/music/sunshine.mp3' },
  { id: 'beat', label: '비트감 있게 (Beat)', file: '/vendor/music/beat.mp3' },
];

export const REEL_VOICES = [
  { id: 'Charon', label: '차분한 남성' },
  { id: 'Zephyr', label: '밝은 여성' },
];

const TTS_MODELS = ['gemini-3.8-flash-lite-tts', 'gemini-3.8-flash-tts', 'gemini-3.5-flash-tts', 'gemini-2.5-flash-preview-tts'];
const RISKY_WORDS = /오늘만|최저가|무조건|파격|역대급|100\s*%|전국\s*최고|마지막\s*기회/;
const STOPWORDS = new Set([
  '후기', '리뷰', '안내', '소개', '정리', '포인트', '혜택', '최신', '고객', '꿀팁', '관리',
  '기능', '이번', '총정리', '그리고', '추천', '비교', '방법', '가이드', '사용기', '내돈내산',
]);

export interface ReelCut {
  kind: 'hook' | 'section' | 'end';
  text: string;
  narration: string;
  photo: number | null;
  pos: 'top' | 'middle' | 'lower';
  cx?: number;
  cy?: number;
  start: number;
  duration: number;
  secIndex?: number;
  secCount?: number;
  _box?: { x: number; y: number; w: number; h: number } | null;
}

export interface ReelPanelInfo {
  titleLine1: string;
  titleLine2: string;
  highlightValue: string; // 가격 · 할인율 · 평점 등
  detail1: string;        // 옵션 · 위치 · 구성 등
  detail2: string;        // 추가 특징
  brand: string;
  author: string;
  cta: string;
}

export interface ReelState {
  template: ReelTemplateId;
  preset: ReelPresetId;
  categoryLabel: string;
  musicId: string;
  voiceEnabled: boolean;
  voiceId: string;
  keywords: string[];
  cuts: ReelCut[];
  images: (HTMLImageElement | null)[];
  isCard: boolean[];
  panel: ReelPanelInfo;
  selectedCut: number;
  voiceBuffer: AudioBuffer | null;
  voiceMarks: number[] | null;
  totalDuration: number;
  currentTime: number;
  playing: boolean;
}

const easeOut = (x: number) => 1 - Math.pow(1 - Math.min(1, Math.max(0, x)), 3);
const easeIO = (x: number) => {
  const c = Math.min(1, Math.max(0, x));
  return c < 0.5 ? 4 * c * c * c : 1 - Math.pow(-2 * c + 2, 3) / 2;
};

let titleFontLoaded = false;
export async function ensureReelFont(): Promise<void> {
  if (titleFontLoaded || typeof FontFace === 'undefined') return;
  try {
    const face = new FontFace('Pretendard', "url(/vendor/pretendard/Pretendard-ExtraBold.woff2) format('woff2')", {
      weight: '800',
    });
    await face.load();
    document.fonts.add(face);
    titleFontLoaded = true;
  } catch {
    // fallback font
  }
}

function shortText(text: string, max: number): string {
  const s = plainText(text)
    .replace(/^■\s*\d+\.\s*/, '')
    .replace(/\s*\([^)]*\)\s*/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (s.length <= max) return s;
  const cut = s.slice(0, max);
  const sp = cut.lastIndexOf(' ');
  return (sp > max * 0.6 ? cut.slice(0, sp) : cut).trim() + '…';
}

export function extractReelKeywords(sb: Storyboard, topic: string, profile: BlogProfile): string[] {
  const skip = new Set(
    [profile.authorName, profile.brandName, profile.roleTitle]
      .filter(Boolean)
      .flatMap((s) => s.split(/\s+/))
  );
  const src = `${String(sb.title || '').split('|')[0]} ${topic || ''}`;
  const seen = new Set<string>();
  return (src.match(/[가-힣A-Za-z0-9]{2,}/g) || [])
    .filter((w) => !STOPWORDS.has(w) && !skip.has(w) && !/^\d{1,2}$/.test(w))
    .filter((w) => !seen.has(w) && seen.add(w))
    .slice(0, 6);
}

export function hasRiskyAdWords(cuts: ReelCut[]): string | null {
  for (const c of cuts) {
    const m = `${c.text} ${c.narration}`.match(RISKY_WORDS);
    if (m) return m[0];
  }
  return null;
}

export async function createReelStateFromBlog(opts: {
  storyboard: Storyboard;
  photos: PhotoItem[];
  profile: BlogProfile;
  topic: string;
  memo: string;
  categoryLabel: string;
  preset: ReelPresetId;
}): Promise<ReelState> {
  await ensureReelFont();
  const { storyboard: sb, photos, profile, topic, memo, categoryLabel, preset } = opts;

  const images: (HTMLImageElement | null)[] = await Promise.all(
    photos.map((p) => loadImage(p.dataUrl).catch(() => null))
  );
  const isCard = photos.map((p) => p.generated === 'card');

  const sections = sb.sections || [];
  const pickPhoto = (secIdx: number, fallback: number): number | null => {
    const sec = sections[secIdx];
    const pIdx = sec?.photo_indices?.[0];
    if (typeof pIdx === 'number' && pIdx >= 0 && pIdx < photos.length) return pIdx;
    return photos.length > 0 ? fallback % photos.length : null;
  };

  const qa0 = sb.qa_list?.[0];
  const hook =
    qa0 && plainText(qa0.question).length <= 34
      ? plainText(qa0.question)
      : shortText(String(sb.title || topic).split('|')[0], 28);

  const endTitle = [profile.brandName, profile.authorName].filter(Boolean).join(' ') || 'PostReel';

  const cuts: ReelCut[] = [
    { kind: 'hook', text: hook, narration: hook, photo: pickPhoto(0, 0), pos: 'lower', start: 0, duration: 2.6 },
    {
      kind: 'section',
      text: shortText(sections[1]?.subtitle || sections[0]?.subtitle || '핵심 포인트 1', 26),
      narration: shortText(sections[1]?.paragraphs?.[0] || sections[1]?.subtitle || '', 45),
      photo: pickPhoto(1, 1),
      pos: 'lower',
      start: 0,
      duration: 4.0,
    },
    {
      kind: 'section',
      text: shortText(sections[2]?.subtitle || '핵심 포인트 2', 26),
      narration: shortText(sections[2]?.paragraphs?.[0] || sections[2]?.subtitle || '', 45),
      photo: pickPhoto(2, 2),
      pos: 'lower',
      start: 0,
      duration: 4.0,
    },
    {
      kind: 'section',
      text: shortText(sections[3]?.subtitle || '핵심 포인트 3', 26),
      narration: shortText(sections[3]?.paragraphs?.[0] || sections[3]?.subtitle || '', 45),
      photo: pickPhoto(3, 3),
      pos: 'lower',
      start: 0,
      duration: 4.0,
    },
    {
      kind: 'end',
      text: endTitle,
      narration: profile.ctaText || '자세한 내용은 블로그 본문에서 확인해 주세요.',
      photo: null,
      pos: 'lower',
      start: 0,
      duration: 3.0,
    },
  ];

  // 범용 정보 패널 초기값 자동 추출
  const mainTitle = shortText(topic || String(sb.title || '').split('|')[0], 22);
  const titleWords = mainTitle.split(' ');
  const mid = Math.ceil(titleWords.length / 2);
  const priceMatch = `${topic} ${memo} ${(sb.spec_summary || []).join(' ')}`.match(
    /\d+(?:\.\d+)?억(?:\s?[\d,]+만)?\s?원|\d{1,3}(?:,\d{3})+\s?원|[\d,]+만\s?원|\d+%\s?할인/
  );

  const panel: ReelPanelInfo = {
    titleLine1: titleWords.slice(0, mid).join(' ') || mainTitle,
    titleLine2: titleWords.slice(mid).join(' '),
    highlightValue: priceMatch ? priceMatch[0] : (sb.spec_summary?.[0] ? shortText(sb.spec_summary[0], 18) : ''),
    detail1: sb.spec_summary?.[1] ? shortText(sb.spec_summary[1], 24) : '',
    detail2: sb.spec_summary?.[2] ? shortText(sb.spec_summary[2], 24) : '',
    brand: profile.brandName || '',
    author: profile.authorName || '',
    cta: profile.phone || profile.ctaText || '블로그에서 자세히 보기',
  };

  const defaultMusic = preset === 'checklist' ? 'fresh' : preset === 'timing' ? 'sunshine' : 'lounge';
  const state: ReelState = {
    template: 'cinematic',
    preset,
    categoryLabel,
    musicId: defaultMusic,
    voiceEnabled: false,
    voiceId: 'Charon',
    keywords: extractReelKeywords(sb, topic, profile),
    cuts,
    images,
    isCard,
    panel,
    selectedCut: 0,
    voiceBuffer: null,
    voiceMarks: null,
    totalDuration: 0,
    currentTime: 0,
    playing: false,
  };

  planReelTimeline(state);
  return state;
}

// 음성 쉼(무음 구간) 감지로 컷 전환 시점 계산 (카넥트 동적 계획 알고리즘 이식)
export function findVoiceMarks(buffer: AudioBuffer, lines: string[]): number[] | null {
  const n = lines.length;
  if (!buffer || n < 2) return null;
  const data = buffer.getChannelData(0);
  const hop = Math.max(1, Math.round(buffer.sampleRate * 0.01));
  const rms: number[] = [];
  for (let i = 0; i + hop <= data.length; i += hop) {
    let s = 0;
    for (let j = i; j < i + hop; j++) s += data[j] * data[j];
    rms.push(Math.sqrt(s / hop));
  }
  const sorted = rms.slice().sort((a, b) => a - b);
  const loud = sorted[Math.floor(rms.length * 0.9)] || 0;
  if (!loud) return null;

  const voiced = rms.map((v) => v > loud * 0.1);
  const first = voiced.indexOf(true);
  const last = voiced.lastIndexOf(true);
  if (first < 0 || last <= first) return null;

  const gaps: { mid: number; len: number }[] = [];
  for (let k = first; k <= last; k++) {
    if (voiced[k]) continue;
    let e = k;
    while (e <= last && !voiced[e]) e++;
    if (e - k >= 12) gaps.push({ mid: ((k + e) / 2) * 0.01, len: (e - k) * 0.01 });
    k = e;
  }

  const K = n - 1;
  const m = gaps.length;
  if (m < K) return null;

  const weights = lines.map((l) => Math.max(4, String(l || '').length) + 3);
  const totalW = weights.reduce((a, b) => a + b, 0);
  const t0 = first * 0.01;
  const t1 = last * 0.01;
  const exp: number[] = [];
  let acc = 0;
  for (let k = 0; k < K; k++) {
    acc += weights[k];
    exp.push(t0 + ((t1 - t0) * acc) / totalW);
  }

  const cost = (k: number, j: number) => Math.abs(gaps[j].mid - exp[k]) - 1.5 * Math.min(gaps[j].len, 0.6);
  const INF = 1e9;
  let prev = gaps.map((_, j) => cost(0, j));
  const back: number[][] = [];
  for (let k = 1; k < K; k++) {
    const cur = new Array<number>(m).fill(INF);
    const bk = new Array<number>(m).fill(-1);
    let best = INF;
    let bestJ = -1;
    for (let j = 0; j < m; j++) {
      if (j > 0 && prev[j - 1] < best) {
        best = prev[j - 1];
        bestJ = j - 1;
      }
      if (bestJ >= 0) {
        cur[j] = best + cost(k, j);
        bk[j] = bestJ;
      }
    }
    back.push(bk);
    prev = cur;
  }

  let j = prev.indexOf(Math.min(...prev));
  if (j < 0 || prev[j] >= INF / 2) return null;
  const picks = [j];
  for (let k = K - 2; k >= 0; k--) {
    j = back[k][j];
    picks.unshift(j);
  }
  return picks.map((p) => gaps[p].mid);
}

export function planReelTimeline(state: ReelState): number {
  const preset = REEL_PRESETS[state.preset] || REEL_PRESETS.moment;
  const voiceDur = state.voiceEnabled && state.voiceBuffer ? state.voiceBuffer.duration : 0;
  let durations: number[] | null = null;

  if (voiceDur > 0 && state.voiceMarks && state.voiceMarks.length === state.cuts.length - 1) {
    const bounds = [0, ...state.voiceMarks.map((x) => x + VOICE_DELAY)];
    const d = bounds.map((x, i) => (i < bounds.length - 1 ? bounds[i + 1] : VOICE_DELAY + voiceDur + 1.0) - x);
    if (d.every((v) => v >= 1.0)) durations = d;
  }

  if (!durations && voiceDur > 0) {
    const w = state.cuts.map((c) => Math.max(4, (c.narration || c.text || '').length) + 6);
    const sum = w.reduce((a, b) => a + b, 0);
    durations = w.map((v) => Math.max(1.8, (voiceDur * v) / sum));
    durations[durations.length - 1] += 1.0;
  }

  if (!durations) {
    durations = state.cuts.map((c) => (c.kind === 'hook' ? preset.hook : c.kind === 'end' ? preset.end : preset.section));
  }

  const secCount = state.cuts.filter((c) => c.kind === 'section').length;
  let t = 0;
  let secNum = 0;
  state.cuts.forEach((c, i) => {
    c.start = t;
    c.duration = durations![i];
    t += durations![i];
    if (c.kind === 'section') {
      secNum += 1;
      c.secIndex = secNum;
      c.secCount = secCount;
    }
  });
  state.totalDuration = t;
  return t;
}

// ── 캔버스 렌더링 (4종 템플릿) ──────────────────────────────────────────────

function drawPhoto(ctx: CanvasRenderingContext2D, img: HTMLImageElement, p: number, dir: number, isCard: boolean) {
  const zoom = 1 + 0.07 * p;
  if (isCard) {
    const cw = REEL_W - PAD - SAFE_RIGHT;
    const ch = img.height * (cw / img.width);
    ctx.save();
    roundRect(ctx, PAD, SAFE_TOP + 50, cw, ch, 24);
    ctx.clip();
    const z = 1 + 0.03 * p;
    ctx.drawImage(img, PAD - (cw * (z - 1)) / 2, SAFE_TOP + 50 - (ch * (z - 1)) / 2, cw * z, ch * z);
    ctx.restore();
    return;
  }
  ctx.save();
  ctx.filter = 'contrast(1.06) saturate(0.92) brightness(0.94)';
  if (img.height >= img.width * 1.2) {
    const s = Math.max(REEL_W / img.width, REEL_H / img.height) * zoom;
    ctx.drawImage(img, (REEL_W - img.width * s) / 2, (REEL_H - img.height * s) / 2, img.width * s, img.height * s);
    ctx.restore();
    const g = ctx.createLinearGradient(0, REEL_H * 0.4, 0, REEL_H);
    g.addColorStop(0, 'rgba(0,0,0,0)');
    g.addColorStop(1, 'rgba(0,0,0,0.84)');
    ctx.fillStyle = g;
    ctx.fillRect(0, REEL_H * 0.4, REEL_W, REEL_H * 0.6);
    return;
  }
  const s = Math.max(REEL_W / img.width, PHOTO_H / img.height) * zoom;
  const w = img.width * s;
  const h = img.height * s;
  const fx = dir > 0 ? 0.2 + 0.3 * p : 0.7 - 0.3 * p;
  ctx.beginPath();
  ctx.rect(0, 0, REEL_W, PHOTO_H);
  ctx.clip();
  ctx.drawImage(img, -(w - REEL_W) * fx, (PHOTO_H - h) / 2, w, h);
  ctx.restore();

  const g = ctx.createLinearGradient(0, PHOTO_H * 0.62, 0, PHOTO_H);
  g.addColorStop(0, 'rgba(10,13,16,0)');
  g.addColorStop(0.65, 'rgba(10,13,16,0.68)');
  g.addColorStop(1, '#0A0D10');
  ctx.fillStyle = g;
  ctx.fillRect(0, PHOTO_H * 0.62, REEL_W, PHOTO_H * 0.38 + 2);
}

function drawCover(ctx: CanvasRenderingContext2D, img: HTMLImageElement, x: number, y: number, w: number, h: number, zoom: number) {
  const s = Math.max(w / img.width, h / img.height) * zoom;
  ctx.save();
  ctx.beginPath();
  ctx.rect(x, y, w, h);
  ctx.clip();
  ctx.drawImage(img, x + (w - img.width * s) / 2, y + (h - img.height * s) / 2, img.width * s, img.height * s);
  ctx.restore();
}

function splitHighlights(line: string, words: string[], budget: { left: number }): { t: string; hi: boolean }[] {
  const out: { t: string; hi: boolean }[] = [];
  let rest = line;
  while (rest && budget.left > 0) {
    let best: { at: number; w: string } | null = null;
    for (const w of words) {
      const at = rest.indexOf(w);
      if (at >= 0 && (!best || at < best.at || (at === best.at && w.length > best.w.length))) {
        best = { at, w };
      }
    }
    if (!best) break;
    if (best.at > 0) out.push({ t: rest.slice(0, best.at), hi: false });
    out.push({ t: best.w, hi: true });
    rest = rest.slice(best.at + best.w.length);
    budget.left -= 1;
  }
  if (rest) out.push({ t: rest, hi: false });
  return out;
}

function drawGoldLabel(ctx: CanvasRenderingContext2D, text: string, x: number, y: number, alpha: number) {
  ctx.save();
  ctx.globalAlpha *= alpha;
  ctx.fillStyle = '#D4AF37';
  ctx.fillRect(x, y + 14, 48 * alpha, 3);
  ctx.font = `700 28px ${CARD_FONT}`;
  ctx.textBaseline = 'top';
  ctx.fillText(text, x + 64, y);
  ctx.restore();
}

function drawCinematicCut(ctx: CanvasRenderingContext2D, cut: ReelCut, local: number, state: ReelState, idx: number) {
  const p = easeIO(local / Math.max(0.1, cut.duration));
  const photoIdx =
    cut.kind === 'end'
      ? state.cuts.slice(0, idx).reverse().find((c) => c.photo !== null && state.images[c.photo] && !state.isCard[c.photo])?.photo ?? null
      : cut.photo;

  if (photoIdx !== null && state.images[photoIdx]) {
    drawPhoto(ctx, state.images[photoIdx]!, p, idx % 2 === 0 ? 1 : -1, state.isCard[photoIdx]);
  }

  if (cut.kind === 'end') {
    ctx.fillStyle = `rgba(0,0,0,${(0.48 * easeOut(local / 0.5)).toFixed(3)})`;
    ctx.fillRect(0, 0, REEL_W, REEL_H);
    const maxW = REEL_W - PAD - SAFE_RIGHT;
    const x = PAD;
    let y = SAFE_BOTTOM - 30 - 340;
    const a = easeOut((local - 0.15) / 0.5);
    drawGoldLabel(ctx, state.categoryLabel || '안내', x, y, a);
    y += 58;
    ctx.save();
    ctx.globalAlpha = a;
    ctx.textBaseline = 'top';
    ctx.fillStyle = '#FFFFFF';
    ctx.font = `800 84px ${TITLE_FONT}`;
    wrapText(ctx, cut.text || state.panel.brand || state.panel.author || 'PostReel', maxW, 2).forEach((l) => {
      ctx.fillText(l, x, y);
      y += 96;
    });
    ctx.fillStyle = '#D4AF37';
    ctx.fillRect(x, y + 18, 84 * a, 4);
    y += 48;
    if (state.panel.cta) {
      ctx.font = `600 40px ${CARD_FONT}`;
      ctx.fillStyle = '#F0D98A';
      wrapText(ctx, state.panel.cta, maxW, 2).forEach((l) => {
        ctx.fillText(l, x, y);
        y += 52;
      });
    }
    const presetNote = REEL_PRESETS[state.preset]?.endNote;
    if (presetNote) {
      ctx.font = `500 32px ${CARD_FONT}`;
      ctx.fillStyle = 'rgba(255,255,255,0.82)';
      ctx.fillText(presetNote, x, y + 8);
    }
    ctx.restore();
    return;
  }

  // 일반/훅 자막
  const manual: string[] = [];
  const cleanText = String(cut.text || '').replace(/==(.+?)==/g, (_, w) => {
    manual.push(w.trim());
    return w;
  });
  if (!cleanText.trim()) {
    cut._box = null;
    return;
  }
  const isHook = cut.kind === 'hook';
  const maxW = REEL_W - PAD - SAFE_RIGHT;
  const sizes = isHook ? [104, 92, 82, 72] : [88, 78, 68, 60];
  let size = sizes[sizes.length - 1];
  let lines: string[] = [];
  ctx.save();
  for (const s of sizes) {
    ctx.font = `800 ${s}px ${TITLE_FONT}`;
    const l = wrapText(ctx, cleanText, maxW, 99);
    if (l.length <= 3 || s === sizes[sizes.length - 1]) {
      size = s;
      lines = l.length <= 3 ? l : wrapText(ctx, cleanText, maxW, 3);
      break;
    }
  }
  const lh = Math.round(size * 1.16);
  const label = isHook
    ? state.categoryLabel
    : cut.secIndex
      ? `${String(cut.secIndex).padStart(2, '0')} / ${String(cut.secCount || 1).padStart(2, '0')}`
      : '';
  const labelH = label ? 54 : 0;
  const blockW = Math.min(maxW, Math.max(label ? 220 : 0, ...lines.map((l) => ctx.measureText(l).width)));
  const blockH = labelH + lines.length * lh;
  const lowerTop = SAFE_BOTTOM - 30 - blockH;
  const defTop = { top: SAFE_TOP + 120, middle: (REEL_H - blockH) / 2, lower: lowerTop }[cut.pos] ?? lowerTop;
  const x = Number.isFinite(cut.cx) ? Math.max(PAD, Math.min(REEL_W - SAFE_RIGHT - blockW, cut.cx! - blockW / 2)) : PAD;
  const cy = Number.isFinite(cut.cy) ? cut.cy! : defTop + blockH / 2;
  const y = Math.max(SAFE_TOP + 20, Math.min(SAFE_BOTTOM - blockH, cy - blockH / 2));
  cut._box = { x, y, w: blockW, h: blockH };

  const out = easeOut((local - (cut.duration - 0.25)) / 0.25);
  ctx.globalAlpha *= 1 - out;
  if (label) drawGoldLabel(ctx, label, x, y, easeOut(local / 0.45));
  const words = [...manual, ...state.keywords].filter(Boolean);
  const budget = { left: manual.length ? Math.min(2, manual.length) : 1 };
  ctx.textBaseline = 'top';
  ctx.shadowColor = 'rgba(0,0,0,0.5)';
  ctx.shadowBlur = 24;
  ctx.shadowOffsetY = 5;

  lines.forEach((l, i) => {
    const top = y + labelH + i * lh;
    const a = isHook && i === 0 ? 1 : easeOut((local - i * 0.12) / 0.4);
    const dy = (1 - a) * lh * 0.6;
    let px = x;
    splitHighlights(l, words, budget).forEach((seg) => {
      ctx.fillStyle = seg.hi ? '#D4AF37' : '#FFFFFF';
      ctx.fillText(seg.t, px, top + dy);
      px += ctx.measureText(seg.t).width;
    });
  });
  ctx.restore();
}

function drawKineticCut(ctx: CanvasRenderingContext2D, cut: ReelCut, local: number, state: ReelState, idx: number) {
  const photoIdx =
    cut.kind === 'end'
      ? state.cuts.slice(0, idx).reverse().find((c) => c.photo !== null && state.images[c.photo])?.photo ?? null
      : cut.photo;
  if (photoIdx !== null && state.images[photoIdx]) {
    drawCover(ctx, state.images[photoIdx]!, 0, 0, REEL_W, REEL_H, 1.04 + 0.06 * easeOut(local / 0.6));
  }
  ctx.fillStyle = cut.kind === 'end' ? 'rgba(6,8,10,0.65)' : 'rgba(6,8,10,0.36)';
  ctx.fillRect(0, 0, REEL_W, REEL_H);

  const text = cut.kind === 'end' ? `${cut.text} ${state.panel.cta}`.trim() : cut.text.replace(/==(.+?)==/g, '$1');
  const words = plainText(text).split(/\s+/).filter(Boolean);
  if (!words.length) return;

  const activeIdx = Math.min(words.length - 1, Math.floor((local / Math.max(0.2, cut.duration * 0.85)) * words.length));
  const maxW = REEL_W - PAD - SAFE_RIGHT;
  const size = cut.kind === 'hook' ? 92 : 76;
  const lh = Math.round(size * 1.24);
  ctx.save();
  ctx.font = `800 ${size}px ${TITLE_FONT}`;
  ctx.textBaseline = 'top';

  // 줄 배치
  const sp = ctx.measureText(' ').width;
  const rows: { w: string; idx: number }[][] = [];
  let row: { w: string; idx: number }[] = [];
  let rw = 0;
  words.forEach((w, i) => {
    const ww = ctx.measureText(w).width + 24;
    if (row.length && rw + ww > maxW) {
      rows.push(row);
      row = [];
      rw = 0;
    }
    row.push({ w, idx: i });
    rw += ww + sp;
  });
  if (row.length) rows.push(row);

  const blockH = rows.length * lh;
  const lowerTop = SAFE_BOTTOM - 40 - blockH;
  const defTop = { top: SAFE_TOP + 120, middle: (REEL_H - blockH) / 2, lower: lowerTop }[cut.pos] ?? lowerTop;
  const x = Number.isFinite(cut.cx) ? Math.max(PAD, Math.min(REEL_W - SAFE_RIGHT - maxW * 0.6, cut.cx! - maxW / 2)) : PAD;
  const y = Number.isFinite(cut.cy) ? Math.max(SAFE_TOP + 20, Math.min(SAFE_BOTTOM - blockH, cut.cy! - blockH / 2)) : defTop;
  cut._box = { x, y, w: maxW, h: blockH };

  rows.forEach((r, rIdx) => {
    let px = x;
    const top = y + rIdx * lh;
    r.forEach(({ w, idx: wi }) => {
      const tw = ctx.measureText(w).width;
      if (wi === activeIdx) {
        ctx.fillStyle = '#FFD43B';
        roundRect(ctx, px - 12, top - 4, tw + 24, size * 1.15, 14);
        ctx.fill();
        ctx.fillStyle = '#111111';
      } else {
        ctx.fillStyle = wi < activeIdx ? '#FFFFFF' : 'rgba(255,255,255,0.45)';
      }
      ctx.fillText(w, px, top);
      px += tw + sp + 12;
    });
  });
  ctx.restore();
}

function drawSpecCut(ctx: CanvasRenderingContext2D, cut: ReelCut, local: number, state: ReelState, idx: number) {
  ctx.fillStyle = '#EEECE7';
  ctx.fillRect(0, 0, REEL_W, REEL_H);

  const photoIdx =
    cut.kind === 'end'
      ? state.cuts.slice(0, idx).reverse().find((c) => c.photo !== null && state.images[c.photo])?.photo ?? null
      : cut.photo;
  const cardX = 56;
  const cardW = REEL_W - 112;
  const photoY = 230;
  const photoH = 820;

  if (photoIdx !== null && state.images[photoIdx]) {
    ctx.save();
    roundRect(ctx, cardX, photoY, cardW, photoH, 28);
    ctx.clip();
    drawCover(ctx, state.images[photoIdx]!, cardX, photoY, cardW, photoH, 1.03 + 0.05 * easeIO(local / Math.max(0.1, cut.duration)));
    ctx.restore();
  }

  // 하단 스펙/자막 카드 영역
  let y = photoY + photoH + 54;
  ctx.save();
  ctx.textBaseline = 'top';
  ctx.fillStyle = '#1E4636';
  ctx.font = `700 30px ${CARD_FONT}`;
  ctx.fillText(state.panel.brand || state.categoryLabel || 'POSTREEL', cardX, y);
  y += 48;

  ctx.fillStyle = '#121416';
  ctx.font = `800 66px ${TITLE_FONT}`;
  const titleStr = cut.kind === 'end' ? `${state.panel.titleLine1} ${state.panel.titleLine2}`.trim() || cut.text : cut.text.replace(/==(.+?)==/g, '$1');
  wrapText(ctx, titleStr, cardW - 40, 2).forEach((l) => {
    ctx.fillText(l, cardX, y);
    y += 80;
  });

  if (state.panel.highlightValue) {
    y += 16;
    ctx.fillStyle = '#1E4636';
    ctx.font = `800 46px ${TITLE_FONT}`;
    ctx.fillText(state.panel.highlightValue, cardX, y);
    y += 62;
  }

  const subInfo = [state.panel.detail1, state.panel.detail2, cut.kind === 'end' ? state.panel.cta : ''].filter(Boolean).join(' · ');
  if (subInfo) {
    ctx.fillStyle = '#53595E';
    ctx.font = `500 32px ${CARD_FONT}`;
    wrapText(ctx, subInfo, cardW - 40, 2).forEach((l) => {
      ctx.fillText(l, cardX, y);
      y += 44;
    });
  }
  ctx.restore();
}

function drawPanelCut(ctx: CanvasRenderingContext2D, cut: ReelCut, local: number, state: ReelState, idx: number) {
  const photoIdx =
    cut.kind === 'end'
      ? state.cuts.slice(0, idx).reverse().find((c) => c.photo !== null && state.images[c.photo])?.photo ?? null
      : cut.photo;
  if (photoIdx !== null && state.images[photoIdx]) {
    drawCover(ctx, state.images[photoIdx]!, 0, 0, REEL_W, REEL_H, 1.03 + 0.05 * easeIO(local / Math.max(0.1, cut.duration)));
  }

  // 좌측 반투명 정보 패널 (전품목 범용)
  const px = 28;
  const py = 220;
  const pw = 468;
  const ph = 1440;
  ctx.save();
  ctx.fillStyle = 'rgba(14, 17, 22, 0.78)';
  roundRect(ctx, px, py, pw, ph, 24);
  ctx.fill();
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.14)';
  ctx.lineWidth = 2;
  ctx.stroke();

  const tx = px + 36;
  const tw = pw - 72;
  let y = py + 58;
  ctx.textBaseline = 'top';

  if (state.panel.brand) {
    ctx.fillStyle = '#D4AF37';
    ctx.font = `600 30px ${CARD_FONT}`;
    ctx.fillText(state.panel.brand, tx, y);
    y += 54;
  }

  ctx.fillStyle = '#FFFFFF';
  ctx.font = `300 68px ${CARD_FONT}`;
  wrapText(ctx, state.panel.titleLine1 || cut.text, tw, 2).forEach((l) => {
    ctx.fillText(l, tx, y);
    y += 78;
  });

  if (state.panel.titleLine2) {
    ctx.font = `800 72px ${TITLE_FONT}`;
    wrapText(ctx, state.panel.titleLine2, tw, 2).forEach((l) => {
      ctx.fillText(l, tx, y);
      y += 84;
    });
  }

  y += 26;
  ctx.fillStyle = '#D4AF37';
  ctx.fillRect(tx, y, 72, 4);
  y += 34;

  if (state.panel.highlightValue) {
    ctx.fillStyle = '#F5E1A4';
    ctx.font = `700 46px ${CARD_FONT}`;
    wrapText(ctx, state.panel.highlightValue, tw, 2).forEach((l) => {
      ctx.fillText(l, tx, y);
      y += 58;
    });
    y += 20;
  }

  ctx.fillStyle = 'rgba(255,255,255,0.85)';
  ctx.font = `400 30px ${CARD_FONT}`;
  [state.panel.detail1, state.panel.detail2].filter(Boolean).forEach((d) => {
    wrapText(ctx, d, tw, 2).forEach((l) => {
      ctx.fillText(l, tx, y);
      y += 42;
    });
    y += 12;
  });

  // 현재 컷 자막
  if (cut.kind !== 'end' && cut.text) {
    y = Math.max(y + 24, py + ph - 400);
    ctx.fillStyle = '#FFFFFF';
    ctx.font = `700 38px ${CARD_FONT}`;
    wrapText(ctx, cut.text.replace(/==(.+?)==/g, '$1'), tw, 3).forEach((l) => {
      ctx.fillText(l, tx, y);
      y += 50;
    });
  }

  // 하단 작성자 · CTA
  let fy = py + ph - 165;
  ctx.fillStyle = 'rgba(255,255,255,0.22)';
  ctx.fillRect(tx, fy, tw, 1);
  fy += 24;
  if (state.panel.author) {
    ctx.fillStyle = '#FFFFFF';
    ctx.font = `700 34px ${CARD_FONT}`;
    ctx.fillText(state.panel.author, tx, fy);
    fy += 46;
  }
  if (state.panel.cta) {
    ctx.fillStyle = '#D4AF37';
    ctx.font = `600 30px ${CARD_FONT}`;
    wrapText(ctx, state.panel.cta, tw, 2).forEach((l) => {
      ctx.fillText(l, tx, fy);
      fy += 38;
    });
  }
  ctx.restore();
}

export function drawReelFrame(ctx: CanvasRenderingContext2D, t: number, state: ReelState) {
  ctx.fillStyle = '#0A0D10';
  ctx.fillRect(0, 0, REEL_W, REEL_H);

  let idx = state.cuts.findIndex((c) => t >= c.start && t < c.start + c.duration);
  if (idx < 0) idx = state.cuts.length - 1;
  const cut = state.cuts[idx];
  if (!cut) return;
  const local = Math.max(0, t - cut.start);

  if (state.template === 'kinetic') drawKineticCut(ctx, cut, local, state, idx);
  else if (state.template === 'spec') drawSpecCut(ctx, cut, local, state, idx);
  else if (state.template === 'panel') drawPanelCut(ctx, cut, local, state, idx);
  else drawCinematicCut(ctx, cut, local, state, idx);

  // 상단 진행 바
  const progress = Math.min(1, Math.max(0, t / Math.max(0.1, state.totalDuration)));
  ctx.fillStyle = 'rgba(255,255,255,0.22)';
  ctx.fillRect(48, 42, REEL_W - 96, 6);
  ctx.fillStyle = '#D4AF37';
  ctx.fillRect(48, 42, (REEL_W - 96) * progress, 6);
}

// ── Gemini TTS + IndexedDB 7일 캐싱 ────────────────────────────────────────

function openVoiceCacheDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open('postreel_tts_cache', 1);
    req.onupgradeneeded = () => {
      if (!req.result.objectStoreNames.contains('voices')) {
        req.result.createObjectStore('voices');
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function getCachedVoice(key: string): Promise<{ mimeType: string; base64: string } | null> {
  try {
    const db = await openVoiceCacheDb();
    return await new Promise((resolve) => {
      const tx = db.transaction('voices', 'readonly');
      const req = tx.objectStore('voices').get(key);
      req.onsuccess = () => {
        const val = req.result;
        if (val && Date.now() - val.savedAt < 7 * 86400 * 1000) {
          resolve({ mimeType: val.mimeType, base64: val.base64 });
        } else {
          resolve(null);
        }
      };
      req.onerror = () => resolve(null);
    });
  } catch {
    return null;
  }
}

async function putCachedVoice(key: string, mimeType: string, base64: string): Promise<void> {
  try {
    const db = await openVoiceCacheDb();
    const tx = db.transaction('voices', 'readwrite');
    tx.objectStore('voices').put({ mimeType, base64, savedAt: Date.now() }, key);
  } catch {
    // ignore cache error
  }
}

function pcm16ToAudioBuffer(audioCtx: BaseAudioContext, base64: string, sampleRate = 24000): AudioBuffer {
  const bin = atob(base64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  const samples = Math.floor(bytes.length / 2);
  const buf = audioCtx.createBuffer(1, samples, sampleRate);
  const ch = buf.getChannelData(0);
  const view = new DataView(bytes.buffer);
  for (let i = 0; i < samples; i++) {
    ch[i] = view.getInt16(i * 2, true) / 32768;
  }
  return buf;
}

export async function generateReelVoice(apiKey: string, state: ReelState): Promise<AudioBuffer> {
  const lines = state.cuts.map((c) => (c.narration || c.text || '').replace(/==(.+?)==/g, '$1').trim());
  const script = lines.join('\n\n').slice(0, 320);
  const cacheKey = `${state.voiceId}::${script}`;
  const audioCtx = new AudioContext();

  let raw = await getCachedVoice(cacheKey);
  if (!raw) {
    let lastErr = '';
    for (const model of TTS_MODELS) {
      const resp = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            contents: [{ parts: [{ text: `자연스럽고 또렷하게 한국어로 읽어 주세요. 줄바꿈 사이에는 짧게 쉬어 주세요.\n\n${script}` }] }],
            generationConfig: {
              responseModalities: ['AUDIO'],
              speechConfig: {
                voiceConfig: { prebuiltVoiceConfig: { voiceName: state.voiceId } },
              },
            },
          }),
        }
      );
      if (!resp.ok) {
        lastErr = `HTTP ${resp.status}`;
        continue;
      }
      const json = await resp.json();
      const part = json?.candidates?.[0]?.content?.parts?.find((p: { inlineData?: { data?: string } }) => p.inlineData?.data);
      if (part?.inlineData?.data) {
        raw = { mimeType: part.inlineData.mimeType || 'audio/L16;rate=24000', base64: part.inlineData.data };
        await putCachedVoice(cacheKey, raw.mimeType, raw.base64);
        break;
      }
    }
    if (!raw) throw new Error(`TTS 음성 생성 실패 (${lastErr || '응답 없음'})`);
  }

  let buffer: AudioBuffer;
  if (/pcm|L16/i.test(raw.mimeType)) {
    const rateMatch = raw.mimeType.match(/rate=(\d+)/);
    buffer = pcm16ToAudioBuffer(audioCtx, raw.base64, rateMatch ? Number(rateMatch[1]) : 24000);
  } else {
    const bin = atob(raw.base64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    buffer = await audioCtx.decodeAudioData(bytes.buffer.slice(0));
  }
  await audioCtx.close();

  state.voiceBuffer = buffer;
  state.voiceMarks = findVoiceMarks(buffer, lines);
  planReelTimeline(state);
  return buffer;
}

// ── BGM 로드 + 오프라인 믹싱 + WebCodecs/mp4-muxer 고속 MP4 인코딩 ──────────

const musicBufferCache = new Map<string, AudioBuffer>();

async function loadMusicBuffer(musicId: string): Promise<AudioBuffer | null> {
  const item = REEL_MUSIC.find((m) => m.id === musicId);
  if (!item || !item.file) return null;
  if (musicBufferCache.has(musicId)) return musicBufferCache.get(musicId)!;
  const resp = await fetch(item.file);
  if (!resp.ok) return null;
  const arr = await resp.arrayBuffer();
  const ctx = new AudioContext();
  const decoded = await ctx.decodeAudioData(arr);
  await ctx.close();
  musicBufferCache.set(musicId, decoded);
  return decoded;
}

async function renderMixedAudio(state: ReelState): Promise<AudioBuffer | null> {
  const musicBuf = state.musicId !== 'none' ? await loadMusicBuffer(state.musicId) : null;
  const voiceBuf = state.voiceEnabled ? state.voiceBuffer : null;
  if (!musicBuf && !voiceBuf) return null;

  const sampleRate = 48000;
  const total = Math.max(1, state.totalDuration);
  const offline = new OfflineAudioContext(2, Math.ceil(total * sampleRate), sampleRate);

  if (musicBuf) {
    const src = offline.createBufferSource();
    src.buffer = musicBuf;
    src.loop = true;
    const gain = offline.createGain();
    const baseVol = voiceBuf ? 0.18 : 0.45;
    gain.gain.setValueAtTime(baseVol, 0);
    gain.gain.setValueAtTime(baseVol, Math.max(0, total - 1.2));
    gain.gain.linearRampToValueAtTime(0.001, total);
    src.connect(gain);
    gain.connect(offline.destination);
    src.start(0);
    src.stop(total);
  }

  if (voiceBuf) {
    const src = offline.createBufferSource();
    src.buffer = voiceBuf;
    const gain = offline.createGain();
    gain.gain.setValueAtTime(1.0, 0);
    src.connect(gain);
    gain.connect(offline.destination);
    src.start(VOICE_DELAY);
  }

  return offline.startRendering();
}

async function loadMp4Muxer(): Promise<any> {
  if ((window as any).Mp4Muxer) return (window as any).Mp4Muxer;
  await new Promise<void>((resolve, reject) => {
    const s = document.createElement('script');
    s.src = '/vendor/mp4-muxer/mp4-muxer-5.2.2.js';
    s.onload = () => resolve();
    s.onerror = reject;
    document.head.appendChild(s);
  });
  return (window as any).Mp4Muxer;
}

export async function exportReelVideo(
  state: ReelState,
  onProgress?: (pct: number, msg: string) => void
): Promise<{ blob: Blob; ext: 'mp4' | 'webm' }> {
  await ensureReelFont();
  const canvas = document.createElement('canvas');
  canvas.width = REEL_W;
  canvas.height = REEL_H;
  const ctx = canvas.getContext('2d')!;
  const fps = 30;
  const totalFrames = Math.max(1, Math.ceil(state.totalDuration * fps));

  const mixedAudio = await renderMixedAudio(state);

  // 1순위: WebCodecs + mp4-muxer 고속 MP4 인코딩
  if (typeof (window as any).VideoEncoder !== 'undefined') {
    try {
      onProgress?.(5, 'MP4 고속 인코더 초기화 중...');
      const Mp4Muxer = await loadMp4Muxer();
      const target = new Mp4Muxer.ArrayBufferTarget();
      const hasAudio = Boolean(mixedAudio && typeof (window as any).AudioEncoder !== 'undefined');
      const muxer = new Mp4Muxer.Muxer({
        target,
        video: { codec: 'avc', width: REEL_W, height: REEL_H },
        ...(hasAudio ? { audio: { codec: 'aac', numberOfChannels: 2, sampleRate: 48000 } } : {}),
        fastStart: 'in-memory',
      });

      const vEnc = new (window as any).VideoEncoder({
        output: (chunk: any, meta: any) => muxer.addVideoChunk(chunk, meta),
        error: (e: any) => {
          throw e;
        },
      });
      vEnc.configure({
        codec: 'avc1.640028',
        width: REEL_W,
        height: REEL_H,
        bitrate: 6_000_000,
        framerate: fps,
      });

      for (let f = 0; f < totalFrames; f++) {
        const t = f / fps;
        drawReelFrame(ctx, t, state);
        const frame = new (window as any).VideoFrame(canvas, { timestamp: Math.round(t * 1_000_000) });
        vEnc.encode(frame, { keyFrame: f % 60 === 0 });
        frame.close();
        if (f % 10 === 0) {
          onProgress?.(10 + Math.round((f / totalFrames) * 75), `프레임 인코딩 중 (${f}/${totalFrames})`);
          await new Promise((r) => setTimeout(r, 0));
        }
      }
      await vEnc.flush();
      vEnc.close();

      if (hasAudio && mixedAudio) {
        onProgress?.(88, '오디오 트랙 믹싱 중...');
        const aEnc = new (window as any).AudioEncoder({
          output: (chunk: any, meta: any) => muxer.addAudioChunk(chunk, meta),
          error: (e: any) => {
            throw e;
          },
        });
        aEnc.configure({
          codec: 'mp4a.40.2',
          numberOfChannels: 2,
          sampleRate: 48000,
          bitrate: 128_000,
        });
        const ch0 = mixedAudio.getChannelData(0);
        const ch1 = mixedAudio.numberOfChannels > 1 ? mixedAudio.getChannelData(1) : ch0;
        const step = 4800; // 0.1s chunk
        for (let off = 0; off < mixedAudio.length; off += step) {
          const len = Math.min(step, mixedAudio.length - off);
          const planar = new Float32Array(len * 2);
          planar.set(ch0.subarray(off, off + len), 0);
          planar.set(ch1.subarray(off, off + len), len);
          const audioData = new (window as any).AudioData({
            format: 'f32-planar',
            sampleRate: 48000,
            numberOfFrames: len,
            numberOfChannels: 2,
            timestamp: Math.round((off / 48000) * 1_000_000),
            data: planar,
          });
          aEnc.encode(audioData);
          audioData.close();
        }
        await aEnc.flush();
        aEnc.close();
      }

      muxer.finalize();
      onProgress?.(100, 'MP4 생성 완료');
      return { blob: new Blob([target.buffer], { type: 'video/mp4' }), ext: 'mp4' };
    } catch (err) {
      console.warn('[PostReel] WebCodecs MP4 폴백:', err);
    }
  }

  // 2순위 폴백: MediaRecorder 실시간 녹화
  onProgress?.(10, '실시간 녹화 모드로 저장 중...');
  const stream = canvas.captureStream(fps);
  const mime = MediaRecorder.isTypeSupported('video/mp4') ? 'video/mp4' : 'video/webm;codecs=vp9';
  const rec = new MediaRecorder(stream, { mimeType: mime, videoBitsPerSecond: 5_000_000 });
  const chunks: BlobPart[] = [];
  rec.ondataavailable = (e) => {
    if (e.data.size > 0) chunks.push(e.data);
  };
  const done = new Promise<Blob>((resolve) => {
    rec.onstop = () => resolve(new Blob(chunks, { type: mime }));
  });
  rec.start();
  const t0 = performance.now();
  while (true) {
    const elapsed = (performance.now() - t0) / 1000;
    if (elapsed >= state.totalDuration) break;
    drawReelFrame(ctx, elapsed, state);
    onProgress?.(10 + Math.round((elapsed / state.totalDuration) * 85), `녹화 중 (${elapsed.toFixed(1)}초)`);
    await new Promise((r) => requestAnimationFrame(r));
  }
  rec.stop();
  const blob = await done;
  onProgress?.(100, '저장 완료');
  return { blob, ext: mime.includes('mp4') ? 'mp4' : 'webm' };
}

export function buildReelCaption(state: ReelState, sb: Storyboard, profile: BlogProfile): string {
  const hook = state.cuts[0]?.text?.replace(/==(.+?)==/g, '$1') || sb.title;
  const bullets = (sb.spec_summary || []).slice(0, 3).map((s) => `• ${s}`).join('\n');
  const links = [
    profile.kakaoLink ? `카카오톡 상담: ${profile.kakaoLink}` : '',
    profile.youtubeLink ? `유튜브: ${profile.youtubeLink}` : '',
    profile.instagramLink ? `인스타그램: ${profile.instagramLink}` : '',
    profile.homepageLink || profile.link ? `홈페이지: ${profile.homepageLink || profile.link}` : '',
  ]
    .filter(Boolean)
    .join('\n');
  const cta = [profile.ctaText, links].filter(Boolean).join('\n');
  const tags = (sb.hashtags || []).slice(0, 10).map((t) => `#${t.replace(/^#/, '')}`).join(' ');
  return [hook, bullets, cta, tags].filter(Boolean).join('\n\n');
}
