import { elements, parseHtml, textContent, type HtmlNode } from './htmlTree';
import { sourceRef } from './sourceIdentity';
import type { RemoteBook, RemoteCatalog } from './tomatoApi';
import type { DecodedReaderChapter } from './readerContent';
import { createSiteEngine } from './nativeSourceEngine';
import { nativeSiteRules } from './nativeSourceRules';

const SITE_RULE = nativeSiteRules.shucheng51;
const SITE = createSiteEngine(SITE_RULE);
const BASE = SITE_RULE.origin;
const SOURCE = SITE_RULE.id;
const NAME = SITE_RULE.name;
const CHAPTER_ID = /^[0-9]{1,12}$/;
const DAMAGED = /[\uE000-\uF8FF\uFFFD]/;
const clean = (value: string) => value.replace(/[\s\u00a0]+/g, ' ').trim();
const hasClass = (node: HtmlNode, name: string) => (node.attrs.class ?? '').split(/\s+/).includes(name);

const check = SITE.check;
const validBook = SITE.validBookId;
const bookUrl = SITE.bookUrl;
const strictUrl = SITE.strictUrl;
const BOOK_PATH = /^\/([a-z]{1,20})\/([a-z0-9-]{1,40})$/;
export function shucheng51BookIdFromUrl(value: string): string | undefined {
  const url = strictUrl(value, BASE);
  if (!url) return undefined;
  const match = BOOK_PATH.exec(url.pathname);
  if (!match) return undefined;
  const raw = `${match[1]}_${match[2]}`;
  return validBook(raw) ? raw : undefined;
}

export function parseShucheng51Search(html: string): RemoteBook[] {
  const root = parseHtml(html);
  const box = elements(root, node => node.tag === 'div' && hasClass(node, 'search_result'))[0];
  if (!box) throw new Error('无忧书城搜索页无效');
  const results: RemoteBook[] = [];
  const seen = new Set<string>();
  for (const item of elements(box, node => node.tag === 'li')) {
    // Only the h3 book link qualifies; related-search links live outside this list.
    const anchor = elements(item, node => node.tag === 'a' && elements(node, child => child.tag === 'h3').length > 0)[0];
    let raw: string | undefined;
    try { if (anchor) raw = shucheng51BookIdFromUrl(new URL(anchor.attrs.href ?? '', BASE).href); } catch { /* Ignore malformed cards. */ }
    const title = clean(anchor ? textContent(anchor) : '');
    if (!raw || !title || seen.has(raw)) continue;
    if (DAMAGED.test(title)) continue;
    seen.add(raw);
    const summary = elements(item, node => node.tag === 'p')[0];
    results.push({ id: sourceRef(SOURCE, raw), title, author: '', description: summary ? textContent(summary) : '',
      coverUrl: '', sourceId: SOURCE, sourceName: NAME, resourceUrl: bookUrl(raw) });
  }
  return results.slice(0, 40);
}
export async function shucheng51Search(keyword: string, signal?: AbortSignal): Promise<RemoteBook[]> {
  check(signal, '搜索已取消');
  if (!keyword.trim()) return [];
  const html = await SITE.requestText(`${BASE}/search?q=${encodeURIComponent(keyword.trim())}`, signal, 25000, {}, '搜索已取消');
  return parseShucheng51Search(html);
}

export function parseShucheng51Catalog(raw: string, html: string): RemoteCatalog {
  const bookPage = bookUrl(raw);
  const bookPath = new URL(bookPage).pathname;
  const root = parseHtml(html);
  const titleNode = elements(root, node => node.tag === 'h1' && hasClass(node, 'book-title'))[0];
  const title = clean(titleNode ? textContent(titleNode) : '');
  const meta = elements(root, node => node.tag === 'div' && hasClass(node, 'book-meta'))[0];
  const authorAnchor = meta && elements(meta, node => node.tag === 'a' && /\/author\//.test(node.attrs.href ?? ''))[0];
  const author = clean(authorAnchor ? textContent(authorAnchor) : '');
  if (!title || DAMAGED.test(title + author)) throw new Error('无忧书城目录书名或作者无效');
  const toc = elements(root, node => node.tag === 'ul' && hasClass(node, 'category-toc-list'))[0];
  if (!toc) throw new Error('无忧书城目录结构无效');
  const chapters: RemoteCatalog['chapters'] = [];
  const seen = new Set<string>();
  for (const anchor of elements(toc, node => node.tag === 'a' && !!node.attrs.href)) {
    const url = strictUrl(anchor.attrs.href, bookPage);
    const match = url && new RegExp(`^${bookPath}/([0-9]{1,12})\\.html$`).exec(url.pathname);
    const name = clean(textContent(anchor));
    if (!match || !name) throw new Error('无忧书城目录含其他书籍或无效章节链接');
    if (DAMAGED.test(name)) throw new Error('无忧书城目录章节含损坏字符');
    if (seen.has(match[1])) throw new Error('无忧书城目录章节重复');
    seen.add(match[1]);
    chapters.push({ id: sourceRef(SOURCE, `${raw}_${match[1]}`), title: name });
  }
  if (!chapters.length) throw new Error('无忧书城目录没有章节');
  return { title, author, sourceId: SOURCE, sourceName: NAME, chapters };
}
export async function shucheng51Catalog(raw: string, signal?: AbortSignal): Promise<RemoteCatalog> {
  if (!validBook(raw)) throw new Error(SITE_RULE.invalidBookIdMessage);
  check(signal, '下载已取消');
  const html = await SITE.requestText(bookUrl(raw), signal, 25000, {}, '下载已取消');
  return parseShucheng51Catalog(raw, html);
}

export function parseShucheng51Chapter(html: string, rawBookId: string, rawChapterId: string,
  expectedTitle: string): DecodedReaderChapter {
  const bookPage = bookUrl(rawBookId);
  const bookPath = new URL(bookPage).pathname;
  if (!CHAPTER_ID.test(rawChapterId)) throw new Error('无忧书城章节 ID 无效');
  const root = parseHtml(html);
  const bookLink = elements(root, node => node.tag === 'a' && hasClass(node, 'chapter-book-link'))[0];
  if (bookLink) {
    const link = strictUrl(bookLink.attrs.href, `${bookPage}/${rawChapterId}.html`);
    if (!link || link.pathname !== bookPath) throw new Error('无忧书城正文与书籍不一致');
  }
  const heading = elements(root, node => node.tag === 'h1' && hasClass(node, 'chapter-title'))[0];
  const title = clean(heading ? textContent(heading) : '');
  if (!title || title !== clean(expectedTitle)) throw new Error('无忧书城正文标题与目录不一致');
  const container = elements(root, node => node.tag === 'div' && node.attrs.id === 'neirong')[0];
  if (!container) throw new Error('无忧书城正文缺失');
  const paragraphs = elements(container, node => node.tag === 'p')
    .map(paragraph => clean(textContent(paragraph))).filter(Boolean);
  const text = paragraphs.join('\n\n');
  if (text.length < 100 || DAMAGED.test(title + text) || /验证码|正在验证浏览器|访问过于频繁/i.test(text)) {
    throw new Error('无忧书城正文无效或损坏');
  }
  const chapterPagePattern = new RegExp(`^/${rawBookId}/${rawChapterId}_[2-9][0-9]?\\.html$`);
  const sameChapterPage = elements(root, node => node.tag === 'a' && !!node.attrs.href).some(anchor => {
    const url = strictUrl(anchor.attrs.href, `${bookPage}/${rawChapterId}.html`);
    return !!url && chapterPagePattern.test(url.pathname);
  });
  if (sameChapterPage) throw new Error('无忧书城正文分页尚未支持，已停止保存');
  return { title, text };
}
export async function shucheng51Chapter(rawBookId: string, rawChapterId: string, fallbackTitle: string,
  signal?: AbortSignal): Promise<DecodedReaderChapter> {
  if (!validBook(rawBookId) || !new RegExp(`^${rawBookId}_([0-9]{1,12})$`).test(rawChapterId)) {
    throw new Error('无忧书城章节不属于此书籍');
  }
  const chapter = rawChapterId.slice(rawBookId.length + 1);
  check(signal, '下载已取消');
  const html = await SITE.requestText(`${bookUrl(rawBookId)}/${chapter}.html`, signal, 25000, {}, '下载已取消');
  return parseShucheng51Chapter(html, rawBookId, chapter, fallbackTitle);
}
