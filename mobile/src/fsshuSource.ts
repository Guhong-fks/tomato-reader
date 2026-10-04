import { nativeRequestText } from './nativeHttp';
import { elements, parseHtml, paragraphText, textContent, type HtmlNode } from './htmlTree';
import { sourceRef } from './sourceIdentity';
import type { RemoteBook, RemoteCatalog } from './tomatoApi';
import type { DecodedReaderChapter } from './readerContent';

const BASE = 'https://www.fsshu.com';
const SOURCE = 'fsshu';
const NAME = '笔趣阁（fsshu）';
const BOOK_ID = /^[0-9]{1,12}_[0-9]{1,12}$/;
const CHAPTER_ID = /^c[0-9]{1,14}$/;
const DAMAGED = /[\uE000-\uF8FF\uFFFD\u{F0000}-\u{FFFFD}\u{100000}-\u{10FFFD}]/u;
const clean = (value: string) => value.replace(/[\s\u00a0]+/g, ' ').trim();
const hasClass = (node: HtmlNode, name: string) => (node.attrs.class ?? '').split(/\s+/).includes(name);

function check(signal?: AbortSignal) { if (signal?.aborted) throw new Error('请求已取消'); }
function validBook(raw: string) { return BOOK_ID.test(raw); }
function bookUrl(raw: string) {
  if (!validBook(raw)) throw new Error('笔趣阁（fsshu）书籍 ID 无效');
  return `${BASE}/biquge/${raw}/`;
}
function strictUrl(value: string, base = BASE): URL | undefined {
  try {
    const url = new URL(value, base);
    if (!['http:', 'https:'].includes(url.protocol) || url.hostname !== 'www.fsshu.com' || url.username
      || url.password || url.port || url.search || url.hash) return;
    return url;
  } catch { return; }
}
export function fsshuBookIdFromUrl(value: string): string | undefined {
  const url = strictUrl(value);
  return url && /^\/biquge\/([0-9]{1,12}_[0-9]{1,12})\/$/.exec(url.pathname)?.[1];
}
function coverUrl(value: string): string {
  const url = strictUrl(value);
  return url ? url.href : '';
}

export function parseFsshuSearch(html: string): RemoteBook[] {
  const root = parseHtml(html);
  const rows = elements(root, node => node.tag === 'dl' && elements(node, child => child.tag === 'dt').length > 0);
  if (!rows.length && !/搜索结果/.test(html)) throw new Error('笔趣阁（fsshu）搜索页无效');
  const results: RemoteBook[] = [];
  const seen = new Set<string>();
  for (const row of rows) {
    // Only the h3 book link qualifies. The latest-chapter link elsewhere in each card is ignored.
    const heading = elements(row, node => node.tag === 'h3')[0];
    const anchor = heading && elements(heading, node => node.tag === 'a')[0];
    let raw: string | undefined;
    try { if (anchor) raw = fsshuBookIdFromUrl(new URL(anchor.attrs.href ?? '', BASE).href); } catch { /* Ignore malformed cards. */ }
    const title = clean(anchor ? textContent(anchor).replace(/^\[[^\]]+\]\s*/, '') : '');
    if (!raw || !title || seen.has(raw)) continue;
    const authorRow = elements(row, node => node.tag === 'dd' && hasClass(node, 'book_other'))
      .find(node => /^作者\s*[：:]/.test(textContent(node)));
    const author = clean(authorRow ? (elements(authorRow, node => node.tag === 'span')[0]
      ? textContent(elements(authorRow, node => node.tag === 'span')[0]) : textContent(authorRow).replace(/^作者\s*[：:]\s*/, '')) : '');
    const image = elements(row, node => node.tag === 'img')[0];
    if (DAMAGED.test(title + author)) continue;
    seen.add(raw);
    results.push({ id: sourceRef(SOURCE, raw), title, author, description: '',
      coverUrl: coverUrl(image?.attrs.src ?? ''), sourceId: SOURCE, sourceName: NAME, resourceUrl: bookUrl(raw) });
  }
  return results.slice(0, 40);
}
export async function fsshuSearch(keyword: string, signal?: AbortSignal): Promise<RemoteBook[]> {
  check(signal);
  if (!keyword.trim()) return [];
  const url = `${BASE}/search.php?q=${encodeURIComponent(keyword.trim())}`;
  const html = await nativeRequestText(url, signal);
  check(signal);
  return parseFsshuSearch(html);
}

type Page = { title: string; chapters: Array<{ rawId: string; title: string }>; pages: number[]; pagePosition?: { current: number; total: number } };
export function parseFsshuCatalogPage(raw: string, html: string): Page {
  bookUrl(raw);
  const root = parseHtml(html);
  const meta = (key: string) => elements(root, node => node.tag === 'meta' && node.attrs.property === key)[0]?.attrs.content ?? '';
  const readUrl = meta('og:novel:read_url');
  let readBookId: string | undefined;
  try { if (readUrl) readBookId = fsshuBookIdFromUrl(new URL(readUrl, BASE).href); } catch { /* Invalid canonical URL. */ }
  if (readBookId !== raw) throw new Error('笔趣阁（fsshu）目录与书籍不一致');
  const title = clean(meta('og:novel:book_name'));
  const author = clean(meta('og:novel:author'));
  if (!title || DAMAGED.test(title + author)) throw new Error('笔趣阁（fsshu）书名或作者无效');
  const list = elements(root, node => node.tag === 'div' && hasClass(node, 'book_list2'))[0];
  if (!list) throw new Error('笔趣阁（fsshu）目录结构无效');
  const chapters: Page['chapters'] = [];
  for (const anchor of elements(list, node => node.tag === 'a' && !!node.attrs.href)) {
    const url = strictUrl(anchor.attrs.href, bookUrl(raw));
    const match = url && new RegExp(`^/biquge/${raw}/(c[0-9]{1,14})\\.html$`).exec(url.pathname);
    const name = clean(textContent(anchor));
    if (!match || !name) throw new Error('笔趣阁（fsshu）目录含其他书籍或无效章节链接');
    if (DAMAGED.test(name)) throw new Error('笔趣阁（fsshu）目录章节含损坏字符');
    chapters.push({ rawId: match[1], title: name });
  }
  const pages: number[] = [];
  let pagePosition: Page['pagePosition'];
  for (const anchor of elements(root, node => node.tag === 'a' && hasClass(node, 'page-link') && !node.attrs.href)) {
    const label = clean(textContent(anchor));
    const position = /^(\d+)\/(\d+)$/.exec(label);
    if (!position) throw new Error('笔趣阁（fsshu）目录分页无法安全识别');
    const current = Number(position[1]), total = Number(position[2]);
    if (current < 1 || total < current || total > 50 || (pagePosition && (pagePosition.current !== current || pagePosition.total !== total))) {
      throw new Error('笔趣阁（fsshu）目录分页声明无效');
    }
    pagePosition = { current, total };
  }
  const pageAnchors = elements(root, node => node.tag === 'a' && !!node.attrs.href
    && (hasClass(node, 'page-link') || hasClass(node.parent ?? node, 'page-item')));
  for (const anchor of pageAnchors) {
    const url = strictUrl(anchor.attrs.href, bookUrl(raw));
    const match = url && new RegExp(`^/biquge/${raw}/index_([0-9]+)\\.html$`).exec(url.pathname);
    const page = match ? Number(match[1]) : NaN;
    if (!match || page < 1 || page > 50) throw new Error('笔趣阁（fsshu）目录分页无法安全识别');
    pages.push(page);
  }
  if (!chapters.length) throw new Error('笔趣阁（fsshu）目录没有章节');
  return { title, chapters, pages, pagePosition };
}

export function parseFsshuCatalog(raw: string, htmlPages: string[]): RemoteCatalog {
  bookUrl(raw);
  if (!htmlPages.length || htmlPages.length > 50) throw new Error('笔趣阁（fsshu）目录分页超出上限');
  const parsed = htmlPages.map(html => parseFsshuCatalogPage(raw, html));
  const pageNumbers = [...new Set(parsed[0].pages)].sort((a, b) => a - b);
  if (pageNumbers.length && (pageNumbers.length !== htmlPages.length || pageNumbers[0] !== 1
    || pageNumbers.some((n, i) => n !== i + 1))) throw new Error('笔趣阁（fsshu）目录分页不完整');
  if (parsed.some(page => {
    const declared = [...new Set(page.pages)].sort((a, b) => a - b);
    return declared.length !== pageNumbers.length || declared.some((n, i) => n !== pageNumbers[i]);
  })) throw new Error('笔趣阁（fsshu）目录分页声明不一致');
  const declaredTotals = new Set(parsed.map(page => page.pagePosition?.total).filter((total): total is number => total !== undefined));
  if (declaredTotals.size > 1 || parsed.some((page, index) => page.pagePosition
    && (page.pagePosition.current !== index + 1 || (pageNumbers.length && page.pagePosition.total !== pageNumbers.length)))) {
    throw new Error('笔趣阁（fsshu）目录分页声明不一致');
  }
  if (declaredTotals.size === 1 && [...declaredTotals][0] !== htmlPages.length) throw new Error('笔趣阁（fsshu）目录分页不完整');
  const title = parsed[0].title;
  if (parsed.some(page => page.title !== title)) throw new Error('笔趣阁（fsshu）目录分页书名不一致');
  const chapters: RemoteCatalog['chapters'] = [];
  const seen = new Map<string, string>();
  for (const page of parsed) for (const chapter of page.chapters) {
    const prior = seen.get(chapter.rawId);
    if (prior !== undefined) {
      if (prior !== chapter.title) throw new Error('笔趣阁（fsshu）目录章节重复且标题冲突');
      continue;
    }
    seen.set(chapter.rawId, chapter.title);
    chapters.push({ id: sourceRef(SOURCE, `${raw}_${chapter.rawId}`), title: chapter.title });
  }
  if (!chapters.length) throw new Error('笔趣阁（fsshu）目录没有章节');
  return { title, author: clean(elements(parseHtml(htmlPages[0]), node => node.tag === 'meta' && node.attrs.property === 'og:novel:author')[0]?.attrs.content ?? ''), sourceId: SOURCE, sourceName: NAME, chapters };
}
export async function fsshuCatalog(raw: string, signal?: AbortSignal): Promise<RemoteCatalog> {
  const firstUrl = bookUrl(raw);
  check(signal);
  const firstHtml = await nativeRequestText(firstUrl, signal);
  check(signal);
  const first = parseFsshuCatalogPage(raw, firstHtml);
  const pageNumbers = [...new Set(first.pages)].sort((a, b) => a - b);
  if (pageNumbers.length && (pageNumbers[0] !== 1 || pageNumbers.some((n, i) => n !== i + 1) || pageNumbers.length > 50)) {
    throw new Error('笔趣阁（fsshu）目录分页无法安全识别');
  }
  const htmlPages = [firstHtml];
  for (let page = 2; page <= pageNumbers.length; page += 1) {
    check(signal);
    const url = `${BASE}/biquge/${raw}/index_${page}.html`;
    const html = await nativeRequestText(url, signal);
    check(signal);
    htmlPages.push(html);
  }
  return parseFsshuCatalog(raw, htmlPages);
}

function normalizedTitle(value: string): string {
  return clean(value).replace(/-《[^》]*》\s*$/, '').replace(/[\s—-]+$/, '').trim();
}
export function parseFsshuChapter(html: string, expectedTitle: string, rawBookId: string, rawChapterId: string): DecodedReaderChapter {
  bookUrl(rawBookId);
  if (!CHAPTER_ID.test(rawChapterId)) throw new Error('笔趣阁（fsshu）章节 ID 无效');
  const root = parseHtml(html);
  const heading = elements(root, node => node.tag === 'h1')[0];
  const title = normalizedTitle(heading ? textContent(heading) : '');
  const expected = normalizedTitle(expectedTitle);
  if (!title || title !== expected) throw new Error('笔趣阁（fsshu）正文标题与目录不一致');
  const article = elements(root, node => node.tag === 'article')[0];
  if (!article) throw new Error('笔趣阁（fsshu）正文缺失');
  const excluded = (node: HtmlNode) => {
    const label = `${node.attrs.id ?? ''} ${node.attrs.class ?? ''}`.toLowerCase();
    return /(^|[\s_-])(ad|ads|advert)([\s_-]|$)/.test(label);
  };
  const copy = (node: HtmlNode): HtmlNode => ({ ...node, children: node.children.filter(child => typeof child === 'string' || !excluded(child)).map(child => typeof child === 'string' ? child : copy(child)) });
  let text = paragraphText(copy(article)).replace(/第\(\d+\/\d+\)页/g, '').replace(/^(?:笔趣阁|www\.fsshu\.com).*$/gim, '').trim();
  if (text.length < 100 || DAMAGED.test(title + text) || /验证码|正在验证浏览器|访问过于频繁/i.test(text)) throw new Error('笔趣阁（fsshu）正文无效或损坏');
  const chapterPagePattern = new RegExp(`^/biquge/${rawBookId}/${rawChapterId}_[2-9][0-9]?\\.html$`);
  const sameChapterPage = elements(root, node => node.tag === 'a' && !!node.attrs.href).some(anchor => {
    const url = strictUrl(anchor.attrs.href, `${bookUrl(rawBookId)}${rawChapterId}.html`);
    return !!url && chapterPagePattern.test(url.pathname);
  });
  if (sameChapterPage || /第\(\d+\/\d+\)页/.test(paragraphText(article))
    || elements(root, node => node.tag === 'a' && /^(?:下一页|下页)$/.test(clean(textContent(node)))).length) {
    throw new Error('笔趣阁（fsshu）正文分页尚未支持，已停止保存');
  }
  return { title, text };
}
export async function fsshuChapter(rawBookId: string, rawChapterId: string, fallbackTitle: string, signal?: AbortSignal): Promise<DecodedReaderChapter> {
  if (!validBook(rawBookId) || !new RegExp(`^${rawBookId}_(c[0-9]{1,14})$`).test(rawChapterId)) throw new Error('笔趣阁（fsshu）章节不属于此书籍');
  const chapter = rawChapterId.slice(rawBookId.length + 1);
  const url = `${bookUrl(rawBookId)}${chapter}.html`;
  check(signal);
  const html = await nativeRequestText(url, signal);
  check(signal);
  return parseFsshuChapter(html, fallbackTitle, rawBookId, chapter);
}
