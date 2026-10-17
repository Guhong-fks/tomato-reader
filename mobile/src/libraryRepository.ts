import * as SQLite from 'expo-sqlite';

import type { BookFormat } from './epub';

export type Book = {
  id: string;
  title: string;
  // Stable source name used for legacy update matching after the shelf title is edited.
  sourceTitle?: string | null;
  uri: string;
  format: BookFormat;
  createdAt: number;
  chapterCount: number;
  // Legacy column: numeric Tomato ID or opaque "source~token" remote identity.
  // Keeping the column preserves existing shelves and recovery records.
  officialBookId?: string | null;
  // Missing on legacy/local books; online entries reference a catalog, not a file.
  readingMode?: 'local' | 'online';
};

export type SavedTomatoChapter = { id: string; title: string; order: number };
export type DownloadTask = {
  version: 1;
  outputBookId: string;
  title: string;
  officialBookId: string;
  chapters: Array<{ id: string; title: string; accessible?: boolean }>;
  firstChapterNumber: number;
  status: 'running' | 'paused';
  lastError: string;
};

export type Progress = { chapterIndex: number; scrollY: number; textOffset?: number };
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
        id TEXT PRIMARY KEY NOT NULL, title TEXT NOT NULL, sourceTitle TEXT, uri TEXT NOT NULL,
        format TEXT NOT NULL, createdAt INTEGER NOT NULL, chapterCount INTEGER NOT NULL,
        officialBookId TEXT, readingMode TEXT NOT NULL DEFAULT 'local'
      );
      CREATE TABLE IF NOT EXISTS reading_progress (
        bookId TEXT PRIMARY KEY NOT NULL, chapterIndex INTEGER NOT NULL DEFAULT 0,
        scrollY REAL NOT NULL DEFAULT 0, textOffset INTEGER NOT NULL DEFAULT 0, updatedAt INTEGER NOT NULL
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
      CREATE TABLE IF NOT EXISTS download_tasks (
        id INTEGER PRIMARY KEY CHECK(id=1), taskJson TEXT NOT NULL, updatedAt INTEGER NOT NULL
      );
    `);
    const bookColumns = await db.getAllAsync<{ name: string }>('PRAGMA table_info(books)');
    if (!bookColumns.some((column) => column.name === 'readingMode')) {
      await db.execAsync("ALTER TABLE books ADD COLUMN readingMode TEXT NOT NULL DEFAULT 'local'");
    }
    if (!bookColumns.some((column) => column.name === 'officialBookId')) {
      await db.execAsync('ALTER TABLE books ADD COLUMN officialBookId TEXT');
    }
    if (!bookColumns.some((column) => column.name === 'sourceTitle')) {
      await db.execAsync('ALTER TABLE books ADD COLUMN sourceTitle TEXT');
      await db.runAsync("UPDATE books SET sourceTitle=title WHERE sourceTitle IS NULL OR trim(sourceTitle)=''");
    }
    const preferenceColumns = await db.getAllAsync<{ name: string }>('PRAGMA table_info(reader_preferences)');
    if (!preferenceColumns.some((column) => column.name === 'pageTurnMode')) {
      await db.execAsync("ALTER TABLE reader_preferences ADD COLUMN pageTurnMode TEXT NOT NULL DEFAULT 'scroll'");
    }
    const progressColumns = await db.getAllAsync<{ name: string }>('PRAGMA table_info(reading_progress)');
    if (!progressColumns.some((column) => column.name === 'textOffset')) {
      await db.execAsync('ALTER TABLE reading_progress ADD COLUMN textOffset INTEGER NOT NULL DEFAULT 0');
    }
    return db;
  });
  return databasePromise;
}

export async function loadBooks() {
  return (await database()).getAllAsync<Book>('SELECT * FROM books ORDER BY createdAt DESC');
}

export async function loadDownloadTask(): Promise<DownloadTask | null> {
  const row = await (await database()).getFirstAsync<{ taskJson: string }>(
    'SELECT taskJson FROM download_tasks WHERE id=1',
  );
  if (!row) return null;
  try {
    const value: unknown = JSON.parse(row.taskJson);
    if (!value || typeof value !== 'object') return null;
    const task = value as Partial<DownloadTask> & { downloaderMode?: unknown; serviceUrl?: unknown };
    if (task.version !== 1 || typeof task.outputBookId !== 'string' || !/^[a-z0-9_-]{1,128}$/i.test(task.outputBookId)
      || typeof task.title !== 'string' || !task.title.trim() || typeof task.officialBookId !== 'string'
      || !task.officialBookId.trim() || !Array.isArray(task.chapters) || !task.chapters.length
      || !Number.isSafeInteger(task.firstChapterNumber) || (task.firstChapterNumber ?? 0) < 1
      || (task.status !== 'running' && task.status !== 'paused')) return null;
    if (!task.chapters.every((chapter) => chapter && typeof chapter.id === 'string' && !!chapter.id.trim()
      && typeof chapter.title === 'string' && !!chapter.title.trim()
      && (chapter.accessible === undefined || typeof chapter.accessible === 'boolean'))) return null;
    const legacyServiceTask = task.downloaderMode === 'service';
    return {
      version: 1,
      outputBookId: task.outputBookId,
      title: task.title,
      officialBookId: task.officialBookId,
      chapters: task.chapters,
      firstChapterNumber: task.firstChapterNumber!,
      status: legacyServiceTask ? 'paused' : task.status,
      lastError: legacyServiceTask
        ? '电脑下载服务已停用，此任务已暂停。'
        : typeof task.lastError === 'string' ? task.lastError : '',
    };
  } catch { return null; }
}

export async function persistDownloadTask(task: DownloadTask) {
  await (await database()).runAsync(
    'INSERT INTO download_tasks (id,taskJson,updatedAt) VALUES (1,?,?) ON CONFLICT(id) DO UPDATE SET taskJson=excluded.taskJson,updatedAt=excluded.updatedAt',
    JSON.stringify(task), Date.now(),
  );
}

export async function clearDownloadTask() {
  await (await database()).runAsync('DELETE FROM download_tasks WHERE id=1');
}

export async function persistBook(book: Book, sourceChapters: SavedTomatoChapter[] = []) {
  const db = await database();
  await db.withTransactionAsync(async () => {
    await db.runAsync(
      'INSERT INTO books (id,title,sourceTitle,uri,format,createdAt,chapterCount,officialBookId) VALUES (?,?,?,?,?,?,?,?)',
      book.id, book.title, book.sourceTitle?.trim() || book.title, book.uri, book.format, book.createdAt, book.chapterCount, book.officialBookId ?? null,
    );
    for (const chapter of sourceChapters) {
      await db.runAsync(
        'INSERT INTO tomato_book_chapters (bookId,chapterId,title,chapterOrder) VALUES (?,?,?,?)',
        book.id, chapter.id, chapter.title, chapter.order,
      );
    }
  });
}

/** Idempotent opt-in: retain an existing shelf title, creation time and progress. */
export async function persistOnlineBook(book: Book): Promise<void> {
  if (book.readingMode !== 'online' || !book.id.startsWith('web~') || book.officialBookId !== book.id || !/^https?:\/\//i.test(book.uri)) {
    throw new Error('在线书籍来源无效');
  }
  await (await database()).runAsync(
    `INSERT INTO books (id,title,sourceTitle,uri,format,createdAt,chapterCount,officialBookId,readingMode)
     VALUES (?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO NOTHING`,
    book.id, book.title, book.sourceTitle?.trim() || book.title, book.uri, book.format,
    book.createdAt, book.chapterCount, book.officialBookId, 'online',
  );
}

export async function renameBookInLibrary(id: string, title: string) {
  const normalizedTitle = title.trim();
  if (!normalizedTitle) throw new Error('书名不能为空');
  if (normalizedTitle.length > 120) throw new Error('书名不能超过120个字符');
  const result = await (await database()).runAsync(
    "UPDATE books SET sourceTitle=COALESCE(NULLIF(trim(sourceTitle),''),title),title=? WHERE id=?",
    normalizedTitle, id,
  );
  if (result.changes === 0) throw new Error('这本书已不在书架中');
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
    'SELECT chapterIndex,scrollY,textOffset FROM reading_progress WHERE bookId=?', id,
  );
  return row ?? { chapterIndex: 0, scrollY: 0, textOffset: 0 };
}

export async function persistProgress(id: string, progress: Progress) {
  await (await database()).runAsync(
    `INSERT INTO reading_progress (bookId,chapterIndex,scrollY,textOffset,updatedAt) VALUES (?,?,?,?,?)
     ON CONFLICT(bookId) DO UPDATE SET chapterIndex=excluded.chapterIndex,
       scrollY=excluded.scrollY,textOffset=excluded.textOffset,updatedAt=excluded.updatedAt`,
    id, progress.chapterIndex, progress.scrollY, Math.max(0, Math.floor(progress.textOffset ?? 0)), Date.now(),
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
