import { strFromU8, unzipSync } from 'fflate';
import { XMLParser } from 'fast-xml-parser';

export type BookFormat = 'epub' | 'txt';
export type Chapter = { title: string; text: string };
export type ImportedContent = { title: string; chapters: Chapter[] };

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
  const rootFile = first(record(container.container).rootfiles?.rootfile);
  const opfPath = safeZipPath('', String(rootFile?.['@_full-path'] ?? ''));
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
    const text = htmlToText(html).split('\n\n');
    if (text[0] === title) text.shift();
    if (!text.length) continue;
    chapters.push({ title, text: text.join('\n\n') });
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

function record(value: unknown): Record<string, any> {
  return value && typeof value === 'object' ? value as Record<string, any> : {};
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
