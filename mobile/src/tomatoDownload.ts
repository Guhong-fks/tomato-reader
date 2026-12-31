import { Directory, File, FileMode, Paths } from 'expo-file-system';
import { strFromU8, strToU8 } from 'fflate';

import { type Chapter } from './epub';
import { withBookFileCommit, withBookFileRead } from './bookFileLock';
import { deleteCachedChapters, isChapterCached } from './chapterCache';
import { createTxtMarkerScanner } from './txtMetadata';
import { createLocalId } from './id';
import {
  loadBooks,
  persistBook,
  saveTomatoUpdate,
  type Book,
  type DownloadTaskChapter,
  type DownloadTaskFailure,
  type DownloadTaskFailureKind,
  type SavedTomatoChapter,
} from './libraryRepository';
import { getReaderChapter, type RemoteChapter } from './tomatoApi';

const COPY_CHUNK_BYTES = 256 * 1024;
const CHAPTER_RETRY_DELAYS_MS = [1000, 3000];

export function classifyDownloadError(error: unknown): { kind: DownloadTaskFailureKind; retryable: boolean; message: string } {
  const detail = error instanceof Error ? error.message : String(error);
  if (/需要登录|购买|订阅|VIP/i.test(detail)) {
    return { kind: 'vip', retryable: false, message: detail };
  }
  if (/验证|challenge|Cloudflare|HTTP 403/i.test(detail)) {
    return { kind: 'challenge', retryable: false, message: detail };
  }
  if (/无效字符|损坏|编码|GBK|正文为空/i.test(detail)) {
    return { kind: 'encoding', retryable: false, message: detail };
  }
  if (/HTTP 404|不属于此小说|不存在|已下线|未找到/i.test(detail)) {
    return { kind: 'missing', retryable: false, message: detail };
  }
  if (/HTTP 429|限流|too many requests/i.test(detail)) {
    return { kind: 'rate_limit', retryable: true, message: detail };
  }
  if (/超时|timeout/i.test(detail)) {
    return { kind: 'timeout', retryable: true, message: detail };
  }
  if (/无法访问|网络|HTTP 5\d\d|fetch failed|network request failed/i.test(detail)) {
    return { kind: 'network', retryable: true, message: detail };
  }
  return { kind: 'unknown', retryable: false, message: detail };
}

export class DownloadChapterError extends Error {
  readonly failure: DownloadTaskFailure;
  readonly completedCount: number;

  constructor(failure: DownloadTaskFailure, completedCount: number) {
    super(failure.message);
    this.name = 'DownloadChapterError';
    this.failure = failure;
    this.completedCount = completedCount;
  }
}

export type DownloadTaskProgressInfo = {
  completedCount: number;
  contiguousCount: number;
  cachedIndices: boolean[];
};

export async function inspectDownloadTaskProgress(task: {
  officialBookId: string;
  chapters: readonly DownloadTaskChapter[];
}): Promise<DownloadTaskProgressInfo> {
  const cachedIndices: boolean[] = [];
  let completedCount = 0;
  let contiguousCount = 0;
  let contiguousOpen = true;
  for (const chapter of task.chapters) {
    if (chapter.skipped) {
      cachedIndices.push(false);
      continue;
    }
    const chapterBookId = chapter.sourceBookId || task.officialBookId;
    const parserRevision = chapterBookId.startsWith('web~') ? 'web-complete-body-v3' : undefined;
    const cached = await isChapterCached(chapterBookId, chapter.id, parserRevision);
    cachedIndices.push(cached);
    if (cached) {
      completedCount += 1;
      if (contiguousOpen) contiguousCount += 1;
    } else {
      contiguousOpen = false;
    }
  }
  return { completedCount, contiguousCount, cachedIndices };
}

function sleepWithAbort(ms: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.reject(new Error('下载已取消'));
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      signal.removeEventListener('abort', onAbort);
      reject(new Error('下载已取消'));
    };
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

export type DownloadProgressDetail = {
  completedCount: number;
  totalCount: number;
  currentIndex: number;
  message: string;
};

type DownloadTomatoBookOptions = {
  title: string;
  officialBookId: string;
  chapters: DownloadTaskChapter[];
  firstChapterNumber: number;
  localBookId?: string;
  signal: AbortSignal;
  onProgress: (progress: string) => void;
  onProgressDetail?: (detail: DownloadProgressDetail) => void;
};

function chapterMarker(title: string): string {
  return `=== TOMATO_CHAPTER: ${title.replace(/[\r\n]+/g, ' ').trim()} ===\n\n`;
}

type StreamHandle = { writeBytes(bytes: Uint8Array): void; readBytes?(length: number): Uint8Array; close(): void; size?: number | null; offset?: number | null };

async function openWriter(file: File, append: boolean): Promise<StreamHandle> {
  const open = (file as File & { open?: (mode: unknown) => StreamHandle }).open;
  if (open) return open.call(file, append ? FileMode?.Append ?? 'wa' : FileMode?.WriteOnly ?? 'w');
  // Compatibility for minimal test doubles; Expo's File always has bounded FileHandle I/O.
  let content = append && file.exists ? await file.text() : '';
  return {
    writeBytes(bytes) {
      content += strFromU8(bytes);
      file.write(content);
    },
    close() {},
  };
}

function writeText(handle: StreamHandle, value: string): void {
  handle.writeBytes(strToU8(value));
}

async function hasExportHeader(file: File): Promise<boolean> {
  const open = (file as File & { open?: (mode: unknown) => StreamHandle }).open;
  if (!open) return (await file.text()).replace(/^\uFEFF/, '').trimStart().startsWith('=== TOMATO_BOOK_EXPORT_V1 ===');
  const handle = open.call(file, FileMode?.ReadOnly ?? 'r');
  try {
    if (!handle.readBytes) return (await file.text()).replace(/^\uFEFF/, '').trimStart().startsWith('=== TOMATO_BOOK_EXPORT_V1 ===');
    const header = strFromU8(handle.readBytes(Math.min(file.size, 256))).replace(/^\uFEFF/, '').trimStart();
    return header.startsWith('=== TOMATO_BOOK_EXPORT_V1 ===');
  } finally {
    handle.close();
  }
}

async function copyFile(source: File, destination: File): Promise<number> {
  const sourceOpen = (source as File & { open?: (mode: unknown) => StreamHandle }).open;
  if (!sourceOpen) {
    const text = strFromU8(await source.bytes());
    destination.write(text);
    return countExportChapterMarkers(strToU8(text));
  }
  const reader = sourceOpen.call(source, FileMode?.ReadOnly ?? 'r');
  const writer = await openWriter(destination, false);
  const markerCounter = createTxtMarkerScanner();
  try {
    const size = reader.size;
    if (size == null || !reader.readBytes) throw new Error('本地 TXT 文件大小不可用');
    while (reader.offset! < size) {
      const chunk = reader.readBytes(Math.min(COPY_CHUNK_BYTES, size - reader.offset!));
      if (!chunk.length) throw new Error('本地 TXT 文件读取不完整');
      writer.writeBytes(chunk);
      markerCounter.push(chunk);
    }
  } finally {
    reader.close();
    writer.close();
  }
  return markerCounter.finish();
}

function countExportChapterMarkers(bytes: Uint8Array): number {
  const counter = createTxtMarkerScanner();
  counter.push(bytes);
  return counter.finish();
}

export async function downloadTomatoBook(options: DownloadTomatoBookOptions): Promise<{ book: Book }> {
  const { title, officialBookId, chapters: selectedChapters, firstChapterNumber, signal, onProgress, onProgressDetail } = options;
  let savedFile: File | undefined;
  let savedToShelf = false;

  try {
    const activeChapters = selectedChapters.filter((chapter) => !chapter.skipped);
    if (!activeChapters.length) {
      throw new Error('没有可下载的章节，请调整范围或移除此任务');
    }
    if (activeChapters.some((chapter) => chapter.accessible === false)) {
      throw new Error('所选范围包含需要登录或购买的章节，请调整范围或更换书源');
    }
    const existingBooks = await loadBooks();
    if (options.localBookId && existingBooks.some((book) => book.id === options.localBookId)) {
      const committed = existingBooks.find((book) => book.id === options.localBookId)!;
      if (committed.officialBookId !== officialBookId) throw new Error('下载任务与书架记录不匹配');
      return { book: committed };
    }
    if (existingBooks.some((book) => book.readingMode !== 'online' && book.officialBookId === officialBookId)) {
      throw new Error('这本小说已在书架中，请使用书架上的“更新”继续下载');
    }
    const id = options.localBookId ?? createLocalId();
    if (!/^[a-z0-9_-]{1,128}$/i.test(id)) throw new Error('本地下载任务 ID 无效');
    const directory = new Directory(Paths.document, 'books');
    directory.create({ idempotent: true, intermediates: true });
    const stored = new File(directory, `${id}.txt`);
    const temporary = new File(`${stored.uri}.download-tmp`);
    savedFile = temporary;
    temporary.create({ overwrite: true, intermediates: true });
    const handle = await openWriter(temporary, true);
    const savedChapterMeta: SavedTomatoChapter[] = [];
    let completedCount = 0;
    const totalCount = activeChapters.length;
    try {
      writeText(handle, '=== TOMATO_BOOK_EXPORT_V1 ===\n\n');
      for (let index = 0; index < selectedChapters.length; index += 1) {
        if (signal.aborted) throw new Error('下载已取消');
        const item = selectedChapters[index];
        if (item.skipped) continue;
        const progressText = `下载器正在获取第 ${firstChapterNumber + index} 章（${completedCount + 1}/${totalCount}）：${item.title}`;
        onProgress(progressText);
        onProgressDetail?.({ completedCount, totalCount, currentIndex: index, message: progressText });

        const chapterBookId = item.sourceBookId || officialBookId;
        let chapter: Chapter | undefined;
        let lastError: unknown;
        for (let retry = 0; retry <= CHAPTER_RETRY_DELAYS_MS.length; retry += 1) {
          if (signal.aborted) throw new Error('下载已取消');
          try {
            chapter = await getReaderChapter(chapterBookId, item.id, item.title, signal);
            break;
          } catch (error) {
            if (signal.aborted) throw new Error('下载已取消');
            lastError = error;
            const classified = classifyDownloadError(error);
            if (!classified.retryable || retry >= CHAPTER_RETRY_DELAYS_MS.length) {
              throw new DownloadChapterError({
                chapterIndex: index,
                chapterTitle: item.title,
                kind: classified.kind,
                message: classified.message,
                retryable: classified.retryable,
                at: Date.now(),
              }, completedCount);
            }
            const retryText = `第 ${firstChapterNumber + index} 章暂未成功，正在重试（${retry + 1}/${CHAPTER_RETRY_DELAYS_MS.length}）：${item.title}`;
            onProgress(retryText);
            onProgressDetail?.({ completedCount, totalCount, currentIndex: index, message: retryText });
            await sleepWithAbort(CHAPTER_RETRY_DELAYS_MS[retry], signal);
          }
        }
        if (!chapter) throw lastError ?? new Error('章节获取失败');
        if (signal.aborted) throw new Error('下载已取消');
        writeText(handle, `${savedChapterMeta.length ? '\n\n' : ''}${chapterMarker(chapter.title)}${chapter.text}`);
        savedChapterMeta.push({
          id: item.id,
          title: item.title,
          order: firstChapterNumber + index - 1,
          sourceBookId: chapterBookId,
        });
        completedCount += 1;
        onProgressDetail?.({
          completedCount,
          totalCount,
          currentIndex: index,
          message: `已完成 ${completedCount}/${totalCount} 章：${item.title}`,
        });
      }
    } finally {
      handle.close();
    }
    if (signal.aborted) throw new Error('下载已取消');
    // A process can stop after promotion but before SQLite commits the book.
    // The durable task reuses this ID and rebuilds the file from cached chapters.
    if (stored.exists) stored.delete();
    temporary.moveSync(stored);
    savedFile = stored;

    const book: Book = {
      id, title, sourceTitle: title, uri: stored.uri, format: 'txt', createdAt: Date.now(),
      chapterCount: savedChapterMeta.length,
      officialBookId,
    };
    await persistBook(book, savedChapterMeta);
    savedToShelf = true;
    return { book };
  } catch (error) {
    if (!savedToShelf && savedFile?.exists) savedFile.delete();
    throw error;
  }
}

export type SavePartialDownloadOptions = {
  title: string;
  officialBookId: string;
  chapters: DownloadTaskChapter[];
  firstChapterNumber: number;
  localBookId: string;
  onProgress?: (progress: string) => void;
};

/** Saves the contiguous cached prefix of a paused download task to the shelf. */
export async function savePartialDownloadBook(
  options: SavePartialDownloadOptions,
): Promise<{ book: Book; savedCount: number }> {
  const { title, officialBookId, chapters, firstChapterNumber, localBookId, onProgress } = options;
  if (!/^[a-z0-9_-]{1,128}$/i.test(localBookId)) throw new Error('本地下载任务 ID 无效');
  const existingBooks = await loadBooks();
  const committed = existingBooks.find((book) => book.id === localBookId);
  if (committed) {
    if (committed.officialBookId !== officialBookId) throw new Error('下载任务与书架记录不匹配');
    return { book: committed, savedCount: committed.chapterCount };
  }
  const progress = await inspectDownloadTaskProgress({ officialBookId, chapters });
  const prefixItems: Array<{ item: DownloadTaskChapter; index: number }> = [];
  for (let index = 0; index < chapters.length; index += 1) {
    const item = chapters[index];
    if (item.skipped) continue;
    if (!progress.cachedIndices[index]) break;
    prefixItems.push({ item, index });
  }
  if (!prefixItems.length) {
    throw new Error('还没有可保存的已下载章节');
  }
  const directory = new Directory(Paths.document, 'books');
  directory.create({ idempotent: true, intermediates: true });
  const stored = new File(directory, `${localBookId}.txt`);
  const temporary = new File(`${stored.uri}.download-tmp`);
  let savedFile: File | undefined = temporary;
  let savedToShelf = false;
  try {
    temporary.create({ overwrite: true, intermediates: true });
    const handle = await openWriter(temporary, true);
    const savedChapterMeta: SavedTomatoChapter[] = [];
    try {
      writeText(handle, '=== TOMATO_BOOK_EXPORT_V1 ===\n\n');
      for (let i = 0; i < prefixItems.length; i += 1) {
        const { item, index } = prefixItems[i];
        const chapterBookId = item.sourceBookId || officialBookId;
        onProgress?.(`正在保存第 ${i + 1}/${prefixItems.length} 章：${item.title}`);
        const chapter = await getReaderChapter(chapterBookId, item.id, item.title);
        writeText(handle, `${savedChapterMeta.length ? '\n\n' : ''}${chapterMarker(chapter.title)}${chapter.text}`);
        savedChapterMeta.push({
          id: item.id,
          title: item.title,
          order: firstChapterNumber + index - 1,
          sourceBookId: chapterBookId,
        });
      }
    } finally {
      handle.close();
    }
    if (stored.exists) stored.delete();
    temporary.moveSync(stored);
    savedFile = stored;
    const book: Book = {
      id: localBookId,
      title,
      sourceTitle: title,
      uri: stored.uri,
      format: 'txt',
      createdAt: Date.now(),
      chapterCount: savedChapterMeta.length,
      officialBookId,
    };
    await persistBook(book, savedChapterMeta);
    savedToShelf = true;
    return { book, savedCount: savedChapterMeta.length };
  } catch (error) {
    if (!savedToShelf && savedFile?.exists) savedFile.delete();
    throw error;
  }
}

export type DownloadCacheTarget = { officialBookId: string; chapterIds: readonly string[] };

export async function discardTomatoDownloadFiles(
  localBookId: string,
  cacheTarget?: DownloadCacheTarget | readonly DownloadCacheTarget[],
): Promise<void> {
  if (!/^[a-z0-9_-]{1,128}$/i.test(localBookId)) throw new Error('本地下载任务 ID 无效');
  if ((await loadBooks()).some((book) => book.id === localBookId)) return;
  const directory = new Directory(Paths.document, 'books');
  const stored = new File(directory, `${localBookId}.txt`);
  const temporary = new File(`${stored.uri}.download-tmp`);
  if (temporary.exists) temporary.delete();
  if (stored.exists) stored.delete();
  const targets = !cacheTarget ? [] : Array.isArray(cacheTarget) ? cacheTarget : [cacheTarget];
  for (const target of targets) {
    if (target.chapterIds.length) {
      await deleteCachedChapters(target.officialBookId, target.chapterIds);
    }
  }
}

type UpdateJournal = { version: 2; beforeCount: number; afterCount: number; originalUri: string; stagedUri: string };

export async function appendTomatoChapters(
  book: Book,
  newChapters: RemoteChapter[],
  signal: AbortSignal,
  onProgress: (progress: string) => void,
  shouldPause: () => boolean = () => false,
): Promise<{ count: number; paused: boolean }> {
  if (book.format !== 'txt' || !book.officialBookId) throw new Error('这本书没有可更新的下载来源');
  if (!newChapters.length) return { count: 0, paused: false };
  if (signal.aborted) throw new Error('更新已取消');
  if (shouldPause()) return { count: 0, paused: true };
  const completedChapters: SavedTomatoChapter[] = [];
  const file = new File(book.uri);
  if (!file.exists) throw new Error('本地 TXT 文件不存在');
  if (!(await hasExportHeader(file))) throw new Error('文件格式不支持追加更新，原文件未修改');
  const original = new File(`${book.uri}.update-original`);
  const backup = new File(`${book.uri}.update-backup`);
  const staged = new File(`${book.uri}.update-stage`);
  const stagedUri = staged.uri;
  if (backup.exists || original.exists || staged.exists) throw new Error('上次更新尚待恢复，请重启应用后重试');

  staged.create({ intermediates: true });
  try {
    const originalChapterCount = await withBookFileRead(book.id, () => copyFile(file, staged));
    if (originalChapterCount !== book.chapterCount) throw new Error('原文件章节数量校验失败，未执行更新');
    const appendHandle = await openWriter(staged, true);
    try {
      for (let index = 0; index < newChapters.length; index += 1) {
        if (signal.aborted) throw new Error('更新已取消');
        if (shouldPause()) break;
        const chapterInfo = newChapters[index];
        onProgress(`正在获取新章节 ${index + 1}/${newChapters.length}：${chapterInfo.title}`);
        const chapter: Chapter = await getReaderChapter(book.officialBookId, chapterInfo.id, chapterInfo.title, signal);
        if (signal.aborted) throw new Error('更新已取消');
        writeText(appendHandle, `\n\n${chapterMarker(chapter.title)}${chapter.text}`);
        completedChapters.push({ id: chapterInfo.id, title: chapterInfo.title, order: Math.max(0, book.chapterCount) + index });
      }
    } finally {
      appendHandle.close();
    }
    const paused = completedChapters.length < newChapters.length && shouldPause();
    if (!completedChapters.length) {
      staged.delete();
      return { count: 0, paused };
    }
    if (signal.aborted) throw new Error('更新已取消');

    const beforeCount = book.chapterCount;
    const afterCount = beforeCount + completedChapters.length;
    await withBookFileCommit(book.id, async () => {
      const journal: UpdateJournal = { version: 2, beforeCount, afterCount, originalUri: original.uri, stagedUri: staged.uri };
      const journalTemp = new File(`${backup.uri}.tmp`);
      journalTemp.create({ overwrite: true });
      journalTemp.write(JSON.stringify(journal));
      journalTemp.moveSync(backup);
      file.moveSync(original);
      const target = new File(book.uri);
      staged.moveSync(target);
      try {
        await saveTomatoUpdate(book.id, afterCount, completedChapters);
      } catch (error) {
        if (target.exists) target.delete();
        original.moveSync(new File(book.uri));
        backup.delete();
        throw error;
      }
      try { original.delete(); backup.delete(); } catch { /* Startup recovery completes cleanup. */ }
    });
    return { count: completedChapters.length, paused };
  } catch (error) {
    try { await recoverTomatoUpdates([book]); } catch (recoveryError) {
      throw new Error(`${error instanceof Error ? error.message : String(error)}；更新恢复失败：${recoveryError instanceof Error ? recoveryError.message : String(recoveryError)}`);
    }
    try { const remainingStage = new File(stagedUri); if (remainingStage.exists) remainingStage.delete(); } catch { /* Preserve the original error. */ }
    throw error;
  }
}

/** SQLite's committed chapter count chooses the file to restore after interruption. */
export async function recoverTomatoUpdates(books: Book[]): Promise<void> {
  for (const book of books) {
    if (book.readingMode === 'online') continue;
    const backup = new File(`${book.uri}.update-backup`);
    const backupTemp = new File(`${backup.uri}.tmp`);
    const original = new File(`${book.uri}.update-original`);
    const staged = new File(`${book.uri}.update-stage`);
    if (!backup.exists) {
      if (original.exists) throw new Error(`《${book.title}》更新备份缺少恢复记录`);
      if (staged.exists) staged.delete();
      if (backupTemp.exists) backupTemp.delete();
      continue;
    }
    const record: unknown = JSON.parse(await backup.text());
    if (!record || typeof record !== 'object' || !('beforeCount' in record) || !('afterCount' in record)) {
      throw new Error(`《${book.title}》更新恢复记录无效`);
    }
    // Older versions stored both complete strings in the journal. Keep reading them for upgrade recovery.
    if ('original' in record && 'updated' in record
      && typeof record.original === 'string' && typeof record.updated === 'string') {
      const content = book.chapterCount === record.afterCount ? record.updated
        : book.chapterCount === record.beforeCount ? record.original : undefined;
      if (content === undefined) throw new Error(`《${book.title}》更新记录与书架不一致`);
      const file = new File(book.uri);
      if (!file.exists) file.create();
      file.write(content);
      backup.delete();
      continue;
    }
    if (!('version' in record) || record.version !== 2 || !('originalUri' in record) || !('stagedUri' in record)
      || typeof record.originalUri !== 'string' || typeof record.stagedUri !== 'string') {
      throw new Error(`《${book.title}》更新恢复记录无效`);
    }
    const beforeCount = record.beforeCount;
    const afterCount = record.afterCount;
    if (typeof beforeCount !== 'number' || typeof afterCount !== 'number'
      || !Number.isSafeInteger(beforeCount) || !Number.isSafeInteger(afterCount)
      || beforeCount < 0 || afterCount <= beforeCount
      || record.originalUri !== original.uri || record.stagedUri !== staged.uri) {
      throw new Error(`《${book.title}》更新恢复记录无效`);
    }
    if (book.chapterCount !== beforeCount && book.chapterCount !== afterCount) {
      throw new Error(`《${book.title}》更新记录与书架不一致`);
    }
    const file = new File(book.uri);
    if (book.chapterCount === beforeCount) {
      if (original.exists) {
        if (file.exists) file.delete();
        original.moveSync(new File(book.uri));
      } else if (!file.exists) throw new Error(`《${book.title}》原文件和更新备份都不存在`);
    } else if (!file.exists) {
      if (!staged.exists) throw new Error(`《${book.title}》更新文件和临时文件都不存在`);
      staged.moveSync(file);
    }
    const originalForCleanup = new File(`${book.uri}.update-original`);
    if (originalForCleanup.exists) originalForCleanup.delete();
    if (staged.exists) staged.delete();
    if (backupTemp.exists) backupTemp.delete();
    backup.delete();
  }
}

export function chaptersAfterSaved(directory: RemoteChapter[], savedIds: string[]): RemoteChapter[] {
  const saved = new Set(savedIds);
  const last = directory.reduce((found, chapter, index) => saved.has(chapter.id) ? index : found, -1);
  if (last < 0) throw new Error('已下载章节不在当前目录中，无法安全更新');
  // Range downloads deliberately omit preceding chapters. Appending those would reorder the book.
  return directory.slice(last + 1).filter((chapter) => !saved.has(chapter.id));
}
