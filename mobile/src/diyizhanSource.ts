import { elements, parseHtml, textContent, type HtmlNode } from './htmlTree';
import { sourceRef } from './sourceIdentity';
import type { RemoteBook, RemoteCatalog } from './tomatoApi';
import type { DecodedReaderChapter } from './readerContent';
import { createSiteEngine } from './nativeSourceEngine';
import { nativeSiteRules } from './nativeSourceRules';

const SITE_RULE = nativeSiteRules.diyizhan;
const SITE = createSiteEngine(SITE_RULE);
const BASE = SITE_RULE.origin;
const SOURCE = SITE_RULE.id;
const NAME = SITE_RULE.name;
const CHAPTER_ID = /^[0-9]{1,12}$/;
const DAMAGED = /[\uE000-\uF8FF\uFFFD]/;
const clean = (value: string) => value.replace(/[\s ]+/g, ' ').trim();
const hasClass = (node: HtmlNode, name: string) => (node.attrs.class ?? '').split(/\s+/).includes(name);

const check = SITE.check;
const validBook = SITE.validBookId;
const bookUrl = SITE.bookUrl;
const strictUrl = SITE.strictUrl;

export function parseDiyizhanSearch(html: string): RemoteBook[] {
  const root = parseHtml(html);
  const table = elements(root, node => node.tag === 'div' && hasClass(node, 'alice-table-list'))[0];
  if (!table) throw new Error('第一站搜索页无效');
  const results: RemoteBook[] = [];
  const seen = new Set<string>();
  for (const row of elements(table, node => node.tag === 'ul')) {
    const cell = elements(row, node => node.tag === 'li' && hasClass(node, 'two'))[0];
    const anchor = cell && elements(cell, node => node.tag === 'a' && !!node.attrs.href)[0];
    const url = anchor && strictUrl(anchor.attrs.href, BASE);
    const match = url && /^\/book\/([0-9]{1,12})\.html$/.exec(url.pathname);
    const title = clean(anchor ? textContent(anchor) : '');
    if (!match || !title || seen.has(match[1])) continue;
    if (DAMAGED.test(title)) continue;
    seen.add(match[1]);
    const authorCell = elements(row, node => node.tag === 'li' && hasClass(node, 'four'))[0];
    const author = clean(authorCell ? textContent(authorCell) : '');
    results.push({ id: sourceRef(SOURCE, match[1]), title, author, description: '', coverUrl: '',
      sourceId: SOURCE, sourceName: NAME, resourceUrl: bookUrl(match[1]) });
  }
  return results.slice(0, 40);
}
export async function diyizhanSearch(keyword: string, signal?: AbortSignal): Promise<RemoteBook[]> {
  check(signal, '搜索已取消');
  if (!keyword.trim()) return [];
  const html = await SITE.requestText(`${BASE}/search/?searchkey=${encodeURIComponent(keyword.trim())}`,
    signal, 25000, {}, '搜索已取消');
  return parseDiyizhanSearch(html);
}

function parseDiyizhanIndexPage(raw: string, html: string): { chapters: { rawId: string; title: string }[]; pageUrls: string[] } {
  const root = parseHtml(html);
  const chapters: { rawId: string; title: string }[] = [];
  const list = elements(root, node => node.tag === 'div' && hasClass(node, 'alice-index-list'))[0];
  if (!list) throw new Error('第一站目录结构无效');
  const chapterPath = new RegExp(`^/book/${raw}/([0-9]{1,12})\\.html$`);
  for (const anchor of elements(list, node => node.tag === 'a' && !!node.attrs.href)) {
    const url = strictUrl(anchor.attrs.href, BASE);
    const match = url && chapterPath.exec(url.pathname);
    const label = elements(anchor, node => node.tag === 'span')[0];
    const name = clean(label ? textContent(label) : textContent(anchor));
    if (!match || !name) throw new Error('第一站目录含其他书籍或无效章节链接');
    if (DAMAGED.test(name)) throw new Error('第一站目录章节含损坏字符');
    chapters.push({ rawId: match[1], title: name });
  }
  if (!chapters.length) throw new Error('第一站目录没有章节');
  const pageUrls: string[] = [];
  const pagePath = new RegExp(`^/index/${raw}/([2-9][0-9]{0,3})/$`);
  for (const option of elements(root, node => node.tag === 'option' && !!node.attrs.value)) {
    const url = strictUrl(option.attrs.value, BASE);
    if (url && pagePath.test(url.pathname)) pageUrls.push(`${BASE}${url.pathname}`);
  }
  for (const anchor of elements(root, node => node.tag === 'a' && !!node.attrs.href)) {
    const url = strictUrl(anchor.attrs.href, BASE);
    if (url && pagePath.test(url.pathname)) pageUrls.push(`${BASE}${url.pathname}`);
  }
  return { chapters, pageUrls };
}

export async function diyizhanCatalog(raw: string, signal?: AbortSignal): Promise<RemoteCatalog> {
  if (!validBook(raw)) throw new Error(SITE_RULE.invalidBookIdMessage);
  check(signal, '下载已取消');
  const firstUrl = `${BASE}/index/${raw}/`;
  const firstHtml = await SITE.requestText(firstUrl, signal, 25000, {}, '下载已取消');
  const firstRoot = parseHtml(firstHtml);
  const head = elements(firstRoot, node => node.tag === 'div' && hasClass(node, 'alice-index-head'))[0];
  const heading = head && elements(head, node => node.tag === 'h1')[0];
  const title = clean(heading ? textContent(heading) : '');
  const authorAnchor = head && elements(head, node => node.tag === 'a' && /\/author\//.test(node.attrs.href ?? ''))[0];
  const author = clean(authorAnchor ? textContent(authorAnchor) : '');
  if (!title || DAMAGED.test(title + author)) throw new Error('第一站目录书名或作者无效');
  const chapters = new Map<string, string>();
  const seen = new Set([firstUrl]);
  const pending = [...parseDiyizhanIndexPage(raw, firstHtml).pageUrls];
  for (const item of parseDiyizhanIndexPage(raw, firstHtml).chapters) {
    if (chapters.has(item.rawId)) throw new Error('第一站目录章节重复');
    chapters.set(item.rawId, item.title);
  }
  while (pending.length) {
    const url = pending.shift()!;
    if (seen.has(url)) continue;
    if (seen.size >= 100) throw new Error('第一站目录分页过多，已停止读取');
    seen.add(url);
    const parsed = parseDiyizhanIndexPage(raw, await SITE.requestText(url, signal, 25000, {}, '下载已取消'));
    for (const item of parsed.chapters) {
      if (chapters.has(item.rawId)) throw new Error('第一站目录章节重复');
      chapters.set(item.rawId, item.title);
    }
    pending.push(...parsed.pageUrls.filter((page) => !seen.has(page)));
  }
  return { title, author, sourceId: SOURCE, sourceName: NAME,
    chapters: [...chapters.entries()].map(([rawId, name]) => ({ id: sourceRef(SOURCE, `${raw}_${rawId}`), title: name })) };
}

export function parseDiyizhanChapter(html: string, rawBookId: string, rawChapterId: string,
  expectedTitle: string): DecodedReaderChapter & { nextPageUrl?: string } {
  if (!CHAPTER_ID.test(rawChapterId)) throw new Error('第一站章节 ID 无效');
  const root = parseHtml(html);
  const heading = elements(root, node => node.tag === 'header' && hasClass(node, 'alice-reader-head'))[0];
  const h1 = heading && elements(heading, node => node.tag === 'h1')[0];
  const title = clean(h1 ? textContent(h1) : '');
  if (!title || title !== clean(expectedTitle)) throw new Error('第一站正文标题与目录不一致');
  const container = elements(root, node => node.tag === 'div' && node.attrs.id === 'rtext')[0];
  if (!container) throw new Error('第一站正文缺失');
  const paragraphs = elements(container, node => node.tag === 'p')
    .map(paragraph => clean(textContent(paragraph))).filter(Boolean);
  const text = paragraphs.join('\n\n');
  if (text.length < 50 || DAMAGED.test(title + text) || /验证码|正在验证浏览器|访问过于频繁/i.test(text)) {
    throw new Error('第一站正文无效或损坏');
  }
  const nextPagePattern = new RegExp(`^/book/${rawBookId}/${rawChapterId}_([2-9][0-9]?)\\.html$`);
  let nextPageUrl: string | undefined;
  for (const anchor of elements(root, node => node.tag === 'a' && node.attrs.id === 'linkNext' && !!node.attrs.href)) {
    const url = strictUrl(anchor.attrs.href, `${BASE}/book/${rawBookId}/${rawChapterId}.html`);
    if (url && nextPagePattern.test(url.pathname)) { nextPageUrl = `${BASE}${url.pathname}`; break; }
  }
  // Labeled pager links must agree with the followed next page; a mismatch or an
  // unresolvable pager means the chapter cannot be confirmed complete.
  for (const anchor of elements(root, node => node.tag === 'a' && /^(?:下一页|下页)$/.test(clean(textContent(node))))) {
    const url = strictUrl(anchor.attrs.href ?? '', `${BASE}/book/${rawBookId}/${rawChapterId}.html`);
    if (!url || !nextPagePattern.test(url.pathname)) throw new Error('第一站正文分页无法确认，已停止保存');
    const candidate = `${BASE}${url.pathname}`;
    if (nextPageUrl && candidate !== nextPageUrl) throw new Error('第一站正文分页顺序不一致，已停止保存');
    nextPageUrl = nextPageUrl ?? candidate;
  }
  return nextPageUrl ? { title, text, nextPageUrl } : { title, text };
}

export async function diyizhanChapter(rawBookId: string, rawChapterId: string, fallbackTitle: string,
  signal?: AbortSignal): Promise<DecodedReaderChapter> {
  if (!validBook(rawBookId) || !new RegExp(`^${rawBookId}_([0-9]{1,12})$`).test(rawChapterId)) {
    throw new Error('第一站章节不属于此书籍');
  }
  const chapter = rawChapterId.slice(rawBookId.length + 1);
  check(signal, '下载已取消');
  let url: string | undefined = `${bookUrl(rawBookId).replace(/\.html$/, '')}/${chapter}.html`;
  const seen = new Set<string>();
  const texts: string[] = [];
  let firstTitle = '';
  while (url) {
    if (seen.has(url) || seen.size >= 20) throw new Error('第一站正文分页重复或过多，已停止保存');
    seen.add(url);
    const html = await SITE.requestText(url, signal, 25000, {}, '下载已取消');
    const parsed = parseDiyizhanChapter(html, rawBookId, chapter, firstTitle || fallbackTitle);
    if (!firstTitle) firstTitle = parsed.title;
    texts.push(parsed.text);
    url = parsed.nextPageUrl;
  }
  return { title: firstTitle, text: texts.join('\n\n') };
}
