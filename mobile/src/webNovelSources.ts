import type { RemoteBook, RemoteCatalog } from './tomatoApi';
import { sourceRef, splitSourceRef } from './sourceIdentity';
import { nativeRequestText } from './nativeHttp';
import { canonicalWebUrl, parseWebCatalog, parseWebChapter } from './webNovelParser';
import { requestWebPage, type WebPageSnapshot } from './webPageSession';
import { elements, parseHtml, textContent } from './htmlTree';

const catalogs = new Map<string, { expires: number; value: RemoteCatalog }>();
const MAX_CATALOG_PAGES = 50;

type ParsedPage<T> = { snapshot: WebPageSnapshot; parsed: T };

function isCancellation(error: unknown, signal?: AbortSignal): boolean {
  return !!signal?.aborted || (error instanceof Error &&
    (error.name === 'AbortError' || /(?:下载已取消|请求已取消)/.test(error.message)));
}

async function loadParsedPage<T>(url: string, parse: (html: string, url: string) => T,
  signal?: AbortSignal): Promise<ParsedPage<T>> {
  if (signal?.aborted) throw new Error('下载已取消');
  try {
    const html = await nativeRequestText(url, signal, 8000);
    if (signal?.aborted) throw new Error('下载已取消');
    return { snapshot: { url, html }, parsed: parse(html, url) };
  } catch (error) {
    if (isCancellation(error, signal)) throw new Error('下载已取消');
  }

  if (signal?.aborted) throw new Error('下载已取消');
  const snapshot = await requestWebPage(url, signal);
  if (signal?.aborted) throw new Error('下载已取消');
  return { snapshot, parsed: parse(snapshot.html, snapshot.url) };
}

export function webBookFromUrl(input: string): RemoteBook {
  const url = canonicalWebUrl(input);
  return { id: sourceRef('web', url), title: new URL(url).hostname, author: '', description: '', coverUrl: '',
    sourceId: 'web', sourceName: new URL(url).hostname, resourceUrl: url };
}

function urlFromId(ref: string): string {
  const value = splitSourceRef(ref);
  if (value.site !== 'web') throw new Error('不是网页资源');
  const url = canonicalWebUrl(value.raw);
  if (url !== value.raw) throw new Error('网页资源 ID 无效');
  return url;
}

async function completeCatalog(first: WebPageSnapshot, signal?: AbortSignal, initial?: ReturnType<typeof parseWebCatalog>): Promise<RemoteCatalog> {
  const url = canonicalWebUrl(first.url);
  const parsed = initial ?? parseWebCatalog(first.html, url);
  const seen = new Set([url]);
  const chapters = new Map(parsed.chapters.map((chapter) => [chapter.url, chapter]));
  const pending = [...parsed.pageUrls];
  while (pending.length) {
    if (signal?.aborted) throw new Error('下载已取消');
    const next = pending.shift()!;
    if (seen.has(next)) continue;
    if (seen.size >= MAX_CATALOG_PAGES) throw new Error('目录分页超过 50 页，请选择其他资源');
    seen.add(next);
    const { parsed: more } = await loadParsedPage(next, parseWebCatalog, signal);
    if (more.title !== parsed.title) throw new Error('目录分页书名不一致，已停止识别');
    more.chapters.forEach((chapter) => chapters.set(chapter.url, chapter));
    pending.push(...more.pageUrls.filter((pageUrl) => !seen.has(pageUrl)));
  }
  return { title: parsed.title, author: parsed.author, sourceId: 'web', sourceName: new URL(url).hostname,
    chapters: [...chapters.values()].map((chapter) => ({ id: sourceRef('web', chapter.url), title: chapter.title })) };
}

function saveCatalog(id: string, value: RemoteCatalog) {
  if (catalogs.size >= 20) catalogs.delete(catalogs.keys().next().value!);
  catalogs.set(id, { expires: Date.now() + 60000, value });
}

function chineseNumber(value: string): number | undefined {
  const digits: Record<string, number> = { 零: 0, 〇: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4,
    五: 5, 六: 6, 七: 7, 八: 8, 九: 9 };
  const smallUnits: Record<string, number> = { 十: 10, 百: 100, 千: 1000 };
  if (!/[十百千万廿卅]/.test(value)) {
    const digitsOnly = value.replace(/[零〇一二两三四五六七八九]/g, (digit) => String(digits[digit]));
    const result = Number(digitsOnly);
    return Number.isFinite(result) && result > 0 ? result : undefined;
  }
  let total = 0, section = 0, number = 0;
  for (const char of value) {
    if (char >= '0' && char <= '9') { number = number * 10 + Number(char); continue; }
    if (Object.prototype.hasOwnProperty.call(digits, char)) { number = digits[char]; continue; }
    if (char === '廿' || char === '卅') { section += char === '廿' ? 20 : 30; continue; }
    if (smallUnits[char]) {
      section += (number || 1) * smallUnits[char];
      number = 0;
      continue;
    }
    if (char === '万') {
      total += (section + number || 1) * 10000;
      section = 0; number = 0;
      continue;
    }
    return undefined;
  }
  const result = total + section + number;
  return Number.isFinite(result) && result > 0 ? result : undefined;
}

function chapterOrdinal(title: string): number | undefined {
  const normalizedDigits = title.replace(/[０-９]/g, (digit) => String.fromCharCode(digit.charCodeAt(0) - 0xfee0));
  const match = /第\s*([0-9零〇一二两三四五六七八九十百千万廿卅]+)\s*(?:章|节|回|卷|篇|部|集)/.exec(normalizedDigits);
  return match ? chineseNumber(match[1]) : undefined;
}

function normalizedChapterTitle(title: string): string {
  return title.normalize('NFKC').toLocaleLowerCase().replace(/[\s\p{P}\p{S}_]+/gu, '');
}

export function webChapterTitleMatches(expected: string, actual: string): boolean {
  const actualOrdinal = chapterOrdinal(actual);
  const expectedOrdinal = chapterOrdinal(expected);
  if (actualOrdinal !== undefined || expectedOrdinal !== undefined) {
    return actualOrdinal !== undefined && actualOrdinal === expectedOrdinal;
  }
  return normalizedChapterTitle(actual) === normalizedChapterTitle(expected);
}

/** Uses the page the user actually chose, including its rendered dynamic DOM. */
export async function inspectWebCatalog(snapshot: WebPageSnapshot, signal?: AbortSignal): Promise<RemoteBook> {
  if (signal?.aborted) throw new Error('下载已取消');
  const book = webBookFromUrl(snapshot.url);
  const catalog = await completeCatalog(snapshot, signal);
  if (signal?.aborted) throw new Error('下载已取消');
  saveCatalog(book.id, catalog);
  return { ...book, title: catalog.title, author: catalog.author || '' };
}

type WebResourceEntry = {
  book: RemoteBook;
  catalog: RemoteCatalog;
  chapterIndex?: number;
  initialChapter?: { title: string; text: string };
};

/** Catalog links are hints only: membership is proved against the complete catalog. */
export async function inspectWebResource(snapshot: WebPageSnapshot, signal?: AbortSignal): Promise<WebResourceEntry> {
  if (signal?.aborted) throw new Error('下载已取消');
  const currentUrl = canonicalWebUrl(snapshot.url);
  let body: ReturnType<typeof parseWebChapter>;
  try { body = parseWebChapter(snapshot.html, currentUrl, ''); }
  catch (bodyError) {
    // A genuine directory has no readable body; preserve its existing entry flow.
    try { parseWebCatalog(snapshot.html, currentUrl); }
    catch { throw bodyError; }
    const book = await inspectWebCatalog(snapshot, signal);
    return { book, catalog: await webBookCatalog(book.id, signal) };
  }
  // A density fallback can also find a book synopsis on a real directory page.
  // Do not reinterpret that synopsis as a chapter just because it is long.
  if (!/第\s*[\d零〇一二三四五六七八九十百千万两廿卅]+\s*[章节回卷篇部集]|^(?:序章|序言|楔子|引子|前言|后记|番外)/.test(body.title) || /章节列表|章节目录|全部章节/.test(body.title)) {
    let directory: ReturnType<typeof parseWebCatalog> | undefined;
    try { directory = parseWebCatalog(snapshot.html, currentUrl); } catch { /* Not a directory. */ }
    if (directory) {
      const book = await inspectWebCatalog(snapshot, signal);
      return { book, catalog: await webBookCatalog(book.id, signal) };
    }
  }
  const root = parseHtml(snapshot.html.replace(/<script\b[^>]*>[\s\S]*?<\/script\s*>/gi, ''));
  const candidates = new Set<string>();
  for (const node of elements(root, (node) => node.tag === 'a' || node.tag === 'meta')) {
    const isMeta = node.tag === 'meta' && /^(?:og:novel:read_url|og:novel:book_url)$/i.test(node.attrs.property ?? node.attrs.name ?? '');
    if (!isMeta && (node.tag !== 'a' || !/^(?:返回|回到|查看|全部|章节|小说|本书|书籍|回)?\s*(?:目录|章节目录|全部章节|目\s*录)\s*[»›>]*$/.test(textContent(node)))) continue;
    try {
      const url = canonicalWebUrl(isMeta ? node.attrs.content : node.attrs.href, currentUrl);
      if (url !== currentUrl && new URL(url).origin === new URL(currentUrl).origin && candidates.size < 8) candidates.add(url);
    } catch { /* Ignore non-web, private, credentialed and foreign hints. */ }
  }
  if (!candidates.size) throw new Error('已识别正文，但未找到可验证的目录链接，请打开本书目录后重试');
  for (const url of candidates) {
    if (signal?.aborted) throw new Error('下载已取消');
    let catalog: RemoteCatalog;
    try {
      const first = await loadParsedPage(url, parseWebCatalog, signal);
      catalog = await completeCatalog(first.snapshot, signal, first.parsed);
    } catch (error) {
      if (isCancellation(error, signal)) throw new Error('下载已取消');
      continue;
    }
    const chapterIndex = catalog.chapters.findIndex((chapter) => urlFromId(chapter.id) === currentUrl);
    if (chapterIndex < 0 || !webChapterTitleMatches(catalog.chapters[chapterIndex].title, body.title)) continue;
    const initialChapter = await completeReaderChapter(catalog.chapters[chapterIndex], signal, snapshot);
    if (signal?.aborted) throw new Error('下载已取消');
    const book = { ...webBookFromUrl(url), title: catalog.title, author: catalog.author || '' };
    saveCatalog(book.id, catalog);
    return { book, catalog, chapterIndex, initialChapter };
  }
  throw new Error('无法确认当前章节属于所发现的目录，已停止进入阅读；请打开本书目录后重试');
}

export async function webBookCatalog(id: string, signal?: AbortSignal): Promise<RemoteCatalog> {
  if (signal?.aborted) throw new Error('下载已取消');
  const url = urlFromId(id);
  const cached = catalogs.get(id);
  if (cached && cached.expires > Date.now()) return cached.value;
  const first = await loadParsedPage(url, parseWebCatalog, signal);
  const catalog = await completeCatalog(first.snapshot, signal, first.parsed);
  saveCatalog(id, catalog);
  return catalog;
}

export async function webReaderChapter(bookId: string, chapterId: string, title: string, signal?: AbortSignal) {
  const url = urlFromId(chapterId), bookUrl = urlFromId(bookId);
  if (new URL(url).origin !== new URL(bookUrl).origin) throw new Error('章节与目录不在同一网站');
  const catalog = await webBookCatalog(bookId, signal);
  const catalogChapter = catalog.chapters.find((chapter) => chapter.id === chapterId);
  if (!catalogChapter) throw new Error('请求的章节不属于此小说');
  return completeReaderChapter(catalogChapter, signal);
}

async function completeReaderChapter(catalogChapter: RemoteCatalog['chapters'][number], signal?: AbortSignal, first?: WebPageSnapshot) {
  const url = urlFromId(catalogChapter.id);
  const seen = new Set<string>();
  const texts: string[] = [];
  let next: string | undefined = url, chapterTitle = '';
  let expectedPages: number | undefined;
  while (next) {
    if (signal?.aborted) throw new Error('下载已取消');
    if (seen.has(next) || seen.size >= 50) throw new Error('正文分页重复或超过 50 页，已停止保存');
    seen.add(next);
    const chapter: ReturnType<typeof parseWebChapter> = first && next === url
      ? parseWebChapter(first.html, first.url, catalogChapter.title)
      : (await loadParsedPage(next, (html, pageUrl) => parseWebChapter(html, pageUrl, catalogChapter.title), signal)).parsed;
    if (!webChapterTitleMatches(catalogChapter.title, chapter.title)) {
      throw new Error('正文章节与目录不一致，已停止保存');
    }
    if (chapterTitle && chapter.title !== chapterTitle) throw new Error('正文分页章节名不一致，已停止保存');
    if (chapter.pageCount !== undefined) {
      if (expectedPages !== undefined && expectedPages !== chapter.pageCount) throw new Error('正文分页总页数变化，无法确认完整章节');
      expectedPages = chapter.pageCount;
    }
    if (expectedPages !== undefined && (seen.size > expectedPages ||
      (seen.size < expectedPages) !== !!chapter.nextPageUrl)) throw new Error('正文分页未达到声明页数，无法确认完整章节');
    chapterTitle = chapter.title;
    texts.push(chapter.text);
    next = chapter.nextPageUrl;
  }
  return { title: chapterTitle, text: texts.join('\n\n') };
}
