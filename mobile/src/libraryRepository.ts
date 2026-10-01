import * as SQLite from 'expo-sqlite';

import type { BookFormat } from './epub';

export type Book = {
  id: string;
  title: string;
  uri: string;
  format: BookFormat;
  createdAt: number;
  chapterCount: number;
  // Legacy column: numeric Tomato ID or opaque "source~token" remote identity.
  // Keeping the column preserves existing shelves and recovery records.
  officialBookId?: string | null;
};

export type SavedTomatoChapter = { id: string; title: string; order: number };

export type Progress = { chapterIndex: number; scrollY: number };
export type ReaderPreferences = {
  darkMode: boolean;
  fontSize: number;
  lineSpacing: number;
  pageTurnMode: 'scroll' | 'tap';
};

type ReaderPreferencesRow = {
  darkMode: number;
  fontSize: number;
  lineSpacing: number;
  pageTurnMode: ReaderPreferences['pageTurnMode'];
};

export const defaultReaderPreferences: ReaderPreferences = {
  darkMode: false,
  fontSize: 18,
  lineSpacing: 1.9,
  pageTurnMode: 'scroll',
};

let databasePromise: Promise<SQLite.SQLiteDatabase> | undefined;

function database() {
  databasePromise ??= SQLite.openDatabaseAsync('tomato-reader.db').then(async (db) => {
    await db.execAsync(`
      PRAGMA journal_mode = WAL;
      CREATE TABLE IF NOT EXISTS books (
        id TEXT PRIMARY KEY NOT NULL, title TEXT NOT NULL, uri TEXT NOT NULL,
        format TEXT NOT NULL, createdAt INTEGER NOT NULL, chapterCount INTEGER NOT NULL,
        officialBookId TEXT
      );
      CREATE TABLE IF NOT EXISTS reading_progress (
        bookId TEXT PRIMARY KEY NOT NULL, chapterIndex INTEGER NOT NULL DEFAULT 0,
        scrollY REAL NOT NULL DEFAULT 0, updatedAt INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS reader_preferences (
        id INTEGER PRIMARY KEY CHECK(id=1), darkMode INTEGER NOT NULL DEFAULT 0,
        fontSize INTEGER NOT NULL DEFAULT 18, lineSpacing REAL NOT NULL DEFAULT 1.9,
        pageTurnMode TEXT NOT NULL DEFAULT 'scroll'
      );
      CREATE TABLE IF NOT EXISTS tomato_book_chapters (
        bookId TEXT NOT NULL, chapterId TEXT NOT NULL, title TEXT NOT NULL,
        chapterOrder INTEGER NOT NULL, PRIMARY KEY(bookId, chapterId)
      );
      CREATE TABLE IF NOT EXISTS downloader_settings (
        id INTEGER PRIMARY KEY CHECK(id=1), serviceUrl TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS app_settings (
        key TEXT PRIMARY KEY NOT NULL, value TEXT NOT NULL
      );
    `);
    const bookColumns = await db.getAllAsync<{ name: string }>('PRAGMA table_info(books)');
    if (!bookColumns.some((column) => column.name === 'officialBookId')) {
      await db.execAsync('ALTER TABLE books ADD COLUMN officialBookId TEXT');
    }
    const preferenceColumns = await db.getAllAsync<{ name: string }>('PRAGMA table_info(reader_preferences)');
    if (!preferenceColumns.some((column) => column.name === 'pageTurnMode')) {
      await db.execAsync("ALTER TABLE reader_preferences ADD COLUMN pageTurnMode TEXT NOT NULL DEFAULT 'scroll'");
    }
    return db;
  });
  return databasePromise;
}

export async function loadBooks() {
  return (await database()).getAllAsync<Book>('SELECT * FROM books ORDER BY createdAt DESC');
}

export async function loadDownloaderUrl(): Promise<string> {
  const row = await (await database()).getFirstAsync<{ serviceUrl: string }>(
    'SELECT serviceUrl FROM downloader_settings WHERE id=1',
  );
  return row?.serviceUrl ?? '';
}

export async function persistDownloaderUrl(serviceUrl: string) {
  await (await database()).runAsync(
    'INSERT INTO downloader_settings (id,serviceUrl) VALUES (1,?) ON CONFLICT(id) DO UPDATE SET serviceUrl=excluded.serviceUrl',
    serviceUrl,
  );
}

export async function loadDownloaderMode(): Promise<'native' | 'service'> {
  const row = await (await database()).getFirstAsync<{ value: string }>(
    'SELECT value FROM app_settings WHERE key=?', 'downloaderMode',
  );
  if (row?.value === 'native' || row?.value === 'service') return row.value;
  // Old installations keep their configured service; new installations run on the phone.
  return (await loadDownloaderUrl()) ? 'service' : 'native';
}

export async function persistDownloaderMode(mode: 'native' | 'service') {
  await (await database()).runAsync(
    'INSERT INTO app_settings (key,value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value',
    'downloaderMode', mode,
  );
}

export async function persistBook(book: Book, sourceChapters: SavedTomatoChapter[] = []) {
  const db = await database();
  await db.withTransactionAsync(async () => {
    await db.runAsync(
      'INSERT INTO books (id,title,uri,format,createdAt,chapterCount,officialBookId) VALUES (?,?,?,?,?,?,?)',
      book.id, book.title, book.uri, book.format, book.createdAt, book.chapterCount, book.officialBookId ?? null,
    );
    for (const chapter of sourceChapters) {
      await db.runAsync(
        'INSERT INTO tomato_book_chapters (bookId,chapterId,title,chapterOrder) VALUES (?,?,?,?)',
        book.id, chapter.id, chapter.title, chapter.order,
      );
    }
  });
}

export async function loadTomatoChapterIds(bookId: string) {
  const rows = await (await database()).getAllAsync<{ chapterId: string }>(
    'SELECT chapterId FROM tomato_book_chapters WHERE bookId=?', bookId,
  );
  return rows.map((row) => row.chapterId);
}

export async function saveTomatoBookSource(bookId: string, officialBookId: string, chapters: SavedTomatoChapter[]) {
  const db = await database();
  await db.withTransactionAsync(async () => {
    await db.runAsync('UPDATE books SET officialBookId=? WHERE id=?', officialBookId, bookId);
    for (const chapter of chapters) {
      await db.runAsync(
        'INSERT OR IGNORE INTO tomato_book_chapters (bookId,chapterId,title,chapterOrder) VALUES (?,?,?,?)',
        bookId, chapter.id, chapter.title, chapter.order,
      );
    }
  });
}

export async function saveTomatoUpdate(bookId: string, chapterCount: number, chapters: SavedTomatoChapter[]) {
  const db = await database();
  await db.withTransactionAsync(async () => {
    await db.runAsync('UPDATE books SET chapterCount=? WHERE id=?', chapterCount, bookId);
    for (const chapter of chapters) {
      await db.runAsync(
        'INSERT OR IGNORE INTO tomato_book_chapters (bookId,chapterId,title,chapterOrder) VALUES (?,?,?,?)',
        bookId, chapter.id, chapter.title, chapter.order,
      );
    }
  });
}

export async function removeBookFromLibrary(id: string) {
  const db = await database();
  await db.withTransactionAsync(async () => {
    await db.runAsync('DELETE FROM reading_progress WHERE bookId=?', id);
    await db.runAsync('DELETE FROM tomato_book_chapters WHERE bookId=?', id);
    await db.runAsync('DELETE FROM books WHERE id=?', id);
  });
}

export async function loadProgress(id: string): Promise<Progress> {
  const row = await (await database()).getFirstAsync<Progress>(
    'SELECT chapterIndex,scrollY FROM reading_progress WHERE bookId=?', id,
  );
  return row ?? { chapterIndex: 0, scrollY: 0 };
}

export async function persistProgress(id: string, progress: Progress) {
  await (await database()).runAsync(
    `INSERT INTO reading_progress (bookId,chapterIndex,scrollY,updatedAt) VALUES (?,?,?,?)
     ON CONFLICT(bookId) DO UPDATE SET chapterIndex=excluded.chapterIndex,
       scrollY=excluded.scrollY,updatedAt=excluded.updatedAt`,
    id, progress.chapterIndex, progress.scrollY, Date.now(),
  );
}

export async function loadReaderPreferences(): Promise<ReaderPreferences> {
  const row = await (await database()).getFirstAsync<ReaderPreferencesRow>(
    'SELECT darkMode,fontSize,lineSpacing,pageTurnMode FROM reader_preferences WHERE id=1',
  );
  return row
    ? { darkMode: row.darkMode === 1, fontSize: row.fontSize, lineSpacing: row.lineSpacing, pageTurnMode: row.pageTurnMode }
    : defaultReaderPreferences;
}

export async function persistReaderPreferences(preferences: ReaderPreferences) {
  await (await database()).runAsync(
    `INSERT INTO reader_preferences (id,darkMode,fontSize,lineSpacing,pageTurnMode) VALUES (1,?,?,?,?)
     ON CONFLICT(id) DO UPDATE SET darkMode=excluded.darkMode,
       fontSize=excluded.fontSize,lineSpacing=excluded.lineSpacing,pageTurnMode=excluded.pageTurnMode`,
    preferences.darkMode ? 1 : 0, preferences.fontSize, preferences.lineSpacing, preferences.pageTurnMode,
  );
}
