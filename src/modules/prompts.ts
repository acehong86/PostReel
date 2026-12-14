import type { BlogProfile, RefPage } from './types';

export interface IndustryPreset {
  id: string;
  label: string;
  photoStyleEn: string;
  specExamples: string;
  localBias: boolean;
}

export interface CategoryPreset {
  id: string;
  label: string;
  reelPreset: 'moment' | 'checklist' | 'timing';
  keywords: string[];
  roleSummary: string;
  seoFormat: string;
  sections: string[];
}

export const INDUSTRY_PRESETS: IndustryPreset[] = [
  {
    id: 'commerce',
    label: '커머스 · 쇼핑몰',
    photoStyleEn: 'Clean editorial product photography, soft studio natural light, minimal lifestyle table',
    specExamples: '가격/용량, 핵심 소재/성분, 배송/구성품, 추천 대상',
    localBias: false,
  },
  {
    id: 'food',
    label: '맛집 · 카페 · 식품',
    photoStyleEn: 'Appetizing editorial food and cafe photography, warm natural daylight, shallow depth of field',
    specExamples: '대표 메뉴 및 가격, 영업시간/브레이크타임, 위치/주차 여부, 분위기 특징',
    localBias: true,
  },
  {
    id: 'beauty',
    label: '뷰티 · 패션 · 라이프',
    photoStyleEn: 'Minimalist beauty and lifestyle photography, soft diffused daylight, clean pastel textures',
    specExamples: '주요 성분/소재, 사용감/핏, 추천 피부타입/체형, 가격 및 구매처',
    localBias: false,
  },
  {
    id: 'tech',
    label: 'IT · 가전 · 테크',
    photoStyleEn: 'Modern sleek tech desk setup photography, clean studio lighting, crisp minimal aesthetic',
    specExamples: '핵심 스펙(무게/배터리/성능), 실사용 장단점, 호환성, 가격대',
    localBias: false,
  },
  {
    id: 'interior',
    label: '인테리어 · 시공 · 부동산',
    photoStyleEn: 'Architectural interior design photography, natural window light, clean modern living space',
    specExamples: '평형/면적, 시공 범위 및 자재, 공사 기간/예산 포인트, 위치/교통',
    localBias: true,
  },
  {
    id: 'service',
    label: '병의원 · 뷰티샵 · 전문서비스',
    photoStyleEn: 'Clean modern consultation studio and clinic interior photography, calm warm lighting',
    specExamples: '주요 프로그램/시술, 소요 시간, 예약 방법/주차, 대상 및 주의사항',
    localBias: true,
  },
  {
    id: 'travel',
    label: '여행 · 숙박 · 레저',
    photoStyleEn: 'Editorial travel and boutique hotel photography, golden hour natural light, inviting scenery',
    specExamples: '위치/접근성, 체크인·객실 구성, 주변 볼거리, 추천 시즌/예산',
    localBias: true,
  },
  {
    id: 'auto',
    label: '자동차 · 모빌리티',
    photoStyleEn: 'Photorealistic modern showroom and interior cabin ambient lighting photography, crisp detail',
    specExamples: '파워트레인/연비, 핵심 안전·편의 옵션, 트림/프로모션 포인트',
    localBias: true,
  },
  {
    id: 'custom',
    label: '자유 주제 (전품목)',
    photoStyleEn: 'Clean natural lifestyle editorial photography, balanced lighting, realistic textures',
    specExamples: '핵심 특징, 가격/조건, 장단점, 추천 대상',
    localBias: false,
  },
];

export const CATEGORY_PRESETS: CategoryPreset[] = [
  {
    id: 'review',
    label: '실사용 · 체험 후기',
    reelPreset: 'moment',
    keywords: ['후기', '내돈내산', '체험', '언박싱', '출고', '방문', '리뷰', '사용기'],
    roleSummary: '직접 경험하고 사용한 실제 과정과 솔직한 체감 포인트를 생생하게 전달하는 후기 원고',
    seoFormat: '`[핵심 품목/장소명] 솔직 실사용 후기 | [체감 장점·포인트]` (32~45자)',
    sections: [
      '■ 1. 선택하게 된 계기와 첫인상 (패키징·외관·방문 첫 느낌)',
      '■ 2. 디테일 및 구성 자세히 살펴보기 (핵심 사양·구성·분위기)',
      '■ 3. 직접 사용해 본 실제 체감 포인트 (장점과 돋보인 순간)',
      '■ 4. 아쉬웠던 점 및 구매·방문 전 체크사항 (솔직한 팁)',
      '■ 5. 총평 및 이런 분들께 추천합니다 (마무리 요약)',
    ],
  },
  {
    id: 'showcase',
    label: '상품 · 공간 상세 소개',
    reelPreset: 'moment',
    keywords: ['소개', '신상', '전시', '시승', '오픈', '라인업', '디테일', '공간'],
    roleSummary: '상품·서비스·공간의 매력적인 디자인, 핵심 스펙, 활용 가치를 설득력 있게 소개하는 안내 원고',
    seoFormat: '`[브랜드/지역] [상품·공간명] 상세 소개 | [핵심 특징·매력 포인트]` (32~45자)',
    sections: [
      '■ 1. 한눈에 보는 첫인상과 핵심 콘셉트',
      '■ 2. 외관·디자인 디테일 집중 탐구',
      '■ 3. 핵심 기능·구성 및 차별화 포인트',
      '■ 4. 실제 활용도와 추천 사용 시나리오',
      '■ 5. 구매·방문·상담 안내 및 마무리',
    ],
  },
  {
    id: 'promo',
    label: '프로모션 · 이벤트 · 특가',
    reelPreset: 'timing',
    keywords: ['할인', '프로모션', '특가', '이벤트', '세일', '쿠폰', '혜택', '견적'],
    roleSummary: '기간 한정 혜택, 할인 조건, 옵션별 비교와 참여·구매 방법을 명쾌하게 안내하는 프로모션 원고',
    seoFormat: '`[월/기간] [상품·브랜드명] 할인 프로모션 총정리 | [핵심 혜택]` (32~45자)',
    sections: [
      '■ 1. 이번 프로모션 핵심 혜택 한눈에 보기',
      '■ 2. 인기 품목·옵션별 조건 비교',
      '■ 3. 추가 혜택·사은품 및 최대 할인 적용 팁',
      '■ 4. 진행 기간 및 놓치면 안 되는 유의사항',
      '■ 5. 빠른 참여·예약·구매 안내',
    ],
  },
  {
    id: 'guide',
    label: '꿀팁 · 가이드 · 전문정보',
    reelPreset: 'checklist',
    keywords: ['꿀팁', '방법', '가이드', '관리', '추천', '고르는법', '체크리스트', '사용법'],
    roleSummary: '독자가 바로 적용할 수 있는 실용적인 노하우, 선택 기준, 관리 요령을 알기 쉽게 정리한 정보성 원고',
    seoFormat: '`[주제/품목] 실패 없는 선택·활용 가이드 | [핵심 꿀팁 요약]` (32~45자)',
    sections: [
      '■ 1. 많은 분들이 헷갈려 하는 핵심 개념 정리',
      '■ 2. 선택·사용 전 반드시 확인할 체크포인트',
      '■ 3. 실전 활용 노하우 및 단계별 팁',
      '■ 4. 오래 잘 쓰는 관리 요령과 주의사항',
      '■ 5. 핵심 요약 및 추가 문의 안내',
    ],
  },
  {
    id: 'case',
    label: '시공 · 작업 · 서비스 사례',
    reelPreset: 'moment',
    keywords: ['시공', '작업', '수리', '리모델링', '컨설팅', '케어', '인테리어', '사례'],
    roleSummary: '현장 진단부터 작업 과정, 완료 결과(Before/After)까지 전문성과 신뢰감을 보여주는 사례 기록 원고',
    seoFormat: '`[지역] [시공·서비스명] 실제 진행 사례 | [핵심 결과·포인트]` (32~45자)',
    sections: [
      '■ 1. 의뢰 배경 및 사전 현장 점검 내용',
      '■ 2. 맞춤 설계·준비 및 자재/방식 선정 이유',
      '■ 3. 핵심 작업 진행 과정 디테일',
      '■ 4. 완료 후 변화와 마감 검수 결과',
      '■ 5. 사후 관리 및 상담·견적 문의 안내',
    ],
  },
  {
    id: 'compare',
    label: '비교 · 추천 큐레이션',
    reelPreset: 'checklist',
    keywords: ['비교', 'vs', '추천', '베스트', '순위', 'top', '차이'],
    roleSummary: '비슷한 품목이나 옵션을 객관적 기준으로 비교해 독자의 선택을 돕는 큐레이션 원고',
    seoFormat: '`[품목군] BEST 비교 추천 | [선택 기준별 한눈 정리]` (32~45자)',
    sections: [
      '■ 1. 비교 기준과 어떤 분께 필요한 글인지',
      '■ 2. 핵심 후보 A 특징 및 장단점',
      '■ 3. 핵심 후보 B 특징 및 장단점',
      '■ 4. 가성비·성능·상황별 한눈 비교',
      '■ 5. 상황별 최종 추천 결론',
    ],
  },
];

export function getIndustryPreset(id: string): IndustryPreset {
  return INDUSTRY_PRESETS.find((p) => p.id === id) || INDUSTRY_PRESETS[INDUSTRY_PRESETS.length - 1];
}

export function getCategoryPreset(id: string): CategoryPreset {
  return CATEGORY_PRESETS.find((c) => c.id === id) || CATEGORY_PRESETS[0];
}

export function detectCategoryFromText(topic: string, memo: string): string | null {
  const combined = `${topic} ${memo}`.toLowerCase();
  for (const cat of CATEGORY_PRESETS) {
    if (cat.keywords.some((kw) => combined.includes(kw))) {
      return cat.id;
    }
  }
  return null;
}

export interface BuildBlogPromptInput {
  profile: BlogProfile;
  industryId: string;
  customIndustry: string;
  categoryId: string;
  topic: string;
  rawTopic: string;
  memo: string;
  photoCount: number;
  refPages: RefPage[];
}

export function buildBlogPrompt(input: BuildBlogPromptInput): string {
  const { profile, industryId, customIndustry, categoryId, topic, rawTopic, memo, photoCount, refPages } = input;
  const industry = getIndustryPreset(industryId);
  const category = getCategoryPreset(categoryId);
  const noPhotoMode = photoCount === 0;
  const industryLabel = industryId === 'custom' && customIndustry.trim()
    ? customIndustry.trim()
    : industry.label;

  const isBusiness = profile.personaMode === 'business';
  const speakerLabel = [profile.brandName, profile.roleTitle, profile.authorName]
    .filter(Boolean)
    .join(' ')
    .trim() || '작성자';

  const roleGuide = isBusiness
    ? `너는 '${industryLabel}' 분야 전문 운영자(${speakerLabel})의 네이버/티스토리 블로그 전문 작가다. ${category.roleSummary}를 SEO·AEO·GEO 상위 노출에 최적화해 작성해라.`
    : `너는 '${industryLabel}' 분야를 다루는 진정성 있는 블로거(${speakerLabel})다. 과장된 광고 톤을 피하고 실제 경험과 유용한 정보 중심으로 ${category.roleSummary}를 작성해라.`;

  const sampleSections = category.sections.map((subtitle) =>
    noPhotoMode
      ? { subtitle, paragraphs: ['설명 문단1', '설명 문단2'], photo_indices: [], image_prompt: 'One concise English photo description for this section' }
      : { subtitle, paragraphs: ['설명 문단1', '설명 문단2'], photo_indices: [] }
  );

  const photoGuide = noPhotoMode
    ? `이번 원고는 사진 없이 작성합니다.
- 사진을 보고 쓴 것처럼 묘사하지 마세요('사진처럼', '보시는 것처럼' 금지).
- 메모·주제·참고자료에 없는 구체적 사실(가격, 할인율, 실명, 날짜)은 지어내지 마세요.
- 모든 섹션의 photo_indices 는 빈 배열 [] 로 두세요.
- 각 섹션에 "image_prompt"를 영문 한 문장으로 작성하세요. 스타일 기준: "${industry.photoStyleEn}". 글자·로고·워터마크·사람 얼굴이 나오지 않는 자연스러운 분위기/소품/공간 컷으로 묘사하세요.`
    : `[사진과 글 일치 규칙]
1) 업로드된 사진 ${photoCount}장(photo index 0 ~ ${photoCount - 1})을 먼저 확인하고, 각 사진에 실제로 보이는 내용을 "photo_notes" 배열에 index 순서대로 적으세요.
2) 비슷한 장면끼리 묶어 5개 섹션의 "photo_indices"에 0 ~ ${photoCount - 1}을 빠짐없이 한 번씩만 배정하세요(올린 순서가 아닌 사진 내용 기준).
3) 각 섹션의 소제목과 본문은 배정된 사진에 실제로 보이는 내용을 중심으로 작성하세요. 사진에 없는 장면을 본 것처럼 쓰지 마세요.`;

  const refBlock = refPages.length
    ? `\n[참고 자료 반영 — 중요도 2순위]\n첨부된 자료 ${refPages.length}쪽의 수치, 품목명, 구성, 가격, 특징을 원고의 핵심 근거로 반영하세요(자료 이미지는 photo_indices에 넣지 마세요).\n${refPages
        .map((p) => `--- ${p.name} ---\n${p.text ? p.text.slice(0, 3500) : '(이미지 내용 직접 판독)'}`)
        .join('\n')}\n`
    : '';

  const styleBlock = profile.styleGuide.trim()
    ? `\n[절대 규칙: 사용자 문체 그대로 쓰기]\n아래 분석된 작성자 본인의 문체(종결 어미, 호흡, 말투, 이모지 습관)를 제목과 해시태그를 제외한 모든 문장에 최우선 적용하세요. 예시에 등장한 과거 사실은 가져오지 마세요.\n${profile.styleGuide.trim()}\n`
    : '';

  const geoRule = profile.region.trim()
    ? `- GEO(지역 검색 최적화): 대표 지역(${profile.region.trim()})을 첫인사와 본문에 자연스럽게 1~2회 녹여 로컬 검색 노출을 높이세요.`
    : industry.localBias
      ? '- GEO: 메모나 주제에 지역명이 있으면 자연스럽게 반영하고, 없으면 임의로 지역을 지어내지 마세요.'
      : '- GEO: 전국/온라인 대상 콘텐츠이므로 불필요한 지역명을 억지로 넣지 마세요.';

  const topicLine = rawTopic || noPhotoMode
    ? topic
    : `(입력 없음) 사진을 보고 '${industryLabel} / ${category.label}'에 어울리는 핵심 주제를 정해 "detected_topic"에 20자 안팎으로 적으세요.`;

  return `${roleGuide}

[작성자 및 화자 정보]
- 화자 모드: ${isBusiness ? '비즈니스/전문가' : '개인 리뷰어/블로거'}
- 브랜드/상호명: ${profile.brandName || '(미입력)'}
- 작성자 이름/닉네임: ${profile.authorName || '(미입력)'}
- 직함/소개: ${profile.roleTitle || '(미입력)'}
- 대표 지역: ${profile.region || '(미입력)'}
- 연락처: ${profile.phone || '(미입력)'}
- 공식 채널 링크: ${
    [
      profile.kakaoLink ? `카카오톡 상담(${profile.kakaoLink})` : '',
      profile.youtubeLink ? `유튜브(${profile.youtubeLink})` : '',
      profile.instagramLink ? `인스타그램(${profile.instagramLink})` : '',
      profile.homepageLink || profile.link ? `홈페이지/스토어(${profile.homepageLink || profile.link})` : '',
    ]
      .filter(Boolean)
      .join(', ') || '(미입력 — 링크 주소를 지어내지 말 것)'
  }
- 마무리 CTA 희망 문구: ${profile.ctaText || '(자연스럽게 마무리)'}

[절대 규칙 1: 작성자 메모 및 사실 최우선]
"""
${memo || (refPages.length ? '(별도 메모 없음 — 첨부 참고 자료 중심으로 작성)' : '(별도 메모 없음 — 주제와 사진 내용 중심으로 충실히 작성)')}
"""
- 메모에 적힌 실제 사실(품목명, 가격, 옵션, 경험, 장점/단점, 혜택)을 본문 전반에 빠짐없이 녹여내세요.
${refBlock}${styleBlock}
[작성 기본 조건]
- 업종/품목 분야: ${industryLabel}
- 글 유형: ${category.label}
- 핵심 주제: ${topicLine}
- 업로드된 사진 수: ${photoCount}장

[SEO / AEO / GEO 최적화 규칙]
- SEO 제목: ${category.seoFormat} — 핵심 키워드를 앞 15~20자에 배치.
- AEO 핵심 요약(spec_summary): 독자와 AI 검색이 바로 이해할 수 있는 사실 중심 불릿 3~5개 (예: ${industry.specExamples}).
- AEO Q&A(qa_list): 독자가 가장 궁금해할 질문 2~3개를 두괄식 답변으로 작성.
${geoRule}
- 해시태그(hashtags): 검색 유입이 좋은 연관 키워드 10~15개(# 기호 제외).

[사진 및 섹션 구성]
${photoGuide}

[권장 5단 섹션 흐름 (사진 내용과 메모에 맞춰 유연하게 소제목 조정 가능)]
${category.sections.join('\n')}

[반드시 순수 JSON으로만 응답할 것]
{${noPhotoMode ? '' : '\n  "photo_notes": ["photo index 0 설명"],'}${!noPhotoMode && !rawTopic ? '\n  "detected_topic": "사진에서 도출한 주제 한 줄",' : ''}
  "title": "문자열",
  "intro_paragraphs": ["도입 문단1", "도입 문단2"],
  "spec_summary": ["핵심 포인트1", "핵심 포인트2", "핵심 포인트3"],
  "sections": ${JSON.stringify(sampleSections, null, 2)},
  "qa_list": [{ "question": "질문", "answer": "답변" }],
  "closing_paragraphs": ["맺음말1", "맺음말2"],
  "hashtags": ["태그1", "태그2"]
}`;
}

export function buildStyleAnalysisPrompt(samples: { title: string; text: string }[]): string {
  const body = samples
    .map((s, i) => `=== 샘플 ${i + 1}: ${s.title} ===\n${s.text}`)
    .join('\n\n');

  return `아래는 한 블로거가 직접 작성한 최근 블로그 글 ${samples.length}편입니다.
이 사람의 문체를 다른 주제의 새 글에도 그대로 재현할 수 있도록 6~8줄 분량의 한국어 문체 가이드로 요약해 주세요.

반드시 포함할 분석 항목:
1. 인사말 및 맺음말 습관
2. 종결 어미(~해요 / ~습니다 / ~거든요 등)와 존댓말·친근함 정도
3. 문장 길이와 줄바꿈·문단 호흡 패턴
4. 자주 쓰는 연결어, 감탄 표현, 강조 기호나 이모지 사용 여부
5. 독자 호칭 및 설명 방식(경험담 위주 vs 정보 요약 위주)

주의: 샘플 글에 나온 특정 상품명·장소·가격 등 사실 정보는 제외하고 순수 '글쓰기 스타일'만 추출하세요.

${body}`;
}
