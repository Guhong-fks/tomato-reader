import React from 'react';
import { describe, expect, jest, test } from '@jest/globals';
import { fireEvent, render, screen } from '@testing-library/react-native';

import ReaderDirectoryModal from '../../src/ReaderDirectoryModal';
import ReaderSearchModal from '../../src/ReaderSearchModal';
import ReaderSettingsModal from '../../src/ReaderSettingsModal';
import { READER_THEMES } from '../../src/readerTheme';
import type { BookReaderSession } from '../../src/bookReader';

jest.mock('../../src/libraryRepository', () => ({}));

describe('Phase 2 UX improvements', () => {
  test('ReaderSettingsModal allows selecting护眼 themes, horizontal padding, and paragraph spacing', async () => {
    const onChangePreferences = jest.fn();
    await render(
      <ReaderSettingsModal
        visible
        preferences={{
          darkMode: false,
          fontSize: 18,
          lineSpacing: 1.9,
          pageTurnMode: 'scroll',
          theme: 'paper',
          horizontalPadding: 22,
          paragraphSpacing: 'standard',
        }}
        onClose={jest.fn()}
        onChangePreferences={onChangePreferences}
      />,
    );

    await fireEvent.press(screen.getByRole('button', { name: '主题 护眼豆沙绿' }));
    expect(onChangePreferences).toHaveBeenCalledWith({ theme: 'green', darkMode: false });

    await fireEvent.press(screen.getByRole('button', { name: '页边距 宽边距' }));
    expect(onChangePreferences).toHaveBeenCalledWith({ horizontalPadding: 28 });

    await fireEvent.press(screen.getByRole('button', { name: '段间距 宽松' }));
    expect(onChangePreferences).toHaveBeenCalledWith({ paragraphSpacing: 'loose' });

    await fireEvent.press(screen.getByRole('switch', { name: '阅读时屏幕常亮' }));
    expect(onChangePreferences).toHaveBeenCalledWith({ keepAwake: false });

    await fireEvent.press(screen.getByRole('button', { name: '开启自定义亮度' }));
    expect(onChangePreferences).toHaveBeenCalledWith({ customBrightness: 0.5 });
  });

  test('ReaderDirectoryModal switches to bookmarks tab, jumps to bookmark, and deletes bookmark', async () => {
    const onSelectBookmark = jest.fn();
    const onDeleteBookmark = jest.fn();
    const bookmark = {
      id: 'bm-1',
      bookId: 'book-1',
      chapterIndex: 1,
      chapterTitle: '第二章 起点',
      scrollY: 240,
      textOffset: 0,
      excerpt: '清晨的雾气尚未散去',
      createdAt: 1000,
    };
    await render(
      <ReaderDirectoryModal
        visible
        bookTitle="测试书"
        chapters={[{ title: '第一章' }, { title: '第二章 起点' }]}
        chapterIndex={0}
        chapterBusy={false}
        darkMode={false}
        bookmarks={[bookmark]}
        onClose={jest.fn()}
        onSelectChapter={jest.fn()}
        onSelectBookmark={onSelectBookmark}
        onDeleteBookmark={onDeleteBookmark}
      />,
    );

    await fireEvent.press(screen.getByRole('tab', { name: '书签 (1)' }));
    expect(screen.getByText('清晨的雾气尚未散去')).toBeTruthy();

    await fireEvent.press(screen.getByRole('button', { name: '跳转到书签 第二章 起点' }));
    expect(onSelectBookmark).toHaveBeenCalledWith(bookmark);

    await fireEvent.press(screen.getByRole('button', { name: '删除书签 第二章 起点' }));
    expect(onDeleteBookmark).toHaveBeenCalledWith('bm-1');
  });

  test('ReaderSearchModal scans book chapters and navigates to selected hit', async () => {
    const onSelectHit = jest.fn();
    const reader: BookReaderSession = {
      title: '测试书',
      chapters: [{ title: '第一章' }, { title: '第二章' }],
      async loadChapter(index) {
        return index === 0
          ? { title: '第一章', text: '普通的一天。' }
          : { title: '第二章', text: '他在古塔里找到了黄金钥匙。' };
      },
    };
    await render(
      <ReaderSearchModal
        visible
        reader={reader}
        theme={READER_THEMES.paper}
        onClose={jest.fn()}
        onSelectHit={onSelectHit}
      />,
    );

    await fireEvent.changeText(screen.getByLabelText('书内搜索关键词'), '黄金钥匙');
    await fireEvent.press(screen.getByRole('button', { name: '开始书内搜索' }));

    const hitTitle = await screen.findByText(/第 2 章 · 第二章/);
    expect(hitTitle).toBeTruthy();
    await fireEvent.press(hitTitle);
    expect(onSelectHit).toHaveBeenCalledWith(expect.objectContaining({ chapterIndex: 1 }));
  });
});
