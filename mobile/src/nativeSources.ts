import type { RemoteBook, RemoteCatalog, RemoteSource } from './tomatoApi';
import type { DecodedReaderChapter } from './readerContent';
import { sourceRef, splitSourceRef } from './sourceIdentity';
import { createNativeSourceEngine, requestSourceText, type NativeSourceRule } from './nativeSourceEngine';
import { nativeSiteRules } from './nativeSourceRules';
import { parseTianyaIndex, parseTianyaIndexPages, parseTianyaCatalog, parseTianyaChapter,
  tianyaBookIdFromUrl, tianyaBookUrl, tianyaChapterUrl } from './tianyaParser';
import { biqugeBookIdFromUrl, biqugeBookUrl, biqugeChapterUrl,
  parseBiqugeSearch, parseBiqugeCatalog, parseBiqugeChapter } from './biqugeParser';
import { webBookFromUrl, webBookCatalog, webReaderChapter } from './webNovelSources';
import { aaatxtSearch, aaatxtCatalog, aaatxtChapter } from './aaatxtSource';
import { ixdzs8Search, ixdzs8Catalog, ixdzs8Chapter } from './ixdzs8Source';
import { fsshuSearch, fsshuCatalog, fsshuChapter } from './fsshuSource';
import { biquge345Search, biquge345Catalog, biquge345Chapter } from './biquge345Source';
import { shucheng51Search, shucheng51Catalog, shucheng51Chapter, shucheng51BookIdFromUrl } from './shucheng51Source';
import { diyizhanSearch, diyizhanCatalog, diyizhanChapter } from './diyizhanSource';
import { washaiSearch, washaiCatalog, washaiChapter } from './washaiSource';
import type { SourceSearchStatus } from './tomatoApi';
export type { SourceSearchStatus } from './tomatoApi';

let tianyaIndex: { expires: number; books: RemoteBook[] } | undefined;
const catalogCache = new Map<string, { expires: number; catalog: RemoteCatalog }>();

function identity(ref: string): { site: string; raw: string } {
  const parsed = /^[0-9]{1,30}$/.test(ref) ? { site: 'tomato', raw: ref } : splitSourceRef(ref);
  if (parsed.site === 'tomato') throw new Error('番茄来源已移除；旧书架记录和本地文件仍可保留，无法继续联网获取');
  if (parsed.site === 'web') return parsed;
  if (!nativeSourceList.some((source) => source.id === parsed.site)) throw new Error('此来源尚未支持手机获取；已下载文件仍可离线阅读');
  return parsed;
}

function book(raw: string, title: string, site: string, author = '', description = '', coverUrl = ''): RemoteBook {
  const source = nativeSourceList.find((item) => item.id === site)!;
  return { id: sourceRef(site, raw), title, author, description, coverUrl,
    sourceId: site, sourceName: source.name };
}

export function nativeResolveBook(url: string): RemoteBook {
  let hostname = '';
  try { hostname = new URL(url).hostname.toLowerCase(); } catch { /* Let the generic URL validator report malformed links. */ }
  if (hostname === 'fanqienovel.com' || hostname.endsWith('.fanqienovel.com')) {
    throw new Error('番茄来源已移除；请粘贴其他来源的目录网址');
  }
  const resolved = sourceEngine.resolveBook(url);
  if (resolved) return { ...book(resolved.raw, resolved.raw, resolved.site),
    ...(resolved.resourceUrl ? { resourceUrl: resolved.resourceUrl } : {}) };
  return webBookFromUrl(url);
}

function throwIfSearchCancelled(signal?: AbortSignal): void {
  if (signal?.aborted) throw new Error('搜索已取消');
}

async function searchBiquge5(keyword: string, signal?: AbortSignal): Promise<RemoteBook[]> {
  const base = nativeSiteRules.biquge5.origin;
  const html = await requestSourceText(`${base}/search.php?q=${encodeURIComponent(keyword)}`, signal, 25000, {}, '搜索已取消');
  return parseBiqugeSearch(html)
    .map((item) => book(item.rawId, item.title, 'biquge5', item.author, item.description, item.coverUrl));
}

async function searchTianya(keyword: string, signal?: AbortSignal): Promise<RemoteBook[]> {
  if (!tianyaIndex || tianyaIndex.expires < Date.now()) {
    const first = await requestSourceText(`${nativeSiteRules.tianyabooks.origin}/cn/`, signal, 25000, {}, '搜索已取消');
    throwIfSearchCancelled(signal);
    const entries = parseTianyaIndex(first);
    for (const url of parseTianyaIndexPages(first)) {
      const html = await requestSourceText(url, signal, 25000, {}, '搜索已取消');
      throwIfSearchCancelled(signal);
      const page = parseTianyaIndex(html);
      if (!page.length) throw new Error('天涯索引分页没有返回有效条目，请重试');
      entries.push(...page);
    }
    const unique = new Map(entries.map((entry) => [entry.rawId, entry]));
    const books = [...unique.values()].map((item) => book(item.rawId, item.title, 'tianyabooks', item.author));
    if (!books.length) throw new Error('天涯书库没有返回有效索引');
    throwIfSearchCancelled(signal);
    tianyaIndex = { expires: Date.now() + 10 * 60 * 1000, books };
  }
  throwIfSearchCancelled(signal);
  const terms = keyword.normalize('NFKC').toLowerCase().trim().split(/[\s,，、;；:：|｜]+/);
  return tianyaIndex.books.filter((item) => terms.every((term) => `${item.title} ${item.author}`.normalize('NFKC').toLowerCase().includes(term)));
}

async function catalogTianya(raw: string, signal?: AbortSignal): Promise<RemoteCatalog> {
  const site = nativeSiteRules.tianyabooks.id;
  const sourceName = nativeSiteRules.tianyabooks.name;
  const html = await requestSourceText(tianyaBookUrl(raw), signal, 25000, {}, '下载已取消');
  const parsed = parseTianyaCatalog(html, raw);
  return { title: parsed.title, sourceId: site, sourceName,
    chapters: parsed.chapters.map((chapter) => ({ id: sourceRef(site, chapter.rawId), title: chapter.title })) };
}

async function catalogBiquge5(raw: string, signal?: AbortSignal): Promise<RemoteCatalog> {
  const site = nativeSiteRules.biquge5.id;
  const sourceName = nativeSiteRules.biquge5.name;
  const firstUrl = biqugeBookUrl(raw);
  const first = parseBiqugeCatalog(await requestSourceText(firstUrl, signal, 25000, {}, '下载已取消'), raw);
  const chapters = new Map(first.chapters.map((item) => [item.rawId, item]));
  const pending = [...first.pageUrls];
  const seen = new Set([firstUrl]);
  while (pending.length) {
    const url = pending.shift()!;
    if (seen.has(url)) continue;
    if (seen.size >= 200) throw new Error('目录分页过多，已停止读取');
    seen.add(url);
    const parsed = parseBiqugeCatalog(await requestSourceText(url, signal, 25000, {}, '下载已取消'), raw);
    if (parsed.title !== first.title) throw new Error('目录分页书名不一致，已停止读取');
    parsed.chapters.forEach((item) => chapters.set(item.rawId, item));
    pending.push(...parsed.pageUrls.filter((page) => !seen.has(page)));
  }
  return { title: first.title, sourceId: site, sourceName,
    chapters: [...chapters.values()].map((chapter) => ({ id: sourceRef(site, chapter.rawId), title: chapter.title })) };
}

async function chapterTianya(rawBookId: string, rawChapterId: string, title: string,
  signal?: AbortSignal): Promise<DecodedReaderChapter> {
  const html = await requestSourceText(tianyaChapterUrl(rawBookId, rawChapterId), signal, 25000, {}, '下载已取消');
  const result = parseTianyaChapter(html, title);
  if (/[\uE000-\uF8FF\uFFFD]/.test(result.text)) throw new Error('正文包含未知字符，已停止保存');
  return result;
}

async function chapterBiquge5(rawBookId: string, rawChapterId: string, title: string,
  signal?: AbortSignal): Promise<DecodedReaderChapter> {
  let url: string | undefined = biqugeChapterUrl(rawBookId, rawChapterId);
  const seen = new Set<string>();
  const texts: string[] = [];
  let firstTitle = '';
  while (url) {
    if (seen.has(url) || seen.size >= 50) throw new Error('正文分页重复或过多，已停止保存');
    seen.add(url);
    const html = await requestSourceText(url, signal, 25000, {}, '下载已取消');
    const parsed = parseBiqugeChapter(html, rawBookId, rawChapterId, title);
    if (!firstTitle) firstTitle = parsed.title;
    else if (parsed.title !== firstTitle) throw new Error('正文分页标题不一致，已停止保存');
    texts.push(parsed.text);
    url = parsed.nextPageUrl;
  }
  return { title: firstTitle, text: texts.join('\n\n') };
}

const sourceRules: NativeSourceRule[] = [
  { ...nativeSiteRules.fsshu, search: fsshuSearch, catalog: fsshuCatalog, chapter: fsshuChapter },
  { ...nativeSiteRules.biquge345, search: biquge345Search, catalog: biquge345Catalog, chapter: biquge345Chapter },
  { ...nativeSiteRules.ixdzs8, search: ixdzs8Search, catalog: ixdzs8Catalog, chapter: ixdzs8Chapter },
  { ...nativeSiteRules.biquge5, resolveBookId: biqugeBookIdFromUrl, search: searchBiquge5,
    catalog: catalogBiquge5, chapter: chapterBiquge5 },
  { ...nativeSiteRules.tianyabooks, resolveBookId: tianyaBookIdFromUrl, search: searchTianya,
    catalog: catalogTianya, chapter: chapterTianya },
  { ...nativeSiteRules.aaatxt, search: aaatxtSearch, catalog: aaatxtCatalog, chapter: aaatxtChapter },
  { ...nativeSiteRules.shucheng51, resolveBookId: shucheng51BookIdFromUrl,
    search: shucheng51Search, catalog: shucheng51Catalog, chapter: shucheng51Chapter },
  { ...nativeSiteRules.diyizhan, search: diyizhanSearch, catalog: diyizhanCatalog, chapter: diyizhanChapter },
  { ...nativeSiteRules.washai, search: washaiSearch, catalog: washaiCatalog, chapter: washaiChapter },
];
const sourceEngine = createNativeSourceEngine(sourceRules);
export const nativeSourceList: RemoteSource[] = sourceEngine.sourceList;

async function searchSource(keyword: string, source: string, signal?: AbortSignal): Promise<RemoteBook[]> {
  return sourceEngine.search(source, keyword, signal);
}

function abortError(): Error { return new Error('搜索已取消'); }

async function searchWithDeadline(keyword: string, source: RemoteSource, parentSignal?: AbortSignal): Promise<RemoteBook[]> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let cancel: (() => void) | undefined;
  try {
    if (parentSignal?.aborted) throw abortError();
    const deadline = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => { controller.abort(); reject(new Error('请求超时')); }, 15000);
    });
    const cancelled = new Promise<never>((_resolve, reject) => {
      cancel = () => { controller.abort(); reject(abortError()); };
      parentSignal?.addEventListener('abort', cancel, { once: true });
    });
    return await Promise.race([searchSource(keyword, source.id, controller.signal), deadline, cancelled]);
  } finally {
    if (timer) clearTimeout(timer);
    if (cancel) parentSignal?.removeEventListener('abort', cancel);
  }
}

export async function nativeSearchBooks(keyword: string, source = 'all', onWarnings?: (message: string) => void, signal?: AbortSignal,
  onUpdate?: (books: RemoteBook[], statuses: SourceSearchStatus[]) => void): Promise<RemoteBook[]> {
  throwIfSearchCancelled(signal);
  if (!keyword.trim()) return [];
  const sources = source === 'all' ? nativeSourceList.filter((item) => item.searchable) : nativeSourceList.filter((item) => item.id === source && item.searchable);
  if (!sources.length) throw new Error('手机模式暂不支持此书源');
  const sourceBooks: RemoteBook[][] = sources.map(() => []);
  const currentBooks = () => {
    const books = new Map<string, RemoteBook>();
    sourceBooks.flat().forEach((item) => books.set(item.id, item));
    return [...books.values()];
  };
  const statuses: SourceSearchStatus[] = sources.map(({ id, name }) => ({ id, name, state: 'searching', count: 0 }));
  let succeeded = 0;
  const updates = sources.map(async (item, index) => {
    try {
      const results = await searchWithDeadline(keyword.trim(), item, signal);
      if (signal?.aborted) return;
      succeeded += 1;
      sourceBooks[index] = results;
      statuses[index] = { id: item.id, name: item.name, state: 'success', count: results.length };
    } catch (error) {
      if (signal?.aborted) return;
      const message = error instanceof Error ? error.message : '请求失败';
      statuses[index] = { id: item.id, name: item.name, state: 'failed', count: 0, message };
    }
    if (!signal?.aborted) onUpdate?.(currentBooks(), statuses.map((status) => ({ ...status })));
  });
  await Promise.all(updates);
  throwIfSearchCancelled(signal);
  const failures = statuses.filter((status) => status.state === 'failed')
    .map(({ name, message }) => `${name}：${message ?? '请求失败'}`);
  if (!succeeded) throw new Error(failures.join('；'));
  onWarnings?.(failures.length ? `部分书源不可用，已显示其余结果。${failures.join('；')}`
    : source === 'tianyabooks' ? '天涯搜索范围为华文文学索引；其他分类可粘贴目录链接。' : '');
  return currentBooks();
}

async function fetchCatalog(site: string, raw: string, signal?: AbortSignal): Promise<RemoteCatalog> {
  return sourceEngine.catalog(site, raw, signal);
}

export async function nativeBookCatalog(bookId: string, signal?: AbortSignal): Promise<RemoteCatalog> {
  if (signal?.aborted) throw new Error('下载已取消');
  const parsed = identity(bookId);
  if (parsed.site === 'web') return webBookCatalog(bookId, signal);
  const cached = catalogCache.get(bookId);
  if (cached && cached.expires > Date.now()) return cached.catalog;
  const catalog = await fetchCatalog(parsed.site, parsed.raw, signal);
  if (signal?.aborted) throw new Error('下载已取消');
  if (catalogCache.size >= 20) catalogCache.delete(catalogCache.keys().next().value!);
  catalogCache.set(bookId, { expires: Date.now() + 60000, catalog });
  return catalog;
}

export async function nativeReaderChapter(bookId: string, chapterId: string, title: string, signal?: AbortSignal): Promise<DecodedReaderChapter> {
  if (signal?.aborted) throw new Error('下载已取消');
  const book = identity(bookId), chapter = identity(chapterId);
  if (book.site !== chapter.site) throw new Error('章节来源与小说不一致，已停止下载');
  if (book.site === 'web') return webReaderChapter(bookId, chapterId, title, signal);
  const catalog = await nativeBookCatalog(bookId, signal);
  const item = catalog.chapters.find((entry) => entry.id === chapterId);
  if (!item) throw new Error('请求的章节不属于此小说，已停止下载');
  if (item.accessible === false) throw new Error('此章节需要登录或购买，请调整下载范围');
  const sourceTitle = book.site === 'fsshu' || book.site === 'biquge345' || book.site === 'shucheng51'
    || book.site === 'diyizhan' || book.site === 'washai' ? item.title : title;
  return sourceEngine.chapter(book.site, book.raw, chapter.raw, sourceTitle, signal);
}
