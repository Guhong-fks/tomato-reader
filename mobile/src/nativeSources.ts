import type { RemoteBook, RemoteCatalog, RemoteSource } from './tomatoApi';
import type { DecodedReaderChapter } from './readerContent';
import { sourceRef, splitSourceRef } from './sourceIdentity';
import { createNativeSourceEngine, type NativeSourceRule } from './nativeSourceEngine';
import { nativeSiteRules } from './nativeSourceRules';
import { webBookFromUrl, webBookCatalog, webReaderChapter } from './webNovelSources';
import { aaatxtSearch, aaatxtCatalog, aaatxtChapter } from './aaatxtSource';
import { ixdzs8Search, ixdzs8Catalog, ixdzs8Chapter } from './ixdzs8Source';
import { fsshuSearch, fsshuCatalog, fsshuChapter } from './fsshuSource';
import { biquge345Search, biquge345Catalog, biquge345Chapter } from './biquge345Source';
import { shucheng51Search, shucheng51Catalog, shucheng51Chapter, shucheng51BookIdFromUrl } from './shucheng51Source';
import { diyizhanSearch, diyizhanCatalog, diyizhanChapter } from './diyizhanSource';
import { washaiSearch, washaiCatalog, washaiChapter } from './washaiSource';
import { biquge5Search, biquge5Catalog, biquge5Chapter, biquge5BookIdFromUrl } from './biquge5Source';
import { tianyabooksSearch, tianyabooksCatalog, tianyabooksChapter, tianyabooksBookIdFromUrl } from './tianyabooksSource';
import type { SourceSearchStatus } from './tomatoApi';
export type { SourceSearchStatus } from './tomatoApi';

const CATALOG_CACHE_TTL_MS = 10 * 60 * 1000;
const CATALOG_CACHE_MAX_ENTRIES = 32;
const catalogCache = new Map<string, { expires: number; catalog: RemoteCatalog }>();

export function invalidateBookCatalogCache(bookId?: string): void {
  if (bookId === undefined) catalogCache.clear();
  else catalogCache.delete(bookId);
}

function identity(ref: string): { site: string; raw: string } {
  const parsed = /^[0-9]{1,30}$/.test(ref) ? { site: 'tomato', raw: ref } : splitSourceRef(ref);
  if (parsed.site === 'tomato') throw new Error('番茄来源已移除；旧书架记录和本地文件仍可保留，无法继续联网获取');
  if (parsed.site === 'web') return parsed;
  if (!nativeSourceList.some((source) => source.id === parsed.site)) throw new Error('此来源尚未支持手机获取；已下载文件仍可离线阅读');
  return parsed;
}

export function nativeResolveBook(url: string): RemoteBook {
  let hostname = '';
  try { hostname = new URL(url).hostname.toLowerCase(); } catch { /* Let the generic URL validator report malformed links. */ }
  if (hostname === 'fanqienovel.com' || hostname.endsWith('.fanqienovel.com')) {
    throw new Error('番茄来源已移除；请粘贴其他来源的目录网址');
  }
  const resolved = sourceEngine.resolveBook(url);
  if (resolved) {
    const source = nativeSourceList.find((item) => item.id === resolved.site)!;
    return { id: sourceRef(resolved.site, resolved.raw), title: resolved.raw, author: '', description: '',
      coverUrl: '', sourceId: resolved.site, sourceName: source.name,
      ...(resolved.resourceUrl ? { resourceUrl: resolved.resourceUrl } : {}) };
  }
  return webBookFromUrl(url);
}

const sourceRules: NativeSourceRule[] = [
  { ...nativeSiteRules.fsshu, search: fsshuSearch, catalog: fsshuCatalog, chapter: fsshuChapter },
  { ...nativeSiteRules.biquge345, search: biquge345Search, catalog: biquge345Catalog, chapter: biquge345Chapter },
  { ...nativeSiteRules.ixdzs8, search: ixdzs8Search, catalog: ixdzs8Catalog, chapter: ixdzs8Chapter },
  { ...nativeSiteRules.biquge5, resolveBookId: biquge5BookIdFromUrl, search: biquge5Search,
    catalog: biquge5Catalog, chapter: biquge5Chapter },
  { ...nativeSiteRules.tianyabooks, resolveBookId: tianyabooksBookIdFromUrl, search: tianyabooksSearch,
    catalog: tianyabooksCatalog, chapter: tianyabooksChapter },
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

function throwIfSearchCancelled(signal?: AbortSignal): void {
  if (signal?.aborted) throw new Error('搜索已取消');
}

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
  if (catalogCache.size >= CATALOG_CACHE_MAX_ENTRIES) catalogCache.delete(catalogCache.keys().next().value!);
  catalogCache.set(bookId, { expires: Date.now() + CATALOG_CACHE_TTL_MS, catalog });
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
