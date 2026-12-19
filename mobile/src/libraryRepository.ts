import * as SQLite from 'expo-sqlite';

import type { BookFormat } from './epub';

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
let databaseWriteQueue: Promise<void> = Promise.resolve();

function enqueueWrite<T>(write: () => Promise<T>): Promise<T> {
  const pending = databaseWriteQueue.then(write, write);
  databaseWriteQueue = pending.then(() => undefined, () => undefined);
  return pending;
}

const CURRENT_SCHEMA_VERSION = 4;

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

const schemaMigrations: Array<{ version: number; apply: (db: SQLite.SQLiteDatabase) => Promise<void> }> = [
  { version: 1, apply: migrateUnversionedLegacySchema },
  { version: 2, apply: migrateDownloadTasksToMultipleRows },
  { version: 3, apply: migrateAddPdfSupport },
  { version: 4, apply: migrateAddChapterSourceBookId },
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
      `INSERT INTO books (id,title,sourceTitle,uri,format,createdAt,chapterCount,officialBookId,readingMode,fileHash)
       VALUES (?,?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET title=excluded.title,
       sourceTitle=excluded.sourceTitle,uri=excluded.uri,format=excluded.format,
       createdAt=excluded.createdAt,chapterCount=excluded.chapterCount,
       officialBookId=excluded.officialBookId,readingMode=excluded.readingMode,
       fileHash=COALESCE(excluded.fileHash, books.fileHash)`,
      book.id, book.title, book.sourceTitle?.trim() || book.title, book.uri, book.format,
      book.createdAt, book.chapterCount, book.officialBookId ?? null, book.readingMode ?? 'local',
      book.fileHash ?? null,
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

export async function loadReaderPreferences(): Promise<ReaderPreferences> {
  const row = await (await database()).getFirstAsync<ReaderPreferencesRow>(
    'SELECT darkMode,fontSize,lineSpacing,pageTurnMode FROM reader_preferences WHERE id=1',
  );
  return row
    ? { darkMode: row.darkMode === 1, fontSize: row.fontSize, lineSpacing: row.lineSpacing, pageTurnMode: row.pageTurnMode }
    : defaultReaderPreferences;
}

export async function persistReaderPreferences(preferences: ReaderPreferences) {
  const db = await database();
  await enqueueWrite(() => db.runAsync(
    `INSERT INTO reader_preferences (id,darkMode,fontSize,lineSpacing,pageTurnMode) VALUES (1,?,?,?,?)
     ON CONFLICT(id) DO UPDATE SET darkMode=excluded.darkMode,
       fontSize=excluded.fontSize,lineSpacing=excluded.lineSpacing,pageTurnMode=excluded.pageTurnMode`,
    preferences.darkMode ? 1 : 0, preferences.fontSize, preferences.lineSpacing, preferences.pageTurnMode,
  ));
}
