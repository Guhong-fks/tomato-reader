import { Directory, File, FileMode, Paths, type FileHandle } from 'expo-file-system';
import { strFromU8 } from 'fflate';
import { withBookFileRead } from './bookFileLock';
import { createTxtMarkerScanner, TXT_EXPORT_HEADER, TXT_SCAN_CHUNK_BYTES } from './txtMetadata';

import {
  buildEpubReaderIndex,
  MAX_EPUB_CHAPTER_IMAGES,
  MAX_EPUB_IMAGE_BYTES,
  readEpubReaderChapter,
  type Chapter,
  type EpubChapterLocator,
} from './epub';
import type { Book, Progress } from './libraryRepository';

type TextLocator = { kind: 'text'; start: number; end: number } | { kind: 'stream'; start: number; end: number };
type ChapterLocator = TextLocator | ({ kind: 'epub' } & EpubChapterLocator);
type IndexedChapter = { title: string; locator: ChapterLocator };
type TextEpubFormat = 'txt' | 'epub';
type CachedBookIndex = {
  version: 2 | 6;
  format: TextEpubFormat;
  title: string;
  fileSize: number;
  lastModified: number | null;
  chapters: IndexedChapter[];
};

export type BookReaderSession = {
  title: string;
  chapters: Array<{ title: string }>;
  loadChapter(index: number, textOffset?: number): Promise<BookReaderChapter>;
  restoreProgress?(progress: Progress): Progress;
  toStoredProgress?(progress: Progress): Progress;
  prefetchNextChapter?(index: number): void;
  loadNextTextWindow?(index: number, offset: number): Promise<ReaderTextWindow>;
};

export type ReaderTextWindow = {
  text: string;
  startOffset: number;
  textOffset: number;
  crlfOffsets: number[];
  nextOffset: number;
  done: boolean;
};
export type BookReaderChapter = Chapter & {
  startTextOffset?: number;
  textOffset?: number;
  crlfOffsets?: number[];
  nextTextOffset?: number;
  textDone?: boolean;
};

export type BookSearchHit = {
  id: string;
  chapterIndex: number;
  chapterTitle: string;
  snippet: string;
  textOffset: number;
};

const DEFAULT_MAX_SEARCH_HITS = 60;
const MAX_STREAM_WINDOWS_PER_CHAPTER = 200;

function extractSearchSnippet(text: string, matchIndex: number, queryLength: number): string {
  const start = Math.max(0, matchIndex - 24);
  const end = Math.min(text.length, matchIndex + queryLength + 42);
  const prefix = start > 0 ? '…' : '';
  const suffix = end < text.length ? '…' : '';
  return `${prefix}${text.slice(start, end).replace(/\s+/g, ' ').trim()}${suffix}`;
}

/**
 * Scans a local BookReaderSession sequentially for keyword matches.
 * Yields periodically and honors AbortSignal so large TXT files stay responsive.
 */
export async function searchBookChapters(
  session: BookReaderSession,
  rawQuery: string,
  options: {
    signal?: AbortSignal;
    maxHits?: number;
    onProgress?(checked: number, total: number): void;
  } = {},
): Promise<BookSearchHit[]> {
  const query = rawQuery.trim();
  if (!query) return [];
  const lowerQuery = query.toLocaleLowerCase();
  const maxHits = Math.max(1, options.maxHits ?? DEFAULT_MAX_SEARCH_HITS);
  const hits: BookSearchHit[] = [];
  const total = session.chapters.length;

  const scanChunk = (chapterIndex: number, chapterTitle: string, text: string, baseOffset: number) => {
    const lowerText = text.toLocaleLowerCase();
    let searchFrom = 0;
    while (hits.length < maxHits) {
      const found = lowerText.indexOf(lowerQuery, searchFrom);
      if (found < 0) break;
      hits.push({
        id: `${chapterIndex}:${baseOffset}:${found}`,
        chapterIndex,
        chapterTitle,
        snippet: extractSearchSnippet(text, found, query.length),
        textOffset: baseOffset,
      });
      searchFrom = found + Math.max(1, lowerQuery.length);
    }
  };

  for (let chapterIndex = 0; chapterIndex < total; chapterIndex += 1) {
    if (options.signal?.aborted || hits.length >= maxHits) break;
    const chapterTitle = session.chapters[chapterIndex].title;
    const loaded = await session.loadChapter(chapterIndex);
    if (options.signal?.aborted) break;
    scanChunk(chapterIndex, loaded.title || chapterTitle, loaded.text, loaded.startTextOffset ?? 0);

    if (session.loadNextTextWindow && !loaded.textDone && loaded.nextTextOffset !== undefined) {
      let nextOffset = loaded.nextTextOffset;
      let done = false;
      let windows = 0;
      while (!done && windows < MAX_STREAM_WINDOWS_PER_CHAPTER && hits.length < maxHits && !options.signal?.aborted) {
        const win = await session.loadNextTextWindow(chapterIndex, nextOffset);
        if (options.signal?.aborted) break;
        scanChunk(chapterIndex, loaded.title || chapterTitle, win.text, win.startOffset);
        done = win.done || win.nextOffset <= nextOffset;
        nextOffset = win.nextOffset;
        windows += 1;
        if (windows % 4 === 0) {
          await new Promise((resolve) => setTimeout(resolve, 0));
        }
      }
    }
    options.onProgress?.(chapterIndex + 1, total);
    if (chapterIndex % 3 === 2) {
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
  }
  return hits;
}

const INDEX_VERSION = { txt: 2, epub: 6 } as const;
const STREAM_WINDOW_BYTES = 128 * 1024;
const STREAM_LOOKAHEAD_BYTES = 16 * 1024;

export async function openBookReader(book: Book): Promise<BookReaderSession> {
  if (book.format === 'pdf') {
    throw new Error('PDF 书籍请使用逐页阅读器打开');
  }
  const format: TextEpubFormat = book.format;
  return withBookFileRead(book.id, async () => {
    const file = new File(book.uri);
    if (!file.exists) throw new Error('本地书籍文件不存在，请重新导入');

    const index = await getOrBuildIndex(book, format, file);
    return sessionForIndex(book.id, file, index);
  });
}

export function deleteBookReaderIndex(bookId: string): void {
  if (!/^[a-z0-9_-]{1,128}$/i.test(bookId)) return;
  try {
    const directory = new Directory(Paths.cache, 'book-indexes');
    if (!directory.exists) return;
    const cached = new File(directory, `${bookId}.json`);
    if (cached.exists) cached.delete();
  } catch { /* The disposable cache may already be unavailable. */ }
}

async function getOrBuildIndex(book: Book, format: TextEpubFormat, file: File): Promise<CachedBookIndex> {
  const currentSize = file.size;
  const currentModified = file.lastModified;
  if (!/^[a-z0-9_-]{1,128}$/i.test(book.id)) throw new Error('本地书籍 ID 无效');
  let cached: File | undefined;
  try { cached = indexFile(book.id); } catch { /* Rebuild without a disposable cache. */ }
  if (cached?.exists) {
    try {
      const parsed: unknown = JSON.parse(await cached.text());
      if (validIndex(parsed, format, currentSize, currentModified)) return parsed;
    } catch {
      // Rebuild disposable index data after corruption or an interrupted write.
    }
    try { cached.delete(); } catch { /* A failed cache cleanup must not prevent a rebuild. */ }
  }

  let title = stripExtension(book.title);
  let chapters: IndexedChapter[];
  if (format === 'txt') chapters = buildTextIndex(file, book.title);
  else {
    const epubIndex = await buildEpubReaderIndex(file, `${book.title}.epub`);
    title = epubIndex.title;
    chapters = epubIndex.chapters.map((chapter) => ({ title: chapter.title, locator: { kind: 'epub' as const, ...chapter } }));
  }
  if (!chapters.length) throw new Error('文件中没有可阅读的章节');
  const index: CachedBookIndex = {
    version: INDEX_VERSION[format], format, title, fileSize: currentSize,
    lastModified: currentModified, chapters,
  };
  if (cached) {
    try { saveIndex(cached, index); } catch { /* The index is disposable; reading can proceed without it. */ }
  }
  return index;
}

function sessionForIndex(bookId: string, file: File, index: CachedBookIndex): BookReaderSession {
  const session: BookReaderSession = {
    title: index.title,
    chapters: index.chapters.map(({ title }) => ({ title })),
    loadChapter: async (chapterIndex, textOffset = 0) => withBookFileRead(bookId, async () => {
      const chapter = index.chapters[chapterIndex];
      if (!chapter) throw new Error('章节索引无效');
      if (chapter.locator.kind === 'epub') {
        return readEpubReaderChapter(file, chapter.locator, chapterIndex);
      }
      if (chapter.locator.kind === 'stream') {
        if (!Number.isSafeInteger(textOffset) || textOffset < chapter.locator.start || textOffset > chapter.locator.end) {
          throw new Error('TXT 阅读进度无效');
        }
        const window = readTextWindow(file, chapter.locator, textOffset);
        if (window.done && !window.text.trim()) throw new Error('TXT 正文章节为空');
        return { title: chapter.title, ...window, startTextOffset: window.startOffset, nextTextOffset: window.nextOffset, textDone: window.done };
      }
      return readTextChapter(file, chapter.title, chapter.locator);
    }),
  };
  if (index.format === 'epub') {
    const sourceIndexes = index.chapters.map(({ locator }) => (locator as EpubChapterLocator).sourceIndex);
    session.restoreProgress = (progress) => {
      const next = sourceIndexes.findIndex((sourceIndex) => sourceIndex >= progress.chapterIndex);
      const chapterIndex = next < 0 ? sourceIndexes.length - 1 : next;
      return sourceIndexes[chapterIndex] === progress.chapterIndex
        ? { ...progress, chapterIndex }
        : { chapterIndex, scrollY: 0, textOffset: 0 };
    };
    session.toStoredProgress = (progress) => ({ ...progress, chapterIndex: sourceIndexes[progress.chapterIndex] });
  }
  if (index.chapters.some(({ locator }) => locator.kind === 'stream')) {
    session.loadNextTextWindow = async (chapterIndex, offset) => withBookFileRead(bookId, () => {
      const chapter = index.chapters[chapterIndex];
      if (!chapter || chapter.locator.kind !== 'stream') throw new Error('TXT 章节索引无效');
      if (!Number.isSafeInteger(offset) || offset < chapter.locator.start || offset > chapter.locator.end) {
        throw new Error('TXT 章节偏移无效');
      }
      return readTextWindow(file, chapter.locator, offset);
    });
  }
  return session;
}

function indexFile(bookId: string): File {
  if (!/^[a-z0-9_-]{1,128}$/i.test(bookId)) throw new Error('本地书籍 ID 无效');
  const directory = new Directory(Paths.cache, 'book-indexes');
  directory.create({ idempotent: true, intermediates: true });
  return new File(directory, `${bookId}.json`);
}

function saveIndex(file: File, value: CachedBookIndex): void {
  const temporary = new File(`${file.uri}.${Date.now().toString(16)}-${Math.random().toString(16).slice(2)}.tmp`);
  try {
    temporary.create({ intermediates: true, overwrite: true });
    temporary.write(JSON.stringify(value));
    temporary.moveSync(file, { overwrite: true });
  } catch (error) {
    try { if (temporary.exists) temporary.delete(); } catch { /* Preserve the original write error. */ }
    throw error;
  }
}

function validIndex(value: unknown, format: TextEpubFormat, fileSize: number, lastModified: number | null): value is CachedBookIndex {
  if (!value || typeof value !== 'object') return false;
  const index = value as Partial<CachedBookIndex>;
  if (index.version !== INDEX_VERSION[format] || index.format !== format || typeof index.title !== 'string'
    || !index.title.trim() || index.fileSize !== fileSize
    || index.lastModified !== lastModified || !Array.isArray(index.chapters) || index.chapters.length === 0) return false;
  let previousSourceIndex = -1;
  return index.chapters.every((chapter) => {
    if (!chapter || typeof chapter.title !== 'string' || !chapter.title.trim() || !chapter.locator
      || typeof chapter.locator !== 'object') return false;
    if (chapter.locator.kind === 'text' || chapter.locator.kind === 'stream') {
      return format === 'txt' && Number.isSafeInteger(chapter.locator.start) && Number.isSafeInteger(chapter.locator.end)
        && chapter.locator.start >= 0 && chapter.locator.start < chapter.locator.end && chapter.locator.end <= fileSize;
    }
    if (format !== 'epub' || chapter.locator.kind !== 'epub') return false;
    const locator = chapter.locator;
    if (!Number.isSafeInteger(locator.sourceIndex) || locator.sourceIndex <= previousSourceIndex) return false;
    previousSourceIndex = locator.sourceIndex;
    return typeof locator.title === 'string' && typeof locator.path === 'string' && isSafeArchivePath(locator.path)
      && validZipLocation(locator, fileSize) && Array.isArray(locator.images) && locator.images.length <= MAX_EPUB_CHAPTER_IMAGES
      && locator.images.every((image) => image && typeof image.name === 'string' && isSafeArchivePath(image.name)
        && validZipLocation(image, fileSize) && image.uncompressedSize <= MAX_EPUB_IMAGE_BYTES && image.compressedSize <= MAX_EPUB_IMAGE_BYTES);
  });
}

function validZipLocation(locator: Omit<EpubChapterLocator['images'][number], 'name'>, fileSize: number) {
  return Number.isSafeInteger(locator.localHeaderOffset) && locator.localHeaderOffset >= 0
    && Number.isSafeInteger(locator.compressedSize) && locator.compressedSize >= 0 && locator.compressedSize <= fileSize
    && Number.isSafeInteger(locator.uncompressedSize) && locator.uncompressedSize >= 0
    && Number.isSafeInteger(locator.crc32) && locator.crc32 >= 0 && locator.crc32 <= 0xffffffff
    && Number.isSafeInteger(locator.flags) && locator.flags >= 0 && locator.flags <= 0xffff
    && (locator.compression === 0 || locator.compression === 8)
    && locator.localHeaderOffset + 30 + locator.compressedSize <= fileSize;
}

function isSafeArchivePath(path: string): boolean {
  return path.length > 0 && !path.startsWith('/') && !path.includes('\\')
    && !path.split('/').some((segment) => !segment || segment === '.' || segment === '..');
}

function buildTextIndex(file: File, title: string): IndexedChapter[] {
  const handle = file.open(FileMode.ReadOnly);
  try {
    const size = file.size;
    if (size <= 0) throw new Error('TXT 文件内容为空');
    const header = strFromU8(readAt(handle, 0, Math.min(size, 256))).replace(/^\uFEFF/, '');
    if (!header.startsWith(TXT_EXPORT_HEADER)) {
      return [{ title: stripExtension(title), locator: { kind: 'stream', start: 0, end: size } }];
    }
    const chapters: IndexedChapter[] = [];
    const scanner = createTxtMarkerScanner((chapter) => {
      if (!chapter.hasBody) throw new Error('TXT 正文章节为空');
      chapters.push({ title: chapter.title, locator: { kind: 'text', start: chapter.bodyStart, end: chapter.end } });
    });
    handle.offset = 0;
    let offset = 0;
    while (offset < size) {
      const chunk = handle.readBytes(Math.min(TXT_SCAN_CHUNK_BYTES, size - offset));
      if (!chunk.length) throw new Error('TXT 文件读取不完整');
      scanner.push(chunk);
      offset += chunk.length;
    }
    if (!scanner.finish()) return [{ title: stripExtension(title), locator: { kind: 'text', start: 0, end: size } }];
    return chapters;
  } finally {
    handle.close();
  }
}

function readTextChapter(file: File, title: string, locator: TextLocator): Chapter {
  const handle = file.open(FileMode.ReadOnly);
  try {
    const length = locator.end - locator.start;
    const bytes = readAt(handle, locator.start, length);
    const text = strFromU8(bytes).replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').trim();
    if (!text) throw new Error('TXT 正文章节为空');
    return { title, text };
  } finally {
    handle.close();
  }
}

function readTextWindow(file: File, locator: Extract<TextLocator, { kind: 'stream' }>, offset: number): ReaderTextWindow {
  if (offset >= locator.end) return { text: '', startOffset: locator.end, textOffset: locator.end, crlfOffsets: [], nextOffset: locator.end, done: true };
  const handle = file.open(FileMode.ReadOnly);
  try {
    let startOffset = offset;
    const startProbe = readAt(handle, startOffset, Math.min(4, locator.end - startOffset));
    while (startOffset < locator.end && (startProbe[startOffset - offset] & 0xc0) === 0x80) startOffset += 1;
    const remaining = locator.end - startOffset;
    if (remaining <= 0) return { text: '', startOffset, textOffset: startOffset, crlfOffsets: [], nextOffset: locator.end, done: true };
    const requested = Math.min(remaining, STREAM_WINDOW_BYTES + STREAM_LOOKAHEAD_BYTES);
    const bytes = readAt(handle, startOffset, requested);
    let length = Math.min(STREAM_WINDOW_BYTES, bytes.length);
    if (bytes.length > length) {
      const newline = bytes.indexOf(10, length);
      if (newline >= 0 && newline < STREAM_WINDOW_BYTES + STREAM_LOOKAHEAD_BYTES) length = newline + 1;
      else length = completeUtf8Boundary(bytes, length);
      if (length < bytes.length && bytes[length - 1] === 13 && bytes[length] === 10) length += 1;
    }
    if (length <= 0) throw new Error('TXT 读取窗口为空');
    const rawText = strFromU8(bytes.subarray(0, length));
    const textWithNormalizedNewlines = rawText.replace(/\r\n?/g, '\n');
    const sourceCrlfOffsets = findCrlfOffsets(rawText);
    let prefixLength = 0;
    if (startOffset === 0) {
      if (textWithNormalizedNewlines.startsWith('\uFEFF')) prefixLength += 1;
      while (prefixLength < textWithNormalizedNewlines.length && /\s/.test(textWithNormalizedNewlines[prefixLength])) prefixLength += 1;
    }
    let text = textWithNormalizedNewlines.slice(prefixLength);
    const crlfOffsets = sourceCrlfOffsets.filter((position) => position >= prefixLength).map((position) => position - prefixLength);
    const textOffset = startOffset + utf8ByteLength(textWithNormalizedNewlines.slice(0, prefixLength))
      + sourceCrlfOffsets.filter((position) => position < prefixLength).length;
    const nextOffset = startOffset + length;
    const done = nextOffset >= locator.end;
    if (done) text = text.trimEnd();
    return { text, startOffset, textOffset, crlfOffsets, nextOffset, done };
  } finally {
    handle.close();
  }
}

function findCrlfOffsets(text: string): number[] {
  const offsets: number[] = [];
  let normalizedIndex = 0;
  for (let index = 0; index < text.length; index += 1) {
    if (text[index] === '\r' && text[index + 1] === '\n') {
      offsets.push(normalizedIndex);
      index += 1;
    }
    normalizedIndex += 1;
  }
  return offsets;
}

function utf8ByteLength(text: string): number {
  let bytes = 0;
  for (let index = 0; index < text.length; index += 1) {
    const value = text.charCodeAt(index);
    if (value >= 0xd800 && value <= 0xdbff && index + 1 < text.length) {
      const next = text.charCodeAt(index + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        bytes += 4;
        index += 1;
        continue;
      }
    }
    bytes += value <= 0x7f ? 1 : value <= 0x7ff ? 2 : 3;
  }
  return bytes;
}

function completeUtf8Boundary(bytes: Uint8Array, requestedLength: number): number {
  let length = Math.min(requestedLength, bytes.length);
  while (length > 0 && (bytes[length] & 0xc0) === 0x80) length -= 1;
  return length;
}

function readAt(handle: FileHandle, offset: number, length: number): Uint8Array {
  if (!Number.isSafeInteger(offset) || !Number.isSafeInteger(length) || offset < 0 || length < 0) {
    throw new Error('TXT 章节偏移无效');
  }
  handle.offset = offset;
  const bytes = handle.readBytes(length);
  if (bytes.length !== length) throw new Error('TXT 文件读取不完整');
  return bytes;
}

function stripExtension(value: string): string {
  return value.replace(/\.[^.]+$/, '');
}
