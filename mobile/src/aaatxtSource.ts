import { GBK_TABLE } from './gbkTable';
import { nativeRequestText } from './nativeHttp';
import { elements, parseHtml, paragraphText, textContent, type HtmlNode } from './htmlTree';
import { sourceRef } from './sourceIdentity';
import type { RemoteBook, RemoteCatalog } from './tomatoApi';
import type { DecodedReaderChapter } from './readerContent';

const BASE = 'http://www.aaatxt.com';
const HOSTS = new Set(['aaatxt.com', 'www.aaatxt.com']);
const BOOK_ID = /^[0-9]{1,12}$/;
const CHAPTER_ID = /^([0-9]{1,12})_([0-9]{1,12})$/;

function id(value: string): boolean { return BOOK_ID.test(value); }
function safeUrl(href: string, base: string): URL | undefined {
  if (!href || href.trim() !== href || href.startsWith('//') || /[\\\u0000-\u001f]/.test(href)) return;
  try {
    const url = new URL(href, base);
    if (!['http:', 'https:'].includes(url.protocol) || !HOSTS.has(url.hostname.toLowerCase()) || url.username || url.password || url.port) return;
    return url;
  } catch { return; }
}
function bookIdAtPath(path: string): string | undefined { return /^\/shu\/(\d{1,12})\.html$/.exec(path)?.[1]; }
function chapterAtPath(path: string): string | undefined { return /^\/yuedu\/(\d{1,12}_\d{1,12})\.html$/.exec(path)?.[1]; }
function bookRef(raw: string): string { if (!id(raw)) throw new TypeError('3A电子书书籍 ID 无效'); return sourceRef('aaatxt', raw); }
function chapterRefValue(rawBook: string, rawChapter: string): string {
  if (!id(rawBook) || !CHAPTER_ID.test(rawChapter) || rawChapter.split('_')[0] !== rawBook) throw new TypeError('3A电子书章节 ID 与书籍不匹配');
  return sourceRef('aaatxt', `${rawBook}_${rawChapter.split('_')[1]}`);
}
export function aaatxtBookIdFromUrl(input: string): string | undefined {
  if (typeof input !== 'string' || input.trim() !== input) return;
  try { const url = new URL(input); if (!['http:', 'https:'].includes(url.protocol) || !HOSTS.has(url.hostname.toLowerCase()) || url.username || url.password || url.port || url.search || url.hash) return; return bookIdAtPath(url.pathname); } catch { return; }
}
function percentByte(byte: number): string { return `%${byte.toString(16).toUpperCase().padStart(2, '0')}`; }
export function encodeAaatxtKeyword(value: string): string {
  const reverse = getGbkReverse();
  let output = '';
  for (const char of value) {
    const code = char.codePointAt(0)!;
    if (code <= 0x7f) { output += encodeURIComponent(char).replace(/[!'()*]/g, (c) => percentByte(c.charCodeAt(0))); continue; }
    const index = reverse.get(char);
    if (index === undefined) throw new Error(`关键词包含 3A电子书不支持的 GBK 字符：${char}`);
    const lead = Math.floor(index / 191) + 0x81;
    const trail = index % 191 + 0x40;
    output += `${percentByte(lead)}${percentByte(trail)}`;
  }
  return output;
}
let reverseTable: Map<string, number> | undefined;
function getGbkReverse(): Map<string, number> {
  if (!reverseTable) { const map = new Map<string, number>(); for (let i = 0; i < GBK_TABLE.length; i += 1) { const c = GBK_TABLE[i]; if (c !== '\ufffd' && !map.has(c)) map.set(c, i); } reverseTable = map; }
  return reverseTable;
}
function cls(node: HtmlNode): string { return (node.attrs.class ?? '').toLowerCase(); }
export async function aaatxtSearch(keyword: string, signal?: AbortSignal): Promise<RemoteBook[]> {
  if (signal?.aborted) throw new Error('搜索已取消');
  const q = encodeAaatxtKeyword(keyword.trim());
  if (!q) return [];
  const html = await nativeRequestText(`${BASE}/search.php?keyword=${q}&submit=%CB%D1%20%CB%F7`, signal);
  if (signal?.aborted) throw new Error('搜索已取消');
  const root = parseHtml(html);
  const lists = elements(root, (n) => n.tag === 'div' && /(?:^|\s)sortlist(?:\s|$)/.test(cls(n)));
  if (!lists.length || !elements(lists[0], (n) => n.tag === 'ul' && /(?:^|\s)listtitle(?:\s|$)/.test(cls(n))).length) throw new Error('3A电子书搜索页无效或需要验证');
  const results: RemoteBook[] = [], seen = new Set<string>();
  for (const region of lists) for (const ul of elements(region, (n) => n.tag === 'ul' && /(?:^|\s)listtxt(?:\s|$)/.test(cls(n)))) {
    const bookname = elements(ul, (n) => n.tag === 'li' && /(?:^|\s)bookname(?:\s|$)/.test(cls(n)))[0];
    const anchor = bookname && elements(bookname, (n) => n.tag === 'a')[0];
    const url = anchor && safeUrl(anchor.attrs.href ?? '', `${BASE}/search.php`);
    const rawId = url && !url.search && !url.hash ? bookIdAtPath(url.pathname) : undefined;
    const title = anchor ? textContent(anchor) : '';
    if (!rawId || !title || seen.has(rawId)) continue;
    seen.add(rawId);
    const authorNode = elements(ul, (n) => n.tag === 'li' && /(?:^|\s)bookauthor(?:\s|$)/.test(cls(n)))[0];
    const desc = elements(ul, (n) => n.tag === 'details')[0];
    results.push({ id: bookRef(rawId), title, author: authorNode ? textContent(authorNode) : '', description: desc ? textContent(desc).replace(/^简介\s*[:：]?\s*/, '') : '', coverUrl: '', sourceId: 'aaatxt', sourceName: '3A电子书', resourceUrl: `${BASE}/shu/${rawId}.html` });
  }
  return results;
}

export async function aaatxtCatalog(rawBookId: string, signal?: AbortSignal): Promise<RemoteCatalog> {
  if (!id(rawBookId)) throw new TypeError('3A电子书书籍 ID 无效');
  const html = await nativeRequestText(`${BASE}/shu/${rawBookId}.html`, signal);
  if (signal?.aborted) throw new Error('下载已取消');
  const root = parseHtml(html);
  const titleNode = elements(root, (n) => n.tag === 'p' && /(?:^|\s)bookname(?:\s|$)/.test(cls(n)))[0];
  const list = elements(root, (n) => n.tag === 'div' && /(?:^|\s)booklist(?:\s|$)/.test(cls(n)))[0];
  const chapters: RemoteCatalog['chapters'] = [], seen = new Set<string>();
  if (list) for (const anchor of elements(list, (n) => n.tag === 'a')) {
    const url = safeUrl(anchor.attrs.href ?? '', `${BASE}/shu/${rawBookId}.html`);
    const rawChapter = url && !url.search && !url.hash ? chapterAtPath(url.pathname) : undefined;
    const match = rawChapter && CHAPTER_ID.exec(rawChapter);
    const title = textContent(anchor);
    if (!rawChapter || !match || match[1] !== rawBookId || !title || seen.has(rawChapter)) continue;
    seen.add(rawChapter);
    chapters.push({ id: chapterRefValue(rawBookId, rawChapter), title });
  }
  const pagination = elements(root, (n) => /(?:^|\s)(?:pagelist|pagination|pages)(?:\s|$)/.test(`${cls(n)} ${n.attrs.id ?? ''}`.toLowerCase()));
  if (pagination.length) throw new Error('3A电子书目录分页无法确认完整性，已停止读取');
  const title = titleNode ? textContent(titleNode) : '';
  if (!title || !chapters.length) throw new Error('3A电子书目录缺少书名或章节');
  return { title, chapters, sourceId: 'aaatxt', sourceName: '3A电子书' };
}

export async function aaatxtChapter(rawBookId: string, rawChapterId: string, fallbackTitle: string, signal?: AbortSignal): Promise<DecodedReaderChapter> {
  if (!id(rawBookId) || !CHAPTER_ID.test(rawChapterId) || rawChapterId.split('_')[0] !== rawBookId) throw new TypeError('3A电子书章节 ID 与书籍不匹配');
  const html = await nativeRequestText(`${BASE}/yuedu/${rawChapterId}.html`, signal, 25000, { headers: { Referer: `${BASE}/shu/${rawBookId}.html` } });
  if (signal?.aborted) throw new Error('下载已取消');
  const root = parseHtml(html);
  const container = elements(root, (n) => n.tag === 'div' && n.attrs.id === 'content' && /(?:^|\s)mc(?:\s|$)/.test(cls(n)))[0];
  const article = container && elements(container, (n) => n.tag === 'article')[0];
  if (!container || !article || /连接数据库失败|验证码|访问过于频繁|系统检测到异常|\ufffd/i.test(textContent(root))) throw new Error('3A电子书章节页无效、损坏或需要验证');
  const heading = elements(container, (n) => n.tag === 'p' && /(?:^|\s)title(?:\s|$)/.test(cls(n)))[0];
  const title = (heading ? textContent(heading) : '').replace(/^.*?[-－—]\s*/, '').trim();
  const requestedOrdinal = Number(rawChapterId.slice(rawChapterId.indexOf('_') + 1));
  const titleOrdinal = chapterOrdinal(title);
  if (titleOrdinal !== requestedOrdinal) throw new Error('3A电子书章节标题与目录序号不匹配');
  const pages = elements(root, (n) => n.tag === 'section' && /(?:^|\s)pages(?:\s|$)/.test(cls(n)));
  for (const page of pages) for (const anchor of elements(page, (n) => n.tag === 'a')) {
    const label = textContent(anchor);
    if (!/^(?:下一页|下页|下一章)$/.test(label)) continue;
    const nextUrl = safeUrl(anchor.attrs.href ?? '', `${BASE}/yuedu/${rawChapterId}.html`);
    const nextId = nextUrl && !nextUrl.search && !nextUrl.hash ? chapterAtPath(nextUrl.pathname) : undefined;
    const match = nextId && CHAPTER_ID.exec(nextId);
    if (!match || match[1] !== rawBookId || Number(match[2]) !== requestedOrdinal + 1) throw new Error('3A电子书章节存在无法识别的后续页，已停止读取');
  }
  const text = paragraphText(article).split(/\n\s*\n/).map((line) => line.trim())
    .filter((line) => line && !/^作者\s*[:：]/.test(line) && !/加入书签|已便下次继续阅读|更多原创手机电子书|免费TXT小说下载|按键盘上方向键/.test(line))
    .join('\n\n').trim();
  if (!title || text.length < 120 || /[\ufffd\ue000-\uf8ff\udb80-\udbff]/.test(text)) throw new Error('3A电子书未找到完整有效章节正文');
  return { title, text };
}

function chapterOrdinal(title: string): number | undefined {
  const match = /第\s*([0-9零〇一二两三四五六七八九十百千万]+)\s*章/.exec(title);
  if (!match) return undefined;
  if (/^\d+$/.test(match[1])) return Number(match[1]);
  const digits: Record<string, number> = { 零: 0, 〇: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 };
  const units: Record<string, number> = { 十: 10, 百: 100, 千: 1000, 万: 10000 };
  let total = 0, section = 0, digit = 0;
  for (const char of match[1]) {
    if (char in digits) digit = digits[char];
    else { const unit = units[char]; section += (digit || (unit === 10 ? 1 : 0)) * unit; digit = 0; if (unit === 10000) { total += section; section = 0; } }
  }
  return total + section + digit || undefined;
}
