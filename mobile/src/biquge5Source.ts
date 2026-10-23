import { sourceRef } from './sourceIdentity';
import type { RemoteBook, RemoteCatalog } from './tomatoApi';
import type { DecodedReaderChapter } from './readerContent';
import { requestSourceText } from './nativeSourceEngine';
import { nativeSiteRules } from './nativeSourceRules';
import { biqugeBookIdFromUrl, biqugeBookUrl, biqugeChapterUrl,
  parseBiqugeSearch, parseBiqugeCatalog, parseBiqugeChapter } from './biqugeParser';

const SITE_RULE = nativeSiteRules.biquge5;

function book(raw: string, title: string, author = '', description = '', coverUrl = ''): RemoteBook {
  return { id: sourceRef(SITE_RULE.id, raw), title, author, description, coverUrl,
    sourceId: SITE_RULE.id, sourceName: SITE_RULE.name };
}

export { biqugeBookIdFromUrl as biquge5BookIdFromUrl, biqugeBookUrl as biquge5BookUrl };

export async function biquge5Search(keyword: string, signal?: AbortSignal): Promise<RemoteBook[]> {
  const html = await requestSourceText(`${SITE_RULE.origin}/search.php?q=${encodeURIComponent(keyword)}`,
    signal, 25000, {}, '搜索已取消');
  return parseBiqugeSearch(html)
    .map((item) => book(item.rawId, item.title, item.author, item.description, item.coverUrl));
}

export async function biquge5Catalog(raw: string, signal?: AbortSignal): Promise<RemoteCatalog> {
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
  return { title: first.title, sourceId: SITE_RULE.id, sourceName: SITE_RULE.name,
    chapters: [...chapters.values()].map((chapter) => ({ id: sourceRef(SITE_RULE.id, chapter.rawId), title: chapter.title })) };
}

export async function biquge5Chapter(rawBookId: string, rawChapterId: string, title: string,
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
