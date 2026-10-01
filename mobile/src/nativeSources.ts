import type { RemoteBook, RemoteCatalog, RemoteSource } from './tomatoApi';
import type { DecodedReaderChapter } from './fanqieHtml';
import { sourceRef, splitSourceRef } from './sourceIdentity';
import { nativeRequestText } from './nativeHttp';
import { parseTianyaIndex, parseTianyaIndexPages, parseTianyaCatalog, parseTianyaChapter,
  tianyaBookIdFromUrl, tianyaBookUrl, tianyaChapterUrl } from './tianyaParser';
import { tomatoIdFromUrl, tomatoNativeSearch, tomatoNativeCatalog, tomatoNativeChapter } from './tomatoNativeSource';
import { biqugeBookIdFromUrl, biqugeBookUrl, biqugeChapterUrl,
  parseBiqugeSearch, parseBiqugeCatalog, parseBiqugeChapter } from './biqugeParser';
import { webBookFromUrl, webBookCatalog, webReaderChapter } from './webNovelSources';

export const nativeSourceList: RemoteSource[] = [
  { id: 'tomato', name: '番茄（公共 API）', searchable: true },
  { id: 'biquge5', name: '笔趣阁', searchable: true },
  { id: 'tianyabooks', name: '天涯书库（华文文学索引）', searchable: true },
];
let tianyaIndex: { expires: number; books: RemoteBook[] } | undefined;
const catalogCache = new Map<string, { expires: number; catalog: RemoteCatalog }>();

function identity(ref: string): { site: string; raw: string } {
  const parsed = /^[0-9]{1,30}$/.test(ref) ? { site: 'tomato', raw: ref } : splitSourceRef(ref);
  if (parsed.site === 'web') return parsed;
  if (!nativeSourceList.some((source) => source.id === parsed.site)) throw new Error('该书源尚未移植到手机，请切换至下载服务模式');
  if (parsed.site === 'tomato' && ref.includes('~')) throw new Error('番茄来源须使用原数字 ID');
  return parsed;
}

function book(raw: string, title: string, site: string, author = '', description = '', coverUrl = ''): RemoteBook {
  const source = nativeSourceList.find((item) => item.id === site)!;
  return { id: site === 'tomato' ? raw : sourceRef(site, raw), title, author, description, coverUrl,
    sourceId: site, sourceName: source.name };
}

export function nativeResolveBook(url: string): RemoteBook {
  const tomato = tomatoIdFromUrl(url);
  if (tomato) return book(tomato, tomato, 'tomato');
  const biquge = biqugeBookIdFromUrl(url);
  if (biquge) return book(biquge, biquge, 'biquge5');
  const tianya = tianyaBookIdFromUrl(url);
  if (tianya) return book(tianya, tianya, 'tianyabooks');
  return webBookFromUrl(url);
}

async function searchSource(keyword: string, source: string): Promise<RemoteBook[]> {
  if (source === 'tomato') return tomatoNativeSearch(keyword);
  if (source === 'biquge5') {
    return parseBiqugeSearch(await nativeRequestText(`https://www.biquge5.com/search.php?q=${encodeURIComponent(keyword)}`))
      .map((item) => book(item.rawId, item.title, source, item.author, item.description, item.coverUrl));
  }
  if (!tianyaIndex || tianyaIndex.expires < Date.now()) {
    const first = await nativeRequestText('https://www.tianyabooks.com/cn/');
    const entries = parseTianyaIndex(first);
    for (const url of parseTianyaIndexPages(first)) {
      const page = parseTianyaIndex(await nativeRequestText(url));
      if (!page.length) throw new Error('天涯索引分页没有返回有效条目，请重试');
      entries.push(...page);
    }
    const unique = new Map(entries.map((entry) => [entry.rawId, entry]));
    const books = [...unique.values()].map((item) => book(item.rawId, item.title, source, item.author));
    if (!books.length) throw new Error('天涯书库没有返回有效索引');
    tianyaIndex = { expires: Date.now() + 10 * 60 * 1000, books };
  }
  const terms = keyword.normalize('NFKC').toLowerCase().trim().split(/[\s,，、;；:：|｜]+/);
  return tianyaIndex.books.filter((item) => terms.every((term) => `${item.title} ${item.author}`.normalize('NFKC').toLowerCase().includes(term)));
}

export async function nativeSearchBooks(keyword: string, source = 'all', onWarnings?: (message: string) => void): Promise<RemoteBook[]> {
  if (!keyword.trim()) return [];
  const sources = source === 'all' ? nativeSourceList : nativeSourceList.filter((item) => item.id === source);
  if (!sources.length) throw new Error('手机模式暂不支持此书源');
  const responses = await Promise.allSettled(sources.map((item) => searchSource(keyword.trim(), item.id)));
  const books = new Map<string, RemoteBook>();
  const failures: string[] = [];
  let succeeded = 0;
  responses.forEach((result, index) => {
    if (result.status === 'fulfilled') {
      succeeded += 1;
      result.value.forEach((item) => books.set(item.id, item));
    } else failures.push(`${sources[index].name}：${result.reason instanceof Error ? result.reason.message : '请求失败'}`);
  });
  if (!succeeded) throw new Error(failures.join('；'));
  onWarnings?.(failures.length ? `部分书源不可用，已显示其余结果。${failures.join('；')}`
    : source === 'tianyabooks' ? '天涯搜索范围为华文文学索引；其他分类可粘贴目录链接。' : '');
  return [...books.values()];
}

async function fetchCatalog(site: string, raw: string, signal?: AbortSignal): Promise<RemoteCatalog> {
  if (site === 'tomato') return tomatoNativeCatalog(raw, signal);
  const sourceName = nativeSourceList.find((item) => item.id === site)!.name;
  if (site === 'tianyabooks') {
    const parsed = parseTianyaCatalog(await nativeRequestText(tianyaBookUrl(raw), signal), raw);
    return { title: parsed.title, sourceId: site, sourceName,
      chapters: parsed.chapters.map((chapter) => ({ id: sourceRef(site, chapter.rawId), title: chapter.title })) };
  }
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
  if (book.site === 'tomato') return tomatoNativeChapter(book.raw, chapter.raw, title, signal);
  if (book.site === 'tianyabooks') {
    const result = parseTianyaChapter(await nativeRequestText(tianyaChapterUrl(book.raw, chapter.raw), signal), title);
    if (/[\uE000-\uF8FF\uFFFD]/.test(result.text)) throw new Error('正文包含未知字符，已停止保存');
    return result;
  }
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
