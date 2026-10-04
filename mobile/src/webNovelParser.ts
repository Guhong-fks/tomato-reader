import { elements, HtmlNode, parseHtml, textContent } from './htmlTree';

const MAX_URL_LENGTH = 1536;
const PRIVATE_USE = /\uFFFD|[\uE000-\uF8FF]|[\u{F0000}-\u{FFFFD}]|[\u{100000}-\u{10FFFD}]/u;
const CHAPTER_TITLE = /(?:第\s*[\d零〇一二三四五六七八九十百千万两廿卅\d]+\s*(?:章|节|回|卷|篇|部|集))|^(?:序章|序言|楔子|引子|前言|后记|番外(?:篇)?)(?:\s|$)/;
const DROP_TAGS = new Set(['script', 'style', 'noscript', 'svg', 'head', 'nav', 'header', 'footer', 'aside', 'form', 'button', 'iframe']);
const SKIP_WORDS = /(?:^|[\s_-])(?:ad|ads|adbox|adsbygoogle|advert|advertising|advertisement|banner|promo|promotion|sponsor|sponsored|recommend|recommended|related|latest|newest|recent|footer|navbar|navigation|sidebar|search|result|hot|share|comment|login|register)(?:$|[\s_-])|(?:广告|推广|赞助|推荐内容)/i;
const BODY_SKIP_WORDS = /(?:^|[\s_-])(catalog|chapterlist|chapter-list|book_list2|listmain|pagination)(?:$|[\s_-])/i;

export type WebChapterRef = { url: string; title: string };
export type WebCatalog = { title: string; author: string; chapters: WebChapterRef[]; pageUrls: string[] };
export type WebChapter = { title: string; text: string; nextPageUrl?: string };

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

function forbiddenAncestor(node: HtmlNode): boolean {
  for (let current: HtmlNode | undefined = node; current; current = current.parent) {
    if (DROP_TAGS.has(current.tag) || SKIP_WORDS.test(nodeLabel(current))) return true;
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
    const role = (current.attrs.role ?? '').toLowerCase();
    if (current.tag === 'form' || role === 'dialog' || current.attrs['aria-modal'] === 'true' ||
      /(?:^|[\s_-])(login|dialog|modal|overlay|popup)(?:$|[\s_-])/i.test(nodeLabel(current))) return true;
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
  return id === 'list' || /(?:^|[\s_-])(listmain|book_list2|chapter-list|chapterlist|catalog|mulu-list)(?:$|[\s_-])/.test(`${id} ${classes}`);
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

function catalogPageUrls(root: HtmlNode, base: string, origin: string): string[] {
  const current = new URL(base);
  const directory = current.pathname.endsWith('/') ? current.pathname : current.pathname.slice(0, current.pathname.lastIndexOf('/') + 1);
  const output: string[] = [];
  const seen = new Set<string>();
  for (const anchor of elements(root, (node) => node.tag === 'a' && !!node.attrs.href && !forbiddenAncestor(node))) {
    const resolved = sameOriginUrl(anchor.attrs.href, base, origin);
    if (!resolved) continue;
    const url = new URL(resolved);
    const match = url.pathname.match(/^(.+\/)(?:index[_-]?(\d+)\.html|page[_-]?(\d+)\.html)$/i);
    if (!match || match[1] !== directory) continue;
    const page = Number(match[2] ?? match[3]);
    if (page < 2 || page > 200 || seen.has(resolved)) continue;
    seen.add(resolved);
    output.push(resolved);
  }
  return output;
}

function hasUnknownCatalogPagination(root: HtmlNode, base: string, origin: string, accepted: string[]): boolean {
  const current = new URL(base);
  const directory = current.pathname.endsWith('/') ? current.pathname : current.pathname.slice(0, current.pathname.lastIndexOf('/') + 1);
  for (const anchor of elements(root, (node) => node.tag === 'a' && !!node.attrs.href)) {
    let inPager = false;
    for (let current: HtmlNode | undefined = anchor; current; current = current.parent) {
      if (/(?:^|[\s_-])(pagination|pager|pagebar|pages)(?:$|[\s_-])/i.test(nodeLabel(current))) { inPager = true; break; }
      if (current.tag === 'body' || current.tag === '#root') break;
    }
    const label = clean(textContent(anchor));
    const isNext = /^(?:下一页|下页|next|›|»|>+)$/i.test(label) || /下一页|下页|next-page/i.test(`${anchor.attrs.id ?? ''} ${anchor.attrs.class ?? ''}`);
    if ((anchor.attrs.href ?? '').trim().startsWith('#')) continue;
    if (!inPager && !isNext) continue;
    const resolved = sameOriginUrl(anchor.attrs.href, base, origin);
    if (!resolved || accepted.includes(resolved)) continue;
    const path = new URL(resolved).pathname;
    const validPageOne = path.match(/^(.+\/)(?:index[_-]?(\d+)\.html|page[_-]?(\d+)\.html)$/i);
    if (!validPageOne || validPageOne[1] !== directory || Number(validPageOne[2] ?? validPageOne[3]) !== 1) return true;
  }
  return false;
}

function looksLikeChallenge(root: HtmlNode): boolean {
  const visible = [titleFrom(root), ...elements(root, (node) => node.tag === 'h1' || node.tag === 'title').map(textContent),
    clean(textContent(root)).slice(0, 800)].join(' ');
  return /(验证码|人机验证|安全验证|访问验证|请完成验证|checking your browser|just a moment|access denied|页面加载失败|加载失败|404 not found|小说不存在)/i.test(visible);
}

export function parseWebCatalog(html: string, inputUrl: string): WebCatalog {
  const urlText = canonicalWebUrl(inputUrl);
  const url = new URL(urlText);
  const root = parseHtml(stripEmbeddedDocuments(html));
  const docTitle = elements(root, (node) => node.tag === 'title').map(textContent).join(' ');
  const h1Text = elements(root, (node) => node.tag === 'h1').map(textContent).join(' ');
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
  return DROP_TAGS.has(node.tag) || SKIP_WORDS.test(nodeLabel(node)) || BODY_SKIP_WORDS.test(nodeLabel(node)) ||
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
    .replace(/ *\n */g, '\n').replace(/\n{3,}/g, '\n\n').trim();
}

function contentContainers(root: HtmlNode): HtmlNode[] {
  const explicit = elements(root, (node) => {
    const id = (node.attrs.id ?? '').toLowerCase();
    const classes = (node.attrs.class ?? '').toLowerCase().split(/\s+/);
    return ['content', 'chaptercontent', 'booktxt', 'nr'].includes(id) ||
      classes.some((name) => ['read-content', 'readcontent', 'chapter-content', 'chaptercontent', 'booktxt', 'content-main'].includes(name)) ||
      node.tag === 'article';
  }).filter((node) => !forbiddenAncestor(node));
  return explicit.sort((a, b) => collectBody(b).length - collectBody(a).length);
}

function chapterNextPage(root: HtmlNode, currentUrl: string): string | undefined {
  const current = new URL(currentUrl);
  const pathMatch = current.pathname.match(/^(.*\/)([^/]+?)(?:_(\d+))?\.html$/i);
  if (!pathMatch) return undefined;
  const directory = pathMatch[1];
  const chapter = pathMatch[2];
  const currentPage = Number(pathMatch[3] ?? 1);
  for (const anchor of elements(root, (node) => node.tag === 'a' && !!node.attrs.href && !forbiddenAncestor(node))) {
    const id = (anchor.attrs.id ?? '').toLowerCase();
    const label = `${anchor.attrs.class ?? ''} ${anchor.attrs.title ?? ''} ${textContent(anchor)}`.toLowerCase();
    if (!(id === 'next' || id === 'next1' || id === 'nextpage' || /(下一页|next[-_ ]?page)/i.test(label))) continue;
    const resolved = sameOriginUrl(anchor.attrs.href, currentUrl, current.origin);
    if (!resolved) continue;
    const candidate = new URL(resolved);
    const match = candidate.pathname.match(/^(.*\/)([^/]+)_(\d+)\.html$/i);
    if (!match || match[1] !== directory || match[2] !== chapter) continue;
    const page = Number(match[3]);
    if (page < 2 || page > 50 || page <= currentPage) continue;
    return resolved;
  }
  return undefined;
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
  title = title.replace(/\s*[（(]\d+\/\d+[）)]\s*$/, '').replace(/\s*第\(\d+\/\d+\)页\s*$/, '').trim();
  if (!title || PRIVATE_USE.test(title)) throw new Error('章节缺少有效标题');
  const nextPageUrl = chapterNextPage(root, url);
  return nextPageUrl ? { title, text, nextPageUrl } : { title, text };
}
