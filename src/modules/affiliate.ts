import type {
  AffiliateDraftData,
  AffiliateItem,
  AffiliateProgram,
  Storyboard,
  ThreadsDraftData,
  ThreadsPublishState,
  ThreadsStepStatus,
} from './types';

export const THREADS_MAX_CHARS = 500;

export const DISCLOSURE_TEXT: Record<AffiliateProgram, string> = {
  coupang: '이 포스팅은 쿠팡 파트너스 활동의 일환으로, 이에 따른 일정액의 수수료를 제공받습니다.',
  naver_creator: '이 포스팅은 네이버 쇼핑 커넥트 활동의 일환으로, 판매 발생 시 수수료를 제공받습니다.',
};

export const DEFAULT_MANUAL_DISCLOSURE =
  '이 포스팅은 소정의 원고료 또는 제품 협찬 등 경제적 이해관계가 포함되어 작성되었습니다.';

export const DEFAULT_CTA_LABEL: Record<AffiliateProgram, string> = {
  coupang: '쿠팡에서 상품 확인하기',
  naver_creator: '네이버 쇼핑 커넥트에서 보기',
};

export const PROGRAM_LABEL: Record<AffiliateProgram, string> = {
  coupang: '쿠팡파트너스',
  naver_creator: '네이버 쇼핑 커넥트 · 크리에이터샵',
};

export function createEmptyAffiliateState(): AffiliateDraftData {
  return {
    enabled: false,
    keepDisclosureWithoutLink: false,
    customDisclosureText: '',
    item: null,
  };
}

export function createEmptyThreadsState(): ThreadsDraftData {
  return {
    bodyText: '',
    replyText: '',
    includeReplyLink: true,
    publishState: null,
  };
}

export function createEmptyThreadsPublishState(accountUserId: string): ThreadsPublishState {
  return {
    accountUserId,
    rootStatus: 'idle',
    replyStatus: 'idle',
  };
}

export interface UrlValidationResult {
  valid: boolean;
  rawUrl: string;
  host: string | null;
  suggestedProgram: AffiliateProgram | null;
  error: string | null;
  hint: string | null;
}

function isExactOrSubdomain(host: string, base: string): boolean {
  return host === base || host.endsWith(`.${base}`);
}

/**
 * URL 검증은 파싱 결과로 수행하되, 반환하는 rawUrl은
 * 쿼리 순서와 퍼센트 인코딩을 원본 그대로 보존합니다.
 */
export function validateAffiliateUrl(input: string): UrlValidationResult {
  const rawUrl = input.trim();
  if (!rawUrl) {
    return {
      valid: false,
      rawUrl: '',
      host: null,
      suggestedProgram: null,
      error: '제휴 링크 URL을 입력해 주세요.',
      hint: null,
    };
  }

  if (/[\u0000-\u001F\u007F\r\n\s]/.test(rawUrl)) {
    return {
      valid: false,
      rawUrl,
      host: null,
      suggestedProgram: null,
      error: 'URL에 공백, 줄바꿈 또는 제어문자를 포함할 수 없습니다.',
      hint: null,
    };
  }

  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return {
      valid: false,
      rawUrl,
      host: null,
      suggestedProgram: null,
      error: '올바른 URL 형식이 아닙니다. https://로 시작하는 전체 주소를 입력해 주세요.',
      hint: null,
    };
  }

  if (parsed.protocol !== 'https:') {
    return {
      valid: false,
      rawUrl,
      host: parsed.hostname.toLowerCase() || null,
      suggestedProgram: null,
      error: '보안을 위해 https:// 주소만 허용됩니다.',
      hint: null,
    };
  }

  if (parsed.username || parsed.password) {
    return {
      valid: false,
      rawUrl,
      host: parsed.hostname.toLowerCase() || null,
      suggestedProgram: null,
      error: '사용자 인증 정보(user:pass@)가 포함된 URL은 사용할 수 없습니다.',
      hint: null,
    };
  }

  const host = parsed.hostname.toLowerCase();
  if (!host || !host.includes('.')) {
    return {
      valid: false,
      rawUrl,
      host: null,
      suggestedProgram: null,
      error: '유효한 도메인 호스트가 아닙니다.',
      hint: null,
    };
  }

  let suggestedProgram: AffiliateProgram | null = null;
  let hint: string | null = null;

  if (host === 'link.coupang.com' || host === 'coupa.ng') {
    suggestedProgram = 'coupang';
  } else if (isExactOrSubdomain(host, 'coupang.com')) {
    suggestedProgram = 'coupang';
    hint =
      '일반 쿠팡 상품 주소로 보입니다. 실적 집계를 위해 쿠팡파트너스에서 발급한 전용 링크(link.coupang.com 또는 coupa.ng)인지 확인해 주세요.';
  } else if (host === 'naver.me' || host === 'brandconnect.naver.com') {
    suggestedProgram = 'naver_creator';
    hint = '도메인 힌트만으로는 발급 여부를 확정할 수 없습니다. 네이버 쇼핑 커넥트에서 직접 발급한 링크인지 확인해 주세요.';
  } else if (
    host === 'smartstore.naver.com' ||
    host === 'brand.naver.com' ||
    isExactOrSubdomain(host, 'shopping.naver.com')
  ) {
    suggestedProgram = 'naver_creator';
    hint =
      '일반 네이버 스토어 주소는 실적이 집계되지 않습니다. 쇼핑 커넥트에서 발급한 전용 단축 링크(naver.me)를 사용해 주세요.';
  } else {
    hint =
      '쿠팡파트너스 또는 네이버 쇼핑 커넥트 대표 도메인이 아닙니다. 해당 프로그램에서 정식 발급한 제휴 링크인지 직접 확인해 주세요.';
  }

  return {
    valid: true,
    rawUrl,
    host,
    suggestedProgram,
    error: null,
    hint,
  };
}

export function isValidAffiliateItem(item: AffiliateItem | null | undefined): item is AffiliateItem {
  if (!item) return false;
  if (item.program !== 'coupang' && item.program !== 'naver_creator') return false;
  if (!item.productName.trim()) return false;
  if (!item.programConfirmed) return false;
  return validateAffiliateUrl(item.url).valid;
}

export function hasActiveAffiliateLink(aff: AffiliateDraftData): boolean {
  return aff.enabled && Boolean(aff.item && aff.item.url.trim());
}

export function getEffectiveDisclosure(aff: AffiliateDraftData): string | null {
  if (aff.enabled && aff.item && aff.item.url.trim()) {
    return DISCLOSURE_TEXT[aff.item.program];
  }
  if (aff.keepDisclosureWithoutLink) {
    return aff.customDisclosureText?.trim() || DEFAULT_MANUAL_DISCLOSURE;
  }
  return null;
}

export function requiresAffiliatePublishGuard(aff: AffiliateDraftData): boolean {
  return hasActiveAffiliateLink(aff) || aff.keepDisclosureWithoutLink;
}

export function sanitizeAffiliateDraft(raw: unknown): { data: AffiliateDraftData; warning: string | null } {
  if (raw == null) {
    return { data: createEmptyAffiliateState(), warning: null };
  }
  if (typeof raw !== 'object' || Array.isArray(raw)) {
    return {
      data: createEmptyAffiliateState(),
      warning: '저장된 제휴 링크 데이터 형식이 손상되어 초기화했습니다.',
    };
  }
  const obj = raw as Record<string, unknown>;
  const enabled = Boolean(obj.enabled);
  const keepDisclosureWithoutLink = Boolean(obj.keepDisclosureWithoutLink);
  const customDisclosureText = typeof obj.customDisclosureText === 'string' ? obj.customDisclosureText : '';

  let item: AffiliateItem | null = null;
  let warning: string | null = null;

  if (obj.item != null) {
    if (typeof obj.item !== 'object' || Array.isArray(obj.item)) {
      warning = '저장된 제휴 상품 정보가 손상되어 비웠습니다.';
    } else {
      const it = obj.item as Record<string, unknown>;
      const prog = it.program;
      if (prog !== 'coupang' && prog !== 'naver_creator') {
        warning = '지원하지 않는 제휴 프로그램 값이 감지되어 제휴 항목을 초기화했습니다.';
      } else {
        item = {
          program: prog,
          url: typeof it.url === 'string' ? it.url : '',
          productName: typeof it.productName === 'string' ? it.productName : '',
          priceNote: typeof it.priceNote === 'string' ? it.priceNote : '',
          ctaLabel: typeof it.ctaLabel === 'string' ? it.ctaLabel : DEFAULT_CTA_LABEL[prog],
          programConfirmed: Boolean(it.programConfirmed),
        };
      }
    }
  }

  return {
    data: {
      enabled: enabled && item !== null,
      keepDisclosureWithoutLink,
      customDisclosureText,
      item,
    },
    warning,
  };
}

const VALID_STEP_STATUS: ThreadsStepStatus[] = ['idle', 'pending', 'published', 'unknown', 'failed'];

function parseStepStatus(val: unknown): ThreadsStepStatus {
  return typeof val === 'string' && (VALID_STEP_STATUS as string[]).includes(val)
    ? (val as ThreadsStepStatus)
    : 'idle';
}

export function sanitizeThreadsDraft(raw: unknown): { data: ThreadsDraftData; warning: string | null } {
  if (raw == null) {
    return { data: createEmptyThreadsState(), warning: null };
  }
  if (typeof raw !== 'object' || Array.isArray(raw)) {
    return {
      data: createEmptyThreadsState(),
      warning: '저장된 스레드 초안 데이터 형식이 손상되어 초기화했습니다.',
    };
  }
  const obj = raw as Record<string, unknown>;
  let publishState: ThreadsPublishState | null = null;
  if (obj.publishState && typeof obj.publishState === 'object' && !Array.isArray(obj.publishState)) {
    const ps = obj.publishState as Record<string, unknown>;
    if (typeof ps.accountUserId === 'string' && ps.accountUserId.trim()) {
      publishState = {
        accountUserId: ps.accountUserId.trim(),
        rootCreationId: typeof ps.rootCreationId === 'string' ? ps.rootCreationId : undefined,
        rootPostId: typeof ps.rootPostId === 'string' ? ps.rootPostId : undefined,
        rootStatus: parseStepStatus(ps.rootStatus),
        replyCreationId: typeof ps.replyCreationId === 'string' ? ps.replyCreationId : undefined,
        replyPostId: typeof ps.replyPostId === 'string' ? ps.replyPostId : undefined,
        replyStatus: parseStepStatus(ps.replyStatus),
        lastError: typeof ps.lastError === 'string' ? ps.lastError : undefined,
        updatedAt: typeof ps.updatedAt === 'string' ? ps.updatedAt : undefined,
      };
    }
  }
  return {
    data: {
      bodyText: typeof obj.bodyText === 'string' ? obj.bodyText : '',
      replyText: typeof obj.replyText === 'string' ? obj.replyText : '',
      includeReplyLink: typeof obj.includeReplyLink === 'boolean' ? obj.includeReplyLink : true,
      publishState,
    },
    warning: null,
  };
}

/**
 * Meta Threads 500자 제한 계산:
 * 일반 문자는 1자로 계산하고, 이모지(Extended_Pictographic 등)는 Meta 명세에 맞춰
 * UTF-8 바이트 수로 보수적으로 집계합니다.
 */
const textEncoder = new TextEncoder();
const EMOJI_RE = /\p{Extended_Pictographic}/u;

export function countThreadsChars(text: string): number {
  let count = 0;
  for (const ch of text) {
    if (EMOJI_RE.test(ch)) {
      count += textEncoder.encode(ch).length;
    } else {
      count += 1;
    }
  }
  return count;
}

export function buildBlogCopyText(opts: {
  storyboard: Storyboard;
  affiliate: AffiliateDraftData;
  socialLinks: { label: string; url: string }[];
}): string {
  const { storyboard: sb, affiliate, socialLinks } = opts;
  const disclosure = getEffectiveDisclosure(affiliate);
  const activeItem = hasActiveAffiliateLink(affiliate) ? affiliate.item : null;

  const lines: string[] = [sb.title, ''];

  if (disclosure) {
    lines.push(disclosure, '');
  }

  lines.push(...(sb.intro_paragraphs || []), '');

  if (sb.spec_summary?.length) {
    lines.push('▶ 핵심 요약', ...sb.spec_summary.map((s) => `• ${s}`), '');
  }

  lines.push(...(sb.sections || []).flatMap((s) => [s.subtitle, ...(s.paragraphs || []), '']));

  if (sb.qa_list?.length) {
    lines.push('▶ Q&A', ...sb.qa_list.flatMap((q) => [`Q. ${q.question}`, `A. ${q.answer}`, '']));
  }

  lines.push(...(sb.closing_paragraphs || []));

  if (activeItem) {
    const label = activeItem.ctaLabel.trim() || DEFAULT_CTA_LABEL[activeItem.program];
    const prod = activeItem.productName.trim();
    lines.push(
      '',
      '▶ 추천 상품 바로가기',
      prod ? `• ${prod} — ${label}` : `• ${label}`,
      activeItem.url.trim()
    );
  }

  if (socialLinks.length) {
    lines.push('', '▶ 공식 채널 바로가기', ...socialLinks.map((s) => `• ${s.label}: ${s.url}`));
  }

  if (sb.hashtags?.length) {
    lines.push('', sb.hashtags.map((t) => `#${t.replace(/^#/, '')}`).join(' '));
  }

  return lines.join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

export function buildThreadsFinalBody(threads: ThreadsDraftData, affiliate: AffiliateDraftData): string {
  const disclosure = getEffectiveDisclosure(affiliate);
  const body = threads.bodyText.trim();
  const parts: string[] = [];
  if (disclosure) parts.push(disclosure);
  if (body) parts.push(body);
  return parts.join('\n\n');
}

export function buildThreadsFinalReply(threads: ThreadsDraftData, affiliate: AffiliateDraftData): string {
  const disclosure = getEffectiveDisclosure(affiliate);
  const activeItem = hasActiveAffiliateLink(affiliate) ? affiliate.item : null;
  const replyNote = threads.replyText.trim();
  const parts: string[] = [];

  // 링크가 포함된 답글은 단독 노출/공유에 대비해 고지 문구를 반복
  if (threads.includeReplyLink && activeItem && disclosure) {
    parts.push(disclosure);
  }

  if (replyNote) {
    parts.push(replyNote);
  }

  if (threads.includeReplyLink && activeItem) {
    const label = activeItem.ctaLabel.trim() || DEFAULT_CTA_LABEL[activeItem.program];
    const prod = activeItem.productName.trim();
    const header = prod ? `${prod} (${label})` : label;
    parts.push(`${header}\n${activeItem.url.trim()}`);
  }

  return parts.join('\n\n');
}

/**
 * AI가 근거 없는 가격·효능·체험을 지어내지 않도록
 * 기존 생성된 Storyboard 텍스트에서만 결정론적으로 스레드 초안을 채웁니다.
 */
export function seedThreadsDraftFromStoryboard(
  sb: Storyboard,
  affiliate: AffiliateDraftData
): ThreadsDraftData {
  const bullets = (sb.spec_summary || []).slice(0, 2).map((s) => `• ${s}`);
  const intro = (sb.intro_paragraphs || [])[0] || '';
  const bodyParts = [sb.title, intro, ...bullets].filter(Boolean);

  let bodyText = bodyParts.join('\n\n');
  const disclosure = getEffectiveDisclosure(affiliate);
  const overhead = disclosure ? countThreadsChars(`${disclosure}\n\n`) : 0;
  const budget = Math.max(80, THREADS_MAX_CHARS - overhead - 20);
  if (countThreadsChars(bodyText) > budget) {
    let trimmed = '';
    for (const ch of bodyText) {
      if (countThreadsChars(`${trimmed}${ch}…`) > budget) break;
      trimmed += ch;
    }
    bodyText = `${trimmed.trim()}…`;
  }

  const activeItem = hasActiveAffiliateLink(affiliate) ? affiliate.item : null;
  const replyText = activeItem
    ? '자세한 구성과 옵션은 아래 링크에서 확인해 보세요.'
    : '더 자세한 내용은 블로그 본문에서 확인해 보세요.';

  return {
    bodyText,
    replyText,
    includeReplyLink: Boolean(activeItem),
  };
}
