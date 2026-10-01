import { parseHtml, elements, textContent, paragraphText, type HtmlNode } from './htmlTree';

export type TianyaIndexEntry = { rawId: string; title: string; author: string };
export type TianyaChapterEntry = { rawId: string; title: string };
export type TianyaCatalog = { title: string; chapters: TianyaChapterEntry[] };
export type TianyaChapter = { title: string; text: string };

const DROP_TEXT_TAGS = new Set(['script', 'style', 'noscript', 'svg']);
const NAV_TAGS = new Set(['nav', 'header', 'footer', 'aside', 'dl', 'form', 'button']);

function classAndId(node: HtmlNode): string {
  return `${node.attrs.class ?? ''} ${node.attrs.id ?? ''}`.toLowerCase();
}

function bookIdFromPath(pathname: string): string | undefined {
  const match = pathname.match(/^\/([A-Za-z0-9_]+)\/([A-Za-z0-9_]+)\/$/);
  return match ? `${match[1]}-${match[2]}` : undefined;
}

function parseRawBookId(rawBookId: string): [string, string] | undefined {
  if (!/^[A-Za-z0-9_]+-[A-Za-z0-9_]+$/.test(rawBookId)) return undefined;
  const split = rawBookId.indexOf('-');
  return [rawBookId.slice(0, split), rawBookId.slice(split + 1)];
}

function normalizeTianyaHref(href: string, basePath: string): URL | undefined {
  if (!href || href.trim() !== href || href.startsWith('//') || /[\\\u0000-\u001f]/.test(href)) return undefined;
  try {
    const url = new URL(href, `https://www.tianyabooks.com${basePath}`);
    if ((url.protocol !== 'https:' && url.protocol !== 'http:') || !['tianyabooks.com', 'www.tianyabooks.com'].includes(url.hostname.toLowerCase()) || url.username || url.password || url.port) return undefined;
    return url;
  } catch { return undefined; }
}

export function tianyaBookIdFromUrl(input: string): string | undefined {
  if (typeof input !== 'string' || input.trim() !== input) return undefined;
  try {
    const url = new URL(input);
    if ((url.protocol !== 'https:' && url.protocol !== 'http:') || !['tianyabooks.com', 'www.tianyabooks.com'].includes(url.hostname.toLowerCase()) || url.username || url.password || url.port || url.search || url.hash) return undefined;
    return bookIdFromPath(url.pathname);
  } catch { return undefined; }
}

export function tianyaBookUrl(rawId: string): string {
  const parts = parseRawBookId(rawId);
  if (!parts) throw new TypeError('无效的天涯书库书籍 ID');
  return `https://www.tianyabooks.com/${parts[0]}/${parts[1]}/`;
}

export function tianyaChapterUrl(rawBookId: string, rawChapterId: string): string {
  const parts = parseRawBookId(rawBookId);
  if (!parts || !/^[A-Za-z0-9_]+$/.test(rawChapterId)) throw new TypeError('无效的天涯书库章节 ID');
  return `https://www.tianyabooks.com/${parts[0]}/${parts[1]}/${rawChapterId}.html`;
}

export function parseTianyaIndex(html: string): TianyaIndexEntry[] {
  const root = parseHtml(html);
  const lists = elements(root, (node) => node.tag === 'div' && /(?:^|\s)mulu-list(?:\s|$)/i.test(node.attrs.class ?? ''));
  const results: TianyaIndexEntry[] = [];
  const seen = new Set<string>();
  for (const list of lists) {
    for (const anchor of elements(list, (node) => node.tag === 'a')) {
      const url = normalizeTianyaHref(anchor.attrs.href ?? '', '/cn/');
      if (!url || url.search || url.hash) continue;
      const rawId = bookIdFromPath(url.pathname);
      const label = textContent(anchor);
      const sep = label.search(/[：:]/);
      if (!rawId || sep < 1 || sep === label.length - 1 || seen.has(rawId)) continue;
      const author = label.slice(0, sep).trim();
      const title = label.slice(sep + 1).trim();
      if (!author || !title) continue;
      seen.add(rawId);
      results.push({ rawId, title, author });
    }
  }
  return results;
}

export function parseTianyaIndexPages(html: string): string[] {
  const root = parseHtml(html);
  const pagelists = elements(root, (node) => /(?:^|\s)pagelist(?:\s|$)/i.test(classAndId(node)));
  const pages: string[] = [];
  const seen = new Set<string>();
  for (const pagelist of pagelists) {
    for (const anchor of elements(pagelist, (node) => node.tag === 'a')) {
      const url = normalizeTianyaHref(anchor.attrs.href ?? '', '/cn/');
      if (!url || url.search || url.hash || !/^\/cn\/(?:[2-9]|10)\.html$/.test(url.pathname)) continue;
      const canonical = `https://www.tianyabooks.com${url.pathname}`;
      if (seen.has(canonical)) continue;
      seen.add(canonical);
      pages.push(canonical);
    }
  }
  return pages;
}

function chapterLinkId(href: string, parts: [string, string]): string | undefined {
  const basePath = `/${parts[0]}/${parts[1]}/`;
  const url = normalizeTianyaHref(href, basePath);
  if (!url || url.search || url.hash) return undefined;
  const path = url.pathname;
  const relative = path.match(/^([A-Za-z0-9_]+)\.html$/);
  const absolute = path.match(/^\/([A-Za-z0-9_]+)\/([A-Za-z0-9_]+)\/([A-Za-z0-9_]+)\.html$/);
  const id = relative?.[1] ?? (absolute && absolute[1] === parts[0] && absolute[2] === parts[1] ? absolute[3] : undefined);
  return id && id !== 'index' ? id : undefined;
}

export function parseTianyaCatalog(html: string, rawBookId: string): TianyaCatalog {
  const parts = parseRawBookId(rawBookId);
  if (!parts) throw new TypeError('无效的天涯书库书籍 ID');
  const root = parseHtml(html);
  const titleNode = elements(root, (node) => node.tag === 'h1')[0];
  const title = (titleNode ? textContent(titleNode) : '').replace(/^[《「『]\s*/, '').replace(/[》」』]\s*$/, '').trim();
  const chapters: TianyaChapterEntry[] = [];
  const seen = new Set<string>();
  const addChapters = (container: HtmlNode, onlyDirectDd: boolean) => {
    const anchors = onlyDirectDd
      ? elements(container, (node) => node.tag === 'dd' && node.parent === container).flatMap((dd) => elements(dd, (node) => node.tag === 'a'))
      : elements(container, (node) => node.tag === 'a');
    for (const anchor of anchors) {
      const rawId = chapterLinkId(anchor.attrs.href ?? '', parts);
      const chapterTitle = textContent(anchor);
      if (!rawId || !chapterTitle || seen.has(rawId)) continue;
      seen.add(rawId);
      chapters.push({ rawId, title: chapterTitle });
    }
  };
  for (const dl of elements(root, (node) => node.tag === 'dl')) {
    addChapters(dl, true);
  }
  for (const container of elements(root, (node) => /(?:^|\s)(?:mulu-list|idx-list)(?:\s|$)/i.test(classAndId(node)))) addChapters(container, false);
  if (!title || !chapters.length) throw new Error('天涯书库目录缺少书名或章节');
  return { title, chapters };
}

function hasExcludedAncestor(node: HtmlNode, boundary: HtmlNode): boolean {
  let current: HtmlNode | undefined = node;
  while (current && current !== boundary) {
    if (NAV_TAGS.has(current.tag) || DROP_TEXT_TAGS.has(current.tag) || /(?:^|\s)(?:ad|ads|advert|banner|nav|crumb|description|summary|pager|page|chapter-list|mulu|catalog)(?:\s|$)/i.test(classAndId(current))) return true;
    current = current.parent;
  }
  return current !== boundary;
}

export function parseTianyaChapter(html: string, fallbackTitle: string): TianyaChapter {
  const root = parseHtml(html);
  const candidates = elements(root, (node) => {
    const marker = classAndId(node);
    return node.tag === 'article' || node.tag === 'main' || /(?:^|\s)(?:article|main|neirong|content|book)(?:\s|$)/i.test(marker);
  });
  const priority = (node: HtmlNode) => /neirong/i.test(classAndId(node)) ? 0 : node.tag === 'article' || node.tag === 'main' ? 1 : /content/i.test(classAndId(node)) ? 2 : 3;
  candidates.sort((a, b) => priority(a) - priority(b));
  let body = '';
  let title = '';
  for (const candidate of candidates) {
    const paragraphs = elements(candidate, (node) => node.tag === 'p' && !hasExcludedAncestor(node, candidate));
    const lines = paragraphs.map(paragraphText).flatMap((line) => line.split(/\n\s*\n/)).map((line) => line.trim()).filter((line) => line && !/^(?:上一章|下一章|目录|返回目录|回目录|手机阅读|加入书签)$/.test(line));
    if (!lines.length) continue;
    body = lines.join('\n\n');
    const heading = elements(candidate, (node) => node.tag === 'h1' || node.tag === 'h2').map(textContent).find(Boolean);
    if (heading) title = heading;
    break;
  }
  if (!body) throw new Error('未找到天涯书库章节正文');
  return { title: title || fallbackTitle.trim(), text: body };
}
