import {
  type AffiliateDraftData,
  type AffiliateProgram,
  type AppStateData,
  type BlogDraft,
  type BlogDraftSummary,
  type BlogProfile,
  type CoupangApiStatus,
  type CoupangDeeplinkResult,
  type CoupangProductItem,
  type LoginCheckResult,
  type PhotoItem,
  type PhotoLayout,
  type PublishResult,
  type RefPage,
  type RelayPayload,
  type RelayServerInfo,
  type Storyboard,
  type ThreadsConnectionResult,
  type ThreadsContainerCreateResult,
  type ThreadsDraftData,
  type ThreadsPublishOutcome,
  type ThreadsPublishState,
  type ThreadsRefreshResult,
  isTauriEnv,
  tauriInvoke,
  tauriListen,
} from './modules/types';
import {
  DEFAULT_CTA_LABEL,
  DISCLOSURE_TEXT,
  PROGRAM_LABEL,
  THREADS_MAX_CHARS,
  buildBlogCopyText,
  buildThreadsFinalBody,
  buildThreadsFinalReply,
  countThreadsChars,
  createEmptyAffiliateState,
  createEmptyThreadsPublishState,
  createEmptyThreadsState,
  getEffectiveDisclosure,
  hasActiveAffiliateLink,
  requiresAffiliatePublishGuard,
  sanitizeAffiliateDraft,
  sanitizeThreadsDraft,
  seedThreadsDraftFromStoryboard,
  validateAffiliateUrl,
} from './modules/affiliate';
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
  threadsUserId: '',
  threadsHandle: '',
  coupangPartnerLink: '',
  coupangSubId: '',
  naverCreatorLink: '',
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
let activeView: 'blog' | 'affiliate' | 'reels' | 'settings' = 'blog';
let previewMode: 'visual' | 'mobile' = 'visual';
let affPreviewMode: 'visual' | 'mobile' | 'threads' = 'visual';
let selectedAffProgram: AffiliateProgram = 'coupang';
let affiliateState: AffiliateDraftData = createEmptyAffiliateState();
let threadsState: ThreadsDraftData = createEmptyThreadsState();
let isThreadsPublishing = false;
let completedBlogPlatforms = new Set<string>();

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
  $<HTMLInputElement>('cfgCoupangPartnerLink').value = p.coupangPartnerLink || '';
  $<HTMLInputElement>('cfgCoupangSubId').value = p.coupangSubId || '';
  $<HTMLInputElement>('cfgNaverCreatorLink').value = p.naverCreatorLink || '';
  syncThreadsSettingsStatus();
  syncCoupangApiStatus();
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

function switchView(viewId: 'blog' | 'affiliate' | 'reels' | 'settings') {
  activeView = viewId;
  document.querySelectorAll('.nav-item').forEach((btn) => {
    btn.classList.toggle('is-active', (btn as HTMLElement).dataset.view === viewId);
  });
  document.querySelectorAll('.view-pane').forEach((pane) => {
    pane.classList.toggle('is-active', pane.id === `view-${viewId}`);
  });
  if (viewId === 'affiliate') {
    if (!affiliateState.enabled) {
      affiliateState.enabled = true;
      if (!affiliateState.item) {
        const prof = getActiveProfile();
        const defUrl =
          selectedAffProgram === 'coupang'
            ? (prof.coupangPartnerLink || '').trim()
            : (prof.naverCreatorLink || '').trim();
        affiliateState.item = {
          program: selectedAffProgram,
          url: defUrl,
          productName: '',
          priceNote: '',
          ctaLabel: DEFAULT_CTA_LABEL[selectedAffProgram],
          programConfirmed: false,
        };
      }
      syncAffiliateUiFromState();
    }
    renderBlogPreview();
  } else if (viewId === 'blog') {
    renderBlogPreview();
  } else if (viewId === 'reels' && !reelState && currentStoryboard) {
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
  const thumbsHtml = photos
    .map(
      (p, idx) => `
      <div class="thumb-item">
        <img src="${p.dataUrl}" alt="photo ${idx + 1}" />
        <button class="thumb-del" data-del-photo="${idx}" type="button" title="삭제">×</button>
      </div>`
    )
    .join('');
  grid.innerHTML = thumbsHtml;
  const affCount = document.getElementById('affPhotoCountLabel');
  const affGrid = document.getElementById('affPhotoThumbGrid');
  if (affCount) affCount.textContent = `(${photos.length}장 · 없어도 생성 가능)`;
  if (affGrid) affGrid.innerHTML = thumbsHtml;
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
    completedBlogPlatforms.clear();
    if (!threadsState.bodyText.trim()) {
      threadsState = seedThreadsDraftFromStoryboard(storyboard, affiliateState);
    }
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

// ── 제휴 링크 & 스레드 초안 상태 동기화 (전용 탭: 제휴 · 커머스 스튜디오) ──────

function updateAffiliateFeedbackUi() {
  const feedbackEl = $('affiliateUrlFeedback');
  const badgeEl = $('affiliateUrlBadge');
  const disclosureEl = $('affiliateDisclosurePreview');
  const prog: AffiliateProgram = affiliateState.item?.program || selectedAffProgram;

  disclosureEl.textContent = DISCLOSURE_TEXT[prog];

  const rawUrl = affiliateState.item?.url?.trim() || '';
  if (!rawUrl) {
    feedbackEl.style.display = 'none';
    badgeEl.className = 'aff-verify-pill is-idle';
    badgeEl.textContent = '입력 대기';
    return;
  }

  const check = validateAffiliateUrl(rawUrl);
  feedbackEl.style.display = 'block';
  if (!check.valid) {
    badgeEl.className = 'aff-verify-pill is-error';
    badgeEl.textContent = 'URL 오류';
    feedbackEl.className = 'inline-feedback is-error';
    feedbackEl.textContent = check.error || '유효하지 않은 URL입니다.';
  } else if (check.hint) {
    badgeEl.className = 'aff-verify-pill is-warn';
    badgeEl.textContent = '발급 링크 확인 필요';
    feedbackEl.className = 'inline-feedback is-warn';
    feedbackEl.textContent = check.hint;
  } else {
    badgeEl.className = 'aff-verify-pill is-ok';
    badgeEl.textContent = '원문 추적 파라미터 보존';
    feedbackEl.className = 'inline-feedback is-ok';
    feedbackEl.textContent = `${PROGRAM_LABEL[prog]} 전용 링크 형식 확인 완료`;
  }
}

function syncAffiliateUiFromState() {
  const item = affiliateState.item;
  const prog: AffiliateProgram = item?.program || selectedAffProgram;
  selectedAffProgram = prog;

  document.querySelectorAll<HTMLButtonElement>('[data-aff-program]').forEach((btn) => {
    btn.classList.toggle('is-active', btn.dataset.affProgram === prog);
  });
  const isCoupang = prog === 'coupang';
  const searchBox = document.getElementById('coupangApiSearchBox');
  const dlBtn = document.getElementById('btnConvertDeeplink');
  if (searchBox) searchBox.style.display = isCoupang ? 'flex' : 'none';
  if (dlBtn) dlBtn.style.display = isCoupang ? 'inline-flex' : 'none';

  $<HTMLInputElement>('affiliateUrlInput').value = item?.url || '';
  $<HTMLInputElement>('affiliateProductInput').value = item?.productName || '';
  $<HTMLInputElement>('affiliatePriceNoteInput').value = item?.priceNote || '';
  const ctaInput = $<HTMLInputElement>('affiliateCtaInput');
  ctaInput.value = item?.ctaLabel || DEFAULT_CTA_LABEL[prog];
  ctaInput.placeholder = DEFAULT_CTA_LABEL[prog];
  $<HTMLInputElement>('affiliateConfirmCheck').checked = Boolean(item?.programConfirmed);

  updateAffiliateFeedbackUi();
}

function syncAffiliateStateFromUi(opts?: { fromUrlInput?: boolean; newProgram?: AffiliateProgram }) {
  const urlInput = $<HTMLInputElement>('affiliateUrlInput');
  const productInput = $<HTMLInputElement>('affiliateProductInput');
  const priceNoteInput = $<HTMLInputElement>('affiliatePriceNoteInput');
  const ctaInput = $<HTMLInputElement>('affiliateCtaInput');
  const confirmCheck = $<HTMLInputElement>('affiliateConfirmCheck');

  let program: AffiliateProgram = opts?.newProgram || selectedAffProgram;
  const rawUrl = urlInput.value.trim();

  if (opts?.fromUrlInput && rawUrl) {
    const check = validateAffiliateUrl(rawUrl);
    if (check.suggestedProgram && check.suggestedProgram !== program) {
      const prevDefaultCta = DEFAULT_CTA_LABEL[program];
      program = check.suggestedProgram;
      if (!ctaInput.value.trim() || ctaInput.value.trim() === prevDefaultCta) {
        ctaInput.value = DEFAULT_CTA_LABEL[program];
      }
      ctaInput.placeholder = DEFAULT_CTA_LABEL[program];
      confirmCheck.checked = false;
    }
  }

  if (opts?.newProgram && opts.newProgram !== selectedAffProgram) {
    const prevDefaultCta = DEFAULT_CTA_LABEL[selectedAffProgram];
    if (!ctaInput.value.trim() || ctaInput.value.trim() === prevDefaultCta) {
      ctaInput.value = DEFAULT_CTA_LABEL[program];
    }
    ctaInput.placeholder = DEFAULT_CTA_LABEL[program];
    confirmCheck.checked = false;
  }

  selectedAffProgram = program;
  document.querySelectorAll<HTMLButtonElement>('[data-aff-program]').forEach((btn) => {
    btn.classList.toggle('is-active', btn.dataset.affProgram === program);
  });
  const isCoupang = program === 'coupang';
  const searchBox = document.getElementById('coupangApiSearchBox');
  const dlBtn = document.getElementById('btnConvertDeeplink');
  if (searchBox) searchBox.style.display = isCoupang ? 'flex' : 'none';
  if (dlBtn) dlBtn.style.display = isCoupang ? 'inline-flex' : 'none';

  affiliateState = {
    enabled: true,
    keepDisclosureWithoutLink: false,
    customDisclosureText: '',
    item: {
      program,
      url: rawUrl,
      productName: productInput.value,
      priceNote: priceNoteInput.value,
      ctaLabel: ctaInput.value,
      programConfirmed: confirmCheck.checked,
    },
  };

  updateAffiliateFeedbackUi();
  renderBlogPreview();
}

function resetAffiliateAndThreadsState() {
  affiliateState = createEmptyAffiliateState();
  threadsState = createEmptyThreadsState();
  completedBlogPlatforms.clear();
  if (activeView === 'affiliate') {
    const prof = getActiveProfile();
    const defUrl =
      selectedAffProgram === 'coupang'
        ? (prof.coupangPartnerLink || '').trim()
        : (prof.naverCreatorLink || '').trim();
    affiliateState.enabled = true;
    affiliateState.item = {
      program: selectedAffProgram,
      url: defUrl,
      productName: '',
      priceNote: '',
      ctaLabel: DEFAULT_CTA_LABEL[selectedAffProgram],
      programConfirmed: false,
    };
  }
  const affMemo = document.getElementById('affiliateMemoInput') as HTMLTextAreaElement | null;
  if (affMemo) affMemo.value = '';
  syncAffiliateUiFromState();
}

async function handleGenerateAffBlog() {
  if (!appState.geminiApiKey.trim()) {
    showToast('먼저 [프로필 · 연동 설정]에서 Gemini API Key를 등록해 주세요.');
    switchView('settings');
    return;
  }
  syncAffiliateStateFromUi();
  const item = affiliateState.item;
  const productName = item?.productName.trim() || '';
  const priceNote = item?.priceNote?.trim() || '';
  const affMemo = $<HTMLTextAreaElement>('affiliateMemoInput').value.trim();

  if (!productName && !affMemo && !photos.length) {
    showToast('상품명 또는 실사용 메모를 입력해 주세요.');
    return;
  }

  const btn = $<HTMLButtonElement>('btnGenerateAffBlog');
  btn.disabled = true;
  let sec = 0;
  let phase = '제휴 전용 AI 원고 생성 중';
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
    const progName = PROGRAM_LABEL[selectedAffProgram];
    const topic = productName ? `${productName} 실사용 리뷰 및 추천 포인트` : `${progName} 추천 상품 리뷰`;
    const mergedMemo = [
      productName ? `상품명: ${productName}` : '',
      priceNote ? `가격·혜택 정보(입력 근거): ${priceNote}` : '',
      affMemo ? `실사용·강조 메모: ${affMemo}` : '',
      '주의: 입력되지 않은 가격·할인율·효능·체험은 지어내지 말고, 입력된 정보와 사진 기반으로 객관적이고 신뢰감 있게 작성하세요.',
    ]
      .filter(Boolean)
      .join('\n');

    const { storyboard, usedModel } = await generateStoryboard({
      apiKey: appState.geminiApiKey.trim(),
      preferredModel: appState.geminiModel,
      profile,
      industryId: 'commerce',
      customIndustry: '',
      categoryId: 'review',
      topic,
      rawTopic: topic,
      memo: mergedMemo,
      photos,
      refPages: [],
    });

    appState.geminiModel = usedModel;
    currentStoryboard = storyboard;
    completedBlogPlatforms.clear();
    threadsState = seedThreadsDraftFromStoryboard(storyboard, affiliateState);
    renderBlogPreview();
    showToast(`제휴 전용 원고 생성 완료 (${usedModel})`);
  } catch (err) {
    showToast(`생성 오류: ${err instanceof Error ? err.message : String(err)}`);
  } finally {
    window.clearInterval(timer);
    btn.disabled = false;
    btn.textContent = '제휴 전용 AI 원고 생성';
  }
}

function validateAffiliateBeforeCopy(): string | null {
  if (!affiliateState.enabled) return null;
  const item = affiliateState.item;
  if (!item || !item.url.trim()) {
    return '제휴 링크 사용이 켜져 있습니다. 발급받은 제휴 URL을 입력하거나 사용을 해제해 주세요.';
  }
  const urlCheck = validateAffiliateUrl(item.url);
  if (!urlCheck.valid) {
    return urlCheck.error || '유효하지 않은 제휴 링크 URL입니다.';
  }
  if (!item.productName.trim()) {
    return '제휴 상품명을 입력해 주세요.';
  }
  if (!item.programConfirmed) {
    return '선택한 제휴 프로그램에서 직접 발급한 링크인지 확인 체크박스를 선택해 주세요.';
  }
  return null;
}

function setCoupangApiStatusUI(kind: 'idle' | 'ok' | 'err', msg: string) {
  const el = $('coupangApiStatus');
  el.className = `status-pill ${kind}`;
  el.textContent = msg;
}

async function syncCoupangApiStatus() {
  const p = getActiveProfile();
  $<HTMLInputElement>('cfgCoupangAccessKey').value = '';
  $<HTMLInputElement>('cfgCoupangSecretKey').value = '';
  if (!isTauriEnv()) {
    setCoupangApiStatusUI('idle', 'Tauri 데스크톱 환경에서만 OS 자격 증명 저장소와 연동됩니다.');
    return;
  }
  try {
    const st = await tauriInvoke<CoupangApiStatus>('get_coupang_api_status', { profileId: p.id });
    setCoupangApiStatusUI(st.configured ? 'ok' : 'idle', st.message);
  } catch {
    setCoupangApiStatusUI('idle', '쿠팡 Open API 상태를 확인하지 못했습니다.');
  }
}

let lastCoupangSearchItems: CoupangProductItem[] = [];

function renderCoupangSearchResults(items: CoupangProductItem[]) {
  lastCoupangSearchItems = items;
  const box = $('coupangSearchResults');
  if (!items.length) {
    box.style.display = 'block';
    box.innerHTML = '<div class="muted" style="font-size:12px;padding:4px 2px">검색된 상품이 없습니다.</div>';
    return;
  }
  box.style.display = 'flex';
  box.innerHTML = items
    .map(
      (item, idx) => `
      <div class="coupang-result-item">
        ${item.productImage ? `<img class="coupang-thumb" src="${escapeHtml(item.productImage)}" alt="" />` : ''}
        <div class="coupang-meta">
          <div class="coupang-name" title="${escapeHtml(item.productName)}">${escapeHtml(item.productName)}</div>
          <div class="coupang-price-row">
            <strong>${item.productPrice > 0 ? `${item.productPrice.toLocaleString('ko-KR')}원` : '가격 확인'}</strong>
            ${item.isRocket ? '<span class="coupang-rocket-pill">로켓배송</span>' : ''}
            ${!item.isRocket && item.isFreeShipping ? '<span class="muted">무료배송</span>' : ''}
          </div>
        </div>
        <button class="btn-outline compact" data-pick-coupang="${idx}" type="button">적용</button>
      </div>`
    )
    .join('');
}

async function handleCoupangSearch(mode: 'search' | 'goldbox') {
  const profile = getActiveProfile();
  const subId = (profile.coupangSubId || '').trim() || null;
  const searchBtn = $<HTMLButtonElement>('btnCoupangSearch');
  const goldBtn = $<HTMLButtonElement>('btnCoupangGoldbox');
  const box = $('coupangSearchResults');

  if (mode === 'search' && !$<HTMLInputElement>('coupangSearchInput').value.trim()) {
    showToast('검색할 쿠팡 상품 키워드를 입력해 주세요.');
    return;
  }

  searchBtn.disabled = true;
  goldBtn.disabled = true;
  box.style.display = 'block';
  box.innerHTML = '<div class="muted" style="font-size:12px;padding:4px 2px">쿠팡 파트너스 API 조회 중...</div>';

  try {
    const items =
      mode === 'search'
        ? await tauriInvoke<CoupangProductItem[]>('coupang_search_products', {
            profileId: profile.id,
            keyword: $<HTMLInputElement>('coupangSearchInput').value.trim(),
            limit: 8,
            subId,
          })
        : await tauriInvoke<CoupangProductItem[]>('coupang_get_goldbox', {
            profileId: profile.id,
            subId,
          });
    renderCoupangSearchResults(items);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    box.innerHTML = `<div class="inline-feedback is-error">${escapeHtml(msg)}</div>`;
    showToast(msg);
  } finally {
    searchBtn.disabled = false;
    goldBtn.disabled = false;
  }
}

async function handleConvertCoupangDeeplink() {
  const urlInput = $<HTMLInputElement>('affiliateUrlInput');
  const raw = urlInput.value.trim();
  if (!raw) {
    showToast('먼저 변환할 쿠팡 상품 URL을 입력해 주세요.');
    return;
  }
  const btn = $<HTMLButtonElement>('btnConvertDeeplink');
  btn.disabled = true;
  btn.textContent = '변환 중...';
  try {
    const profile = getActiveProfile();
    const res = await tauriInvoke<CoupangDeeplinkResult>('coupang_convert_deeplink', {
      profileId: profile.id,
      coupangUrl: raw,
      subId: (profile.coupangSubId || '').trim() || null,
    });
    urlInput.value = res.shortenUrl;
    $<HTMLInputElement>('affiliateConfirmCheck').checked = true;
    syncAffiliateStateFromUi({ fromUrlInput: true });
    showToast('쿠팡파트너스 제휴 딥링크로 변환했습니다.');
  } catch (err) {
    showToast(`딥링크 변환 오류: ${err instanceof Error ? err.message : String(err)}`);
  } finally {
    btn.disabled = false;
    btn.textContent = '딥링크 변환';
  }
}

function setThreadsStatusUI(kind: 'idle' | 'ok' | 'err', msg: string) {
  const el = $('threadsApiStatus');
  el.className = `status-pill ${kind}`;
  el.textContent = msg;
}

async function syncThreadsSettingsStatus() {
  const p = getActiveProfile();
  const tokInput = $<HTMLInputElement>('cfgThreadsToken');
  tokInput.value = '';
  if (!isTauriEnv()) {
    setThreadsStatusUI('idle', 'Tauri 데스크톱 환경에서만 OS 자격 증명 저장소와 연동됩니다.');
    return;
  }
  const hasTok = await tauriInvoke<boolean>('has_threads_token', { profileId: p.id }).catch(() => false);
  if (hasTok && p.threadsUserId?.trim()) {
    const handle = p.threadsHandle?.trim() ? `@${p.threadsHandle.trim()}` : p.threadsUserId.trim();
    setThreadsStatusUI('ok', `연결됨 (${handle}) — 토큰은 OS 자격 증명 저장소에 안전 보관 중`);
  } else if (hasTok) {
    setThreadsStatusUI('idle', '토큰 저장됨 — [연결 · 한도 확인]을 눌러 Threads 계정을 확인해 주세요.');
  } else {
    setThreadsStatusUI('idle', '미연결 — 토큰 저장 후 [연결 · 한도 확인]을 눌러 계정을 연동하세요.');
  }
}

async function persistCurrentDraftSilently() {
  if (!isTauriEnv() || !currentStoryboard) return;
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
    affiliate: affiliateState,
    threads: threadsState,
    updatedAt: '',
  };
  try {
    const saved = await tauriInvoke<BlogDraftSummary>('save_draft', { draft });
    currentDraftId = saved.id;
    refreshDraftBadge();
  } catch {
    // ignore silent persistence error; user still sees live state
  }
}

function getScopedThreadsPublishState(accountUserId: string): ThreadsPublishState {
  const existing = threadsState.publishState;
  if (existing && existing.accountUserId === accountUserId) {
    return existing;
  }
  const fresh = createEmptyThreadsPublishState(accountUserId);
  threadsState.publishState = fresh;
  return fresh;
}

async function handlePublishThreadsRoot() {
  if (isThreadsPublishing) return;
  const profile = getActiveProfile();
  const userId = (profile.threadsUserId || '').trim();
  if (!userId) {
    showToast('먼저 [프로필 · 연동 설정]에서 Threads 토큰을 저장하고 연결 확인을 진행해 주세요.');
    return;
  }
  const affErr = validateAffiliateBeforeCopy();
  if (affErr) {
    showToast(affErr);
    return;
  }
  const finalBody = buildThreadsFinalBody(threadsState, affiliateState);
  if (!finalBody) {
    showToast('게시할 스레드 본문이 비어 있습니다.');
    return;
  }
  if (countThreadsChars(finalBody) > THREADS_MAX_CHARS) {
    showToast(`스레드 본문이 ${THREADS_MAX_CHARS}자를 초과했습니다. 길이를 줄여 주세요.`);
    return;
  }

  const ps = getScopedThreadsPublishState(userId);
  if (ps.rootStatus === 'published' && ps.rootPostId) {
    showToast('이미 이 계정에 본문이 게시되었습니다. 중복 게시를 방지합니다.');
    return;
  }

  isThreadsPublishing = true;
  renderBlogPreview();
  try {
    let creationId = ps.rootStatus === 'unknown' && ps.rootCreationId ? ps.rootCreationId : '';
    if (!creationId) {
      const created = await tauriInvoke<ThreadsContainerCreateResult>('create_threads_container', {
        profileId: profile.id,
        userId,
        text: finalBody,
        replyToId: null,
      });
      creationId = created.creationId;
      // 게시 요청 전에 creation_id를 원자적으로 저장하여 타임아웃·재시작 시 중복 생성 방지
      ps.rootCreationId = creationId;
      ps.rootStatus = 'unknown';
      ps.lastError = undefined;
      ps.updatedAt = new Date().toISOString();
      await persistCurrentDraftSilently();
    }

    const outcome = await tauriInvoke<ThreadsPublishOutcome>('publish_threads_container', {
      profileId: profile.id,
      userId,
      creationId,
    });

    ps.rootStatus = outcome.status;
    if (outcome.postId) ps.rootPostId = outcome.postId;
    ps.lastError = outcome.error || undefined;
    ps.updatedAt = new Date().toISOString();
    await persistCurrentDraftSilently();
    showToast(outcome.message);
  } catch (err) {
    ps.rootStatus = ps.rootCreationId ? 'unknown' : 'failed';
    ps.lastError = err instanceof Error ? err.message : String(err);
    ps.updatedAt = new Date().toISOString();
    await persistCurrentDraftSilently();
    showToast(`스레드 본문 게시 오류: ${ps.lastError}`);
  } finally {
    isThreadsPublishing = false;
    renderBlogPreview();
  }
}

async function handlePublishThreadsReply() {
  if (isThreadsPublishing) return;
  const profile = getActiveProfile();
  const userId = (profile.threadsUserId || '').trim();
  if (!userId) {
    showToast('먼저 [프로필 · 연동 설정]에서 Threads 계정을 연결해 주세요.');
    return;
  }
  const ps = getScopedThreadsPublishState(userId);
  if (ps.rootStatus !== 'published' || !ps.rootPostId) {
    showToast('먼저 스레드 본문 게시를 완료해 주세요.');
    return;
  }
  if (ps.replyStatus === 'published' && ps.replyPostId) {
    showToast('이미 첫 답글이 게시되었습니다. 중복 게시를 방지합니다.');
    return;
  }
  if (threadsState.includeReplyLink && affiliateState.enabled) {
    const affErr = validateAffiliateBeforeCopy();
    if (affErr) {
      showToast(affErr);
      return;
    }
  }
  const finalReply = buildThreadsFinalReply(threadsState, affiliateState);
  if (!finalReply) {
    showToast('게시할 첫 답글 내용이 비어 있습니다.');
    return;
  }
  if (countThreadsChars(finalReply) > THREADS_MAX_CHARS) {
    showToast(`스레드 첫 답글이 ${THREADS_MAX_CHARS}자를 초과했습니다. 길이를 줄여 주세요.`);
    return;
  }

  isThreadsPublishing = true;
  renderBlogPreview();
  try {
    let creationId = ps.replyStatus === 'unknown' && ps.replyCreationId ? ps.replyCreationId : '';
    if (!creationId) {
      const created = await tauriInvoke<ThreadsContainerCreateResult>('create_threads_container', {
        profileId: profile.id,
        userId,
        text: finalReply,
        replyToId: ps.rootPostId,
      });
      creationId = created.creationId;
      ps.replyCreationId = creationId;
      ps.replyStatus = 'unknown';
      ps.lastError = undefined;
      ps.updatedAt = new Date().toISOString();
      await persistCurrentDraftSilently();
    }

    const outcome = await tauriInvoke<ThreadsPublishOutcome>('publish_threads_container', {
      profileId: profile.id,
      userId,
      creationId,
    });

    ps.replyStatus = outcome.status;
    if (outcome.postId) ps.replyPostId = outcome.postId;
    ps.lastError = outcome.error || undefined;
    ps.updatedAt = new Date().toISOString();
    await persistCurrentDraftSilently();
    showToast(outcome.message);
  } catch (err) {
    ps.replyStatus = ps.replyCreationId ? 'unknown' : 'failed';
    ps.lastError = err instanceof Error ? err.message : String(err);
    ps.updatedAt = new Date().toISOString();
    await persistCurrentDraftSilently();
    showToast(`스레드 답글 게시 오류: ${ps.lastError}`);
  } finally {
    isThreadsPublishing = false;
    renderBlogPreview();
  }
}

function renderThreadsPreview(canvas: HTMLElement) {
  const finalBody = buildThreadsFinalBody(threadsState, affiliateState);
  const finalReply = buildThreadsFinalReply(threadsState, affiliateState);
  const bodyCount = countThreadsChars(finalBody);
  const replyCount = countThreadsChars(finalReply);
  const bodyOver = bodyCount > THREADS_MAX_CHARS;
  const replyOver = replyCount > THREADS_MAX_CHARS;
  const hasAff = hasActiveAffiliateLink(affiliateState);

  const profile = getActiveProfile();
  const userId = (profile.threadsUserId || '').trim();
  const handle = (profile.threadsHandle || '').trim();
  const ps = userId && threadsState.publishState?.accountUserId === userId ? threadsState.publishState : null;

  const rootStatus = ps?.rootStatus || 'idle';
  const replyStatus = ps?.replyStatus || 'idle';
  const rootLabel =
    rootStatus === 'published'
      ? `본문 게시 완료 (${ps?.rootPostId || ''})`
      : rootStatus === 'unknown'
        ? '본문 결과 미확인 (복구 필요)'
        : rootStatus === 'failed'
          ? '본문 게시 실패'
          : '본문 미발행';
  const replyLabel =
    replyStatus === 'published'
      ? `답글 게시 완료 (${ps?.replyPostId || ''})`
      : replyStatus === 'unknown'
        ? '답글 결과 미확인 (복구 필요)'
        : replyStatus === 'failed'
          ? '답글 게시 실패'
          : '답글 미발행';

  const rootBtnLabel = isThreadsPublishing
    ? '처리 중...'
    : rootStatus === 'unknown'
      ? '본문 상태 복구 확인'
      : rootStatus === 'published'
        ? '본문 게시 완료'
        : 'Threads 본문 게시';
  const replyBtnLabel = isThreadsPublishing
    ? '처리 중...'
    : replyStatus === 'unknown'
      ? '답글 상태 복구 확인'
      : replyStatus === 'published'
        ? '첫 답글 게시 완료'
        : '첫 답글 게시';

  canvas.innerHTML = `
    <div class="threads-sheet">
      <div class="threads-toolbar">
        <div>
          <div class="threads-card-title">스레드(Threads) 초안 · 전용 게시</div>
          <div class="muted">본문과 첫 답글은 각각 500자(이모지 UTF-8 바이트 반영) 이내로 관리합니다.</div>
        </div>
        <button id="btnSeedThreadsFromBlog" class="btn-outline compact" type="button">현재 블로그 원고에서 채우기</button>
      </div>

      <div class="threads-api-bar">
        <div class="threads-status-row">
          <div>
            <strong>연동 계정:</strong>
            ${
              userId
                ? `<span>${escapeHtml(handle ? `@${handle}` : userId)}</span>`
                : `<span class="muted">미연결</span> <button id="btnGoThreadsSettings" class="btn-link" type="button">설정에서 연결하기</button>`
            }
          </div>
          <div class="row-inline">
            <span class="threads-step-pill is-${rootStatus}">${escapeHtml(rootLabel)}</span>
            <span class="threads-step-pill is-${replyStatus}">${escapeHtml(replyLabel)}</span>
          </div>
        </div>
        <div class="row-inline">
          <button id="btnPublishThreadsRoot" class="btn-primary compact" type="button" ${
            isThreadsPublishing || !userId || rootStatus === 'published' ? 'disabled' : ''
          }>${rootBtnLabel}</button>
          <button id="btnPublishThreadsReply" class="btn-secondary compact" type="button" ${
            isThreadsPublishing || !userId || rootStatus !== 'published' || replyStatus === 'published' ? 'disabled' : ''
          }>${replyBtnLabel}</button>
          ${
            ps && (ps.rootCreationId || ps.rootPostId || ps.replyCreationId || ps.replyPostId)
              ? `<button id="btnResetThreadsPublish" class="btn-link" type="button">게시 기록 초기화</button>`
              : ''
          }
        </div>
        ${
          ps?.lastError
            ? `<div class="inline-feedback is-error">${escapeHtml(ps.lastError)}</div>`
            : ''
        }
      </div>

      <div class="threads-card">
        <div class="threads-card-head">
          <span class="threads-card-title">1. 스레드 본문</span>
          <div class="row-inline">
            <span id="threadsBodyCounter" class="char-counter ${bodyOver ? 'is-over' : ''}">${bodyCount} / ${THREADS_MAX_CHARS}자</span>
            <button id="btnCopyThreadsBody" class="btn-outline compact" type="button">스레드 본문 복사</button>
          </div>
        </div>
        <textarea id="threadsBodyInput" class="textarea-field" rows="5" placeholder="블로그 핵심 요약 2~3줄을 입력하세요. 제휴 링크가 있으면 최상단 공정위 문구가 자동으로 포함됩니다.">${escapeHtml(threadsState.bodyText)}</textarea>
        <div class="micro-label">실제 전송·복사될 최종 본문 (최상단 공정위 고지 포함)</div>
        <div id="threadsBodyFinalPreview" class="threads-final-preview">${escapeHtml(finalBody || '(입력된 본문이 없습니다)')}</div>
      </div>

      <div class="threads-card">
        <div class="threads-card-head">
          <span class="threads-card-title">2. 첫 번째 답글 (제휴 링크 · 안내)</span>
          <div class="row-inline">
            <span id="threadsReplyCounter" class="char-counter ${replyOver ? 'is-over' : ''}">${replyCount} / ${THREADS_MAX_CHARS}자</span>
            <button id="btnCopyThreadsReply" class="btn-outline compact" type="button">스레드 첫 답글 복사</button>
          </div>
        </div>
        <label class="check-row compact-check">
          <input id="threadsIncludeLinkCheck" type="checkbox" ${threadsState.includeReplyLink ? 'checked' : ''} ${hasAff ? '' : 'disabled'} />
          <span>${hasAff ? '첫 답글에 제휴 링크 및 공정위 고지 반복 포함' : '제휴 링크를 입력하면 첫 답글에 자동 연결됩니다'}</span>
        </label>
        <textarea id="threadsReplyInput" class="textarea-field" rows="3" placeholder="예: 자세한 구성과 옵션은 아래 링크에서 확인해 보세요.">${escapeHtml(threadsState.replyText)}</textarea>
        <div class="micro-label">실제 전송·복사될 최종 답글 (단독 노출 대비 고지 반복 + 원본 URL 보존)</div>
        <div id="threadsReplyFinalPreview" class="threads-final-preview">${escapeHtml(finalReply || '(입력된 답글이 없습니다)')}</div>
      </div>

      <div class="threads-policy-note">
        <strong>채널 정책 안내:</strong> 쿠팡파트너스는 Threads 활동 주소 등록이 필요합니다. 네이버 쇼핑 커넥트 공식 가이드에는 Threads가 명시되어 있지 않으므로, 운영 계정의 허용 채널 및 실적 인정 여부를 먼저 확인한 뒤 제휴 링크를 게시해 주세요.
      </div>
    </div>`;

  const goSettingsBtn = document.getElementById('btnGoThreadsSettings');
  if (goSettingsBtn) {
    goSettingsBtn.addEventListener('click', () => switchView('settings'));
  }
  $('btnPublishThreadsRoot').addEventListener('click', handlePublishThreadsRoot);
  $('btnPublishThreadsReply').addEventListener('click', handlePublishThreadsReply);
  const resetPubBtn = document.getElementById('btnResetThreadsPublish');
  if (resetPubBtn) {
    resetPubBtn.addEventListener('click', async () => {
      threadsState.publishState = null;
      await persistCurrentDraftSilently();
      renderBlogPreview();
      showToast('이 초안의 Threads 게시 기록을 초기화했습니다.');
    });
  }

  const refreshThreadsLive = () => {
    const bFinal = buildThreadsFinalBody(threadsState, affiliateState);
    const rFinal = buildThreadsFinalReply(threadsState, affiliateState);
    const bCnt = countThreadsChars(bFinal);
    const rCnt = countThreadsChars(rFinal);
    const bCounter = $('threadsBodyCounter');
    const rCounter = $('threadsReplyCounter');
    bCounter.textContent = `${bCnt} / ${THREADS_MAX_CHARS}자`;
    bCounter.classList.toggle('is-over', bCnt > THREADS_MAX_CHARS);
    rCounter.textContent = `${rCnt} / ${THREADS_MAX_CHARS}자`;
    rCounter.classList.toggle('is-over', rCnt > THREADS_MAX_CHARS);
    $('threadsBodyFinalPreview').textContent = bFinal || '(입력된 본문이 없습니다)';
    $('threadsReplyFinalPreview').textContent = rFinal || '(입력된 답글이 없습니다)';
  };

  $('btnSeedThreadsFromBlog').addEventListener('click', () => {
    if (!currentStoryboard) {
      showToast('먼저 블로그 원고를 생성해 주세요.');
      return;
    }
    threadsState = seedThreadsDraftFromStoryboard(currentStoryboard, affiliateState);
    renderBlogPreview();
    showToast('현재 블로그 원고에서 스레드 초안을 채웠습니다.');
  });

  $('threadsBodyInput').addEventListener('input', (e) => {
    threadsState.bodyText = (e.target as HTMLTextAreaElement).value;
    refreshThreadsLive();
  });

  $('threadsReplyInput').addEventListener('input', (e) => {
    threadsState.replyText = (e.target as HTMLTextAreaElement).value;
    refreshThreadsLive();
  });

  $('threadsIncludeLinkCheck').addEventListener('change', (e) => {
    threadsState.includeReplyLink = (e.target as HTMLInputElement).checked;
    refreshThreadsLive();
  });

  $('btnCopyThreadsBody').addEventListener('click', async () => {
    const err = validateAffiliateBeforeCopy();
    if (err) {
      showToast(err);
      return;
    }
    const text = buildThreadsFinalBody(threadsState, affiliateState);
    if (!text) {
      showToast('복사할 스레드 본문이 비어 있습니다.');
      return;
    }
    if (countThreadsChars(text) > THREADS_MAX_CHARS) {
      showToast(`스레드 본문이 ${THREADS_MAX_CHARS}자를 초과했습니다. 길이를 줄여 주세요.`);
      return;
    }
    await navigator.clipboard.writeText(text);
    showToast('스레드 본문을 클립보드에 복사했습니다.');
  });

  $('btnCopyThreadsReply').addEventListener('click', async () => {
    if (threadsState.includeReplyLink && affiliateState.enabled) {
      const err = validateAffiliateBeforeCopy();
      if (err) {
        showToast(err);
        return;
      }
    }
    const text = buildThreadsFinalReply(threadsState, affiliateState);
    if (!text) {
      showToast('복사할 스레드 첫 답글이 비어 있습니다.');
      return;
    }
    if (countThreadsChars(text) > THREADS_MAX_CHARS) {
      showToast(`스레드 첫 답글이 ${THREADS_MAX_CHARS}자를 초과했습니다. 길이를 줄여 주세요.`);
      return;
    }
    await navigator.clipboard.writeText(text);
    showToast('스레드 첫 답글을 클립보드에 복사했습니다.');
  });
}

// ── 비주얼 편집 · 미리보기 렌더링 ───────────────────────────────────────────

function renderBlogPreview() {
  const isAffView = activeView === 'affiliate';
  const canvas = $(isAffView ? 'affPreviewCanvas' : 'blogPreviewCanvas');
  const mode = isAffView ? affPreviewMode : previewMode;
  canvas.classList.toggle('mobile-mode', mode === 'mobile');

  if (isAffView && mode === 'threads') {
    renderThreadsPreview(canvas);
    return;
  }

  if (!currentStoryboard) {
    canvas.innerHTML = isAffView
      ? `<div class="empty-state">
           <div class="empty-title">제휴 전용 원고가 여기에 표시됩니다</div>
           <p>좌측에서 쿠팡파트너스 또는 네이버 쇼핑 커넥트 링크와 상품명을 입력하고 [제휴 전용 AI 원고 생성]을 눌러 보세요.</p>
         </div>`
      : `<div class="empty-state">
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

  const disclosureText = isAffView || hasActiveAffiliateLink(affiliateState)
    ? getEffectiveDisclosure(affiliateState)
    : null;
  const disclosureHtml = disclosureText
    ? `<div class="disclosure-banner">${escapeHtml(disclosureText)}</div>`
    : '';

  const activeAffItem = (isAffView || affiliateState.enabled) && affiliateState.item && (affiliateState.item.url.trim() || affiliateState.item.productName.trim())
    ? affiliateState.item
    : null;
  const affiliateHtml = activeAffItem
    ? `<div class="affiliate-preview-card">
         <div class="affiliate-preview-head">
           <span class="muted" style="font-size:12px;font-weight:600">추천 상품 바로가기</span>
           <span class="affiliate-preview-badge">${escapeHtml(PROGRAM_LABEL[activeAffItem.program])}</span>
         </div>
         <div class="affiliate-preview-title">${escapeHtml(activeAffItem.productName.trim() || '상품명 미입력')}</div>
         <span class="affiliate-preview-cta-btn">${escapeHtml(activeAffItem.ctaLabel.trim() || DEFAULT_CTA_LABEL[activeAffItem.program])}</span>
         ${activeAffItem.url.trim() ? `<div class="affiliate-preview-url">${escapeHtml(activeAffItem.url.trim())}</div>` : ''}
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
      ${disclosureHtml}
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
      ${affiliateHtml}
      ${socialHtml}
      <div class="tag-row">
        ${(sb.hashtags || []).map((t) => `<span class="tag-chip">#${escapeHtml(t.replace(/^#/, ''))}</span>`).join('')}
      </div>
    </div>`;

  // 양방향 동기화 바인딩 (현재 활성 캔버스 내부 스코프)
  const editTitleEl = canvas.querySelector<HTMLInputElement>('#editTitle');
  const editIntroEl = canvas.querySelector<HTMLTextAreaElement>('#editIntro');
  const editClosingEl = canvas.querySelector<HTMLTextAreaElement>('#editClosing');
  editTitleEl?.addEventListener('input', (e) => {
    if (currentStoryboard) currentStoryboard.title = (e.target as HTMLInputElement).value;
  });
  editIntroEl?.addEventListener('input', (e) => {
    if (currentStoryboard) {
      currentStoryboard.intro_paragraphs = (e.target as HTMLTextAreaElement).value
        .split(/\n{2,}/)
        .map((s) => s.trim())
        .filter(Boolean);
    }
  });
  editClosingEl?.addEventListener('input', (e) => {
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
  const affErr = validateAffiliateBeforeCopy();
  if (affErr) {
    showToast(affErr);
    return;
  }
  const sb = currentStoryboard;
  const socialLinks = getProfileSocialLinks(getActiveProfile());
  const text = buildBlogCopyText({
    storyboard: sb,
    affiliate: affiliateState,
    socialLinks,
  });
  await navigator.clipboard.writeText(text);
  showToast(
    requiresAffiliatePublishGuard(affiliateState)
      ? '공정위 고지문과 제휴 링크가 포함된 원고 전체를 복사했습니다.'
      : '원고 전체 텍스트를 클립보드에 복사했습니다.'
  );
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

async function handlePublish(mode: 'publish' | 'draft', fromAffiliate = false) {
  if (!currentStoryboard) {
    showToast('발행할 원고가 없습니다. 먼저 원고를 생성해 주세요.');
    return;
  }

  if (fromAffiliate) {
    syncAffiliateStateFromUi();
  }

  const affErr = validateAffiliateBeforeCopy();
  if (affErr) {
    showToast(affErr);
    return;
  }

  const target = (
    fromAffiliate
      ? $<HTMLSelectElement>('affPublishTargetSelect').value
      : $<HTMLSelectElement>('publishTargetSelect').value
  ) as 'naver' | 'tistory' | 'both';
  appState.publishTarget = target;
  const profile = getActiveProfile();
  const sb = currentStoryboard;
  const isAffiliatePost = fromAffiliate || requiresAffiliatePublishGuard(affiliateState);

  if (isAffiliatePost && target === 'both') {
    showPublishResultPopup({
      title: '제휴·고지 원고는 플랫폼별로 1개씩 발행해 주세요',
      badgeText: '중복 게시 · 검증 보호',
      badgeKind: 'idle',
      desc:
        '제휴 링크가 포함된 원고는 각 에디터의 고지문 위치와 링크 클릭 동작을 개별 검증해야 합니다.\n발행 대상을 [네이버 블로그] 또는 [티스토리] 중 하나로 선택한 뒤 진행해 주세요.',
    });
    return;
  }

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

  // 제휴 원고 발행 전 대상 블로그 계정·제휴 프로그램 최종 확인
  if (isAffiliatePost) {
    const activeItem = hasActiveAffiliateLink(affiliateState) ? affiliateState.item : null;
    const pf = platforms[0];
    const targetDesc =
      pf === 'naver'
        ? `네이버 블로그 (${profile.naverBlogId.trim()})`
        : `티스토리 (${profile.tistoryBlogName.trim()}.tistory.com)`;
    const progDesc = activeItem ? PROGRAM_LABEL[activeItem.program] : '협찬·원고료 고지';
    const extraWarn =
      pf === 'naver' && activeItem?.program === 'coupang'
        ? '\n\n※ 주의: 네이버 블로그에 쿠팡파트너스 외부 링크를 게시할 경우 검색 노출 제한 위험이 있으며, 네이버 이용약관상 자동 게시 허용 범위 확인이 필요합니다. [임시/비공개 발행]으로 먼저 확인하는 것을 권장합니다.'
        : pf === 'naver'
          ? '\n\n※ 주의: 에디터 검증에서 고지문이나 클릭 가능한 링크가 확인되지 않으면 자동 발행을 중단하고 Chrome 창을 유지합니다.'
          : '\n\n※ 주의: 발행 후 PC·모바일 실제 화면에서 최상단 고지문과 제휴 링크 동작을 확인해 주세요.';
    const ok = window.confirm(
      `[제휴·고지 원고 발행 확인]\n• 대상 블로그: ${targetDesc}\n• 제휴 구분: ${progDesc}\n• 방식: ${
        mode === 'draft' ? '임시저장 / 비공개' : '공개 발행'
      }${extraWarn}\n\n계속 진행할까요?`
    );
    if (!ok) return;
  }

  const pendingPlatforms = platforms.filter(
    (pf) => !completedBlogPlatforms.has(`${profile.id}:${pf}:${mode}`)
  );
  if (!pendingPlatforms.length) {
    showToast('선택한 플랫폼에는 이미 현재 원고가 발행 완료되었습니다. 새 원고를 생성하거나 초기화 후 다시 시도해 주세요.');
    return;
  }

  const affiliateDisclosure = getEffectiveDisclosure(affiliateState);
  const activeAffItem = hasActiveAffiliateLink(affiliateState) ? affiliateState.item : null;
  const affiliateLinks = activeAffItem
    ? [
        {
          program: activeAffItem.program,
          productName: activeAffItem.productName.trim(),
          ctaLabel: activeAffItem.ctaLabel.trim() || DEFAULT_CTA_LABEL[activeAffItem.program],
          url: activeAffItem.url.trim(),
        },
      ]
    : [];

  const logBar = $(fromAffiliate ? 'affPublishLogBar' : 'publishLogBar');
  logBar.style.display = 'block';
  logBar.textContent = '자동 발행 엔진 준비 중...';
  $('btnCancelPublish').style.display = 'inline-block';

  const results: PublishResult[] = [];
  try {
    for (const pf of pendingPlatforms) {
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
        affiliateDisclosure,
        affiliateLinks,
      };

      const cmd = pf === 'naver' ? 'publish_naver_post' : 'publish_tistory_post';
      const result = await tauriInvoke<PublishResult>(cmd, { task });
      if (result.success) {
        results.push(result);
        if (!result.manualActionRequired) {
          completedBlogPlatforms.add(`${profile.id}:${pf}:${mode}`);
        }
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
        ? '글 작성 완료 — Chrome 창에서 확인 후 마무리해 주세요'
        : mode === 'draft'
          ? '임시저장 / 비공개 발행 완료'
          : '블로그 자동 발행 완료',
      badgeText: needManual
        ? 'Chrome 창 유지됨 (수동 확인 필요)'
        : `${pendingPlatforms.map((p) => (p === 'naver' ? '네이버 블로그' : '티스토리')).join(' + ')} 처리 완료`,
      badgeKind: needManual ? 'idle' : 'ok',
      desc: summaryText,
      url: firstUrl,
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    const partialNote = results.length
      ? `\n\n[완료된 플랫폼]\n${results.map((r) => `• ${r.platform}: ${r.message}`).join('\n')}\n(재시도 시 이미 완료된 플랫폼은 자동으로 제외됩니다.)`
      : '';
    logBar.textContent = `발행 오류: ${msg}`;
    showPublishResultPopup({
      title: '발행 중 오류 발생',
      badgeText: results.length ? '일부 플랫폼 완료 · 오류 확인 필요' : '오류 확인 필요',
      badgeKind: 'err',
      desc: `${msg}${partialNote}`,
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
    affiliate: affiliateState,
    threads: threadsState,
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
  currentDraftId = '';
  resetAffiliateAndThreadsState();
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
      const view = btn.dataset.view as 'blog' | 'affiliate' | 'reels' | 'settings';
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
    resetAffiliateAndThreadsState();
    renderPhotoThumbs();
    renderRefList();
    renderBlogPreview();
  });

  // 제휴 · 커머스 스튜디오 전용 바인딩
  document.querySelectorAll<HTMLButtonElement>('[data-aff-program]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const prog = btn.dataset.affProgram as AffiliateProgram;
      if (prog) syncAffiliateStateFromUi({ newProgram: prog });
    });
  });
  $('btnLoadDefaultAffLink').addEventListener('click', () => {
    const prof = getActiveProfile();
    const defUrl =
      selectedAffProgram === 'coupang'
        ? (prof.coupangPartnerLink || '').trim()
        : (prof.naverCreatorLink || '').trim();
    if (!defUrl) {
      showToast(
        `${PROGRAM_LABEL[selectedAffProgram]} 기본 링크가 설정에 없습니다. [프로필 · 연동 설정]에서 먼저 입력해 주세요.`
      );
      return;
    }
    $<HTMLInputElement>('affiliateUrlInput').value = defUrl;
    syncAffiliateStateFromUi({ fromUrlInput: true });
    showToast('설정에 저장된 기본 제휴 링크를 불러왔습니다.');
  });
  $('btnCoupangSearch').addEventListener('click', () => handleCoupangSearch('search'));
  $('coupangSearchInput').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      handleCoupangSearch('search');
    }
  });
  $('btnCoupangGoldbox').addEventListener('click', () => handleCoupangSearch('goldbox'));
  $('btnConvertDeeplink').addEventListener('click', handleConvertCoupangDeeplink);
  $('coupangSearchResults').addEventListener('click', (e) => {
    const btn = (e.target as HTMLElement).closest<HTMLButtonElement>('[data-pick-coupang]');
    if (!btn) return;
    const item = lastCoupangSearchItems[Number(btn.dataset.pickCoupang)];
    if (!item) return;
    $<HTMLInputElement>('affiliateUrlInput').value = item.productUrl;
    $<HTMLInputElement>('affiliateProductInput').value = item.productName;
    const priceParts: string[] = [];
    if (item.productPrice > 0) priceParts.push(`${item.productPrice.toLocaleString('ko-KR')}원`);
    if (item.isRocket) priceParts.push('로켓배송');
    else if (item.isFreeShipping) priceParts.push('무료배송');
    $<HTMLInputElement>('affiliatePriceNoteInput').value = priceParts.join(' · ');
    $<HTMLInputElement>('affiliateConfirmCheck').checked = true;
    syncAffiliateStateFromUi({ fromUrlInput: true });
    showToast(`상품 적용 완료: ${item.productName}`);
  });
  $('affiliateUrlInput').addEventListener('input', () => syncAffiliateStateFromUi({ fromUrlInput: true }));
  $('affiliateProductInput').addEventListener('input', () => syncAffiliateStateFromUi());
  $('affiliatePriceNoteInput').addEventListener('input', () => syncAffiliateStateFromUi());
  $('affiliateCtaInput').addEventListener('input', () => syncAffiliateStateFromUi());
  $('affiliateConfirmCheck').addEventListener('change', () => syncAffiliateStateFromUi());
  $<HTMLInputElement>('affPhotoFileInput').addEventListener('change', async (e) => {
    const files = (e.target as HTMLInputElement).files;
    if (!files?.length) return;
    for (const f of Array.from(files)) {
      photos.push(await fileToCompressedPhoto(f));
    }
    (e.target as HTMLInputElement).value = '';
    renderPhotoThumbs();
  });
  $('affPhotoThumbGrid').addEventListener('click', (e) => {
    const btn = (e.target as HTMLElement).closest<HTMLButtonElement>('[data-del-photo]');
    if (!btn) return;
    photos.splice(Number(btn.dataset.delPhoto), 1);
    renderPhotoThumbs();
  });
  $('btnAffClearPhotos').addEventListener('click', () => {
    photos = [];
    renderPhotoThumbs();
  });
  $('btnGenerateAffBlog').addEventListener('click', handleGenerateAffBlog);
  $('btnAffSaveDraft').addEventListener('click', handleSaveDraft);
  $('btnAffReset').addEventListener('click', () => {
    currentStoryboard = null;
    currentDraftId = '';
    photos = [];
    resetAffiliateAndThreadsState();
    renderPhotoThumbs();
    renderBlogPreview();
  });
  document.querySelectorAll<HTMLButtonElement>('[data-aff-preview-mode]').forEach((btn) => {
    btn.addEventListener('click', () => {
      affPreviewMode = (btn.dataset.affPreviewMode as 'visual' | 'mobile' | 'threads') || 'visual';
      document.querySelectorAll('[data-aff-preview-mode]').forEach((b) => b.classList.toggle('is-active', b === btn));
      renderBlogPreview();
    });
  });
  $('btnAffCopyPost').addEventListener('click', handleCopyPost);
  $('btnAffPublishDraft').addEventListener('click', () => handlePublish('draft', true));
  $('btnAffPublishLive').addEventListener('click', () => handlePublish('publish', true));
  syncAffiliateUiFromState();

  $('btnSaveDraft').addEventListener('click', handleSaveDraft);
  $('btnGoReels').addEventListener('click', async () => {
    await initReelsFromCurrentBlog();
    switchView('reels');
  });

  // 미리보기 모드 전환 (블로그 스튜디오)
  document.querySelectorAll<HTMLButtonElement>('[data-preview-mode]').forEach((btn) => {
    btn.addEventListener('click', () => {
      previewMode = (btn.dataset.previewMode as 'visual' | 'mobile') || 'visual';
      document.querySelectorAll('[data-preview-mode]').forEach((b) => b.classList.toggle('is-active', b === btn));
      renderBlogPreview();
    });
  });

  // 복사 & 발행 (블로그 스튜디오)
  $('btnCopyPost').addEventListener('click', handleCopyPost);
  $('btnPublishDraft').addEventListener('click', () => handlePublish('draft', false));
  $('btnPublishLive').addEventListener('click', () => handlePublish('publish', false));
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

      const affSanitized = sanitizeAffiliateDraft(d.affiliate);
      const thrSanitized = sanitizeThreadsDraft(d.threads);
      affiliateState = affSanitized.data;
      threadsState = thrSanitized.data;
      completedBlogPlatforms.clear();
      syncAffiliateUiFromState();

      renderCategoryPills();
      renderPhotoThumbs();
      $('draftsModal').style.display = 'none';
      switchView(hasActiveAffiliateLink(affiliateState) ? 'affiliate' : 'blog');
      renderBlogPreview();

      const warnings: string[] = [];
      if (affSanitized.warning) warnings.push(affSanitized.warning);
      if (thrSanitized.warning) warnings.push(thrSanitized.warning);
      if (d.profileId && d.profileId !== getActiveProfile().id) {
        const savedProf = appState.profiles.find((p) => p.id === d.profileId);
        warnings.push(
          `저장 당시 프로필(${savedProf?.profileName || d.profileId})과 현재 프로필이 다릅니다. 게시 전 계정을 확인해 주세요.`
        );
      }
      showToast(warnings.length ? warnings.join(' ') : '임시저장 원고를 불러왔습니다.');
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
    p.coupangPartnerLink = $<HTMLInputElement>('cfgCoupangPartnerLink').value.trim();
    p.coupangSubId = $<HTMLInputElement>('cfgCoupangSubId').value.trim();
    p.naverCreatorLink = $<HTMLInputElement>('cfgNaverCreatorLink').value.trim();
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

  // Threads 공식 API 설정 (OS 자격 증명 저장소 연동)
  $('btnThreadsSaveToken').addEventListener('click', async () => {
    const token = $<HTMLInputElement>('cfgThreadsToken').value.trim();
    if (!token) {
      showToast('저장할 Threads 액세스 토큰을 입력해 주세요.');
      return;
    }
    try {
      await tauriInvoke('save_threads_token', { profileId: getActiveProfile().id, token });
      $<HTMLInputElement>('cfgThreadsToken').value = '';
      setThreadsStatusUI('idle', '토큰을 OS 자격 증명 저장소에 저장했습니다. [연결 · 한도 확인]을 눌러 주세요.');
      showToast('Threads 토큰을 OS 자격 증명 저장소에 안전하게 저장했습니다.');
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setThreadsStatusUI('err', `저장 오류: ${msg}`);
      showToast(`토큰 저장 오류: ${msg}`);
    }
  });

  $('btnThreadsTest').addEventListener('click', async () => {
    setThreadsStatusUI('idle', 'Threads 계정 및 24시간 발행 한도를 확인 중...');
    try {
      const p = getActiveProfile();
      const res = await tauriInvoke<ThreadsConnectionResult>('test_threads_connection', { profileId: p.id });
      if (res.ok && res.userId) {
        p.threadsUserId = res.userId;
        p.threadsHandle = res.username || '';
        await persistState();
        setThreadsStatusUI('ok', res.message);
        if (activeView === 'affiliate' && affPreviewMode === 'threads') renderBlogPreview();
      } else {
        setThreadsStatusUI('err', res.message);
      }
      showToast(res.message);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setThreadsStatusUI('err', `연결 오류: ${msg}`);
      showToast(`Threads 연결 오류: ${msg}`);
    }
  });

  $('btnThreadsRefresh').addEventListener('click', async () => {
    setThreadsStatusUI('idle', 'Threads 장기 토큰(60일) 갱신 중...');
    try {
      const res = await tauriInvoke<ThreadsRefreshResult>('refresh_threads_token', {
        profileId: getActiveProfile().id,
      });
      setThreadsStatusUI(res.ok ? 'ok' : 'err', res.message);
      showToast(res.message);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setThreadsStatusUI('err', `갱신 오류: ${msg}`);
      showToast(`Threads 토큰 갱신 오류: ${msg}`);
    }
  });

  $('btnThreadsDeleteToken').addEventListener('click', async () => {
    try {
      const p = getActiveProfile();
      await tauriInvoke('delete_threads_token', { profileId: p.id });
      p.threadsUserId = '';
      p.threadsHandle = '';
      await persistState();
      $<HTMLInputElement>('cfgThreadsToken').value = '';
      setThreadsStatusUI('idle', 'Threads 연결을 해제하고 OS 자격 증명 저장소에서 토큰을 삭제했습니다.');
      if (activeView === 'affiliate' && affPreviewMode === 'threads') renderBlogPreview();
      showToast('Threads 연결을 해제했습니다.');
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setThreadsStatusUI('err', `해제 오류: ${msg}`);
      showToast(`Threads 해제 오류: ${msg}`);
    }
  });

  // 쿠팡파트너스 Open API 키 설정 (OS 자격 증명 저장소 연동)
  $('btnCoupangSaveKeys').addEventListener('click', async () => {
    const ak = $<HTMLInputElement>('cfgCoupangAccessKey').value.trim();
    const sk = $<HTMLInputElement>('cfgCoupangSecretKey').value.trim();
    if (!ak || !sk) {
      showToast('Access Key와 Secret Key를 모두 입력해 주세요.');
      return;
    }
    try {
      const p = getActiveProfile();
      p.coupangSubId = $<HTMLInputElement>('cfgCoupangSubId').value.trim();
      await persistState();
      const st = await tauriInvoke<CoupangApiStatus>('save_coupang_api_keys', {
        profileId: p.id,
        accessKey: ak,
        secretKey: sk,
      });
      $<HTMLInputElement>('cfgCoupangAccessKey').value = '';
      $<HTMLInputElement>('cfgCoupangSecretKey').value = '';
      setCoupangApiStatusUI('ok', st.message);
      showToast(st.message);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setCoupangApiStatusUI('err', `저장 오류: ${msg}`);
      showToast(`쿠팡 API 키 저장 오류: ${msg}`);
    }
  });

  $('btnCoupangDeleteKeys').addEventListener('click', async () => {
    try {
      await tauriInvoke('delete_coupang_api_keys', { profileId: getActiveProfile().id });
      $<HTMLInputElement>('cfgCoupangAccessKey').value = '';
      $<HTMLInputElement>('cfgCoupangSecretKey').value = '';
      setCoupangApiStatusUI('idle', 'OS 자격 증명 저장소에서 쿠팡파트너스 API 키를 삭제했습니다.');
      showToast('쿠팡파트너스 API 키를 삭제했습니다.');
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setCoupangApiStatusUI('err', `삭제 오류: ${msg}`);
      showToast(`API 키 삭제 오류: ${msg}`);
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
