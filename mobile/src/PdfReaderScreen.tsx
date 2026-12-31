import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  AppState,
  BackHandler,
  FlatList,
  Image,
  Modal,
  PixelRatio,
  Platform,
  Pressable,
  ScrollView,
  StatusBar as NativeStatusBar,
  StyleSheet,
  Text,
  TextInput,
  useWindowDimensions,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { File } from 'expo-file-system';

import { invalidatePdfSession, renderPdfPage } from '../modules/pdf-renderer';
import { loadPdfProgress, persistPdfProgress, type Book } from './libraryRepository';
import { useReaderHardware } from './useReaderHardware';
import {
  getPdfPageCacheFile,
  MAX_PDF_MEMORY_ENTRIES,
  pruneGlobalPdfCache,
  prunePdfBookCache,
} from './pdfPageCache';

type PdfReaderScreenProps = {
  book: Book;
  initialPageIndex: number;
  pageCount: number;
  darkMode: boolean;
  keepAwake?: boolean;
  customBrightness?: number | null;
  onClose(): void;
  onError(error: string): void;
};

type RenderedPageEntry = {
  uri: string;
  width: number;
  height: number;
  pageWidth: number;
  pageHeight: number;
  widthBucket: number;
};

const ZOOM_MIN = 1;
const ZOOM_MAX = 2.5;
const ZOOM_STEP = 0.25;

function widthBucketFor(viewportWidth: number, zoom: number): number {
  const ratio = Math.min(3, Math.max(1, PixelRatio.get() || 2));
  const raw = Math.round(viewportWidth * ratio * zoom);
  const clamped = Math.max(720, Math.min(2400, raw));
  return Math.ceil(clamped / 180) * 180;
}

export default function PdfReaderScreen({
  book,
  initialPageIndex,
  pageCount,
  darkMode,
  keepAwake = true,
  customBrightness = null,
  onClose,
  onError,
}: PdfReaderScreenProps) {
  useReaderHardware({ keepAwake, customBrightness });
  const insets = useSafeAreaInsets();
  const { width: windowWidth, height: windowHeight } = useWindowDimensions();
  const safeTopInset = Platform.OS === 'android'
    ? Math.max(insets.top, NativeStatusBar.currentHeight ?? 0)
    : insets.top;

  const safePageCount = Math.max(1, pageCount);
  const [pageIndex, setPageIndex] = useState(() => Math.max(0, Math.min(safePageCount - 1, initialPageIndex)));
  const [zoomScale, setZoomScale] = useState(1);
  const [showChrome, setShowChrome] = useState(false);
  const [showDirectory, setShowDirectory] = useState(false);
  const [jumpInput, setJumpInput] = useState('');
  const [jumpError, setJumpError] = useState('');
  const [renderedPages, setRenderedPages] = useState<Record<string, RenderedPageEntry>>({});
  const [pageErrors, setPageErrors] = useState<Record<number, string>>({});
  const [renderingPage, setRenderingPage] = useState<number | null>(null);
  const [nightMode, setNightMode] = useState(darkMode);

  const pageIndexRef = useRef(pageIndex);
  pageIndexRef.current = pageIndex;
  const sessionGeneration = useRef(0);
  const inFlightKeys = useRef(new Set<string>());
  const renderedPagesRef = useRef(renderedPages);
  renderedPagesRef.current = renderedPages;
  const lastTapRef = useRef(0);

  const currentWidthBucket = useMemo(
    () => widthBucketFor(Math.max(320, windowWidth), zoomScale),
    [windowWidth, zoomScale],
  );

  const saveProgress = useCallback((targetPage: number) => {
    void persistPdfProgress(book.id, {
      pageIndex: targetPage,
      pageCount: safePageCount,
    }).catch((err: unknown) => {
      onError(`保存阅读进度失败：${err instanceof Error ? err.message : String(err)}`);
    });
  }, [book.id, onError, safePageCount]);

  useEffect(() => {
    saveProgress(pageIndex);
  }, [pageIndex, saveProgress]);

  useEffect(() => {
    let active = true;
    void loadPdfProgress(book.id).then((saved) => {
      if (!active) return;
      if (saved.pageCount > 0 && saved.pageIndex >= 0 && saved.pageIndex < safePageCount) {
        setPageIndex(saved.pageIndex);
      }
    }).catch(() => {});
    return () => { active = false; };
  }, [book.id, safePageCount]);

  useEffect(() => {
    const subscription = AppState.addEventListener('change', (state) => {
      if (state !== 'active') {
        saveProgress(pageIndexRef.current);
      }
    });
    return () => subscription.remove();
  }, [saveProgress]);

  const handleClose = useCallback(() => {
    sessionGeneration.current += 1;
    invalidatePdfSession(book.id);
    saveProgress(pageIndexRef.current);
    onClose();
  }, [book.id, onClose, saveProgress]);

  useEffect(() => {
    const backSub = BackHandler.addEventListener('hardwareBackPress', () => {
      if (showDirectory) {
        setShowDirectory(false);
        return true;
      }
      handleClose();
      return true;
    });
    return () => backSub.remove();
  }, [handleClose, showDirectory]);

  useEffect(() => {
    return () => {
      sessionGeneration.current += 1;
      invalidatePdfSession(book.id);
    };
  }, [book.id]);

  const recordRenderedPage = useCallback((cacheKey: string, entry: RenderedPageEntry, keepPage: number) => {
    setRenderedPages((prev) => {
      const next: Record<string, RenderedPageEntry> = { ...prev, [cacheKey]: entry };
      const keys = Object.keys(next);
      if (keys.length > MAX_PDF_MEMORY_ENTRIES) {
        for (const key of keys) {
          if (Object.keys(next).length <= MAX_PDF_MEMORY_ENTRIES) break;
          if (!key.startsWith(`${keepPage}:`)) {
            delete next[key];
          }
        }
      }
      return next;
    });
    prunePdfBookCache(book.id, keepPage);
    pruneGlobalPdfCache(book.id);
  }, [book.id]);

  const requestPageRender = useCallback(async (
    targetPage: number,
    widthBucket: number,
    isPrimary: boolean,
    generation: number,
  ) => {
    if (targetPage < 0 || targetPage >= safePageCount) return;
    const cacheKey = `${targetPage}:${widthBucket}`;
    if (renderedPagesRef.current[cacheKey] || inFlightKeys.current.has(cacheKey)) return;

    // Check if disk cache already has this rendered page at the requested width bucket.
    try {
      const cachedFile = getPdfPageCacheFile(book.id, targetPage, widthBucket);
      if (cachedFile.exists && (cachedFile.size ?? 0) > 0) {
        if (generation !== sessionGeneration.current) return;
        recordRenderedPage(cacheKey, {
          uri: cachedFile.uri,
          width: widthBucket,
          height: Math.round(widthBucket * 1.414),
          pageWidth: widthBucket,
          pageHeight: Math.round(widthBucket * 1.414),
          widthBucket,
        }, pageIndexRef.current);
        setPageErrors((prev) => {
          if (!(targetPage in prev)) return prev;
          const next = { ...prev };
          delete next[targetPage];
          return next;
        });
        return;
      }
    } catch {
      /* Proceed to native render if cache check fails. */
    }

    const pdfFile = new File(book.uri);
    if (!pdfFile.exists) {
      if (isPrimary) {
        setPageErrors((prev) => ({ ...prev, [targetPage]: '本地 PDF 文件不存在，请返回书架后重新导入' }));
      }
      return;
    }

    inFlightKeys.current.add(cacheKey);
    if (isPrimary) setRenderingPage(targetPage);

    const requestId = `${book.id}-p${targetPage}-w${widthBucket}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    try {
      const outputFile = getPdfPageCacheFile(book.id, targetPage, widthBucket);
      const result = await renderPdfPage(
        book.id,
        book.uri,
        targetPage,
        widthBucket,
        outputFile.uri,
        requestId,
      );
      if (generation !== sessionGeneration.current) return;
      recordRenderedPage(cacheKey, {
        uri: result.uri,
        width: result.width,
        height: result.height,
        pageWidth: result.pageWidth,
        pageHeight: result.pageHeight,
        widthBucket,
      }, pageIndexRef.current);
      setPageErrors((prev) => {
        if (!(targetPage in prev)) return prev;
        const next = { ...prev };
        delete next[targetPage];
        return next;
      });
    } catch (error) {
      if (generation !== sessionGeneration.current) return;
      const msg = error instanceof Error ? error.message : String(error);
      if (!msg.includes('取消') && !msg.includes('切换') && !msg.includes('失效')) {
        setPageErrors((prev) => ({ ...prev, [targetPage]: msg }));
      }
    } finally {
      inFlightKeys.current.delete(cacheKey);
      if (isPrimary && generation === sessionGeneration.current) {
        setRenderingPage((current) => (current === targetPage ? null : current));
      }
    }
  }, [book.id, book.uri, recordRenderedPage, safePageCount]);

  useEffect(() => {
    const generation = sessionGeneration.current;
    void (async () => {
      await requestPageRender(pageIndex, currentWidthBucket, true, generation);
      if (generation !== sessionGeneration.current) return;
      // Prefetch only immediate neighbors at standard 1x resolution to bound memory/disk.
      const baseBucket = widthBucketFor(Math.max(320, windowWidth), 1);
      if (pageIndex + 1 < safePageCount) {
        await requestPageRender(pageIndex + 1, baseBucket, false, generation);
      }
      if (generation !== sessionGeneration.current) return;
      if (pageIndex - 1 >= 0) {
        await requestPageRender(pageIndex - 1, baseBucket, false, generation);
      }
    })();
  }, [currentWidthBucket, pageIndex, requestPageRender, safePageCount, windowWidth]);

  const goToPage = useCallback((target: number) => {
    const clamped = Math.max(0, Math.min(safePageCount - 1, target));
    if (clamped === pageIndexRef.current) return;
    sessionGeneration.current += 1;
    invalidatePdfSession(book.id);
    inFlightKeys.current.clear();
    setRenderingPage(null);
    setPageIndex(clamped);
  }, [book.id, safePageCount]);

  const retryCurrentPage = useCallback(() => {
    const target = pageIndexRef.current;
    const cacheKey = `${target}:${currentWidthBucket}`;
    setPageErrors((prev) => {
      const next = { ...prev };
      delete next[target];
      return next;
    });
    setRenderedPages((prev) => {
      const next = { ...prev };
      delete next[cacheKey];
      return next;
    });
    const generation = sessionGeneration.current;
    void requestPageRender(target, currentWidthBucket, true, generation);
  }, [currentWidthBucket, requestPageRender]);

  const handleSurfacePress = useCallback(() => {
    const now = Date.now();
    if (now - lastTapRef.current < 260) {
      lastTapRef.current = 0;
      setZoomScale((prev) => (prev > 1.05 ? 1 : 1.75));
      return;
    }
    lastTapRef.current = now;
    setShowChrome((prev) => !prev);
  }, []);

  const handleJumpSubmit = () => {
    const parsed = Number.parseInt(jumpInput.trim(), 10);
    if (!Number.isFinite(parsed) || parsed < 1 || parsed > safePageCount) {
      setJumpError(`请输入 1 到 ${safePageCount} 之间的页码`);
      return;
    }
    setJumpError('');
    setShowDirectory(false);
    goToPage(parsed - 1);
  };

  const currentKey = `${pageIndex}:${currentWidthBucket}`;
  const fallbackBaseKey = `${pageIndex}:${widthBucketFor(Math.max(320, windowWidth), 1)}`;
  const activeEntry = renderedPages[currentKey] ?? renderedPages[fallbackBaseKey];
  const currentError = pageErrors[pageIndex];

  const baseDisplayWidth = Math.max(280, windowWidth);
  const aspectRatio = activeEntry && activeEntry.width > 0 && activeEntry.height > 0
    ? activeEntry.width / activeEntry.height
    : 1 / 1.414;
  const zoomedWidth = Math.round(baseDisplayWidth * zoomScale);
  const zoomedHeight = Math.round(zoomedWidth / aspectRatio);
  const minViewportHeight = Math.max(320, windowHeight - safeTopInset - insets.bottom);

  const pageNumbers = useMemo(
    () => Array.from({ length: safePageCount }, (_, index) => index),
    [safePageCount],
  );

  return (
    <View style={[styles.container, nightMode && styles.containerDark]}>
      <ScrollView
        style={styles.flex}
        contentContainerStyle={[styles.verticalContent, { minHeight: minViewportHeight }]}
        showsVerticalScrollIndicator
      >
        <ScrollView
          horizontal
          scrollEnabled={zoomScale > 1.01}
          contentContainerStyle={[
            styles.horizontalContent,
            { minWidth: windowWidth, minHeight: minViewportHeight },
          ]}
          showsHorizontalScrollIndicator={zoomScale > 1.01}
        >
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={`第 ${pageIndex + 1} 页，共 ${safePageCount} 页`}
            onPress={handleSurfacePress}
            style={[
              styles.pageStage,
              { minWidth: windowWidth, minHeight: minViewportHeight },
            ]}
          >
            {activeEntry ? (
              <Image
                source={{ uri: activeEntry.uri }}
                resizeMode="contain"
                style={{
                  width: zoomedWidth,
                  height: zoomedHeight,
                  backgroundColor: '#ffffff',
                }}
              />
            ) : currentError ? (
              <View style={[styles.errorCard, nightMode && styles.errorCardDark]}>
                <Text style={[styles.errorTitle, nightMode && styles.textLight]}>
                  第 {pageIndex + 1} 页渲染失败
                </Text>
                <Text style={[styles.errorDetail, nightMode && styles.mutedLight]}>
                  {currentError}
                </Text>
                <View style={styles.errorActions}>
                  <Pressable
                    accessibilityRole="button"
                    onPress={retryCurrentPage}
                    style={styles.retryButton}
                  >
                    <Text style={styles.retryButtonText}>重试本页</Text>
                  </Pressable>
                  <Pressable
                    accessibilityRole="button"
                    onPress={() => {
                      setJumpInput(String(pageIndex + 1));
                      setJumpError('');
                      setShowDirectory(true);
                    }}
                    style={styles.secondaryButton}
                  >
                    <Text style={styles.secondaryButtonText}>选择页码</Text>
                  </Pressable>
                </View>
              </View>
            ) : (
              <View style={styles.loadingBox}>
                <ActivityIndicator color="#b64c3d" size="large" />
                <Text style={[styles.loadingText, nightMode && styles.mutedLight]}>
                  正在渲染第 {pageIndex + 1} 页…
                </Text>
              </View>
            )}
            {activeEntry && renderingPage === pageIndex ? (
              <View style={styles.reRenderingPill}>
                <ActivityIndicator color="#fffaf4" size="small" />
                <Text style={styles.reRenderingText}>高清重渲中…</Text>
              </View>
            ) : null}
          </Pressable>
        </ScrollView>
      </ScrollView>

      {!showChrome ? (
        <View pointerEvents="none" style={[styles.pagePill, { bottom: Math.max(14, insets.bottom + 8) }]}>
          <Text style={styles.pagePillText}>
            {pageIndex + 1} / {safePageCount}{zoomScale > 1.01 ? ` · ${zoomScale.toFixed(2).replace(/\.00$/, '')}x` : ''}
          </Text>
        </View>
      ) : null}

      {showChrome ? (
        <>
          <View style={[styles.topBar, nightMode && styles.barDark, { paddingTop: safeTopInset + 10 }]}>
            <Pressable accessibilityRole="button" onPress={handleClose} style={styles.barButton}>
              <Text style={[styles.barButtonText, nightMode && styles.textLight]}>返回</Text>
            </Pressable>
            <Text style={[styles.topTitle, nightMode && styles.textLight]} numberOfLines={1}>
              {book.title}
            </Text>
            <Pressable
              accessibilityRole="button"
              onPress={() => setNightMode((prev) => !prev)}
              style={styles.barButton}
            >
              <Text style={[styles.barButtonText, nightMode && styles.textLight]}>
                {nightMode ? '日间' : '夜间'}
              </Text>
            </Pressable>
          </View>

          <View style={[styles.bottomBar, nightMode && styles.barDark, { paddingBottom: Math.max(14, insets.bottom + 10) }]}>
            <View style={styles.zoomRow}>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="缩小页面"
                disabled={zoomScale <= ZOOM_MIN}
                onPress={() => setZoomScale((prev) => Math.max(ZOOM_MIN, Number((prev - ZOOM_STEP).toFixed(2))))}
                style={[styles.zoomButton, zoomScale <= ZOOM_MIN && styles.disabled]}
              >
                <Text style={styles.zoomButtonText}>－</Text>
              </Pressable>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="重置缩放"
                onPress={() => setZoomScale(1)}
                style={styles.zoomLabelButton}
              >
                <Text style={[styles.zoomLabel, nightMode && styles.textLight]}>
                  缩放 {Math.round(zoomScale * 100)}%
                </Text>
              </Pressable>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="放大页面"
                disabled={zoomScale >= ZOOM_MAX}
                onPress={() => setZoomScale((prev) => Math.min(ZOOM_MAX, Number((prev + ZOOM_STEP).toFixed(2))))}
                style={[styles.zoomButton, zoomScale >= ZOOM_MAX && styles.disabled]}
              >
                <Text style={styles.zoomButtonText}>＋</Text>
              </Pressable>
            </View>

            <View style={styles.navRow}>
              <Pressable
                accessibilityRole="button"
                disabled={pageIndex <= 0}
                onPress={() => goToPage(pageIndex - 1)}
                style={[styles.navButton, pageIndex <= 0 && styles.disabled]}
              >
                <Text style={[styles.navButtonText, nightMode && styles.textLight]}>上一页</Text>
              </Pressable>
              <Pressable
                accessibilityRole="button"
                onPress={() => {
                  setJumpInput(String(pageIndex + 1));
                  setJumpError('');
                  setShowDirectory(true);
                }}
                style={styles.dirButton}
              >
                <Text style={styles.dirButtonText}>
                  第 {pageIndex + 1} / {safePageCount} 页
                </Text>
              </Pressable>
              <Pressable
                accessibilityRole="button"
                disabled={pageIndex >= safePageCount - 1}
                onPress={() => goToPage(pageIndex + 1)}
                style={[styles.navButton, pageIndex >= safePageCount - 1 && styles.disabled]}
              >
                <Text style={[styles.navButtonText, nightMode && styles.textLight]}>下一页</Text>
              </Pressable>
            </View>
          </View>
        </>
      ) : null}

      <Modal
        transparent
        visible={showDirectory}
        animationType="slide"
        statusBarTranslucent
        onRequestClose={() => setShowDirectory(false)}
      >
        <View style={styles.modalBackdrop}>
          <View style={[styles.modalCard, nightMode && styles.modalCardDark]}>
            <View style={styles.modalHeader}>
              <Text style={[styles.modalTitle, nightMode && styles.textLight]}>
                页码目录（共 {safePageCount} 页）
              </Text>
              <Pressable onPress={() => setShowDirectory(false)} style={styles.modalClose}>
                <Text style={styles.modalCloseText}>关闭</Text>
              </Pressable>
            </View>

            <View style={styles.jumpRow}>
              <TextInput
                accessibilityLabel="输入跳转页码"
                keyboardType="number-pad"
                value={jumpInput}
                onChangeText={(text) => {
                  setJumpInput(text);
                  setJumpError('');
                }}
                onSubmitEditing={handleJumpSubmit}
                placeholder={`1 - ${safePageCount}`}
                placeholderTextColor="#9c8f83"
                style={[styles.jumpInput, nightMode && styles.jumpInputDark]}
              />
              <Pressable onPress={handleJumpSubmit} style={styles.jumpSubmit}>
                <Text style={styles.jumpSubmitText}>跳转</Text>
              </Pressable>
            </View>
            {jumpError ? <Text style={styles.jumpError}>{jumpError}</Text> : null}

            <FlatList
              data={pageNumbers}
              keyExtractor={(item) => String(item)}
              initialScrollIndex={Math.max(0, Math.min(safePageCount - 1, pageIndex))}
              getItemLayout={(_, index) => ({ length: 48, offset: 48 * index, index })}
              renderItem={({ item }) => {
                const active = item === pageIndex;
                return (
                  <Pressable
                    onPress={() => {
                      setShowDirectory(false);
                      goToPage(item);
                    }}
                    style={[styles.pageRow, active && styles.pageRowActive]}
                  >
                    <Text style={[styles.pageRowText, nightMode && styles.textLight, active && styles.pageRowTextActive]}>
                      第 {item + 1} 页
                    </Text>
                    {active ? <Text style={styles.pageRowBadge}>当前</Text> : null}
                  </Pressable>
                );
              }}
            />
          </View>
        </View>
      </Modal>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#ede6dc' },
  containerDark: { backgroundColor: '#171412' },
  flex: { flex: 1 },
  verticalContent: { alignItems: 'center', justifyContent: 'center' },
  horizontalContent: { alignItems: 'center', justifyContent: 'center' },
  pageStage: { alignItems: 'center', justifyContent: 'center', paddingVertical: 8 },
  loadingBox: { alignItems: 'center', gap: 12, padding: 24 },
  loadingText: { color: '#5c5147', fontSize: 15 },
  mutedLight: { color: '#bfb4a7' },
  textLight: { color: '#f5efe6' },
  reRenderingPill: {
    position: 'absolute',
    top: 18,
    right: 18,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    backgroundColor: 'rgba(30,24,20,0.78)',
    borderRadius: 999,
    paddingHorizontal: 12,
    paddingVertical: 6,
  },
  reRenderingText: { color: '#fffaf4', fontSize: 12, fontWeight: '600' },
  errorCard: {
    width: '86%',
    maxWidth: 360,
    backgroundColor: '#fffaf4',
    borderRadius: 16,
    padding: 20,
    gap: 12,
    borderWidth: 1,
    borderColor: '#e4d8ca',
  },
  errorCardDark: { backgroundColor: '#25211e', borderColor: '#3b332d' },
  errorTitle: { fontSize: 17, fontWeight: '700', color: '#2b221c' },
  errorDetail: { fontSize: 14, color: '#6b5f55', lineHeight: 20 },
  errorActions: { flexDirection: 'row', gap: 10, marginTop: 4 },
  retryButton: {
    flex: 1,
    backgroundColor: '#b64c3d',
    borderRadius: 10,
    paddingVertical: 10,
    alignItems: 'center',
  },
  retryButtonText: { color: '#fffaf4', fontWeight: '700', fontSize: 14 },
  secondaryButton: {
    flex: 1,
    backgroundColor: '#e8ddd0',
    borderRadius: 10,
    paddingVertical: 10,
    alignItems: 'center',
  },
  secondaryButtonText: { color: '#3b312a', fontWeight: '600', fontSize: 14 },
  pagePill: {
    position: 'absolute',
    alignSelf: 'center',
    backgroundColor: 'rgba(34,27,22,0.72)',
    borderRadius: 999,
    paddingHorizontal: 12,
    paddingVertical: 4,
  },
  pagePillText: { color: '#fffaf4', fontSize: 12, fontWeight: '600' },
  topBar: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    backgroundColor: 'rgba(255,250,244,0.96)',
    borderBottomWidth: 1,
    borderBottomColor: '#e4d8ca',
    paddingHorizontal: 14,
    paddingBottom: 10,
    gap: 12,
  },
  barDark: { backgroundColor: 'rgba(28,24,21,0.96)', borderColor: '#3a322c' },
  topTitle: { flex: 1, textAlign: 'center', fontSize: 16, fontWeight: '700', color: '#2b221c' },
  barButton: { paddingHorizontal: 10, paddingVertical: 6 },
  barButtonText: { color: '#b64c3d', fontSize: 15, fontWeight: '600' },
  bottomBar: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    backgroundColor: 'rgba(255,250,244,0.96)',
    borderTopWidth: 1,
    borderTopColor: '#e4d8ca',
    paddingHorizontal: 16,
    paddingTop: 12,
    gap: 10,
  },
  zoomRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 12 },
  zoomButton: {
    width: 40,
    height: 34,
    borderRadius: 10,
    backgroundColor: '#e8ddd0',
    alignItems: 'center',
    justifyContent: 'center',
  },
  zoomButtonText: { fontSize: 18, fontWeight: '700', color: '#2b221c' },
  zoomLabelButton: { paddingHorizontal: 12, paddingVertical: 6 },
  zoomLabel: { fontSize: 14, fontWeight: '600', color: '#3b312a' },
  navRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 10 },
  navButton: { paddingHorizontal: 14, paddingVertical: 10, borderRadius: 10, backgroundColor: '#efe5d8' },
  navButtonText: { fontSize: 14, fontWeight: '600', color: '#2b221c' },
  dirButton: {
    flex: 1,
    paddingVertical: 10,
    borderRadius: 10,
    backgroundColor: '#b64c3d',
    alignItems: 'center',
  },
  dirButtonText: { color: '#fffaf4', fontSize: 14, fontWeight: '700' },
  disabled: { opacity: 0.4 },
  modalBackdrop: { flex: 1, backgroundColor: 'rgba(0,0,0,0.45)', justifyContent: 'flex-end' },
  modalCard: {
    height: '72%',
    backgroundColor: '#fffaf4',
    borderTopLeftRadius: 20,
    borderTopRightRadius: 20,
    padding: 18,
    gap: 12,
  },
  modalCardDark: { backgroundColor: '#1f1b18' },
  modalHeader: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  modalTitle: { fontSize: 17, fontWeight: '700', color: '#2b221c' },
  modalClose: { paddingHorizontal: 10, paddingVertical: 6 },
  modalCloseText: { color: '#b64c3d', fontSize: 15, fontWeight: '600' },
  jumpRow: { flexDirection: 'row', gap: 10 },
  jumpInput: {
    flex: 1,
    borderWidth: 1,
    borderColor: '#d9cbbd',
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 8,
    fontSize: 15,
    color: '#2b221c',
    backgroundColor: '#ffffff',
  },
  jumpInputDark: { backgroundColor: '#2c2622', borderColor: '#4a4038', color: '#f5efe6' },
  jumpSubmit: {
    backgroundColor: '#b64c3d',
    borderRadius: 10,
    paddingHorizontal: 18,
    justifyContent: 'center',
  },
  jumpSubmitText: { color: '#fffaf4', fontWeight: '700', fontSize: 14 },
  jumpError: { color: '#b64c3d', fontSize: 13 },
  pageRow: {
    height: 48,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 12,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: '#e4d8ca',
  },
  pageRowActive: { backgroundColor: 'rgba(182,76,61,0.12)', borderRadius: 8 },
  pageRowText: { fontSize: 15, color: '#2b221c' },
  pageRowTextActive: { color: '#b64c3d', fontWeight: '700' },
  pageRowBadge: { fontSize: 12, color: '#b64c3d', fontWeight: '700' },
});
