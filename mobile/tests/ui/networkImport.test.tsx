import React from 'react';
import type { ComponentProps } from 'react';
import { afterEach, expect, jest, test } from '@jest/globals';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react-native';

import NetworkImportScreen from '../../src/NetworkImportScreen';
import { searchBooks } from '../../src/tomatoApi';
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
