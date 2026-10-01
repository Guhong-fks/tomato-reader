import { decodeReaderContentHtml, type DecodedReaderChapter } from './fanqieHtml';
import type { RemoteBook, RemoteCatalog } from './tomatoApi';

const SOURCE_ID = 'tomato';
const SOURCE_NAME = '番茄（公共 API）';
const FAILURE_MARKERS = ['内容加载失败', '页面不存在', '访问太频繁', '验证码中间页'];

type RecordValue = Record<string, unknown>;

/** Parse the public Tomato search API response without relying on incidental nested arrays. */
export function parseTomatoSearch(payload: unknown): RemoteBook[] {
  const envelope = apiEnvelope(payload, '搜索');
  const books = new Map<string, RemoteBook>();
  visit(envelope.data, (item) => {
    const id = validId(item.book_id);
    const title = text(item.book_name);
    if (!id || !title || books.has(id)) return;
    const cleanTitle = cleanText(title);
    if (!cleanTitle || hasInvalidDisplayText(cleanTitle)) return;
    books.set(id, {
      id,
      title: cleanTitle,
      author: cleanText(text(item.author)),
      description: cleanText(text(item.abstract ?? item.book_abstract_v2)),
      coverUrl: text(item.thumb_url) || text(item.thumb_uri),
      sourceId: SOURCE_ID,
      sourceName: SOURCE_NAME,
    });
  });
  return [...books.values()];
}

/** Parse the detail and /book API envelopes returned by the public API. */
export function parseTomatoCatalog(detailPayload: unknown, directoryPayload: unknown): RemoteCatalog {
  const detail = unwrapApiData(apiEnvelope(detailPayload, '详情').data, '详情');
  const directory = unwrapApiData(apiEnvelope(directoryPayload, '目录').data, '目录');
  const title = cleanText(firstText(detail, 'book_name', 'bookName', 'title'));
  if (!title || hasInvalidDisplayText(title)) throw new Error('番茄详情没有返回有效书名');

  const groups = directory.chapterListWithVolume ?? directory.chapter_list ?? directory.chapters;
  if (!Array.isArray(groups)) throw new Error('番茄目录没有返回章节列表');
  const chapters = new Map<string, { id: string; title: string; accessible?: boolean }>();
  for (const group of groups) {
    const items = Array.isArray(group) ? group : [group];
    for (const candidate of items) {
      if (!isRecord(candidate)) continue;
      const rawId = candidate.itemId ?? candidate.item_id ?? candidate.chapterId ?? candidate.id;
      const rawTitle = candidate.title ?? candidate.chapter_title;
      if (rawId === undefined || rawTitle === undefined || rawTitle === null || !text(rawTitle)) continue;
      const id = validId(rawId);
      if (!id) throw new Error('番茄目录返回无效章节 ID');
      const chapterTitle = cleanText(text(rawTitle));
      if (!chapterTitle || hasInvalidDisplayText(chapterTitle)) throw new Error('番茄目录返回无效章节标题');
      if (!chapters.has(id)) {
        const accessible = isRestricted(candidate) ? false : undefined;
        chapters.set(id, { id, title: chapterTitle, ...(accessible === undefined ? {} : { accessible }) });
      }
    }
  }
  if (!chapters.size) throw new Error('番茄目录没有返回章节');
  return { title, chapters: [...chapters.values()], sourceId: SOURCE_ID, sourceName: SOURCE_NAME };
}

/** Parse one /raw_full response and decode its reader HTML using the shared font decoder. */
export function parseTomatoChapter(payload: unknown, fallbackTitle: string): DecodedReaderChapter {
  const envelope = apiEnvelope(payload, '正文');
  const data = unwrapApiData(envelope.data, '正文');
  rejectEncryptedPayload(data);
  const content = data.content;
  if (typeof content !== 'string' || !content.trim()) throw new Error('番茄正文为空');
  rejectFailureBody(content, false);

  const cleaned = removeKnownVoiceMarkup(content);
  const chapter = decodeReaderContentHtml(cleaned, firstText(data, 'title') || fallbackTitle);
  rejectFailureBody(chapter.text);
  if (!chapter.text.trim()) throw new Error('番茄正文为空');
  if (chapter.text.includes('\uFFFD') || /[\uE000-\uF8FF]/.test(chapter.text)) {
    throw new Error('正文包含未知字体字符，已停止保存');
  }
  return chapter;
}

function apiEnvelope(value: unknown, label: string): { data: unknown } {
  if (!isRecord(value) || !isSuccessCode(value.code)) throw new Error(`番茄${label}接口返回错误`);
  return { data: value.data };
}

function unwrapApiData(value: unknown, label: string): RecordValue {
  let current: unknown = value;
  // Some API responses nest a second {code: 0, data: ...} object under data.
  for (let depth = 0; depth < 4 && isRecord(current); depth += 1) {
    if (Object.prototype.hasOwnProperty.call(current, 'code')) {
      if (!isSuccessCode(current.code, true)) throw new Error(`番茄${label}接口返回错误`);
      if (!Object.prototype.hasOwnProperty.call(current, 'data')) break;
      current = current.data;
      continue;
    }
    break;
  }
  if (!isRecord(current)) throw new Error(`番茄${label}接口返回格式无效`);
  return current;
}

function isSuccessCode(value: unknown, inner = false): boolean {
  if (inner) return value === 0 || value === '0';
  return value === 200 || value === '200';
}

function validId(value: unknown): string | undefined {
  // IDs must stay strings: converting an API number can silently corrupt 64-bit identifiers.
  return typeof value === 'string' && /^[0-9]{1,30}$/.test(value) ? value : undefined;
}

function isRestricted(item: RecordValue): boolean {
  if (['isChapterLock', 'isPaidStory', 'isPaidPublication', 'isPaid', 'isLocked']
    .some((key) => explicitTrue(item[key]))) return true;
  const needPay = item.needPay;
  if (explicitTrue(needPay)) return true;
  if (typeof needPay === 'number') return Number.isFinite(needPay) && needPay > 0;
  return typeof needPay === 'string' && needPay.trim() !== '' && Number.isFinite(Number(needPay)) && Number(needPay) > 0;
}

function explicitTrue(value: unknown): boolean {
  return value === true || value === 1 || value === '1' || value === 'true';
}

function rejectEncryptedPayload(data: RecordValue): void {
  // The verified public API uses zero for normal HTML. If either status is present,
  // reject every nonzero or unrecognized value instead of attempting to decode it.
  for (const key of ['crypt_status', 'cryptStatus', 'compress_status', 'compressStatus']) {
    if (Object.prototype.hasOwnProperty.call(data, key)) {
      const value = data[key];
      if (!(value === 0 || value === '0')) throw new Error(`番茄正文 ${key} 不受支持`);
    }
  }
  for (const key of ['is_encrypted', 'isEncrypted', 'encrypted', 'content_encrypted', 'contentEncrypted']) {
    if (explicitTrue(data[key])) throw new Error('番茄正文标记为加密内容');
  }
}

function removeKnownVoiceMarkup(content: string): string {
  let cleaned = content.replace(/\{!--\s*PGC_VOICE:[\s\S]*?--\}/gi, '');
  const knownVoiceClasses = new Set(['novel-fm-asr', 'muye-reader-content-voice']);
  const openingTag = /<([a-z][\w:-]*)\b([^>]*)>/gi;
  let searchFrom = 0;
  while (searchFrom < cleaned.length) {
    openingTag.lastIndex = searchFrom;
    let match: RegExpExecArray | null;
    let voiceMatch: RegExpExecArray | null = null;
    while ((match = openingTag.exec(cleaned)) !== null) {
      const classMatch = /(?:^|\s)class\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i.exec(match[2]);
      const classes = classMatch ? (classMatch[1] ?? classMatch[2] ?? classMatch[3] ?? '').split(/\s+/) : [];
      if (classes.some((name) => knownVoiceClasses.has(name))) {
        voiceMatch = match;
        break;
      }
    }
    if (!voiceMatch) break;
    const end = findElementEnd(cleaned, voiceMatch[1], voiceMatch.index + voiceMatch[0].length);
    if (end === undefined) {
      searchFrom = voiceMatch.index + voiceMatch[0].length;
      continue;
    }
    cleaned = cleaned.slice(0, voiceMatch.index) + cleaned.slice(end);
    searchFrom = voiceMatch.index;
  }
  return cleaned;
}

function findElementEnd(html: string, tagName: string, contentStart: number): number | undefined {
  const tokenPattern = new RegExp(`<\\/?${escapeRegExp(tagName)}\\b[^>]*>`, 'gi');
  tokenPattern.lastIndex = contentStart;
  let depth = 1;
  let token: RegExpExecArray | null;
  while ((token = tokenPattern.exec(html)) !== null) {
    const closing = /^<\//.test(token[0]);
    const selfClosing = /\/\s*>$/.test(token[0]);
    if (closing) depth -= 1;
    else if (!selfClosing) depth += 1;
    if (depth === 0) return token.index + token[0].length;
  }
  return undefined;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function rejectFailureBody(value: string, rejectPua = true): void {
  if (value.includes('\uFFFD') || (rejectPua && /[\uE000-\uF8FF]/.test(value))) {
    throw new Error('正文包含未知字体字符，已停止保存');
  }
  if (FAILURE_MARKERS.some((marker) => value.includes(marker))) throw new Error('番茄接口没有返回有效正文');
}

function visit(value: unknown, inspect: (item: RecordValue) => void): void {
  if (Array.isArray(value)) {
    value.forEach((item) => visit(item, inspect));
  } else if (isRecord(value)) {
    inspect(value);
    Object.values(value).forEach((item) => visit(item, inspect));
  }
}

function firstText(value: RecordValue, ...keys: string[]): string {
  for (const key of keys) {
    const found = text(value[key]);
    if (found) return found;
  }
  return '';
}

function text(value: unknown): string {
  return typeof value === 'string' && value.trim() ? value.trim() : '';
}

function cleanText(value: string): string {
  return value.replace(/<[^>]*>/g, '').replace(/&amp;/g, '&').replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").trim();
}

function hasInvalidDisplayText(value: string): boolean {
  return value.includes('\uFFFD') || /[\uE000-\uF8FF]/.test(value);
}

function isRecord(value: unknown): value is RecordValue {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
