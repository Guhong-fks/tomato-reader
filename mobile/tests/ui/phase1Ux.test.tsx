import React from 'react';
import { StyleSheet } from 'react-native';
import { describe, expect, jest, test } from '@jest/globals';
import { fireEvent, render, screen } from '@testing-library/react-native';

import ReaderDirectoryModal from '../../src/ReaderDirectoryModal';
import ReaderSettingsModal from '../../src/ReaderSettingsModal';
import ShelfScreen, { canCheckBookUpdates, formatBookProgress, sortShelfBooks } from '../../src/ShelfScreen';
import type { Book } from '../../src/libraryRepository';

jest.mock('../../src/libraryRepository', () => ({}));

describe('Phase 1 UX improvements', () => {
  test('ReaderDirectoryModal supports reverse order and case-insensitive search while preserving chapter index', async () => {
    const onSelectChapter = jest.fn();
    const chapters = [
      { title: '第一章 初遇' },
      { title: '第二章 Alpha 试炼' },
      { title: '第三章 终局' },
    ];
    await render(
      <ReaderDirectoryModal
        visible
        bookTitle="测试书"
        chapters={chapters}
        chapterIndex={1}
        chapterBusy={false}
        darkMode={false}
        onClose={jest.fn()}
        onSelectChapter={onSelectChapter}
      />,
    );

    expect(screen.getByText('正在读')).toBeTruthy();

    await fireEvent.press(screen.getByRole('button', { name: '切换为倒序目录' }));
    expect(screen.getByRole('button', { name: '切换为正序目录' })).toBeTruthy();
    await fireEvent.press(screen.getByText('第三章 终局'));
    expect(onSelectChapter).toHaveBeenCalledWith(2);

    await fireEvent.changeText(screen.getByLabelText('搜索章节'), 'alpha');
    expect(screen.getByText('第二章 Alpha 试炼')).toBeTruthy();
    expect(screen.queryByText('第一章 初遇')).toBeNull();
    await fireEvent.press(screen.getByText('第二章 Alpha 试炼'));
    expect(onSelectChapter).toHaveBeenCalledWith(1);

    await fireEvent.changeText(screen.getByLabelText('搜索章节'), '不存在的章节');
    expect(screen.getByText('没有找到匹配的章节')).toBeTruthy();

    await fireEvent.press(screen.getByRole('button', { name: '清空章节搜索' }));
    expect(screen.getByText('第一章 初遇')).toBeTruthy();
  });

  test('ReaderSettingsModal renders true preview fontSize above 20 without clamping', async () => {
    await render(
      <ReaderSettingsModal
        visible
        preferences={{ darkMode: false, fontSize: 28, lineSpacing: 2.1, pageTurnMode: 'scroll' }}
        onClose={jest.fn()}
        onChangePreferences={jest.fn()}
      />,
    );

    const preview = screen.getByTestId('reader-settings-preview-text');
    const flattened = StyleSheet.flatten(preview.props.style);
    expect(flattened.fontSize).toBe(28);
    expect(flattened.lineHeight).toBe(Math.round(28 * 2.1));
  });

  test('ShelfScreen sorts by lastRead, displays reading progress, exposes header add, and hides update for local TXT', async () => {
    const localTxt: Book = {
      id: 'local-1', title: '本地小说', uri: 'file:///local.txt', format: 'txt',
      createdAt: 300, chapterCount: 100, lastReadAt: null,
    };
    const remoteTxt: Book = {
      id: 'remote-1', title: '连载小说', uri: 'file:///remote.txt', format: 'txt',
      createdAt: 100, chapterCount: 120, officialBookId: 'fsshu~MTIz',
      lastReadAt: 500, readChapterIndex: 11,
    };
    const retiredTxt: Book = {
      id: 'tomato-1', title: '旧番茄书', uri: 'file:///old.txt', format: 'txt',
      createdAt: 200, chapterCount: 50, officialBookId: '123456789',
    };
    const pdfBook: Book = {
      id: 'pdf-1', title: '论文集', uri: 'file:///paper.pdf', format: 'pdf',
      createdAt: 150, chapterCount: 80, lastReadAt: 400, readPageIndex: 11,
    };

    expect(canCheckBookUpdates(localTxt)).toBe(false);
    expect(canCheckBookUpdates(retiredTxt)).toBe(false);
    expect(canCheckBookUpdates(remoteTxt)).toBe(true);
    expect(formatBookProgress(remoteTxt)).toBe('12/120章 · 10%');
    expect(formatBookProgress(pdfBook)).toBe('12/80 页');
    expect(formatBookProgress(localTxt)).toBe('未读');
    expect(sortShelfBooks([localTxt, remoteTxt, retiredTxt, pdfBook], 'lastRead').map((b) => b.id))
      .toEqual(['remote-1', 'pdf-1', 'local-1', 'tomato-1']);

    const onOpenImport = jest.fn();
    await render(
      <ShelfScreen
        visible
        books={[localTxt, remoteTxt, retiredTxt, pdfBook]}
        busy={false}
        error=""
        bookUpdateProgress=""
        downloadTasks={[]}
        downloadProgress={{}}
        deletingBookId=""
        updatingBookId=""
        updatePausePending={false}
        isTaskActive={() => false}
        onOpenImport={onOpenImport}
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

    await fireEvent.press(screen.getByRole('button', { name: '顶部添加书籍' }));
    expect(onOpenImport).toHaveBeenCalledTimes(1);

    expect(screen.getByText('12/120章 · 10%')).toBeTruthy();
    expect(screen.getByText('12/80 页')).toBeTruthy();
    expect(screen.getByRole('button', { name: '检查《连载小说》更新' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: '检查《本地小说》更新' })).toBeNull();
    expect(screen.queryByRole('button', { name: '检查《旧番茄书》更新' })).toBeNull();
  });
});
