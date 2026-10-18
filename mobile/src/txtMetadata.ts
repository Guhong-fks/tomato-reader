import { FileMode } from 'expo-file-system';
import { DecodeUTF8, strFromU8, strToU8 } from 'fflate';

export const TXT_EXPORT_HEADER = '=== TOMATO_BOOK_EXPORT_V1 ===';
export const TXT_SCAN_CHUNK_BYTES = 256 * 1024;
const MARKER_PREFIX = strToU8('=== TOMATO_CHAPTER: ');
const MAX_MARKER_BYTES = 8192;
export type TxtChapterMarker = { title: string; lineStart: number; bodyStart: number };
export type TxtChapterSpan = TxtChapterMarker & { end: number; hasBody: boolean };

/** Byte offsets stay in the original file; only a possible marker line is retained. */
export function createTxtMarkerScanner(onChapter?: (chapter: TxtChapterSpan) => void) {
  let offset = 0;
  let lineStart = 0;
  let line: number[] = [];
  let candidate = true;
  let pendingCr = false;
  let lineHasBody = false;
  let codePoint = 0;
  let continuation = 0;
  let chapter: TxtChapterMarker | undefined;
  let hasBody = false;
  let count = 0;
  let finished = false;
  const completeChapter = (end: number) => {
    if (chapter) onChapter?.({ ...chapter, end, hasBody });
  };
  const processLine = (bodyStart: number) => {
    const title = candidate ? /^=== TOMATO_CHAPTER: (.+) ===$/.exec(strFromU8(Uint8Array.from(line)))?.[1].trim() : undefined;
    if (title) {
      completeChapter(lineStart);
      chapter = { title, lineStart, bodyStart };
      hasBody = false;
      count += 1;
    } else if (lineHasBody || continuation) hasBody = true;
    lineStart = bodyStart;
    line = [];
    candidate = true;
    lineHasBody = false;
    continuation = 0;
  };
  const inspectBodyByte = (byte: number) => {
    if (lineHasBody) return;
    if (continuation && (byte & 0xc0) === 0x80) {
      codePoint = (codePoint << 6) | (byte & 0x3f);
      continuation -= 1;
      if (!continuation && !/\s/u.test(String.fromCodePoint(codePoint))) lineHasBody = true;
    } else if (byte < 0x80) {
      if (continuation || !/\s/u.test(String.fromCharCode(byte))) lineHasBody = true;
      continuation = 0;
    } else if (!continuation && byte >= 0xc2 && byte <= 0xf4) {
      continuation = byte < 0xe0 ? 1 : byte < 0xf0 ? 2 : 3;
      codePoint = byte & (byte < 0xe0 ? 0x1f : byte < 0xf0 ? 0x0f : 7);
    } else lineHasBody = true;
  };
  return {
    push(bytes: Uint8Array) {
      if (finished) throw new Error('TXT 扫描已结束');
      for (const byte of bytes) {
        if (pendingCr) {
          pendingCr = false;
          if (byte === 10) { offset += 1; processLine(offset); continue; }
          processLine(offset);
        }
        offset += 1;
        if (byte === 13) {
          // The pre-existing scanners include CR (but not LF) in the limit.
          if (line.length === MAX_MARKER_BYTES) { candidate = false; line = []; }
          pendingCr = true;
        }
        else if (byte === 10) processLine(offset);
        else {
          inspectBodyByte(byte);
          if (candidate) {
            if (line.length >= MAX_MARKER_BYTES || (line.length < MARKER_PREFIX.length && byte !== MARKER_PREFIX[line.length])) {
              candidate = false;
              line = [];
            } else line.push(byte);
          }
        }
      }
    },
    finish() {
      if (!finished) {
        if (pendingCr) processLine(offset);
        else if (lineStart < offset) processLine(offset);
        completeChapter(offset);
        finished = true;
      }
      return count;
    },
  };
}

type ReadableTxtFile = { size: number; open(mode: FileMode): { offset: number | null; readBytes(length: number): Uint8Array; close(): void } };

/** Update validation is a full file scan, not a full file allocation or body parse. */
export function scanTxtMetadata(file: ReadableTxtFile, options: { collectTitles: boolean }): { chapterCount: number; chapters: Array<{ title: string }> } {
  const handle = file.open(FileMode.ReadOnly);
  const chapters: Array<{ title: string }> = [];
  try {
    const size = file.size;
    if (size <= 0) throw new Error('TXT 文件内容为空');
    handle.offset = 0;
    // App historically accepts arbitrary leading whitespace; retain only the
    // short header prefix while UTF-8 whitespace may straddle read boundaries.
    let header = '';
    let headerOffset = 0;
    const decoder = new DecodeUTF8((text) => {
      const value = header ? text : text.trimStart();
      header += value.slice(0, TXT_EXPORT_HEADER.length - header.length);
    });
    while (header.length < TXT_EXPORT_HEADER.length && headerOffset < size) {
      const chunk = handle.readBytes(Math.min(size - headerOffset, 256));
      if (!chunk.length) throw new Error('TXT 文件读取不完整');
      headerOffset += chunk.length;
      decoder.push(chunk, headerOffset === size);
      if (!TXT_EXPORT_HEADER.startsWith(header)) break;
    }
    if (header !== TXT_EXPORT_HEADER) throw new Error('此 TXT 不是番茄阅读器下载文件，无法安全追加章节。');
    handle.offset = 0;
    const scanner = createTxtMarkerScanner((chapter) => {
      if (!chapter.hasBody) throw new Error('TXT 正文章节为空，无法安全更新');
      if (options.collectTitles) chapters.push({ title: chapter.title });
    });
    let offset = 0;
    while (offset < size) {
      const chunk = handle.readBytes(Math.min(TXT_SCAN_CHUNK_BYTES, size - offset));
      if (!chunk.length) throw new Error('TXT 文件读取不完整');
      scanner.push(chunk);
      offset += chunk.length;
    }
    const chapterCount = scanner.finish();
    if (!chapterCount) throw new Error('TXT 文件中没有可阅读的章节');
    return { chapterCount, chapters };
  } finally { handle.close(); }
}
