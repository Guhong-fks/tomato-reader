import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  AppState,
  Animated,
  BackHandler,
  FlatList,
  Image,
  Pressable,
  Platform,
  StatusBar as NativeStatusBar,
  Text,
  View,
  type FlatListProps,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import type { Book } from './libraryRepository';
import type { Progress, ReaderPreferences } from './libraryRepository';
import type { BookReaderChapter, BookReaderSession } from './bookReader';
import type { ChapterImage } from './epub';
import { createReaderBlocks, type ReaderBlock } from './readerBlocks';
import { styles } from './appStyles';
import { readerBenchmark } from './readerBenchmark';
import ReaderDirectoryModal from './ReaderDirectoryModal';
import ReaderSettingsModal from './ReaderSettingsModal';
import { useReaderGestures } from './useReaderGestures';
import { useReaderPreferences } from './useReaderPreferences';
import { useReaderProgress } from './useReaderProgress';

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

type ContinuousChapter = { index: number; chapter: BookReaderChapter };
type BodyBlock = ReaderBlock | ChapterImage;
type ContinuousItem =
  | { kind: 'heading'; key: string; chapterIndex: number; title: string }
  | { kind: 'body'; key: string; chapterIndex: number; block: BodyBlock };

function chapterBlocks(chapter: BookReaderChapter): BodyBlock[] {
  return chapter.parts?.flatMap<BodyBlock>((part) => part.kind === 'image' ? [part] : createReaderBlocks(part.text))
    ?? createReaderBlocks(chapter.text);
}

function ReaderIllustration({ image, darkMode, onLayout }: { image: ChapterImage; darkMode: boolean; onLayout(): void }) {
  const [result, setResult] = useState<{ image: ChapterImage; source: ReturnType<ChapterImage['load']> | null }>();
  useEffect(() => {
    try { setResult({ image, source: image.load() }); }
    catch { setResult({ image, source: null }); }
  }, [image]);
  if (result?.image !== image) return <View style={{ height: 48 }} />;
  const { source } = result;
  if (!source) return <Text onLayout={onLayout} style={[styles.chapterBody, darkMode && styles.chapterBodyDark]}>
    {image.alt ? `图片无法显示：${image.alt}` : '图片无法显示'}
  </Text>;
  const isSmallIcon = source.width < 120 && source.height < 120;
  return <Image accessible accessibilityLabel={image.alt || '书籍插图'} source={{ uri: source.uri }} resizeMode="contain" resizeMethod="resize"
    style={isSmallIcon
      ? { width: source.width, height: source.height, alignSelf: 'center', marginVertical: 12 }
      : { width: '100%', aspectRatio: source.width / source.height, maxHeight: 840, marginVertical: 12 }}
    onLayout={onLayout} onError={() => setResult({ image, source: null })} />;
}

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
  const { preferences, changeReaderPreferences } = useReaderPreferences({
    initialPreferences,
    onPreferencesChange,
    onError,
  });
  const [showDirectory, setShowDirectory] = useState(false);
  const [showReaderSettings, setShowReaderSettings] = useState(false);
  const [showChrome, setShowChrome] = useState(false);
  const [readerClock, setReaderClock] = useState(() => formatReaderClock(new Date()));
  const [chapterBusy, setChapterBusy] = useState(false);
  const [closing, setClosing] = useState(false);
  const [addingToShelf, setAddingToShelf] = useState(false);
  const shelfSaveInFlight = useRef(false);
  const [streamBlocks, setStreamBlocks] = useState<ReaderBlock[]>(() => reader.loadNextTextWindow
    ? createReaderBlocks(initialChapter.text, initialChapter.textOffset ?? initialChapter.startTextOffset ?? initialProgress.textOffset ?? 0, initialChapter.crlfOffsets) : []);
  const [continuousChapters, setContinuousChapters] = useState<ContinuousChapter[]>([
    { index: initialProgress.chapterIndex, chapter: initialChapter },
  ]);
  const continuousChaptersRef = useRef(continuousChapters);
  const chapterStartY = useRef(new Map<number, number>([[initialProgress.chapterIndex, 0]]));
  const continuousLayoutActive = useRef(initialPreferences.pageTurnMode === 'scroll' && !reader.loadNextTextWindow);
  const continuousGeneration = useRef(0);
  const adjacentLoads = useRef(new Map<number, number>());
  const pendingContinuousLayout = useRef<{
    direction: 'previous' | 'next';
    chapterIndex: number;
    previousContentHeight: number;
    lastHandledHeight: number;
    generation: number;
    settleTimer?: ReturnType<typeof setTimeout>;
  } | null>(null);
  const userDragging = useRef(false);
  const [continuousListVersion, setContinuousListVersion] = useState(0);
  const [loadingNextContinuousChapter, setLoadingNextContinuousChapter] = useState(false);
  const [streamDone, setStreamDone] = useState(initialChapter.textDone ?? true);
  const [streamLoading, setStreamLoading] = useState(false);
  const scroll = useRef<FlatList<BodyBlock | ContinuousItem>>(null);
  const pageTransitionX = useRef(new Animated.Value(0)).current;
  const pageTurnBusy = useRef(false);
  const closingRef = useRef(false);
  const activeChapterIndex = useRef(initialProgress.chapterIndex);
  const restoreLastPage = useRef(false);
  const pageTurnReady = useRef(false);
  const pageMetrics = useRef({ viewportHeight: 0, viewportWidth: 0, contentHeight: 0, scrollY: initialProgress.scrollY });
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
  const onViewableItemsChanged = useRef<NonNullable<FlatListProps<BodyBlock | ContinuousItem>['onViewableItemsChanged']>>(({ viewableItems }) => {
    if (restorePending.current || pendingContinuousLayout.current || closingRef.current) return;
    const firstVisible = viewableItems.filter((item) => item.isViewable && item.index !== null)
      .sort((left, right) => (left.index ?? 0) - (right.index ?? 0))[0];
    if (firstVisible) {
      const item = firstVisible.item as BodyBlock | ContinuousItem;
      const visibleChapterIndex = 'chapterIndex' in item ? item.chapterIndex : activeChapterIndex.current;
      if (continuousLayoutActive.current && visibleChapterIndex !== activeChapterIndex.current) {
        activeChapterIndex.current = visibleChapterIndex;
        setChapterIndex(visibleChapterIndex);
        const visibleChapter = continuousChaptersRef.current.find((entry) => entry.index === visibleChapterIndex);
        if (visibleChapter) setCurrentChapter(visibleChapter.chapter);
        visibleTextOffset.current = 0;
        saveVisibleProgress.current();
      }
      const visibleBlock = 'chapterIndex' in item ? item.kind === 'body' ? item.block : undefined : item;
      if (!visibleBlock || 'kind' in visibleBlock) return;
      visibleTextOffset.current = visibleBlock.textOffset;
      if (reader.loadNextTextWindow) saveVisibleProgress.current();
      if (benchmarkVisibleChapter.current !== visibleChapterIndex) {
        benchmarkVisibleChapter.current = visibleChapterIndex;
        readerBenchmark('first-visible', {
          bookId: book.id,
          chapterIndex: visibleChapterIndex,
          textOffset: visibleBlock.textOffset,
          firstBlockChars: visibleBlock.text.length,
        });
      }
    }
  }).current;

  const { darkMode, fontSize, lineSpacing, pageTurnMode } = preferences;
  const lineHeight = Math.round(fontSize * lineSpacing);
  const isStreaming = Boolean(reader.loadNextTextWindow);
  const readerBlocks = useMemo(() => isStreaming ? streamBlocks : chapterBlocks(currentChapter),
    [currentChapter, isStreaming, streamBlocks]);
  const continuousItems = useMemo<ContinuousItem[]>(() => continuousChapters.flatMap(({ index, chapter }) => [
    { kind: 'heading' as const, key: `${index}:heading`, chapterIndex: index, title: chapter.title },
    ...chapterBlocks(chapter).map((block, blockIndex) => ({
      kind: 'body' as const,
      key: `${index}:body:${blockIndex}`,
      chapterIndex: index,
      block,
    })),
  ]), [continuousChapters]);

  const currentProgress = useCallback((): Progress => restorePending.current ? { ...progressBeforeRestore.current } : ({
    chapterIndex: activeChapterIndex.current,
    scrollY: isStreaming ? 0 : Math.max(0, pageMetrics.current.scrollY
      - (continuousLayoutActive.current ? chapterStartY.current.get(activeChapterIndex.current) ?? 0 : 0)),
    textOffset: isStreaming ? visibleTextOffset.current : 0,
  }), [isStreaming]);
  const { progressSaveStatus, scheduleProgressSave, flushProgress, markProgressSaveError } = useReaderProgress({
    bookId: book.id, onError, toStoredProgress: reader.toStoredProgress,
  });
  saveVisibleProgress.current = () => scheduleProgressSave(currentProgress());

  useEffect(() => {
    const updateClock = () => setReaderClock(formatReaderClock(new Date()));
    const timer = setInterval(updateClock, 30000);
    return () => clearInterval(timer);
  }, []);

  const goChapter = useCallback(async (index: number, openAtEnd = false): Promise<boolean> => {
    if (index < 0 || index >= reader.chapters.length || chapterBusy || closingRef.current) return false;
    const operationGeneration = readerGeneration.current;
    continuousGeneration.current += 1;
    adjacentLoads.current.clear();
    pendingContinuousLayout.current = null;
    setLoadingNextContinuousChapter(false);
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
      const chapterSection = { index, chapter: next };
      continuousChaptersRef.current = [chapterSection];
      setContinuousChapters([chapterSection]);
      chapterStartY.current = new Map([[index, 0]]);
      setContinuousListVersion((version) => version + 1);
      continuousLayoutActive.current = pageTurnMode === 'scroll' && !isStreaming;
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
  }, [chapterBusy, currentProgress, flushProgress, isStreaming, onError, pageTurnMode, reader, scheduleProgressSave]);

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

  const loadAdjacentChapter = useCallback(async (direction: 'previous' | 'next') => {
    if (!continuousLayoutActive.current || closingRef.current || chapterBusy || pageMetrics.current.contentHeight <= 0) return;
    const current = continuousChaptersRef.current;
    const targetIndex = direction === 'next'
      ? Math.max(...current.map((chapter) => chapter.index)) + 1
      : Math.min(...current.map((chapter) => chapter.index)) - 1;
    if (targetIndex < 0 || targetIndex >= reader.chapters.length || adjacentLoads.current.has(targetIndex)) return;

    const generation = continuousGeneration.current;
    adjacentLoads.current.set(targetIndex, generation);
    if (direction === 'next') setLoadingNextContinuousChapter(true);
    try {
      const chapter = await reader.loadChapter(targetIndex);
      if (closingRef.current || generation !== continuousGeneration.current || !continuousLayoutActive.current) return;
      if (continuousChaptersRef.current.some((entry) => entry.index === targetIndex)) return;
      const previousContentHeight = pageMetrics.current.contentHeight;
      if (pendingContinuousLayout.current?.settleTimer) {
        clearTimeout(pendingContinuousLayout.current.settleTimer);
      }
      pendingContinuousLayout.current = {
        direction,
        chapterIndex: targetIndex,
        previousContentHeight,
        lastHandledHeight: previousContentHeight,
        generation,
      };
      if (direction === 'next') chapterStartY.current.set(targetIndex, previousContentHeight);
      else chapterStartY.current.set(targetIndex, 0);
      const next = [...continuousChaptersRef.current, { index: targetIndex, chapter }]
        .sort((left, right) => left.index - right.index);
      continuousChaptersRef.current = next;
      setContinuousChapters(next);
    } catch (e) {
      if (!closingRef.current && generation === continuousGeneration.current) onError(message(e));
    } finally {
      if (adjacentLoads.current.get(targetIndex) === generation) adjacentLoads.current.delete(targetIndex);
      if (direction === 'next' && generation === continuousGeneration.current) setLoadingNextContinuousChapter(false);
    }
  }, [chapterBusy, onError, reader]);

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
    if (continuousLayoutActive.current && userDragging.current && y <= 24
      && Math.min(...continuousChaptersRef.current.map((chapter) => chapter.index)) > 0) {
      userDragging.current = false;
      void loadAdjacentChapter('previous');
    }
  }, [book.id, chapterIndex, currentProgress, isStreaming, loadAdjacentChapter, scheduleProgressSave]);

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
      markProgressSaveError();
      setChapterBusy(false);
      pageTurnBusy.current = false;
      pageTurnReady.current = pageMetrics.current.contentHeight > 0;
      onError(`阅读进度保存失败，仍停留在阅读页：${message(e)}`);
      return;
    }
    onClose();
  }, [currentProgress, flushProgress, markProgressSaveError, onClose, onError, scheduleProgressSave]);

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
        markProgressSaveError();
        onError(`阅读进度保存失败：${message(e)}`);
      });
    });
    return () => subscription.remove();
  }, [currentProgress, flushProgress, markProgressSaveError, onError, scheduleProgressSave]);

  const turnPage = useCallback((direction: 'previous' | 'next') => {
    if (closingRef.current || !pageTurnReady.current || pageTurnBusy.current || chapterBusy) return;
    const { viewportHeight, contentHeight, scrollY } = pageMetrics.current;
    const pageHeight = Math.max(viewportHeight, 240);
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
  }, [chapterBusy, chapterIndex, goChapter, isStreaming, loadNextTextWindow, pageTransitionX, reader.chapters.length]);

  const getViewportWidth = useCallback(() => pageMetrics.current.viewportWidth, []);
  const toggleChrome = useCallback(() => setShowChrome((visible) => !visible), []);
  const handleReaderPreferencesChange = useCallback((patch: Partial<ReaderPreferences>) => {
    const nextMode = patch.pageTurnMode ?? pageTurnMode;
    if (nextMode !== pageTurnMode) {
      const activeIndex = activeChapterIndex.current;
      const scrollY = currentProgress().scrollY;
      const activeChapter = continuousChaptersRef.current.find((entry) => entry.index === activeIndex)
        ?? { index: activeIndex, chapter: currentChapter };
      continuousGeneration.current += 1;
      adjacentLoads.current.clear();
      pendingContinuousLayout.current = null;
      continuousChaptersRef.current = [activeChapter];
      setContinuousChapters([activeChapter]);
      chapterStartY.current = new Map([[activeIndex, 0]]);
      continuousLayoutActive.current = nextMode === 'scroll' && !isStreaming;
      setContinuousListVersion((version) => version + 1);
      setLoadingNextContinuousChapter(false);
      userDragging.current = false;
      pageMetrics.current.contentHeight = 0;
      pageMetrics.current.scrollY = scrollY;
      restoreTargetY.current = scrollY;
      restorePending.current = true;
      lastBlockLaidOut.current = false;
      progressBeforeRestore.current = { chapterIndex: activeIndex, scrollY, textOffset: visibleTextOffset.current };
      pageTurnReady.current = false;
    }
    changeReaderPreferences(patch);
  }, [changeReaderPreferences, currentChapter, currentProgress, isStreaming, pageTurnMode]);
  const gestureHandlers = useReaderGestures({
    allowSwipe: pageTurnMode === 'tap',
    allowEdgeTap: pageTurnMode === 'tap',
    closingRef,
    getViewportWidth,
    onTurnPage: turnPage,
    onToggleMenu: toggleChrome,
  });
  const isContinuousScroll = continuousLayoutActive.current && pageTurnMode === 'scroll' && !isStreaming;
  const listData: Array<BodyBlock | ContinuousItem> = isContinuousScroll ? continuousItems : readerBlocks;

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
          key={`${book.id}-${continuousListVersion}-${pageTurnMode}`}
          ref={scroll}
          style={styles.readerScroll}
          contentContainerStyle={[
            styles.chapterContent,
            darkMode && styles.chapterContentDark,
            isContinuousScroll && { paddingTop: 0, paddingBottom: 0 },
          ]}
          data={listData}
          keyExtractor={(item, index) => 'key' in item ? item.key : `${chapterIndex}-${index}`}
          initialNumToRender={pageTurnMode === 'tap' ? Math.min(Math.max(20, listData.length), 80) : 10}
          maxToRenderPerBatch={pageTurnMode === 'tap' ? 40 : 10}
          windowSize={pageTurnMode === 'tap' ? 21 : 7}
          accessibilityLabel="阅读正文，点按屏幕中央显示菜单，点按左右两侧翻页"
          onEndReached={isStreaming && pageTurnMode === 'scroll' && !streamDone
            ? () => { if (!restorePending.current && !closingRef.current) void loadNextTextWindow(); }
            : isContinuousScroll ? () => { if (!restorePending.current && !closingRef.current) void loadAdjacentChapter('next'); } : undefined}
          onEndReachedThreshold={0.65}
          onViewableItemsChanged={onViewableItemsChanged}
          viewabilityConfig={viewabilityConfig}
          renderItem={({ item, index }) => {
            if (isContinuousScroll && 'kind' in item && item.kind === 'heading') {
              return (
                <View style={{ paddingTop: 28 }}>
                  <Text style={[styles.chapterEyebrow, darkMode && styles.textDarkMuted]}>第 {String(item.chapterIndex + 1).padStart(2, '0')} 章</Text>
                  <Text style={[styles.chapterTitle, darkMode && styles.textDarkPrimary]}>{item.title}</Text>
                  <View style={[styles.chapterDivider, darkMode && styles.chapterDividerDark]} />
                </View>
              );
            }
            const block = 'chapterIndex' in item && item.kind === 'body' ? item.block : item as BodyBlock;
            const onLayout = () => {
              if (index === listData.length - 1) {
                lastBlockLaidOut.current = true;
                restorePositionIfReady();
              }
            };
            if ('kind' in block) return <ReaderIllustration image={block} darkMode={darkMode} onLayout={onLayout} />;
            return <Text onLayout={onLayout} style={[
              styles.chapterBody,
              darkMode && styles.chapterBodyDark,
              { fontSize, lineHeight, marginBottom: block.paragraphEnd ? lineHeight : 0 },
            ]}>{block.text}</Text>;
          }}
          ListHeaderComponent={!isContinuousScroll ? (
            <>
              <Text style={[styles.chapterEyebrow, darkMode && styles.textDarkMuted]}>第 {String(chapterIndex + 1).padStart(2, '0')} 章</Text>
              <Text style={[styles.chapterTitle, darkMode && styles.textDarkPrimary]}>{currentChapter.title}</Text>
              <View style={[styles.chapterDivider, darkMode && styles.chapterDividerDark]} />
            </>
          ) : null}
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
                renderedBlocks: listData.length,
              });
            }
            restorePositionIfReady();
          }}
          onContentSizeChange={(_, height) => {
            pageMetrics.current.contentHeight = height;
            const pending = pendingContinuousLayout.current;
            if (pending && pending.generation === continuousGeneration.current && height > pending.lastHandledHeight) {
              const addedHeight = height - pending.lastHandledHeight;
              pending.lastHandledHeight = height;
              if (pending.direction === 'previous') {
                for (const [index, startY] of chapterStartY.current) {
                  if (index > pending.chapterIndex) chapterStartY.current.set(index, startY + addedHeight);
                }
                chapterStartY.current.set(pending.chapterIndex, 0);
                const targetY = pageMetrics.current.scrollY + addedHeight;
                pageMetrics.current.scrollY = targetY;
                if (restorePending.current) restoreTargetY.current += addedHeight;
                scroll.current?.scrollToOffset({ offset: targetY, animated: false });
                if (pending.settleTimer) clearTimeout(pending.settleTimer);
                pending.settleTimer = setTimeout(() => {
                  if (pendingContinuousLayout.current === pending) {
                    pendingContinuousLayout.current = null;
                  }
                }, 350);
              } else {
                chapterStartY.current.set(pending.chapterIndex, pending.previousContentHeight);
                pendingContinuousLayout.current = null;
              }
            }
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
          onScrollBeginDrag={() => {
            userDragging.current = true;
            if (pendingContinuousLayout.current?.direction === 'previous') {
              if (pendingContinuousLayout.current.settleTimer) clearTimeout(pendingContinuousLayout.current.settleTimer);
              pendingContinuousLayout.current = null;
            }
          }}
          onScrollEndDrag={() => { userDragging.current = false; }}
          scrollEventThrottle={16}
          scrollEnabled={!closing && pageTurnMode === 'scroll'}
          showsVerticalScrollIndicator={false}
          onTouchStart={gestureHandlers.onPageTouchStart}
          onTouchEnd={gestureHandlers.onPageTouchEnd}
          onTouchCancel={gestureHandlers.onPageTouchCancel}
          ListFooterComponent={isStreaming && streamLoading || loadingNextContinuousChapter
            ? <ActivityIndicator color="#b64c3d" /> : null}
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
      <ReaderDirectoryModal
        visible={showDirectory}
        bookTitle={book.title}
        chapters={reader.chapters}
        chapterIndex={chapterIndex}
        chapterBusy={chapterBusy}
        darkMode={darkMode}
        onClose={() => setShowDirectory(false)}
        onSelectChapter={(index) => { void goChapter(index); }}
      />
      <ReaderSettingsModal
        visible={showReaderSettings}
        preferences={preferences}
        onClose={() => setShowReaderSettings(false)}
        onChangePreferences={handleReaderPreferencesChange}
      />
    </View>
  );
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function formatReaderClock(date: Date): string {
  return `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;
}
