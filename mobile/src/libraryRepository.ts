import * as SQLite from 'expo-sqlite';

import type { BookFormat } from './epub';
import {
  buildRestorePlan,
  LIBRARY_BACKUP_SCHEMA_VERSION,
  type LibraryBackupPayload,
} from './libraryBackup';

export type Book = {
  id: string;
  title: string;
  // Original source title used for update matching when the shelf title is edited.
  sourceTitle?: string | null;
  uri: string;
  format: BookFormat;
  createdAt: number;
  chapterCount: number;
  // Remote source identity; active sources use opaque "source~token" references.
  officialBookId?: string | null;
  // Local books read a file; online books resolve chapters from a catalog.
  readingMode?: 'local' | 'online';
  // Content fingerprint for local file deduplication (e.g. PDF).
  fileHash?: string | null;
  // Extracted local cover image URI for EPUB books.
  coverUri?: string | null;
  // Optional shelf summary fields joined from reading_progress / pdf_progress.
  lastReadAt?: number | null;
  readChapterIndex?: number | null;
  readPageIndex?: number | null;
};

export type PdfProgress = { pageIndex: number; pageCount: number };

export type SavedTomatoChapter = { id: string; title: string; order: number; sourceBookId?: string };
export type DownloadTaskFailureKind = 'network' | 'timeout' | 'rate_limit' | 'challenge' | 'vip' | 'encoding' | 'missing' | 'unknown';
export type DownloadTaskFailure = {
  chapterIndex: number;
  chapterTitle: string;
  kind: DownloadTaskFailureKind;
  message: string;
  retryable: boolean;
  at: number;
};
export type DownloadTaskSourceSwitch = {
  fromBookId: string;
  toBookId: string;
  atIndex: number;
  switchedAt: number;
};
export type DownloadTaskChapter = {
  id: string;
  title: string;
  accessible?: boolean;
  skipped?: boolean;
  sourceBookId?: string;
  sourceName?: string;
};
export type DownloadTask = {
  version: 1;
  outputBookId: string;
  title: string;
  officialBookId: string;
  sourceName?: string;
  chapters: DownloadTaskChapter[];
  firstChapterNumber: number;
  status: 'running' | 'paused' | 'queued';
  lastError: string;
  completedCount?: number;
  lastFailure?: DownloadTaskFailure;
  switchedSources?: DownloadTaskSourceSwitch[];
  /** When converting an online shelf book to offline, transfer progress and replace this book ID on completion. */
  replaceBookId?: string;
};

export type WebBookmark = {
  url: string;
  title: string;
  createdAt: number;
};

export type Progress = { chapterIndex: number; scrollY: number; textOffset?: number };
export type ReaderThemeId = 'paper' | 'sepia' | 'green' | 'dark';
export type ParagraphSpacingPreset = 'compact' | 'standard' | 'loose';
export type ReaderPreferences = {
  darkMode: boolean;
  fontSize: number;
  lineSpacing: number;
  pageTurnMode: 'scroll' | 'tap';
  theme?: ReaderThemeId;
  horizontalPadding?: number;
  paragraphSpacing?: ParagraphSpacingPreset;
  keepAwake?: boolean;
  customBrightness?: number | null;
};

export type Bookmark = {
  id: string;
  bookId: string;
  chapterIndex: number;
  chapterTitle: string;
  scrollY: number;
  textOffset: number;
  excerpt: string;
  createdAt: number;
};

type ReaderPreferencesRow = {
  darkMode: number;
  fontSize: number;
  lineSpacing: number;
  pageTurnMode: ReaderPreferences['pageTurnMode'];
  theme?: string | null;
  horizontalPadding?: number | null;
  paragraphSpacing?: string | null;
  keepAwake?: number | null;
  customBrightness?: number | null;
};

export const defaultReaderPreferences: ReaderPreferences = {
  darkMode: false,
  fontSize: 18,
  lineSpacing: 1.9,
  pageTurnMode: 'scroll',
  theme: 'paper',
  horizontalPadding: 22,
  paragraphSpacing: 'standard',
  keepAwake: true,
  customBrightness: null,
};

let databasePromise: Promise<SQLite.SQLiteDatabase> | undefined;
let databaseWriteQueue: Promise<void> = Promise.resolve();

function enqueueWrite<T>(write: () => Promise<T>): Promise<T> {
  const pending = databaseWriteQueue.then(write, write);
  databaseWriteQueue = pending.then(() => undefined, () => undefined);
  return pending;
}

const CURRENT_SCHEMA_VERSION = 7;

async function migrateUnversionedLegacySchema(db: SQLite.SQLiteDatabase) {
  await db.execAsync(`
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

  // Identify an unversioned database from its known table layouts, then record
  // the schema version used by subsequent numbered migrations.
  const bookColumns = new Set((await db.getAllAsync<{ name: string }>('PRAGMA table_info(books)')).map((column) => column.name));
  if (!bookColumns.has('readingMode')) await db.execAsync("ALTER TABLE books ADD COLUMN readingMode TEXT NOT NULL DEFAULT 'local'");
  if (!bookColumns.has('officialBookId')) await db.execAsync('ALTER TABLE books ADD COLUMN officialBookId TEXT');
  if (!bookColumns.has('sourceTitle')) await db.execAsync('ALTER TABLE books ADD COLUMN sourceTitle TEXT');
  const preferenceColumns = new Set((await db.getAllAsync<{ name: string }>('PRAGMA table_info(reader_preferences)')).map((column) => column.name));
  if (!preferenceColumns.has('pageTurnMode')) await db.execAsync("ALTER TABLE reader_preferences ADD COLUMN pageTurnMode TEXT NOT NULL DEFAULT 'scroll'");
  const progressColumns = new Set((await db.getAllAsync<{ name: string }>('PRAGMA table_info(reading_progress)')).map((column) => column.name));
  if (!progressColumns.has('textOffset')) await db.execAsync('ALTER TABLE reading_progress ADD COLUMN textOffset INTEGER NOT NULL DEFAULT 0');
  await db.runAsync("UPDATE books SET sourceTitle=title WHERE sourceTitle IS NULL OR trim(sourceTitle)=''");
}

async function migrateDownloadTasksToMultipleRows(db: SQLite.SQLiteDatabase) {
  const legacyRows = await db.getAllAsync<{ id: number; taskJson: string; updatedAt: number }>(
    'SELECT id,taskJson,updatedAt FROM download_tasks',
  );
  await db.execAsync(`CREATE TABLE download_tasks_v2 (
    taskId TEXT PRIMARY KEY NOT NULL, taskJson TEXT NOT NULL, updatedAt INTEGER NOT NULL
  )`);
  const usedIds = new Set<string>();
  for (const row of legacyRows) {
    let taskId = '';
    try {
      const value: unknown = JSON.parse(row.taskJson);
      if (value && typeof value === 'object') {
        const outputBookId = (value as { outputBookId?: unknown }).outputBookId;
        if (typeof outputBookId === 'string' && /^[a-z0-9_-]{1,128}$/i.test(outputBookId) && !usedIds.has(outputBookId)) {
          taskId = outputBookId;
        }
      }
    } catch { /* Isolate invalid rows under a disposable migration key. */ }
    if (!taskId) taskId = `legacy-${row.id}`;
    usedIds.add(taskId);
    await db.runAsync(
      'INSERT INTO download_tasks_v2 (taskId,taskJson,updatedAt) VALUES (?,?,?)',
      taskId, row.taskJson, row.updatedAt,
    );
  }
  await db.execAsync('DROP TABLE download_tasks; ALTER TABLE download_tasks_v2 RENAME TO download_tasks');
}

async function migrateAddPdfSupport(db: SQLite.SQLiteDatabase) {
  const bookColumns = new Set((await db.getAllAsync<{ name: string }>('PRAGMA table_info(books)')).map((column) => column.name));
  if (!bookColumns.has('fileHash')) {
    await db.execAsync('ALTER TABLE books ADD COLUMN fileHash TEXT');
  }
  await db.execAsync(`
    CREATE TABLE IF NOT EXISTS pdf_progress (
      bookId TEXT PRIMARY KEY NOT NULL,
      pageIndex INTEGER NOT NULL DEFAULT 0,
      pageCount INTEGER NOT NULL DEFAULT 0,
      updatedAt INTEGER NOT NULL
    );
  `);
}

async function migrateAddChapterSourceBookId(db: SQLite.SQLiteDatabase) {
  const columns = new Set((await db.getAllAsync<{ name: string }>('PRAGMA table_info(tomato_book_chapters)')).map((column) => column.name));
  if (!columns.has('sourceBookId')) {
    await db.execAsync('ALTER TABLE tomato_book_chapters ADD COLUMN sourceBookId TEXT');
  }
  await db.execAsync(
    'UPDATE tomato_book_chapters SET sourceBookId = (SELECT officialBookId FROM books WHERE books.id = tomato_book_chapters.bookId) WHERE sourceBookId IS NULL',
  );
}

async function migrateAddReaderThemesAndBookmarks(db: SQLite.SQLiteDatabase) {
  const prefColumns = new Set((await db.getAllAsync<{ name: string }>('PRAGMA table_info(reader_preferences)')).map((column) => column.name));
  if (!prefColumns.has('theme')) {
    await db.execAsync('ALTER TABLE reader_preferences ADD COLUMN theme TEXT');
  }
  if (!prefColumns.has('horizontalPadding')) {
    await db.execAsync('ALTER TABLE reader_preferences ADD COLUMN horizontalPadding INTEGER NOT NULL DEFAULT 22');
  }
  if (!prefColumns.has('paragraphSpacing')) {
    await db.execAsync("ALTER TABLE reader_preferences ADD COLUMN paragraphSpacing TEXT NOT NULL DEFAULT 'standard'");
  }
  await db.execAsync(
    "UPDATE reader_preferences SET theme = CASE WHEN darkMode = 1 THEN 'dark' ELSE 'paper' END WHERE theme IS NULL OR trim(theme) = ''",
  );
  await db.execAsync(`
    CREATE TABLE IF NOT EXISTS bookmarks (
      id TEXT PRIMARY KEY NOT NULL,
      bookId TEXT NOT NULL,
      chapterIndex INTEGER NOT NULL,
      chapterTitle TEXT NOT NULL DEFAULT '',
      scrollY REAL NOT NULL DEFAULT 0,
      textOffset INTEGER NOT NULL DEFAULT 0,
      excerpt TEXT NOT NULL DEFAULT '',
      createdAt INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_bookmarks_book ON bookmarks(bookId, createdAt DESC);
  `);
}

async function migrateAddBookCoverUri(db: SQLite.SQLiteDatabase) {
  const bookColumns = new Set((await db.getAllAsync<{ name: string }>('PRAGMA table_info(books)')).map((column) => column.name));
  if (!bookColumns.has('coverUri')) {
    await db.execAsync('ALTER TABLE books ADD COLUMN coverUri TEXT');
  }
}

async function migrateAddReaderHardwarePreferences(db: SQLite.SQLiteDatabase) {
  const prefColumns = new Set((await db.getAllAsync<{ name: string }>('PRAGMA table_info(reader_preferences)')).map((column) => column.name));
  if (!prefColumns.has('keepAwake')) {
    await db.execAsync('ALTER TABLE reader_preferences ADD COLUMN keepAwake INTEGER NOT NULL DEFAULT 1');
  }
  if (!prefColumns.has('customBrightness')) {
    await db.execAsync('ALTER TABLE reader_preferences ADD COLUMN customBrightness REAL');
  }
}

const schemaMigrations: Array<{ version: number; apply: (db: SQLite.SQLiteDatabase) => Promise<void> }> = [
  { version: 1, apply: migrateUnversionedLegacySchema },
  { version: 2, apply: migrateDownloadTasksToMultipleRows },
  { version: 3, apply: migrateAddPdfSupport },
  { version: 4, apply: migrateAddChapterSourceBookId },
  { version: 5, apply: migrateAddReaderThemesAndBookmarks },
  { version: 6, apply: migrateAddBookCoverUri },
  { version: 7, apply: migrateAddReaderHardwarePreferences },
];

function database() {
  databasePromise ??= SQLite.openDatabaseAsync('tomato-reader.db').then(async (db) => {
    await db.execAsync('PRAGMA journal_mode = WAL');
    const versionRow = await db.getFirstAsync<{ user_version: number }>('PRAGMA user_version');
    let version = Number(versionRow?.user_version ?? 0);
    if (!Number.isInteger(version) || version < 0) throw new Error('数据库 schema 版本无效');
    if (version > CURRENT_SCHEMA_VERSION) throw new Error('数据库由比当前应用更新的版本创建，请先更新应用');
    for (const migration of schemaMigrations) {
      if (migration.version <= version) continue;
      await db.withTransactionAsync(async () => {
        await migration.apply(db);
        await db.execAsync(`PRAGMA user_version = ${migration.version}`);
      });
      version = migration.version;
    }
    return db;
  });
  return databasePromise;
}

export async function loadBooks() {
  return (await database()).getAllAsync<Book>('SELECT * FROM books ORDER BY createdAt DESC');
}

export async function loadShelfBooks(): Promise<Book[]> {
  return (await database()).getAllAsync<Book>(
    `SELECT b.*,
       CASE WHEN b.format = 'pdf' THEN pp.updatedAt ELSE rp.updatedAt END AS lastReadAt,
       rp.chapterIndex AS readChapterIndex,
       pp.pageIndex AS readPageIndex
     FROM books b
     LEFT JOIN reading_progress rp ON rp.bookId = b.id
     LEFT JOIN pdf_progress pp ON pp.bookId = b.id
     ORDER BY b.createdAt DESC`,
  );
}

export async function loadAppSetting(key: string): Promise<string | null> {
  const row = await (await database()).getFirstAsync<{ value: string }>(
    'SELECT value FROM app_settings WHERE key=?',
    key,
  );
  return row?.value ?? null;
}

export async function persistAppSetting(key: string, value: string): Promise<void> {
  const db = await database();
  await enqueueWrite(() => db.runAsync(
    'INSERT INTO app_settings (key,value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value',
    key,
    value,
  ));
}

const VALID_FAILURE_KINDS = new Set<DownloadTaskFailureKind>([
  'network', 'timeout', 'rate_limit', 'challenge', 'vip', 'encoding', 'missing', 'unknown',
]);

function decodeDownloadTaskFailure(value: unknown): DownloadTaskFailure | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const candidate = value as Partial<DownloadTaskFailure>;
  if (typeof candidate.chapterIndex !== 'number' || !Number.isSafeInteger(candidate.chapterIndex) || candidate.chapterIndex < 0
    || typeof candidate.chapterTitle !== 'string' || !candidate.chapterTitle.trim()
    || typeof candidate.kind !== 'string' || !VALID_FAILURE_KINDS.has(candidate.kind as DownloadTaskFailureKind)
    || typeof candidate.message !== 'string'
    || typeof candidate.retryable !== 'boolean'
    || typeof candidate.at !== 'number' || !Number.isFinite(candidate.at)) return undefined;
  return {
    chapterIndex: candidate.chapterIndex,
    chapterTitle: candidate.chapterTitle,
    kind: candidate.kind as DownloadTaskFailureKind,
    message: candidate.message,
    retryable: candidate.retryable,
    at: candidate.at,
  };
}

function decodeDownloadTask(taskJson: string): DownloadTask | null {
  try {
    const value: unknown = JSON.parse(taskJson);
    if (!value || typeof value !== 'object') return null;
    const task = value as Partial<DownloadTask> & { downloaderMode?: unknown; serviceUrl?: unknown };
    if (task.version !== 1 || typeof task.outputBookId !== 'string' || !/^[a-z0-9_-]{1,128}$/i.test(task.outputBookId)
      || typeof task.title !== 'string' || !task.title.trim() || typeof task.officialBookId !== 'string'
      || !task.officialBookId.trim() || !Array.isArray(task.chapters) || !task.chapters.length
      || !Number.isSafeInteger(task.firstChapterNumber) || (task.firstChapterNumber ?? 0) < 1
      || (task.status !== 'running' && task.status !== 'paused' && task.status !== 'queued')) return null;
    if (!task.chapters.every((chapter) => chapter && typeof chapter.id === 'string' && !!chapter.id.trim()
      && typeof chapter.title === 'string' && !!chapter.title.trim()
      && (chapter.accessible === undefined || typeof chapter.accessible === 'boolean')
      && (chapter.skipped === undefined || typeof chapter.skipped === 'boolean')
      && (chapter.sourceBookId === undefined || (typeof chapter.sourceBookId === 'string' && !!chapter.sourceBookId.trim()))
      && (chapter.sourceName === undefined || typeof chapter.sourceName === 'string'))) return null;
    const legacyServiceTask = task.downloaderMode === 'service';
    const lastFailure = decodeDownloadTaskFailure(task.lastFailure);
    const decoded: DownloadTask = {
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
    if (typeof task.sourceName === 'string' && task.sourceName.trim()) decoded.sourceName = task.sourceName;
    if (typeof task.completedCount === 'number' && Number.isSafeInteger(task.completedCount) && task.completedCount >= 0) {
      decoded.completedCount = Math.min(task.completedCount, task.chapters.length);
    }
    if (lastFailure) decoded.lastFailure = lastFailure;
    if (Array.isArray(task.switchedSources)) {
      const validSwitches = task.switchedSources.filter((entry): entry is DownloadTaskSourceSwitch => Boolean(
        entry && typeof entry === 'object'
        && typeof entry.fromBookId === 'string' && !!entry.fromBookId.trim()
        && typeof entry.toBookId === 'string' && !!entry.toBookId.trim()
        && typeof entry.atIndex === 'number' && Number.isSafeInteger(entry.atIndex) && entry.atIndex >= 0
        && typeof entry.switchedAt === 'number' && Number.isFinite(entry.switchedAt),
      ));
      if (validSwitches.length) decoded.switchedSources = validSwitches;
    }
    if (typeof task.replaceBookId === 'string' && task.replaceBookId.trim()) {
      decoded.replaceBookId = task.replaceBookId;
    }
    return decoded;
  } catch { return null; }
}

export async function loadDownloadTasks(): Promise<DownloadTask[]> {
  const db = await database();
  const rows = await db.getAllAsync<{ taskId: string; taskJson: string }>(
    'SELECT taskId,taskJson FROM download_tasks ORDER BY updatedAt DESC',
  );
  const tasks: DownloadTask[] = [];
  for (const row of rows) {
    const task = decodeDownloadTask(row.taskJson);
    if (task) tasks.push(task);
    else await enqueueWrite(() => db.runAsync('DELETE FROM download_tasks WHERE taskId=?', row.taskId));
  }
  return tasks;
}

/** Returns the newest saved download task, or null when no task exists. */
export async function loadDownloadTask(): Promise<DownloadTask | null> {
  return (await loadDownloadTasks())[0] ?? null;
}

export async function persistDownloadTask(task: DownloadTask) {
  const db = await database();
  await enqueueWrite(() => db.runAsync(
    'INSERT INTO download_tasks (taskId,taskJson,updatedAt) VALUES (?,?,?) ON CONFLICT(taskId) DO UPDATE SET taskJson=excluded.taskJson,updatedAt=excluded.updatedAt',
    task.outputBookId, JSON.stringify(task), Date.now(),
  ));
}

export async function clearDownloadTask(taskId?: string) {
  const db = await database();
  if (taskId === undefined) {
    await enqueueWrite(() => db.runAsync('DELETE FROM download_tasks'));
    return;
  }
  await enqueueWrite(() => db.runAsync('DELETE FROM download_tasks WHERE taskId=?', taskId));
}

export async function persistBook(book: Book, sourceChapters: SavedTomatoChapter[] = []) {
  const db = await database();
  await enqueueWrite(() => db.withExclusiveTransactionAsync(async (txn) => {
    await txn.runAsync(
      `INSERT INTO books (id,title,sourceTitle,uri,format,createdAt,chapterCount,officialBookId,readingMode,fileHash,coverUri)
       VALUES (?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET title=excluded.title,
       sourceTitle=excluded.sourceTitle,uri=excluded.uri,format=excluded.format,
       createdAt=excluded.createdAt,chapterCount=excluded.chapterCount,
       officialBookId=excluded.officialBookId,readingMode=excluded.readingMode,
       fileHash=COALESCE(excluded.fileHash, books.fileHash),
       coverUri=COALESCE(excluded.coverUri, books.coverUri)`,
      book.id, book.title, book.sourceTitle?.trim() || book.title, book.uri, book.format,
      book.createdAt, book.chapterCount, book.officialBookId ?? null, book.readingMode ?? 'local',
      book.fileHash ?? null, book.coverUri ?? null,
    );
    if (sourceChapters.length > 0) {
      await txn.runAsync('DELETE FROM tomato_book_chapters WHERE bookId=?', book.id);
      for (const chapter of sourceChapters) {
        await txn.runAsync(
          `INSERT INTO tomato_book_chapters (bookId,chapterId,title,chapterOrder,sourceBookId) VALUES (?,?,?,?,?)
           ON CONFLICT(bookId,chapterId) DO UPDATE SET title=excluded.title,chapterOrder=excluded.chapterOrder,
           sourceBookId=COALESCE(excluded.sourceBookId, tomato_book_chapters.sourceBookId)`,
          book.id, chapter.id, chapter.title, chapter.order, chapter.sourceBookId ?? book.officialBookId ?? null,
        );
      }
    }
  }));
}

/** Idempotent opt-in: retain an existing shelf title, creation time and progress. */
export async function persistOnlineBook(book: Book): Promise<void> {
  if (book.readingMode !== 'online' || !book.id.startsWith('web~') || book.officialBookId !== book.id || !/^https?:\/\//i.test(book.uri)) {
    throw new Error('在线书籍来源无效');
  }
  const db = await database();
  await enqueueWrite(() => db.runAsync(
    `INSERT INTO books (id,title,sourceTitle,uri,format,createdAt,chapterCount,officialBookId,readingMode)
     VALUES (?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO NOTHING`,
    book.id, book.title, book.sourceTitle?.trim() || book.title, book.uri, book.format,
    book.createdAt, book.chapterCount, book.officialBookId ?? null, 'online',
  ));
}

export async function renameBookInLibrary(id: string, title: string) {
  const normalizedTitle = title.trim();
  if (!normalizedTitle) throw new Error('书名不能为空');
  if (normalizedTitle.length > 120) throw new Error('书名不能超过120个字符');
  const db = await database();
  const result = await enqueueWrite(() => db.runAsync(
    "UPDATE books SET sourceTitle=COALESCE(NULLIF(trim(sourceTitle),''),title),title=? WHERE id=?",
    normalizedTitle, id,
  ));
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
  await enqueueWrite(() => db.withExclusiveTransactionAsync(async (txn) => {
    await txn.runAsync('UPDATE books SET officialBookId=? WHERE id=?', officialBookId, bookId);
    for (const chapter of chapters) {
      await txn.runAsync(
        'INSERT OR IGNORE INTO tomato_book_chapters (bookId,chapterId,title,chapterOrder) VALUES (?,?,?,?)',
        bookId, chapter.id, chapter.title, chapter.order,
      );
    }
  }));
}

export async function saveTomatoUpdate(bookId: string, chapterCount: number, chapters: SavedTomatoChapter[]) {
  const db = await database();
  await enqueueWrite(() => db.withExclusiveTransactionAsync(async (txn) => {
    await txn.runAsync('UPDATE books SET chapterCount=? WHERE id=?', chapterCount, bookId);
    for (const chapter of chapters) {
      await txn.runAsync(
        'INSERT OR IGNORE INTO tomato_book_chapters (bookId,chapterId,title,chapterOrder,sourceBookId) VALUES (?,?,?,?,?)',
        bookId, chapter.id, chapter.title, chapter.order, chapter.sourceBookId ?? null,
      );
    }
  }));
}

export async function removeBookFromLibrary(id: string) {
  const db = await database();
  await enqueueWrite(() => db.withExclusiveTransactionAsync(async (txn) => {
    await txn.runAsync('DELETE FROM reading_progress WHERE bookId=?', id);
    await txn.runAsync('DELETE FROM pdf_progress WHERE bookId=?', id);
    await txn.runAsync('DELETE FROM bookmarks WHERE bookId=?', id);
    await txn.runAsync('DELETE FROM tomato_book_chapters WHERE bookId=?', id);
    await txn.runAsync('DELETE FROM books WHERE id=?', id);
  }));
}

export async function findBookByFileHash(format: BookFormat, fileHash: string): Promise<Book | null> {
  if (!fileHash) return null;
  const row = await (await database()).getFirstAsync<Book>(
    'SELECT * FROM books WHERE format=? AND fileHash=? LIMIT 1',
    format,
    fileHash,
  );
  return row ?? null;
}

export async function loadPdfProgress(id: string): Promise<PdfProgress> {
  const row = await (await database()).getFirstAsync<PdfProgress>(
    'SELECT pageIndex,pageCount FROM pdf_progress WHERE bookId=?',
    id,
  );
  return row ?? { pageIndex: 0, pageCount: 0 };
}

export async function persistPdfProgress(id: string, progress: PdfProgress) {
  const db = await database();
  const safePageIndex = Math.max(0, Math.floor(progress.pageIndex));
  const safePageCount = Math.max(0, Math.floor(progress.pageCount));
  await enqueueWrite(() => db.runAsync(
    `INSERT INTO pdf_progress (bookId,pageIndex,pageCount,updatedAt) VALUES (?,?,?,?)
     ON CONFLICT(bookId) DO UPDATE SET pageIndex=excluded.pageIndex,
       pageCount=excluded.pageCount,updatedAt=excluded.updatedAt`,
    id, safePageIndex, safePageCount, Date.now(),
  ));
}

export async function loadProgress(id: string): Promise<Progress> {
  const row = await (await database()).getFirstAsync<Progress>(
    'SELECT chapterIndex,scrollY,textOffset FROM reading_progress WHERE bookId=?', id,
  );
  return row ?? { chapterIndex: 0, scrollY: 0, textOffset: 0 };
}

export async function persistProgress(id: string, progress: Progress) {
  const db = await database();
  await enqueueWrite(() => db.runAsync(
    `INSERT INTO reading_progress (bookId,chapterIndex,scrollY,textOffset,updatedAt) VALUES (?,?,?,?,?)
     ON CONFLICT(bookId) DO UPDATE SET chapterIndex=excluded.chapterIndex,
       scrollY=excluded.scrollY,textOffset=excluded.textOffset,updatedAt=excluded.updatedAt`,
    id, progress.chapterIndex, progress.scrollY, Math.max(0, Math.floor(progress.textOffset ?? 0)), Date.now(),
  ));
}

function parseTheme(value: string | null | undefined, darkMode: boolean): ReaderThemeId {
  if (value === 'paper' || value === 'sepia' || value === 'green' || value === 'dark') return value;
  return darkMode ? 'dark' : 'paper';
}

function parseParagraphSpacing(value: string | null | undefined): ParagraphSpacingPreset {
  if (value === 'compact' || value === 'standard' || value === 'loose') return value;
  return 'standard';
}

export async function loadReaderPreferences(): Promise<ReaderPreferences> {
  const row = await (await database()).getFirstAsync<ReaderPreferencesRow>(
    'SELECT darkMode,fontSize,lineSpacing,pageTurnMode,theme,horizontalPadding,paragraphSpacing,keepAwake,customBrightness FROM reader_preferences WHERE id=1',
  );
  if (!row) return defaultReaderPreferences;
  const darkMode = row.darkMode === 1;
  const theme = parseTheme(row.theme, darkMode);
  const horizontalPadding = typeof row.horizontalPadding === 'number' && Number.isFinite(row.horizontalPadding)
    && row.horizontalPadding >= 12 && row.horizontalPadding <= 40
    ? row.horizontalPadding
    : 22;
  const customBrightness = typeof row.customBrightness === 'number' && Number.isFinite(row.customBrightness)
    ? Math.max(0.05, Math.min(1, row.customBrightness))
    : null;
  return {
    darkMode: theme === 'dark',
    fontSize: row.fontSize,
    lineSpacing: row.lineSpacing,
    pageTurnMode: row.pageTurnMode,
    theme,
    horizontalPadding,
    paragraphSpacing: parseParagraphSpacing(row.paragraphSpacing),
    keepAwake: row.keepAwake === 0 ? false : true,
    customBrightness,
  };
}

export async function persistReaderPreferences(preferences: ReaderPreferences) {
  const db = await database();
  const theme = parseTheme(preferences.theme, preferences.darkMode);
  const darkMode = theme === 'dark';
  const horizontalPadding = typeof preferences.horizontalPadding === 'number' && Number.isFinite(preferences.horizontalPadding)
    ? Math.max(12, Math.min(40, Math.round(preferences.horizontalPadding)))
    : 22;
  const paragraphSpacing = parseParagraphSpacing(preferences.paragraphSpacing);
  const keepAwake = preferences.keepAwake === false ? 0 : 1;
  const customBrightness = typeof preferences.customBrightness === 'number' && Number.isFinite(preferences.customBrightness)
    ? Math.max(0.05, Math.min(1, preferences.customBrightness))
    : null;
  await enqueueWrite(() => db.runAsync(
    `INSERT INTO reader_preferences (id,darkMode,fontSize,lineSpacing,pageTurnMode,theme,horizontalPadding,paragraphSpacing,keepAwake,customBrightness)
     VALUES (1,?,?,?,?,?,?,?,?,?)
     ON CONFLICT(id) DO UPDATE SET darkMode=excluded.darkMode,
       fontSize=excluded.fontSize,lineSpacing=excluded.lineSpacing,pageTurnMode=excluded.pageTurnMode,
       theme=excluded.theme,horizontalPadding=excluded.horizontalPadding,paragraphSpacing=excluded.paragraphSpacing,
       keepAwake=excluded.keepAwake,customBrightness=excluded.customBrightness`,
    darkMode ? 1 : 0, preferences.fontSize, preferences.lineSpacing, preferences.pageTurnMode,
    theme, horizontalPadding, paragraphSpacing, keepAwake, customBrightness,
  ));
}

export async function loadBookmarks(bookId: string): Promise<Bookmark[]> {
  return (await database()).getAllAsync<Bookmark>(
    'SELECT id,bookId,chapterIndex,chapterTitle,scrollY,textOffset,excerpt,createdAt FROM bookmarks WHERE bookId=? ORDER BY createdAt DESC',
    bookId,
  );
}

export async function saveBookmark(bookmark: Bookmark): Promise<void> {
  const db = await database();
  await enqueueWrite(() => db.runAsync(
    `INSERT INTO bookmarks (id,bookId,chapterIndex,chapterTitle,scrollY,textOffset,excerpt,createdAt)
     VALUES (?,?,?,?,?,?,?,?)
     ON CONFLICT(id) DO UPDATE SET chapterIndex=excluded.chapterIndex,chapterTitle=excluded.chapterTitle,
       scrollY=excluded.scrollY,textOffset=excluded.textOffset,excerpt=excluded.excerpt,createdAt=excluded.createdAt`,
    bookmark.id,
    bookmark.bookId,
    Math.max(0, Math.floor(bookmark.chapterIndex)),
    bookmark.chapterTitle,
    Math.max(0, bookmark.scrollY),
    Math.max(0, Math.floor(bookmark.textOffset)),
    bookmark.excerpt,
    bookmark.createdAt,
  ));
}

export async function deleteBookmark(id: string): Promise<void> {
  const db = await database();
  await enqueueWrite(() => db.runAsync('DELETE FROM bookmarks WHERE id=?', id));
}

/** Transfers reading progress and bookmarks from an online book entry to a newly downloaded local book and removes the online shelf row. */
export async function transferOnlineBookToLocal(onlineBookId: string, localBookId: string): Promise<void> {
  if (!onlineBookId || !localBookId || onlineBookId === localBookId) return;
  const db = await database();
  await enqueueWrite(() => db.withExclusiveTransactionAsync(async (txn) => {
    const progress = await txn.getFirstAsync<Progress & { updatedAt: number }>(
      'SELECT chapterIndex,scrollY,textOffset,updatedAt FROM reading_progress WHERE bookId=?',
      onlineBookId,
    );
    if (progress) {
      await txn.runAsync(
        `INSERT INTO reading_progress (bookId,chapterIndex,scrollY,textOffset,updatedAt) VALUES (?,?,?,?,?)
         ON CONFLICT(bookId) DO UPDATE SET chapterIndex=excluded.chapterIndex,
           scrollY=excluded.scrollY,textOffset=excluded.textOffset,updatedAt=excluded.updatedAt`,
        localBookId, progress.chapterIndex, progress.scrollY, progress.textOffset ?? 0, progress.updatedAt || Date.now(),
      );
    }
    await txn.runAsync('UPDATE bookmarks SET bookId=? WHERE bookId=?', localBookId, onlineBookId);
    await txn.runAsync('DELETE FROM reading_progress WHERE bookId=?', onlineBookId);
    await txn.runAsync('DELETE FROM tomato_book_chapters WHERE bookId=?', onlineBookId);
    await txn.runAsync("DELETE FROM books WHERE id=? AND readingMode='online'", onlineBookId);
  }));
}

const SEARCH_HISTORY_KEY = 'network_search_history';
const MAX_SEARCH_HISTORY = 10;

export async function loadSearchHistory(): Promise<string[]> {
  const raw = await loadAppSetting(SEARCH_HISTORY_KEY);
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((item): item is string => typeof item === 'string' && Boolean(item.trim())).slice(0, MAX_SEARCH_HISTORY);
  } catch {
    return [];
  }
}

export async function saveSearchHistoryTerm(term: string): Promise<string[]> {
  const trimmed = term.trim();
  if (!trimmed) return loadSearchHistory();
  const current = await loadSearchHistory();
  const next = [trimmed, ...current.filter((item) => item.toLocaleLowerCase() !== trimmed.toLocaleLowerCase())].slice(0, MAX_SEARCH_HISTORY);
  await persistAppSetting(SEARCH_HISTORY_KEY, JSON.stringify(next));
  return next;
}

export async function clearSearchHistory(): Promise<void> {
  await persistAppSetting(SEARCH_HISTORY_KEY, '[]');
}

const WEB_BOOKMARKS_KEY = 'web_browser_bookmarks';
const MAX_WEB_BOOKMARKS = 30;

export async function loadWebBookmarks(): Promise<WebBookmark[]> {
  const raw = await loadAppSetting(WEB_BOOKMARKS_KEY);
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((item): item is WebBookmark => Boolean(
      item && typeof item === 'object'
      && typeof (item as WebBookmark).url === 'string' && /^https?:\/\//i.test((item as WebBookmark).url)
      && typeof (item as WebBookmark).title === 'string'
      && typeof (item as WebBookmark).createdAt === 'number',
    )).slice(0, MAX_WEB_BOOKMARKS);
  } catch {
    return [];
  }
}

export async function saveWebBookmark(bookmark: WebBookmark): Promise<WebBookmark[]> {
  const current = await loadWebBookmarks();
  const next = [
    { url: bookmark.url, title: bookmark.title.trim() || bookmark.url, createdAt: bookmark.createdAt },
    ...current.filter((item) => item.url !== bookmark.url),
  ].slice(0, MAX_WEB_BOOKMARKS);
  await persistAppSetting(WEB_BOOKMARKS_KEY, JSON.stringify(next));
  return next;
}

export async function deleteWebBookmark(url: string): Promise<WebBookmark[]> {
  const current = await loadWebBookmarks();
  const next = current.filter((item) => item.url !== url);
  await persistAppSetting(WEB_BOOKMARKS_KEY, JSON.stringify(next));
  return next;
}

export type LibraryRestoreReport = {
  matchedBooks: number;
  restoredOnlineBooks: number;
  restoredProgress: number;
  restoredBookmarks: number;
  missingLocalBooks: string[];
};

export async function exportLibrarySnapshot(): Promise<LibraryBackupPayload> {
  const db = await database();
  const [books, readingProgress, pdfProgress, bookmarks, readerPreferences, webBookmarks, searchHistory] = await Promise.all([
    loadBooks(),
    db.getAllAsync<{ bookId: string; chapterIndex: number; scrollY: number; textOffset: number; updatedAt: number }>(
      'SELECT bookId,chapterIndex,scrollY,textOffset,updatedAt FROM reading_progress',
    ),
    db.getAllAsync<{ bookId: string; pageIndex: number; pageCount: number; updatedAt: number }>(
      'SELECT bookId,pageIndex,pageCount,updatedAt FROM pdf_progress',
    ),
    db.getAllAsync<Bookmark>(
      'SELECT id,bookId,chapterIndex,chapterTitle,scrollY,textOffset,excerpt,createdAt FROM bookmarks ORDER BY createdAt DESC',
    ),
    loadReaderPreferences(),
    loadWebBookmarks(),
    loadSearchHistory(),
  ]);
  return {
    schemaVersion: LIBRARY_BACKUP_SCHEMA_VERSION,
    exportedAt: Date.now(),
    books: books.map((book) => ({
      id: book.id,
      title: book.title,
      sourceTitle: book.sourceTitle ?? null,
      format: book.format,
      chapterCount: book.chapterCount,
      officialBookId: book.officialBookId ?? null,
      readingMode: book.readingMode ?? 'local',
      fileHash: book.fileHash ?? null,
      ...(book.readingMode === 'online' ? { uri: book.uri } : {}),
      createdAt: book.createdAt,
    })),
    readingProgress,
    pdfProgress,
    bookmarks,
    readerPreferences,
    webBookmarks,
    searchHistory,
  };
}

export async function applyLibraryBackup(backup: LibraryBackupPayload): Promise<LibraryRestoreReport> {
  const existingBooks = await loadBooks();
  const plan = buildRestorePlan(backup, existingBooks);
  let restoredOnlineBooks = 0;
  let restoredProgress = 0;
  let restoredBookmarks = 0;

  const db = await database();
  await enqueueWrite(() => db.withExclusiveTransactionAsync(async (txn) => {
    for (const online of plan.restorableOnlineBooks) {
      if (!online.uri) continue;
      const res = await txn.runAsync(
        `INSERT INTO books (id,title,sourceTitle,uri,format,createdAt,chapterCount,officialBookId,readingMode)
         VALUES (?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO NOTHING`,
        online.id, online.title, online.sourceTitle?.trim() || online.title, online.uri, online.format,
        online.createdAt, online.chapterCount, online.officialBookId ?? online.id, 'online',
      );
      if (res.changes > 0) restoredOnlineBooks += 1;
    }

    for (const prog of backup.readingProgress) {
      const targetBookId = plan.matchedBookIds.get(prog.bookId);
      if (!targetBookId) continue;
      await txn.runAsync(
        `INSERT INTO reading_progress (bookId,chapterIndex,scrollY,textOffset,updatedAt) VALUES (?,?,?,?,?)
         ON CONFLICT(bookId) DO UPDATE SET
           chapterIndex=CASE WHEN excluded.updatedAt >= reading_progress.updatedAt THEN excluded.chapterIndex ELSE reading_progress.chapterIndex END,
           scrollY=CASE WHEN excluded.updatedAt >= reading_progress.updatedAt THEN excluded.scrollY ELSE reading_progress.scrollY END,
           textOffset=CASE WHEN excluded.updatedAt >= reading_progress.updatedAt THEN excluded.textOffset ELSE reading_progress.textOffset END,
           updatedAt=MAX(reading_progress.updatedAt, excluded.updatedAt)`,
        targetBookId, prog.chapterIndex, prog.scrollY, prog.textOffset, prog.updatedAt,
      );
      restoredProgress += 1;
    }

    for (const prog of backup.pdfProgress) {
      const targetBookId = plan.matchedBookIds.get(prog.bookId);
      if (!targetBookId) continue;
      await txn.runAsync(
        `INSERT INTO pdf_progress (bookId,pageIndex,pageCount,updatedAt) VALUES (?,?,?,?)
         ON CONFLICT(bookId) DO UPDATE SET
           pageIndex=CASE WHEN excluded.updatedAt >= pdf_progress.updatedAt THEN excluded.pageIndex ELSE pdf_progress.pageIndex END,
           pageCount=CASE WHEN excluded.updatedAt >= pdf_progress.updatedAt THEN excluded.pageCount ELSE pdf_progress.pageCount END,
           updatedAt=MAX(pdf_progress.updatedAt, excluded.updatedAt)`,
        targetBookId, prog.pageIndex, prog.pageCount, prog.updatedAt,
      );
      restoredProgress += 1;
    }

    for (const bm of backup.bookmarks) {
      const targetBookId = plan.matchedBookIds.get(bm.bookId);
      if (!targetBookId) continue;
      const res = await txn.runAsync(
        `INSERT OR IGNORE INTO bookmarks (id,bookId,chapterIndex,chapterTitle,scrollY,textOffset,excerpt,createdAt)
         VALUES (?,?,?,?,?,?,?,?)`,
        bm.id, targetBookId, bm.chapterIndex, bm.chapterTitle, bm.scrollY, bm.textOffset, bm.excerpt, bm.createdAt,
      );
      if (res.changes > 0) restoredBookmarks += 1;
    }
  }));

  await persistReaderPreferences(backup.readerPreferences);

  if (backup.webBookmarks.length > 0) {
    const existingWeb = await loadWebBookmarks();
    const mergedMap = new Map<string, WebBookmark>();
    for (const item of [...existingWeb, ...backup.webBookmarks]) {
      const prev = mergedMap.get(item.url);
      if (!prev || item.createdAt > prev.createdAt) mergedMap.set(item.url, item);
    }
    const mergedWeb = [...mergedMap.values()].sort((a, b) => b.createdAt - a.createdAt).slice(0, MAX_WEB_BOOKMARKS);
    await persistAppSetting(WEB_BOOKMARKS_KEY, JSON.stringify(mergedWeb));
  }

  if (backup.searchHistory.length > 0) {
    const existingHist = await loadSearchHistory();
    const seen = new Set<string>();
    const mergedHist: string[] = [];
    for (const term of [...existingHist, ...backup.searchHistory]) {
      const key = term.toLocaleLowerCase();
      if (!seen.has(key)) {
        seen.add(key);
        mergedHist.push(term);
      }
      if (mergedHist.length >= MAX_SEARCH_HISTORY) break;
    }
    await persistAppSetting(SEARCH_HISTORY_KEY, JSON.stringify(mergedHist));
  }

  return {
    matchedBooks: plan.matchedBookIds.size - plan.restorableOnlineBooks.length,
    restoredOnlineBooks,
    restoredProgress,
    restoredBookmarks,
    missingLocalBooks: plan.missingLocalBooks.map((item) => item.title),
  };
}
