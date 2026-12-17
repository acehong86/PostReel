import { invoke } from '@tauri-apps/api/core';
import { listen, type UnlistenFn } from '@tauri-apps/api/event';

export type PersonaMode = 'business' | 'reviewer';
export type PublishTarget = 'naver' | 'tistory' | 'both';
export type CardThemeId = 'modern-dark' | 'clean-white' | 'warm-editorial' | 'brand-navy';
export type PhotoLayout = 'stack' | 'collage' | 'slide';

export interface BlogProfile {
  id: string;
  profileName: string;
  personaMode: PersonaMode;
  defaultIndustry: string;
  brandName: string;
  authorName: string;
  roleTitle: string;
  region: string;
  phone: string;
  link: string;
  kakaoLink?: string;
  youtubeLink?: string;
  instagramLink?: string;
  homepageLink?: string;
  ctaText: string;
  cardImageDataUrl: string;
  naverBlogId: string;
  tistoryBlogName: string;
  threadsUserId?: string;
  threadsHandle?: string;
  coupangPartnerLink?: string;
  coupangSubId?: string;
  naverCreatorLink?: string;
  styleGuide: string;
  styleSourceUrl: string;
  cardTheme: CardThemeId;
  aiWatermarkText: string;
}

export interface AppStateData {
  geminiApiKey: string;
  geminiModel: string;
  activeProfileId: string;
  publishTarget: PublishTarget;
  profiles: BlogProfile[];
}

export interface PhotoItem {
  id: string;
  dataUrl: string;
  base64: string;
  mimeType: string;
  name?: string;
  generated?: 'ai' | 'card';
}

export interface RefPage {
  id: string;
  name: string;
  text: string;
  base64: string;
  mimeType: string;
  dataUrl: string;
}

export interface StoryboardSection {
  subtitle: string;
  paragraphs: string[];
  photo_indices: number[];
  photo_layout?: PhotoLayout;
  image_prompt?: string;
}

export interface StoryboardQa {
  question: string;
  answer: string;
}

export interface Storyboard {
  detected_topic?: string;
  photo_notes?: string[];
  title: string;
  intro_paragraphs: string[];
  spec_summary: string[];
  sections: StoryboardSection[];
  qa_list: StoryboardQa[];
  closing_paragraphs: string[];
  hashtags: string[];
}

export interface BlogDraftSummary {
  id: string;
  title: string;
  industry: string;
  category: string;
  profileId: string;
  photoCount: number;
  updatedAt: string;
}

export type AffiliateProgram = 'coupang' | 'naver_creator';

export interface AffiliateItem {
  program: AffiliateProgram;
  url: string;
  productName: string;
  priceNote?: string;
  ctaLabel: string;
  programConfirmed: boolean;
}

export interface AffiliateDraftData {
  enabled: boolean;
  keepDisclosureWithoutLink: boolean;
  customDisclosureText?: string;
  item: AffiliateItem | null;
}

export type ThreadsStepStatus = 'idle' | 'pending' | 'published' | 'unknown' | 'failed';

export interface ThreadsPublishState {
  accountUserId: string;
  rootCreationId?: string;
  rootPostId?: string;
  rootStatus: ThreadsStepStatus;
  replyCreationId?: string;
  replyPostId?: string;
  replyStatus: ThreadsStepStatus;
  lastError?: string;
  updatedAt?: string;
}

export interface ThreadsDraftData {
  bodyText: string;
  replyText: string;
  includeReplyLink: boolean;
  publishState?: ThreadsPublishState | null;
}

export interface ThreadsConnectionResult {
  ok: boolean;
  userId: string | null;
  username: string | null;
  postQuotaUsage: number | null;
  postQuotaTotal: number | null;
  replyQuotaUsage: number | null;
  replyQuotaTotal: number | null;
  message: string;
}

export interface ThreadsContainerCreateResult {
  creationId: string;
}

export interface ThreadsContainerStatusResult {
  creationId: string;
  status: string;
  errorMessage: string | null;
}

export interface ThreadsPublishOutcome {
  status: 'published' | 'unknown' | 'failed';
  postId: string | null;
  recovered: boolean;
  message: string;
  error: string | null;
}

export interface ThreadsRefreshResult {
  ok: boolean;
  expiresInSecs: number | null;
  message: string;
}

export interface CoupangApiStatus {
  configured: boolean;
  accessKeyMasked: string | null;
  message: string;
}

export interface CoupangProductItem {
  productId: number;
  productName: string;
  productPrice: number;
  productImage: string;
  productUrl: string;
  categoryName: string;
  isRocket: boolean;
  isFreeShipping: boolean;
}

export interface CoupangDeeplinkResult {
  originalUrl: string;
  shortenUrl: string;
  landingUrl: string;
}

export interface BlogDraft {
  id: string;
  title: string;
  industry: string;
  category: string;
  topic: string;
  memo: string;
  profileId: string;
  storyboard: Storyboard;
  photos: PhotoItem[];
  affiliate?: AffiliateDraftData;
  threads?: ThreadsDraftData;
  updatedAt: string;
}

export interface StyleSamplePost {
  title: string;
  url: string;
  text: string;
}

export interface StyleSamplesResult {
  blogId: string;
  samples: StyleSamplePost[];
}

export interface RelayPhoto {
  name: string;
  mimeType: string;
  base64: string;
  dataUrl: string;
}

export interface RelayPayload {
  id: string;
  topic: string;
  memo: string;
  industry: string;
  category: string;
  photos: RelayPhoto[];
  receivedAt: string;
}

export interface RelayServerInfo {
  running: boolean;
  url: string;
  qrSvg: string;
}

export interface LoginCheckResult {
  loggedIn: boolean;
  accountId: string | null;
  blogs: string[];
  message: string;
}

export interface PublishResult {
  success: boolean;
  manualActionRequired?: boolean;
  platform: string;
  mode: string;
  postUrl: string | null;
  message: string;
  error: string | null;
}

export function isTauriEnv(): boolean {
  return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
}

export async function tauriInvoke<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  if (!isTauriEnv()) {
    throw new Error(`Tauri 데스크톱 환경에서만 실행할 수 있는 기능입니다 (${cmd}).`);
  }
  return invoke<T>(cmd, args);
}

export async function tauriListen<T>(
  event: string,
  handler: (payload: T) => void
): Promise<UnlistenFn> {
  if (!isTauriEnv()) return () => {};
  return listen<T>(event, (e) => handler(e.payload));
}
