import { nativeRequestText } from './nativeHttp';
import { elements, parseHtml, paragraphText, textContent, type HtmlNode } from './htmlTree';
import { sourceRef } from './sourceIdentity';
import type { RemoteBook, RemoteCatalog } from './tomatoApi';
import type { DecodedReaderChapter } from './readerContent';

const BASE = 'https://www.xbiquge345.com';
const SITE = 'biquge345';
const NAME = '笔趣阁345';
const DIGITS = /^[0-9]{1,12}$/;
const DAMAGED = /[\uFFFD\uE000-\uF8FF\u{F0000}-\u{FFFFD}\u{100000}-\u{10FFFD}]/u;
const clean = (text: string) => text.replace(/\s+/g, ' ').trim();
const cls = (node: HtmlNode, name: string) => (node.attrs.class ?? '').split(/\s+/).includes(name);
const check = (signal?: AbortSignal) => { if (signal?.aborted) throw new Error('请求已取消'); };

function safeUrl(input: string, base = BASE): URL | undefined {
  try {
    const url = new URL(input, base);
    if (!['http:', 'https:'].includes(url.protocol) || !['xbiquge345.com', 'www.xbiquge345.com'].includes(url.hostname)
      || url.username || url.password || url.port || url.search || url.hash) return;
    return url;
  } catch { return; }
}
export function biquge345BookIdFromUrl(input: string): string | undefined {
  const url = safeUrl(input);
  return url ? /^\/(?:book|shu)\/([0-9]{1,12})\/$/.exec(url.pathname)?.[1] : undefined;
}
function bookUrl(raw: string): string {
  if (!DIGITS.test(raw)) throw new Error('笔趣阁345书籍 ID 无效');
  return `${BASE}/book/${raw}/`;
}
function chapterPath(href: string, base = BASE) {
  const url = safeUrl(href, base);
  const match = url && /^\/chapter\/([0-9]{1,12})\/([0-9]{1,12})(?:_([1-9][0-9]?))?\.html$/.exec(url.pathname);
  return match ? { book: match[1], chapter: match[2], page: Number(match[3] ?? 1), url: `${BASE}${url!.pathname}` } : undefined;
}
function titleKey(title: string): string {
  return title.replace(/[（(]\s*第\s*\d+\s*\/\s*\d+\s*页\s*[)）]/g, '').normalize('NFKC').replace(/\s+/g, '');
}

export function parseBiquge345Search(html: string): RemoteBook[] {
  const root = parseHtml(html);
  const list = elements(root, (node) => node.tag === 'ul' && cls(node, 'search'))[0];
  if (!list) throw new Error('笔趣阁345未返回搜索结果页');
  const books: RemoteBook[] = [];
  const seen = new Set<string>();
  for (const row of list.children) {
    if (typeof row === 'string' || row.tag !== 'li' || cls(row, 'fen')) continue;
    const name = elements(row, (node) => cls(node, 'name'))[0];
    const anchor = name && elements(name, (node) => node.tag === 'a')[0];
    const raw = anchor && biquge345BookIdFromUrl(anchor.attrs.href ?? '');
    const title = anchor ? clean(textContent(anchor)) : '';
    const authorNode = elements(row, (node) => cls(node, 'zuo'))[0];
    const author = authorNode ? clean(textContent(authorNode)) : '';
    if (!raw || !title || DAMAGED.test(title + author) || seen.has(raw)) continue;
    seen.add(raw);
    books.push({ id: sourceRef(SITE, raw), title, author, description: '', coverUrl: '',
      sourceId: SITE, sourceName: NAME, resourceUrl: bookUrl(raw) });
  }
  return books.slice(0, 40);
}
export async function biquge345Search(keyword: string, signal?: AbortSignal): Promise<RemoteBook[]> {
  check(signal);
  if (!keyword.trim()) return [];
  const html = await nativeRequestText(`${BASE}/s.php`, signal, 15000, {
    method: 'POST', body: `type=articlename&s=${encodeURIComponent(keyword.trim())}&submit=`, credentials: 'include',
    headers: { Referer: `${BASE}/`, 'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8' },
  });
  check(signal);
  return parseBiquge345Search(html);
}

export function parseBiquge345Catalog(raw: string, html: string): RemoteCatalog {
  bookUrl(raw);
  const root = parseHtml(html);
  const meta = (property: string) => elements(root, (node) => node.tag === 'meta' && node.attrs.property === property)[0]?.attrs.content ?? '';
  if (biquge345BookIdFromUrl(meta('og:novel:read_url')) !== raw) throw new Error('笔趣阁345目录与书籍不一致');
  const title = clean(meta('og:novel:book_name'));
  const author = clean(meta('og:novel:author'));
  if (!title || DAMAGED.test(title + author)) throw new Error('笔趣阁345目录书名或作者无效');
  const lists = elements(root, (node) => node.tag === 'ul' && cls(node, 'info'));
  const chapters: RemoteCatalog['chapters'] = [];
  const seen = new Map<string, string>();
  for (const list of lists) for (const anchor of elements(list, (node) => node.tag === 'a')) {
    const path = chapterPath(anchor.attrs.href ?? '', bookUrl(raw));
    if (!path || path.book !== raw || path.page !== 1) throw new Error('笔趣阁345目录含无效或跨书章节');
    // The visible link may be shortened; its title attribute supplies the full chapter name.
    const chapterTitle = clean(anchor.attrs.title || textContent(anchor));
    if (!chapterTitle || DAMAGED.test(chapterTitle)) throw new Error('笔趣阁345章节名无效');
    const id = sourceRef(SITE, `${raw}_${path.chapter}`);
    if (seen.has(id)) {
      if (seen.get(id) !== chapterTitle) throw new Error('笔趣阁345目录重复章节标题冲突');
      continue;
    }
    seen.set(id, chapterTitle); chapters.push({ id, title: chapterTitle });
  }
  if (!chapters.length || chapters.length > 30000) throw new Error('笔趣阁345没有完整可读目录');
  const pagers = elements(root, (node) => /(?:^|[\s_-])(?:pagination|pager|pages|pagebar|page-list)(?:$|[\s_-])/i
    .test(`${node.attrs.id ?? ''} ${node.attrs.class ?? ''}`));
  const pageLinks = elements(root, (node) => node.tag === 'a' && !!node.attrs.href).some((anchor) => {
    if (/下一页|下页|上一页|末页|尾页/.test(clean(textContent(anchor)))) return true;
    try {
      const url = new URL(anchor.attrs.href, bookUrl(raw));
      if (!['xbiquge345.com', 'www.xbiquge345.com'].includes(url.hostname)) return false;
      return new RegExp(`^/(?:book|shu)/${raw}/index_[0-9]+\\.html$`).test(url.pathname)
        || (new RegExp(`^/(?:book|shu)/${raw}/$`).test(url.pathname)
          && [...url.searchParams.keys()].some((key) => /^(?:page|p|pagenum)$/i.test(key)));
    } catch { return false; }
  });
  if (pagers.length || pageLinks) {
    throw new Error('笔趣阁345目录分页尚未支持，已停止读取');
  }
  return { title, author, chapters, sourceId: SITE, sourceName: NAME };
}
export async function biquge345Catalog(raw: string, signal?: AbortSignal): Promise<RemoteCatalog> {
  check(signal);
  const html = await nativeRequestText(bookUrl(raw), signal, 25000, { credentials: 'include' });
  check(signal); return parseBiquge345Catalog(raw, html);
}

export function parseBiquge345Chapter(raw: string, chapter: string, page: number, html: string, expectedTitle: string)
  : DecodedReaderChapter & { nextUrl?: string; totalPages?: number } {
  const root = parseHtml(html);
  const container = elements(root, (node) => node.attrs.id === 'neirong')[0];
  const heading = container && elements(container, (node) => node.tag === 'h1')[0];
  const headingText = heading ? clean(textContent(heading)) : '';
  const title = headingText.replace(/[（(]\s*第\s*\d+\s*\/\s*\d+\s*页\s*[)）]/g, '').trim();
  const content = container && elements(container, (node) => node.attrs.id?.trim() === 'txt' || cls(node, 'txt'))[0];
  if (!title || !content || titleKey(title) !== titleKey(expectedTitle)) throw new Error('笔趣阁345正文标题与目录不一致或正文缺失');
  const body = paragraphText(content);
  let totalPages: number | undefined;
  for (const marker of `${headingText}\n${body}`.matchAll(/第\s*(\d+)\s*\/\s*(\d+)\s*页/g)) {
    const current = Number(marker[1]), total = Number(marker[2]);
    if (current !== page || total < current || total > 50 || (totalPages !== undefined && totalPages !== total)) {
      throw new Error('笔趣阁345正文分页声明与请求页序不一致');
    }
    totalPages = total;
  }
  const text = body.split(/\n+/).map((line) => line.trim())
    .filter((line) => line && !/^一秒记住【笔趣阁小说网】/.test(line) && titleKey(line) !== titleKey(title)
      && !/^[（(]?\s*第\s*\d+\s*\/\s*\d+\s*页\s*[)）]?$/.test(line)).join('\n\n');
  if (text.length < 100 || DAMAGED.test(text) || /验证码|系统检测到异常|访问过于频繁/.test(text)) throw new Error('笔趣阁345正文无效或损坏');
  let nextUrl: string | undefined;
  const futurePages = new Map<number, string>();
  for (const anchor of elements(root, (node) => node.tag === 'a' && !!node.attrs.href)) {
    const isNext = /下一页|下页/.test(clean(textContent(anchor)));
    const next = chapterPath(anchor.attrs.href ?? '', `${BASE}/chapter/${raw}/${chapter}${page > 1 ? `_${page}` : ''}.html`);
    if (isNext && (!next || next.book !== raw || next.chapter !== chapter || next.page !== page + 1)) {
      throw new Error('笔趣阁345正文分页不属于当前章节或页序异常');
    }
    if (next && next.book === raw && next.chapter === chapter && next.page > page) {
      if (next.page > 50 || (totalPages !== undefined && next.page > totalPages)) throw new Error('笔趣阁345正文分页超出声明范围');
      futurePages.set(next.page, next.url);
    }
  }
  if (futurePages.size && !futurePages.has(page + 1)) throw new Error('笔趣阁345正文分页缺少连续下一页');
  nextUrl = futurePages.get(page + 1);
  if (totalPages !== undefined && ((page < totalPages && !nextUrl) || (page === totalPages && nextUrl))) {
    throw new Error('笔趣阁345正文分页不完整，已停止保存');
  }
  if (/本章未完|请点击下一页继续阅读/.test(text) && !nextUrl) throw new Error('笔趣阁345正文分页无法确认，已停止保存');
  return { title, text, nextUrl, totalPages };
}
export async function biquge345Chapter(raw: string, chapterRaw: string, expectedTitle: string,
  signal?: AbortSignal): Promise<DecodedReaderChapter> {
  const match = /^([0-9]{1,12})_([0-9]{1,12})$/.exec(chapterRaw);
  if (!match || match[1] !== raw) throw new Error('笔趣阁345章节不属于此书籍');
  const texts: string[] = [];
  let title = '';
  let totalPages: number | undefined;
  let url: string | undefined = `${BASE}/chapter/${raw}/${match[2]}.html`;
  for (let page = 1; url; page += 1) {
    check(signal);
    if (page > 50) throw new Error('笔趣阁345正文分页过多');
    const html = await nativeRequestText(url, signal, 25000, { credentials: 'include', headers: { Referer: bookUrl(raw) } });
    check(signal);
    const parsed = parseBiquge345Chapter(raw, match[2], page, html, expectedTitle);
    if (parsed.totalPages !== undefined) {
      if (totalPages !== undefined && totalPages !== parsed.totalPages) throw new Error('笔趣阁345正文各页总页数不一致');
      totalPages = parsed.totalPages;
    }
    if (totalPages !== undefined && ((!parsed.nextUrl && page < totalPages) || (parsed.nextUrl && page >= totalPages))) {
      throw new Error('笔趣阁345正文分页不完整，已停止保存');
    }
    title = title || parsed.title; texts.push(parsed.text); url = parsed.nextUrl;
  }
  return { title, text: texts.join('\n\n') };
}
