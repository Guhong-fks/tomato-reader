import { elements, parseHtml, textContent, type HtmlNode } from './htmlTree';
import { sourceRef } from './sourceIdentity';
import type { RemoteBook, RemoteCatalog } from './tomatoApi';
import type { DecodedReaderChapter } from './readerContent';
import { createSiteEngine } from './nativeSourceEngine';
import { nativeSiteRules } from './nativeSourceRules';

const SITE_RULE = nativeSiteRules.washai;
const SITE = createSiteEngine(SITE_RULE);
const BASE = SITE_RULE.origin;
const SOURCE = SITE_RULE.id;
const NAME = SITE_RULE.name;
const CHAPTER_ID = /^[0-9]{15,20}$/;
const DAMAGED = /[\uE000-\uF8FF\uFFFD]/;
const clean = (value: string) => value.replace(/[\s ]+/g, ' ').trim();
const hasClass = (node: HtmlNode, name: string) => (node.attrs.class ?? '').split(/\s+/).includes(name);

const check = SITE.check;
const validBook = SITE.validBookId;
const bookUrl = SITE.bookUrl;
const strictUrl = SITE.strictUrl;

export function parseWashaiSearch(html: string): RemoteBook[] {
  const root = parseHtml(html);
  const grid = elements(root, node => node.tag === 'div' && node.attrs.id === 'bookList')[0];
  if (!grid) throw new Error('书海阁搜索页无效');
  const results: RemoteBook[] = [];
  const seen = new Set<string>();
  for (const card of elements(grid, node => node.tag === 'article')) {
    const titleHeading = elements(card, node => node.tag === 'h3' && hasClass(node, 'classBookTitle'))[0];
    const anchor = titleHeading && elements(titleHeading, node => node.tag === 'a' && !!node.attrs.href)[0];
    const url = anchor && strictUrl(anchor.attrs.href, BASE);
    const match = url && /^\/book\/([0-9]{15,20})\.html$/.exec(url.pathname);
    const title = clean(anchor ? textContent(anchor) : '');
    if (!match || !title || seen.has(match[1])) continue;
    if (DAMAGED.test(title)) continue;
    seen.add(match[1]);
    const authorParagraph = elements(card, node => node.tag === 'p' && hasClass(node, 'classBookAuthor'))[0];
    const author = clean(authorParagraph ? textContent(authorParagraph).replace(/^作者[:：]/, '') : '');
    const descriptionParagraph = elements(card, node => node.tag === 'p' && hasClass(node, 'classBookDesc'))[0];
    const description = clean(descriptionParagraph ? textContent(descriptionParagraph) : '');
    const coverImage = elements(card, node => node.tag === 'img' && !!node.attrs.src)[0];
    let coverUrl = '';
    if (coverImage) {
      try { coverUrl = new URL(coverImage.attrs.src, BASE).href; } catch { /* Ignore malformed covers. */ }
    }
    results.push({ id: sourceRef(SOURCE, match[1]), title, author, description, coverUrl,
      sourceId: SOURCE, sourceName: NAME, resourceUrl: bookUrl(match[1]) });
  }
  return results.slice(0, 40);
}
export async function washaiSearch(keyword: string, signal?: AbortSignal): Promise<RemoteBook[]> {
  check(signal, '搜索已取消');
  if (!keyword.trim()) return [];
  const html = await SITE.requestText(`${BASE}/book/bookclass.html?k=${encodeURIComponent(keyword.trim())}`,
    signal, 25000, {}, '搜索已取消');
  return parseWashaiSearch(html);
}

function parseWashaiIndexPage(raw: string, html: string): { chapters: { rawId: string; title: string }[]; pageUrls: string[] } {
  const root = parseHtml(html);
  const list = elements(root, node => node.tag === 'ul' && node.attrs.id === 'bookIndexList')[0];
  if (!list) throw new Error('书海阁目录结构无效');
  const chapters: { rawId: string; title: string }[] = [];
  const chapterPath = new RegExp(`^/book/${raw}/([0-9]{15,20})\\.html$`);
  for (const anchor of elements(list, node => node.tag === 'a' && !!node.attrs.href)) {
    const url = strictUrl(anchor.attrs.href, BASE);
    const match = url && chapterPath.exec(url.pathname);
    const name = clean(textContent(anchor)).replace(/\s*\[免费\]\s*/g, '').trim();
    if (!match || !name) throw new Error('书海阁目录含其他书籍或无效章节链接');
    if (DAMAGED.test(name)) throw new Error('书海阁目录章节含损坏字符');
    chapters.push({ rawId: match[1], title: name });
  }
  if (!chapters.length) throw new Error('书海阁目录没有章节');
  const pageUrls: string[] = [];
  const pagePath = new RegExp(`^/book/indexList/${raw}/([2-9][0-9]{0,3})\\.html$`);
  for (const link of elements(root, node => node.tag === 'link' && (node.attrs.rel ?? '') === 'next' && !!node.attrs.href)) {
    const url = strictUrl(link.attrs.href, BASE);
    if (url && pagePath.test(url.pathname)) pageUrls.push(`${BASE}${url.pathname}`);
  }
  for (const anchor of elements(root, node => node.tag === 'a' && hasClass(node, 'pgBtn') && !!node.attrs.href)) {
    const url = strictUrl(anchor.attrs.href, BASE);
    if (url && pagePath.test(url.pathname)) pageUrls.push(`${BASE}${url.pathname}`);
  }
  return { chapters, pageUrls };
}

export async function washaiCatalog(raw: string, signal?: AbortSignal): Promise<RemoteCatalog> {
  if (!validBook(raw)) throw new Error(SITE_RULE.invalidBookIdMessage);
  check(signal, '下载已取消');
  const firstUrl = `${BASE}/book/indexList-${raw}.html`;
  const firstHtml = await SITE.requestText(firstUrl, signal, 25000, {}, '下载已取消');
  const firstRoot = parseHtml(firstHtml);
  const heading = elements(firstRoot, node => node.tag === 'h1' && node.attrs.id === 'bookName')[0];
  const title = clean(heading ? textContent(heading) : '');
  const authorAnchor = elements(firstRoot, node => node.tag === 'a' && node.attrs.id === 'bookAuthor')[0];
  const author = clean(authorAnchor ? textContent(authorAnchor) : '');
  if (!title || DAMAGED.test(title + author)) throw new Error('书海阁目录书名或作者无效');
  const chapters = new Map<string, string>();
  const seen = new Set([firstUrl]);
  const firstPage = parseWashaiIndexPage(raw, firstHtml);
  for (const item of firstPage.chapters) {
    if (chapters.has(item.rawId)) throw new Error('书海阁目录章节重复');
    chapters.set(item.rawId, item.title);
  }
  const pending = [...firstPage.pageUrls];
  while (pending.length) {
    const url = pending.shift()!;
    if (seen.has(url)) continue;
    if (seen.size >= 100) throw new Error('书海阁目录分页过多，已停止读取');
    seen.add(url);
    const parsed = parseWashaiIndexPage(raw, await SITE.requestText(url, signal, 25000, {}, '下载已取消'));
    for (const item of parsed.chapters) {
      if (chapters.has(item.rawId)) throw new Error('书海阁目录章节重复');
      chapters.set(item.rawId, item.title);
    }
    pending.push(...parsed.pageUrls.filter((page) => !seen.has(page)));
  }
  return { title, author, sourceId: SOURCE, sourceName: NAME,
    chapters: [...chapters.entries()].map(([rawId, name]) => ({ id: sourceRef(SOURCE, `${raw}_${rawId}`), title: name })) };
}

export function parseWashaiChapter(html: string, rawBookId: string, rawChapterId: string,
  expectedTitle: string): DecodedReaderChapter {
  if (!CHAPTER_ID.test(rawChapterId)) throw new Error('书海阁章节 ID 无效');
  const root = parseHtml(html);
  const bookInput = elements(root, node => node.tag === 'input' && node.attrs.id === 'bookId')[0];
  if (bookInput && bookInput.attrs.value !== rawBookId) throw new Error('书海阁正文与书籍不一致');
  const titleSpan = elements(root, node => node.tag === 'span' && node.attrs.id === 'indexName')[0];
  const title = clean(titleSpan ? textContent(titleSpan) : '');
  if (!title || title !== clean(expectedTitle)) throw new Error('书海阁正文标题与目录不一致');
  const body = elements(root, node => node.tag === 'div' && hasClass(node, 'readChapterAppendBody'))[0];
  if (!body) {
    if (/此章为VIP章节|需要订阅/.test(html)) throw new Error('书海阁此章节需要订阅后才能阅读');
    throw new Error('书海阁正文缺失');
  }
  const paragraphs = elements(body, node => node.tag === 'p')
    .map(paragraph => clean(textContent(paragraph))).filter(Boolean);
  const text = paragraphs.join('\n\n');
  if (text.length < 100 || DAMAGED.test(title + text) || /验证码|正在验证浏览器|访问过于频繁/i.test(text)) {
    throw new Error('书海阁正文无效或损坏');
  }
  // Same-chapter pager links or labels mean the text continues on another page;
  // refuse explicitly instead of silently saving a truncated chapter.
  const chapterPagePattern = new RegExp(`^/book/${rawBookId}/${rawChapterId}_[2-9][0-9]{0,2}\\.html$`);
  const sameChapterPage = elements(root, node => node.tag === 'a' && !!node.attrs.href).some(anchor => {
    const url = strictUrl(anchor.attrs.href, `${BASE}/book/${rawBookId}/${rawChapterId}.html`);
    return !!url && chapterPagePattern.test(url.pathname);
  });
  if (sameChapterPage || elements(root, node => node.tag === 'a' && /^(?:下一页|下页)$/.test(clean(textContent(node)))).length) {
    throw new Error('书海阁正文分页尚未支持，已停止保存');
  }
  return { title, text };
}

export async function washaiChapter(rawBookId: string, rawChapterId: string, fallbackTitle: string,
  signal?: AbortSignal): Promise<DecodedReaderChapter> {
  if (!validBook(rawBookId) || !new RegExp(`^${rawBookId}_([0-9]{15,20})$`).test(rawChapterId)) {
    throw new Error('书海阁章节不属于此书籍');
  }
  const chapter = rawChapterId.slice(rawBookId.length + 1);
  check(signal, '下载已取消');
  const html = await SITE.requestText(`${BASE}/book/${rawBookId}/${chapter}.html`, signal, 25000, {}, '下载已取消');
  return parseWashaiChapter(html, rawBookId, chapter, fallbackTitle);
}
