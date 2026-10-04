import { Directory, File, FileMode, Paths, type FileHandle } from 'expo-file-system';
import { strFromU8, strToU8 } from 'fflate';

import {
  buildEpubReaderIndex,
  readEpubReaderChapter,
  type Chapter,
  type EpubChapterLocator,
} from './epub';
import type { Book } from './libraryRepository';

type TextLocator = { kind: 'text'; start: number; end: number } | { kind: 'stream'; start: number; end: number };
type ChapterLocator = TextLocator | ({ kind: 'epub' } & EpubChapterLocator);
type IndexedChapter = { title: string; locator: ChapterLocator };
type CachedBookIndex = {
  version: 2;
  format: Book['format'];
  title: string;
  fileSize: number;
  lastModified: number | null;
  chapters: IndexedChapter[];
};

export type BookReaderSession = {
  title: string;
  chapters: Array<{ title: string }>;
  loadChapter(index: number, textOffset?: number): Promise<BookReaderChapter>;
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

const INDEX_VERSION = 2;
const EXPORT_HEADER = '=== TOMATO_BOOK_EXPORT_V1 ===';
const CHAPTER_MARKER_PREFIX = strToU8('=== TOMATO_CHAPTER: ');
const MAX_CHAPTER_MARKER_BYTES = 8192;
const READ_CHUNK_BYTES = 256 * 1024;
const STREAM_WINDOW_BYTES = 128 * 1024;
const STREAM_LOOKAHEAD_BYTES = 16 * 1024;

export async function openBookReader(book: Book): Promise<BookReaderSession> {
  const file = new File(book.uri);
  if (!file.exists) throw new Error('本地书籍文件不存在，请重新导入');

  if (book.format === 'epub') {
    const index = await getOrBuildIndex(book, file);
    return sessionForIndex(file, index);
  }

  const index = await getOrBuildIndex(book, file);
  return sessionForIndex(file, index);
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

async function getOrBuildIndex(book: Book, file: File): Promise<CachedBookIndex> {
  const currentSize = file.size;
  const currentModified = file.lastModified;
  if (!/^[a-z0-9_-]{1,128}$/i.test(book.id)) throw new Error('本地书籍 ID 无效');
  let cached: File | undefined;
  try { cached = indexFile(book.id); } catch { /* Rebuild without a disposable cache. */ }
  if (cached?.exists) {
    try {
      const parsed: unknown = JSON.parse(await cached.text());
      if (validIndex(parsed, book.format, currentSize, currentModified)) return parsed;
    } catch {
      // Rebuild disposable index data after corruption or an interrupted write.
    }
    try { cached.delete(); } catch { /* A failed cache cleanup must not prevent a rebuild. */ }
  }

  let title = stripExtension(book.title);
  let chapters: IndexedChapter[];
  if (book.format === 'txt') chapters = buildTextIndex(file, book.title);
  else {
    const epubIndex = await buildEpubReaderIndex(file, `${book.title}.epub`);
    title = epubIndex.title;
    chapters = epubIndex.chapters.map((chapter) => ({ title: chapter.title, locator: { kind: 'epub' as const, ...chapter } }));
  }
  if (!chapters.length) throw new Error('文件中没有可阅读的章节');
  const index: CachedBookIndex = {
    version: INDEX_VERSION, format: book.format, title, fileSize: currentSize,
    lastModified: currentModified, chapters,
  };
  if (cached) {
    try { saveIndex(cached, index); } catch { /* The index is disposable; reading can proceed without it. */ }
  }
  return index;
}

function sessionForIndex(file: File, index: CachedBookIndex): BookReaderSession {
  const session: BookReaderSession = {
    title: index.title,
    chapters: index.chapters.map(({ title }) => ({ title })),
    loadChapter: async (chapterIndex, textOffset = 0) => {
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
    },
  };
  if (index.chapters.some(({ locator }) => locator.kind === 'stream')) {
    session.loadNextTextWindow = async (chapterIndex, offset) => {
      const chapter = index.chapters[chapterIndex];
      if (!chapter || chapter.locator.kind !== 'stream') throw new Error('TXT 章节索引无效');
      if (!Number.isSafeInteger(offset) || offset < chapter.locator.start || offset > chapter.locator.end) {
        throw new Error('TXT 章节偏移无效');
      }
      return readTextWindow(file, chapter.locator, offset);
    };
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

function validIndex(value: unknown, format: Book['format'], fileSize: number, lastModified: number | null): value is CachedBookIndex {
  if (!value || typeof value !== 'object') return false;
  const index = value as Partial<CachedBookIndex>;
  if (index.version !== INDEX_VERSION || index.format !== format || typeof index.title !== 'string'
    || !index.title.trim() || index.fileSize !== fileSize
    || index.lastModified !== lastModified || !Array.isArray(index.chapters) || index.chapters.length === 0) return false;
  return index.chapters.every((chapter) => {
    if (!chapter || typeof chapter.title !== 'string' || !chapter.title.trim() || !chapter.locator
      || typeof chapter.locator !== 'object') return false;
    if (chapter.locator.kind === 'text' || chapter.locator.kind === 'stream') {
      return format === 'txt' && Number.isSafeInteger(chapter.locator.start) && Number.isSafeInteger(chapter.locator.end)
        && chapter.locator.start >= 0 && chapter.locator.start < chapter.locator.end && chapter.locator.end <= fileSize;
    }
    if (format !== 'epub' || chapter.locator.kind !== 'epub') return false;
    const locator = chapter.locator;
    return typeof locator.title === 'string' && typeof locator.path === 'string' && isSafeArchivePath(locator.path)
      && Number.isSafeInteger(locator.localHeaderOffset) && locator.localHeaderOffset >= 0
      && Number.isSafeInteger(locator.compressedSize) && locator.compressedSize >= 0 && locator.compressedSize <= fileSize
      && Number.isSafeInteger(locator.uncompressedSize) && locator.uncompressedSize >= 0
      && Number.isSafeInteger(locator.crc32) && locator.crc32 >= 0 && locator.crc32 <= 0xffffffff
      && Number.isSafeInteger(locator.flags) && locator.flags >= 0 && locator.flags <= 0xffff
      && (locator.compression === 0 || locator.compression === 8)
      && locator.localHeaderOffset + 30 + locator.compressedSize <= fileSize;
  });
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
    if (!header.startsWith(EXPORT_HEADER)) {
      return [{ title: stripExtension(title), locator: { kind: 'stream', start: 0, end: size } }];
    }
    const markers = scanChapterMarkers(handle, size);
    if (!markers.length) return [{ title: stripExtension(title), locator: { kind: 'text', start: 0, end: size } }];

    const chapters: IndexedChapter[] = [];
    for (let index = 0; index < markers.length; index += 1) {
      const marker = markers[index];
      const end = markers[index + 1]?.lineStart ?? size;
      if (marker.bodyStart < end) chapters.push({ title: marker.title, locator: { kind: 'text', start: marker.bodyStart, end } });
    }
    if (!chapters.length) throw new Error('TXT 文件中没有可阅读的章节');
    return chapters;
  } finally {
    handle.close();
  }
}

function scanChapterMarkers(handle: FileHandle, fileSize: number): Array<{ title: string; lineStart: number; bodyStart: number }> {
  const result: Array<{ title: string; lineStart: number; bodyStart: number }> = [];
  let lineStart = 0;
  let offset = 0;
  let currentLine: number[] = [];
  let candidate = true;
  let prefixMatched = 0;
  const processLine = (bodyStart: number) => {
    if (candidate && prefixMatched === CHAPTER_MARKER_PREFIX.length) {
      const line = currentLine[currentLine.length - 1] === 13 ? currentLine.slice(0, -1) : currentLine;
      const value = strFromU8(Uint8Array.from(line));
      const match = /^=== TOMATO_CHAPTER: (.+) ===$/.exec(value);
      const title = match?.[1].trim();
      if (title) result.push({ title, lineStart, bodyStart });
    }
    lineStart = bodyStart;
    currentLine = [];
    candidate = true;
    prefixMatched = 0;
  };

  handle.offset = 0;
  while (offset < fileSize) {
    const chunk = handle.readBytes(Math.min(READ_CHUNK_BYTES, fileSize - offset));
    if (!chunk.length) throw new Error('TXT 文件读取不完整');
    for (const byte of chunk) {
      if (byte === 10) {
        processLine(offset + 1);
      } else if (candidate) {
        if (prefixMatched < CHAPTER_MARKER_PREFIX.length) {
          if (byte === CHAPTER_MARKER_PREFIX[prefixMatched]) {
            prefixMatched += 1;
            currentLine.push(byte);
          } else {
            candidate = false;
            currentLine = [];
          }
        } else if (currentLine.length < MAX_CHAPTER_MARKER_BYTES) currentLine.push(byte);
        else { candidate = false; currentLine = []; }
      }
      offset += 1;
    }
  }
  processLine(fileSize);
  return result;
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
