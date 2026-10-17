import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  AppState,
  Animated,
  BackHandler,
  FlatList,
  Modal,
  Pressable,
  Platform,
  StatusBar as NativeStatusBar,
  Text,
  View,
  type FlatListProps,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import type { Book } from './libraryRepository';
import { defaultReaderPreferences, persistProgress, persistReaderPreferences, type Progress, type ReaderPreferences } from './libraryRepository';
import type { BookReaderChapter, BookReaderSession } from './bookReader';
import { createReaderBlocks, type ReaderBlock } from './readerBlocks';
import { styles } from './appStyles';
import { readerBenchmark } from './readerBenchmark';
import { createDebouncedProgressSaver } from './readerProgress';
import { classifyReaderTouch } from './readerGestures';

type ReaderScreenProps = {
  book: Book;
  reader: BookReaderSession;
  initialProgress: Progress;
  initialChapter: BookReaderChapter;
  initialPreferences: ReaderPreferences;
  sourceLabel?: string;
  isOnShelf?: boolean;
  onAddToShelf?(): Promise<void>;
  error: string;
  onClose(): void;
  onError(error: string): void;
  onPreferencesChange(preferences: ReaderPreferences): void;
};

export default function ReaderScreen({
  book,
  reader,
  initialProgress,
  initialChapter,
  initialPreferences,
  isOnShelf,
  onAddToShelf,
  error,
  onClose,
  onError,
  onPreferencesChange,
}: ReaderScreenProps) {
  const insets = useSafeAreaInsets();
  const safeTopInset = Platform.OS === 'android'
    ? Math.max(insets.top, NativeStatusBar.currentHeight ?? 0)
    : insets.top;
  const [chapterIndex, setChapterIndex] = useState(initialProgress.chapterIndex);
  const [currentChapter, setCurrentChapter] = useState(initialChapter);
  const [preferences, setPreferences] = useState(initialPreferences ?? defaultReaderPreferences);
  const [showDirectory, setShowDirectory] = useState(false);
  const [showReaderSettings, setShowReaderSettings] = useState(false);
  const [showChrome, setShowChrome] = useState(false);
  const [readerClock, setReaderClock] = useState(() => formatReaderClock(new Date()));
  const [chapterBusy, setChapterBusy] = useState(false);
  const [closing, setClosing] = useState(false);
  const [addingToShelf, setAddingToShelf] = useState(false);
  const shelfSaveInFlight = useRef(false);
  const [progressSaveStatus, setProgressSaveStatus] = useState<'idle' | 'saving' | 'saved' | 'error'>('idle');
  const [streamBlocks, setStreamBlocks] = useState<ReaderBlock[]>(() => reader.loadNextTextWindow
    ? createReaderBlocks(initialChapter.text, initialChapter.textOffset ?? initialChapter.startTextOffset ?? initialProgress.textOffset ?? 0, initialChapter.crlfOffsets) : []);
  const [streamDone, setStreamDone] = useState(initialChapter.textDone ?? true);
  const [streamLoading, setStreamLoading] = useState(false);
  const scroll = useRef<FlatList<ReaderBlock>>(null);
  const pageTransitionX = useRef(new Animated.Value(0)).current;
  const pageTurnBusy = useRef(false);
  const closingRef = useRef(false);
  const activeChapterIndex = useRef(initialProgress.chapterIndex);
  const restoreLastPage = useRef(false);
  const pageTurnReady = useRef(false);
  const pageMetrics = useRef({ viewportHeight: 0, viewportWidth: 0, contentHeight: 0, scrollY: initialProgress.scrollY });
  const touchStart = useRef<{ pageX: number; pageY: number; startedAt: number } | null>(null);
  const streamOffset = useRef(initialChapter.nextTextOffset ?? 0);
  const visibleTextOffset = useRef(initialChapter.startTextOffset ?? initialProgress.textOffset ?? 0);
  const streamDoneRef = useRef(initialChapter.textDone ?? true);
  const streamLoadingRef = useRef(false);
  const readerGeneration = useRef(0);
  const restoreTargetY = useRef(initialProgress.scrollY);
  const restorePending = useRef(true);
  const lastBlockLaidOut = useRef(false);
  const progressBeforeRestore = useRef<Progress>({ ...initialProgress });
  const saveVisibleProgress = useRef<() => void>(() => {});
  const pendingPageAdvance = useRef<{ y: number; previousContentHeight: number } | null>(null);
  const viewabilityConfig = useRef({ itemVisiblePercentThreshold: 1 }).current;
  const benchmarkChapterIndex = useRef(chapterIndex);
  benchmarkChapterIndex.current = chapterIndex;
  const benchmarkVisibleChapter = useRef(-1);
  const benchmarkLayoutChapter = useRef(-1);
  const benchmarkScroll = useRef({ at: Date.now(), offset: initialChapter.startTextOffset ?? initialProgress.textOffset ?? 0, chapterIndex });
  const onViewableItemsChanged = useRef<NonNullable<FlatListProps<ReaderBlock>['onViewableItemsChanged']>>(({ viewableItems }) => {
    if (restorePending.current || closingRef.current) return;
    const firstVisible = viewableItems.filter((item) => item.isViewable && item.index !== null)
      .sort((left, right) => (left.index ?? 0) - (right.index ?? 0))[0];
    if (firstVisible) {
      visibleTextOffset.current = firstVisible.item.textOffset;
      saveVisibleProgress.current();
      const visibleChapterIndex = benchmarkChapterIndex.current;
      if (benchmarkVisibleChapter.current !== visibleChapterIndex) {
        benchmarkVisibleChapter.current = visibleChapterIndex;
        readerBenchmark('first-visible', {
          bookId: book.id,
          chapterIndex: visibleChapterIndex,
          textOffset: firstVisible.item.textOffset,
          firstBlockChars: firstVisible.item.text.length,
        });
      }
    }
  }).current;

  const { darkMode, fontSize, lineSpacing, pageTurnMode } = preferences;
  const lineHeight = Math.round(fontSize * lineSpacing);
  const isStreaming = Boolean(reader.loadNextTextWindow);
  const readerBlocks = useMemo(() => isStreaming ? streamBlocks : createReaderBlocks(currentChapter.text),
    [currentChapter.text, isStreaming, streamBlocks]);

  const currentProgress = useCallback((): Progress => restorePending.current ? { ...progressBeforeRestore.current } : ({
    chapterIndex: activeChapterIndex.current,
    scrollY: isStreaming ? 0 : pageMetrics.current.scrollY,
    textOffset: isStreaming ? visibleTextOffset.current : 0,
  }), [isStreaming]);
  const progressSaver = useMemo(() => createDebouncedProgressSaver(
    (progress) => persistProgress(book.id, progress),
    (e) => {
      setProgressSaveStatus('error');
      onError(message(e));
    },
    400,
    () => setProgressSaveStatus('saved'),
  ), [book.id, onError]);
  const scheduleProgressSave = useCallback((progress: Progress) => {
    setProgressSaveStatus('saving');
    progressSaver.schedule(progress);
  }, [progressSaver]);
  saveVisibleProgress.current = () => {
    if (isStreaming) scheduleProgressSave(currentProgress());
  };
  const flushProgress = useCallback(async () => {
    try {
      await progressSaver.flush();
    } catch (error) {
      setProgressSaveStatus('error');
      throw error;
    }
  }, [progressSaver]);

  useEffect(() => () => {
    void progressSaver.dispose().catch((e: unknown) => onError(`阅读进度保存失败：${message(e)}`));
  }, [onError, progressSaver]);

  useEffect(() => {
    const updateClock = () => setReaderClock(formatReaderClock(new Date()));
    const timer = setInterval(updateClock, 30000);
    return () => clearInterval(timer);
  }, []);

  const goChapter = useCallback(async (index: number, openAtEnd = false): Promise<boolean> => {
    if (index < 0 || index >= reader.chapters.length || chapterBusy || closingRef.current) return false;
    const operationGeneration = readerGeneration.current;
    pageTurnReady.current = false;
    setChapterBusy(true);
    try {
      scheduleProgressSave(currentProgress());
      await flushProgress();
      if (closingRef.current || operationGeneration !== readerGeneration.current) return false;
      const next = await reader.loadChapter(index);
      if (closingRef.current || operationGeneration !== readerGeneration.current) return false;
      scheduleProgressSave({ chapterIndex: index, scrollY: 0, textOffset: 0 });
      await flushProgress();
      if (closingRef.current || operationGeneration !== readerGeneration.current) return false;
      pageMetrics.current.contentHeight = 0;
      pageMetrics.current.scrollY = 0;
      readerGeneration.current += 1;
      activeChapterIndex.current = index;
      streamLoadingRef.current = false;
      setStreamLoading(false);
      streamOffset.current = next.nextTextOffset ?? 0;
      visibleTextOffset.current = next.startTextOffset ?? 0;
      benchmarkScroll.current = { at: Date.now(), offset: next.startTextOffset ?? 0, chapterIndex: index };
      streamDoneRef.current = next.textDone ?? true;
      setStreamDone(next.textDone ?? true);
      setStreamBlocks(reader.loadNextTextWindow ? createReaderBlocks(next.text, next.textOffset ?? next.startTextOffset ?? 0, next.crlfOffsets) : []);
      restoreTargetY.current = 0;
      restorePending.current = true;
      lastBlockLaidOut.current = false;
      progressBeforeRestore.current = { chapterIndex: index, scrollY: 0, textOffset: next.startTextOffset ?? 0 };
      pendingPageAdvance.current = null;
      restoreLastPage.current = openAtEnd;
      setCurrentChapter(next);
      setChapterIndex(index);
      setShowDirectory(false);
      return true;
    } catch (e) {
      if (!closingRef.current && operationGeneration === readerGeneration.current) {
        pageTurnReady.current = pageMetrics.current.contentHeight > 0;
        onError(message(e));
      }
      return false;
    } finally {
      if (!closingRef.current) setChapterBusy(false);
    }
  }, [chapterBusy, currentProgress, flushProgress, onError, reader, scheduleProgressSave]);

  const loadNextTextWindow = useCallback(async (): Promise<boolean> => {
    if (closingRef.current || !reader.loadNextTextWindow || streamDoneRef.current || streamLoadingRef.current) return false;
    const generation = readerGeneration.current;
    const offset = streamOffset.current;
    const startedAt = Date.now();
    streamLoadingRef.current = true;
    setStreamLoading(true);
    try {
      const window = await reader.loadNextTextWindow(chapterIndex, offset);
      if (generation !== readerGeneration.current) return false;
      if (window.nextOffset < offset || (!window.done && window.nextOffset === offset)) {
        throw new Error('TXT 分段读取位置无效');
      }
      streamOffset.current = window.nextOffset;
      readerBenchmark('txt-window', {
        bookId: book.id,
        chapterIndex,
        startOffset: offset,
        endOffset: window.nextOffset,
        byteCount: Math.max(0, window.nextOffset - offset),
        textChars: window.text.length,
        durationMs: Date.now() - startedAt,
        done: window.done,
      });
      streamDoneRef.current = window.done;
      setStreamDone(window.done);
      if (window.text) {
        lastBlockLaidOut.current = false;
        setStreamBlocks((current) => [...current, ...createReaderBlocks(window.text, window.textOffset, window.crlfOffsets)]);
      }
      return true;
    } catch (e) {
      if (generation === readerGeneration.current) onError(message(e));
      return false;
    } finally {
      if (generation === readerGeneration.current) {
        streamLoadingRef.current = false;
        setStreamLoading(false);
      }
    }
  }, [book.id, chapterIndex, onError, reader]);

  const restorePositionIfReady = useCallback((contentHeight = pageMetrics.current.contentHeight) => {
    if (closingRef.current || !restorePending.current) return;
    const viewportHeight = pageMetrics.current.viewportHeight;
    if (viewportHeight <= 0 || contentHeight <= 0 || !scroll.current) return;
    const requiredHeight = restoreTargetY.current + viewportHeight;
    if (isStreaming && !streamDoneRef.current && contentHeight < requiredHeight) {
      void loadNextTextWindow();
    }
    const maxY = Math.max(0, contentHeight - viewportHeight);
    const canClamp = lastBlockLaidOut.current && (!isStreaming || streamDoneRef.current);
    const target = restoreLastPage.current ? maxY
      : canClamp ? Math.min(restoreTargetY.current, maxY) : restoreTargetY.current;
    // Zero may not emit a native scroll event. Other restores must be
    // acknowledged by onScroll before startup events can update progress.
    if (target === 0 && (restoreLastPage.current ? canClamp : restoreTargetY.current === 0 || canClamp)) {
      restorePending.current = false;
      restoreLastPage.current = false;
      pageMetrics.current.scrollY = 0;
      pageTurnReady.current = true;
    }
    scroll.current?.scrollToOffset({ offset: target, animated: false });
  }, [isStreaming, loadNextTextWindow]);

  useEffect(() => {
    restorePositionIfReady();
  }, [chapterIndex, currentChapter, restorePositionIfReady, streamBlocks, streamDone, streamLoading]);

  const onScroll = useCallback((y: number) => {
    if (closingRef.current) return;
    if (restorePending.current) {
      const { contentHeight, viewportHeight } = pageMetrics.current;
      if (contentHeight <= 0 || viewportHeight <= 0) return;
      const maxY = Math.max(0, contentHeight - viewportHeight);
      const canClamp = lastBlockLaidOut.current && (!isStreaming || streamDoneRef.current);
      const target = restoreLastPage.current ? maxY
        : canClamp ? Math.min(restoreTargetY.current, maxY) : restoreTargetY.current;
      if ((restoreLastPage.current && !canClamp) || Math.abs(y - target) > 1) return;
      restorePending.current = false;
      restoreLastPage.current = false;
      pageTurnReady.current = true;
    }
    pageMetrics.current.scrollY = y;
    const now = Date.now();
    const currentOffset = visibleTextOffset.current;
    const previous = benchmarkScroll.current;
    if (isStreaming && previous.chapterIndex === chapterIndex && now - previous.at >= 1000) {
      if (currentOffset > previous.offset) {
        readerBenchmark('scroll-byte-rate', {
          bookId: book.id,
          chapterIndex,
          fromOffset: previous.offset,
          toOffset: currentOffset,
          bytesPerSecond: Math.round((currentOffset - previous.offset) * 1000 / Math.max(1, now - previous.at)),
        });
      }
      benchmarkScroll.current = { at: now, offset: currentOffset, chapterIndex };
    }
    scheduleProgressSave(currentProgress());
  }, [book.id, chapterIndex, currentProgress, isStreaming, scheduleProgressSave]);

  const changeReaderPreferences = useCallback((patch: Partial<ReaderPreferences>) => {
    const next = { ...preferences, ...patch };
    setPreferences(next);
    onPreferencesChange(next);
    void persistReaderPreferences(next).catch((e: unknown) => onError(message(e)));
  }, [onError, onPreferencesChange, preferences]);

  const addToShelf = async () => {
    if (!onAddToShelf || isOnShelf || shelfSaveInFlight.current || closingRef.current) return;
    shelfSaveInFlight.current = true;
    setAddingToShelf(true);
    try {
      scheduleProgressSave(currentProgress());
      await flushProgress();
      await onAddToShelf();
    } catch (e) {
      onError(`加入书架失败：${message(e)}，请重试`);
    } finally {
      shelfSaveInFlight.current = false;
      setAddingToShelf(false);
    }
  };

  const adjustFontSize = (delta: number) => {
    changeReaderPreferences({ fontSize: Math.max(14, Math.min(30, fontSize + delta)) });
  };

  const closeReader = useCallback(async () => {
    if (closingRef.current) return;
    closingRef.current = true;
    readerGeneration.current += 1;
    streamLoadingRef.current = false;
    setStreamLoading(false);
    setClosing(true);
    scheduleProgressSave(currentProgress());
    try {
      await flushProgress();
    } catch (e) {
      closingRef.current = false;
      setClosing(false);
      setShowChrome(true);
      setProgressSaveStatus('error');
      setChapterBusy(false);
      pageTurnBusy.current = false;
      pageTurnReady.current = pageMetrics.current.contentHeight > 0;
      onError(`阅读进度保存失败，仍停留在阅读页：${message(e)}`);
      return;
    }
    onClose();
  }, [currentProgress, flushProgress, onClose, onError, scheduleProgressSave]);

  useEffect(() => {
    const subscription = BackHandler.addEventListener('hardwareBackPress', () => {
      void closeReader();
      return true;
    });
    return () => subscription.remove();
  }, [closeReader]);

  useEffect(() => {
    const subscription = AppState.addEventListener('change', (state) => {
      if (state === 'active' || closingRef.current) return;
      scheduleProgressSave(currentProgress());
      void flushProgress().catch((e: unknown) => {
        setProgressSaveStatus('error');
        onError(`阅读进度保存失败：${message(e)}`);
      });
    });
    return () => subscription.remove();
  }, [currentProgress, flushProgress, onError, scheduleProgressSave]);

  const turnPage = (direction: 'previous' | 'next') => {
    if (closingRef.current || !pageTurnReady.current || pageTurnBusy.current || chapterBusy) return;
    const { viewportHeight, contentHeight, scrollY } = pageMetrics.current;
    const pageHeight = Math.max(viewportHeight - 36, 240);
    const maxScrollY = Math.max(0, contentHeight - viewportHeight);
    const atStart = scrollY <= 24;
    const atEnd = scrollY >= maxScrollY - 24;
    const crossesChapter = direction === 'next' ? atEnd : atStart;
    const targetChapter = direction === 'next' ? chapterIndex + 1 : chapterIndex - 1;
    if (crossesChapter && (targetChapter < 0 || targetChapter >= reader.chapters.length)) {
      if (direction === 'next' && isStreaming && !streamDoneRef.current) {
        pendingPageAdvance.current = { y: scrollY + pageHeight, previousContentHeight: contentHeight };
        void loadNextTextWindow().then((loaded) => {
          if (!loaded) pendingPageAdvance.current = null;
        });
      }
      return;
    }

    const width = pageMetrics.current.viewportWidth || 360;
    const outgoingX = direction === 'next' ? -width : width;
    const incomingX = -outgoingX;
    const targetY = direction === 'next'
      ? Math.min(maxScrollY, scrollY + pageHeight)
      : Math.max(0, scrollY - pageHeight);
    pageTurnBusy.current = true;
    Animated.timing(pageTransitionX, { toValue: outgoingX, duration: 150, useNativeDriver: true }).start(({ finished }) => {
      if (!finished) {
        pageTurnBusy.current = false;
        return;
      }
      if (crossesChapter) {
        void goChapter(targetChapter, direction === 'previous').then((changed) => {
          if (!changed) {
            pageTurnBusy.current = false;
            pageTransitionX.setValue(0);
            return;
          }
          pageTransitionX.setValue(incomingX);
          setTimeout(() => {
            Animated.timing(pageTransitionX, { toValue: 0, duration: 170, useNativeDriver: true })
              .start(() => { pageTurnBusy.current = false; });
          }, 90);
        });
      } else {
        pageMetrics.current.scrollY = targetY;
        scroll.current?.scrollToOffset({ offset: targetY, animated: false });
        pageTransitionX.setValue(incomingX);
        Animated.timing(pageTransitionX, { toValue: 0, duration: 170, useNativeDriver: true })
          .start(() => { pageTurnBusy.current = false; });
      }
    });
  };

  const onPageTouchStart = (event: { nativeEvent: { pageX: number; pageY: number } }) => {
    if (closingRef.current) return;
    touchStart.current = {
      pageX: event.nativeEvent.pageX,
      pageY: event.nativeEvent.pageY,
      startedAt: Date.now(),
    };
  };

  const onPageTouchEnd = (event: { nativeEvent: { pageX: number; pageY: number } }) => {
    const start = touchStart.current;
    touchStart.current = null;
    if (!start || closingRef.current) return;
    const action = classifyReaderTouch({
      start: { x: start.pageX, y: start.pageY, startedAt: start.startedAt },
      end: { x: event.nativeEvent.pageX, y: event.nativeEvent.pageY, endedAt: Date.now() },
      width: pageMetrics.current.viewportWidth,
      allowSwipe: pageTurnMode === 'tap',
    });
    if (action === 'previous' || action === 'next') turnPage(action);
    else if (action === 'toggle-menu') setShowChrome((visible) => !visible);
  };

  return (
    <View style={[
      styles.reader,
      darkMode && styles.readerDark,
      { paddingTop: safeTopInset, paddingBottom: insets.bottom },
    ]}>
      {showChrome ? (
        <View style={[styles.header, styles.readerMenuHeader, darkMode && styles.headerDark, darkMode && styles.readerMenuHeaderDark]}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={closing ? '正在保存阅读进度' : '保存进度并返回'}
            accessibilityState={{ disabled: closing }}
            disabled={closing}
            style={[styles.readerHeaderButton, darkMode && styles.readerControlDark]}
            onPress={() => { void closeReader(); }}
          >
            {closing ? <ActivityIndicator size="small" color={darkMode ? '#c7b7a6' : '#7c5c49'} />
              : <Text style={[styles.readerHeaderGlyph, darkMode && styles.textDarkSecondary]}>‹</Text>}
          </Pressable>
          <View style={styles.readerHeaderTitle}>
            <Text style={[styles.readerBook, darkMode && styles.textDarkPrimary]} numberOfLines={1}>{book.title}</Text>
            <Text style={[styles.readerHeaderMeta, darkMode && styles.textDarkMuted]} numberOfLines={1}>
              {closing ? '正在保存阅读进度…' : currentChapter.title}
            </Text>
          </View>
          {onAddToShelf ? <Pressable
            accessibilityRole="button"
            accessibilityLabel={isOnShelf ? '已在书架' : '加入书架'}
            disabled={isOnShelf || addingToShelf || closing}
            style={[styles.directoryButton, { paddingHorizontal: 8 }, darkMode && styles.readerControlDark]}
            onPress={() => { void addToShelf(); }}
          >
            <Text style={[styles.directoryButtonText, darkMode && styles.textDarkSecondary]}>
              {isOnShelf ? '已在书架' : addingToShelf ? '保存中…' : '加入书架'}
            </Text>
          </Pressable> : null}
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="阅读设置"
            disabled={closing}
            style={[styles.readerSettingsHeaderButton, darkMode && styles.readerControlDark]}
            onPress={() => setShowReaderSettings(true)}
          >
            <Text style={[styles.readerSettingsHeaderText, darkMode && styles.textDarkSecondary]}>Aa</Text>
          </Pressable>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="章节目录"
            disabled={closing}
            style={[styles.directoryButton, darkMode && styles.readerControlDark]}
            onPress={() => setShowDirectory(true)}
          >
            <Text style={[styles.directoryButtonText, darkMode && styles.textDarkSecondary]}>目录</Text>
          </Pressable>
        </View>
      ) : (
        <View pointerEvents="none" style={styles.readerMinimalHeader}>
          <Text style={[styles.readerChapterBadge, darkMode && styles.readerChapterBadgeDark]} numberOfLines={1}>
            {currentChapter.title}
          </Text>
        </View>
      )}
      <Animated.View
        pointerEvents={closing ? 'none' : 'auto'}
        style={[styles.readerContentViewport, { transform: [{ translateX: pageTransitionX }] }]}
      >
        <FlatList
          key={`${book.id}-${chapterIndex}`}
          ref={scroll}
          style={styles.readerScroll}
          contentContainerStyle={[styles.chapterContent, darkMode && styles.chapterContentDark]}
          data={readerBlocks}
          keyExtractor={(_, index) => `${chapterIndex}-${index}`}
          initialNumToRender={10}
          maxToRenderPerBatch={10}
          windowSize={7}
          accessibilityLabel="阅读正文，点按屏幕中央显示菜单，点按左右两侧翻页"
          onEndReached={isStreaming && pageTurnMode === 'scroll' && !streamDone ? () => { void loadNextTextWindow(); } : undefined}
          onEndReachedThreshold={0.65}
          onViewableItemsChanged={onViewableItemsChanged}
          viewabilityConfig={viewabilityConfig}
          renderItem={({ item, index }) => (
            <Text onLayout={() => {
              if (index === readerBlocks.length - 1) {
                lastBlockLaidOut.current = true;
                restorePositionIfReady();
              }
            }} style={[
              styles.chapterBody,
              darkMode && styles.chapterBodyDark,
              { fontSize, lineHeight, marginBottom: item.paragraphEnd ? lineHeight : 0 },
            ]}>{item.text}</Text>
          )}
          ListHeaderComponent={(
            <>
              <Text style={[styles.chapterEyebrow, darkMode && styles.textDarkMuted]}>第 {String(chapterIndex + 1).padStart(2, '0')} 章</Text>
              <Text style={[styles.chapterTitle, darkMode && styles.textDarkPrimary]}>{currentChapter.title}</Text>
              <View style={[styles.chapterDivider, darkMode && styles.chapterDividerDark]} />
            </>
          )}
          onLayout={(event) => {
            pageMetrics.current.viewportHeight = event.nativeEvent.layout.height;
            pageMetrics.current.viewportWidth = event.nativeEvent.layout.width;
            if (benchmarkLayoutChapter.current !== chapterIndex) {
              benchmarkLayoutChapter.current = chapterIndex;
              readerBenchmark('viewport-layout', {
                bookId: book.id,
                chapterIndex,
                widthDp: event.nativeEvent.layout.width,
                heightDp: event.nativeEvent.layout.height,
                renderedBlocks: readerBlocks.length,
              });
            }
            restorePositionIfReady();
          }}
          onContentSizeChange={(_, height) => {
            pageMetrics.current.contentHeight = height;
            if (height > 0 && !restorePending.current) pageTurnReady.current = true;
            if (restorePending.current) restorePositionIfReady(height);
            const advance = pendingPageAdvance.current;
            if (advance && height > advance.previousContentHeight) {
              pendingPageAdvance.current = null;
              const target = Math.min(advance.y, Math.max(0, height - pageMetrics.current.viewportHeight));
              pageMetrics.current.scrollY = target;
              scroll.current?.scrollToOffset({ offset: target, animated: false });
            }
          }}
          onScroll={(event) => onScroll(event.nativeEvent.contentOffset.y)}
          scrollEventThrottle={16}
          scrollEnabled={!closing && pageTurnMode === 'scroll'}
          showsVerticalScrollIndicator={false}
          onTouchStart={onPageTouchStart}
          onTouchEnd={onPageTouchEnd}
          onTouchCancel={() => { touchStart.current = null; }}
          ListFooterComponent={isStreaming && streamLoading ? <ActivityIndicator color="#b64c3d" /> : null}
        />
      </Animated.View>
      {error ? <Text style={styles.error}>{error}</Text> : null}
      {chapterBusy ? <View style={styles.busy}><ActivityIndicator color="#b64c3d" size="large" /></View> : null}
      {showChrome ? (
        <View style={[styles.readerDock, styles.readerMenuDock, darkMode && styles.readerDockDark]}>
          <View style={styles.chapterControls}>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="上一章"
                style={({ pressed }) => [styles.chapterStep, darkMode && styles.readerControlDark, chapterIndex === 0 && styles.chapterStepDisabled, darkMode && chapterIndex === 0 && styles.chapterStepDisabledDark, pressed && styles.pressed]}
                onPress={() => void goChapter(chapterIndex - 1)}
                disabled={chapterIndex === 0 || chapterBusy || closing}
              >
                <Text style={[styles.chapterStepGlyph, darkMode && styles.textDarkSecondary, chapterIndex === 0 && styles.disabledText]}>‹</Text>
                <Text style={[styles.chapterStepText, darkMode && styles.textDarkSecondary, chapterIndex === 0 && styles.disabledText]}>上一章</Text>
              </Pressable>
              <View style={[styles.readerProgressSummary, darkMode && styles.readerControlDark]}>
                <Text style={[styles.counter, darkMode && styles.textDarkSecondary]}>{chapterIndex + 1} / {reader.chapters.length}</Text>
                <Text style={[
                  styles.readerSaveStatus,
                  darkMode && styles.textDarkMuted,
                  progressSaveStatus === 'error' && styles.readerSaveStatusError,
                  darkMode && progressSaveStatus === 'error' && styles.readerSaveStatusErrorDark,
                ]}>
                  {progressSaveStatus === 'saving' ? '保存中' : progressSaveStatus === 'saved' ? '已保存' : progressSaveStatus === 'error' ? '待重试' : '自动记忆'}
                </Text>
              </View>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="下一章"
                style={({ pressed }) => [styles.chapterStep, darkMode && styles.readerControlDark, chapterIndex >= reader.chapters.length - 1 && styles.chapterStepDisabled, darkMode && chapterIndex >= reader.chapters.length - 1 && styles.chapterStepDisabledDark, pressed && styles.pressed]}
                onPress={() => void goChapter(chapterIndex + 1)}
                disabled={chapterIndex >= reader.chapters.length - 1 || chapterBusy || closing}
              >
                <Text style={[styles.chapterStepText, darkMode && styles.textDarkSecondary]}>下一章</Text>
                <Text style={[styles.chapterStepGlyph, darkMode && styles.textDarkSecondary]}>›</Text>
              </Pressable>
          </View>
        </View>
      ) : (
        <View pointerEvents="none" style={styles.readerMinimalFooter}>
          <Text style={[styles.readerClockBadge, darkMode && styles.readerClockBadgeDark]}>{readerClock}</Text>
        </View>
      )}
      <Modal visible={showDirectory} transparent animationType="slide" onRequestClose={() => setShowDirectory(false)}>
        <View style={styles.modalBackdrop}>
          <View style={[styles.modalCard, darkMode && styles.modalCardDark]}>
            <View style={[styles.modalHeader, darkMode && styles.modalHeaderDark]}>
              <View>
                <Text style={[styles.modalTitle, darkMode && styles.textDarkPrimary]}>章节目录</Text>
                <Text style={[styles.modalCaption, darkMode && styles.textDarkMuted]}>{book.title}</Text>
              </View>
              <Pressable style={[styles.closeButton, darkMode && styles.readerControlDark]} onPress={() => setShowDirectory(false)}><Text style={[styles.closeButtonText, darkMode && styles.textDarkSecondary]}>关闭</Text></Pressable>
            </View>
            <FlatList
              style={styles.flexList}
              data={reader.chapters}
              keyExtractor={(_, index) => String(index)}
              showsVerticalScrollIndicator={false}
              renderItem={({ item, index }) => (
                <Pressable style={[styles.chapterRow, darkMode && styles.chapterRowDark]} onPress={() => void goChapter(index)} disabled={chapterBusy}>
                  <Text style={[styles.directoryIndex, darkMode && styles.textDarkMuted, index === chapterIndex && styles.selected]}>{String(index + 1).padStart(2, '0')}</Text>
                  <Text style={[styles.chapterRowTitle, darkMode && styles.textDarkSecondary, index === chapterIndex && styles.selected]} numberOfLines={1}>{item.title}</Text>
                  {index === chapterIndex ? <Text style={styles.readingTag}>正在读</Text> : <Text style={styles.chapterRowArrow}>›</Text>}
                </Pressable>
              )}
            />
          </View>
        </View>
      </Modal>
      <Modal visible={showReaderSettings} transparent animationType="slide" onRequestClose={() => setShowReaderSettings(false)}>
        <View style={styles.modalBackdrop}>
          <View style={[styles.settingsCard, darkMode && styles.modalCardDark]}>
            <View style={[styles.modalHeader, darkMode && styles.modalHeaderDark]}>
              <View>
                <Text style={[styles.modalTitle, darkMode && styles.textDarkPrimary]}>阅读设置</Text>
                <Text style={[styles.modalCaption, darkMode && styles.textDarkMuted]}>按你的习惯调整阅读体验</Text>
              </View>
              <Pressable style={[styles.closeButton, darkMode && styles.readerControlDark]} onPress={() => setShowReaderSettings(false)}><Text style={[styles.closeButtonText, darkMode && styles.textDarkSecondary]}>完成</Text></Pressable>
            </View>
            <View style={[styles.previewCard, darkMode && styles.previewCardDark]}>
              <Text style={[styles.previewEyebrow, darkMode && styles.textDarkMuted]}>阅读预览</Text>
              <Text style={[styles.previewText, darkMode && styles.chapterBodyDark, { fontSize: Math.min(fontSize, 20), lineHeight: Math.round(Math.min(fontSize, 20) * lineSpacing) }]}>好的故事值得慢慢读。你可以在这里调整文字大小和行间距。</Text>
            </View>
            <View style={[styles.settingRow, darkMode && styles.settingRowDark]}>
              <View style={styles.settingCopy}>
                <Text style={[styles.settingTitle, darkMode && styles.textDarkPrimary]}>深色模式</Text>
                <Text style={[styles.settingCaption, darkMode && styles.textDarkMuted]}>夜间阅读时减少屏幕亮度感</Text>
              </View>
              <Pressable
                accessibilityRole="switch"
                accessibilityState={{ checked: darkMode }}
                accessibilityLabel="深色模式"
                style={[styles.themeSwitch, darkMode && styles.themeSwitchOn]}
                onPress={() => changeReaderPreferences({ darkMode: !darkMode })}
              >
                <View style={[styles.themeSwitchThumb, darkMode && styles.themeSwitchThumbOn]} />
              </Pressable>
            </View>
            <View style={styles.settingSection}>
              <View style={styles.settingSectionHeading}>
                <Text style={[styles.settingTitle, darkMode && styles.textDarkPrimary]}>字号</Text>
                <Text style={[styles.settingValue, darkMode && styles.textDarkMuted]}>{fontSize}</Text>
              </View>
              <View style={styles.fontAdjustRow}>
                <Pressable accessibilityLabel="减小字号" style={[styles.adjustButton, darkMode && styles.readerControlDark]} onPress={() => adjustFontSize(-1)}><Text style={[styles.adjustButtonSmall, darkMode && styles.textDarkSecondary]}>A−</Text></Pressable>
                <View style={[styles.adjustTrack, darkMode && styles.adjustTrackDark]}><View style={[styles.adjustTrackFill, { width: `${((fontSize - 14) / 16) * 100}%` }]} /></View>
                <Pressable accessibilityLabel="增大字号" style={[styles.adjustButton, darkMode && styles.readerControlDark]} onPress={() => adjustFontSize(1)}><Text style={[styles.adjustButtonLarge, darkMode && styles.textDarkSecondary]}>A＋</Text></Pressable>
              </View>
            </View>
            <View style={styles.settingSection}>
              <View style={styles.settingSectionHeading}>
                <Text style={[styles.settingTitle, darkMode && styles.textDarkPrimary]}>行间距</Text>
                <Text style={[styles.settingValue, darkMode && styles.textDarkMuted]}>{lineSpacing.toFixed(1)}</Text>
              </View>
              <View style={styles.spacingOptions}>
                {([{ value: 1.7, label: '紧凑' }, { value: 1.9, label: '标准' }, { value: 2.1, label: '宽松' }] as const).map((option) => {
                  const selected = lineSpacing === option.value;
                  return (
                    <Pressable key={option.value} style={[styles.spacingOption, darkMode && styles.readerControlDark, selected && styles.spacingOptionSelected, selected && darkMode && styles.spacingOptionSelectedDark]} onPress={() => changeReaderPreferences({ lineSpacing: option.value })}>
                      <Text style={[styles.spacingOptionTitle, darkMode && styles.textDarkSecondary, selected && styles.spacingOptionTitleSelected]}>{option.label}</Text>
                      <Text style={[styles.spacingOptionValue, darkMode && styles.textDarkMuted, selected && styles.spacingOptionTitleSelected]}>{option.value.toFixed(1)}</Text>
                    </Pressable>
                  );
                })}
              </View>
            </View>
            <View style={styles.settingSection}>
              <View style={styles.settingSectionHeading}>
                <Text style={[styles.settingTitle, darkMode && styles.textDarkPrimary]}>翻页方式</Text>
                <Text style={[styles.settingValue, darkMode && styles.textDarkMuted]}>{pageTurnMode === 'scroll' ? '滚动' : '点击翻页'}</Text>
              </View>
              <View style={styles.spacingOptions}>
                {([{ value: 'scroll', label: '滚动阅读', caption: '上下滑动' }, { value: 'tap', label: '左右翻页', caption: '左右滑动或点边缘' }] as const).map((option) => {
                  const selected = pageTurnMode === option.value;
                  return (
                    <Pressable key={option.value} style={[styles.pageModeOption, darkMode && styles.readerControlDark, selected && styles.spacingOptionSelected, selected && darkMode && styles.spacingOptionSelectedDark]} onPress={() => changeReaderPreferences({ pageTurnMode: option.value })}>
                      <Text style={[styles.spacingOptionTitle, darkMode && styles.textDarkSecondary, selected && styles.spacingOptionTitleSelected]}>{option.label}</Text>
                      <Text style={[styles.spacingOptionValue, darkMode && styles.textDarkMuted, selected && styles.spacingOptionTitleSelected]}>{option.caption}</Text>
                    </Pressable>
                  );
                })}
              </View>
            </View>
            <Text style={[styles.settingsFootnote, darkMode && styles.textDarkMuted]}>设置会自动保存，并在下次阅读时继续使用</Text>
          </View>
        </View>
      </Modal>
    </View>
  );
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function formatReaderClock(date: Date): string {
  return `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;
}
