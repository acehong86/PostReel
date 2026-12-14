import {
  type AppStateData,
  type BlogDraft,
  type BlogDraftSummary,
  type BlogProfile,
  type LoginCheckResult,
  type PhotoItem,
  type PhotoLayout,
  type PublishResult,
  type RefPage,
  type RelayPayload,
  type RelayServerInfo,
  type Storyboard,
  isTauriEnv,
  tauriInvoke,
  tauriListen,
} from './modules/types';
import {
  CATEGORY_PRESETS,
  INDUSTRY_PRESETS,
  detectCategoryFromText,
  getCategoryPreset,
} from './modules/prompts';
import {
  buildNoPhotoImages,
  fileToCompressedPhoto,
  generateSectionAiPhoto,
  parseReferenceFiles,
} from './modules/image-studio';
import {
  fetchAvailableTextModels,
  generateStoryboard,
  learnNaverBlogStyle,
  testGeminiConnection,
} from './modules/blog-generator';
import { checkAppUpdate, installAppUpdate } from './modules/updater';
import type { Update } from '@tauri-apps/plugin-updater';
import {
  REEL_H,
  REEL_MUSIC,
  REEL_PRESETS,
  REEL_TEMPLATES,
  REEL_VOICES,
  REEL_W,
  type ReelPresetId,
  type ReelState,
  type ReelTemplateId,
  buildReelCaption,
  createReelStateFromBlog,
  drawReelFrame,
  exportReelVideo,
  generateReelVoice,
  hasRiskyAdWords,
  planReelTimeline,
} from './modules/reels-studio';

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;

const DEFAULT_PROFILE: BlogProfile = {
  id: 'default',
  profileName: '기본 블로그 프로필',
  personaMode: 'business',
  defaultIndustry: 'commerce',
  brandName: '',
  authorName: '',
  roleTitle: '',
  region: '',
  phone: '',
  link: '',
  kakaoLink: '',
  youtubeLink: '',
  instagramLink: '',
  homepageLink: '',
  ctaText: '자세한 내용은 본문과 댓글로 편하게 문의해 주세요.',
  cardImageDataUrl: '',
  naverBlogId: '',
  tistoryBlogName: '',
  styleGuide: '',
  styleSourceUrl: '',
  cardTheme: 'modern-dark',
  aiWatermarkText: 'AI 생성 이미지',
};

let appState: AppStateData = {
  geminiApiKey: '',
  geminiModel: 'gemini-3.5-flash-lite',
  activeProfileId: 'default',
  publishTarget: 'naver',
  profiles: [{ ...DEFAULT_PROFILE }],
};

let selectedCategoryId = 'review';
let userPickedCategory = false;
let photos: PhotoItem[] = [];
let refPages: RefPage[] = [];
let currentStoryboard: Storyboard | null = null;
let currentDraftId = '';
let previewMode: 'visual' | 'mobile' = 'visual';

let reelState: ReelState | null = null;
let reelRafId = 0;
let reelDragging = false;
let pendingUpdate: Update | null = null;

function getActiveProfile(): BlogProfile {
  return appState.profiles.find((p) => p.id === appState.activeProfileId) || appState.profiles[0];
}

let toastTimer = 0;
function showToast(msg: string) {
  const el = $('toast');
  el.textContent = msg;
  el.style.display = 'block';
  window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => {
    el.style.display = 'none';
  }, 3200);
}

// ── 상태 로드 · 저장 ────────────────────────────────────────────────────────

async function loadState() {
  try {
    if (isTauriEnv()) {
      appState = await tauriInvoke<AppStateData>('load_app_state');
    } else {
      const saved = localStorage.getItem('postreel_state');
      if (saved) appState = JSON.parse(saved);
    }
  } catch (e) {
    console.warn('상태 불러오기 실패:', e);
  }
  if (!appState.profiles?.length) {
    appState.profiles = [{ ...DEFAULT_PROFILE }];
    appState.activeProfileId = 'default';
  }
  syncProfileUI();
  syncSettingsForm();
  refreshDraftBadge();
}

async function persistState() {
  try {
    if (isTauriEnv()) {
      await tauriInvoke('save_app_state', { state: appState });
    } else {
      localStorage.setItem('postreel_state', JSON.stringify(appState));
    }
  } catch (e) {
    showToast(`설정 저장 오류: ${e}`);
  }
  syncProfileUI();
}

function syncProfileUI() {
  const sel = $<HTMLSelectElement>('profileSelect');
  sel.innerHTML = appState.profiles
    .map((p) => `<option value="${p.id}" ${p.id === appState.activeProfileId ? 'selected' : ''}>${escapeHtml(p.profileName || '프로필')}</option>`)
    .join('');

  const prof = getActiveProfile();
  $<HTMLSelectElement>('industrySelect').value = prof.defaultIndustry || 'commerce';
  toggleCustomIndustryInput();
  $<HTMLSelectElement>('publishTargetSelect').value = appState.publishTarget || 'naver';

  const hasKey = Boolean(appState.geminiApiKey.trim());
  $('apiKeyDot').classList.toggle('ok', hasKey);
  $('apiKeyStatusText').textContent = hasKey
    ? `Gemini (${appState.geminiModel || '자동'})`
    : 'Gemini API 키 미등록';
  const badge = $('activeModelBadge');
  if (badge) badge.textContent = `적용 중: ${appState.geminiModel || '자동 선택'}`;
}

const DEFAULT_MODEL_OPTIONS = [
  'gemini-3.8-flash',
  'gemini-3.6-flash',
  'gemini-3.5-flash',
  'gemini-3.5-flash-lite',
  'gemini-3.0-flash',
  'gemini-2.5-flash',
];

function populateModelDropdown(models: string[], selectedModel?: string) {
  const sel = $<HTMLSelectElement>('cfgModel');
  const current = (selectedModel || appState.geminiModel || 'gemini-3.5-flash-lite').trim();
  const list = Array.from(new Set([current, ...models, ...DEFAULT_MODEL_OPTIONS].filter(Boolean)));
  sel.innerHTML = list
    .map((m) => `<option value="${escapeHtml(m)}" ${m === current ? 'selected' : ''}>${escapeHtml(m)}</option>`)
    .join('');
  sel.value = current;
  const badge = $('activeModelBadge');
  if (badge) badge.textContent = `적용 중: ${current}`;
}

function getProfileSocialLinks(p: BlogProfile): { kind: 'kakao' | 'youtube' | 'instagram' | 'homepage'; label: string; url: string }[] {
  const out: { kind: 'kakao' | 'youtube' | 'instagram' | 'homepage'; label: string; url: string }[] = [];
  if (p.kakaoLink?.trim()) out.push({ kind: 'kakao', label: '카카오톡 상담', url: p.kakaoLink.trim() });
  if (p.youtubeLink?.trim()) out.push({ kind: 'youtube', label: '유튜브', url: p.youtubeLink.trim() });
  if (p.instagramLink?.trim()) out.push({ kind: 'instagram', label: '인스타그램', url: p.instagramLink.trim() });
  const home = (p.homepageLink || p.link || '').trim();
  if (home) out.push({ kind: 'homepage', label: '홈페이지 / 스토어', url: home });
  return out;
}

function syncSettingsForm() {
  const p = getActiveProfile();
  $<HTMLInputElement>('cfgApiKey').value = appState.geminiApiKey || '';
  populateModelDropdown(DEFAULT_MODEL_OPTIONS, appState.geminiModel || 'gemini-3.5-flash-lite');
  $<HTMLInputElement>('cfgNaverId').value = p.naverBlogId || '';
  $<HTMLInputElement>('cfgTistoryName').value = p.tistoryBlogName || '';
  $<HTMLInputElement>('cfgProfileName').value = p.profileName || '';
  $<HTMLSelectElement>('cfgPersonaMode').value = p.personaMode || 'business';
  $<HTMLInputElement>('cfgBrandName').value = p.brandName || '';
  $<HTMLInputElement>('cfgAuthorName').value = p.authorName || '';
  $<HTMLInputElement>('cfgRoleTitle').value = p.roleTitle || '';
  $<HTMLInputElement>('cfgRegion').value = p.region || '';
  $<HTMLInputElement>('cfgPhone').value = p.phone || '';
  $<HTMLInputElement>('cfgKakaoLink').value = p.kakaoLink || '';
  $<HTMLInputElement>('cfgYoutubeLink').value = p.youtubeLink || '';
  $<HTMLInputElement>('cfgInstagramLink').value = p.instagramLink || '';
  $<HTMLInputElement>('cfgHomepageLink').value = p.homepageLink || p.link || '';
  $<HTMLInputElement>('cfgCtaText').value = p.ctaText || '';
  $<HTMLSelectElement>('cfgCardTheme').value = p.cardTheme || 'modern-dark';
  $<HTMLInputElement>('cfgWatermark').value = p.aiWatermarkText || 'AI 생성 이미지';
  $<HTMLInputElement>('cfgStyleSource').value = p.styleSourceUrl || '';
  $<HTMLTextAreaElement>('cfgStyleGuide').value = p.styleGuide || '';
}

function escapeHtml(s: string): string {
  return String(s || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

// ── 네비게이션 ──────────────────────────────────────────────────────────────

function switchView(viewId: 'blog' | 'reels' | 'settings') {
  document.querySelectorAll('.nav-item').forEach((btn) => {
    btn.classList.toggle('is-active', (btn as HTMLElement).dataset.view === viewId);
  });
  document.querySelectorAll('.view-pane').forEach((pane) => {
    pane.classList.toggle('is-active', pane.id === `view-${viewId}`);
  });
  if (viewId === 'reels' && !reelState && currentStoryboard) {
    initReelsFromCurrentBlog();
  }
}

// ── 업종 · 글 유형 UI ───────────────────────────────────────────────────────

function initSelectors() {
  const indSel = $<HTMLSelectElement>('industrySelect');
  indSel.innerHTML = INDUSTRY_PRESETS.map((p) => `<option value="${p.id}">${p.label}</option>`).join('');
  indSel.addEventListener('change', () => {
    toggleCustomIndustryInput();
    getActiveProfile().defaultIndustry = indSel.value;
    persistState();
  });

  const pillBox = $('categoryPills');
  pillBox.innerHTML = CATEGORY_PRESETS.map(
    (c) => `<button type="button" class="pill-btn ${c.id === selectedCategoryId ? 'is-active' : ''}" data-cat="${c.id}">${c.label}</button>`
  ).join('');
  pillBox.addEventListener('click', (e) => {
    const btn = (e.target as HTMLElement).closest<HTMLButtonElement>('.pill-btn');
    if (!btn || !btn.dataset.cat) return;
    selectedCategoryId = btn.dataset.cat;
    userPickedCategory = true;
    $('categoryAutoHint').style.display = 'none';
    renderCategoryPills();
  });

  // 릴스 셀렉터 초기화
  $<HTMLSelectElement>('reelTemplateSelect').innerHTML = REEL_TEMPLATES.map(
    (t) => `<option value="${t.id}">${t.label}</option>`
  ).join('');
  $<HTMLSelectElement>('reelPresetSelect').innerHTML = Object.values(REEL_PRESETS)
    .map((p) => `<option value="${p.id}">${p.label} (${p.desc})</option>`)
    .join('');
  $<HTMLSelectElement>('reelMusicSelect').innerHTML = REEL_MUSIC.map(
    (m) => `<option value="${m.id}">${m.label}</option>`
  ).join('');
  $<HTMLSelectElement>('reelVoiceSelect').innerHTML = REEL_VOICES.map(
    (v) => `<option value="${v.id}">${v.label}</option>`
  ).join('');
}

function toggleCustomIndustryInput() {
  const isCustom = $<HTMLSelectElement>('industrySelect').value === 'custom';
  $('customIndustryInput').style.display = isCustom ? 'block' : 'none';
}

function renderCategoryPills() {
  document.querySelectorAll('#categoryPills .pill-btn').forEach((el) => {
    el.classList.toggle('is-active', (el as HTMLElement).dataset.cat === selectedCategoryId);
  });
}

function maybeAutoDetectCategory() {
  if (userPickedCategory) return;
  const topic = $<HTMLInputElement>('topicInput').value;
  const memo = $<HTMLTextAreaElement>('memoInput').value;
  const detected = detectCategoryFromText(topic, memo);
  if (detected && detected !== selectedCategoryId) {
    selectedCategoryId = detected;
    renderCategoryPills();
    const hint = $('categoryAutoHint');
    hint.textContent = `${getCategoryPreset(detected).label} 자동 선택`;
    hint.style.display = 'inline-block';
  }
}

// ── 사진 & 참고 자료 ────────────────────────────────────────────────────────

function renderPhotoThumbs() {
  $('photoCountLabel').textContent = `(${photos.length}장 · 사진 없이도 생성 가능)`;
  const grid = $('photoThumbGrid');
  grid.innerHTML = photos
    .map(
      (p, idx) => `
      <div class="thumb-item">
        <img src="${p.dataUrl}" alt="photo ${idx + 1}" />
        <button class="thumb-del" data-del-photo="${idx}" type="button" title="삭제">×</button>
      </div>`
    )
    .join('');
}

function renderRefList() {
  const box = $('refList');
  box.innerHTML = refPages
    .map(
      (r, idx) => `
      <div class="ref-chip">
        <span>${escapeHtml(r.name)}</span>
        <button class="btn-link danger" data-del-ref="${idx}" type="button">삭제</button>
      </div>`
    )
    .join('');
}

// ── AI 원고 생성 ────────────────────────────────────────────────────────────

async function handleGenerateBlog() {
  if (!appState.geminiApiKey.trim()) {
    showToast('먼저 [프로필 · 연동 설정]에서 Gemini API Key를 입력해 주세요.');
    switchView('settings');
    return;
  }

  // 기존 생성 이미지만 있으면 비우기
  if (photos.length > 0 && photos.every((p) => p.generated)) {
    photos = [];
    renderPhotoThumbs();
  }

  const rawTopic = $<HTMLInputElement>('topicInput').value.trim();
  const memo = $<HTMLTextAreaElement>('memoInput').value.trim();
  const industryId = $<HTMLSelectElement>('industrySelect').value;
  const customIndustry = $<HTMLInputElement>('customIndustryInput').value.trim();
  const category = getCategoryPreset(selectedCategoryId);
  const noPhotoMode = photos.length === 0;

  if (noPhotoMode && !rawTopic && !memo && !refPages.length) {
    showToast('사진 없이 생성하려면 핵심 주제나 메모를 한 줄 이상 입력해 주세요.');
    return;
  }

  const btn = $<HTMLButtonElement>('btnGenerateBlog');
  btn.disabled = true;
  let sec = 0;
  let phase = noPhotoMode ? 'AI 원고 생성 중' : '사진 분석 및 AI 원고 생성 중';
  const tick = () => {
    btn.textContent = `${phase} (${sec}초)...`;
  };
  tick();
  const timer = window.setInterval(() => {
    sec++;
    tick();
  }, 1000);

  try {
    const profile = getActiveProfile();
    const topic = rawTopic || `${category.label} 안내`;
    const { storyboard, usedModel } = await generateStoryboard({
      apiKey: appState.geminiApiKey.trim(),
      preferredModel: appState.geminiModel,
      profile,
      industryId,
      customIndustry,
      categoryId: selectedCategoryId,
      topic,
      rawTopic,
      memo,
      photos,
      refPages,
    });

    appState.geminiModel = usedModel;
    if (storyboard.detected_topic && !rawTopic) {
      $<HTMLInputElement>('topicInput').value = storyboard.detected_topic;
    }

    if (noPhotoMode) {
      const allowAi = $<HTMLInputElement>('allowAiImageCheck').checked;
      const res = await buildNoPhotoImages({
        storyboard,
        profile,
        apiKey: appState.geminiApiKey.trim(),
        industryId,
        categoryLabel: category.label,
        topic: storyboard.detected_topic || topic,
        allowAiImage: allowAi,
        onProgress: (msg) => {
          phase = msg;
          tick();
        },
      });
      photos = res.photos;
      renderPhotoThumbs();
    }

    currentStoryboard = storyboard;
    renderBlogPreview();
    showToast(`원고 생성 완료 (${usedModel})`);
  } catch (err) {
    showToast(`생성 오류: ${err instanceof Error ? err.message : String(err)}`);
  } finally {
    window.clearInterval(timer);
    btn.disabled = false;
    btn.textContent = 'AI 블로그 원고 생성';
  }
}

// ── 비주얼 편집 · 미리보기 렌더링 ───────────────────────────────────────────

function renderBlogPreview() {
  const canvas = $('blogPreviewCanvas');
  canvas.classList.toggle('mobile-mode', previewMode === 'mobile');

  if (!currentStoryboard) {
    canvas.innerHTML = `
      <div class="empty-state">
        <div class="empty-title">생성된 원고가 여기에 표시됩니다</div>
        <p>좌측에서 업종과 글 유형을 고르고, 사진 또는 메모를 입력한 뒤 원고를 생성해 보세요.</p>
      </div>`;
    return;
  }

  const sb = currentStoryboard;
  const sectionsHtml = sb.sections
    .map((sec, sIdx) => {
      const layout: PhotoLayout = sec.photo_layout || 'stack';
      const imgsHtml = (sec.photo_indices || [])
        .map((pIdx) => photos[pIdx])
        .filter(Boolean)
        .map((p) => `<img src="${p.dataUrl}" alt="section photo" />`)
        .join('');
      return `
        <div class="section-card">
          <div class="section-head">
            <input class="editable-subtitle" data-sec-sub="${sIdx}" value="${escapeHtml(sec.subtitle)}" />
            <button class="btn-outline compact" data-regen-ai-photo="${sIdx}" type="button">${
              (sec.photo_indices || []).length ? 'AI 사진 다시 생성' : 'AI 사진 생성'
            }</button>
            ${
              (sec.photo_indices || []).length >= 2
                ? `<select class="select-field compact" data-sec-layout="${sIdx}">
                     <option value="stack" ${layout === 'stack' ? 'selected' : ''}>세로 배치</option>
                     <option value="collage" ${layout === 'collage' ? 'selected' : ''}>2열 콜라주</option>
                     <option value="slide" ${layout === 'slide' ? 'selected' : ''}>가로 슬라이드</option>
                   </select>`
                : ''
            }
          </div>
          ${imgsHtml ? `<div class="section-photos layout-${layout}">${imgsHtml}</div>` : ''}
          <textarea class="editable-body" data-sec-body="${sIdx}">${escapeHtml((sec.paragraphs || []).join('\n\n'))}</textarea>
        </div>`;
    })
    .join('');

  const qaHtml = (sb.qa_list || []).length
    ? `<div class="qa-card">
         <strong>자주 묻는 질문 (Q&amp;A)</strong>
         ${sb.qa_list
           .map(
             (q) => `<p style="margin:8px 0 0"><strong>Q. ${escapeHtml(q.question)}</strong><br/>A. ${escapeHtml(q.answer)}</p>`
           )
           .join('')}
       </div>`
    : '';

  const socialLinks = getProfileSocialLinks(getActiveProfile());
  const socialHtml = socialLinks.length
    ? `<div class="social-preview-box">
         <div class="social-preview-title">공식 채널 바로가기</div>
         <div class="social-btn-row">
           ${socialLinks
             .map(
               (s) =>
                 `<a class="social-btn ${s.kind}" href="${escapeHtml(s.url)}" target="_blank" rel="noopener">${escapeHtml(s.label)}</a>`
             )
             .join('')}
         </div>
       </div>`
    : '';

  canvas.innerHTML = `
    <div class="article-sheet">
      <input id="editTitle" class="editable-title" value="${escapeHtml(sb.title)}" />
      <textarea id="editIntro" class="editable-body">${escapeHtml((sb.intro_paragraphs || []).join('\n\n'))}</textarea>
      ${
        sb.spec_summary?.length
          ? `<div class="summary-box">
               <h4>핵심 요약 포인트</h4>
               <ul>${sb.spec_summary.map((s) => `<li>${escapeHtml(s)}</li>`).join('')}</ul>
             </div>`
          : ''
      }
      ${sectionsHtml}
      ${qaHtml}
      <textarea id="editClosing" class="editable-body">${escapeHtml((sb.closing_paragraphs || []).join('\n\n'))}</textarea>
      ${socialHtml}
      <div class="tag-row">
        ${(sb.hashtags || []).map((t) => `<span class="tag-chip">#${escapeHtml(t.replace(/^#/, ''))}</span>`).join('')}
      </div>
    </div>`;

  // 양방향 동기화 바인딩
  $('editTitle').addEventListener('input', (e) => {
    if (currentStoryboard) currentStoryboard.title = (e.target as HTMLInputElement).value;
  });
  $('editIntro').addEventListener('input', (e) => {
    if (currentStoryboard) {
      currentStoryboard.intro_paragraphs = (e.target as HTMLTextAreaElement).value
        .split(/\n{2,}/)
        .map((s) => s.trim())
        .filter(Boolean);
    }
  });
  $('editClosing').addEventListener('input', (e) => {
    if (currentStoryboard) {
      currentStoryboard.closing_paragraphs = (e.target as HTMLTextAreaElement).value
        .split(/\n{2,}/)
        .map((s) => s.trim())
        .filter(Boolean);
    }
  });
  canvas.querySelectorAll<HTMLInputElement>('[data-sec-sub]').forEach((el) => {
    el.addEventListener('input', () => {
      const idx = Number(el.dataset.secSub);
      if (currentStoryboard?.sections[idx]) currentStoryboard.sections[idx].subtitle = el.value;
    });
  });
  canvas.querySelectorAll<HTMLTextAreaElement>('[data-sec-body]').forEach((el) => {
    el.addEventListener('input', () => {
      const idx = Number(el.dataset.secBody);
      if (currentStoryboard?.sections[idx]) {
        currentStoryboard.sections[idx].paragraphs = el.value
          .split(/\n{2,}/)
          .map((s) => s.trim())
          .filter(Boolean);
      }
    });
  });
  canvas.querySelectorAll<HTMLSelectElement>('[data-sec-layout]').forEach((el) => {
    el.addEventListener('change', () => {
      const idx = Number(el.dataset.secLayout);
      if (currentStoryboard?.sections[idx]) {
        currentStoryboard.sections[idx].photo_layout = el.value as PhotoLayout;
        renderBlogPreview();
      }
    });
  });
  canvas.querySelectorAll<HTMLButtonElement>('[data-regen-ai-photo]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const sIdx = Number(btn.dataset.regenAiPhoto);
      const sec = currentStoryboard?.sections[sIdx];
      if (!sec) return;
      btn.disabled = true;
      btn.textContent = 'AI 사진 생성 중...';
      try {
        const prof = getActiveProfile();
        const res = await generateSectionAiPhoto({
          apiKey: appState.geminiApiKey.trim(),
          industryId: $<HTMLSelectElement>('industrySelect').value,
          topic: $<HTMLInputElement>('topicInput').value.trim() || currentStoryboard?.title || '',
          subtitle: sec.subtitle,
          imagePrompt: sec.image_prompt,
          watermarkText: prof.aiWatermarkText || 'AI 생성 이미지',
        });
        if (!res.photo) {
          showToast('AI 사진 생성에 실패했습니다. 잠시 후 다시 시도해 주세요.');
          return;
        }
        if (sec.photo_indices?.length && photos[sec.photo_indices[0]]) {
          photos[sec.photo_indices[0]] = res.photo;
        } else {
          photos.push(res.photo);
          sec.photo_indices = [photos.length - 1];
        }
        renderPhotoThumbs();
        renderBlogPreview();
        showToast(res.usedGemini ? 'Gemini AI 사진으로 교체했습니다.' : '무료 FLUX AI 사진으로 교체했습니다.');
      } catch (err) {
        showToast(`AI 사진 생성 오류: ${err instanceof Error ? err.message : String(err)}`);
      } finally {
        btn.disabled = false;
      }
    });
  });
}

// ── 복사 및 Rust CDP 자동 발행 ──────────────────────────────────────────────

async function handleCopyPost() {
  if (!currentStoryboard) {
    showToast('먼저 원고를 생성해 주세요.');
    return;
  }
  const sb = currentStoryboard;
  const socialLinks = getProfileSocialLinks(getActiveProfile());
  const lines: string[] = [
    sb.title,
    '',
    ...sb.intro_paragraphs,
    '',
    ...(sb.spec_summary.length ? ['▶ 핵심 요약', ...sb.spec_summary.map((s) => `• ${s}`), ''] : []),
    ...sb.sections.flatMap((s) => [s.subtitle, ...s.paragraphs, '']),
    ...(sb.qa_list.length ? ['▶ Q&A', ...sb.qa_list.flatMap((q) => [`Q. ${q.question}`, `A. ${q.answer}`, ''])] : []),
    ...sb.closing_paragraphs,
    ...(socialLinks.length
      ? ['', '▶ 공식 채널 바로가기', ...socialLinks.map((s) => `• ${s.label}: ${s.url}`)]
      : []),
    '',
    sb.hashtags.map((t) => `#${t.replace(/^#/, '')}`).join(' '),
  ];
  await navigator.clipboard.writeText(lines.join('\n'));
  showToast('원고 전체 텍스트를 클립보드에 복사했습니다.');
}

let lastPublishedUrl = '';

function showPublishResultPopup(opts: {
  title: string;
  badgeText: string;
  badgeKind: 'ok' | 'err' | 'idle';
  desc: string;
  url?: string | null;
}) {
  $('publishResultTitle').textContent = opts.title;
  const badge = $('publishResultBadge');
  badge.className = `status-pill ${opts.badgeKind}`;
  badge.textContent = opts.badgeText;
  $('publishResultDesc').textContent = opts.desc;
  lastPublishedUrl = opts.url || '';
  const openBtn = $('btnOpenPublishedUrl');
  openBtn.style.display = lastPublishedUrl && !lastPublishedUrl.includes('postwrite') && !lastPublishedUrl.includes('newpost')
    ? 'inline-block'
    : 'none';
  $('publishResultModal').style.display = 'grid';
}

async function handlePublish(mode: 'publish' | 'draft') {
  if (!currentStoryboard) {
    showToast('발행할 원고가 없습니다. 먼저 원고를 생성해 주세요.');
    return;
  }
  const target = $<HTMLSelectElement>('publishTargetSelect').value as 'naver' | 'tistory' | 'both';
  appState.publishTarget = target;
  const profile = getActiveProfile();
  const sb = currentStoryboard;

  const platforms: ('naver' | 'tistory')[] = target === 'both' ? ['naver', 'tistory'] : [target];
  for (const pf of platforms) {
    if (pf === 'naver' && !profile.naverBlogId.trim()) {
      showToast('네이버 블로그 ID를 [프로필 · 연동 설정]에서 먼저 입력해 주세요.');
      switchView('settings');
      return;
    }
    if (pf === 'tistory' && !profile.tistoryBlogName.trim()) {
      showToast('티스토리 블로그 이름을 [프로필 · 연동 설정]에서 먼저 입력해 주세요.');
      switchView('settings');
      return;
    }
  }

  const logBar = $('publishLogBar');
  logBar.style.display = 'block';
  logBar.textContent = '자동 발행 엔진 준비 중...';
  $('btnCancelPublish').style.display = 'inline-block';

  const results: PublishResult[] = [];
  try {
    for (const pf of platforms) {
      const task = {
        profileId: profile.id,
        blogId: pf === 'naver' ? profile.naverBlogId.trim() : profile.tistoryBlogName.trim(),
        mode,
        categoryName: null,
        title: sb.title,
        introParagraphs: sb.intro_paragraphs,
        specSummary: sb.spec_summary,
        sections: sb.sections.map((s) => ({
          subtitle: s.subtitle,
          paragraphs: s.paragraphs,
          photoIndices: s.photo_indices,
          photoLayout: s.photo_layout || 'stack',
        })),
        qaList: sb.qa_list,
        closingParagraphs: sb.closing_paragraphs,
        hashtags: sb.hashtags,
        photos: photos.map((p) => ({ dataUrl: p.dataUrl, mimeType: p.mimeType })),
        cardImageDataUrl: profile.cardImageDataUrl || null,
        authorFooter: [profile.brandName, profile.authorName, profile.phone].filter(Boolean).join(' · ') || null,
        contactLink: profile.homepageLink || profile.link || null,
        socialLinks: getProfileSocialLinks(profile),
      };

      const cmd = pf === 'naver' ? 'publish_naver_post' : 'publish_tistory_post';
      const result = await tauriInvoke<PublishResult>(cmd, { task });
      if (result.success) {
        results.push(result);
        logBar.textContent = result.message + (result.postUrl ? ` (${result.postUrl})` : '');
      } else {
        throw new Error(result.error || result.message);
      }
    }

    const needManual = results.some((r) => r.manualActionRequired);
    const firstUrl = results.find((r) => r.postUrl)?.postUrl || null;
    const summaryText = results.map((r) => r.message).join('\n');
    showPublishResultPopup({
      title: needManual
        ? '글 작성 완료 — Chrome 창에서 버튼만 눌러 주세요'
        : mode === 'draft'
          ? '임시저장 / 비공개 발행 완료'
          : '블로그 자동 발행 완료',
      badgeText: needManual
        ? 'Chrome 창 유지됨 (수동 버튼 클릭 대기)'
        : `${platforms.map((p) => (p === 'naver' ? '네이버 블로그' : '티스토리')).join(' + ')} 처리 완료`,
      badgeKind: needManual ? 'idle' : 'ok',
      desc: summaryText,
      url: firstUrl,
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    logBar.textContent = `발행 오류: ${msg}`;
    showPublishResultPopup({
      title: '발행 중 오류 발생',
      badgeText: '오류 확인 필요',
      badgeKind: 'err',
      desc: msg,
    });
  } finally {
    $('btnCancelPublish').style.display = 'none';
  }
}

// ── 임시저장함 ──────────────────────────────────────────────────────────────

async function refreshDraftBadge() {
  try {
    if (!isTauriEnv()) return;
    const list = await tauriInvoke<BlogDraftSummary[]>('list_drafts');
    $('draftCountBadge').textContent = String(list.length);
  } catch {
    // ignore
  }
}

async function handleSaveDraft() {
  if (!currentStoryboard) {
    showToast('저장할 원고가 없습니다.');
    return;
  }
  const draft: BlogDraft = {
    id: currentDraftId,
    title: currentStoryboard.title,
    industry: $<HTMLSelectElement>('industrySelect').value,
    category: selectedCategoryId,
    topic: $<HTMLInputElement>('topicInput').value,
    memo: $<HTMLTextAreaElement>('memoInput').value,
    profileId: getActiveProfile().id,
    storyboard: currentStoryboard,
    photos,
    updatedAt: '',
  };
  try {
    const saved = await tauriInvoke<BlogDraftSummary>('save_draft', { draft });
    currentDraftId = saved.id;
    refreshDraftBadge();
    showToast('임시저장함에 저장했습니다.');
  } catch (err) {
    showToast(`임시저장 오류: ${err}`);
  }
}

async function openDraftsModal() {
  $('draftsModal').style.display = 'grid';
  const box = $('draftsList');
  try {
    const list = await tauriInvoke<BlogDraftSummary[]>('list_drafts');
    if (!list.length) {
      box.innerHTML = '<div class="muted">저장된 원고가 없습니다.</div>';
      return;
    }
    box.innerHTML = list
      .map(
        (d) => `
        <div class="list-item">
          <div>
            <div style="font-weight:700">${escapeHtml(d.title || '제목 없음')}</div>
            <div class="muted">사진 ${d.photoCount}장 · ${new Date(d.updatedAt).toLocaleString('ko-KR')}</div>
          </div>
          <div class="row-inline">
            <button class="btn-outline compact" data-load-draft="${d.id}" type="button">불러오기</button>
            <button class="btn-ghost compact danger" data-del-draft="${d.id}" type="button">삭제</button>
          </div>
        </div>`
      )
      .join('');
  } catch (err) {
    box.innerHTML = `<div class="muted">목록 조회 오류: ${escapeHtml(String(err))}</div>`;
  }
}

// ── 모바일 QR 릴레이 ────────────────────────────────────────────────────────

async function openRelayModal() {
  $('relayModal').style.display = 'grid';
  try {
    const info = await tauriInvoke<RelayServerInfo>('start_mobile_relay');
    $('relayQrBox').innerHTML = info.qrSvg;
    $('relayUrlText').textContent = info.url;
    $('relayDot').classList.add('ok');
    $('relayStatusText').textContent = '모바일 릴레이 활성';
    await refreshRelayQueue();
  } catch (err) {
    $('relayUrlText').textContent = `릴레이 서버 시작 실패: ${err}`;
  }
}

async function refreshRelayQueue() {
  const box = $('relayQueueList');
  try {
    const list = await tauriInvoke<RelayPayload[]>('list_relay_queue');
    if (!list.length) {
      box.innerHTML = '<div class="muted">아직 수신된 모바일 항목이 없습니다.</div>';
      return;
    }
    box.innerHTML = list
      .map(
        (item) => `
        <div class="list-item">
          <div>
            <div style="font-weight:700">${escapeHtml(item.topic || '모바일 전송 사진')}</div>
            <div class="muted">사진 ${item.photos.length}장 · ${new Date(item.receivedAt).toLocaleTimeString('ko-KR')}</div>
          </div>
          <button class="btn-primary compact" data-use-relay="${item.id}" type="button">스튜디오로 불러오기</button>
        </div>`
      )
      .join('');
  } catch (err) {
    box.innerHTML = `<div class="muted">${escapeHtml(String(err))}</div>`;
  }
}

async function applyRelayItem(id: string) {
  const list = await tauriInvoke<RelayPayload[]>('list_relay_queue');
  const item = list.find((x) => x.id === id);
  if (!item) return;
  if (item.topic) $<HTMLInputElement>('topicInput').value = item.topic;
  if (item.memo) $<HTMLTextAreaElement>('memoInput').value = item.memo;
  if (item.photos.length) {
    photos = item.photos.map((p, i) => ({
      id: `relay-${Date.now()}-${i}`,
      name: p.name,
      mimeType: p.mimeType,
      base64: p.base64,
      dataUrl: p.dataUrl,
    }));
    renderPhotoThumbs();
  }
  await tauriInvoke('remove_relay_item', { id });
  $('relayModal').style.display = 'none';
  switchView('blog');
  showToast(`모바일 전송 항목(사진 ${item.photos.length}장)을 불러왔습니다.`);
}

// ── 릴스 스튜디오 ───────────────────────────────────────────────────────────

async function initReelsFromCurrentBlog() {
  if (!currentStoryboard) {
    showToast('먼저 블로그 스튜디오에서 원고를 생성해 주세요.');
    return;
  }
  const cat = getCategoryPreset(selectedCategoryId);
  reelState = await createReelStateFromBlog({
    storyboard: currentStoryboard,
    photos,
    profile: getActiveProfile(),
    topic: $<HTMLInputElement>('topicInput').value.trim(),
    memo: $<HTMLTextAreaElement>('memoInput').value.trim(),
    categoryLabel: cat.label,
    preset: cat.reelPreset,
  });
  syncReelInspector();
  renderReelCanvas();
}

function renderReelCanvas() {
  const canvas = $<HTMLCanvasElement>('reelCanvas');
  const ctx = canvas.getContext('2d');
  if (!ctx || !reelState) return;
  drawReelFrame(ctx, reelState.currentTime, reelState);
  $('reelTimeReadout').textContent = `${reelState.currentTime.toFixed(1)}s / ${reelState.totalDuration.toFixed(1)}s`;
  $<HTMLInputElement>('reelScrubber').value = String(
    reelState.totalDuration > 0 ? (reelState.currentTime / reelState.totalDuration) * 100 : 0
  );
}

function syncReelInspector() {
  if (!reelState) return;
  const st = reelState;
  $<HTMLSelectElement>('reelTemplateSelect').value = st.template;
  $<HTMLSelectElement>('reelPresetSelect').value = st.preset;
  $<HTMLSelectElement>('reelMusicSelect').value = st.musicId;
  $<HTMLSelectElement>('reelVoiceSelect').value = st.voiceId;

  const cutList = $('reelCutList');
  cutList.innerHTML = st.cuts
    .map(
      (c, i) => `
      <div class="cut-item ${i === st.selectedCut ? 'is-selected' : ''}" data-sel-cut="${i}">
        <span>${c.kind === 'hook' ? '훅' : c.kind === 'end' ? '엔딩' : `컷 ${i}`} · ${escapeHtml(c.text.slice(0, 22) || '(자막 없음)')}</span>
        <span class="mono muted">${c.duration.toFixed(1)}s</span>
      </div>`
    )
    .join('');

  const sel = st.cuts[st.selectedCut] || st.cuts[0];
  if (sel) {
    $<HTMLInputElement>('reelCutText').value = sel.text;
    $<HTMLTextAreaElement>('reelCutNarration').value = sel.narration;
    const photoSel = $<HTMLSelectElement>('reelCutPhotoSelect');
    photoSel.innerHTML =
      `<option value="-1">사진 없음 (자동)</option>` +
      photos.map((_, idx) => `<option value="${idx}" ${sel.photo === idx ? 'selected' : ''}>사진 #${idx + 1}</option>`).join('');
    document.querySelectorAll<HTMLButtonElement>('[data-reel-pos]').forEach((b) => {
      b.classList.toggle('is-active', b.dataset.reelPos === sel.pos);
    });
  }

  $<HTMLInputElement>('panelTitle1').value = st.panel.titleLine1;
  $<HTMLInputElement>('panelTitle2').value = st.panel.titleLine2;
  $<HTMLInputElement>('panelHighlight').value = st.panel.highlightValue;
  $<HTMLInputElement>('panelBrand').value = st.panel.brand;
  $<HTMLInputElement>('panelDetail1').value = st.panel.detail1;
  $<HTMLInputElement>('panelDetail2').value = st.panel.detail2;
  $<HTMLInputElement>('panelAuthor').value = st.panel.author;
  $<HTMLInputElement>('panelCta').value = st.panel.cta;

  const risky = hasRiskyAdWords(st.cuts);
  const warn = $('reelRiskWarning');
  if (risky) {
    warn.textContent = `표시광고법 주의 표현 감지: "${risky}" — 과장·단정 표현은 검수 후 수정하는 것이 안전합니다.`;
    warn.style.display = 'block';
  } else {
    warn.style.display = 'none';
  }
}

function toggleReelPlay() {
  if (!reelState) return;
  if (reelState.playing) {
    reelState.playing = false;
    cancelAnimationFrame(reelRafId);
    $('btnReelPlay').textContent = '재생';
    return;
  }
  reelState.playing = true;
  $('btnReelPlay').textContent = '정지';
  let last = performance.now();
  const loop = (now: number) => {
    if (!reelState || !reelState.playing) return;
    reelState.currentTime += (now - last) / 1000;
    last = now;
    if (reelState.currentTime >= reelState.totalDuration) {
      reelState.currentTime = 0;
    }
    renderReelCanvas();
    reelRafId = requestAnimationFrame(loop);
  };
  reelRafId = requestAnimationFrame(loop);
}

// ── 이벤트 바인딩 ───────────────────────────────────────────────────────────

function bindEvents() {
  // 사이드바 탭
  document.querySelectorAll<HTMLButtonElement>('.nav-item').forEach((btn) => {
    btn.addEventListener('click', () => {
      const view = btn.dataset.view as 'blog' | 'reels' | 'settings';
      if (view) switchView(view);
    });
  });

  // 프로필 전환
  $<HTMLSelectElement>('profileSelect').addEventListener('change', (e) => {
    appState.activeProfileId = (e.target as HTMLSelectElement).value;
    syncSettingsForm();
    persistState();
    showToast(`프로필 전환: ${getActiveProfile().profileName}`);
  });

  // 주제·메모 입력 시 글 유형 자동 보정
  $('topicInput').addEventListener('input', maybeAutoDetectCategory);
  $('memoInput').addEventListener('input', maybeAutoDetectCategory);

  // 사진 업로드/삭제
  $<HTMLInputElement>('photoFileInput').addEventListener('change', async (e) => {
    const files = (e.target as HTMLInputElement).files;
    if (!files?.length) return;
    for (const f of Array.from(files)) {
      photos.push(await fileToCompressedPhoto(f));
    }
    (e.target as HTMLInputElement).value = '';
    renderPhotoThumbs();
  });
  $('photoThumbGrid').addEventListener('click', (e) => {
    const btn = (e.target as HTMLElement).closest<HTMLButtonElement>('[data-del-photo]');
    if (!btn) return;
    photos.splice(Number(btn.dataset.delPhoto), 1);
    renderPhotoThumbs();
  });
  $('btnClearPhotos').addEventListener('click', () => {
    photos = [];
    renderPhotoThumbs();
  });

  // 참고 자료 업로드/삭제
  $<HTMLInputElement>('refFileInput').addEventListener('change', async (e) => {
    const files = (e.target as HTMLInputElement).files;
    if (!files?.length) return;
    showToast('참고 자료를 분석하는 중...');
    const parsed = await parseReferenceFiles(files);
    refPages.push(...parsed);
    (e.target as HTMLInputElement).value = '';
    renderRefList();
    showToast(`참고 자료 ${parsed.length}쪽 추가 완료`);
  });
  $('refList').addEventListener('click', (e) => {
    const btn = (e.target as HTMLElement).closest<HTMLButtonElement>('[data-del-ref]');
    if (!btn) return;
    refPages.splice(Number(btn.dataset.delRef), 1);
    renderRefList();
  });
  $('btnClearRefs').addEventListener('click', () => {
    refPages = [];
    renderRefList();
  });

  // 블로그 액션
  $('btnGenerateBlog').addEventListener('click', handleGenerateBlog);
  $('btnResetBlog').addEventListener('click', () => {
    currentStoryboard = null;
    currentDraftId = '';
    photos = [];
    refPages = [];
    userPickedCategory = false;
    $<HTMLInputElement>('topicInput').value = '';
    $<HTMLTextAreaElement>('memoInput').value = '';
    renderPhotoThumbs();
    renderRefList();
    renderBlogPreview();
  });
  $('btnSaveDraft').addEventListener('click', handleSaveDraft);
  $('btnGoReels').addEventListener('click', async () => {
    await initReelsFromCurrentBlog();
    switchView('reels');
  });

  // 미리보기 모드 전환
  document.querySelectorAll<HTMLButtonElement>('[data-preview-mode]').forEach((btn) => {
    btn.addEventListener('click', () => {
      previewMode = (btn.dataset.previewMode as 'visual' | 'mobile') || 'visual';
      document.querySelectorAll('[data-preview-mode]').forEach((b) => b.classList.toggle('is-active', b === btn));
      renderBlogPreview();
    });
  });

  // 복사 & 발행
  $('btnCopyPost').addEventListener('click', handleCopyPost);
  $('btnPublishDraft').addEventListener('click', () => handlePublish('draft'));
  $('btnPublishLive').addEventListener('click', () => handlePublish('publish'));
  $('btnCancelPublish').addEventListener('click', () => {
    tauriInvoke('cancel_publish').catch(() => {});
    showToast('발행 중단 요청을 보냈습니다.');
  });

  // 발행 결과 팝업 닫기 / 게시물 열기
  const closePublishPopup = () => {
    $('publishResultModal').style.display = 'none';
  };
  $('btnClosePublishResult').addEventListener('click', closePublishPopup);
  $('btnConfirmPublishResult').addEventListener('click', closePublishPopup);
  $('btnOpenPublishedUrl').addEventListener('click', async () => {
    if (!lastPublishedUrl) return;
    if (isTauriEnv()) {
      await tauriInvoke('open_external_url', { url: lastPublishedUrl }).catch(() => {});
    } else {
      window.open(lastPublishedUrl, '_blank', 'noopener');
    }
  });

  // 임시저장함 & 모바일 릴레이 모달
  $('btnOpenDrafts').addEventListener('click', openDraftsModal);
  $('btnCloseDrafts').addEventListener('click', () => ($('draftsModal').style.display = 'none'));
  $('draftsList').addEventListener('click', async (e) => {
    const loadBtn = (e.target as HTMLElement).closest<HTMLButtonElement>('[data-load-draft]');
    if (loadBtn?.dataset.loadDraft) {
      const d = await tauriInvoke<BlogDraft>('load_draft', { id: loadBtn.dataset.loadDraft });
      currentDraftId = d.id;
      currentStoryboard = d.storyboard;
      photos = d.photos || [];
      selectedCategoryId = d.category || 'review';
      $<HTMLSelectElement>('industrySelect').value = d.industry || 'commerce';
      $<HTMLInputElement>('topicInput').value = d.topic || '';
      $<HTMLTextAreaElement>('memoInput').value = d.memo || '';
      renderCategoryPills();
      renderPhotoThumbs();
      renderBlogPreview();
      $('draftsModal').style.display = 'none';
      switchView('blog');
      showToast('임시저장 원고를 불러왔습니다.');
      return;
    }
    const delBtn = (e.target as HTMLElement).closest<HTMLButtonElement>('[data-del-draft]');
    if (delBtn?.dataset.delDraft) {
      await tauriInvoke('delete_draft', { id: delBtn.dataset.delDraft });
      refreshDraftBadge();
      openDraftsModal();
    }
  });

  $('btnOpenRelay').addEventListener('click', openRelayModal);
  $('btnCloseRelay').addEventListener('click', () => ($('relayModal').style.display = 'none'));
  $('btnRefreshRelayQueue').addEventListener('click', refreshRelayQueue);
  $('relayQueueList').addEventListener('click', (e) => {
    const btn = (e.target as HTMLElement).closest<HTMLButtonElement>('[data-use-relay]');
    if (btn?.dataset.useRelay) applyRelayItem(btn.dataset.useRelay);
  });

  // 릴스 스튜디오 이벤트
  $('btnReelRefreshFromBlog').addEventListener('click', initReelsFromCurrentBlog);
  $('btnReelPlay').addEventListener('click', toggleReelPlay);
  $<HTMLInputElement>('reelScrubber').addEventListener('input', (e) => {
    if (!reelState) return;
    reelState.currentTime = (Number((e.target as HTMLInputElement).value) / 100) * reelState.totalDuration;
    renderReelCanvas();
  });

  $<HTMLSelectElement>('reelTemplateSelect').addEventListener('change', (e) => {
    if (!reelState) return;
    reelState.template = (e.target as HTMLSelectElement).value as ReelTemplateId;
    renderReelCanvas();
  });
  $<HTMLSelectElement>('reelPresetSelect').addEventListener('change', (e) => {
    if (!reelState) return;
    reelState.preset = (e.target as HTMLSelectElement).value as ReelPresetId;
    planReelTimeline(reelState);
    syncReelInspector();
    renderReelCanvas();
  });
  $<HTMLSelectElement>('reelMusicSelect').addEventListener('change', (e) => {
    if (reelState) reelState.musicId = (e.target as HTMLSelectElement).value;
  });
  $<HTMLSelectElement>('reelVoiceSelect').addEventListener('change', (e) => {
    if (reelState) reelState.voiceId = (e.target as HTMLSelectElement).value;
  });

  $('btnReelGenerateVoice').addEventListener('click', async () => {
    if (!reelState) return;
    if (!appState.geminiApiKey.trim()) {
      showToast('Gemini API Key를 먼저 등록해 주세요.');
      return;
    }
    const bar = $('reelProgressBar');
    bar.style.display = 'block';
    bar.textContent = 'Gemini TTS 음성 생성 및 컷 싱크 분석 중...';
    try {
      await generateReelVoice(appState.geminiApiKey.trim(), reelState);
      reelState.voiceEnabled = true;
      syncReelInspector();
      renderReelCanvas();
      bar.textContent = `AI 음성 생성 완료 (${reelState.voiceBuffer?.duration.toFixed(1)}초 · 쉼 구간 자동 싱크 적용)`;
      showToast('AI 음성이 릴스에 적용되었습니다.');
    } catch (err) {
      bar.textContent = `음성 생성 실패: ${err instanceof Error ? err.message : String(err)}`;
    }
  });

  $('reelCutList').addEventListener('click', (e) => {
    const item = (e.target as HTMLElement).closest<HTMLElement>('[data-sel-cut]');
    if (!item || !reelState) return;
    reelState.selectedCut = Number(item.dataset.selCut);
    reelState.currentTime = reelState.cuts[reelState.selectedCut].start + 0.35;
    syncReelInspector();
    renderReelCanvas();
  });

  $('btnReelAddCut').addEventListener('click', () => {
    if (!reelState) return;
    const insertAt = Math.max(1, reelState.cuts.length - 1);
    reelState.cuts.splice(insertAt, 0, {
      kind: 'section',
      text: '새 포인트 자막',
      narration: '새 포인트 자막',
      photo: photos.length ? insertAt % photos.length : null,
      pos: 'lower',
      start: 0,
      duration: 3.5,
    });
    reelState.selectedCut = insertAt;
    planReelTimeline(reelState);
    syncReelInspector();
    renderReelCanvas();
  });

  $('btnReelDelCut').addEventListener('click', () => {
    if (!reelState || reelState.cuts.length <= 2) return;
    const sel = reelState.cuts[reelState.selectedCut];
    if (sel.kind === 'hook' || sel.kind === 'end') {
      showToast('첫 컷(훅)과 엔딩 컷은 삭제할 수 없습니다.');
      return;
    }
    reelState.cuts.splice(reelState.selectedCut, 1);
    reelState.selectedCut = Math.max(0, reelState.selectedCut - 1);
    planReelTimeline(reelState);
    syncReelInspector();
    renderReelCanvas();
  });

  $('reelCutText').addEventListener('input', (e) => {
    if (!reelState) return;
    reelState.cuts[reelState.selectedCut].text = (e.target as HTMLInputElement).value;
    syncReelInspector();
    renderReelCanvas();
  });
  $('reelCutNarration').addEventListener('input', (e) => {
    if (!reelState) return;
    reelState.cuts[reelState.selectedCut].narration = (e.target as HTMLTextAreaElement).value;
  });
  $<HTMLSelectElement>('reelCutPhotoSelect').addEventListener('change', (e) => {
    if (!reelState) return;
    const v = Number((e.target as HTMLSelectElement).value);
    reelState.cuts[reelState.selectedCut].photo = v >= 0 ? v : null;
    renderReelCanvas();
  });
  document.querySelectorAll<HTMLButtonElement>('[data-reel-pos]').forEach((btn) => {
    btn.addEventListener('click', () => {
      if (!reelState) return;
      const cut = reelState.cuts[reelState.selectedCut];
      cut.pos = (btn.dataset.reelPos as 'top' | 'middle' | 'lower') || 'lower';
      cut.cx = undefined;
      cut.cy = undefined;
      syncReelInspector();
      renderReelCanvas();
    });
  });

  // 릴스 캔버스 드래그 자막 위치 이동
  const reelCanvas = $<HTMLCanvasElement>('reelCanvas');
  const moveCaptionFromPointer = (ev: PointerEvent) => {
    if (!reelState) return;
    const rect = reelCanvas.getBoundingClientRect();
    const cx = ((ev.clientX - rect.left) / rect.width) * REEL_W;
    const cy = ((ev.clientY - rect.top) / rect.height) * REEL_H;
    const cut = reelState.cuts[reelState.selectedCut];
    if (cut && cut.kind !== 'end') {
      cut.cx = cx;
      cut.cy = cy;
      renderReelCanvas();
    }
  };
  reelCanvas.addEventListener('pointerdown', (ev) => {
    reelDragging = true;
    reelCanvas.setPointerCapture(ev.pointerId);
    moveCaptionFromPointer(ev);
  });
  reelCanvas.addEventListener('pointermove', (ev) => {
    if (reelDragging) moveCaptionFromPointer(ev);
  });
  reelCanvas.addEventListener('pointerup', () => {
    reelDragging = false;
  });

  // 정보 패널 8개 슬롯 실시간 반영
  const panelMap: [string, keyof ReelState['panel']][] = [
    ['panelTitle1', 'titleLine1'],
    ['panelTitle2', 'titleLine2'],
    ['panelHighlight', 'highlightValue'],
    ['panelBrand', 'brand'],
    ['panelDetail1', 'detail1'],
    ['panelDetail2', 'detail2'],
    ['panelAuthor', 'author'],
    ['panelCta', 'cta'],
  ];
  panelMap.forEach(([id, key]) => {
    $(id).addEventListener('input', (e) => {
      if (!reelState) return;
      reelState.panel[key] = (e.target as HTMLInputElement).value;
      renderReelCanvas();
    });
  });

  $('btnReelCopyCaption').addEventListener('click', async () => {
    if (!reelState || !currentStoryboard) {
      showToast('먼저 릴스를 생성해 주세요.');
      return;
    }
    const text = buildReelCaption(reelState, currentStoryboard, getActiveProfile());
    await navigator.clipboard.writeText(text);
    showToast('릴스 업로드용 캡션과 해시태그를 복사했습니다.');
  });

  $('btnReelExportMp4').addEventListener('click', async () => {
    if (!reelState) {
      showToast('먼저 릴스를 불러와 주세요.');
      return;
    }
    const bar = $('reelProgressBar');
    bar.style.display = 'block';
    bar.textContent = 'MP4 영상 생성 시작...';
    try {
      const { blob, ext } = await exportReelVideo(reelState, (pct, msg) => {
        bar.textContent = `[${pct}%] ${msg}`;
      });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `PostReel_${Date.now()}.${ext}`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 5000);
      showToast(`릴스 영상(.${ext})이 다운로드 폴더에 저장되었습니다.`);
    } catch (err) {
      bar.textContent = `영상 저장 오류: ${err instanceof Error ? err.message : String(err)}`;
    }
  });

  // 설정 저장 · 멀티 프로필 관리 · 문체 학습 · 로그인 연동
  $('btnSaveSettings').addEventListener('click', async () => {
    appState.geminiApiKey = $<HTMLInputElement>('cfgApiKey').value.trim();
    appState.geminiModel = $<HTMLSelectElement>('cfgModel').value.trim() || 'gemini-3.5-flash-lite';
    const p = getActiveProfile();
    p.naverBlogId = $<HTMLInputElement>('cfgNaverId').value.trim();
    p.tistoryBlogName = $<HTMLInputElement>('cfgTistoryName').value.trim();
    p.profileName = $<HTMLInputElement>('cfgProfileName').value.trim() || '프로필';
    p.personaMode = $<HTMLSelectElement>('cfgPersonaMode').value as 'business' | 'reviewer';
    p.brandName = $<HTMLInputElement>('cfgBrandName').value.trim();
    p.authorName = $<HTMLInputElement>('cfgAuthorName').value.trim();
    p.roleTitle = $<HTMLInputElement>('cfgRoleTitle').value.trim();
    p.region = $<HTMLInputElement>('cfgRegion').value.trim();
    p.phone = $<HTMLInputElement>('cfgPhone').value.trim();
    p.kakaoLink = $<HTMLInputElement>('cfgKakaoLink').value.trim();
    p.youtubeLink = $<HTMLInputElement>('cfgYoutubeLink').value.trim();
    p.instagramLink = $<HTMLInputElement>('cfgInstagramLink').value.trim();
    p.homepageLink = $<HTMLInputElement>('cfgHomepageLink').value.trim();
    p.link = p.homepageLink;
    p.ctaText = $<HTMLInputElement>('cfgCtaText').value.trim();
    p.cardTheme = $<HTMLSelectElement>('cfgCardTheme').value as BlogProfile['cardTheme'];
    p.aiWatermarkText = $<HTMLInputElement>('cfgWatermark').value.trim();
    p.styleSourceUrl = $<HTMLInputElement>('cfgStyleSource').value.trim();
    p.styleGuide = $<HTMLTextAreaElement>('cfgStyleGuide').value.trim();
    await persistState();
    showToast('설정이 저장되었습니다.');
  });

  $('btnAddProfile').addEventListener('click', async () => {
    const newId = `prof-${Date.now().toString(36)}`;
    appState.profiles.push({
      ...DEFAULT_PROFILE,
      id: newId,
      profileName: `새 블로그 프로필 ${appState.profiles.length + 1}`,
    });
    appState.activeProfileId = newId;
    syncSettingsForm();
    await persistState();
    showToast('새 블로그 프로필을 추가했습니다.');
  });

  $('btnDeleteProfile').addEventListener('click', async () => {
    if (appState.profiles.length <= 1) {
      showToast('최소 1개의 프로필은 유지되어야 합니다.');
      return;
    }
    appState.profiles = appState.profiles.filter((p) => p.id !== appState.activeProfileId);
    appState.activeProfileId = appState.profiles[0].id;
    syncSettingsForm();
    await persistState();
    showToast('프로필을 삭제했습니다.');
  });

  $('btnLearnStyle').addEventListener('click', async () => {
    const apiKey = $<HTMLInputElement>('cfgApiKey').value.trim() || appState.geminiApiKey.trim();
    const blogInput = $<HTMLInputElement>('cfgStyleSource').value.trim();
    if (!apiKey) {
      showToast('먼저 Gemini API Key를 입력해 주세요.');
      return;
    }
    if (!blogInput) {
      showToast('분석할 네이버 블로그 주소 또는 ID를 입력해 주세요.');
      return;
    }
    const btn = $<HTMLButtonElement>('btnLearnStyle');
    btn.disabled = true;
    btn.textContent = '분석 중...';
    try {
      const res = await learnNaverBlogStyle({ blogInput, apiKey, preferredModel: appState.geminiModel });
      $<HTMLTextAreaElement>('cfgStyleGuide').value = res.styleGuide;
      const p = getActiveProfile();
      p.styleGuide = res.styleGuide;
      p.styleSourceUrl = blogInput;
      if (!p.naverBlogId) {
        p.naverBlogId = res.blogId;
        $<HTMLInputElement>('cfgNaverId').value = res.blogId;
      }
      await persistState();
      showToast(`공개 글 ${res.sampleCount}편을 분석해 문체 가이드를 저장했습니다.`);
    } catch (err) {
      showToast(`문체 분석 오류: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      btn.disabled = false;
      btn.textContent = '문체 분석';
    }
  });

  $('btnOpenAiStudio').addEventListener('click', async () => {
    const url = 'https://aistudio.google.com/apikey';
    try {
      if (isTauriEnv()) {
        await tauriInvoke('open_external_url', { url });
      } else {
        window.open(url, '_blank', 'noopener');
      }
    } catch (err) {
      showToast(`브라우저 열기 실패: ${err}`);
    }
  });

  $<HTMLSelectElement>('cfgModel').addEventListener('change', async (e) => {
    appState.geminiModel = (e.target as HTMLSelectElement).value;
    await persistState();
    showToast(`기본 Gemini 모델이 ${appState.geminiModel}(으)로 변경되었습니다.`);
  });

  $('btnRefreshModels').addEventListener('click', async () => {
    const key = $<HTMLInputElement>('cfgApiKey').value.trim() || appState.geminiApiKey.trim();
    if (!key) {
      showToast('먼저 Gemini API Key를 입력해 주세요.');
      return;
    }
    const btn = $<HTMLButtonElement>('btnRefreshModels');
    btn.disabled = true;
    btn.textContent = '조회 중...';
    try {
      const models = await fetchAvailableTextModels(key);
      if (models.length) {
        const picked = models.includes(appState.geminiModel) ? appState.geminiModel : models[0];
        populateModelDropdown(models, picked);
        appState.geminiModel = picked;
        await persistState();
        showToast(`사용 가능한 최신 모델 ${models.length}개를 불러왔습니다.`);
      } else {
        showToast('조회된 텍스트 모델이 없습니다.');
      }
    } catch (err) {
      showToast(`모델 조회 실패: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      btn.disabled = false;
      btn.textContent = '사용 가능 모델 조회';
    }
  });

  $('btnTestApiKey').addEventListener('click', async () => {
    const key = $<HTMLInputElement>('cfgApiKey').value.trim();
    const model = $<HTMLSelectElement>('cfgModel').value.trim();
    const statusEl = $('apiTestStatus');
    const btn = $<HTMLButtonElement>('btnTestApiKey');
    btn.disabled = true;
    btn.textContent = '확인 중...';
    statusEl.className = 'status-pill idle';
    statusEl.textContent = 'Gemini API 서버 연결 및 모델 응답을 확인하고 있습니다...';
    try {
      const res = await testGeminiConnection(key, model);
      if (res.availableModels.length) {
        const nextModel = res.model || res.availableModels[0];
        populateModelDropdown(res.availableModels, nextModel);
        appState.geminiModel = nextModel;
      }
      statusEl.className = `status-pill ${res.ok ? 'ok' : 'err'}`;
      statusEl.textContent = res.message;
      if (res.ok) {
        appState.geminiApiKey = key;
        if (res.model) appState.geminiModel = res.model;
        await persistState();
        showToast(`Gemini API 연결 확인 완료 (${appState.geminiModel})`);
      } else {
        await persistState();
        showToast(res.message);
      }
    } finally {
      btn.disabled = false;
      btn.textContent = '연결 테스트';
    }
  });

  const setLoginStatusUI = (
    platform: 'naver' | 'tistory',
    state: 'idle' | 'ok' | 'err',
    message: string
  ) => {
    const pill = $(platform === 'naver' ? 'naverLoginStatus' : 'tistoryLoginStatus');
    const dot = $(platform === 'naver' ? 'naverSideDot' : 'tistorySideDot');
    const sideText = $(platform === 'naver' ? 'naverSideText' : 'tistorySideText');
    pill.className = `status-pill ${state}`;
    pill.textContent = message;
    dot.classList.remove('ok', 'err');
    if (state === 'ok') {
      dot.classList.add('ok');
      sideText.textContent = platform === 'naver' ? '네이버 로그인 확인됨' : '티스토리 로그인 확인됨';
    } else if (state === 'err') {
      dot.classList.add('err');
      sideText.textContent = platform === 'naver' ? '네이버 로그인 필요/불일치' : '티스토리 로그인 필요/불일치';
    } else {
      sideText.textContent = platform === 'naver' ? '네이버 로그인 확인 중...' : '티스토리 로그인 확인 중...';
    }
  };

  $('btnNaverLogin').addEventListener('click', async () => {
    setLoginStatusUI('naver', 'idle', 'Chrome 로그인 창을 여는 중입니다. 로그인을 완료해 주세요...');
    try {
      const res = await tauriInvoke<LoginCheckResult>('open_naver_login', { profileId: getActiveProfile().id });
      if (res.accountId) {
        $<HTMLInputElement>('cfgNaverId').value = res.accountId;
        getActiveProfile().naverBlogId = res.accountId;
        await persistState();
      }
      setLoginStatusUI('naver', res.loggedIn ? 'ok' : 'err', res.message + (res.accountId ? ` (감지된 ID: ${res.accountId})` : ''));
      showToast(res.message);
    } catch (err) {
      setLoginStatusUI('naver', 'err', `오류: ${err}`);
    }
  });
  $('btnNaverCheck').addEventListener('click', async () => {
    const expectedBlogId = $<HTMLInputElement>('cfgNaverId').value.trim();
    setLoginStatusUI('naver', 'idle', '네이버 로그인 세션과 블로그 아이디 일치 여부를 확인 중...');
    try {
      const res = await tauriInvoke<LoginCheckResult>('check_naver_login', {
        profileId: getActiveProfile().id,
        expectedBlogId: expectedBlogId || null,
      });
      if (res.accountId && (!expectedBlogId || /^BlogHome$/i.test(expectedBlogId))) {
        $<HTMLInputElement>('cfgNaverId').value = res.accountId;
        getActiveProfile().naverBlogId = res.accountId;
        await persistState();
      }
      setLoginStatusUI('naver', res.loggedIn ? 'ok' : 'err', res.message);
      showToast(res.message);
    } catch (err) {
      setLoginStatusUI('naver', 'err', `오류: ${err}`);
    }
  });

  $('btnTistoryLogin').addEventListener('click', async () => {
    setLoginStatusUI('tistory', 'idle', 'Chrome 로그인 창을 여는 중입니다. 카카오 로그인을 완료해 주세요...');
    try {
      const res = await tauriInvoke<LoginCheckResult>('open_tistory_login', { profileId: getActiveProfile().id });
      if (res.accountId && !$<HTMLInputElement>('cfgTistoryName').value.trim()) {
        $<HTMLInputElement>('cfgTistoryName').value = res.accountId;
        getActiveProfile().tistoryBlogName = res.accountId;
        await persistState();
      }
      setLoginStatusUI('tistory', res.loggedIn ? 'ok' : 'err', res.message + (res.blogs.length ? ` (보유 블로그: ${res.blogs.join(', ')})` : ''));
      showToast(res.message);
    } catch (err) {
      setLoginStatusUI('tistory', 'err', `오류: ${err}`);
    }
  });
  $('btnTistoryCheck').addEventListener('click', async () => {
    const expectedBlogName = $<HTMLInputElement>('cfgTistoryName').value.trim();
    setLoginStatusUI('tistory', 'idle', '티스토리 로그인 세션과 블로그 보유 여부를 확인 중...');
    try {
      const res = await tauriInvoke<LoginCheckResult>('check_tistory_login', {
        profileId: getActiveProfile().id,
        expectedBlogName: expectedBlogName || null,
      });
      if (res.accountId && !expectedBlogName) {
        $<HTMLInputElement>('cfgTistoryName').value = res.accountId;
        getActiveProfile().tistoryBlogName = res.accountId;
        await persistState();
      }
      setLoginStatusUI('tistory', res.loggedIn ? 'ok' : 'err', res.message);
      showToast(res.message);
    } catch (err) {
      setLoginStatusUI('tistory', 'err', `오류: ${err}`);
    }
  });

  // 자동 업데이트 수동 확인 & 설치
  const openUpdateModal = (version: string, body: string) => {
    $('updateModalTitle').textContent = `PostReel v${version} 업데이트`;
    $('updateModalDesc').textContent = body;
    $('updateModalProgress').style.display = 'none';
    $<HTMLButtonElement>('btnStartUpdate').disabled = false;
    $('updateModal').style.display = 'grid';
  };

  $('btnCheckUpdate').addEventListener('click', async () => {
    const btn = $<HTMLButtonElement>('btnCheckUpdate');
    const st = $('updateStatus');
    btn.disabled = true;
    btn.textContent = '확인 중...';
    st.className = 'status-pill idle';
    st.textContent = 'GitHub Releases에서 최신 버전을 확인하고 있습니다...';
    try {
      const res = await checkAppUpdate();
      st.className = `status-pill ${res.isError ? 'err' : 'ok'}`;
      st.textContent = res.message;
      if (res.available && res.update) {
        pendingUpdate = res.update;
        openUpdateModal(res.version || '', res.body || '');
      }
      showToast(res.message);
    } finally {
      btn.disabled = false;
      btn.textContent = '업데이트 확인';
    }
  });

  const closeUpdateModal = () => {
    $('updateModal').style.display = 'none';
  };
  $('btnCloseUpdate').addEventListener('click', closeUpdateModal);
  $('btnLaterUpdate').addEventListener('click', closeUpdateModal);
  $('btnStartUpdate').addEventListener('click', async () => {
    if (!pendingUpdate) return;
    const btn = $<HTMLButtonElement>('btnStartUpdate');
    const prog = $('updateModalProgress');
    btn.disabled = true;
    prog.style.display = 'block';
    prog.className = 'status-pill idle';
    prog.textContent = '업데이트 준비 중...';
    try {
      await installAppUpdate(pendingUpdate, (pct, text) => {
        prog.textContent = `[${pct}%] ${text}`;
      });
    } catch (err) {
      prog.className = 'status-pill err';
      prog.textContent = `업데이트 실패: ${err instanceof Error ? err.message : String(err)}`;
      btn.disabled = false;
    }
  });
}

// ── 앱 부트스트랩 ───────────────────────────────────────────────────────────

async function bootstrap() {
  initSelectors();
  bindEvents();
  await loadState();

  await tauriListen<string>('publish-log', (msg) => {
    const bar = $('publishLogBar');
    bar.style.display = 'block';
    bar.textContent = msg;
  });

  await tauriListen<RelayPayload>('relay-received', (payload) => {
    showToast(`모바일에서 사진 ${payload.photos.length}장이 도착했습니다.`);
    if ($('relayModal').style.display !== 'none') {
      refreshRelayQueue();
    }
  });

  // 앱 시작 3초 뒤 백그라운드 자동 업데이트 확인
  if (isTauriEnv()) {
    window.setTimeout(async () => {
      const res = await checkAppUpdate();
      if (res.available && res.update) {
        pendingUpdate = res.update;
        $('updateStatus').className = 'status-pill ok';
        $('updateStatus').textContent = res.message;
        $('updateModalTitle').textContent = `PostReel v${res.version} 업데이트`;
        $('updateModalDesc').textContent = res.body || '';
        $('updateModal').style.display = 'grid';
      }
    }, 3000);
  }
}

bootstrap();
