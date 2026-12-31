import React from 'react';
import { describe, expect, jest, test } from '@jest/globals';
import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';

jest.mock('../../src/libraryRepository', () => ({
  defaultReaderPreferences: {
    fontSize: 18,
    lineSpacing: 1.85,
    darkMode: false,
    theme: 'paper',
    paragraphSpacing: 'standard',
    horizontalPadding: 24,
    pageTurnMode: 'scroll',
    keepAwake: false,
    customBrightness: null,
  },
  loadBookmarks: jest.fn(async () => []),
  saveBookmark: jest.fn(async () => {}),
  deleteBookmark: jest.fn(async () => {}),
  persistProgress: jest.fn(async () => {}),
  persistReaderPreferences: jest.fn(async () => {}),
}));

import ShelfScreen from '../../src/ShelfScreen';
import ReaderScreen from '../../src/ReaderScreen';
import type { Book, ReaderPreferences } from '../../src/libraryRepository';
import type { BookReaderSession } from '../../src/bookReader';

const defaultPreferences: ReaderPreferences = {
  fontSize: 18,
  lineSpacing: 1.85,
  darkMode: false,
  theme: 'paper',
  paragraphSpacing: 'standard',
  horizontalPadding: 24,
  pageTurnMode: 'scroll',
  keepAwake: false,
  customBrightness: null,
};

function makeBook(overrides: Partial<Book> = {}): Book {
  return {
    id: 'book-updating',
    title: '连载测试书',
    uri: 'file:///books/book-updating.txt',
    format: 'txt',
    createdAt: 1000,
    chapterCount: 2,
    officialBookId: 'web~book-1',
    ...overrides,
  };
}

describe('Reading a book while it is updating', () => {
  test('ShelfScreen allows opening a book card even while it is actively updating', async () => {
    const book = makeBook();
    const onOpenBook = jest.fn();
    const onPauseBookUpdate = jest.fn();

    await render(
      <ShelfScreen
        visible
        books={[book]}
        busy={false}
        error=""
        bookUpdateProgress="正在获取新章节 1/5：第三章"
        downloadTasks={[]}
        downloadProgress={{}}
        deletingBookId=""
        updatingBookId={book.id}
        updatePausePending={false}
        isTaskActive={() => false}
        onOpenImport={jest.fn()}
        onOpenUpdates={jest.fn()}
        onOpenBook={onOpenBook}
        onPauseBookUpdate={onPauseBookUpdate}
        onCheckBookUpdates={jest.fn()}
        onDeleteBook={jest.fn()}
        onRenameBook={jest.fn(async () => {})}
        onPauseDownloadTask={jest.fn(async () => {})}
        onResumeDownloadTask={jest.fn(async () => {})}
        onDiscardDownloadTask={jest.fn(async () => {})}
        onSavePartialDownloadTask={jest.fn(async () => false)}
        onSkipFailedChapter={jest.fn(async () => {})}
        onSwitchTaskSource={jest.fn(async () => false)}
      />,
    );

    await fireEvent.press(screen.getByLabelText('打开《连载测试书》，2章'));
    expect(onOpenBook).toHaveBeenCalledTimes(1);
    expect(onOpenBook).toHaveBeenCalledWith(book);

    await fireEvent.press(screen.getByLabelText('暂停《连载测试书》更新'));
    expect(onPauseBookUpdate).toHaveBeenCalledWith(book.id);
  });

  test('ReaderScreen shows update status/notice and refreshes chapters live when reader updates', async () => {
    const book = makeBook({ chapterCount: 2 });
    const initialReader: BookReaderSession = {
      title: book.title,
      chapters: [{ title: '第一章' }, { title: '第二章' }],
      loadChapter: jest.fn(async (index: number) => ({
        title: `第${index + 1}章`,
        text: `正文 ${index + 1}`,
      })),
    };
    const refreshedReader: BookReaderSession = {
      title: book.title,
      chapters: [{ title: '第一章' }, { title: '第二章' }, { title: '第三章' }, { title: '第四章' }],
      loadChapter: jest.fn(async (index: number) => ({
        title: `第${index + 1}章`,
        text: `新正文 ${index + 1}`,
      })),
    };

    const view = await render(
      <ReaderScreen
        book={book}
        reader={initialReader}
        initialProgress={{ chapterIndex: 0, scrollY: 0 }}
        initialChapter={{ title: '第一章', text: '正文 1' }}
        initialPreferences={defaultPreferences}
        updateStatusText="正在获取新章节 1/2：第三章"
        onPauseUpdate={jest.fn()}
        error=""
        onClose={jest.fn()}
        onError={jest.fn()}
        onPreferencesChange={jest.fn()}
      />,
    );

    expect(screen.getByText('第一章 · 更新中')).toBeTruthy();

    await view.rerender(
      <ReaderScreen
        book={{ ...book, chapterCount: 4 }}
        reader={refreshedReader}
        initialProgress={{ chapterIndex: 0, scrollY: 0 }}
        initialChapter={{ title: '第一章', text: '正文 1' }}
        initialPreferences={defaultPreferences}
        updateNotice="已追加 2 个新章节，目录已更新"
        error=""
        onClose={jest.fn()}
        onError={jest.fn()}
        onPreferencesChange={jest.fn()}
      />,
    );

    await waitFor(() => {
      expect(screen.getByText('已追加 2 个新章节，目录已更新')).toBeTruthy();
      expect(screen.getAllByText('第一章').length).toBeGreaterThan(0);
    });
  });
});
