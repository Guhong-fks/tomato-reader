import { sourceRef } from './sourceIdentity';
import type { RemoteBook, RemoteCatalog } from './tomatoApi';
import type { DecodedReaderChapter } from './readerContent';
import { requestSourceText } from './nativeSourceEngine';
import { nativeSiteRules } from './nativeSourceRules';
import { parseTianyaIndex, parseTianyaIndexPages, parseTianyaCatalog, parseTianyaChapter,
  tianyaBookIdFromUrl, tianyaBookUrl, tianyaChapterUrl } from './tianyaParser';

const SITE_RULE = nativeSiteRules.tianyabooks;

let indexCache: { expires: number; books: RemoteBook[] } | undefined;

function checkSignal(signal: AbortSignal | undefined, message: string): void {
  if (signal?.aborted) throw new Error(message);
}

export { tianyaBookIdFromUrl as tianyabooksBookIdFromUrl, tianyaBookUrl as tianyabooksBookUrl };

export async function tianyabooksSearch(keyword: string, signal?: AbortSignal): Promise<RemoteBook[]> {
  if (!indexCache || indexCache.expires < Date.now()) {
    const first = await requestSourceText(`${SITE_RULE.origin}/cn/`, signal, 25000, {}, '搜索已取消');
    checkSignal(signal, '搜索已取消');
    const entries = parseTianyaIndex(first);
    for (const url of parseTianyaIndexPages(first)) {
      const html = await requestSourceText(url, signal, 25000, {}, '搜索已取消');
      checkSignal(signal, '搜索已取消');
      const page = parseTianyaIndex(html);
      if (!page.length) throw new Error('天涯索引分页没有返回有效条目，请重试');
      entries.push(...page);
    }
    const unique = new Map(entries.map((entry) => [entry.rawId, entry]));
    const books = [...unique.values()].map((item) => ({ id: sourceRef(SITE_RULE.id, item.rawId),
      title: item.title, author: item.author, description: '', coverUrl: '',
      sourceId: SITE_RULE.id, sourceName: SITE_RULE.name }));
    if (!books.length) throw new Error('天涯书库没有返回有效索引');
    checkSignal(signal, '搜索已取消');
    indexCache = { expires: Date.now() + 10 * 60 * 1000, books };
  }
  checkSignal(signal, '搜索已取消');
  const terms = keyword.normalize('NFKC').toLowerCase().trim().split(/[\s,，、;；:：|｜]+/);
  return indexCache.books.filter((item) => terms
    .every((term) => `${item.title} ${item.author}`.normalize('NFKC').toLowerCase().includes(term)));
}

export async function tianyabooksCatalog(raw: string, signal?: AbortSignal): Promise<RemoteCatalog> {
  const html = await requestSourceText(tianyaBookUrl(raw), signal, 25000, {}, '下载已取消');
  const parsed = parseTianyaCatalog(html, raw);
  return { title: parsed.title, sourceId: SITE_RULE.id, sourceName: SITE_RULE.name,
    chapters: parsed.chapters.map((chapter) => ({ id: sourceRef(SITE_RULE.id, chapter.rawId), title: chapter.title })) };
}

export async function tianyabooksChapter(rawBookId: string, rawChapterId: string, title: string,
  signal?: AbortSignal): Promise<DecodedReaderChapter> {
  const html = await requestSourceText(tianyaChapterUrl(rawBookId, rawChapterId), signal, 25000, {}, '下载已取消');
  // A paginated chapter would keep its continuation at {chapterId}_{n}.html; refuse it
  // explicitly instead of silently saving only the first page.
  if (new RegExp(`${rawChapterId}_\\d+\\.html`).test(html)) {
    throw new Error('天涯书库正文分页尚未支持，已停止保存');
  }
  const result = parseTianyaChapter(html, title);
  if (/[\uE000-\uF8FF\uFFFD]/.test(result.text)) throw new Error('正文包含未知字符，已停止保存');
  return result;
}
