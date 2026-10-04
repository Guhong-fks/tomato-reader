import { getReaderChapter, type RemoteBook, type RemoteChapter } from './tomatoApi';
import type { BookReaderSession } from './bookReader';

type LoadRemoteChapter = typeof getReaderChapter;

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
