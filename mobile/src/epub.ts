import { Inflate, strFromU8, unzipSync } from 'fflate';
import { XMLParser } from 'fast-xml-parser';
import { FileMode, type FileHandle } from 'expo-file-system';

export type BookFormat = 'epub' | 'txt' | 'pdf';
export type ChapterImage = { kind: 'image'; alt: string; load(): { uri: string; width: number; height: number } };
export type ChapterPart = { kind: 'text'; text: string } | ChapterImage;
export type Chapter = { title: string; text: string; parts?: ChapterPart[] };
export type ImportedContent = { title: string; chapters: Chapter[] };
export type EpubChapterLocator = {
  title: string;
  path: string;
  sourceIndex: number;
  images: ZipEntry[];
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
const MAX_NCX_BYTES = 2 * 1024 * 1024;
export const MAX_EPUB_IMAGE_BYTES = 4 * 1024 * 1024;
export const MAX_EPUB_CHAPTER_IMAGES = 32;
const MAX_IMAGE_PIXELS = 8_000_000;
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
  parseTagValue: false,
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
  return removeRepeatedTitle(htmlToText(html), title);
}

function removeRepeatedTitle(text: string, title: string): string {
  if (text === title) return '';
  return text.startsWith(`${title}\n\n`) ? text.slice(title.length + 2) : text;
}

function chapterImageReferences(html: string, chapterPath: string) {
  const markup = html.replace(/<!--[\s\S]*?-->|<(head|script|style|noscript)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, '');
  const references: { start: number; end: number; path: string; alt: string }[] = [];
  const tags = /<(img|image)(?=[\s/>])([^<>]{0,8192})>/gi;
  for (const match of markup.matchAll(tags)) {
    const attributes = new Map<string, string>();
    for (const attr of match[2].matchAll(/(?:^|\s)(src|xlink:href|href|alt)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/gi)) {
      try { attributes.set(attr[1].toLowerCase(), decodeEntities(attr[2] ?? attr[3] ?? attr[4])); }
      catch { /* Invalid numeric entity in an optional attribute. */ }
    }
    const source = (match[1].toLowerCase() === 'img' ? attributes.get('src')
      : attributes.get('href') ?? attributes.get('xlink:href'))?.trim();
    if (!source || /^(?:[a-z][a-z\d+.-]*:|[/\\])/i.test(source)) continue;
    try {
      const path = safeZipPath(zipDirectory(chapterPath), source);
      if (!/\.(?:jpe?g|png)$/i.test(path)) continue;
      references.push({ start: match.index, end: match.index + match[0].length, path, alt: (attributes.get('alt') ?? '').slice(0, 160) });
      if (references.length >= MAX_EPUB_CHAPTER_IMAGES) break;
    } catch { /* Skip an unusable image reference. */ }
  }
  return { markup, references };
}

function chapterImageEntries(html: string, path: string, entries: ReadonlyMap<string, ZipEntry>): ZipEntry[] {
  if (!/<(?:img|image)\b/i.test(html)) return [];
  const images = new Map<string, ZipEntry>();
  for (const ref of chapterImageReferences(html, path).references) {
    const entry = entries.get(ref.path);
    if (entry && entry.uncompressedSize > 0 && entry.uncompressedSize <= MAX_EPUB_IMAGE_BYTES
      && entry.compressedSize <= MAX_EPUB_IMAGE_BYTES && !(entry.flags & 1) && (entry.compression === 0 || entry.compression === 8)) {
      images.set(ref.path, entry);
    }
  }
  return [...images.values()];
}

function chapterParts(html: string, title: string, file: RandomAccessFile, chapter: EpubChapterLocator): ChapterPart[] {
  const { markup, references } = chapterImageReferences(html, chapter.path);
  const images = new Map(chapter.images.map((entry) => [entry.name, entry]));
  const parts: ChapterPart[] = [];
  let cursor = 0;
  let firstText = true;
  const appendText = (until: number) => {
    const plain = htmlToText(markup.slice(cursor, until));
    if (!plain) return;
    const text = !firstText ? plain : removeRepeatedTitle(plain, title);
    firstText = false;
    if (text) parts.push({ kind: 'text', text });
  };
  for (const ref of references) {
    const entry = images.get(ref.path);
    if (!entry) continue;
    appendText(ref.start);
    parts.push({ kind: 'image', alt: ref.alt, load: () => readChapterImage(file, entry) });
    cursor = ref.end;
  }
  appendText(markup.length);
  return parts;
}

function readChapterImage(file: RandomAccessFile, entry: ZipEntry) {
  if (entry.uncompressedSize > MAX_EPUB_IMAGE_BYTES || entry.compressedSize > MAX_EPUB_IMAGE_BYTES) throw new Error('图片过大');
  const handle = file.open(FileMode.ReadOnly);
  try {
    const bytes = readZipEntry(handle, entry);
    const { width, height, mime } = imageDimensions(bytes);
    if (!width || !height || width * height > MAX_IMAGE_PIXELS) throw new Error('图片尺寸超出支持范围');
    return { width, height, uri: `data:${mime};base64,${base64(bytes)}` };
  } finally {
    handle.close();
  }
}

function imageDimensions(bytes: Uint8Array) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (bytes.length >= 24 && view.getUint32(0) === 0x89504e47 && view.getUint32(4) === 0x0d0a1a0a
      && view.getUint32(8) === 13 && view.getUint32(12) === 0x49484452) {
    return { width: view.getUint32(16), height: view.getUint32(20), mime: 'image/png' };
  }
  if (bytes.length >= 4 && view.getUint16(0) === 0xffd8) {
    let cursor = 2;
    while (cursor + 4 <= bytes.length && bytes[cursor++] === 0xff) {
      while (bytes[cursor] === 0xff) cursor += 1;
      const marker = bytes[cursor++];
      if (marker === 0xda || marker === 0xd9 || cursor + 2 > bytes.length) break;
      const length = view.getUint16(cursor);
      if (length < 2 || cursor + length > bytes.length) break;
      if (length >= 8 && marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
        return { width: view.getUint16(cursor + 5), height: view.getUint16(cursor + 3), mime: 'image/jpeg' };
      }
      cursor += length;
    }
  }
  throw new Error('图片格式不支持或已损坏');
}

function base64(bytes: Uint8Array): string {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  const chunks: string[] = [];
  let chunk = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const value = (bytes[i] << 16) | ((bytes[i + 1] ?? 0) << 8) | (bytes[i + 2] ?? 0);
    chunk += alphabet[value >> 18] + alphabet[(value >> 12) & 63]
      + (i + 1 < bytes.length ? alphabet[(value >> 6) & 63] : '=') + (i + 2 < bytes.length ? alphabet[value & 63] : '=');
    if (chunk.length === 8192) { chunks.push(chunk); chunk = ''; }
  }
  return chunks.join('') + chunk;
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

function zipDirectory(path: string): string {
  return path.slice(0, path.lastIndexOf('/') + 1);
}

function usableChapterTitle(value: string): string {
  return /^(?:未知|unknown)$/i.test(value) ? '' : value;
}

function readNcxTitles(handle: FileHandle, entries: ReadonlyMap<string, ZipEntry>, opfDirectory: string, href: string) {
  const titles = new Map<string, string>();
  const isAbsolute = /^(?:[a-z][a-z\d+.-]*:|[/\\])/i;
  if (!href || isAbsolute.test(href)) return titles;
  try {
    const path = safeZipPath(opfDirectory, href);
    const entry = entries.get(path);
    if (!entry || entry.uncompressedSize > MAX_NCX_BYTES || entry.compressedSize > MAX_NCX_BYTES) return titles;
    const ncx = record(record(parser.parse(strFromU8(readZipEntry(handle, entry)))).ncx);
    const points = toArray(record(ncx.navMap).navPoint).slice().reverse();
    while (points.length) {
      const point = record(points.pop());
      const nested = toArray(point.navPoint);
      for (let i = nested.length - 1; i >= 0; i -= 1) points.push(nested[i]);
      const label = usableChapterTitle(textValue(record(point.navLabel).text));
      const src = String(record(point.content)['@_src'] ?? '').trim();
      if (!label || !src || isAbsolute.test(src)) continue;
      try {
        const chapterPath = safeZipPath(zipDirectory(path), src);
        if (!titles.has(chapterPath)) titles.set(chapterPath, label);
      } catch { /* Ignore an invalid optional link, not the reader or the rest of the TOC. */ }
    }
  } catch { /* Missing/damaged NCX must not prevent reading from the spine. */ }
  return titles;
}

/** Extracts the declared EPUB cover image (EPUB 3 cover-image or EPUB 2 meta cover) when present and valid. */
export async function extractEpubCover(
  file: RandomAccessFile,
): Promise<{ bytes: Uint8Array; extension: 'jpg' | 'png' } | null> {
  const handle = file.open(FileMode.ReadOnly);
  try {
    const entries = readZipDirectory(handle, file.size);
    const byPath = new Map(entries.map((entry) => [entry.name, entry]));
    const containerEntry = byPath.get('META-INF/container.xml');
    if (!containerEntry) return null;
    const container = record(parser.parse(strFromU8(readZipEntry(handle, containerEntry))));
    const rootFile = first(record(record(container.container).rootfiles).rootfile);
    const opfPath = safeZipPath('', String(record(rootFile)['@_full-path'] ?? ''));
    if (!opfPath) return null;
    const opfEntry = byPath.get(opfPath);
    if (!opfEntry) return null;

    const packageNode = record(record(parser.parse(strFromU8(readZipEntry(handle, opfEntry)))).package);
    const metadata = record(packageNode.metadata);
    const manifestItems = toArray(record(packageNode.manifest).item).map(record);

    const metaList = toArray(metadata.meta).map(record);
    const declaredCoverId = metaList
      .find((entry) => String(entry['@_name'] ?? '').toLowerCase() === 'cover')
      ?.['@_content'];
    const coverId = typeof declaredCoverId === 'string' ? declaredCoverId.trim() : '';

    const coverItem = manifestItems.find((item) => {
      const properties = String(item['@_properties'] ?? '').split(/\s+/);
      return properties.includes('cover-image');
    }) ?? (coverId ? manifestItems.find((item) => String(item['@_id'] ?? '') === coverId) : undefined);

    if (!coverItem) return null;
    const href = String(coverItem['@_href'] ?? '').trim();
    if (!href || /^(?:[a-z][a-z\d+.-]*:|[/\\])/i.test(href)) return null;
    const opfDirectory = opfPath.includes('/') ? opfPath.slice(0, opfPath.lastIndexOf('/') + 1) : '';
    const coverPath = safeZipPath(opfDirectory, href);
    const coverEntry = byPath.get(coverPath);
    if (!coverEntry || coverEntry.uncompressedSize <= 0 || coverEntry.uncompressedSize > MAX_EPUB_IMAGE_BYTES) return null;
    const bytes = readZipEntry(handle, coverEntry);
    const { width, height, mime } = imageDimensions(bytes);
    if (!width || !height || width * height > MAX_IMAGE_PIXELS) return null;
    return { bytes, extension: mime === 'image/png' ? 'png' : 'jpg' };
  } catch {
    return null;
  } finally {
    handle.close();
  }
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
    const spine = record(packageNode.spine);
    const manifest = new Map<string, string>();
    let ncxHref = '';
    for (const value of toArray(record(packageNode.manifest).item)) {
      const item = record(value);
      const id = String(item['@_id'] ?? '');
      const href = String(item['@_href'] ?? '');
      const mediaType = String(item['@_media-type'] ?? '');
      if (id === spine['@_toc'] && mediaType === 'application/x-dtbncx+xml') ncxHref = href;
      if (id && href && (mediaType.includes('xhtml') || mediaType.includes('html'))) manifest.set(id, href);
    }

    const opfDirectory = zipDirectory(opfPath);
    const ncxTitles = readNcxTitles(handle, byPath, opfDirectory, ncxHref);
    const chapters: EpubChapterLocator[] = [];
    let indexedChapterBytes = 0;
    let sourceIndex = 0;
    for (const value of toArray(spine.itemref)) {
      const href = manifest.get(String(record(value)['@_idref'] ?? ''));
      if (!href) continue;
      const path = safeZipPath(opfDirectory, href);
      const entry = byPath.get(path);
      if (!entry) continue;
      indexedChapterBytes += entry.uncompressedSize;
      if (indexedChapterBytes > MAX_INDEXED_CHAPTER_EXPANSION_BYTES) throw new Error('EPUB 正文总大小超出支持范围');
      const html = strFromU8(readZipEntry(handle, entry));
      const fallbackTitle = `第 ${chapters.length + 1} 章`;
      const htmlTitle = extractTitle(html);
      const text = extractChapterText(html, htmlTitle || fallbackTitle);
      const images = chapterImageEntries(html, path, byPath);
      const ncxTitle = ncxTitles.get(path);
      const isTinySpacerOnly = !text && images.length > 0 && sourceIndex > 0 && !ncxTitle
        && images.every((image) => image.uncompressedSize < 1024);
      const effectiveImages = isTinySpacerOnly ? [] : images;
      const title = ncxTitle || usableChapterTitle(htmlTitle) || (!text && effectiveImages.length && sourceIndex === 0 ? '封面' : fallbackTitle);
      // Keep the legacy chapter number for progress, even when the text reader skips this page.
      const chapterSourceIndex = sourceIndex++;
      if (text || effectiveImages.length) chapters.push({ ...entry, title, path, images: effectiveImages, sourceIndex: chapterSourceIndex });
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
    const fallbackTitle = `第 ${chapterNumber + 1} 章`;
    const htmlTitle = extractTitle(html) || fallbackTitle;
    const body = extractChapterText(html, htmlTitle);
    const parts = locator.images.length ? chapterParts(html, htmlTitle, file, locator) : undefined;
    if (!body && !parts?.some((part) => part.kind === 'image')) throw new Error('EPUB 章节没有可显示的内容');
    return { title: locator.title, text: body, ...(parts?.length ? { parts } : {}) };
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
