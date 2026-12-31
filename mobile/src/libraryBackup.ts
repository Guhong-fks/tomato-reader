import type { BookFormat } from './epub';
import type { Book, Bookmark, ReaderPreferences, WebBookmark } from './libraryRepository';

export const LIBRARY_BACKUP_SCHEMA_VERSION = 1;

export type LibraryBackupBook = {
  id: string;
  title: string;
  sourceTitle?: string | null;
  format: BookFormat;
  chapterCount: number;
  officialBookId?: string | null;
  readingMode?: 'local' | 'online';
  fileHash?: string | null;
  uri?: string;
  createdAt: number;
};

export type LibraryBackupReadingProgress = {
  bookId: string;
  chapterIndex: number;
  scrollY: number;
  textOffset: number;
  updatedAt: number;
};

export type LibraryBackupPdfProgress = {
  bookId: string;
  pageIndex: number;
  pageCount: number;
  updatedAt: number;
};

export type LibraryBackupPayload = {
  schemaVersion: 1;
  exportedAt: number;
  books: LibraryBackupBook[];
  readingProgress: LibraryBackupReadingProgress[];
  pdfProgress: LibraryBackupPdfProgress[];
  bookmarks: Bookmark[];
  readerPreferences: ReaderPreferences;
  webBookmarks: WebBookmark[];
  searchHistory: string[];
};

export type LibraryRestorePlan = {
  matchedBookIds: Map<string, string>;
  restorableOnlineBooks: LibraryBackupBook[];
  missingLocalBooks: LibraryBackupBook[];
};

function isBookFormat(value: unknown): value is BookFormat {
  return value === 'epub' || value === 'txt' || value === 'pdf';
}

export function parseLibraryBackup(rawJson: string): LibraryBackupPayload {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch {
    throw new Error('备份文件不是有效的 JSON 格式');
  }
  if (!parsed || typeof parsed !== 'object') {
    throw new Error('备份文件内容无效');
  }
  const value = parsed as Record<string, unknown>;
  if (value.schemaVersion !== LIBRARY_BACKUP_SCHEMA_VERSION) {
    throw new Error(`不支持的备份版本（schemaVersion: ${String(value.schemaVersion ?? '未知')}）`);
  }
  const exportedAt = typeof value.exportedAt === 'number' && Number.isFinite(value.exportedAt)
    ? value.exportedAt
    : Date.now();

  const books: LibraryBackupBook[] = Array.isArray(value.books)
    ? value.books.filter((item): item is LibraryBackupBook => {
      if (!item || typeof item !== 'object') return false;
      const b = item as Partial<LibraryBackupBook>;
      return typeof b.id === 'string' && Boolean(b.id.trim())
        && typeof b.title === 'string' && Boolean(b.title.trim())
        && isBookFormat(b.format)
        && typeof b.chapterCount === 'number' && Number.isFinite(b.chapterCount) && b.chapterCount >= 0
        && typeof b.createdAt === 'number' && Number.isFinite(b.createdAt);
    }).map((b) => ({
      id: b.id,
      title: b.title,
      sourceTitle: typeof b.sourceTitle === 'string' ? b.sourceTitle : null,
      format: b.format,
      chapterCount: Math.max(0, Math.floor(b.chapterCount)),
      officialBookId: typeof b.officialBookId === 'string' ? b.officialBookId : null,
      readingMode: b.readingMode === 'online' ? 'online' : 'local',
      fileHash: typeof b.fileHash === 'string' ? b.fileHash : null,
      ...(b.readingMode === 'online' && typeof b.uri === 'string' && /^https?:\/\//i.test(b.uri) ? { uri: b.uri } : {}),
      createdAt: b.createdAt,
    }))
    : [];

  const readingProgress: LibraryBackupReadingProgress[] = Array.isArray(value.readingProgress)
    ? value.readingProgress.filter((item): item is LibraryBackupReadingProgress => {
      if (!item || typeof item !== 'object') return false;
      const p = item as Partial<LibraryBackupReadingProgress>;
      return typeof p.bookId === 'string' && Boolean(p.bookId.trim())
        && typeof p.chapterIndex === 'number' && Number.isFinite(p.chapterIndex) && p.chapterIndex >= 0
        && typeof p.scrollY === 'number' && Number.isFinite(p.scrollY) && p.scrollY >= 0;
    }).map((p) => ({
      bookId: p.bookId,
      chapterIndex: Math.floor(p.chapterIndex),
      scrollY: p.scrollY,
      textOffset: typeof p.textOffset === 'number' && Number.isFinite(p.textOffset) ? Math.max(0, Math.floor(p.textOffset)) : 0,
      updatedAt: typeof p.updatedAt === 'number' && Number.isFinite(p.updatedAt) ? p.updatedAt : exportedAt,
    }))
    : [];

  const pdfProgress: LibraryBackupPdfProgress[] = Array.isArray(value.pdfProgress)
    ? value.pdfProgress.filter((item): item is LibraryBackupPdfProgress => {
      if (!item || typeof item !== 'object') return false;
      const p = item as Partial<LibraryBackupPdfProgress>;
      return typeof p.bookId === 'string' && Boolean(p.bookId.trim())
        && typeof p.pageIndex === 'number' && Number.isFinite(p.pageIndex) && p.pageIndex >= 0
        && typeof p.pageCount === 'number' && Number.isFinite(p.pageCount) && p.pageCount >= 0;
    }).map((p) => ({
      bookId: p.bookId,
      pageIndex: Math.floor(p.pageIndex),
      pageCount: Math.floor(p.pageCount),
      updatedAt: typeof p.updatedAt === 'number' && Number.isFinite(p.updatedAt) ? p.updatedAt : exportedAt,
    }))
    : [];

  const bookmarks: Bookmark[] = Array.isArray(value.bookmarks)
    ? value.bookmarks.filter((item): item is Bookmark => {
      if (!item || typeof item !== 'object') return false;
      const bm = item as Partial<Bookmark>;
      return typeof bm.id === 'string' && Boolean(bm.id.trim())
        && typeof bm.bookId === 'string' && Boolean(bm.bookId.trim())
        && typeof bm.chapterIndex === 'number' && Number.isFinite(bm.chapterIndex) && bm.chapterIndex >= 0;
    }).map((bm) => ({
      id: bm.id,
      bookId: bm.bookId,
      chapterIndex: Math.floor(bm.chapterIndex),
      chapterTitle: typeof bm.chapterTitle === 'string' ? bm.chapterTitle : '',
      scrollY: typeof bm.scrollY === 'number' && Number.isFinite(bm.scrollY) ? Math.max(0, bm.scrollY) : 0,
      textOffset: typeof bm.textOffset === 'number' && Number.isFinite(bm.textOffset) ? Math.max(0, Math.floor(bm.textOffset)) : 0,
      excerpt: typeof bm.excerpt === 'string' ? bm.excerpt : '',
      createdAt: typeof bm.createdAt === 'number' && Number.isFinite(bm.createdAt) ? bm.createdAt : exportedAt,
    }))
    : [];

  const rawPrefs = (value.readerPreferences && typeof value.readerPreferences === 'object'
    ? value.readerPreferences : {}) as Partial<ReaderPreferences>;
  const theme = rawPrefs.theme === 'paper' || rawPrefs.theme === 'sepia' || rawPrefs.theme === 'green' || rawPrefs.theme === 'dark'
    ? rawPrefs.theme
    : rawPrefs.darkMode ? 'dark' : 'paper';
  const readerPreferences: ReaderPreferences = {
    darkMode: theme === 'dark',
    fontSize: typeof rawPrefs.fontSize === 'number' && Number.isFinite(rawPrefs.fontSize)
      ? Math.max(14, Math.min(30, Math.round(rawPrefs.fontSize))) : 18,
    lineSpacing: typeof rawPrefs.lineSpacing === 'number' && Number.isFinite(rawPrefs.lineSpacing)
      ? Math.max(1.4, Math.min(2.4, rawPrefs.lineSpacing)) : 1.9,
    pageTurnMode: rawPrefs.pageTurnMode === 'tap' ? 'tap' : 'scroll',
    theme,
    horizontalPadding: typeof rawPrefs.horizontalPadding === 'number' && Number.isFinite(rawPrefs.horizontalPadding)
      ? Math.max(12, Math.min(40, Math.round(rawPrefs.horizontalPadding))) : 22,
    paragraphSpacing: rawPrefs.paragraphSpacing === 'compact' || rawPrefs.paragraphSpacing === 'loose'
      ? rawPrefs.paragraphSpacing : 'standard',
    keepAwake: typeof rawPrefs.keepAwake === 'boolean' ? rawPrefs.keepAwake : true,
    customBrightness: typeof rawPrefs.customBrightness === 'number' && Number.isFinite(rawPrefs.customBrightness)
      ? Math.max(0.05, Math.min(1, rawPrefs.customBrightness)) : null,
  };

  const webBookmarks: WebBookmark[] = Array.isArray(value.webBookmarks)
    ? value.webBookmarks.filter((item): item is WebBookmark => Boolean(
      item && typeof item === 'object'
      && typeof (item as WebBookmark).url === 'string' && /^https?:\/\//i.test((item as WebBookmark).url)
      && typeof (item as WebBookmark).title === 'string',
    )).map((item) => ({
      url: item.url,
      title: item.title,
      createdAt: typeof item.createdAt === 'number' && Number.isFinite(item.createdAt) ? item.createdAt : exportedAt,
    }))
    : [];

  const searchHistory: string[] = Array.isArray(value.searchHistory)
    ? value.searchHistory.filter((item): item is string => typeof item === 'string' && Boolean(item.trim())).slice(0, 10)
    : [];

  return {
    schemaVersion: 1,
    exportedAt,
    books,
    readingProgress,
    pdfProgress,
    bookmarks,
    readerPreferences,
    webBookmarks,
    searchHistory,
  };
}

/**
 * Matches backed-up books to existing shelf books by id -> fileHash -> officialBookId.
 * Never fabricates missing local files; reports them explicitly instead.
 */
export function buildRestorePlan(
  backup: LibraryBackupPayload,
  existingBooks: readonly Book[],
): LibraryRestorePlan {
  const matchedBookIds = new Map<string, string>();
  const restorableOnlineBooks: LibraryBackupBook[] = [];
  const missingLocalBooks: LibraryBackupBook[] = [];

  for (const backupBook of backup.books) {
    const byId = existingBooks.find((candidate) => candidate.id === backupBook.id);
    if (byId) {
      matchedBookIds.set(backupBook.id, byId.id);
      continue;
    }
    if (backupBook.fileHash) {
      const byHash = existingBooks.find((candidate) => candidate.format === backupBook.format
        && candidate.fileHash === backupBook.fileHash);
      if (byHash) {
        matchedBookIds.set(backupBook.id, byHash.id);
        continue;
      }
    }
    if (backupBook.officialBookId) {
      const byOfficial = existingBooks.find((candidate) => (candidate.readingMode ?? 'local') === (backupBook.readingMode ?? 'local')
        && candidate.officialBookId === backupBook.officialBookId);
      if (byOfficial) {
        matchedBookIds.set(backupBook.id, byOfficial.id);
        continue;
      }
    }
    if (backupBook.readingMode === 'online' && backupBook.id.startsWith('web~') && backupBook.officialBookId === backupBook.id && backupBook.uri) {
      restorableOnlineBooks.push(backupBook);
      matchedBookIds.set(backupBook.id, backupBook.id);
      continue;
    }
    missingLocalBooks.push(backupBook);
  }

  return { matchedBookIds, restorableOnlineBooks, missingLocalBooks };
}

export function formatBackupFileName(timestamp = Date.now()): string {
  const date = new Date(timestamp);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `tomato-reader-backup-${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}-${pad(date.getHours())}${pad(date.getMinutes())}.json`;
}
