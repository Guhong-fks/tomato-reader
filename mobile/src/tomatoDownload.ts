import { Directory, File, Paths } from 'expo-file-system';
import { strFromU8, strToU8 } from 'fflate';

import { importBookContent, type Chapter } from './epub';
import { createLocalId } from './id';
import { loadBooks, persistBook, saveTomatoUpdate, type Book, type SavedTomatoChapter } from './libraryRepository';
import { getReaderChapter, type RemoteChapter } from './tomatoApi';

type DownloadTomatoBookOptions = {
  title: string;
  officialBookId: string;
  chapters: RemoteChapter[];
  firstChapterNumber: number;
  signal: AbortSignal;
  onProgress: (progress: string) => void;
};

export async function downloadTomatoBook(options: DownloadTomatoBookOptions): Promise<{ book: Book; chapters: Chapter[] }> {
  const { title, officialBookId, chapters: selectedChapters, firstChapterNumber, signal, onProgress } = options;
  let savedFile: File | undefined;
  let savedToShelf = false;

  try {
    if (selectedChapters.some((chapter) => chapter.accessible === false)) {
      throw new Error('所选范围包含需要登录或购买的章节，请调整范围或更换书源');
    }
    if ((await loadBooks()).some((book) => book.officialBookId === officialBookId)) {
      throw new Error('这本小说已在书架中，请使用书架上的“更新”继续下载');
    }
    const decoded: Chapter[] = [];
    for (let index = 0; index < selectedChapters.length; index += 1) {
      if (signal.aborted) throw new Error('下载已取消');
      const item = selectedChapters[index];
      onProgress(`下载器正在获取第 ${firstChapterNumber + index} 章（${index + 1}/${selectedChapters.length}）：${item.title}`);
      decoded.push(await getReaderChapter(officialBookId, item.id, item.title, signal));
    }

    if (signal.aborted) throw new Error('下载已取消');

    const content = `=== TOMATO_BOOK_EXPORT_V1 ===\n\n${decoded.map(({ title: chapterTitle, text }) =>
      `=== TOMATO_CHAPTER: ${chapterTitle.replace(/[\r\n]+/g, ' ').trim()} ===\n\n${text}`,
    ).join('\n\n')}`;
    const id = createLocalId();
    const directory = new Directory(Paths.document, 'books');
    directory.create({ idempotent: true, intermediates: true });
    const stored = new File(directory, `${id}.txt`);
    savedFile = stored;
    stored.create({ intermediates: true });
    stored.write(content);

    const parsed = importBookContent(await stored.bytes(), 'txt', `${title}.txt`);
    if (parsed.chapters.length !== decoded.length) throw new Error('保存后的章节校验失败');
    const book: Book = {
      id, title, uri: stored.uri, format: 'txt', createdAt: Date.now(),
      chapterCount: parsed.chapters.length,
      officialBookId,
    };
    await persistBook(book, selectedChapters.map((chapter, index) => ({
      id: chapter.id, title: chapter.title, order: firstChapterNumber + index - 1,
    })));
    savedToShelf = true;
    return { book, chapters: parsed.chapters };
  } catch (error) {
    if (!savedToShelf && savedFile?.exists) savedFile.delete();
    throw error;
  }
}

export async function appendTomatoChapters(
  book: Book,
  newChapters: RemoteChapter[],
  signal: AbortSignal,
  onProgress: (progress: string) => void,
  shouldPause: () => boolean = () => false,
): Promise<{ count: number; paused: boolean }> {
  if (book.format !== 'txt' || !book.officialBookId) throw new Error('这本书没有可更新的下载来源');
  if (!newChapters.length) return { count: 0, paused: false };
  const decoded: Chapter[] = [];
  for (let index = 0; index < newChapters.length; index += 1) {
    if (signal.aborted) throw new Error('更新已取消');
    if (shouldPause()) break;
    const chapter = newChapters[index];
    onProgress(`正在获取新章节 ${index + 1}/${newChapters.length}：${chapter.title}`);
    decoded.push(await getReaderChapter(book.officialBookId, chapter.id, chapter.title, signal));
  }
  const completedChapters = newChapters.slice(0, decoded.length);
  const paused = decoded.length < newChapters.length && shouldPause();
  if (!decoded.length) return { count: 0, paused };

  const file = new File(book.uri);
  if (!file.exists) throw new Error('本地 TXT 文件不存在');
  const original = strFromU8(await file.bytes()).replace(/^\uFEFF/, '');
  const exportHeader = '=== TOMATO_BOOK_EXPORT_V1 ===';
  if (!original.trimStart().startsWith(exportHeader)) throw new Error('文件格式不支持追加更新，原文件未修改');
  const suffix = decoded.map(({ title, text }) =>
    `=== TOMATO_CHAPTER: ${title.replace(/[\r\n]+/g, ' ').trim()} ===\n\n${text}`,
  ).join('\n\n');
  const updated = `${original.trimEnd()}\n\n${suffix}\n`;
  const parsed = importBookContent(strToU8(updated), 'txt', `${book.title}.txt`);
  if (parsed.chapters.length !== book.chapterCount + decoded.length) {
    throw new Error('追加章节校验失败，原文件未修改');
  }

  if (signal.aborted) throw new Error('更新已取消');
  const chapterOrderStart = Math.max(0, book.chapterCount);
  const sourceChapters: SavedTomatoChapter[] = completedChapters.map((chapter, index) => ({
    id: chapter.id, title: chapter.title, order: chapterOrderStart + index,
  }));
  const backup = new File(`${book.uri}.update-backup`);
  if (backup.exists) throw new Error('上次更新尚待恢复，请重启应用后重试');
  const temporaryBackup = new File(`${backup.uri}.tmp`);
  temporaryBackup.create({ overwrite: true });
  temporaryBackup.write(JSON.stringify({ original, updated, beforeCount: book.chapterCount, afterCount: parsed.chapters.length }));
  temporaryBackup.moveSync(backup);
  try {
    file.write(updated);
    await saveTomatoUpdate(book.id, parsed.chapters.length, sourceChapters);
  } catch (error) {
    // Keep the recovery record if restoring the original file itself fails.
    file.write(original);
    backup.delete();
    throw error;
  }
  try { backup.delete(); } catch { /* Recover the committed version on next startup. */ }
  return { count: decoded.length, paused };
}

/** SQLite's committed chapter count chooses the file to restore after interruption. */
export async function recoverTomatoUpdates(books: Book[]): Promise<void> {
  for (const book of books) {
    const backup = new File(`${book.uri}.update-backup`);
    if (!backup.exists) continue;
    const record: unknown = JSON.parse(await backup.text());
    if (!record || typeof record !== 'object' || !('original' in record) || !('updated' in record)
      || !('beforeCount' in record) || !('afterCount' in record)
      || typeof record.original !== 'string' || typeof record.updated !== 'string') {
      throw new Error(`《${book.title}》更新恢复记录无效`);
    }
    const content = book.chapterCount === record.afterCount ? record.updated
      : book.chapterCount === record.beforeCount ? record.original : undefined;
    if (content === undefined) throw new Error(`《${book.title}》更新记录与书架不一致`);
    const file = new File(book.uri);
    if (!file.exists) file.create();
    file.write(content);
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
