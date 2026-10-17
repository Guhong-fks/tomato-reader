import type { DecodedReaderChapter } from './readerContent';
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
export type SourceSearchStatus = { id: string; name: string; state: 'searching' | 'success' | 'failed' | 'stopped'; count: number; message?: string };

export function validRemoteId(value: string): boolean {
  return /^[0-9]{1,30}$/.test(value) || /^(?:web~[A-Za-z0-9_-]{1,2048}|[a-z][a-z0-9_]{0,39}~[A-Za-z0-9_-]{1,240})$/.test(value);
}

export async function getDownloadSources(): Promise<RemoteSource[]> {
  return nativeSourceList.map((source) => ({ ...source }));
}

export async function resolveBookLink(url: string): Promise<RemoteBook> {
  return nativeResolveBook(url);
}

export async function searchBooks(keyword: string, source?: string, onWarnings?: (message: string) => void, signal?: AbortSignal,
  onUpdate?: (books: RemoteBook[], statuses: SourceSearchStatus[]) => void): Promise<RemoteBook[]> {
  const sortResults = (books: RemoteBook[]) => books
    .map((book, index) => ({ book, index, score: scoreSearchResult(book, keyword) }))
    .filter((item) => item.score > 0)
    .sort((left, right) => right.score - left.score || left.index - right.index)
    .map(({ book }) => book);
  const results = await nativeSearchBooks(keyword, source, onWarnings, signal,
    onUpdate ? (books, statuses) => onUpdate(sortResults(books), statuses) : undefined);
  return sortResults(results);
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

export async function getBookChapters(bookId: string, signal?: AbortSignal): Promise<RemoteChapter[]> {
  return (await getBookCatalog(bookId, signal)).chapters;
}

export async function getBookCatalog(bookId: string, signal?: AbortSignal): Promise<RemoteCatalog> {
  if (!validRemoteId(bookId)) throw new Error('小说 ID 无效');
  return nativeBookCatalog(bookId, signal);
}

export async function getReaderChapter(
  bookId: string,
  chapterId: string,
  fallbackTitle: string,
  signal?: AbortSignal,
): Promise<DecodedReaderChapter> {
  return cachedReaderChapter(bookId, chapterId, fallbackTitle, signal,
    () => fetchReaderChapter(bookId, chapterId, fallbackTitle, signal),
    bookId.startsWith('web~') ? 'web-complete-body-v2' : undefined);
}

async function fetchReaderChapter(bookId: string, chapterId: string, fallbackTitle: string, signal?: AbortSignal): Promise<DecodedReaderChapter> {
  if (!validRemoteId(bookId) || !validRemoteId(chapterId)) throw new Error('小说或章节 ID 无效');
  return nativeReaderChapter(bookId, chapterId, fallbackTitle, signal);
}
