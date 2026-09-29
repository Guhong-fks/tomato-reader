import { Directory, File, Paths } from 'expo-file-system';

import { importBookContent, type Chapter } from './epub';
import { createLocalId } from './id';
import { persistBook, type Book } from './libraryRepository';
import { getReaderChapter, type RemoteChapter } from './tomatoApi';

type DownloadTomatoBookOptions = {
  title: string;
  chapters: RemoteChapter[];
  firstChapterNumber: number;
  signal: AbortSignal;
  onProgress: (progress: string) => void;
};

export async function downloadTomatoBook(options: DownloadTomatoBookOptions): Promise<{ book: Book; chapters: Chapter[] }> {
  const { title, chapters: selectedChapters, firstChapterNumber, signal, onProgress } = options;
  let savedFile: File | undefined;
  let savedToShelf = false;

  try {
    const decoded: Chapter[] = [];
    for (let index = 0; index < selectedChapters.length; index += 1) {
      if (signal.aborted) throw new Error('下载已取消');
      const item = selectedChapters[index];
      onProgress(`正在解码第 ${firstChapterNumber + index} 章（${index + 1}/${selectedChapters.length}）：${item.title}`);
      decoded.push(await getReaderChapter(item.id, item.title, signal));
    }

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
    };
    await persistBook(book);
    savedToShelf = true;
    return { book, chapters: parsed.chapters };
  } catch (error) {
    if (!savedToShelf && savedFile?.exists) savedFile.delete();
    throw error;
  }
}
