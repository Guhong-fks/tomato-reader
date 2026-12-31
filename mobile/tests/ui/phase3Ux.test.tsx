import React from 'react';
import { beforeEach, describe, expect, jest, test } from '@jest/globals';
import { fireEvent, render, screen } from '@testing-library/react-native';

import ShelfScreen, { pickCoverPalette } from '../../src/ShelfScreen';
import NetworkImportScreen from '../../src/NetworkImportScreen';
import {
  clearSearchHistory,
  loadProgress,
  loadSearchHistory,
  saveSearchHistoryTerm,
  type Book,
} from '../../src/libraryRepository';
import { searchBooks } from '../../src/tomatoApi';

jest.mock('../../src/libraryRepository', () => ({
  loadProgress: jest.fn(),
  loadSearchHistory: jest.fn(),
  saveSearchHistoryTerm: jest.fn(),
  clearSearchHistory: jest.fn(),
  loadWebBookmarks: jest.fn(async () => []),
  saveWebBookmark: jest.fn(async () => []),
  deleteWebBookmark: jest.fn(async () => []),
}));

jest.mock('../../src/tomatoApi', () => ({
  getBookCatalog: jest.fn(),
  getReaderChapter: jest.fn(),
  resolveBookLink: jest.fn(),
  searchBooks: jest.fn(),
}));

jest.mock('../../src/WebNovelBrowser', () => {
  const ReactActual = require('react');
  return {
    __esModule: true,
    default: () => ReactActual.createElement(ReactActual.Fragment),
  };
});

describe('Phase 3 UX improvements', () => {
  beforeEach(() => {
    jest.resetAllMocks();
    jest.mocked(loadProgress).mockResolvedValue({ chapterIndex: 0, scrollY: 0, textOffset: 0 });
    jest.mocked(loadSearchHistory).mockResolvedValue(['红树林', '黄金时代']);
    jest.mocked(saveSearchHistoryTerm).mockResolvedValue(['红树林', '黄金时代']);
    jest.mocked(clearSearchHistory).mockResolvedValue(undefined);
    jest.mocked(searchBooks).mockResolvedValue([]);
  });

  test('ShelfScreen renders extracted cover image and deterministic colored text covers', async () => {
    expect(pickCoverPalette('红树林')).toEqual(pickCoverPalette('红树林'));

    const coverBook: Book = {
      id: 'epub-1',
      title: '红树林',
      uri: 'file:///hongshulin.epub',
      format: 'epub',
      createdAt: 100,
      chapterCount: 20,
      coverUri: 'file:///books/covers/epub-1.jpg',
    };
    const plainBook: Book = {
      id: 'txt-1',
      title: '长安十二时辰',
      uri: 'file:///changan.txt',
      format: 'txt',
      createdAt: 90,
      chapterCount: 50,
    };

    await render(
      <ShelfScreen
        visible
        books={[coverBook, plainBook]}
        busy={false}
        error=""
        bookUpdateProgress=""
        downloadTasks={[]}
        downloadProgress={{}}
        deletingBookId=""
        updatingBookId=""
        updatePausePending={false}
        isTaskActive={() => false}
        onOpenImport={jest.fn()}
        onOpenUpdates={jest.fn()}
        onOpenBook={jest.fn()}
        onPauseBookUpdate={jest.fn()}
        onCheckBookUpdates={jest.fn()}
        onDeleteBook={jest.fn()}
        onRenameBook={jest.fn(async () => {})}
        onPauseDownloadTask={jest.fn(async () => {})}
        onResumeDownloadTask={jest.fn(async () => {})}
        onDiscardDownloadTask={jest.fn(async () => {})}
        onSavePartialDownloadTask={jest.fn(async () => true)}
        onSkipFailedChapter={jest.fn(async () => {})}
        onSwitchTaskSource={jest.fn(async () => true)}
      />,
    );

    const coverImg = screen.getByLabelText('《红树林》封面');
    expect(coverImg.props.source).toEqual({ uri: 'file:///books/covers/epub-1.jpg' });
    // Triggering image error falls back gracefully to text cover
    await fireEvent(coverImg, 'error');
    expect(screen.queryByLabelText('《红树林》封面')).toBeNull();
  });

  test('NetworkImportScreen shows persisted search history chips and allows clearing them', async () => {
    await render(
      <NetworkImportScreen
        visible
        books={[]}
        updatingBook={false}
        downloadTasks={[]}
        downloadProgress={{}}
        networkError=""
        downloadResetKey={0}
        isTaskActive={() => false}
        onPauseDownloadTask={jest.fn(async () => {})}
        onResumeDownloadTask={jest.fn(async () => {})}
        onEnqueueDownloadTask={jest.fn(async () => true)}
        onClose={jest.fn()}
        onOpenOnlineReader={jest.fn()}
      />,
    );

    const chip = await screen.findByRole('button', { name: '搜索历史 红树林' });
    expect(chip).toBeTruthy();

    await fireEvent.press(screen.getByRole('button', { name: '清空搜索历史' }));
    expect(clearSearchHistory).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('button', { name: '搜索历史 红树林' })).toBeNull();
  });
});
