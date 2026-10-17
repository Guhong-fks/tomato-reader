import { getBookCatalog, getReaderChapter, type RemoteBook, type RemoteChapter } from './tomatoApi';
import type { BookReaderSession } from './bookReader';
import { loadProgress, type Book } from './libraryRepository';

type LoadRemoteChapter = typeof getReaderChapter;

/** Re-enter directly from the shelf; never pass a catalog URL to the file reader. */
export async function openOnlineShelfBook(book: Book, signal: AbortSignal) {
  if (book.readingMode !== 'online' || !book.officialBookId?.startsWith('web~')) throw new Error('在线书籍来源无效');
  if (signal.aborted) throw new Error('阅读已取消');
  const catalog = await getBookCatalog(book.officialBookId, signal);
  const reader = createOnlineReaderSession({ id: book.officialBookId, title: book.title }, catalog.chapters, signal);
  const progress = await loadProgress(book.id);
  const chapterIndex = Math.max(0, Math.min(reader.chapters.length - 1, progress.chapterIndex));
  const initialChapter = await reader.loadChapter(chapterIndex);
  if (signal.aborted) throw new Error('阅读已取消');
  return { reader, initialChapter,
    initialProgress: { chapterIndex, scrollY: chapterIndex === progress.chapterIndex ? progress.scrollY : 0, textOffset: 0 } };
}

/** Adapts an identified online catalog to the reader UI's existing chapter session. */
export function createOnlineReaderSession(
  book: Pick<RemoteBook, 'id' | 'title'>,
  chapters: RemoteChapter[],
  signal: AbortSignal,
  loadChapter: LoadRemoteChapter = getReaderChapter,
): BookReaderSession {
  if (!chapters.length) throw new Error('目录中没有可阅读的章节');
  return {
    title: book.title,
    chapters: chapters.map((chapter) => ({ title: chapter.title })),
    loadChapter: async (index) => {
      const chapter = chapters[index];
      if (!chapter) throw new Error('章节索引无效');
      const content = await loadChapter(book.id, chapter.id, chapter.title, signal);
      if (!content.text.trim()) throw new Error('章节正文为空');
      return { title: content.title || chapter.title, text: content.text };
    },
  };
}
