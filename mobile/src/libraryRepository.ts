import * as SQLite from 'expo-sqlite';

import type { BookFormat } from './epub';

export type Book = {
  id: string;
  title: string;
  uri: string;
  format: BookFormat;
  createdAt: number;
  chapterCount: number;
};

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
        format TEXT NOT NULL, createdAt INTEGER NOT NULL, chapterCount INTEGER NOT NULL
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
    `);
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

export async function persistBook(book: Book) {
  await (await database()).runAsync(
    'INSERT INTO books (id,title,uri,format,createdAt,chapterCount) VALUES (?,?,?,?,?,?)',
    book.id, book.title, book.uri, book.format, book.createdAt, book.chapterCount,
  );
}

export async function removeBookFromLibrary(id: string) {
  const db = await database();
  await db.withTransactionAsync(async () => {
    await db.runAsync('DELETE FROM reading_progress WHERE bookId=?', id);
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
