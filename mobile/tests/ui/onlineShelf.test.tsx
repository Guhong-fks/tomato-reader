import React from 'react';
import type { ComponentProps } from 'react';
import { Alert } from 'react-native';
import { afterEach, beforeEach, describe, expect, jest, test } from '@jest/globals';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';

import ReaderScreen from '../../src/ReaderScreen';
import { defaultReaderPreferences, persistProgress, persistReaderPreferences } from '../../src/libraryRepository';
import type { Book, DownloadTask, Progress } from '../../src/libraryRepository';
import type { BookReaderSession } from '../../src/bookReader';
import ShelfScreen from '../../src/ShelfScreen';

jest.mock('../../src/libraryRepository', () => ({
  defaultReaderPreferences: { darkMode: false, fontSize: 18, lineSpacing: 1.9, pageTurnMode: 'scroll' },
  persistProgress: jest.fn(),
  persistReaderPreferences: jest.fn(),
}));

const onlineBook: Book = {
  id: 'web~Ym9vaw',
  officialBookId: 'web~Ym9vaw',
  title: '在线测试书',
  sourceTitle: '在线测试书',
  uri: 'https://example.org/book/',
  format: 'txt',
  readingMode: 'online',
  createdAt: 100,
  chapterCount: 3,
};

test.each(['tap', 'scroll'] as const)('renders an image-only EPUB chapter in %s mode and handles decoder failure', async (pageTurnMode) => {
  const data = { uri: 'data:image/png;base64,iVBORw0KGgo=', width: 20, height: 30 };
  const cover = { title: '封面', text: '', parts: [{ kind: 'image' as const, alt: '本书封面', load: jest.fn(() => data) }] };
  const reader: BookReaderSession = { title: '插图书', chapters: [{ title: cover.title }], loadChapter: async () => cover };
  await render(<ReaderScreen book={{ id: 'epub-fixture', title: reader.title, format: 'epub', uri: 'file:///fixture.epub',
    createdAt: 0, chapterCount: 1 }} reader={reader} initialChapter={cover} initialProgress={{ chapterIndex: 0, scrollY: 0 }}
  initialPreferences={{ ...defaultReaderPreferences, pageTurnMode }} error="" onClose={jest.fn()} onError={jest.fn()}
  onPreferencesChange={jest.fn()} />);
  const image = await screen.findByLabelText('本书封面');
  expect(image.props.source).toEqual({ uri: data.uri });
  expect(cover.parts[0].load).toHaveBeenCalledTimes(1);
  await fireEvent(image, 'error', { nativeEvent: { error: 'decode error' } });
  expect(await screen.findByText('图片无法显示：本书封面')).toBeTruthy();
});

type ShelfProps = ComponentProps<typeof ShelfScreen>;

function shelfProps(overrides: Partial<ShelfProps> = {}): ShelfProps {
  return {
    visible: true,
    books: [],
    busy: false,
    error: '',
    bookUpdateProgress: '',
    downloadTasks: [],
    downloadProgress: {},
    deletingBookId: '',
    updatingBookId: '',
    updatePausePending: false,
    isTaskActive: () => false,
    onOpenImport: jest.fn(),
    onOpenUpdates: jest.fn(),
    onOpenBook: jest.fn(),
    onPauseBookUpdate: jest.fn(),
    onCheckBookUpdates: jest.fn(),
    onDeleteBook: jest.fn(),
    onRenameBook: jest.fn(async () => {}),
    onPauseDownloadTask: jest.fn(async () => {}),
    onResumeDownloadTask: jest.fn(async () => {}),
    onDiscardDownloadTask: jest.fn(async () => {}),
    onSavePartialDownloadTask: jest.fn(async () => true),
    onSkipFailedChapter: jest.fn(async () => {}),
    onSwitchTaskSource: jest.fn(async () => true),
    ...overrides,
  };
}

function downloadTask(outputBookId: string, title: string): DownloadTask {
  return {
    version: 1,
    outputBookId,
    title,
    officialBookId: `alpha~${outputBookId}`,
    chapters: [{ id: `alpha~chapter-${outputBookId}`, title: '第一章' }],
    firstChapterNumber: 1,
    status: 'paused',
    lastError: '',
  };
}

describe('ShelfScreen', () => {
  test('renders independent download actions and dispatches them for the selected task', async () => {
    const tasks = [
      downloadTask('task-a', '第一本待下载'),
      downloadTask('task-b', '第二本待下载'),
      downloadTask('task-c', '第三本待下载'),
    ];
    const props = shelfProps({ downloadTasks: tasks });

    await render(<ShelfScreen {...props} />);

    for (const task of tasks) {
      expect(screen.getByRole('button', { name: `继续《${task.title}》下载` })).toBeTruthy();
      expect(screen.getByRole('button', { name: `移除《${task.title}》下载任务` })).toBeTruthy();
    }

    const alertSpy = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
    try {
      await fireEvent.press(screen.getByRole('button', { name: '继续《第二本待下载》下载' }));
      await fireEvent.press(screen.getByRole('button', { name: '移除《第三本待下载》下载任务' }));

      expect(props.onResumeDownloadTask).toHaveBeenCalledWith(tasks[1], true);
      expect(alertSpy).toHaveBeenCalledWith(
        '移除下载任务？',
        expect.stringContaining('清理已缓存'),
        expect.any(Array),
      );
      const buttons = alertSpy.mock.calls[0][2] as Array<{ text?: string; onPress?: () => void }>;
      buttons.find((button) => button.text === '移除并清理缓存')?.onPress?.();
      expect(props.onDiscardDownloadTask).toHaveBeenCalledWith(tasks[2]);
    } finally {
      alertSpy.mockRestore();
    }
  });

  test('renders partial save and skip actions for paused failed download tasks', async () => {
    const failedTask: DownloadTask = {
      ...downloadTask('task-partial', '部分已下书'),
      chapters: [
        { id: 'alpha~c1', title: '第一章' },
        { id: 'alpha~c2', title: '第二章' },
      ],
      completedCount: 1,
      lastError: '此章节需要登录或购买',
      lastFailure: {
        chapterIndex: 1,
        chapterTitle: '第二章',
        kind: 'vip',
        message: '此章节需要登录或购买',
        retryable: false,
        at: 1,
      },
    };
    const props = shelfProps({ downloadTasks: [failedTask] });
    const alertSpy = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
    try {
      await render(<ShelfScreen {...props} />);
      expect(screen.getByText(/第 2 章失败：此章节需要登录或购买/)).toBeTruthy();

      await fireEvent.press(screen.getByRole('button', { name: '跳过《部分已下书》失败章节并继续' }));
      expect(props.onSkipFailedChapter).toHaveBeenCalledWith(failedTask);

      await fireEvent.press(screen.getByRole('button', { name: '保存《部分已下书》已下载章节' }));
      expect(alertSpy).toHaveBeenCalledWith(
        '保存已下载章节？',
        expect.stringContaining('移除此下载任务'),
        expect.any(Array),
      );
      const buttons = alertSpy.mock.calls[0][2] as Array<{ text?: string; onPress?: () => void }>;
      buttons.find((button) => button.text === '保存并移除任务')?.onPress?.();
      expect(props.onSavePartialDownloadTask).toHaveBeenCalledWith(failedTask);
    } finally {
      alertSpy.mockRestore();
    }
  });

  test('labels online books and omits local update controls', async () => {
    const props = shelfProps({ books: [onlineBook] });

    await render(<ShelfScreen {...props} />);

    expect(screen.getByText('在线')).toBeTruthy();
    expect(screen.queryByRole('button', { name: `检查《${onlineBook.title}》更新` })).toBeNull();
    await fireEvent.press(screen.getByRole('button', { name: `打开《${onlineBook.title}》，3章` }));
    expect(props.onOpenBook).toHaveBeenCalledWith(onlineBook);
  });
});

type ReaderProps = ComponentProps<typeof ReaderScreen>;

function readerProps(overrides: Partial<ReaderProps> = {}): ReaderProps {
  const reader: BookReaderSession = {
    title: onlineBook.title,
    chapters: [{ title: '第一章' }, { title: '第二章' }],
    loadChapter: async (index) => ({ title: `第${index + 1}章`, text: '后续正文。' }),
  };
  return {
    book: onlineBook,
    reader,
    initialProgress: { chapterIndex: 1, scrollY: 640, textOffset: 0 },
    initialChapter: { title: '第二章', text: '正文。' },
    initialPreferences: defaultReaderPreferences,
    error: '',
    onClose: jest.fn(),
    onError: jest.fn(),
    onPreferencesChange: jest.fn(),
    isOnShelf: false,
    onAddToShelf: jest.fn(async () => {}),
    ...overrides,
  };
}

async function revealReaderMenuAtLatestPosition() {
  const body = screen.getByLabelText('阅读正文，点按屏幕中央显示菜单，点按左右两侧翻页');
  await fireEvent(body, 'layout', { nativeEvent: { layout: { x: 0, y: 0, width: 360, height: 800 } } });
  await fireEvent(body, 'contentSizeChange', 360, 3000);
  await fireEvent(screen.getByText('正文。'), 'layout', { nativeEvent: { layout: { x: 0, y: 0, width: 320, height: 24 } } });
  await fireEvent.scroll(body, { nativeEvent: { contentOffset: { x: 0, y: 640 } } });
  await fireEvent(body, 'touchStart', { nativeEvent: { pageX: 180, pageY: 200 } });
  await fireEvent(body, 'touchEnd', { nativeEvent: { pageX: 180, pageY: 200 } });
  await fireEvent.scroll(body, { nativeEvent: { contentOffset: { x: 0, y: 875 } } });
}

function deferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  const promise = new Promise<T>((resolvePromise) => { resolve = resolvePromise; });
  return { promise, resolve };
}

describe('ReaderScreen shelf actions', () => {
  beforeEach(() => {
    jest.useFakeTimers();
    jest.mocked(persistProgress).mockResolvedValue(undefined);
    jest.mocked(persistReaderPreferences).mockResolvedValue(undefined);
  });

  afterEach(() => {
    jest.clearAllTimers();
    jest.useRealTimers();
  });

  test('saves the latest visible position before confirming add to shelf', async () => {
    const saveStarted = deferred<{ bookId: string; progress: Progress }>();
    const finishSave = deferred<void>();
    const addStarted = deferred<void>();
    const finishAdd = deferred<void>();
    const props = readerProps({ onAddToShelf: jest.fn(async () => {
      addStarted.resolve();
      await finishAdd.promise;
    }) });
    jest.mocked(persistProgress).mockImplementation(async (bookId, progress) => {
      saveStarted.resolve({ bookId, progress });
      await finishSave.promise;
    });

    await render(<ReaderScreen {...props} />);
    await revealReaderMenuAtLatestPosition();
    await fireEvent.press(screen.getByRole('button', { name: '加入书架' }));
    const save = await saveStarted.promise;

    expect(save).toEqual({ bookId: onlineBook.id, progress: {
      chapterIndex: 1,
      scrollY: 875,
      textOffset: 0,
    } });
    expect(props.onAddToShelf).not.toHaveBeenCalled();

    await act(async () => {
      finishSave.resolve();
      await addStarted.promise;
      finishAdd.resolve();
    });
    expect(props.onAddToShelf).toHaveBeenCalledTimes(1);
    expect(props.onError).not.toHaveBeenCalled();
  });

  test('does not add after a failed progress save, and allows one retry', async () => {
    const reported = deferred<string>();
    const callbackEntered = deferred<void>();
    const finishAdd = deferred<void>();
    const onAddToShelf = jest.fn(async () => {
      callbackEntered.resolve();
      await finishAdd.promise;
    });
    const onError = jest.fn((message: string) => { reported.resolve(message); });
    const props = readerProps({ onAddToShelf, onError });
    jest.mocked(persistProgress)
      .mockRejectedValueOnce(new Error('storage unavailable'))
      .mockResolvedValue(undefined);

    await render(<ReaderScreen {...props} />);
    await revealReaderMenuAtLatestPosition();
    await act(async () => {
      await fireEvent.press(screen.getByRole('button', { name: '加入书架' }));
      expect(await reported.promise).toContain('加入书架失败：storage unavailable');
    });
    expect(onAddToShelf).not.toHaveBeenCalled();

    await fireEvent.press(screen.getByRole('button', { name: '加入书架' }));
    await callbackEntered.promise;
    await fireEvent.press(screen.getByRole('button', { name: '加入书架' }));
    expect(onAddToShelf).toHaveBeenCalledTimes(1);

    await act(async () => {
      finishAdd.resolve();
      await finishAdd.promise;
    });
  });

  test('shows an already-shelved action as disabled', async () => {
    await render(<ReaderScreen {...readerProps({ isOnShelf: true })} />);
    const body = screen.getByLabelText('阅读正文，点按屏幕中央显示菜单，点按左右两侧翻页');
    await fireEvent(body, 'layout', { nativeEvent: { layout: { x: 0, y: 0, width: 360, height: 800 } } });
    await fireEvent(body, 'touchStart', { nativeEvent: { pageX: 180, pageY: 200 } });
    await fireEvent(body, 'touchEnd', { nativeEvent: { pageX: 180, pageY: 200 } });

    const button = screen.getByRole('button', { name: '已在书架' });
    expect(button.props.accessibilityState?.disabled).toBe(true);
  });

  test('reader settings persist preference changes and close from the modal', async () => {
    const props = readerProps();
    await render(<ReaderScreen {...props} />);
    await revealReaderMenuAtLatestPosition();
    await fireEvent.press(screen.getByRole('button', { name: '阅读设置' }));

    expect(screen.getByText('阅读设置')).toBeTruthy();
    await fireEvent.press(screen.getByRole('switch', { name: '深色模式' }));

    expect(props.onPreferencesChange).toHaveBeenCalledWith({ ...defaultReaderPreferences, darkMode: true, theme: 'dark' });
    expect(persistReaderPreferences).toHaveBeenCalledWith({ ...defaultReaderPreferences, darkMode: true, theme: 'dark' });
    await fireEvent.press(screen.getByText('完成'));
    expect(screen.queryByText('按你的习惯调整阅读体验')).toBeNull();
  });

  test('continuous scrolling appends the next chapter at the end of the current one', async () => {
    const loadChapter = jest.fn(async (index: number) => ({ title: `第${index + 1}章`, text: `第${index + 1}章正文` }));
    const props = readerProps({
      reader: { title: onlineBook.title, chapters: [{ title: '第一章' }, { title: '第二章' }, { title: '第三章' }], loadChapter },
      initialProgress: { chapterIndex: 0, scrollY: 0, textOffset: 0 },
      initialChapter: { title: '第一章', text: '第一章正文' },
    });

    await render(<ReaderScreen {...props} />);
    const body = screen.getByLabelText('阅读正文，点按屏幕中央显示菜单，点按左右两侧翻页');
    await fireEvent(body, 'layout', { nativeEvent: { layout: { x: 0, y: 0, width: 360, height: 800 } } });
    await fireEvent(body, 'contentSizeChange', 360, 3000);
    await fireEvent(screen.getByText('第一章正文'), 'layout', { nativeEvent: { layout: { x: 0, y: 0, width: 320, height: 24 } } });
    await fireEvent.scroll(body, { nativeEvent: { contentOffset: { x: 0, y: 0 } } });
    await act(async () => { await body.props.onEndReached?.(); });

    expect(loadChapter).toHaveBeenCalledWith(1);
    expect(await screen.findByText('第2章正文')).toBeTruthy();
  });

  test('progress after scrolling into an appended chapter stays relative to that chapter', async () => {
    const loadChapter = jest.fn(async (index: number) => ({ title: `第${index + 1}章`, text: `第${index + 1}章正文` }));
    const props = readerProps({
      reader: { title: onlineBook.title, chapters: [{ title: '第一章' }, { title: '第二章' }], loadChapter },
      initialProgress: { chapterIndex: 0, scrollY: 0, textOffset: 0 },
      initialChapter: { title: '第一章', text: '第一章正文' },
    });

    await render(<ReaderScreen {...props} />);
    let body = screen.getByLabelText('阅读正文，点按屏幕中央显示菜单，点按左右两侧翻页');
    await fireEvent(body, 'layout', { nativeEvent: { layout: { x: 0, y: 0, width: 360, height: 800 } } });
    await fireEvent(body, 'contentSizeChange', 360, 3000);
    await fireEvent(screen.getByText('第一章正文'), 'layout', { nativeEvent: { layout: { x: 0, y: 0, width: 320, height: 24 } } });
    await fireEvent.scroll(body, { nativeEvent: { contentOffset: { x: 0, y: 0 } } });
    await act(async () => { await body.props.onEndReached?.(); });

    body = screen.getByLabelText('阅读正文，点按屏幕中央显示菜单，点按左右两侧翻页');
    await fireEvent(body, 'contentSizeChange', 360, 5000);
    const secondChapterBody = body.props.data.find((item: { chapterIndex?: number; kind?: string }) => item.chapterIndex === 1 && item.kind === 'body');
    expect(secondChapterBody).toBeTruthy();
    jest.mocked(persistProgress).mockClear();
    await act(async () => { body.props.onViewableItemsChanged({ viewableItems: [{ isViewable: true, index: 2, item: secondChapterBody }] }); });
    await fireEvent.scroll(body, { nativeEvent: { contentOffset: { x: 0, y: 3245 } } });
    await act(async () => { await jest.advanceTimersByTimeAsync(500); });

    expect(persistProgress).toHaveBeenLastCalledWith(onlineBook.id, { chapterIndex: 1, scrollY: 245, textOffset: 0 });
  });

  test('dragging to the top loads and prepends the previous chapter', async () => {
    const loadChapter = jest.fn(async (index: number) => ({ title: `第${index + 1}章`, text: `第${index + 1}章正文` }));
    const props = readerProps({
      reader: { title: onlineBook.title, chapters: [{ title: '第一章' }, { title: '第二章' }, { title: '第三章' }], loadChapter },
      initialProgress: { chapterIndex: 1, scrollY: 640, textOffset: 0 },
      initialChapter: { title: '第二章', text: '当前章节正文' },
    });

    await render(<ReaderScreen {...props} />);
    const body = screen.getByLabelText('阅读正文，点按屏幕中央显示菜单，点按左右两侧翻页');
    await fireEvent(body, 'layout', { nativeEvent: { layout: { x: 0, y: 0, width: 360, height: 800 } } });
    await fireEvent(body, 'contentSizeChange', 360, 3000);
    await fireEvent(screen.getByText('当前章节正文'), 'layout', { nativeEvent: { layout: { x: 0, y: 0, width: 320, height: 24 } } });
    await fireEvent.scroll(body, { nativeEvent: { contentOffset: { x: 0, y: 640 } } });
    await fireEvent(body, 'scrollBeginDrag');
    await fireEvent.scroll(body, { nativeEvent: { contentOffset: { x: 0, y: 0 } } });

    await waitFor(() => expect(loadChapter).toHaveBeenCalledWith(0));
    expect(await screen.findByText('第1章正文')).toBeTruthy();
    const updatedBody = screen.getByLabelText('阅读正文，点按屏幕中央显示菜单，点按左右两侧翻页');
    await fireEvent(updatedBody, 'contentSizeChange', 360, 4000);
    jest.mocked(persistProgress).mockClear();
    await fireEvent.scroll(updatedBody, { nativeEvent: { contentOffset: { x: 0, y: 1000 } } });
    await act(async () => { await jest.advanceTimersByTimeAsync(500); });
    expect(persistProgress).toHaveBeenLastCalledWith(onlineBook.id, { chapterIndex: 1, scrollY: 0, textOffset: 0 });
  });

  test('directory selection loads the chosen chapter and closes the directory', async () => {
    await render(<ReaderScreen {...readerProps()} />);
    await revealReaderMenuAtLatestPosition();
    await fireEvent.press(screen.getByRole('button', { name: '章节目录' }));
    expect(screen.getByText('章节目录')).toBeTruthy();

    await fireEvent.press(screen.getByText('第一章'));

    expect(await screen.findAllByText('第1章')).toHaveLength(2);
    expect(screen.queryByText('正在读')).toBeNull();
  });
});
