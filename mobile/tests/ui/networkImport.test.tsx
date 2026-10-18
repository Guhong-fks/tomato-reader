import React from 'react';
import type { ComponentProps } from 'react';
import { afterEach, expect, jest, test } from '@jest/globals';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react-native';

import NetworkImportScreen from '../../src/NetworkImportScreen';
import { loadProgress } from '../../src/libraryRepository';
import { getBookCatalog, getReaderChapter, searchBooks } from '../../src/tomatoApi';
import type { RemoteBook } from '../../src/tomatoApi';

jest.mock('../../src/libraryRepository', () => ({ loadProgress: jest.fn() }));
jest.mock('../../src/tomatoApi', () => ({
  getBookCatalog: jest.fn(),
  getReaderChapter: jest.fn(),
  resolveBookLink: jest.fn(),
  searchBooks: jest.fn(),
}));
jest.mock('../../src/WebNovelBrowser', () => ({ __esModule: true, default: () => null }));

type ScreenProps = ComponentProps<typeof NetworkImportScreen>;

function screenProps(overrides: Partial<ScreenProps> = {}): ScreenProps {
  return {
    visible: true,
    books: [],
    updatingBook: false,
    downloadTasks: [],
    downloadProgress: {},
    networkError: '',
    downloadResetKey: 0,
    isTaskActive: () => false,
    onPauseDownloadTask: jest.fn(async () => {}),
    onResumeDownloadTask: jest.fn(async () => {}),
    onEnqueueDownloadTask: jest.fn(async () => true),
    onClose: jest.fn(),
    onOpenOnlineReader: jest.fn(),
    ...overrides,
  };
}

afterEach(() => {
  jest.clearAllMocks();
});

test('search form and source results share one scrollable list without a source filter bar', async () => {
  const source: RemoteBook = {
    id: 'alpha~test-book',
    title: '测试书',
    author: '测试作者',
    description: '',
    coverUrl: '',
    sourceId: 'alpha',
    sourceName: '测试书源',
  };
  jest.mocked(searchBooks).mockImplementation(async (_keyword, _source, _warning, _signal, onUpdate) => {
    onUpdate?.([source], [{ id: 'alpha', name: '测试书源', state: 'success', count: 1 }]);
    return [source];
  });

  await render(<NetworkImportScreen {...screenProps()} />);
  expect(screen.queryAllByText('聚合找书')).toHaveLength(0);
  const list = screen.getByTestId('network-import-results-list');

  await fireEvent.changeText(within(list).getByLabelText('书名作者或目录链接'), '测试书');
  await fireEvent.press(within(list).getByText('搜索'));
  await waitFor(() => expect(within(list).getByText('测试书源　›')).toBeTruthy());

  expect(searchBooks).toHaveBeenCalledTimes(1);
  expect(jest.mocked(searchBooks).mock.calls[0]?.[1]).toBeUndefined();
  expect(within(list).getByText('测试书')).toBeTruthy();
});

test('a web chapter opens online reading at that chapter from the unified book list', async () => {
  const book: RemoteBook = {
    id: 'web~dGVzdA',
    title: '网页测试书',
    author: '网页作者',
    description: '',
    coverUrl: '',
    sourceId: 'web',
    sourceName: '测试网页源',
    resourceUrl: 'https://example.org/book',
  };
  const chapters = [
    { id: 'web-chapter-1', title: '第一章' },
    { id: 'web-chapter-2', title: '第二章' },
  ];
  jest.mocked(searchBooks).mockImplementation(async (_keyword, _source, _warning, _signal, onUpdate) => {
    onUpdate?.([book], [{ id: 'web', name: '测试网页源', state: 'success', count: 1 }]);
    return [book];
  });
  jest.mocked(getBookCatalog).mockResolvedValue({
    title: book.title,
    author: book.author,
    sourceId: 'web',
    sourceName: book.sourceName,
    chapters,
  });
  jest.mocked(getReaderChapter).mockImplementation(async (_bookId, _chapterId, fallbackTitle) => ({
    title: fallbackTitle,
    text: `${fallbackTitle} 正文内容`,
  }));
  jest.mocked(loadProgress).mockResolvedValue({ chapterIndex: 0, scrollY: 480, textOffset: 0 });
  const openedRequests: Parameters<ScreenProps['onOpenOnlineReader']>[0][] = [];
  const onOpenOnlineReader: ScreenProps['onOpenOnlineReader'] = (request) => { openedRequests.push(request); };

  await render(<NetworkImportScreen {...screenProps({ onOpenOnlineReader })} />);
  const searchList = screen.getByTestId('network-import-results-list');
  await fireEvent.changeText(within(searchList).getByLabelText('书名作者或目录链接'), '网页测试书');
  await fireEvent.press(within(searchList).getByText('搜索'));
  await waitFor(() => expect(within(searchList).getByText('测试网页源　›')).toBeTruthy());
  await fireEvent.press(screen.getByLabelText('测试网页源 未试读 · 点击检查'));

  await waitFor(() => expect(screen.getByText('2 个章节')).toBeTruthy());
  expect(screen.queryByText('进入在线阅读')).toBeNull();
  expect(screen.queryAllByText(/试读第 1 章/)).toHaveLength(0);
  const bookList = screen.getByTestId('network-import-book-list');
  expect(within(bookList).getByText('网页作者')).toBeTruthy();
  expect(within(bookList).getByText('下载全部目录章节 · 2 章')).toBeTruthy();
  await fireEvent.press(within(bookList).getByRole('button', { name: '在线阅读 第二章' }));

  await waitFor(() => expect(openedRequests).toHaveLength(1));
  const request = openedRequests[0];
  expect(request?.initialProgress).toEqual({ chapterIndex: 1, scrollY: 0, textOffset: 0 });
  expect(request?.initialChapter).toEqual({ title: '第二章', text: '第二章 正文内容' });
});

test('a native-source chapter opens online reading from the download-range page', async () => {
  const book: RemoteBook = {
    id: 'alpha~test-book',
    title: '本地书源测试书',
    author: '测试作者',
    description: '',
    coverUrl: '',
    sourceId: 'alpha',
    sourceName: '测试书源',
  };
  const chapters = [
    { id: 'alpha~chapter-1', title: '第一章' },
    { id: 'alpha~chapter-2', title: '第二章' },
  ];
  jest.mocked(searchBooks).mockImplementation(async (_keyword, _source, _warning, _signal, onUpdate) => {
    onUpdate?.([book], [{ id: 'alpha', name: '测试书源', state: 'success', count: 1 }]);
    return [book];
  });
  jest.mocked(getBookCatalog).mockResolvedValue({
    title: book.title,
    author: book.author,
    sourceId: 'alpha',
    sourceName: book.sourceName,
    chapters,
  });
  jest.mocked(getReaderChapter).mockImplementation(async (_bookId, _chapterId, fallbackTitle) => ({
    title: fallbackTitle,
    text: `${fallbackTitle} 正文内容`,
  }));
  jest.mocked(loadProgress).mockResolvedValue({ chapterIndex: 0, scrollY: 480, textOffset: 0 });
  const openedRequests: Parameters<ScreenProps['onOpenOnlineReader']>[0][] = [];
  const onOpenOnlineReader: ScreenProps['onOpenOnlineReader'] = (request) => { openedRequests.push(request); };

  await render(<NetworkImportScreen {...screenProps({ onOpenOnlineReader })} />);
  const searchList = screen.getByTestId('network-import-results-list');
  await fireEvent.changeText(within(searchList).getByLabelText('书名作者或目录链接'), '本地书源测试书');
  await fireEvent.press(within(searchList).getByText('搜索'));
  await waitFor(() => expect(within(searchList).getByText('测试书源　›')).toBeTruthy());
  await fireEvent.press(screen.getByLabelText('测试书源 未试读 · 点击检查'));
  await waitFor(() => expect(screen.getByText('2 个章节')).toBeTruthy());

  const bookList = screen.getByTestId('network-import-book-list');
  await fireEvent.press(within(bookList).getByRole('button', { name: '在线阅读 第二章' }));

  await waitFor(() => expect(openedRequests).toHaveLength(1));
  expect(openedRequests[0]?.initialProgress).toEqual({ chapterIndex: 1, scrollY: 0, textOffset: 0 });
  expect(openedRequests[0]?.initialChapter).toEqual({ title: '第二章', text: '第二章 正文内容' });
});
