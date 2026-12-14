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
