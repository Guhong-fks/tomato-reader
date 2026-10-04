import type { RemoteBook, RemoteCatalog, RemoteSource } from './tomatoApi';
import type { DecodedReaderChapter } from './readerContent';
import { sourceRef, splitSourceRef } from './sourceIdentity';
import { nativeRequestText } from './nativeHttp';
import { parseTianyaIndex, parseTianyaIndexPages, parseTianyaCatalog, parseTianyaChapter,
  tianyaBookIdFromUrl, tianyaBookUrl, tianyaChapterUrl } from './tianyaParser';
import { biqugeBookIdFromUrl, biqugeBookUrl, biqugeChapterUrl,
  parseBiqugeSearch, parseBiqugeCatalog, parseBiqugeChapter } from './biqugeParser';
import { webBookFromUrl, webBookCatalog, webReaderChapter } from './webNovelSources';
import { aaatxtBookIdFromUrl, aaatxtSearch, aaatxtCatalog, aaatxtChapter } from './aaatxtSource';
import { ixdzs8BookIdFromUrl, ixdzs8Search, ixdzs8Catalog, ixdzs8Chapter } from './ixdzs8Source';
import { fsshuBookIdFromUrl, fsshuSearch, fsshuCatalog, fsshuChapter } from './fsshuSource';
import { biquge345BookIdFromUrl, biquge345Search, biquge345Catalog, biquge345Chapter } from './biquge345Source';
import type { SourceSearchStatus } from './tomatoApi';
export type { SourceSearchStatus } from './tomatoApi';

export const nativeSourceList: RemoteSource[] = [
  { id: 'fsshu', name: '笔趣阁（fsshu）', searchable: true },
  { id: 'biquge345', name: '笔趣阁345', searchable: true },
  { id: 'ixdzs8', name: '爱下电子书', searchable: true },
  { id: 'biquge5', name: '笔趣阁5', searchable: true },
  { id: 'tianyabooks', name: '天涯书库（华文文学索引）', searchable: true },
  { id: 'aaatxt', name: '3A电子书', searchable: true },
];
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
  const fsshu = fsshuBookIdFromUrl(url);
  if (fsshu) return { ...book(fsshu, fsshu, 'fsshu'), resourceUrl: `https://www.fsshu.com/biquge/${fsshu}/` };
  const biquge345 = biquge345BookIdFromUrl(url);
  if (biquge345) return { ...book(biquge345, biquge345, 'biquge345'), resourceUrl: `https://www.xbiquge345.com/book/${biquge345}/` };
  const ixdzs8 = ixdzs8BookIdFromUrl(url);
  if (ixdzs8) return { ...book(ixdzs8, ixdzs8, 'ixdzs8'), resourceUrl: `https://ixdzs8.com/read/${ixdzs8}/` };
  const aaatxt = aaatxtBookIdFromUrl(url);
  if (aaatxt) return { ...book(aaatxt, aaatxt, 'aaatxt'), resourceUrl: `http://www.aaatxt.com/shu/${aaatxt}.html` };
  let hostname = '';
  try { hostname = new URL(url).hostname.toLowerCase(); } catch { /* Let the generic URL validator report malformed links. */ }
  if (hostname === 'fanqienovel.com' || hostname.endsWith('.fanqienovel.com')) {
    throw new Error('番茄来源已移除；请粘贴其他来源的目录网址');
  }
  const biquge = biqugeBookIdFromUrl(url);
  if (biquge) return book(biquge, biquge, 'biquge5');
  const tianya = tianyaBookIdFromUrl(url);
  if (tianya) return book(tianya, tianya, 'tianyabooks');
  return webBookFromUrl(url);
}

function throwIfSearchCancelled(signal?: AbortSignal): void {
  if (signal?.aborted) throw new Error('搜索已取消');
}

async function searchSource(keyword: string, source: string, signal?: AbortSignal): Promise<RemoteBook[]> {
  throwIfSearchCancelled(signal);
  if (source === 'fsshu') return fsshuSearch(keyword, signal);
  if (source === 'biquge345') return biquge345Search(keyword, signal);
  if (source === 'ixdzs8') return ixdzs8Search(keyword, signal);
  if (source === 'aaatxt') return aaatxtSearch(keyword, signal);
  if (source === 'biquge5') {
    const html = await nativeRequestText(`https://www.biquge5.com/search.php?q=${encodeURIComponent(keyword)}`, signal);
    throwIfSearchCancelled(signal);
    return parseBiqugeSearch(html)
      .map((item) => book(item.rawId, item.title, source, item.author, item.description, item.coverUrl));
  }
  if (source !== 'tianyabooks') throw new Error('此来源尚未支持手机搜索');
  if (!tianyaIndex || tianyaIndex.expires < Date.now()) {
    const first = await nativeRequestText('https://www.tianyabooks.com/cn/', signal);
    throwIfSearchCancelled(signal);
    const entries = parseTianyaIndex(first);
    for (const url of parseTianyaIndexPages(first)) {
      const html = await nativeRequestText(url, signal);
      throwIfSearchCancelled(signal);
      const page = parseTianyaIndex(html);
      if (!page.length) throw new Error('天涯索引分页没有返回有效条目，请重试');
      entries.push(...page);
    }
    const unique = new Map(entries.map((entry) => [entry.rawId, entry]));
    const books = [...unique.values()].map((item) => book(item.rawId, item.title, source, item.author));
    if (!books.length) throw new Error('天涯书库没有返回有效索引');
    throwIfSearchCancelled(signal);
    tianyaIndex = { expires: Date.now() + 10 * 60 * 1000, books };
  }
  throwIfSearchCancelled(signal);
  const terms = keyword.normalize('NFKC').toLowerCase().trim().split(/[\s,，、;；:：|｜]+/);
  return tianyaIndex.books.filter((item) => terms.every((term) => `${item.title} ${item.author}`.normalize('NFKC').toLowerCase().includes(term)));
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
  if (site === 'fsshu') return fsshuCatalog(raw, signal);
  if (site === 'biquge345') return biquge345Catalog(raw, signal);
  if (site === 'ixdzs8') return ixdzs8Catalog(raw, signal);
  if (site === 'aaatxt') return aaatxtCatalog(raw, signal);
  const sourceName = nativeSourceList.find((item) => item.id === site)!.name;
  if (site === 'tianyabooks') {
    const parsed = parseTianyaCatalog(await nativeRequestText(tianyaBookUrl(raw), signal), raw);
    return { title: parsed.title, sourceId: site, sourceName,
      chapters: parsed.chapters.map((chapter) => ({ id: sourceRef(site, chapter.rawId), title: chapter.title })) };
  }
  if (site !== 'biquge5') throw new Error('此来源尚未支持手机目录');
  const first = parseBiqugeCatalog(await nativeRequestText(biqugeBookUrl(raw), signal), raw);
  const chapters = new Map(first.chapters.map((item) => [item.rawId, item]));
  const pending = [...first.pageUrls];
  const seen = new Set([biqugeBookUrl(raw)]);
  while (pending.length) {
    const url = pending.shift()!;
    if (seen.has(url)) continue;
    if (seen.size >= 200) throw new Error('目录分页过多，已停止读取');
    seen.add(url);
    const parsed = parseBiqugeCatalog(await nativeRequestText(url, signal), raw);
    if (parsed.title !== first.title) throw new Error('目录分页书名不一致，已停止读取');
    parsed.chapters.forEach((item) => chapters.set(item.rawId, item));
    pending.push(...parsed.pageUrls.filter((page) => !seen.has(page)));
  }
  return { title: first.title, sourceId: site, sourceName,
    chapters: [...chapters.values()].map((chapter) => ({ id: sourceRef(site, chapter.rawId), title: chapter.title })) };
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
  if (book.site === 'fsshu') return fsshuChapter(book.raw, chapter.raw, item.title, signal);
  if (book.site === 'biquge345') return biquge345Chapter(book.raw, chapter.raw, item.title, signal);
  if (book.site === 'ixdzs8') return ixdzs8Chapter(book.raw, chapter.raw, title, signal);
  if (book.site === 'aaatxt') return aaatxtChapter(book.raw, chapter.raw, title, signal);
  if (book.site === 'tianyabooks') {
    const result = parseTianyaChapter(await nativeRequestText(tianyaChapterUrl(book.raw, chapter.raw), signal), title);
    if (/[\uE000-\uF8FF\uFFFD]/.test(result.text)) throw new Error('正文包含未知字符，已停止保存');
    return result;
  }
  if (book.site !== 'biquge5') throw new Error('此来源尚未支持手机正文');
  let url: string | undefined = biqugeChapterUrl(book.raw, chapter.raw);
  const seen = new Set<string>();
  const texts: string[] = [];
  let firstTitle = '';
  while (url) {
    if (seen.has(url) || seen.size >= 50) throw new Error('正文分页重复或过多，已停止保存');
    seen.add(url);
    const parsed = parseBiqugeChapter(await nativeRequestText(url, signal), book.raw, chapter.raw, title);
    if (!firstTitle) firstTitle = parsed.title;
    else if (parsed.title !== firstTitle) throw new Error('正文分页标题不一致，已停止保存');
    texts.push(parsed.text);
    url = parsed.nextPageUrl;
  }
  return { title: firstTitle, text: texts.join('\n\n') };
}
