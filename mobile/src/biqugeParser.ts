import { elements, HtmlNode, parseHtml, textContent } from './htmlTree';

const ORIGIN = 'https://www.biquge5.com';
const BOOK_ID = /^\d+_\d+$/;
const CHAPTER_ID = /^\d+$/;

export type BiqugeSearchResult = {
  rawId: string;
  title: string;
  author: string;
  description: string;
  coverUrl: string;
};

export type BiqugeCatalog = {
  title: string;
  author: string;
  chapters: Array<{ rawId: string; title: string }>;
  pageUrls: string[];
};

export type BiqugeChapter = { title: string; text: string; nextPageUrl?: string };

function clean(value: string): string {
  return value.replace(/[\s\u00a0]+/g, ' ').trim();
}

function validBookId(value: string): boolean {
  return BOOK_ID.test(value);
}

function strictSameSiteUrl(href: string, base = ORIGIN): URL | undefined {
  try {
    const url = new URL(href, base);
    if ((url.protocol !== 'http:' && url.protocol !== 'https:') || url.username || url.password || url.port ||
      (url.hostname !== 'biquge5.com' && url.hostname !== 'www.biquge5.com') || url.search || url.hash) return undefined;
    return url;
  } catch {
    return undefined;
  }
}

export function biqugeBookIdFromUrl(value: string): string | undefined {
  if (/\/(?:\.|%2e){1,2}(?:\/|$)/i.test(value)) return undefined;
  const authority = value.match(/^[a-z][a-z\d+.-]*:\/\/([^/?#]*)/i)?.[1];
  if (!authority || authority.slice(authority.lastIndexOf('@') + 1).includes(':')) return undefined;
  let url: URL;
  try { url = new URL(value); } catch { return undefined; }
  if ((url.protocol !== 'http:' && url.protocol !== 'https:') || url.username || url.password || url.port ||
    (url.hostname !== 'biquge5.com' && url.hostname !== 'www.biquge5.com') || url.search || url.hash) return undefined;
  const match = url.pathname.match(/^\/(\d+_\d+)(?:\/|\/index_\d+\.html)?$/);
  return match?.[1];
}

export function biqugeBookUrl(rawId: string): string {
  if (!validBookId(rawId)) throw new Error('笔趣阁书籍 ID 无效');
  return `${ORIGIN}/${rawId}/`;
}

export function biqugeChapterUrl(rawBookId: string, rawChapterId: string): string {
  if (!validBookId(rawBookId) || !CHAPTER_ID.test(rawChapterId)) throw new Error('笔趣阁章节 ID 无效');
  return `${ORIGIN}/${rawBookId}/${rawChapterId}.html`;
}

function hasClass(node: HtmlNode, className: string): boolean {
  return (node.attrs.class ?? '').split(/\s+/).includes(className);
}

function firstMeta(root: HtmlNode, property: string): string {
  const node = elements(root, (candidate) => candidate.tag === 'meta' &&
    (candidate.attrs.property ?? '').toLowerCase() === property.toLowerCase())[0];
  return clean(node?.attrs.content ?? '');
}

function badUnicode(text: string): boolean {
  return /\uFFFD|[\uE000-\uF8FF]|[\u{F0000}-\u{FFFFD}]|[\u{100000}-\u{10FFFD}]/u.test(text);
}

function absoluteCover(src: string): string {
  if (!src) return '';
  try {
    const url = new URL(src, ORIGIN);
    if ((url.protocol === 'http:' || url.protocol === 'https:') &&
      (url.hostname === 'biquge5.com' || url.hostname === 'www.biquge5.com')) return url.toString();
  } catch { /* Ignore malformed cover URLs. */ }
  return '';
}

function searchCardRoot(root: HtmlNode): HtmlNode | undefined {
  return elements(root, (node) => node.tag === 'div' && hasClass(node, 'box') && hasClass(node, 'hot'))[0];
}

export function parseBiqugeSearch(html: string): BiqugeSearchResult[] {
  const root = parseHtml(html);
  const cardRoot = searchCardRoot(root);
  if (!cardRoot) return [];
  const output: BiqugeSearchResult[] = [];
  const seen = new Set<string>();
  for (const anchor of elements(cardRoot, (node) => node.tag === 'a' && !!node.attrs.href)) {
    const href = anchor.attrs.href;
    const url = strictSameSiteUrl(href);
    const match = url?.pathname.match(/^\/(\d+_\d+)\/$/);
    if (!match || seen.has(match[1])) continue;
    // Search cards have a precise title/author structure; this avoids accepting
    // the latest-chapter link that appears beside each result.
    let card: HtmlNode | undefined = anchor;
    while (card && !(card.tag === 'dl')) card = card.parent;
    if (!card) continue;
    const titleAnchor = elements(card, (node) => node.tag === 'h3').flatMap((node) => elements(node, (child) => child.tag === 'a'))[0];
    const title = clean(titleAnchor ? textContent(titleAnchor) : '');
    if (!title) continue;
    const authorLine = elements(card, (node) => node.tag === 'dd' && hasClass(node, 'book_other'))
      .find((node) => textContent(node).includes('作者'));
    const authorNode = authorLine ? elements(authorLine, (node) => node.tag === 'span')[0] : undefined;
    const image = elements(card, (node) => node.tag === 'img')[0];
    const descriptionNode = elements(card, (node) => hasClass(node, 'intro') || hasClass(node, 'book_intro'))[0];
    const author = clean(authorNode ? textContent(authorNode) : '');
    const description = descriptionNode ? textContent(descriptionNode) : '';
    const cleanTitle = title.replace(/^\[[^\]]+\]\s*/, '');
    if (badUnicode(cleanTitle) || badUnicode(author) || badUnicode(description)) continue;
    output.push({
      rawId: match[1],
      title: cleanTitle,
      author,
      description,
      coverUrl: absoluteCover(image?.attrs.src ?? ''),
    });
    seen.add(match[1]);
  }
  return output;
}

function isBookList2(node: HtmlNode): boolean {
  return node.tag === 'div' && hasClass(node, 'book_list2');
}

function anchorPath(href: string, rawBookId: string, base: string): URL | undefined {
  const url = strictSameSiteUrl(href, base);
  return url && (url.pathname.startsWith(`/${rawBookId}/`)) ? url : undefined;
}

export function parseBiqugeCatalog(html: string, rawBookId: string): BiqugeCatalog {
  if (!validBookId(rawBookId)) throw new Error('笔趣阁书籍 ID 无效');
  const root = parseHtml(html);
  const title = firstMeta(root, 'og:novel:book_name');
  const author = firstMeta(root, 'og:novel:author');
  const list = elements(root, isBookList2)[0];
  const chapters: BiqugeCatalog['chapters'] = [];
  const seen = new Set<string>();
  if (list) {
    for (const anchor of elements(list, (node) => node.tag === 'a' && !!node.attrs.href)) {
      const url = anchorPath(anchor.attrs.href, rawBookId, biqugeBookUrl(rawBookId));
      const match = url?.pathname.match(new RegExp(`^/${rawBookId}/(\\d+)\\.html$`));
      const chapterTitle = clean(textContent(anchor));
      if (!match || !chapterTitle || badUnicode(chapterTitle) || seen.has(match[1])) continue;
      chapters.push({ rawId: match[1], title: chapterTitle });
      seen.add(match[1]);
    }
  }
  const pageUrls: string[] = [];
  const pageSeen = new Set<string>();
  for (const anchor of elements(root, (node) => node.tag === 'a' && !!node.attrs.href &&
      (hasClass(node, 'page-link') || (node.parent?.tag === 'li' && hasClass(node.parent, 'page-item'))))) {
    const url = anchorPath(anchor.attrs.href, rawBookId, biqugeBookUrl(rawBookId));
    const match = url?.pathname.match(new RegExp(`^/${rawBookId}/index_(\\d+)\\.html$`));
    const page = match ? Number(match[1]) : NaN;
    if (!match || page < 2 || page > 200 || pageSeen.has(url!.toString())) continue;
    if (url!.hostname !== 'www.biquge5.com') url!.hostname = 'www.biquge5.com';
    pageUrls.push(url!.toString());
    pageSeen.add(url!.toString());
  }
  if (!title || badUnicode(title) || !chapters.length) throw new Error('目录缺少书名或章节，或标题含无效字符');
  return { title, author, chapters, pageUrls };
}

function stripEmbeddedDocuments(html: string): string {
  return html
    .replace(/<!doctype\b[^>]*>/gi, '')
    .replace(/<script\b[^>]*>[\s\S]*?<\/script\s*>/gi, '')
    .replace(/<style\b[^>]*>[\s\S]*?<\/style\s*>/gi, '')
    .replace(/<noscript\b[^>]*>[\s\S]*?<\/noscript\s*>/gi, '')
    .replace(/<head\b[^>]*>[\s\S]*?<\/head\s*>/gi, '')
    .replace(/<\/?(?:html|body)\b[^>]*>/gi, '');
}

function excludedBodyNode(node: HtmlNode): boolean {
  if (['script', 'style', 'noscript', 'svg', 'nav', 'header', 'footer', 'h1', 'h2', 'h3'].includes(node.tag)) return true;
  const id = (node.attrs.id ?? '').toLowerCase();
  const classes = (node.attrs.class ?? '').toLowerCase();
  const label = `${id} ${classes}`;
  return /(^|[\s_-])(ad|ads|advert|catalog|book_list|nav|prev|next)([\s_-]|$)/.test(label) ||
    id === 'prev' || id === 'next' || id === 'prev1' || id === 'next1';
}

function bodyText(node: HtmlNode): string {
  if (excludedBodyNode(node)) return '';
  if (node.tag === 'br') return '\n';
  const blocks: string[] = [];
  for (const child of node.children) {
    if (typeof child === 'string') blocks.push(child);
    else {
      const value = bodyText(child);
      if (value) blocks.push(child.tag === 'p' || child.tag === 'div' ? `\n\n${value}\n\n` : value);
    }
  }
  return blocks.join('').replace(/\u00a0/g, ' ').replace(/[\t\f\v ]+/g, ' ')
    .replace(/ *\n */g, '\n').replace(/\n{3,}/g, '\n\n').trim();
}

function paginationLink(root: HtmlNode, rawBookId: string, rawChapterId: string): string | undefined {
  const chapterUrl = biqugeChapterUrl(rawBookId, rawChapterId);
  for (const anchor of elements(root, (node) => node.tag === 'a' && !!node.attrs.href)) {
    const id = (anchor.attrs.id ?? '').toLowerCase();
    const mark = `${anchor.attrs.class ?? ''} ${anchor.attrs.title ?? ''} ${textContent(anchor)}`.toLowerCase();
    const markedNext = id === 'next' || id === 'next1' || id === 'nextpage' || /(下一页|next[-_ ]?page|chapter-page)/i.test(mark);
    if (!markedNext) continue;
    const url = strictSameSiteUrl(anchor.attrs.href, chapterUrl);
    if (!url) continue;
    const match = url.pathname.match(new RegExp(`^/${rawBookId}/${rawChapterId}_(\\d+)\\.html$`));
    const page = match ? Number(match[1]) : NaN;
    if (!match || page < 2 || page > 50) continue;
    return `${ORIGIN}${url.pathname}`;
  }
  return undefined;
}

export function parseBiqugeChapter(html: string, rawBookId: string, rawChapterId: string, fallbackTitle: string): BiqugeChapter {
  if (!validBookId(rawBookId) || !CHAPTER_ID.test(rawChapterId)) throw new Error('笔趣阁章节 ID 无效');
  const root = parseHtml(stripEmbeddedDocuments(html));
  const titleNode = elements(root, (node) => node.tag === 'h1')[0];
  let title = clean(titleNode ? textContent(titleNode) : '') || clean(fallbackTitle);
  title = title.replace(/-《[^》]*》\s*$/, '')
    .replace(/(?:第)?[（(]\d+\/\d+[）)](?:页)?\s*$/, '').replace(/[\s—-]+$/, '').trim();
  const article = elements(root, (node) => node.tag === 'article')[0];
  const text = article ? bodyText(article).replace(/^第\(\d+\/\d+\)页$/gm, '').replace(/\n{3,}/g, '\n\n').trim() : '';
  if (!title || !text || badUnicode(title) || badUnicode(text)) throw new Error('章节标题或正文为空或含无效字符');
  const nextPageUrl = paginationLink(root, rawBookId, rawChapterId);
  return nextPageUrl ? { title, text, nextPageUrl } : { title, text };
}
