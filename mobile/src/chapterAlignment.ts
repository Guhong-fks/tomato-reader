import type { DownloadTaskChapter } from './libraryRepository';
import type { RemoteChapter } from './tomatoApi';

export type ChapterAlignmentConfidence = 'title-exact' | 'title-after-anchor' | 'ordinal';

export type ChapterAlignmentResult = {
  startIndex: number;
  endIndex: number;
  confidence: ChapterAlignmentConfidence;
  anchorTitle?: string;
  matchedTitle?: string;
  warning?: string;
};

const CHINESE_DIGITS: Record<string, number> = {
  零: 0, 〇: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9,
};

const CHINESE_UNITS: Record<string, number> = {
  十: 10, 百: 100, 千: 1000, 万: 10000,
};

function parseChineseNumber(value: string): number | undefined {
  if (/^\d+$/.test(value)) {
    const parsed = Number(value);
    return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : undefined;
  }
  let total = 0;
  let section = 0;
  let number = 0;
  let sawToken = false;
  for (const char of value) {
    if (char in CHINESE_DIGITS) {
      number = CHINESE_DIGITS[char];
      sawToken = true;
    } else if (char in CHINESE_UNITS) {
      sawToken = true;
      const unit = CHINESE_UNITS[char];
      if (unit === 10000) {
        section = (section + (number || 1)) * unit;
        total += section;
        section = 0;
      } else {
        section += (number || 1) * unit;
      }
      number = 0;
    } else {
      return undefined;
    }
  }
  if (!sawToken) return undefined;
  const result = total + section + number;
  return Number.isSafeInteger(result) && result > 0 ? result : undefined;
}

/** Normalizes chapter titles for cross-source alignment without mutating stored titles. */
export function normalizeChapterTitle(title: string): string {
  const nfkc = title.normalize('NFKC').trim();
  const withArabicOrdinal = nfkc.replace(
    /^第\s*([零〇一二两三四五六七八九十百千万\d]+)\s*([章回节卷话篇])/u,
    (match, num: string, unit: string) => {
      const parsed = parseChineseNumber(num);
      return parsed !== undefined ? `第${parsed}${unit}` : match;
    },
  );
  return withArabicOrdinal
    .toLocaleLowerCase()
    .replace(/[《》【】\[\]()（）「」『』·.,，。:：;；!！?？\-—_~～'"“”‘’\s]+/gu, '');
}

/** Extracts chapter ordinal (e.g. 第120章 / 第一百二十回 -> 120) when present. */
export function extractChapterOrdinal(title: string): number | undefined {
  const match = /^第\s*([零〇一二两三四五六七八九十百千万\d]+)\s*[章回节卷话篇]/u.exec(title.normalize('NFKC').trim());
  return match ? parseChineseNumber(match[1]) : undefined;
}

function uniqueNormalizedMatch(chapters: readonly RemoteChapter[], targetTitle: string): number {
  const normalizedTarget = normalizeChapterTitle(targetTitle);
  if (!normalizedTarget) return -1;
  let found = -1;
  for (let index = 0; index < chapters.length; index += 1) {
    if (normalizeChapterTitle(chapters[index].title) === normalizedTarget) {
      if (found >= 0) return -1;
      found = index;
    }
  }
  return found;
}

/**
 * Recommends where to resume on a newly chosen source catalog.
 * Priority: exact match of next remaining chapter -> chapter after last completed anchor -> ordinal fallback.
 */
export function alignSourceChapters(params: {
  previousChapters: readonly DownloadTaskChapter[];
  firstChapterNumber: number;
  keptCount: number;
  candidateChapters: readonly RemoteChapter[];
}): ChapterAlignmentResult {
  const { previousChapters, firstChapterNumber, keptCount, candidateChapters } = params;
  if (!candidateChapters.length) {
    throw new Error('新书源目录为空，无法对齐章节');
  }
  const endIndex = candidateChapters.length - 1;
  const safeKept = Math.max(0, Math.min(keptCount, previousChapters.length));
  const nextChapter = previousChapters[safeKept];
  const anchorChapter = safeKept > 0 ? previousChapters[safeKept - 1] : undefined;

  if (nextChapter) {
    const exactIndex = uniqueNormalizedMatch(candidateChapters, nextChapter.title);
    if (exactIndex >= 0) {
      return {
        startIndex: exactIndex,
        endIndex,
        confidence: 'title-exact',
        anchorTitle: anchorChapter?.title,
        matchedTitle: candidateChapters[exactIndex].title,
      };
    }
  }

  if (anchorChapter) {
    const anchorIndex = uniqueNormalizedMatch(candidateChapters, anchorChapter.title);
    if (anchorIndex >= 0 && anchorIndex + 1 < candidateChapters.length) {
      return {
        startIndex: anchorIndex + 1,
        endIndex,
        confidence: 'title-after-anchor',
        anchorTitle: anchorChapter.title,
        matchedTitle: candidateChapters[anchorIndex + 1].title,
      };
    }
  }

  const targetOrdinal = nextChapter ? extractChapterOrdinal(nextChapter.title) : undefined;
  if (targetOrdinal !== undefined) {
    const ordinalIndex = candidateChapters.findIndex((chapter) => extractChapterOrdinal(chapter.title) === targetOrdinal);
    if (ordinalIndex >= 0) {
      return {
        startIndex: ordinalIndex,
        endIndex,
        confidence: 'ordinal',
        anchorTitle: anchorChapter?.title,
        matchedTitle: candidateChapters[ordinalIndex].title,
        warning: '未找到完全一致的章名，已按章号定位，请核对起始章标题是否衔接。',
      };
    }
  }

  const fallbackIndex = Math.max(0, Math.min(endIndex, firstChapterNumber + safeKept - 1));
  return {
    startIndex: fallbackIndex,
    endIndex,
    confidence: 'ordinal',
    anchorTitle: anchorChapter?.title,
    matchedTitle: candidateChapters[fallbackIndex].title,
    warning: '未匹配到相同章名，已按章节顺序估算位置，请手动核对起始章。',
  };
}
