import { Inflate, strFromU8, unzipSync } from 'fflate';
import { XMLParser } from 'fast-xml-parser';
import { FileMode, type FileHandle } from 'expo-file-system';

export type BookFormat = 'epub' | 'txt';
export type Chapter = { title: string; text: string };
export type ImportedContent = { title: string; chapters: Chapter[] };
export type EpubChapterLocator = {
  title: string;
  path: string;
  sourceIndex: number;
  localHeaderOffset: number;
  compression: number;
  compressedSize: number;
  uncompressedSize: number;
  crc32: number;
  flags: number;
};
export type EpubReaderIndex = { title: string; chapters: EpubChapterLocator[] };

type RandomAccessFile = { size: number; open(mode?: FileMode): FileHandle };

type ZipEntry = {
  name: string;
  localHeaderOffset: number;
  compression: number;
  compressedSize: number;
  uncompressedSize: number;
  crc32: number;
  flags: number;
};

const ZIP_LOCAL_HEADER = 0x04034b50;
const ZIP_CENTRAL_HEADER = 0x02014b50;
const ZIP_EOCD = 0x06054b50;
const ZIP64_EOCD = 0x06064b50;
const ZIP64_LOCATOR = 0x07064b50;
const MAX_ZIP_DIRECTORY_BYTES = 32 * 1024 * 1024;
const MAX_ZIP_ENTRY_UNCOMPRESSED_BYTES = 32 * 1024 * 1024;
const MAX_ZIP_ENTRY_COMPRESSED_BYTES = 33 * 1024 * 1024;
const MAX_INDEXED_CHAPTER_EXPANSION_BYTES = 256 * 1024 * 1024;
const INFLATE_INPUT_CHUNK_BYTES = 1024;
const crcTable = Uint32Array.from({ length: 256 }, (_, index) => {
  let value = index;
  for (let bit = 0; bit < 8; bit += 1) value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
  return value >>> 0;
});

const parser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: '@_',
  removeNSPrefix: true,
  trimValues: true,
});

export function importBookContent(bytes: Uint8Array, format: BookFormat, fileName: string): ImportedContent {
  if (format === 'txt') {
    const text = strFromU8(bytes).replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').trim();
    if (!text) throw new Error('TXT 文件内容为空');
    const exportHeader = '=== TOMATO_BOOK_EXPORT_V1 ===';
    const exportedText = text.startsWith(exportHeader) ? text.slice(exportHeader.length).trim() : '';
    const chapterMarker = /^=== TOMATO_CHAPTER: (.+) ===$/gm;
    const markers = [...exportedText.matchAll(chapterMarker)];
    if (markers.length > 0) {
      const chapters = markers.map((marker, index) => {
        const start = (marker.index ?? 0) + marker[0].length;
        const end = markers[index + 1]?.index ?? exportedText.length;
        const chapterText = exportedText.slice(start, end).trim();
        return { title: marker[1].trim(), text: chapterText };
      }).filter((chapter) => chapter.text.length > 0);
      if (!chapters.length) throw new Error('TXT 文件中没有可阅读的章节');
      return { title: stripExtension(fileName), chapters };
    }
    return { title: stripExtension(fileName), chapters: [{ title: stripExtension(fileName), text }] };
  }
  return parseEpub(bytes, fileName);
}

function parseEpub(bytes: Uint8Array, fileName: string): ImportedContent {
  let archive: Record<string, Uint8Array>;
  try {
    archive = unzipSync(bytes);
  } catch {
    throw new Error('EPUB 压缩包无法读取');
  }

  const containerBytes = archive['META-INF/container.xml'];
  if (!containerBytes) throw new Error('EPUB 缺少 container.xml');
  const container = record(parser.parse(strFromU8(containerBytes)));
  const rootFile = first(record(record(container.container).rootfiles).rootfile);
  const opfPath = safeZipPath('', String(record(rootFile)['@_full-path'] ?? ''));
  if (!opfPath) throw new Error('EPUB 未声明 OPF 目录');
  const opfBytes = archive[opfPath];
  if (!opfBytes) throw new Error('EPUB 的 OPF 文件不存在');

  const packageNode = record(record(parser.parse(strFromU8(opfBytes))).package);
  const metadata = record(packageNode.metadata);
  const manifestItems = toArray(record(packageNode.manifest).item);
  const spineItems = toArray(record(packageNode.spine).itemref);
  const manifest = new Map<string, string>();
  for (const entry of manifestItems) {
    const item = record(entry);
    const id = String(item['@_id'] ?? '');
    const href = String(item['@_href'] ?? '');
    const mediaType = String(item['@_media-type'] ?? '');
    if (id && href && (mediaType.includes('xhtml') || mediaType.includes('html'))) manifest.set(id, href);
  }

  const opfDirectory = opfPath.includes('/') ? opfPath.slice(0, opfPath.lastIndexOf('/') + 1) : '';
  const chapters: Chapter[] = [];
  for (const entry of spineItems) {
    const href = manifest.get(String(record(entry)['@_idref'] ?? ''));
    if (!href) continue;
    const path = safeZipPath(opfDirectory, href);
    const content = archive[path];
    if (!content) continue;
    const html = strFromU8(content);
    const title = extractTitle(html) || `第 ${chapters.length + 1} 章`;
    const text = extractChapterText(html, title);
    if (!text) continue;
    chapters.push({ title, text });
  }
  if (!chapters.length) throw new Error('EPUB 中没有可阅读的正文章节');
  return { title: textValue(metadata.title) || stripExtension(fileName), chapters };
}

function safeZipPath(base: string, relative: string): string {
  let value = relative.split('#', 1)[0].split('?', 1)[0];
  try { value = decodeURIComponent(value); } catch { /* Keep literal archive path. */ }
  const parts: string[] = [];
  for (const segment of `${base}${value}`.replace(/\\/g, '/').split('/')) {
    if (!segment || segment === '.') continue;
    if (segment === '..') {
      if (!parts.length) throw new Error('EPUB 路径越界');
      parts.pop();
    } else parts.push(segment);
  }
  return parts.join('/');
}

function normalizeZipName(value: string): string {
  const parts: string[] = [];
  for (const segment of value.replace(/\\/g, '/').split('/')) {
    if (!segment || segment === '.') continue;
    if (segment === '..') {
      if (!parts.length) throw new Error('EPUB ZIP 路径越界');
      parts.pop();
    } else parts.push(segment);
  }
  return parts.join('/');
}

function htmlToText(html: string) {
  const plain = html
    .replace(/<head\b[^>]*>[\s\S]*?<\/head>/gi, '')
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '')
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, '')
    .replace(/<(br|\/p|\/div|\/section|\/article|\/h[1-6]|\/li|\/tr)\b[^>]*>/gi, '\n')
    .replace(/<p\b[^>]*>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/[\t\u00a0 ]+/g, ' ');
  return decodeEntities(plain).split('\n').map((line) => line.trim()).filter(Boolean).join('\n\n');
}

function extractTitle(html: string) {
  const value = html.match(/<(?:title|h1|h2)\b[^>]*>([\s\S]*?)<\/(?:title|h1|h2)>/i)?.[1];
  return value ? decodeEntities(value.replace(/<[^>]+>/g, '').trim()) : '';
}

function extractChapterText(html: string, title: string): string {
  const text = htmlToText(html);
  if (text === title) return '';
  return text.startsWith(`${title}\n\n`) ? text.slice(title.length + 2) : text;
}

function decodeEntities(value: string) {
  return value
    .replace(/&#x([\da-f]+);/gi, (_, code: string) => String.fromCodePoint(parseInt(code, 16)))
    .replace(/&#(\d+);/g, (_, code: string) => String.fromCodePoint(Number(code)))
    .replace(/&nbsp;/gi, ' ')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');
}

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' ? value as Record<string, unknown> : {};
}

function toArray<T>(value: T | T[] | undefined): T[] {
  if (value === undefined) return [];
  return Array.isArray(value) ? value : [value];
}

function first<T>(value: T | T[] | undefined): T | undefined {
  return Array.isArray(value) ? value[0] : value;
}

function textValue(value: unknown): string {
  if (typeof value === 'string') return value.trim();
  return String(record(value)['#text'] ?? '').trim();
}

function stripExtension(value: string) {
  return value.replace(/\.[^.]+$/, '');
}

/** Indexes EPUB package metadata and chapter names without retaining every body in memory. */
export async function buildEpubReaderIndex(file: RandomAccessFile, fileName: string): Promise<EpubReaderIndex> {
  const handle = file.open(FileMode.ReadOnly);
  try {
    const entries = readZipDirectory(handle, file.size);
    const byPath = new Map(entries.map((entry) => [entry.name, entry]));
    const containerEntry = byPath.get('META-INF/container.xml');
    if (!containerEntry) throw new Error('EPUB 缺少 container.xml');
    const container = record(parser.parse(strFromU8(readZipEntry(handle, containerEntry))));
    const rootFile = first(record(record(container.container).rootfiles).rootfile);
    const opfPath = safeZipPath('', String(record(rootFile)['@_full-path'] ?? ''));
    if (!opfPath) throw new Error('EPUB 未声明 OPF 目录');
    const opfEntry = byPath.get(opfPath);
    if (!opfEntry) throw new Error('EPUB 的 OPF 文件不存在');

    const packageNode = record(record(parser.parse(strFromU8(readZipEntry(handle, opfEntry)))).package);
    const metadata = record(packageNode.metadata);
    const manifest = new Map<string, string>();
    for (const value of toArray(record(packageNode.manifest).item)) {
      const item = record(value);
      const id = String(item['@_id'] ?? '');
      const href = String(item['@_href'] ?? '');
      const mediaType = String(item['@_media-type'] ?? '');
      if (id && href && (mediaType.includes('xhtml') || mediaType.includes('html'))) manifest.set(id, href);
    }

    const opfDirectory = opfPath.includes('/') ? opfPath.slice(0, opfPath.lastIndexOf('/') + 1) : '';
    const chapters: EpubChapterLocator[] = [];
    let indexedChapterBytes = 0;
    let sourceIndex = 0;
    for (const value of toArray(record(packageNode.spine).itemref)) {
      const href = manifest.get(String(record(value)['@_idref'] ?? ''));
      if (!href) continue;
      const path = safeZipPath(opfDirectory, href);
      const entry = byPath.get(path);
      if (!entry) continue;
      indexedChapterBytes += entry.uncompressedSize;
      if (indexedChapterBytes > MAX_INDEXED_CHAPTER_EXPANSION_BYTES) throw new Error('EPUB 正文总大小超出支持范围');
      const html = strFromU8(readZipEntry(handle, entry));
      const title = extractTitle(html) || `第 ${chapters.length + 1} 章`;
      // Keep the legacy chapter number for progress, even when the text reader skips this page.
      const chapterSourceIndex = sourceIndex++;
      if (extractChapterText(html, title)) chapters.push({ ...entry, title, path, sourceIndex: chapterSourceIndex });
      if (sourceIndex % 8 === 0) await new Promise<void>((resolve) => setTimeout(resolve, 0));
    }
    if (!chapters.length) throw new Error('EPUB 中没有可阅读的正文章节');
    return { title: textValue(metadata.title) || stripExtension(fileName), chapters };
  } finally {
    handle.close();
  }
}

/** Reads one indexed EPUB chapter and releases its compressed and expanded buffers on return. */
export function readEpubReaderChapter(file: RandomAccessFile, locator: EpubChapterLocator, chapterNumber: number): Chapter {
  const handle = file.open(FileMode.ReadOnly);
  try {
    const html = strFromU8(readZipEntry(handle, locator));
    const title = extractTitle(html) || locator.title || `第 ${chapterNumber + 1} 章`;
    const body = extractChapterText(html, title);
    if (!body) throw new Error('EPUB 正文章节为空');
    return { title, text: body };
  } finally {
    handle.close();
  }
}

function readAt(handle: FileHandle, offset: number, length: number): Uint8Array {
  if (!Number.isSafeInteger(offset) || !Number.isSafeInteger(length) || offset < 0 || length < 0) {
    throw new Error('EPUB ZIP 偏移无效');
  }
  handle.offset = offset;
  const bytes = handle.readBytes(length);
  if (bytes.length !== length) throw new Error('EPUB ZIP 文件不完整');
  return bytes;
}

function u64(view: DataView, offset: number): number {
  const value = view.getBigUint64(offset, true);
  if (value > BigInt(Number.MAX_SAFE_INTEGER)) throw new Error('EPUB ZIP64 文件过大');
  return Number(value);
}

function readZipDirectory(handle: FileHandle, fileSize: number): ZipEntry[] {
  const tailLength = Math.min(fileSize, 22 + 0xffff);
  const tailStart = fileSize - tailLength;
  const tail = readAt(handle, tailStart, tailLength);
  const view = new DataView(tail.buffer, tail.byteOffset, tail.byteLength);
  let eocd = -1;
  for (let offset = tail.length - 22; offset >= 0; offset -= 1) {
    if (view.getUint32(offset, true) !== ZIP_EOCD) continue;
    const commentLength = view.getUint16(offset + 20, true);
    if (offset + 22 + commentLength === tail.length) { eocd = offset; break; }
  }
  if (eocd < 0) throw new Error('EPUB ZIP 目录损坏');

  const disk = view.getUint16(eocd + 4, true);
  const centralDisk = view.getUint16(eocd + 6, true);
  let entriesOnDisk = view.getUint16(eocd + 8, true);
  let entryCount = view.getUint16(eocd + 10, true);
  let directorySize = view.getUint32(eocd + 12, true);
  let directoryOffset = view.getUint32(eocd + 16, true);
  if (disk !== 0 || centralDisk !== 0) throw new Error('不支持分卷 EPUB');

  if (entriesOnDisk === 0xffff || entryCount === 0xffff || directorySize === 0xffffffff || directoryOffset === 0xffffffff) {
    const locatorOffset = tailStart + eocd - 20;
    const locator = readAt(handle, locatorOffset, 20);
    const locatorView = new DataView(locator.buffer, locator.byteOffset, locator.byteLength);
    if (locatorView.getUint32(0, true) !== ZIP64_LOCATOR || locatorView.getUint32(4, true) !== 0
      || locatorView.getUint32(16, true) !== 1) throw new Error('EPUB ZIP64 目录损坏');
    const zip64Offset = u64(locatorView, 8);
    const record = readAt(handle, zip64Offset, 56);
    const recordView = new DataView(record.buffer, record.byteOffset, record.byteLength);
    if (recordView.getUint32(0, true) !== ZIP64_EOCD || recordView.getBigUint64(4, true) < 44n
      || recordView.getUint32(16, true) !== 0 || recordView.getUint32(20, true) !== 0) {
      throw new Error('EPUB ZIP64 目录损坏');
    }
    entriesOnDisk = u64(recordView, 24);
    entryCount = u64(recordView, 32);
    directorySize = u64(recordView, 40);
    directoryOffset = u64(recordView, 48);
  }
  if (entriesOnDisk !== entryCount) throw new Error('不支持分卷 EPUB');
  if (entryCount > 200_000 || directorySize > MAX_ZIP_DIRECTORY_BYTES
    || !Number.isSafeInteger(directoryOffset + directorySize) || directoryOffset + directorySize > fileSize) {
    throw new Error('EPUB ZIP 目录超出支持范围');
  }

  const directory = readAt(handle, directoryOffset, directorySize);
  const directoryView = new DataView(directory.buffer, directory.byteOffset, directory.byteLength);
  const entries: ZipEntry[] = [];
  let cursor = 0;
  let recordsRead = 0;
  while (cursor + 46 <= directory.length && recordsRead < entryCount) {
    if (directoryView.getUint32(cursor, true) !== ZIP_CENTRAL_HEADER) throw new Error('EPUB ZIP 目录条目损坏');
    const flags = directoryView.getUint16(cursor + 8, true);
    const compression = directoryView.getUint16(cursor + 10, true);
    const crc = directoryView.getUint32(cursor + 16, true);
    let compressedSize = directoryView.getUint32(cursor + 20, true);
    let uncompressedSize = directoryView.getUint32(cursor + 24, true);
    const nameLength = directoryView.getUint16(cursor + 28, true);
    const extraLength = directoryView.getUint16(cursor + 30, true);
    const commentLength = directoryView.getUint16(cursor + 32, true);
    const diskStart = directoryView.getUint16(cursor + 34, true);
    let localHeaderOffset = directoryView.getUint32(cursor + 42, true);
    const recordEnd = cursor + 46 + nameLength + extraLength + commentLength;
    if (recordEnd > directory.length) throw new Error('EPUB ZIP 目录条目越界');

    const name = strFromU8(directory.subarray(cursor + 46, cursor + 46 + nameLength));
    const extraStart = cursor + 46 + nameLength;
    if (compressedSize === 0xffffffff || uncompressedSize === 0xffffffff
      || localHeaderOffset === 0xffffffff || diskStart === 0xffff) {
      let extraCursor = extraStart;
      let foundZip64 = false;
      while (extraCursor + 4 <= extraStart + extraLength) {
        const fieldId = directoryView.getUint16(extraCursor, true);
        const fieldLength = directoryView.getUint16(extraCursor + 2, true);
        const fieldStart = extraCursor + 4;
        const fieldEnd = fieldStart + fieldLength;
        if (fieldEnd > extraStart + extraLength) throw new Error('EPUB ZIP 扩展字段损坏');
        if (fieldId === 0x0001) {
          let valueOffset = fieldStart;
          if (uncompressedSize === 0xffffffff) { uncompressedSize = u64(directoryView, valueOffset); valueOffset += 8; }
          if (compressedSize === 0xffffffff) { compressedSize = u64(directoryView, valueOffset); valueOffset += 8; }
          if (localHeaderOffset === 0xffffffff) { localHeaderOffset = u64(directoryView, valueOffset); valueOffset += 8; }
          if (diskStart === 0xffff && directoryView.getUint32(valueOffset, true) !== 0) throw new Error('不支持分卷 EPUB');
          foundZip64 = true;
          break;
        }
        extraCursor = fieldEnd;
      }
      if (!foundZip64) throw new Error('EPUB ZIP64 扩展字段缺失');
    } else if (diskStart !== 0) throw new Error('不支持分卷 EPUB');

    if (name && !name.endsWith('/')) {
      const path = normalizeZipName(name);
      if (!Number.isSafeInteger(localHeaderOffset + 30) || localHeaderOffset + 30 > fileSize || compressedSize > fileSize) {
        throw new Error('EPUB ZIP 条目越界');
      }
      entries.push({ name: path, localHeaderOffset, compression, compressedSize, uncompressedSize, crc32: crc, flags });
    }
    cursor = recordEnd;
    recordsRead += 1;
  }
  if (recordsRead !== entryCount) throw new Error('EPUB ZIP 目录条目数量不一致');
  return entries;
}

function readZipEntry(handle: FileHandle, entry: ZipEntry | EpubChapterLocator): Uint8Array {
  if (entry.flags & 1) throw new Error('不支持加密 EPUB');
  if (entry.compression !== 0 && entry.compression !== 8) throw new Error('EPUB 使用了不支持的压缩格式');
  if (!Number.isSafeInteger(entry.uncompressedSize) || entry.uncompressedSize < 0
    || entry.uncompressedSize > MAX_ZIP_ENTRY_UNCOMPRESSED_BYTES
    || !Number.isSafeInteger(entry.compressedSize) || entry.compressedSize < 0
    || entry.compressedSize > MAX_ZIP_ENTRY_COMPRESSED_BYTES) {
    throw new Error('EPUB ZIP 条目大小超出支持范围');
  }
  const header = readAt(handle, entry.localHeaderOffset, 30);
  const view = new DataView(header.buffer, header.byteOffset, header.byteLength);
  if (view.getUint32(0, true) !== ZIP_LOCAL_HEADER) throw new Error('EPUB ZIP 本地条目损坏');
  const localFlags = view.getUint16(6, true);
  const localCompression = view.getUint16(8, true);
  const nameLength = view.getUint16(26, true);
  const extraLength = view.getUint16(28, true);
  if ((localFlags & 1) || localCompression !== entry.compression) throw new Error('EPUB ZIP 条目信息不一致');
  const localName = strFromU8(readAt(handle, entry.localHeaderOffset + 30, nameLength));
  const expectedPath = 'path' in entry ? entry.path : entry.name;
  if (normalizeZipName(localName) !== expectedPath) throw new Error('EPUB ZIP 条目路径不一致');
  const dataOffset = entry.localHeaderOffset + 30 + nameLength + extraLength;
  const compressed = readAt(handle, dataOffset, entry.compressedSize);
  if (entry.compression === 0 && entry.compressedSize !== entry.uncompressedSize) {
    throw new Error('EPUB ZIP 条目长度不一致');
  }
  const content = entry.compression === 0 ? compressed : inflateZipEntry(compressed, entry.uncompressedSize);
  if (content.length !== entry.uncompressedSize || crc32(content) !== entry.crc32) throw new Error('EPUB ZIP 章节校验失败');
  return content;
}

function inflateZipEntry(compressed: Uint8Array, expectedLength: number): Uint8Array {
  const content = new Uint8Array(expectedLength);
  let offset = 0;
  const inflater = new Inflate((chunk) => {
    if (offset + chunk.length > expectedLength) throw new Error('EPUB ZIP 解压结果超出声明大小');
    content.set(chunk, offset);
    offset += chunk.length;
  });
  for (let start = 0; start < compressed.length; start += INFLATE_INPUT_CHUNK_BYTES) {
    const end = Math.min(compressed.length, start + INFLATE_INPUT_CHUNK_BYTES);
    inflater.push(compressed.subarray(start, end), end === compressed.length);
  }
  if (offset !== expectedLength) throw new Error('EPUB ZIP 章节校验失败');
  return content;
}

function crc32(bytes: Uint8Array): number {
  let value = 0xffffffff;
  for (const byte of bytes) value = crcTable[(value ^ byte) & 0xff] ^ (value >>> 8);
  return (value ^ 0xffffffff) >>> 0;
}
