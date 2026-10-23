import { elements, HtmlNode, parseHtml, textContent } from './htmlTree';

const MAX_URL_LENGTH = 1536;
const PRIVATE_USE = /\uFFFD|[\uE000-\uF8FF]|[\u{F0000}-\u{FFFFD}]|[\u{100000}-\u{10FFFD}]/u;
const CHAPTER_TITLE = /(?:第\s*[\d零〇一二三四五六七八九十百千万两廿卅\d]+\s*(?:章|节|回|卷|篇|部|集))|^(?:序章|序言|楔子|引子|前言|后记|番外(?:篇)?)(?:\s|$)/;
const DROP_TAGS = new Set(['script', 'style', 'noscript', 'svg', 'head', 'nav', 'header', 'footer', 'aside', 'form', 'button', 'iframe']);
const SKIP_WORDS = /(?:^|[\s_-])(?:ad|ads|adbox|adsbygoogle|advert|advertising|advertisement|banner|promo|promotion|sponsor|sponsored|recommend|recommended|related|latest|newest|recent|footer|navbar|navigation|sidebar|search|result|hot|share|comment|login|register)(?:$|[\s_-])|(?:广告|推广|赞助|推荐内容)/i;
const BODY_SKIP_WORDS = /(?:^|[\s_-])(catalog|chapterlist|chapter-list|book_list2|listmain|pagination)(?:$|[\s_-])/i;
const OVERLAY_LABEL = /(?:^|[\s_-])(?:modal|dialog|overlay|popup|pop-up|lightbox|age[-_ ]?gate|cookie[-_ ]?(?:banner|consent)|consent[-_ ]?banner|interstitial)(?:$|[\s_-])/i;

export type WebChapterRef = { url: string; title: string };
export type WebCatalog = { title: string; author: string; chapters: WebChapterRef[]; pageUrls: string[] };
export type WebChapter = { title: string; text: string; nextPageUrl?: string; pageNumber?: number; pageCount?: number };

function isPrivateIpv4(host: string): boolean {
  const nums = host.split('.').map(Number);
  if (nums.length !== 4 || nums.some((part) => !Number.isInteger(part) || part < 0 || part > 255)) return false;
  const [a, b] = nums;
  return a === 0 || a === 10 || a === 127 || a >= 224 ||
    (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) ||
    (a === 192 && b === 0) || (a === 198 && (b === 18 || b === 19)) ||
    (a === 198 && b === 51) || (a === 203 && b === 0);
}

function isPrivateIpv6(host: string): boolean {
  const value = host.toLowerCase().replace(/^\[|\]$/g, '');
  return value === '::' || value === '::1' || value.startsWith('fc') || value.startsWith('fd') ||
    /^fe[89ab]/.test(value) || value.startsWith('::ffff:') || value.startsWith('2001:db8:');
}

function isIpAddress(host: string): boolean {
  return /^\d{1,3}(?:\.\d{1,3}){3}$/.test(host) || host.startsWith('[');
}

/** Resolve a web URL and reject local, credentialed, oversized, or non-web targets. */
export function canonicalWebUrl(input: string, base?: string): string {
  if (typeof input !== 'string' || input.length > MAX_URL_LENGTH) throw new Error('网页地址无效或过长');
  let url: URL;
  try {
    const safeBase = base ? canonicalWebUrl(base) : undefined;
    url = safeBase ? new URL(input.trim(), safeBase) : new URL(input.trim());
  } catch { throw new Error('网页地址无效'); }
  if ((url.protocol !== 'http:' && url.protocol !== 'https:') || url.username || url.password ||
    url.port || url.hostname.length === 0) throw new Error('网页地址协议、凭据或端口无效');
  const host = url.hostname.toLowerCase().replace(/\.$/, '');
  if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') ||
    (isIpAddress(host) && (isPrivateIpv4(host) || isPrivateIpv6(host)))) throw new Error('不允许访问本机或内网地址');
  url.hash = '';
  const result = url.toString();
  if (result.length > MAX_URL_LENGTH) throw new Error('网页地址过长');
  return result;
}

function clean(value: string): string {
  return value.replace(/[\s\u00a0]+/g, ' ').trim();
}

function nodeLabel(node: HtmlNode): string {
  return `${node.attrs.id ?? ''} ${node.attrs.class ?? ''} ${node.attrs.role ?? ''} ${node.attrs['aria-label'] ?? ''} ${node.attrs.title ?? ''}`;
}

function hiddenNode(node: HtmlNode): boolean {
  return Object.prototype.hasOwnProperty.call(node.attrs, 'hidden') || node.attrs['aria-hidden']?.toLowerCase() === 'true' ||
    /(?:^|;)\s*(?:display\s*:\s*none|visibility\s*:\s*(?:hidden|collapse))\s*(?:!important\s*)?(?:;|$)/i.test(node.attrs.style ?? '');
}

function overlayNode(node: HtmlNode): boolean {
  const role = (node.attrs.role ?? '').toLowerCase();
  return node.tag === 'dialog' || role === 'dialog' || role === 'alertdialog' ||
    node.attrs['aria-modal']?.toLowerCase() === 'true' || OVERLAY_LABEL.test(nodeLabel(node));
}

function hasOverlayAncestor(node: HtmlNode): boolean {
  for (let current: HtmlNode | undefined = node; current; current = current.parent) {
    if (overlayNode(current)) return true;
    if (current.tag === 'body' || current.tag === '#root') break;
  }
  return false;
}

function forbiddenAncestor(node: HtmlNode): boolean {
  for (let current: HtmlNode | undefined = node; current; current = current.parent) {
    if (hiddenNode(current) || DROP_TAGS.has(current.tag) || overlayNode(current) || SKIP_WORDS.test(nodeLabel(current))) return true;
    if (current.tag === 'body' || current.tag === '#root') break;
  }
  return false;
}

function sameOriginUrl(href: string, base: string, origin: string): string | undefined {
  try {
    const resolved = canonicalWebUrl(href, base);
    const url = new URL(resolved);
    if (url.origin !== origin) return undefined;
    return resolved;
  } catch { return undefined; }
}

function stripEmbeddedDocuments(html: string): string {
  return html.replace(/<!doctype\b[^>]*>/gi, '')
    .replace(/<script\b[^>]*>[\s\S]*?<\/script\s*>/gi, '')
    .replace(/<style\b[^>]*>[\s\S]*?<\/style\s*>/gi, '')
    .replace(/<noscript\b[^>]*>[\s\S]*?<\/noscript\s*>/gi, '')
    .replace(/<\/?(?:html|body)\b[^>]*>/gi, '');
}

function metaValue(root: HtmlNode, property: string): string {
  const node = elements(root, (candidate) => candidate.tag === 'meta' &&
    ((candidate.attrs.property ?? '').toLowerCase() === property.toLowerCase() ||
      (candidate.attrs.name ?? '').toLowerCase() === property.toLowerCase()))[0];
  return clean(node?.attrs.content ?? '');
}

function ignoredTitleHeading(node: HtmlNode): boolean {
  const headingText = clean(textContent(node));
  if (/^(?:登录|注册|login|sign\s*in|sign\s*up)/i.test(headingText)) return true;
  for (let current: HtmlNode | undefined = node; current; current = current.parent) {
    if (current.tag === 'form' || overlayNode(current) ||
      /(?:^|[\s_-])(?:login|register)(?:$|[\s_-])/i.test(nodeLabel(current))) return true;
    if (current.tag === '#root' || current.tag === 'body') break;
  }
  return false;
}

function documentBookTitle(root: HtmlNode): string {
  const raw = clean(elements(root, (node) => node.tag === 'title').map(textContent).join(' '));
  if (!raw) return '';
  return clean(raw.split(/[_|｜]/, 1)[0]
    .replace(/(?:目录|最新章节|在线阅读|全文阅读|全文免费阅读|免费阅读).*$/i, ''));
}

function titleFrom(root: HtmlNode, fallback = ''): string {
  const novelTitle = metaValue(root, 'og:novel:book_name');
  if (novelTitle) return novelTitle;
  const heading = elements(root, (node) => (node.tag === 'h1' || node.tag === 'h2') && !ignoredTitleHeading(node));
  const docTitle = documentBookTitle(root);
  if (docTitle) {
    const matching = heading.find((node) => clean(textContent(node)) === docTitle);
    if (matching) return clean(textContent(matching));
  }
  if (heading.length) return clean(textContent(heading[0]));
  return docTitle || clean(fallback);
}

function namedChapter(text: string): boolean {
  return CHAPTER_TITLE.test(clean(text));
}

function chapterTitleFrom(root: HtmlNode, content: HtmlNode, fallback: string): string {
  const isTitleHeading = (node: HtmlNode) => (node.tag === 'h1' || node.tag === 'h2') && !ignoredTitleHeading(node);
  const local = elements(content, isTitleHeading);
  const headings = local.length ? local : elements(root, isTitleHeading);
  const heading = headings.find((node) => namedChapter(textContent(node))) ?? headings[0];
  return clean(heading ? textContent(heading) : '') || clean(fallback);
}

function chapterAnchors(root: HtmlNode, base: string, origin: string): HtmlNode[] {
  return elements(root, (node) => {
    if (node.tag !== 'a' || !node.attrs.href || forbiddenAncestor(node)) return false;
    return !!sameOriginUrl(node.attrs.href, base, origin) && namedChapter(textContent(node));
  });
}

function ancestorContainers(anchors: HtmlNode[]): HtmlNode[] {
  const candidates = new Set<HtmlNode>();
  for (const anchor of anchors) {
    let node: HtmlNode | undefined = anchor.parent;
    let depth = 0;
    while (node && node.tag !== '#root' && node.tag !== 'body' && depth < 10) {
      if (['div', 'dl', 'ul', 'ol', 'section', 'main', 'table', 'tbody'].includes(node.tag)) candidates.add(node);
      node = node.parent;
      depth += 1;
    }
  }
  return [...candidates];
}

function isKnownCatalogContainer(node: HtmlNode): boolean {
  const id = (node.attrs.id ?? '').toLowerCase();
  const classes = (node.attrs.class ?? '').toLowerCase();
  return id === 'list' || /(?:^|[\s_-])(listmain|book_list2|chapter-list|chapterlist|catalog|mulu-list)(?:$|[\s_-])/.test(`${id} ${classes}`)
    || classes.split(/\s+/).includes('alice-index-list');
}

function nodeDepth(node: HtmlNode): number {
  let depth = 0;
  for (let current: HtmlNode | undefined = node; current; current = current.parent) depth += 1;
  return depth;
}

function chapterCountInside(container: HtmlNode, anchors: HtmlNode[]): number {
  return anchors.filter((anchor) => {
    for (let current = anchor.parent; current; current = current.parent) {
      if (current === container) return true;
      if (current.tag === '#root' || current.tag === 'body') break;
    }
    return false;
  }).length;
}

type NumericIndexPage = { family: string; page: number };

function numericIndexPage(pathname: string): NumericIndexPage | undefined {
  const match = pathname.match(/^(.*\/index\/\d+)(?:\/(\d+))?\/?$/i);
  if (!match) return undefined;
  return { family: `${match[1]}/`, page: Number(match[2] ?? 1) };
}

function inCatalogPager(node: HtmlNode): boolean {
  for (let current: HtmlNode | undefined = node; current; current = current.parent) {
    if (/(?:^|[\s_-])(?:pagination|pager|pagebar|pages|indexselect|catalogselect)(?:$|[\s_-])/i.test(nodeLabel(current))) return true;
    if (current.tag === 'body' || current.tag === '#root') break;
  }
  return false;
}

function disabledCatalogPagerControl(node: HtmlNode): boolean {
  if (!inCatalogPager(node)) return false;
  const label = clean(textContent(node));
  const disabled = Object.prototype.hasOwnProperty.call(node.attrs, 'disabled')
    || node.attrs['aria-disabled']?.toLowerCase() === 'true'
    || /(?:^|[\s_-])disabled(?:$|[\s_-])/i.test(nodeLabel(node));
  if (disabled) return true;
  return /^javascript:\s*void\s*\(\s*0\s*\)\s*;?$/i.test((node.attrs.href ?? '').trim())
    && /^(?:没有了|无(?:上一页|下一页)|暂无(?:上一页|下一页)|已是首页|已是最后一页)$/i.test(label);
}

function catalogPageUrls(root: HtmlNode, base: string, origin: string): string[] {
  const current = new URL(base);
  const currentRoute = numericIndexPage(current.pathname);
  const directory = current.pathname.endsWith('/') ? current.pathname : current.pathname.slice(0, current.pathname.lastIndexOf('/') + 1);
  const output: string[] = [];
  const seen = new Set<string>();
  const candidates = elements(root, (node) =>
    (node.tag === 'a' && !!node.attrs.href && !forbiddenAncestor(node)) ||
    (node.tag === 'option' && !!node.attrs.value && inCatalogPager(node)));
  for (const candidate of candidates) {
    const href = candidate.attrs.href ?? candidate.attrs.value ?? '';
    const resolved = sameOriginUrl(href, base, origin);
    if (!resolved || resolved === base || seen.has(resolved)) continue;
    const url = new URL(resolved);
    if (currentRoute) {
      const route = numericIndexPage(url.pathname);
      if (!route || route.family !== currentRoute.family || route.page < 1 || route.page > 200) continue;
    } else {
      const match = url.pathname.match(/^(.+\/)(?:index[_-]?(\d+)\.html|page[_-]?(\d+)\.html)$/i);
      if (!match || match[1] !== directory) continue;
      const page = Number(match[2] ?? match[3]);
      if (page < 2 || page > 200) continue;
    }
    seen.add(resolved);
    output.push(resolved);
  }
  return output;
}

function hasUnknownCatalogPagination(root: HtmlNode, base: string, origin: string, accepted: string[]): boolean {
  const current = new URL(base);
  const currentRoute = numericIndexPage(current.pathname);
  const directory = current.pathname.endsWith('/') ? current.pathname : current.pathname.slice(0, current.pathname.lastIndexOf('/') + 1);
  const knownTarget = (resolved: string) => {
    if (resolved === base || accepted.includes(resolved)) return true;
    const target = new URL(resolved);
    if (currentRoute) {
      const route = numericIndexPage(target.pathname);
      return !!route && route.family === currentRoute.family && route.page >= 1 && route.page <= 200;
    }
    const page = target.pathname.match(/^(.+\/)(?:index[_-]?(\d+)\.html|page[_-]?(\d+)\.html)$/i);
    return !!page && page[1] === directory && Number(page[2] ?? page[3]) === 1;
  };
  const anchors = elements(root, (node) => node.tag === 'a' && !!node.attrs.href && !forbiddenAncestor(node));
  for (const anchor of anchors) {
    if (disabledCatalogPagerControl(anchor)) continue;
    const inPager = inCatalogPager(anchor);
    const label = clean(textContent(anchor));
    const isNext = /^(?:下一页|下页|next|›|»|>+)$/i.test(label) || /下一页|下页|next-page/i.test(`${anchor.attrs.id ?? ''} ${anchor.attrs.class ?? ''}`);
    if ((anchor.attrs.href ?? '').trim().startsWith('#') || (!inPager && !isNext)) continue;
    const resolved = sameOriginUrl(anchor.attrs.href, base, origin);
    if (!resolved || !knownTarget(resolved)) return true;
  }
  for (const option of elements(root, (node) => node.tag === 'option' && !!node.attrs.value && inCatalogPager(node))) {
    if (option.attrs.value.trim().startsWith('#')) continue;
    const resolved = sameOriginUrl(option.attrs.value, base, origin);
    if (!resolved || !knownTarget(resolved)) return true;
  }
  return false;
}

function textOutsideOverlays(node: HtmlNode): string {
  if (hiddenNode(node) || overlayNode(node) || DROP_TAGS.has(node.tag)) return '';
  return node.children.map((child) => typeof child === 'string' ? child : textOutsideOverlays(child)).join(' ');
}

function looksLikeChallenge(root: HtmlNode): boolean {
  const headings = elements(root, (node) => (node.tag === 'h1' || node.tag === 'title') && !hasOverlayAncestor(node)).map(textContent);
  const visible = [titleFrom(root), ...headings, clean(textOutsideOverlays(root)).slice(0, 800)].join(' ');
  return /(验证码|人机验证|安全验证|访问验证|请完成验证|checking your browser|just a moment|access denied|页面加载失败|加载失败|404 not found|小说不存在)/i.test(visible);
}

export function parseWebCatalog(html: string, inputUrl: string): WebCatalog {
  const urlText = canonicalWebUrl(inputUrl);
  const url = new URL(urlText);
  const root = parseHtml(stripEmbeddedDocuments(html));
  const docTitle = elements(root, (node) => node.tag === 'title').map(textContent).join(' ');
  const h1Text = elements(root, (node) => node.tag === 'h1' && !hasOverlayAncestor(node)).map(textContent).join(' ');
  if (/搜索|search\s*result|搜索结果/i.test(`${docTitle} ${h1Text}`) || looksLikeChallenge(root)) {
    throw new Error('页面不是可识别的小说目录');
  }
  const links = chapterAnchors(root, urlText, url.origin);
  const containers = ancestorContainers(links);
  const knownContainers = containers.filter(isKnownCatalogContainer);
  const consideredContainers = knownContainers.length ? knownContainers : containers;
  const ranked = consideredContainers.map((container) => ({ container, count: chapterCountInside(container, links), depth: nodeDepth(container) }))
    .filter((candidate) => candidate.count >= 2)
    .sort((a, b) => b.count - a.count || b.depth - a.depth);
  let chosenCandidate = ranked[0];
  if (!knownContainers.length && ranked.length > 1) {
    const largestCount = ranked[0].count;
    const nearCompleteClusters = ranked.filter((candidate) => candidate.count >= Math.ceil(largestCount * 0.8));
    nearCompleteClusters.sort((a, b) => b.depth - a.depth || b.count - a.count);
    if (nearCompleteClusters.length) chosenCandidate = nearCompleteClusters[0];
  }
  const chosen = chosenCandidate?.container;
  const chosenCount = chosenCandidate?.count ?? 0;
  if (!chosen || chosenCount < 2) throw new Error('未识别到完整目录章节列表');
  const chapters: WebChapterRef[] = [];
  const chapterSeen = new Set<string>();
  for (const anchor of links) {
    let belongs = false;
    for (let current = anchor.parent; current; current = current.parent) {
      if (current === chosen) { belongs = true; break; }
      if (current.tag === '#root' || current.tag === 'body') break;
    }
    if (!belongs) continue;
    const chapterUrl = sameOriginUrl(anchor.attrs.href, urlText, url.origin);
    const title = clean(textContent(anchor));
    if (!chapterUrl || !title || PRIVATE_USE.test(title) || chapterSeen.has(chapterUrl)) continue;
    chapterSeen.add(chapterUrl);
    chapters.push({ url: chapterUrl, title });
  }
  if (chapters.length < 2) throw new Error('未识别到完整目录章节列表');
  const title = titleFrom(root);
  if (!title || PRIVATE_USE.test(title)) throw new Error('目录缺少有效书名');
  const author = metaValue(root, 'og:novel:author') || metaValue(root, 'author');
  const pageUrls = catalogPageUrls(root, urlText, url.origin);
  if (hasUnknownCatalogPagination(root, urlText, url.origin, pageUrls)) throw new Error('目录分页格式无法完整识别');
  return { title, author, chapters, pageUrls };
}

function bodyExcluded(node: HtmlNode): boolean {
  if (node.tag === 'a') {
    const label = clean(textContent(node));
    if (/^(?:上一章|下一章|上一页|下一页|返回目录|章节目录|目录|返回书架|加入书签|投推荐票|next|previous)$/i.test(label)) return true;
    // Keep links embedded in prose; reject standalone link menus and lists.
    let parent = node.parent;
    while (parent && ['span', 'em', 'strong', 'b', 'i'].includes(parent.tag)) parent = parent.parent;
    const surrounding = parent?.children.filter((child) => typeof child === 'string').join('') ?? '';
    if (!/[\p{L}\p{N}]/u.test(surrounding) || !/[。！？.!?，,]/.test(surrounding)) return true;
  }
  return hiddenNode(node) || DROP_TAGS.has(node.tag) || overlayNode(node) || SKIP_WORDS.test(nodeLabel(node)) || BODY_SKIP_WORDS.test(nodeLabel(node)) ||
    ['h1', 'h2', 'h3', 'h4', 'title', 'meta', 'link'].includes(node.tag);
}

function collectBody(node: HtmlNode): string {
  if (bodyExcluded(node)) return '';
  if (node.tag === 'br') return '\n';
  const parts: string[] = [];
  for (const child of node.children) {
    if (typeof child === 'string') parts.push(child);
    else {
      const text = collectBody(child);
      if (text) parts.push(['p', 'div', 'li', 'section'].includes(child.tag) ? `\n\n${text}\n\n` : text);
    }
  }
  return parts.join('').replace(/\u00a0/g, ' ').replace(/[\t\f\v ]+/g, ' ')
    .replace(/ *\n */g, '\n').split('\n')
    .filter((line) => !/^(?:请收藏本站|请记住本站|记住本站|一秒记住|天才一秒记住|本书来自|本书最新地址|手机用户请|手机版阅读|手机阅读|无弹窗|最新章节(?:地址|列表|更新)?[:：]|为您推荐|下载\s*APP|本章未完.*(?:下一页|继续阅读))/i.test(line.trim()))
    .filter((line) => !/^(?:https?:\/\/|www\.)\S+$/i.test(line.trim()))
    .join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

// Known novel-content containers from common Chinese and WordPress-family templates.
const NAMED_CONTENT_IDS = new Set(['content', 'chaptercontent', 'booktxt', 'nr', 'nr1', 'txt', 'contenttext',
  'htmlcontent', 'txtcontent', 'articlecontent', 'booktext', 'textcontent', 'novelcontent', 'storycontent']);
const NAMED_CONTENT_CLASSES = new Set(['read-content', 'readcontent', 'readcotent', 'chapter-content', 'chaptercontent',
  'booktxt', 'content-main', 'showtxt', 'txtnav', 'entry-content', 'post-content', 'article-content',
  'article-body', 'novel-content', 'chapter-body', 'reading-content', 'contentbox', 'storycontent']);

function linkTextRatio(node: HtmlNode): number {
  const rawLength = textContent(node).length;
  if (rawLength <= 0) return 1;
  const linkLength = elements(node, (child) => child.tag === 'a').reduce((sum, child) => sum + textContent(child).length, 0);
  return linkLength / rawLength;
}

function contentContainers(root: HtmlNode): HtmlNode[] {
  const named = elements(root, (node) => {
    const id = (node.attrs.id ?? '').toLowerCase();
    const classes = (node.attrs.class ?? '').toLowerCase().split(/\s+/);
    return NAMED_CONTENT_IDS.has(id) || classes.some((name) => NAMED_CONTENT_CLASSES.has(name));
  }).filter((node) => !forbiddenAncestor(node) && linkTextRatio(node) <= 0.6);
  if (named.length) return named.sort((a, b) => collectBody(b).length - collectBody(a).length);
  const articles = elements(root, (node) => node.tag === 'article' && !forbiddenAncestor(node) && linkTextRatio(node) <= 0.6);
  if (articles.length) return articles.sort((a, b) => collectBody(b).length - collectBody(a).length);
  // Unknown layouts must contain prose, not just a large cluster of links.
  return elements(root, (node) => ['div', 'section', 'main'].includes(node.tag) && !forbiddenAncestor(node) && !bodyExcluded(node))
    .map((node) => {
      const paragraphs = collectBody(node).split(/\n+/).filter((part) => part.length >= 40 && /[。！？.!?，,]/.test(part));
      const proseLength = paragraphs.join('').length;
      const rawLength = textContent(node).length;
      const linkLength = elements(node, (child) => child.tag === 'a').reduce((sum, child) => sum + textContent(child).length, 0);
      return { node, proseLength, score: proseLength * (1 - linkLength / Math.max(1, rawLength)) };
    })
    .filter((candidate) => candidate.proseLength >= 80 && candidate.score >= 80)
    .sort((a, b) => b.score - a.score || nodeDepth(b.node) - nodeDepth(a.node))
    .map((candidate) => candidate.node);
}

function chapterNextPage(root: HtmlNode, currentUrl: string, title: string): Pick<WebChapter, 'nextPageUrl' | 'pageNumber' | 'pageCount'> {
  const current = new URL(currentUrl);
  const pathMatch = current.pathname.match(/^(.*\/)([^/]+?)(?:_(\d+))?\.html$/i);
  const currentPage = Number(pathMatch?.[3] ?? 1);
  let nextPage: string | undefined;
  let futurePageEvidence = false;
  for (const anchor of elements(root, (node) => ['a', 'button'].includes(node.tag) || node.attrs.role === 'link' || !!node.attrs.onclick)) {
    const label = clean(textContent(anchor));
    const marker = `${anchor.attrs.id ?? ''} ${anchor.attrs.class ?? ''} ${anchor.attrs.title ?? ''} ${anchor.attrs.rel ?? ''}`;
    if (/^(?:下一章|下章|目录|返回目录|章节目录|next\s+chapter)$/i.test(label)) continue;
    let hidden = false;
    let inPager = false;
    for (let node: HtmlNode | undefined = anchor; node; node = node.parent) {
      if (hiddenNode(node) || overlayNode(node) || ['script', 'style', 'noscript'].includes(node.tag) || SKIP_WORDS.test(nodeLabel(node))) { hidden = true; break; }
      if (/(?:^|[\s_-])(?:pagination|pager|pagebar|pages)(?:$|[\s_-])/i.test(nodeLabel(node))) inPager = true;
    }
    if (hidden) continue;
    const explicitNext = /(?:下一页|下页|next[-_ ]?page)/i.test(`${marker} ${label}`) ||
      /^(?:next|›|»|>+)$/i.test(label) || /(?:^|\s)(?:next|next1|nextpage)(?:$|\s)/i.test(marker);
    const resolved = anchor.attrs.href ? sameOriginUrl(anchor.attrs.href, currentUrl, current.origin) : undefined;
    const candidate = resolved ? new URL(resolved) : undefined;
    const match = candidate?.pathname.match(/^(.*\/)([^/]+)_(\d+)\.html$/i);
    const sameChapter = !!(match && pathMatch && match[1] === pathMatch[1] && match[2] === pathMatch[2]);
    const numbered = /^\d+$/.test(label) && (inPager || sameChapter);
    if (!explicitNext && !numbered) continue;
    if (!explicitNext && numbered && Number(label) <= currentPage) continue;
    if (!resolved || !anchor.attrs.href || anchor.attrs.href.trim().startsWith('#') || !pathMatch || current.search) {
      throw new Error('章节分页格式不支持，无法确认正文完整');
    }
    if (!sameChapter || !match || candidate?.search || Number(match[3]) > 50) {
      throw new Error('章节分页格式不支持，无法确认正文完整');
    }
    if (!explicitNext && Number(match[3]) > currentPage + 1) { futurePageEvidence = true; continue; }
    if (Number(match[3]) !== currentPage + 1 ||
      (nextPage && nextPage !== resolved)) throw new Error('章节分页顺序不支持，无法确认正文完整');
    nextPage = resolved;
  }
  const unfinished = elements(root, (node) => ['p', 'div', 'span'].includes(node.tag) && !forbiddenAncestor(node))
    .some((node) => /本章未完[^。\n]{0,40}(?:下一页|继续阅读)/.test(node.children.filter((child) => typeof child === 'string').join('')));
  if (!nextPage && (futurePageEvidence || unfinished)) throw new Error('章节分页无法完整识别，正文可能未完');
  const titleTexts = [title, ...elements(root, (node) => node.tag === 'title' ||
    (['h1', 'h2'].includes(node.tag) && !ignoredTitleHeading(node) && !forbiddenAncestor(node))).map(textContent)];
  const counts = titleTexts.flatMap((value) => [...value.matchAll(/[（(]\s*(\d+)\s*\/\s*(\d+)\s*[）)]/g)]);
  let expectedTotal: number | undefined;
  for (const count of counts) {
    const position = Number(count[1]);
    const total = Number(count[2]);
    if (!pathMatch || current.search || position !== currentPage || position < 1 || position > total || total > 50 ||
      (expectedTotal !== undefined && total !== expectedTotal) || (position < total) !== !!nextPage) {
      throw new Error('章节分页页数不一致，无法确认正文完整');
    }
    expectedTotal = total;
  }
  return {
    ...(nextPage ? { nextPageUrl: nextPage } : {}),
    ...(pathMatch ? { pageNumber: currentPage } : {}),
    ...(expectedTotal !== undefined ? { pageCount: expectedTotal } : {}),
  };
}

export function parseWebChapter(html: string, inputUrl: string, fallbackTitle: string): WebChapter {
  const url = canonicalWebUrl(inputUrl);
  const root = parseHtml(stripEmbeddedDocuments(html));
  if (looksLikeChallenge(root)) throw new Error('网页返回验证码或加载错误');
  const content = contentContainers(root)[0];
  if (!content) throw new Error('未识别到正文容器');
  const text = collectBody(content).replace(/\n{3,}/g, '\n\n').trim();
  if (PRIVATE_USE.test(text) || text.length < 80) throw new Error('正文为空、过短或含无效字符');
  let title = chapterTitleFrom(root, content, fallbackTitle);
  const pagination = chapterNextPage(root, url, title);
  title = title.replace(/\s*[（(]\d+\/\d+[）)]\s*$/, '').replace(/\s*第\(\d+\/\d+\)页\s*$/, '').trim();
  if (!title || PRIVATE_USE.test(title)) throw new Error('章节缺少有效标题');
  return { title, text, ...pagination };
}
