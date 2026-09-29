import { decodeReaderHtml, type DecodedReaderChapter } from './fanqieHtml';

export type RemoteBook = {
  id: string;
  title: string;
  author: string;
  description: string;
  coverUrl: string;
};

export type RemoteChapter = { id: string; title: string };

const SEARCH_URL = 'https://novel.snssdk.com/api/novel/channel/homepage/search/search/v1/';
const DIRECTORY_URL = 'https://fanqienovel.com/api/reader/directory/detail';

export async function searchBooks(keyword: string): Promise<RemoteBook[]> {
  const queries = makeSearchQueries(keyword);
  const responses = await Promise.allSettled(queries.map(async (query) => {
    const params = new URLSearchParams({
      aid: '1967', app_name: 'novelapp', device_platform: 'android', offset: '0', q: query,
    });
    return request(`${SEARCH_URL}?${params.toString()}`);
  }));
  const successfulResponses = responses.flatMap((result) => result.status === 'fulfilled' ? [result.value] : []);
  if (successfulResponses.length === 0) {
    const failure = responses.find((result) => result.status === 'rejected');
    throw failure?.status === 'rejected' ? failure.reason : new Error('搜索失败');
  }
  const unique = new Map<string, RemoteBook>();
  for (const data of successfulResponses) {
    const candidates = findArrays(data, (item) => getText(item, 'book_id', 'bookId', 'id') !== '');
    for (const item of candidates.flat()) {
      const id = getText(item, 'book_id', 'bookId', 'id');
      const title = getText(item, 'book_name', 'bookName', 'title', 'name');
      if (!id || !title || unique.has(id)) continue;
      unique.set(id, {
        id,
        title: cleanText(title),
        author: cleanText(getText(item, 'author', 'author_name', 'authorName')),
        description: cleanText(getText(item, 'abstract', 'description', 'book_abstract')),
        coverUrl: getText(item, 'thumb_url', 'thumbUrl', 'cover', 'cover_url'),
      });
    }
  }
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
  const data = await request(`${DIRECTORY_URL}?bookId=${encodeURIComponent(bookId)}`, 45000);
  const chapters: RemoteChapter[] = [];
  const visit = (value: unknown) => {
    if (Array.isArray(value)) {
      value.forEach(visit);
      return;
    }
    if (!isRecord(value)) return;
    const id = getText(value, 'itemId', 'item_id', 'chapterId', 'chapter_id', 'id');
    const title = getText(value, 'title', 'chapter_title', 'chapterName');
    if (id && title) chapters.push({ id, title: cleanText(title) });
    else Object.values(value).forEach(visit);
  };
  visit(data);
  const unique = new Map<string, RemoteChapter>();
  chapters.forEach((chapter) => { if (!unique.has(chapter.id)) unique.set(chapter.id, chapter); });
  return [...unique.values()];
}

export async function getReaderChapter(
  chapterId: string,
  fallbackTitle: string,
  signal?: AbortSignal,
): Promise<DecodedReaderChapter> {
  if (!/^\d+$/.test(chapterId)) throw new Error('章节 ID 无效');
  const response = await fetch(`https://fanqienovel.com/reader/${chapterId}?enter_from=reader`, {
    signal,
    headers: {
      Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
      'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120 Safari/537.36',
    },
  });
  if (!response.ok) {
    if (response.status === 404) {
      throw new Error(`官方网页没有提供「${fallbackTitle}」的阅读页正文（章节 ID ${chapterId}，HTTP 404）；无法从该章节 HTML 解码。`);
    }
    throw new Error(`获取「${fallbackTitle}」失败：HTTP ${response.status}（章节 ID ${chapterId}）`);
  }
  return decodeReaderHtml(await response.text(), fallbackTitle);
}

async function request(url: string, timeoutMs = 15000): Promise<unknown> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(url, {
      signal: controller.signal,
      headers: { Accept: 'application/json', 'User-Agent': 'Mozilla/5.0 (Linux; Android 14) TomatoReader/1.0' },
    });
    if (!response.ok) throw new Error(`服务返回 HTTP ${response.status}`);
    const text = await response.text();
    if (!text.trim()) throw new Error('服务返回空响应');
    return JSON.parse(text) as unknown;
  } catch (error) {
    if (controller.signal.aborted || (error instanceof Error && error.name === 'AbortError')) {
      throw new Error('请求超时，请检查网络后重试');
    }
    throw error;
  } finally {
    clearTimeout(timeout);
  }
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
