import React from 'react';
import { beforeEach, describe, expect, jest, test } from '@jest/globals';
import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';

import PdfReaderScreen from '../../src/PdfReaderScreen';
import ShelfScreen from '../../src/ShelfScreen';
import { invalidatePdfSession, renderPdfPage } from '../../modules/pdf-renderer';
import { loadPdfProgress, persistPdfProgress, type Book } from '../../src/libraryRepository';

const mockCachedFiles = new Map<string, { uri: string; exists: boolean; size: number; delete: jest.Mock }>();

jest.mock('expo-file-system', () => {
  class MockFile {
    uri: string;
    name: string;
    size = 1024;
    lastModified = 1000;
    constructor(...parts: Array<string | { uri?: string }>) {
      const joined = parts
        .map((part) => (typeof part === 'string' ? part : part.uri ?? ''))
        .join('/');
      this.uri = joined.startsWith('file://') ? joined : `file:///${joined}`;
      this.name = joined.split('/').pop() ?? '';
    }
    get exists(): boolean {
      if (this.uri.endsWith('.pdf')) return true;
      return mockCachedFiles.get(this.uri)?.exists ?? false;
    }
    delete() {
      mockCachedFiles.delete(this.uri);
    }
  }
  class MockDirectory {
    uri: string;
    name: string;
    exists = true;
    constructor(...parts: Array<string | { uri?: string }>) {
      const joined = parts
        .map((part) => (typeof part === 'string' ? part : part.uri ?? ''))
        .join('/');
      this.uri = joined.startsWith('file://') ? joined : `file:///${joined}`;
      this.name = joined.split('/').pop() ?? '';
    }
    create() {}
    delete() {}
    list() {
      return [];
    }
  }
  return {
    File: MockFile,
    Directory: MockDirectory,
    Paths: { cache: new MockDirectory('cache'), document: new MockDirectory('document') },
  };
});

jest.mock('../../modules/pdf-renderer', () => ({
  renderPdfPage: jest.fn(),
  invalidatePdfSession: jest.fn(),
}));

jest.mock('../../src/libraryRepository', () => ({
  loadPdfProgress: jest.fn(async () => ({ pageIndex: 0, pageCount: 5 })),
  persistPdfProgress: jest.fn(async () => {}),
}));

const pdfBook: Book = {
  id: 'pdf-book-1',
  title: '测试扫描版教材',
  uri: 'file:///document/books/pdf-book-1.pdf',
  format: 'pdf',
  createdAt: 1000,
  chapterCount: 5,
  fileHash: '1024:abcd1234:0000000000000001',
};

describe('PDF Shelf & Reader', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockCachedFiles.clear();
    jest.mocked(loadPdfProgress).mockResolvedValue({ pageIndex: 0, pageCount: 5 });
    jest.mocked(renderPdfPage).mockImplementation(async (_sid, _uri, pageIndex: number, targetWidthPx: number, outUri: string) => ({
      uri: `${outUri}?w=${targetWidthPx}`,
      pageCount: 5,
      width: targetWidthPx,
      height: Math.round(targetWidthPx * 1.4),
      pageWidth: 600,
      pageHeight: 840,
    }));
  });

  test('ShelfScreen renders PDF badge and page count', async () => {
    await render(
      <ShelfScreen
        visible
        books={[pdfBook]}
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

    expect(screen.getByText('PDF')).toBeTruthy();
    expect(screen.getByText('5 页')).toBeTruthy();
    expect(screen.getByLabelText('打开《测试扫描版教材》，5页')).toBeTruthy();
  });

  test('PdfReaderScreen renders page, saves progress, zooms at higher resolution, and jumps via directory', async () => {
    await render(
      <PdfReaderScreen
        book={pdfBook}
        initialPageIndex={0}
        pageCount={5}
        darkMode={false}
        onClose={jest.fn()}
        onError={jest.fn()}
      />,
    );

    await waitFor(() => {
      expect(renderPdfPage).toHaveBeenCalledWith(
        'pdf-book-1',
        pdfBook.uri,
        0,
        expect.any(Number),
        expect.stringContaining('p0_w'),
        expect.any(String),
      );
    });
    expect(persistPdfProgress).toHaveBeenCalledWith('pdf-book-1', { pageIndex: 0, pageCount: 5 });

    // Open chrome overlay
    await fireEvent.press(screen.getByLabelText('第 1 页，共 5 页'));
    expect(await screen.findByText('第 1 / 5 页')).toBeTruthy();

    // Zoom in -> triggers higher-res render
    const initialCalls = jest.mocked(renderPdfPage).mock.calls.length;
    await fireEvent.press(screen.getByLabelText('放大页面'));
    await waitFor(() => {
      expect(jest.mocked(renderPdfPage).mock.calls.length).toBeGreaterThan(initialCalls);
    });

    // Open page directory and jump to page 4
    await fireEvent.press(screen.getByText('第 1 / 5 页'));
    expect(await screen.findByText('页码目录（共 5 页）')).toBeTruthy();
    await fireEvent.changeText(screen.getByLabelText('输入跳转页码'), '4');
    await fireEvent.press(screen.getByText('跳转'));

    await waitFor(() => {
      expect(invalidatePdfSession).toHaveBeenCalledWith('pdf-book-1');
      expect(persistPdfProgress).toHaveBeenCalledWith('pdf-book-1', { pageIndex: 3, pageCount: 5 });
    });
  });

  test('PdfReaderScreen isolates single-page render failure and supports retry', async () => {
    let failFirst = true;
    jest.mocked(renderPdfPage).mockImplementation(async (_sid, _uri, pageIndex: number, targetWidthPx: number, outUri: string) => {
      if (pageIndex === 0 && failFirst) {
        failFirst = false;
        throw new Error('单页解码异常');
      }
      return {
        uri: outUri,
        pageCount: 5,
        width: targetWidthPx,
        height: Math.round(targetWidthPx * 1.4),
        pageWidth: 600,
        pageHeight: 840,
      };
    });

    await render(
      <PdfReaderScreen
        book={pdfBook}
        initialPageIndex={0}
        pageCount={5}
        darkMode={false}
        onClose={jest.fn()}
        onError={jest.fn()}
      />,
    );

    expect(await screen.findByText('第 1 页渲染失败')).toBeTruthy();
    expect(screen.getByText('单页解码异常')).toBeTruthy();

    await fireEvent.press(screen.getByText('重试本页'));
    await waitFor(() => {
      expect(screen.queryByText('第 1 页渲染失败')).toBeNull();
    });
  });
});
