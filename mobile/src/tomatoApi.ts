import type { DecodedReaderChapter } from './fanqieHtml';
import { downloaderRequest as request, isStandaloneDownloader } from './downloaderClient';
import { nativeSourceList, nativeResolveBook, nativeSearchBooks, nativeBookCatalog, nativeReaderChapter } from './nativeSources';
import { cachedReaderChapter } from './chapterCache';

export type RemoteBook = {
  id: string;
  title: string;
  author: string;
  description: string;
  coverUrl: string;
  sourceId?: string;
  sourceName?: string;
  resourceUrl?: string;
};

export type RemoteChapter = { id: string; title: string; accessible?: boolean };
export type RemoteCatalog = { title: string; chapters: RemoteChapter[]; sourceId?: string; sourceName?: string; author?: string };
export type RemoteSource = { id: string; name: string; searchable: boolean };

export function validRemoteId(value: string): boolean {
  return /^[0-9]{1,30}$/.test(value) || /^(?:web~[A-Za-z0-9_-]{1,2048}|[a-z][a-z0-9_]{0,39}~[A-Za-z0-9_-]{1,240})$/.test(value);
}

export async function getDownloadSources(): Promise<RemoteSource[]> {
  if (isStandaloneDownloader()) return nativeSourceList.map((source) => ({ ...source }));
  const health = await request('/api/health', 8000);
  if (!isRecord(health) || health.multiSource !== true) return [];
  const data = await request('/api/sources');
  if (!isRecord(data) || !Array.isArray(data.sources)) throw new Error('下载服务返回无效书源列表');
  return data.sources.map((item) => {
    if (!isRecord(item) || typeof item.id !== 'string' || typeof item.name !== 'string'
      || !/^[a-z][a-z0-9_]{0,39}$/.test(item.id) || typeof item.searchable !== 'boolean') {
      throw new Error('下载服务返回无效书源');
    }
    return { id: item.id, name: item.name, searchable: item.searchable };
  });
}

export async function resolveBookLink(url: string): Promise<RemoteBook> {
  if (isStandaloneDownloader()) return nativeResolveBook(url);
  const data = await request(`/api/resolve?url=${encodeURIComponent(url)}`);
  if (!isRecord(data) || typeof data.id !== 'string' || !validRemoteId(data.id) || typeof data.title !== 'string') {
    throw new Error('下载服务无法识别该小说链接');
  }
  return { id: data.id, title: cleanText(data.title), author: '', description: '', coverUrl: '',
    sourceId: getText(data, 'sourceId'), sourceName: getText(data, 'sourceName') };
}

export function bookIdFromInput(value: string): string | undefined {
  const input = value.trim();
  if (/^[0-9]{1,30}$/.test(input)) return input;
  try {
    const url = new URL(input);
    if (!['http:', 'https:'].includes(url.protocol) || !['fanqienovel.com', 'www.fanqienovel.com'].includes(url.hostname)) return;
    return /^\/page\/([0-9]{1,30})\/?$/.exec(url.pathname)?.[1];
  } catch { return; }
}

export async function searchBooks(keyword: string, source?: string, onWarnings?: (message: string) => void): Promise<RemoteBook[]> {
  if (isStandaloneDownloader()) {
    const books = await nativeSearchBooks(keyword, source, onWarnings);
    return books.sort((left, right) => scoreSearchResult(right, keyword) - scoreSearchResult(left, keyword));
  }
  const queries = source && source !== 'tomato' ? [keyword.trim()] : makeSearchQueries(keyword);
  const responses = await Promise.allSettled(queries.map(async (query) => {
    return request(`/api/search?q=${encodeURIComponent(query)}${source ? `&source=${encodeURIComponent(source)}` : ''}`, source ? 90000 : 20000);
  }));
  const successfulResponses = responses.flatMap((result) => result.status === 'fulfilled' ? [result.value] : []);
  if (successfulResponses.length === 0) {
    const failure = responses.find((result) => result.status === 'rejected');
    throw failure?.status === 'rejected' ? failure.reason : new Error('搜索失败');
  }
  const unique = new Map<string, RemoteBook>();
  const warningSources = new Set<string>();
  for (const data of successfulResponses) {
    if (isRecord(data) && Array.isArray(data.warnings)) {
      for (const item of data.warnings) if (isRecord(item)) warningSources.add(getText(item, 'sourceId'));
    }
    const candidates = findArrays(data, (item) => getText(item, 'book_id', 'bookId', 'id') !== '');
    for (const item of candidates.flat()) {
      const id = getText(item, 'book_id', 'bookId', 'id');
      const title = getText(item, 'book_name', 'bookName', 'title', 'name');
      if (!validRemoteId(id) || !title || unique.has(id)) continue;
      unique.set(id, {
        id,
        title: cleanText(title),
        author: cleanText(getText(item, 'author', 'author_name', 'authorName')),
        description: cleanText(getText(item, 'abstract', 'description', 'book_abstract')),
        coverUrl: getText(item, 'thumb_url', 'thumbUrl', 'cover', 'cover_url', 'coverUrl'),
        sourceId: getText(item, 'sourceId') || 'tomato',
        sourceName: getText(item, 'sourceName') || '番茄（第三方 API）',
      });
    }
  }
  onWarnings?.(warningSources.size ? `${warningSources.size} 个书源请求失败，已显示其余结果；可选择单个书源重试。` : '');
  return [...unique.values()]
    .map((book, index) => ({ book, index, score: scoreSearchResult(book, keyword) }))
    .filter((item) => item.score > 0)
    .sort((left, right) => right.score - left.score || left.index - right.index)
    .map(({ book }) => book);
}

function makeSearchQueries(keyword: string): string[] {
  const normalized = keyword.trim().replace(/\s+/g, ' ');
  if (!normalized) return [];
  const queries = new Set([normalized]);
  // Searching a title and author together often hides books because the server
  // treats the whole string as one term. Search each explicit part as well.
  const parts = normalized.split(/[\s,，、;；:：|｜]+/).filter((part) => part.length >= 2);
  parts.forEach((part) => queries.add(part));
  return [...queries].slice(0, 3);
}

function scoreSearchResult(book: RemoteBook, keyword: string): number {
  const query = normalizeSearchText(keyword);
  const title = normalizeSearchText(book.title);
  const author = normalizeSearchText(book.author);
  const description = normalizeSearchText(book.description);
  if (!query) return 0;

  let score = 0;
  if (title === query) score += 1000;
  else if (title.startsWith(query)) score += 800;
  else if (title.includes(query)) score += 650;
  if (author === query) score += 600;
  else if (author.includes(query)) score += 450;
  if (description.includes(query)) score += 100;

  const parts = keyword.split(/[\s,，、;；:：|｜]+/).map(normalizeSearchText).filter((part) => part.length >= 2);
  if (parts.length > 1) {
    const titleMatches = parts.filter((part) => title.includes(part)).length;
    const authorMatches = parts.filter((part) => author.includes(part)).length;
    score += titleMatches * 180 + authorMatches * 140;
    if (titleMatches + authorMatches === parts.length) score += 250;
  }

  // A title can still be a strong match when the query includes one extra
  // character or uses a slightly different wording. Use overlapping CJK
  // bigrams as a low-priority signal so exact title and author matches win.
  const fuzzyScore = bigramOverlapScore(query, title);
  if (fuzzyScore >= 0.35) score += Math.round(fuzzyScore * 240);
  return score;
}

function bigramOverlapScore(query: string, title: string): number {
  if (query.length < 4 || title.length < 2) return 0;
  const grams = new Set(Array.from({ length: query.length - 1 }, (_, index) => query.slice(index, index + 2)));
  const matched = [...grams].filter((gram) => title.includes(gram)).length;
  return matched / grams.size;
}

function normalizeSearchText(value: string): string {
  return value.normalize('NFKC').toLocaleLowerCase().replace(/[\s\p{P}\p{S}_]+/gu, '');
}

export async function getBookChapters(bookId: string): Promise<RemoteChapter[]> {
  return (await getBookCatalog(bookId)).chapters;
}

export async function getBookCatalog(bookId: string): Promise<RemoteCatalog> {
  if (!validRemoteId(bookId)) throw new Error('小说 ID 无效');
  if (isStandaloneDownloader() || bookId.startsWith('web~')) return nativeBookCatalog(bookId);
  const data = await request(`/api/books/${encodeURIComponent(bookId)}/chapters`, 45000);
  if (!isRecord(data) || typeof data.title !== 'string' || !data.title.trim() || !Array.isArray(data.chapters)) {
    throw new Error('下载服务返回无效目录');
  }
  const unique = new Map<string, RemoteChapter>();
  for (const chapter of data.chapters) {
    if (!isRecord(chapter) || typeof chapter.id !== 'string' || !validRemoteId(chapter.id)
      || typeof chapter.title !== 'string' || !cleanText(chapter.title)) throw new Error('下载服务返回无效章节');
    if (!unique.has(chapter.id)) unique.set(chapter.id, { id: chapter.id, title: cleanText(chapter.title),
      ...(typeof chapter.accessible === 'boolean' ? { accessible: chapter.accessible } : {}) });
  }
  if (!unique.size) throw new Error('下载服务没有返回章节目录');
  return { title: cleanText(data.title), chapters: [...unique.values()],
    sourceId: getText(data, 'sourceId'), sourceName: getText(data, 'sourceName') };
}

export async function getReaderChapter(
  bookId: string,
  chapterId: string,
  fallbackTitle: string,
  signal?: AbortSignal,
): Promise<DecodedReaderChapter> {
  return cachedReaderChapter(bookId, chapterId, fallbackTitle, signal,
    () => fetchReaderChapter(bookId, chapterId, fallbackTitle, signal),
    bookId.startsWith('web~') ? 'web-title-checked-v1' : undefined);
}

async function fetchReaderChapter(bookId: string, chapterId: string, fallbackTitle: string, signal?: AbortSignal): Promise<DecodedReaderChapter> {
  if (!validRemoteId(bookId) || !validRemoteId(chapterId)) throw new Error('小说或章节 ID 无效');
  if (isStandaloneDownloader() || bookId.startsWith('web~')) return nativeReaderChapter(bookId, chapterId, fallbackTitle, signal);
  const result = await request(`/api/books/${encodeURIComponent(bookId)}/download`, 180000, signal, { chapterIds: [chapterId] });
  if (!isRecord(result) || !Array.isArray(result.chapters)) throw new Error('下载服务返回无效章节');
  const chapter = result.chapters[0];
  if (!isRecord(chapter) || chapter.id !== chapterId || typeof chapter.text !== 'string' || !chapter.text.trim()) {
    throw new Error('下载服务没有返回请求的章节正文');
  }
  if (/[\uE000-\uF8FF]/.test(chapter.text)) throw new Error('正文包含未知字体字符，已停止保存');
  return { title: getText(chapter, 'title') || fallbackTitle, text: chapter.text };
}

function findArrays(value: unknown, matches: (item: Record<string, unknown>) => boolean): Record<string, unknown>[][] {
  const found: Record<string, unknown>[][] = [];
  const visit = (item: unknown) => {
    if (Array.isArray(item)) {
      const objects = item.filter(isRecord);
      if (objects.some(matches)) found.push(objects);
      item.forEach(visit);
    } else if (isRecord(item)) Object.values(item).forEach(visit);
  };
  visit(value);
  return found;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function getText(value: Record<string, unknown>, ...keys: string[]): string {
  for (const key of keys) {
    const item = value[key];
    if (typeof item === 'string' && item.trim()) return item.trim();
    if (typeof item === 'number') return String(item);
  }
  return '';
}

function cleanText(value: string): string {
  return value.replace(/<[^>]*>/g, '').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').trim();
}
