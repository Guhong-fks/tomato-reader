export type PaginateChapterOptions = {
  title: string;
  chapterNumber: number;
  text: string;
  viewportWidth: number;
  viewportHeight: number;
  fontSize: number;
  lineHeight: number;
  horizontalPadding: number;
  paragraphGap: number;
  verticalPadding?: number;
};

export type PaginatedLine = {
  text: string;
  paragraphEnd: boolean;
};

export type PaginatedParagraph = {
  text: string;
  paragraphEnd: boolean;
};

export type ChapterPage = {
  pageIndex: number;
  totalPages: number;
  isFirstPage: boolean;
  lines: PaginatedLine[];
  paragraphs: PaginatedParagraph[];
  startCharOffset: number;
  endCharOffset: number;
};

function charWidthRatio(code: number): number {
  if (code === 0x20 || code === 0x09) return 0.34;
  if (code === 0x3000) return 1.06;
  if (code >= 0x2e80 && code <= 0x9fff) return 1.06;
  if (code >= 0xac00 && code <= 0xd7af) return 1.06;
  if (code >= 0xf900 && code <= 0xfaff) return 1.06;
  if (code >= 0xff00 && code <= 0xffef) return 1.06;
  if (code >= 0x2000 && code <= 0x206f) return 0.6;
  if (code === 0x69 || code === 0x6c || code === 0x31 || code === 0x2e || code === 0x2c
    || code === 0x3a || code === 0x3b || code === 0x21 || code === 0x27 || code === 0x7c || code === 0x49) {
    return 0.42;
  }
  if (code >= 0x41 && code <= 0x5a) return 0.72;
  return 0.6;
}

function wrapParagraphToLines(
  paragraph: string,
  usableWidth: number,
  fontSize: number,
): Array<{ text: string; startOffset: number; endOffset: number }> {
  const lines: Array<{ text: string; startOffset: number; endOffset: number }> = [];
  if (!paragraph.length) return lines;
  let lineStart = 0;
  let width = 0;
  let index = 0;

  while (index < paragraph.length) {
    const code = paragraph.charCodeAt(index);
    const isSurrogatePair = code >= 0xd800 && code <= 0xdbff && index + 1 < paragraph.length;
    const step = isSurrogatePair ? 2 : 1;
    const charWidth = (isSurrogatePair ? 1.0 : charWidthRatio(code)) * fontSize;

    if (width > 0 && width + charWidth > usableWidth) {
      lines.push({
        text: paragraph.slice(lineStart, index),
        startOffset: lineStart,
        endOffset: index,
      });
      lineStart = index;
      width = charWidth;
    } else {
      width += charWidth;
    }
    index += step;
  }

  if (lineStart < paragraph.length) {
    lines.push({
      text: paragraph.slice(lineStart),
      startOffset: lineStart,
      endOffset: paragraph.length,
    });
  }
  return lines;
}

function estimateFirstPageHeaderHeight(title: string, usableWidth: number): number {
  const titleFontSize = 24;
  const titleLineHeight = 34;
  const titleLines = Math.max(1, wrapParagraphToLines(title.trim() || '章节', usableWidth, titleFontSize).length);
  // Eyebrow (~22) + title lines + marginBottom (16) + divider (3 + 22)
  return 22 + titleLines * titleLineHeight + 16 + 25;
}

function groupLinesIntoParagraphs(lines: readonly PaginatedLine[]): PaginatedParagraph[] {
  const paragraphs: PaginatedParagraph[] = [];
  let buffer = '';
  for (const line of lines) {
    buffer += line.text;
    if (line.paragraphEnd) {
      paragraphs.push({ text: buffer, paragraphEnd: true });
      buffer = '';
    }
  }
  if (buffer) {
    paragraphs.push({ text: buffer, paragraphEnd: false });
  }
  return paragraphs;
}

/**
 * Splits a plain-text chapter into discrete screen-fitted pages for tap page-turn mode.
 */
export function paginateChapterText(options: PaginateChapterOptions): ChapterPage[] {
  const {
    title,
    text,
    viewportWidth,
    viewportHeight,
    fontSize,
    lineHeight,
    horizontalPadding,
    paragraphGap,
    verticalPadding = 48,
  } = options;

  const safeLineHeight = Math.max(16, Math.round(lineHeight));
  const safeFontSize = Math.max(12, fontSize);
  const usableWidth = Math.max(safeFontSize * 6, (Math.max(240, viewportWidth) - horizontalPadding * 2) * 0.92);
  const pageContentHeight = Math.max(safeLineHeight * 3, Math.max(240, viewportHeight) - verticalPadding);
  const firstPageHeaderHeight = estimateFirstPageHeaderHeight(title, usableWidth);

  const pages: Array<Omit<ChapterPage, 'totalPages'>> = [];
  let currentLines: PaginatedLine[] = [];
  let isFirstPage = true;
  let usedHeight = Math.min(pageContentHeight - safeLineHeight * 2, firstPageHeaderHeight);
  let pageStartOffset = 0;
  let pageEndOffset = 0;

  const flushPage = () => {
    pages.push({
      pageIndex: pages.length,
      isFirstPage,
      lines: currentLines,
      paragraphs: groupLinesIntoParagraphs(currentLines),
      startCharOffset: pageStartOffset,
      endCharOffset: pageEndOffset,
    });
    currentLines = [];
    isFirstPage = false;
    usedHeight = 0;
  };

  const normalized = text.replace(/\r\n?/g, '\n');
  const paragraphRegex = /[^\n]+(?:\n(?!\n)[^\n]+)*/g;
  let match: RegExpExecArray | null;

  while ((match = paragraphRegex.exec(normalized)) !== null) {
    const rawParagraph = match[0].replace(/\n+/g, ' ').trim();
    if (!rawParagraph) continue;
    const baseOffset = match.index;
    const wrapped = wrapParagraphToLines(rawParagraph, usableWidth, safeFontSize);

    for (let i = 0; i < wrapped.length; i += 1) {
      const line = wrapped[i];
      const isLastLineOfParagraph = i === wrapped.length - 1;
      if (usedHeight + safeLineHeight > pageContentHeight && (currentLines.length > 0 || isFirstPage)) {
        flushPage();
        pageStartOffset = baseOffset + line.startOffset;
      }
      if (currentLines.length === 0) {
        pageStartOffset = baseOffset + line.startOffset;
      }
      currentLines.push({ text: line.text, paragraphEnd: isLastLineOfParagraph });
      pageEndOffset = baseOffset + line.endOffset;
      usedHeight += safeLineHeight;
      if (isLastLineOfParagraph) {
        usedHeight += paragraphGap;
      }
    }
  }

  if (currentLines.length > 0 || pages.length === 0) {
    flushPage();
  }

  const totalPages = pages.length;
  return pages.map((page) => ({ ...page, totalPages }));
}

export function clampPageIndex(pageIndex: number, totalPages: number): number {
  return Math.max(0, Math.min(Math.max(1, totalPages) - 1, Math.floor(pageIndex)));
}
