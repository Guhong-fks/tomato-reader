import { StatusBar } from 'expo-status-bar';
import * as DocumentPicker from 'expo-document-picker';
import { Directory, File, Paths } from 'expo-file-system';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Animated,
  Alert,
  FlatList,
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { importBookContent, type BookFormat, type Chapter } from './src/epub';
import { createLocalId } from './src/id';
import {
  defaultReaderPreferences,
  loadBooks,
  loadProgress,
  loadReaderPreferences,
  persistBook,
  persistProgress,
  persistReaderPreferences,
  removeBookFromLibrary,
  type Book,
  type ReaderPreferences,
} from './src/libraryRepository';
import { downloadTomatoBook } from './src/tomatoDownload';
import { getBookChapters, searchBooks, type RemoteBook, type RemoteChapter } from './src/tomatoApi';

type Screen = { kind: 'shelf' } | { kind: 'reader'; book: Book };

export default function App() {
  const [screen, setScreen] = useState<Screen>({ kind: 'shelf' });
  const [books, setBooks] = useState<Book[]>([]);
  const [chapters, setChapters] = useState<Chapter[]>([]);
  const [chapterIndex, setChapterIndex] = useState(0);
  const [restoreY, setRestoreY] = useState(0);
  const [fontSize, setFontSize] = useState(18);
  const [lineSpacing, setLineSpacing] = useState(1.9);
  const [readerDarkMode, setReaderDarkMode] = useState(false);
  const [pageTurnMode, setPageTurnMode] = useState<ReaderPreferences['pageTurnMode']>('scroll');
  const [busy, setBusy] = useState(false);
  const [deletingBookId, setDeletingBookId] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [showDirectory, setShowDirectory] = useState(false);
  const [showReaderSettings, setShowReaderSettings] = useState(false);
  const [showRemote, setShowRemote] = useState(false);
  const [remoteQuery, setRemoteQuery] = useState('');
  const [remoteBooks, setRemoteBooks] = useState<RemoteBook[]>([]);
  const [selectedRemote, setSelectedRemote] = useState<RemoteBook | null>(null);
  const [remoteChapters, setRemoteChapters] = useState<RemoteChapter[]>([]);
  const [chapterRangeStart, setChapterRangeStart] = useState('1');
  const [chapterRangeEnd, setChapterRangeEnd] = useState('');
  const [remoteBusy, setRemoteBusy] = useState(false);
  const [remoteError, setRemoteError] = useState('');
  const [downloadProgress, setDownloadProgress] = useState('');
  const downloadController = useRef<AbortController | null>(null);
  const scroll = useRef<ScrollView>(null);
  const pageTransitionX = useRef(new Animated.Value(0)).current;
  const pageTurnBusy = useRef(false);
  const saveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const restoreLastPage = useRef(false);
  const pageTurnReady = useRef(true);
  const pageMetrics = useRef({ viewportHeight: 0, viewportWidth: 0, contentHeight: 0, scrollY: 0 });
  const touchStart = useRef<{ pageX: number; pageY: number; locationX: number; startedAt: number } | null>(null);

  const refresh = useCallback(async () => setBooks(await loadBooks()), []);
  useEffect(() => {
    Promise.all([refresh(), loadReaderPreferences()])
      .then(([, preferences]) => {
        setReaderDarkMode(preferences.darkMode);
        setFontSize(preferences.fontSize);
        setLineSpacing(preferences.lineSpacing);
        setPageTurnMode(preferences.pageTurnMode);
      })
      .catch((e: unknown) => setError(message(e)))
      .finally(() => setLoading(false));
  }, [refresh]);
  useEffect(() => {
    if (screen.kind !== 'reader') return;
    const timer = setTimeout(() => {
      if (restoreLastPage.current) {
        scroll.current?.scrollToEnd({ animated: false });
        restoreLastPage.current = false;
      } else {
        scroll.current?.scrollTo({ y: restoreY, animated: false });
      }
    }, 80);
    return () => clearTimeout(timer);
  }, [screen, chapterIndex, chapters, restoreY]);
  useEffect(() => () => { if (saveTimer.current) clearTimeout(saveTimer.current); }, []);

  const confirmDeleteBook = (book: Book) => {
    Alert.alert(
      '删除这本书？',
      `「${book.title}」及其阅读进度会从书架移除，本地保存文件也会删除。此操作无法撤销。`,
      [
        { text: '取消', style: 'cancel' },
        {
          text: '删除',
          style: 'destructive',
          onPress: () => {
            void (async () => {
              setDeletingBookId(book.id);
              setError('');
              try {
                await removeBookFromLibrary(book.id);
                await refresh();
                try {
                  const file = new File(book.uri);
                  if (file.exists) file.delete();
                } catch (fileError) {
                  setError(`书籍已从书架移除，但本地文件清理失败：${message(fileError)}`);
                }
              } catch (e) {
                setError(`删除失败：${message(e)}`);
              } finally {
                setDeletingBookId('');
              }
            })();
          },
        },
      ],
    );
  };

  const importBook = async () => {
    setError('');
    try {
      const picked = await DocumentPicker.getDocumentAsync({
        type: ['application/epub+zip', 'application/zip', 'text/plain'],
        copyToCacheDirectory: true,
      });
      if (picked.canceled) return;
      const asset = picked.assets[0];
      if (!asset) return;
      setBusy(true);
      const name = asset.name || 'book.txt';
      const format: BookFormat = name.toLowerCase().endsWith('.epub') ? 'epub' : 'txt';
      if (format === 'txt' && !name.toLowerCase().endsWith('.txt')) {
        throw new Error('请选择 EPUB 或 TXT 文件');
      }

      const bytes = await new File(asset.uri).bytes();
      const parsed = importBookContent(bytes, format, name);
      if (parsed.chapters.length === 0) throw new Error('文件中没有可阅读的章节');
      const id = createLocalId();
      const directory = new Directory(Paths.document, 'books');
      directory.create({ idempotent: true, intermediates: true });
      const stored = new File(directory, `${id}.${format}`);
      stored.create({ intermediates: true });
      stored.write(bytes);
      const book: Book = {
        id, title: parsed.title || stripExtension(name), uri: stored.uri,
        format, createdAt: Date.now(), chapterCount: parsed.chapters.length,
      };
      await persistBook(book);
      await refresh();
      await openBook(book, parsed.chapters);
    } catch (e) {
      setError(message(e));
      Alert.alert('导入失败', message(e));
    } finally {
      setBusy(false);
    }
  };

  const runSearch = async () => {
    const query = remoteQuery.trim();
    if (!query) { setRemoteError('先输入书名或作者'); return; }
    setRemoteBusy(true);
    setRemoteError('');
    setSelectedRemote(null);
    setRemoteChapters([]);
    setChapterRangeStart('1');
    setChapterRangeEnd('');
    try {
      const found = await searchBooks(query);
      setRemoteBooks(found);
      if (found.length === 0) setRemoteError('没有找到相关书籍');
    } catch (e) { setRemoteError(`搜索失败：${message(e)}`); }
    finally { setRemoteBusy(false); }
  };

  const openRemoteBook = async (book: RemoteBook) => {
    setRemoteBusy(true);
    setRemoteError('');
    setRemoteChapters([]);
    setChapterRangeStart('1');
    setChapterRangeEnd('');
    setSelectedRemote(book);
    try {
      const found = await getBookChapters(book.id);
      setRemoteChapters(found);
      setChapterRangeEnd(String(found.length));
      if (found.length === 0) setRemoteError('目录为空或接口结构已变化');
    } catch (e) { setRemoteError(`目录加载失败：${message(e)}`); }
    finally { setRemoteBusy(false); }
  };

  const downloadRemoteBook = async () => {
    if (!selectedRemote || remoteChapters.length === 0 || remoteBusy) return;
    const rangeStart = Number(chapterRangeStart);
    const rangeEnd = Number(chapterRangeEnd);
    if (!Number.isInteger(rangeStart) || !Number.isInteger(rangeEnd)
      || rangeStart < 1 || rangeEnd < rangeStart || rangeEnd > remoteChapters.length) {
      setRemoteError(`请输入 1 到 ${remoteChapters.length} 之间的有效章节范围，起始章不能大于结束章。`);
      return;
    }
    const selectedChapters = remoteChapters.slice(rangeStart - 1, rangeEnd);
    const controller = new AbortController();
    downloadController.current = controller;
    setRemoteBusy(true);
    setRemoteError('');
    try {
      const { book, chapters } = await downloadTomatoBook({
        title: selectedRemote.title,
        chapters: selectedChapters,
        firstChapterNumber: rangeStart,
        signal: controller.signal,
        onProgress: setDownloadProgress,
      });
      await refresh();
      setShowRemote(false);
      setSelectedRemote(null);
      await openBook(book, chapters);
    } catch (e) {
      const errorMessage = message(e);
      if (controller.signal.aborted || errorMessage === '下载已取消') {
        setRemoteError('已取消下载；未完成的内容没有加入书架。');
      } else {
        setRemoteError(`解码保存失败：${errorMessage}`);
      }
    } finally {
      if (downloadController.current === controller) downloadController.current = null;
      setDownloadProgress('');
      setRemoteBusy(false);
    }
  };

  const openBook = async (book: Book, knownChapters?: Chapter[]) => {
    setBusy(true);
    setError('');
    try {
      const file = new File(book.uri);
      if (!file.exists) throw new Error('本地书籍文件不存在，请重新导入');
      const parsed = knownChapters
        ? { chapters: knownChapters }
        : importBookContent(await file.bytes(), book.format, book.title);
      const progress = await loadProgress(book.id);
      pageMetrics.current = { viewportHeight: 0, viewportWidth: 0, contentHeight: 0, scrollY: progress.scrollY };
      pageTurnReady.current = false;
      setChapters(parsed.chapters);
      setChapterIndex(Math.max(0, Math.min(parsed.chapters.length - 1, progress.chapterIndex)));
      setRestoreY(progress.scrollY);
      setScreen({ kind: 'reader', book });
    } catch (e) {
      setError(message(e));
      Alert.alert('打开失败', message(e));
    } finally {
      setBusy(false);
    }
  };

  const goChapter = async (index: number, openAtEnd = false) => {
    if (screen.kind !== 'reader' || index < 0 || index >= chapters.length) return;
    if (saveTimer.current) {
      clearTimeout(saveTimer.current);
      saveTimer.current = null;
    }
    pageTurnReady.current = false;
    pageMetrics.current.contentHeight = 0;
    pageMetrics.current.scrollY = 0;
    await persistProgress(screen.book.id, { chapterIndex: index, scrollY: 0 });
    restoreLastPage.current = openAtEnd;
    setChapterIndex(index);
    setRestoreY(0);
    setShowDirectory(false);
  };

  const onScroll = (y: number) => {
    if (screen.kind !== 'reader') return;
    pageMetrics.current.scrollY = y;
    if (saveTimer.current) clearTimeout(saveTimer.current);
    const { id } = screen.book;
    const index = chapterIndex;
    saveTimer.current = setTimeout(() => {
      void persistProgress(id, { chapterIndex: index, scrollY: y }).catch((e: unknown) => setError(message(e)));
    }, 400);
  };

  const changeReaderPreferences = (patch: Partial<ReaderPreferences>) => {
    const next = {
      darkMode: readerDarkMode,
      fontSize,
      lineSpacing,
      pageTurnMode,
      ...patch,
    };
    if (patch.darkMode !== undefined) setReaderDarkMode(patch.darkMode);
    if (patch.fontSize !== undefined) setFontSize(patch.fontSize);
    if (patch.lineSpacing !== undefined) setLineSpacing(patch.lineSpacing);
    if (patch.pageTurnMode !== undefined) setPageTurnMode(patch.pageTurnMode);
    void persistReaderPreferences(next).catch((e: unknown) => setError(message(e)));
  };

  const adjustFontSize = (delta: number) => {
    changeReaderPreferences({ fontSize: Math.max(14, Math.min(30, fontSize + delta)) });
  };

  const turnPage = (direction: 'previous' | 'next') => {
    if (!pageTurnReady.current || pageTurnBusy.current) return;
    const { viewportHeight, contentHeight, scrollY } = pageMetrics.current;
    const pageHeight = Math.max(viewportHeight - 36, 240);
    const maxScrollY = Math.max(0, contentHeight - viewportHeight);
    const atStart = scrollY <= 24;
    const atEnd = scrollY + viewportHeight >= maxScrollY - 24;
    const crossesChapter = direction === 'next' ? atEnd : atStart;
    const targetChapter = direction === 'next' ? chapterIndex + 1 : chapterIndex - 1;
    if (crossesChapter && (targetChapter < 0 || targetChapter >= chapters.length)) return;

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
        void goChapter(targetChapter, direction === 'previous').then(() => {
          pageTransitionX.setValue(incomingX);
          setTimeout(() => {
            Animated.timing(pageTransitionX, { toValue: 0, duration: 170, useNativeDriver: true })
              .start(() => { pageTurnBusy.current = false; });
          }, 90);
        });
      } else {
        pageMetrics.current.scrollY = targetY;
        scroll.current?.scrollTo({ y: targetY, animated: false });
        pageTransitionX.setValue(incomingX);
        Animated.timing(pageTransitionX, { toValue: 0, duration: 170, useNativeDriver: true })
          .start(() => { pageTurnBusy.current = false; });
      }
    });
  };

  const onPageTouchStart = (event: { nativeEvent: { pageX: number; pageY: number; locationX: number } }) => {
    touchStart.current = {
      pageX: event.nativeEvent.pageX,
      pageY: event.nativeEvent.pageY,
      locationX: event.nativeEvent.locationX,
      startedAt: Date.now(),
    };
  };

  const onPageTouchEnd = (event: { nativeEvent: { pageX: number; pageY: number } }) => {
    const start = touchStart.current;
    touchStart.current = null;
    if (!start) return;
    const deltaX = event.nativeEvent.pageX - start.pageX;
    const deltaY = event.nativeEvent.pageY - start.pageY;
    if (Math.abs(deltaX) >= 44 && Math.abs(deltaX) > Math.abs(deltaY) * 1.2) {
      turnPage(deltaX < 0 ? 'next' : 'previous');
      return;
    }
    if (Date.now() - start.startedAt > 350 || Math.abs(deltaX) > 18 || Math.abs(deltaY) > 18) return;
    const edge = pageMetrics.current.viewportWidth * 0.34;
    if (start.locationX <= edge) turnPage('previous');
    else if (start.locationX >= pageMetrics.current.viewportWidth - edge) turnPage('next');
  };

  const parsedRangeStart = Number(chapterRangeStart);
  const parsedRangeEnd = Number(chapterRangeEnd);
  const chapterRangeValid = Number.isInteger(parsedRangeStart) && Number.isInteger(parsedRangeEnd)
    && parsedRangeStart >= 1 && parsedRangeEnd >= parsedRangeStart
    && parsedRangeEnd <= remoteChapters.length;
  const chapterRangeCount = chapterRangeValid ? parsedRangeEnd - parsedRangeStart + 1 : 0;

  if (loading) return <View style={styles.center}><ActivityIndicator color="#b64c3d" size="large" /></View>;

  return (
    <View style={styles.root}>
      <StatusBar style={screen.kind === 'reader' && readerDarkMode ? 'light' : 'dark'} />
      {screen.kind === 'shelf' ? (
        <View style={styles.shelf}>
          <View style={styles.shelfHeader}>
            <View style={styles.shelfHeading}>
              <Text style={styles.brand}>番茄阅读器</Text>
              <Text style={styles.subtitle}>把喜欢的故事装进口袋</Text>
            </View>
            <View style={styles.bookCount}>
              <Text style={styles.bookCountValue}>{books.length}</Text>
              <Text style={styles.bookCountLabel}>本书</Text>
            </View>
          </View>

          <View style={styles.quickActions}>
            <Pressable style={({ pressed }) => [styles.primaryAction, pressed && styles.pressed]} onPress={importBook} disabled={busy}>
              <Text style={styles.actionGlyph}>＋</Text>
              <Text style={styles.actionTitle}>{busy ? '正在导入…' : '导入本地书'}</Text>
              <Text style={styles.actionHint}>EPUB · TXT</Text>
            </Pressable>
            <Pressable
              style={({ pressed }) => [styles.secondaryAction, pressed && styles.pressed]}
              onPress={() => { setShowRemote(true); setRemoteError(''); }}
            >
              <Text style={styles.actionGlyphSecondary}>⌕</Text>
              <Text style={styles.secondaryActionTitle}>发现书籍</Text>
              <Text style={styles.actionHintSecondary}>搜索番茄书库</Text>
            </Pressable>
          </View>

          <View style={styles.sectionHeading}>
            <View>
              <Text style={styles.sectionTitle}>我的书架</Text>
              <Text style={styles.sectionCaption}>{books.length ? `${books.length} 本书，随时接着读` : '你的本地藏书'}</Text>
            </View>
            <View style={styles.offlineBadge}>
              <View style={styles.offlineDot} />
              <Text style={styles.offlineText}>离线可读</Text>
            </View>
          </View>
          {error ? <Text style={styles.error}>{error}</Text> : null}
          {books.length === 0 ? (
            <View style={styles.emptyCard}>
              <View style={styles.emptyIcon}><Text style={styles.emptyIconText}>书</Text></View>
              <Text style={styles.emptyTitle}>书架还空着</Text>
              <Text style={styles.empty}>导入 EPUB 或 TXT 文件，开始你的下一段故事。</Text>
              <Pressable style={({ pressed }) => [styles.emptyButton, pressed && styles.pressed]} onPress={importBook}>
                <Text style={styles.emptyButtonText}>选择一本书</Text>
              </Pressable>
            </View>
          ) : (
            <FlatList
              style={styles.flexList}
              data={books}
              keyExtractor={(book) => book.id}
              contentContainerStyle={styles.bookList}
              showsVerticalScrollIndicator={false}
              renderItem={({ item }) => (
                <View style={styles.bookCard}>
                  <Pressable style={({ pressed }) => [styles.bookCardMain, pressed && styles.pressed]} onPress={() => void openBook(item)}>
                    <View style={[styles.cover, item.format === 'txt' && styles.coverTxt]}>
                      <Text style={styles.coverEyebrow}>LOCAL</Text>
                      <Text style={styles.coverText}>{item.title.slice(0, 1)}</Text>
                    </View>
                    <View style={styles.bookInfo}>
                      <Text style={styles.bookTitle} numberOfLines={2}>{item.title}</Text>
                      <View style={styles.bookMetaRow}>
                        <Text style={styles.formatBadge}>{item.format.toUpperCase()}</Text>
                        <Text style={styles.bookMeta}>{item.chapterCount} 章</Text>
                      </View>
                    </View>
                    <View style={styles.bookChevron}><Text style={styles.chevron}>›</Text></View>
                  </Pressable>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={`删除《${item.title}》`}
                    disabled={deletingBookId === item.id}
                    style={({ pressed }) => [styles.bookDeleteButton, pressed && styles.pressed]}
                    onPress={() => confirmDeleteBook(item)}
                  >
                    {deletingBookId === item.id
                      ? <ActivityIndicator size="small" color="#a84536" />
                      : <Text style={styles.bookDeleteGlyph}>×</Text>}
                  </Pressable>
                </View>
              )}
            />
          )}
          <Text style={styles.footer}>本地文件保存 · 阅读进度自动记忆</Text>
        </View>
      ) : (
        <View style={[styles.reader, readerDarkMode && styles.readerDark]}>
          <View style={[styles.header, readerDarkMode && styles.headerDark]}>
            <Pressable style={[styles.readerHeaderButton, readerDarkMode && styles.readerControlDark]} onPress={() => { setScreen({ kind: 'shelf' }); setError(''); }}>
              <Text style={[styles.readerHeaderGlyph, readerDarkMode && styles.textDarkSecondary]}>‹</Text>
            </Pressable>
            <View style={styles.readerHeaderTitle}>
              <Text style={[styles.readerBook, readerDarkMode && styles.textDarkPrimary]} numberOfLines={1}>{screen.book.title}</Text>
              <Text style={[styles.readerHeaderMeta, readerDarkMode && styles.textDarkMuted]}>{screen.book.format.toUpperCase()} · {chapters.length} 章</Text>
            </View>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="阅读设置"
              style={[styles.readerSettingsHeaderButton, readerDarkMode && styles.readerControlDark]}
              onPress={() => setShowReaderSettings(true)}
            >
              <Text style={[styles.readerSettingsHeaderText, readerDarkMode && styles.textDarkSecondary]}>Aa</Text>
            </Pressable>
            <Pressable style={[styles.directoryButton, readerDarkMode && styles.readerControlDark]} onPress={() => setShowDirectory(true)}>
              <Text style={[styles.directoryButtonText, readerDarkMode && styles.textDarkSecondary]}>目录</Text>
            </Pressable>
          </View>
          <Animated.View style={[styles.readerContentViewport, { transform: [{ translateX: pageTransitionX }] }]}>
            <ScrollView
              key={`${screen.book.id}-${chapterIndex}`}
              ref={scroll}
              style={styles.readerScroll}
              contentContainerStyle={[styles.chapterContent, readerDarkMode && styles.chapterContentDark]}
              onLayout={(event) => {
                pageMetrics.current.viewportHeight = event.nativeEvent.layout.height;
                pageMetrics.current.viewportWidth = event.nativeEvent.layout.width;
              }}
              onContentSizeChange={(_, height) => {
                pageMetrics.current.contentHeight = height;
                pageTurnReady.current = true;
              }}
              onScroll={(event) => onScroll(event.nativeEvent.contentOffset.y)}
              scrollEventThrottle={16}
              scrollEnabled={pageTurnMode === 'scroll'}
              showsVerticalScrollIndicator={false}
            >
              <Text style={[styles.chapterEyebrow, readerDarkMode && styles.textDarkMuted]}>CHAPTER {String(chapterIndex + 1).padStart(2, '0')}</Text>
              <Text style={[styles.chapterTitle, readerDarkMode && styles.textDarkPrimary]}>{chapters[chapterIndex]?.title}</Text>
              <View style={[styles.chapterDivider, readerDarkMode && styles.chapterDividerDark]} />
              <Text style={[styles.chapterBody, readerDarkMode && styles.chapterBodyDark, { fontSize, lineHeight: Math.round(fontSize * lineSpacing) }]}>{chapters[chapterIndex]?.text}</Text>
            </ScrollView>
            {pageTurnMode === 'tap' ? (
              <View
                accessibilityLabel="左右滑动翻页，也可以点按页面左右边缘"
                style={styles.pageTurnOverlay}
                onTouchStart={onPageTouchStart}
                onTouchEnd={onPageTouchEnd}
                onTouchCancel={() => { touchStart.current = null; }}
              >
                <View pointerEvents="none" style={styles.pageTurnHint}>
                  <Text style={[styles.pageTurnHintText, readerDarkMode && styles.pageTurnHintTextDark]}>‹</Text>
                  <Text style={[styles.pageTurnHintText, readerDarkMode && styles.pageTurnHintTextDark]}>›</Text>
                </View>
              </View>
            ) : null}
          </Animated.View>
          {error ? <Text style={styles.error}>{error}</Text> : null}
          <View style={[styles.readerDock, readerDarkMode && styles.readerDockDark]}>
            <View style={styles.chapterControls}>
              <Pressable
                style={({ pressed }) => [styles.chapterStep, readerDarkMode && styles.readerControlDark, chapterIndex === 0 && styles.chapterStepDisabled, readerDarkMode && chapterIndex === 0 && styles.chapterStepDisabledDark, pressed && styles.pressed]}
                onPress={() => void goChapter(chapterIndex - 1)}
                disabled={chapterIndex === 0}
              >
                <Text style={[styles.chapterStepGlyph, readerDarkMode && styles.textDarkSecondary, chapterIndex === 0 && styles.disabledText]}>‹</Text>
                <Text style={[styles.chapterStepText, readerDarkMode && styles.textDarkSecondary, chapterIndex === 0 && styles.disabledText]}>上一章</Text>
              </Pressable>
              <Text style={[styles.counter, readerDarkMode && styles.textDarkMuted]}>{chapterIndex + 1} / {chapters.length}</Text>
              <Pressable
                style={({ pressed }) => [styles.chapterStep, readerDarkMode && styles.readerControlDark, chapterIndex >= chapters.length - 1 && styles.chapterStepDisabled, readerDarkMode && chapterIndex >= chapters.length - 1 && styles.chapterStepDisabledDark, pressed && styles.pressed]}
                onPress={() => void goChapter(chapterIndex + 1)}
                disabled={chapterIndex >= chapters.length - 1}
              >
                <Text style={[styles.chapterStepText, readerDarkMode && styles.textDarkSecondary]}>下一章</Text>
                <Text style={[styles.chapterStepGlyph, readerDarkMode && styles.textDarkSecondary]}>›</Text>
              </Pressable>
            </View>
          </View>
          <Modal visible={showDirectory} transparent animationType="slide" onRequestClose={() => setShowDirectory(false)}>
            <View style={styles.modalBackdrop}>
              <View style={[styles.modalCard, readerDarkMode && styles.modalCardDark]}>
                <View style={[styles.modalHeader, readerDarkMode && styles.modalHeaderDark]}>
                  <View>
                    <Text style={[styles.modalTitle, readerDarkMode && styles.textDarkPrimary]}>章节目录</Text>
                    <Text style={[styles.modalCaption, readerDarkMode && styles.textDarkMuted]}>{screen.book.title}</Text>
                  </View>
                  <Pressable style={[styles.closeButton, readerDarkMode && styles.readerControlDark]} onPress={() => setShowDirectory(false)}><Text style={[styles.closeButtonText, readerDarkMode && styles.textDarkSecondary]}>关闭</Text></Pressable>
                </View>
                <FlatList
                  style={styles.flexList}
                  data={chapters}
                  keyExtractor={(_, index) => String(index)}
                  showsVerticalScrollIndicator={false}
                  renderItem={({ item, index }) => (
                    <Pressable style={[styles.chapterRow, readerDarkMode && styles.chapterRowDark]} onPress={() => void goChapter(index)}>
                      <Text style={[styles.directoryIndex, readerDarkMode && styles.textDarkMuted, index === chapterIndex && styles.selected]}>{String(index + 1).padStart(2, '0')}</Text>
                      <Text style={[styles.chapterRowTitle, readerDarkMode && styles.textDarkSecondary, index === chapterIndex && styles.selected]} numberOfLines={1}>{item.title}</Text>
                      {index === chapterIndex ? <Text style={styles.readingTag}>正在读</Text> : <Text style={styles.chapterRowArrow}>›</Text>}
                    </Pressable>
                  )}
                />
              </View>
            </View>
          </Modal>
          <Modal visible={showReaderSettings} transparent animationType="slide" onRequestClose={() => setShowReaderSettings(false)}>
            <View style={styles.modalBackdrop}>
              <View style={[styles.settingsCard, readerDarkMode && styles.modalCardDark]}>
                <View style={[styles.modalHeader, readerDarkMode && styles.modalHeaderDark]}>
                  <View>
                    <Text style={[styles.modalTitle, readerDarkMode && styles.textDarkPrimary]}>阅读设置</Text>
                    <Text style={[styles.modalCaption, readerDarkMode && styles.textDarkMuted]}>按你的习惯调整阅读体验</Text>
                  </View>
                  <Pressable style={[styles.closeButton, readerDarkMode && styles.readerControlDark]} onPress={() => setShowReaderSettings(false)}><Text style={[styles.closeButtonText, readerDarkMode && styles.textDarkSecondary]}>完成</Text></Pressable>
                </View>
                <View style={[styles.previewCard, readerDarkMode && styles.previewCardDark]}>
                  <Text style={[styles.previewEyebrow, readerDarkMode && styles.textDarkMuted]}>阅读预览</Text>
                  <Text style={[styles.previewText, readerDarkMode && styles.chapterBodyDark, { fontSize: Math.min(fontSize, 20), lineHeight: Math.round(Math.min(fontSize, 20) * lineSpacing) }]}>
                    好的故事值得慢慢读。你可以在这里调整文字大小和行间距。
                  </Text>
                </View>
                <View style={[styles.settingRow, readerDarkMode && styles.settingRowDark]}>
                  <View style={styles.settingCopy}>
                    <Text style={[styles.settingTitle, readerDarkMode && styles.textDarkPrimary]}>深色模式</Text>
                    <Text style={[styles.settingCaption, readerDarkMode && styles.textDarkMuted]}>夜间阅读时减少屏幕亮度感</Text>
                  </View>
                  <Pressable
                    accessibilityRole="switch"
                    accessibilityState={{ checked: readerDarkMode }}
                    accessibilityLabel="深色模式"
                    style={[styles.themeSwitch, readerDarkMode && styles.themeSwitchOn]}
                    onPress={() => changeReaderPreferences({ darkMode: !readerDarkMode })}
                  >
                    <View style={[styles.themeSwitchThumb, readerDarkMode && styles.themeSwitchThumbOn]} />
                  </Pressable>
                </View>
                <View style={styles.settingSection}>
                  <View style={styles.settingSectionHeading}>
                    <Text style={[styles.settingTitle, readerDarkMode && styles.textDarkPrimary]}>字号</Text>
                    <Text style={[styles.settingValue, readerDarkMode && styles.textDarkMuted]}>{fontSize}</Text>
                  </View>
                  <View style={styles.fontAdjustRow}>
                    <Pressable accessibilityLabel="减小字号" style={[styles.adjustButton, readerDarkMode && styles.readerControlDark]} onPress={() => adjustFontSize(-1)}><Text style={[styles.adjustButtonSmall, readerDarkMode && styles.textDarkSecondary]}>A−</Text></Pressable>
                    <View style={[styles.adjustTrack, readerDarkMode && styles.adjustTrackDark]}><View style={[styles.adjustTrackFill, { width: `${((fontSize - 14) / 16) * 100}%` }]} /></View>
                    <Pressable accessibilityLabel="增大字号" style={[styles.adjustButton, readerDarkMode && styles.readerControlDark]} onPress={() => adjustFontSize(1)}><Text style={[styles.adjustButtonLarge, readerDarkMode && styles.textDarkSecondary]}>A＋</Text></Pressable>
                  </View>
                </View>
                <View style={styles.settingSection}>
                  <View style={styles.settingSectionHeading}>
                    <Text style={[styles.settingTitle, readerDarkMode && styles.textDarkPrimary]}>行间距</Text>
                    <Text style={[styles.settingValue, readerDarkMode && styles.textDarkMuted]}>{lineSpacing.toFixed(1)}</Text>
                  </View>
                  <View style={styles.spacingOptions}>
                    {([
                      { value: 1.7, label: '紧凑' },
                      { value: 1.9, label: '标准' },
                      { value: 2.1, label: '宽松' },
                    ] as const).map((option) => {
                      const selected = lineSpacing === option.value;
                      return (
                        <Pressable
                          key={option.value}
                          style={[styles.spacingOption, readerDarkMode && styles.readerControlDark, selected && styles.spacingOptionSelected, selected && readerDarkMode && styles.spacingOptionSelectedDark]}
                          onPress={() => changeReaderPreferences({ lineSpacing: option.value })}
                        >
                          <Text style={[styles.spacingOptionTitle, readerDarkMode && styles.textDarkSecondary, selected && styles.spacingOptionTitleSelected]}>{option.label}</Text>
                          <Text style={[styles.spacingOptionValue, readerDarkMode && styles.textDarkMuted, selected && styles.spacingOptionTitleSelected]}>{option.value.toFixed(1)}</Text>
                        </Pressable>
                      );
                    })}
                  </View>
                </View>
                <View style={styles.settingSection}>
                  <View style={styles.settingSectionHeading}>
                    <Text style={[styles.settingTitle, readerDarkMode && styles.textDarkPrimary]}>翻页方式</Text>
                    <Text style={[styles.settingValue, readerDarkMode && styles.textDarkMuted]}>{pageTurnMode === 'scroll' ? '滚动' : '点击翻页'}</Text>
                  </View>
                  <View style={styles.spacingOptions}>
                    {([
                      { value: 'scroll', label: '滚动阅读', caption: '上下滑动' },
                      { value: 'tap', label: '左右翻页', caption: '左右滑动或点边缘' },
                    ] as const).map((option) => {
                      const selected = pageTurnMode === option.value;
                      return (
                        <Pressable
                          key={option.value}
                          style={[styles.pageModeOption, readerDarkMode && styles.readerControlDark, selected && styles.spacingOptionSelected, selected && readerDarkMode && styles.spacingOptionSelectedDark]}
                          onPress={() => changeReaderPreferences({ pageTurnMode: option.value })}
                        >
                          <Text style={[styles.spacingOptionTitle, readerDarkMode && styles.textDarkSecondary, selected && styles.spacingOptionTitleSelected]}>{option.label}</Text>
                          <Text style={[styles.spacingOptionValue, readerDarkMode && styles.textDarkMuted, selected && styles.spacingOptionTitleSelected]}>{option.caption}</Text>
                        </Pressable>
                      );
                    })}
                  </View>
                </View>
                <Text style={[styles.settingsFootnote, readerDarkMode && styles.textDarkMuted]}>设置会自动保存，并在下次阅读时继续使用</Text>
              </View>
            </View>
          </Modal>
        </View>
      )}
      <Modal visible={showRemote} animationType="slide" onRequestClose={() => setShowRemote(false)}>
        <View style={styles.remoteRoot}>
          <View style={styles.remoteHeader}>
            {selectedRemote ? (
              <Pressable disabled={remoteBusy} style={styles.remoteBackButton} onPress={() => { setSelectedRemote(null); setRemoteError(''); }}><Text style={styles.remoteBackText}>‹ 搜索</Text></Pressable>
            ) : <Pressable style={styles.remoteBackButton} onPress={() => setShowRemote(false)}><Text style={styles.remoteBackText}>关闭</Text></Pressable>}
            <Text style={styles.remoteTitle} numberOfLines={1}>{selectedRemote?.title ?? '搜索番茄书籍'}</Text>
            {selectedRemote ? <Pressable disabled={remoteBusy} style={styles.remoteBackButton} onPress={() => setShowRemote(false)}><Text style={styles.remoteBackText}>完成</Text></Pressable> : <View style={{ width: 48 }} />}
          </View>
          {!selectedRemote ? (
            <>
              <View style={styles.searchIntro}>
                <Text style={styles.searchIntroTitle}>寻找下一本好书</Text>
                <Text style={styles.searchIntroCaption}>输入书名或作者，浏览番茄书库</Text>
              </View>
              <View style={styles.searchRow}>
                <TextInput
                  value={remoteQuery}
                  onChangeText={setRemoteQuery}
                  onSubmitEditing={() => void runSearch()}
                  placeholder="输入书名或作者"
                  returnKeyType="search"
                  style={styles.searchInput}
                  placeholderTextColor="#b4a79a"
                />
                <Pressable style={({ pressed }) => [styles.searchButton, pressed && styles.pressed]} onPress={() => void runSearch()} disabled={remoteBusy}>
                  <Text style={styles.searchButtonText}>搜索</Text>
                </Pressable>
              </View>
              {remoteError ? <Text style={styles.error}>{remoteError}</Text> : null}
              {remoteBusy ? <ActivityIndicator color="#b64c3d" style={{ marginTop: 24 }} /> : null}
              {remoteBooks.length > 0 && !remoteBusy ? (
                <Text style={styles.resultCaption}>找到 {remoteBooks.length} 本书</Text>
              ) : null}
              <FlatList
                style={styles.flexList}
                data={remoteBooks}
                keyExtractor={(book) => book.id}
                contentContainerStyle={styles.remoteList}
                showsVerticalScrollIndicator={false}
                ListEmptyComponent={!remoteBusy && !remoteError ? (
                  <View style={styles.remoteEmpty}>
                    <Text style={styles.remoteEmptyGlyph}>⌕</Text>
                    <Text style={styles.remoteEmptyTitle}>搜索书名或作者</Text>
                    <Text style={styles.remoteEmptyCaption}>搜索结果会显示在这里</Text>
                  </View>
                ) : null}
                renderItem={({ item }) => (
                  <Pressable style={({ pressed }) => [styles.remoteBookRow, pressed && styles.pressed]} onPress={() => void openRemoteBook(item)}>
                    <View style={styles.remoteCover}><Text style={styles.remoteCoverText}>{item.title.slice(0, 1)}</Text></View>
                    <View style={styles.remoteBookInfo}>
                      <Text style={styles.bookTitle} numberOfLines={1}>{item.title}</Text>
                      <Text style={styles.remoteAuthor}>{item.author || '作者未知'}</Text>
                      {item.description ? <Text style={styles.remoteDescription} numberOfLines={2}>{item.description}</Text> : null}
                    </View>
                    <Text style={styles.remoteRowArrow}>›</Text>
                  </Pressable>
                )}
              />
            </>
          ) : (
            <>
              <View style={styles.remoteBookDetail}>
                <View style={styles.remoteCoverLarge}><Text style={styles.remoteCoverLargeText}>{selectedRemote.title.slice(0, 1)}</Text></View>
                <View style={styles.remoteDetailInfo}>
                  <Text style={styles.remoteAuthor}>{selectedRemote.author || '作者未知'}</Text>
                  <Text style={styles.remoteChapterCount}>{remoteChapters.length} 个章节</Text>
                  <View style={styles.onlineBadge}><View style={styles.onlineDot} /><Text style={styles.onlineBadgeText}>可解码并保存到本地</Text></View>
                </View>
              </View>
              <View style={styles.onlineNoteCard}>
                <Text style={styles.onlineNoteMark}>i</Text>
                <Text style={styles.onlineNoteText}>选择全书或连续章节范围，App 会读取所选章节 HTML、解码正文并保存为 TXT。</Text>
              </View>
              <View style={styles.chapterRangeSection}>
                <Text style={styles.chapterRangeLabel}>下载章节范围（首尾包含）</Text>
                <View style={styles.chapterRangeRow}>
                  <TextInput
                    accessibilityLabel="起始章节"
                    value={chapterRangeStart}
                    onChangeText={(value) => setChapterRangeStart(value.replace(/\D/g, ''))}
                    keyboardType="number-pad"
                    editable={!remoteBusy && remoteChapters.length > 0}
                    placeholder="起始章"
                    placeholderTextColor="#b4a79a"
                    style={styles.chapterRangeInput}
                  />
                  <Text style={styles.chapterRangeDash}>至</Text>
                  <TextInput
                    accessibilityLabel="结束章节"
                    value={chapterRangeEnd}
                    onChangeText={(value) => setChapterRangeEnd(value.replace(/\D/g, ''))}
                    keyboardType="number-pad"
                    editable={!remoteBusy && remoteChapters.length > 0}
                    placeholder="结束章"
                    placeholderTextColor="#b4a79a"
                    style={styles.chapterRangeInput}
                  />
                  <Text style={styles.chapterRangeTotal}>/ {remoteChapters.length} 章</Text>
                </View>
              {remoteChapters.length > 0 && !chapterRangeValid ? (
                <Text style={styles.rangeHint}>范围需在 1–{remoteChapters.length} 章内，且起始章不能大于结束章。</Text>
              ) : null}
              </View>
              <Pressable
                style={({ pressed }) => [styles.downloadBookButton, pressed && styles.pressed, ((remoteBusy || !chapterRangeValid) && !downloadController.current) && styles.downloadBookButtonDisabled]}
                onPress={() => {
                  if (downloadController.current) downloadController.current.abort();
                  else void downloadRemoteBook();
                }}
                disabled={remoteChapters.length === 0 || ((remoteBusy || !chapterRangeValid) && !downloadController.current)}
              >
                <Text style={styles.downloadBookButtonText}>
                  {downloadController.current
                    ? '停止保存'
                    : remoteBusy
                      ? '正在加载目录…'
                      : !chapterRangeValid
                        ? '请输入有效的章节范围'
                        : parsedRangeStart === 1 && parsedRangeEnd === remoteChapters.length
                          ? `解码并保存整本书 · ${chapterRangeCount} 章`
                          : `解码并保存第 ${parsedRangeStart}–${parsedRangeEnd} 章 · ${chapterRangeCount} 章`}
                </Text>
              </Pressable>
              {downloadProgress ? <Text style={styles.downloadProgress}>{downloadProgress}</Text> : null}
              {remoteError ? <Text style={styles.error}>{remoteError}</Text> : null}
              {remoteBusy ? <ActivityIndicator color="#b64c3d" style={{ marginTop: 12 }} /> : null}
              <FlatList
                style={styles.flexList}
                data={remoteChapters}
                keyExtractor={(chapter) => chapter.id}
                contentContainerStyle={styles.remoteList}
                showsVerticalScrollIndicator={false}
                renderItem={({ item, index }) => (
                  <View style={styles.remoteChapterRow}>
                    <View style={styles.remoteChapterNumber}><Text style={styles.remoteChapterNumberText}>{String(index + 1).padStart(2, '0')}</Text></View>
                    <Text style={styles.remoteChapterTitle} numberOfLines={2}>{item.title}</Text>
                  </View>
                )}
              />
            </>
          )}
        </View>
      </Modal>
      {busy && screen.kind === 'reader' ? <View style={styles.busy}><ActivityIndicator color="#b64c3d" size="large" /></View> : null}
    </View>
  );
}

function stripExtension(value: string) { return value.replace(/\.[^.]+$/, ''); }
function message(error: unknown) { return error instanceof Error ? error.message : String(error); }
const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: '#f6f2ec' },
  center: { flex: 1, justifyContent: 'center', alignItems: 'center', backgroundColor: '#f6f2ec' },
  pressed: { opacity: 0.78 },
  shelf: { flex: 1, paddingTop: 54, paddingHorizontal: 20 },
  shelfHeader: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 24 },
  shelfHeading: { flex: 1 },
  brand: { color: '#332720', fontSize: 28, fontWeight: '800', letterSpacing: 0.2 },
  subtitle: { color: '#907766', fontSize: 13, marginTop: 5 },
  bookCount: { minWidth: 58, height: 58, borderRadius: 19, alignItems: 'center', justifyContent: 'center', backgroundColor: '#eee2d5', marginLeft: 14 },
  bookCountValue: { color: '#a84536', fontSize: 20, fontWeight: '800', lineHeight: 23 },
  bookCountLabel: { color: '#9c806c', fontSize: 10, marginTop: 1 },
  quickActions: { flexDirection: 'row', gap: 11 },
  primaryAction: { flex: 1, minHeight: 106, borderRadius: 18, backgroundColor: '#ae4537', paddingHorizontal: 15, paddingVertical: 13, justifyContent: 'space-between', overflow: 'hidden' },
  actionGlyph: { color: '#ffe9d6', fontSize: 23, fontWeight: '400', lineHeight: 25 },
  actionTitle: { color: '#fffaf4', fontSize: 15, fontWeight: '700', marginTop: 4 },
  actionHint: { color: '#f0c8b3', fontSize: 11, marginTop: 3 },
  secondaryAction: { flex: 1, minHeight: 106, borderRadius: 18, backgroundColor: '#fffdf9', borderWidth: 1, borderColor: '#eadfd3', paddingHorizontal: 15, paddingVertical: 13, justifyContent: 'space-between' },
  actionGlyphSecondary: { color: '#ad4a3b', fontSize: 23, lineHeight: 25 },
  secondaryActionTitle: { color: '#4d392f', fontSize: 15, fontWeight: '700', marginTop: 4 },
  actionHintSecondary: { color: '#a28d7b', fontSize: 11, marginTop: 3 },
  sectionHeading: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginTop: 27, marginBottom: 4 },
  sectionTitle: { color: '#3e3028', fontSize: 20, fontWeight: '800' },
  sectionCaption: { color: '#a09183', fontSize: 12, marginTop: 4 },
  offlineBadge: { flexDirection: 'row', alignItems: 'center', backgroundColor: '#e9eee4', paddingHorizontal: 10, paddingVertical: 7, borderRadius: 20 },
  offlineDot: { width: 6, height: 6, borderRadius: 3, backgroundColor: '#718b63', marginRight: 6 },
  offlineText: { color: '#667c5b', fontSize: 11, fontWeight: '600' },
  error: { color: '#a22e28', backgroundColor: '#f9e7e2', padding: 12, borderRadius: 12, marginTop: 12, lineHeight: 20 },
  emptyCard: { flex: 1, minHeight: 270, alignItems: 'center', justifyContent: 'center', backgroundColor: '#fffdf9', borderRadius: 22, borderWidth: 1, borderColor: '#eee5da', marginTop: 18, marginBottom: 18, paddingHorizontal: 24 },
  emptyIcon: { width: 64, height: 64, borderRadius: 22, alignItems: 'center', justifyContent: 'center', backgroundColor: '#f2e3d2', marginBottom: 18 },
  emptyIconText: { color: '#a84536', fontSize: 27, fontWeight: '700' },
  emptyTitle: { color: '#4a382f', fontSize: 18, fontWeight: '700' },
  empty: { color: '#a09183', textAlign: 'center', marginTop: 8, lineHeight: 21, fontSize: 13 },
  emptyButton: { backgroundColor: '#f5e9df', paddingHorizontal: 18, paddingVertical: 11, borderRadius: 13, marginTop: 18 },
  emptyButtonText: { color: '#a84536', fontWeight: '700', fontSize: 13 },
  bookList: { flexGrow: 1, paddingTop: 15, paddingBottom: 16 },
  flexList: { flex: 1 },
  bookCard: { flexDirection: 'row', alignItems: 'center', backgroundColor: '#fffdf9', borderRadius: 17, padding: 12, marginBottom: 10, borderWidth: 1, borderColor: '#eee5da' },
  bookCardMain: { flex: 1, minWidth: 0, flexDirection: 'row', alignItems: 'center' },
  cover: { width: 57, height: 76, borderRadius: 11, alignItems: 'center', justifyContent: 'center', backgroundColor: '#e8c6a5' },
  coverTxt: { backgroundColor: '#d9d9be' },
  coverEyebrow: { color: '#8c654e', fontSize: 7, letterSpacing: 1.1, fontWeight: '700', marginBottom: 5 },
  coverText: { color: '#714d3a', fontSize: 25, fontWeight: '700' },
  bookInfo: { flex: 1, paddingHorizontal: 13 },
  bookTitle: { color: '#3e3028', fontSize: 15, fontWeight: '700', lineHeight: 21 },
  bookMetaRow: { flexDirection: 'row', alignItems: 'center', marginTop: 8, gap: 8 },
  formatBadge: { color: '#9a6b51', backgroundColor: '#f4e9de', fontSize: 9, fontWeight: '700', letterSpacing: 0.4, paddingHorizontal: 7, paddingVertical: 3, borderRadius: 6, overflow: 'hidden' },
  bookMeta: { color: '#a09183', fontSize: 11 },
  bookChevron: { width: 29, alignItems: 'center' },
  chevron: { color: '#ba9d87', fontSize: 27 },
  bookDeleteButton: { width: 38, height: 38, borderRadius: 13, backgroundColor: '#f8eeeb', alignItems: 'center', justifyContent: 'center', marginLeft: 4 },
  bookDeleteGlyph: { color: '#a84536', fontSize: 24, lineHeight: 27, fontWeight: '400', marginTop: -2 },
  footer: { textAlign: 'center', color: '#b1a69a', fontSize: 10, paddingTop: 7, paddingBottom: 12 },
  reader: { flex: 1, paddingTop: 25, backgroundColor: '#f8f5ef' },
  readerDark: { backgroundColor: '#171614' },
  header: { minHeight: 62, flexDirection: 'row', alignItems: 'center', paddingHorizontal: 18, borderBottomWidth: 1, borderBottomColor: '#ede5db' },
  headerDark: { borderBottomColor: '#38332e' },
  readerHeaderButton: { width: 38, height: 38, borderRadius: 13, backgroundColor: '#efe6dc', alignItems: 'center', justifyContent: 'center' },
  readerHeaderGlyph: { color: '#7c5c49', fontSize: 28, lineHeight: 30, marginTop: -3 },
  readerHeaderTitle: { flex: 1, alignItems: 'center', paddingHorizontal: 10 },
  readerBook: { color: '#4a382f', fontSize: 14, fontWeight: '700', textAlign: 'center' },
  readerHeaderMeta: { color: '#a09183', fontSize: 10, marginTop: 3 },
  readerSettingsHeaderButton: { width: 38, height: 34, borderRadius: 11, backgroundColor: '#efe6dc', alignItems: 'center', justifyContent: 'center', marginRight: 5 },
  readerSettingsHeaderText: { color: '#815d49', fontSize: 12, fontWeight: '800' },
  directoryButton: { minWidth: 48, height: 34, borderRadius: 11, backgroundColor: '#efe6dc', alignItems: 'center', justifyContent: 'center', marginLeft: 5 },
  directoryButtonText: { color: '#815d49', fontSize: 12, fontWeight: '700' },
  chapterContent: { paddingHorizontal: 27, paddingTop: 31, paddingBottom: 40 },
  chapterContentDark: { backgroundColor: '#171614' },
  chapterEyebrow: { color: '#ba8e70', fontSize: 10, fontWeight: '700', letterSpacing: 1.8, marginBottom: 11 },
  chapterTitle: { color: '#382b24', fontSize: 25, fontWeight: '800', marginBottom: 18, lineHeight: 35 },
  chapterDivider: { width: 34, height: 3, borderRadius: 2, backgroundColor: '#bd5948', marginBottom: 22 },
  chapterDividerDark: { backgroundColor: '#aa6254' },
  chapterBody: { color: '#51443a', textAlign: 'left', letterSpacing: 0.15 },
  chapterBodyDark: { color: '#ded5c9' },
  readerContentViewport: { flex: 1, overflow: 'hidden' },
  readerScroll: { flex: 1 },
  pageTurnOverlay: { ...StyleSheet.absoluteFill, justifyContent: 'center' },
  pageTurnHint: { flexDirection: 'row', justifyContent: 'space-between', paddingHorizontal: 8 },
  pageTurnHintText: { color: '#9b6a53', fontSize: 20, opacity: 0.22 },
  pageTurnHintTextDark: { color: '#c7b7a6' },
  readerDock: { backgroundColor: '#fffdf9', borderTopWidth: 1, borderTopColor: '#ece3d8', paddingHorizontal: 17, paddingTop: 10, paddingBottom: 12 },
  readerDockDark: { backgroundColor: '#211f1c', borderTopColor: '#38332e' },
  chapterControls: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', minHeight: 42 },
  chapterStep: { minWidth: 94, minHeight: 38, borderRadius: 12, backgroundColor: '#f5eee6', flexDirection: 'row', alignItems: 'center', justifyContent: 'center', paddingHorizontal: 10 },
  chapterStepDisabled: { backgroundColor: '#f8f5f1' },
  chapterStepDisabledDark: { backgroundColor: '#2a2723' },
  chapterStepGlyph: { color: '#9b6a53', fontSize: 20, marginHorizontal: 3, marginTop: -2 },
  chapterStepText: { color: '#795b49', fontSize: 11, fontWeight: '600' },
  disabledText: { color: '#c9bfb4' },
  counter: { color: '#9e8c7e', fontSize: 11, fontWeight: '600' },
  fontControls: { minHeight: 40, flexDirection: 'row', alignItems: 'center', marginTop: 7 },
  fontLabel: { color: '#a09183', fontSize: 11, marginRight: 11 },
  fontButton: { width: 34, height: 30, borderRadius: 10, backgroundColor: '#f5eee6', alignItems: 'center', justifyContent: 'center' },
  fontButtonText: { color: '#815d49', fontSize: 12, fontWeight: '700' },
  fontSizeValue: { color: '#705b4d', minWidth: 31, textAlign: 'center', fontSize: 11 },
  dockSpacer: { flex: 1 },
  readingMode: { color: '#a09183', fontSize: 10 },
  readerControlDark: { backgroundColor: '#39342f' },
  textDarkPrimary: { color: '#e8e0d6' },
  textDarkSecondary: { color: '#c7b7a6' },
  textDarkMuted: { color: '#94897e' },
  busy: { ...StyleSheet.absoluteFill, backgroundColor: '#f7f3ed99', alignItems: 'center', justifyContent: 'center' },
  modalBackdrop: { flex: 1, justifyContent: 'flex-end', backgroundColor: '#2c211c66' },
  modalCard: { maxHeight: '86%', minHeight: '55%', backgroundColor: '#fffdf9', borderTopLeftRadius: 24, borderTopRightRadius: 24, paddingHorizontal: 18, paddingTop: 20, paddingBottom: 10 },
  modalCardDark: { backgroundColor: '#211f1c' },
  settingsCard: { maxHeight: '92%', minHeight: '66%', backgroundColor: '#fffdf9', borderTopLeftRadius: 24, borderTopRightRadius: 24, paddingHorizontal: 18, paddingTop: 20, paddingBottom: 20 },
  modalHeader: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', paddingBottom: 15, borderBottomWidth: 1, borderBottomColor: '#f0e9e0' },
  modalHeaderDark: { borderBottomColor: '#38332e' },
  modalTitle: { color: '#3d3028', fontSize: 19, fontWeight: '800' },
  modalCaption: { color: '#a09183', fontSize: 11, marginTop: 4 },
  closeButton: { backgroundColor: '#f5eee6', borderRadius: 10, paddingHorizontal: 12, paddingVertical: 8 },
  closeButtonText: { color: '#8d654e', fontSize: 11, fontWeight: '700' },
  modalList: { flex: 1 },
  chapterRow: { minHeight: 54, flexDirection: 'row', alignItems: 'center', borderBottomWidth: 1, borderBottomColor: '#f2ede7', paddingHorizontal: 4 },
  chapterRowDark: { borderBottomColor: '#38332e' },
  directoryIndex: { width: 38, color: '#ae9b89', fontSize: 11, fontWeight: '600' },
  chapterRowTitle: { flex: 1, color: '#5a4b41', fontSize: 13, paddingRight: 8 },
  selected: { color: '#b94737', fontWeight: '700' },
  readingTag: { color: '#ad4a3b', backgroundColor: '#f7e9e3', fontSize: 9, fontWeight: '700', paddingHorizontal: 8, paddingVertical: 5, borderRadius: 8, overflow: 'hidden' },
  chapterRowArrow: { color: '#c1ad9b', fontSize: 22 },
  previewCard: { backgroundColor: '#f8f4ee', borderRadius: 15, padding: 13, marginTop: 15 },
  previewCardDark: { backgroundColor: '#2b2824' },
  previewEyebrow: { color: '#a09183', fontSize: 9, fontWeight: '700', letterSpacing: 0.7, marginBottom: 7 },
  previewText: { color: '#635347', fontSize: 16, letterSpacing: 0.1 },
  settingRow: { minHeight: 70, flexDirection: 'row', alignItems: 'center', borderBottomWidth: 1, borderBottomColor: '#f0e9e0' },
  settingRowDark: { borderBottomColor: '#38332e' },
  settingCopy: { flex: 1 },
  settingTitle: { color: '#514137', fontSize: 13, fontWeight: '700' },
  settingCaption: { color: '#a09183', fontSize: 10, marginTop: 4 },
  themeSwitch: { width: 46, height: 27, borderRadius: 14, padding: 3, justifyContent: 'center', backgroundColor: '#d9d1c8' },
  themeSwitchOn: { backgroundColor: '#a74739' },
  themeSwitchThumb: { width: 21, height: 21, borderRadius: 11, backgroundColor: '#fffdf9' },
  themeSwitchThumbOn: { alignSelf: 'flex-end' },
  settingSection: { paddingTop: 16 },
  settingSectionHeading: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  settingValue: { color: '#a09183', fontSize: 11, fontWeight: '700' },
  fontAdjustRow: { flexDirection: 'row', alignItems: 'center', gap: 11, marginTop: 11 },
  adjustButton: { width: 43, height: 38, borderRadius: 12, backgroundColor: '#f5eee6', alignItems: 'center', justifyContent: 'center' },
  adjustButtonSmall: { color: '#815d49', fontSize: 14, fontWeight: '600' },
  adjustButtonLarge: { color: '#815d49', fontSize: 13, fontWeight: '800' },
  adjustTrack: { flex: 1, height: 5, borderRadius: 3, backgroundColor: '#eee6dd', overflow: 'hidden' },
  adjustTrackDark: { backgroundColor: '#39342f' },
  adjustTrackFill: { height: 5, borderRadius: 3, backgroundColor: '#ae4537' },
  spacingOptions: { flexDirection: 'row', gap: 9, marginTop: 10 },
  pageModeOption: { flex: 1, minHeight: 54, borderRadius: 12, backgroundColor: '#f7f2ec', alignItems: 'center', justifyContent: 'center', borderWidth: 1, borderColor: 'transparent' },
  spacingOption: { flex: 1, minHeight: 48, borderRadius: 12, backgroundColor: '#f7f2ec', alignItems: 'center', justifyContent: 'center', borderWidth: 1, borderColor: 'transparent' },
  spacingOptionSelected: { backgroundColor: '#f8eae4', borderColor: '#d8a095' },
  spacingOptionSelectedDark: { backgroundColor: '#3a2c28', borderColor: '#815147' },
  spacingOptionTitle: { color: '#796657', fontSize: 11, fontWeight: '700' },
  spacingOptionTitleSelected: { color: '#ae4537' },
  spacingOptionValue: { color: '#a09183', fontSize: 9, marginTop: 3 },
  settingsFootnote: { color: '#a99b8e', fontSize: 10, textAlign: 'center', marginTop: 17 },
  remoteRoot: { flex: 1, backgroundColor: '#f6f2ec', paddingTop: 39 },
  remoteHeader: { height: 50, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 16, borderBottomWidth: 1, borderBottomColor: '#ece3d8' },
  remoteBackButton: { width: 54, alignItems: 'flex-start' },
  remoteBackText: { color: '#a84436', fontSize: 12, fontWeight: '700' },
  remoteTitle: { flex: 1, textAlign: 'center', color: '#4a382f', fontSize: 15, fontWeight: '700', paddingHorizontal: 7 },
  searchIntro: { paddingHorizontal: 19, paddingTop: 22 },
  searchIntroTitle: { color: '#3d3028', fontSize: 22, fontWeight: '800' },
  searchIntroCaption: { color: '#a09183', fontSize: 12, marginTop: 5 },
  searchRow: { flexDirection: 'row', marginHorizontal: 17, marginTop: 17, gap: 9 },
  searchInput: { flex: 1, backgroundColor: '#fffdf9', borderWidth: 1, borderColor: '#e8ded2', borderRadius: 13, paddingHorizontal: 14, color: '#3e3028', minHeight: 48, fontSize: 13 },
  searchButton: { justifyContent: 'center', alignItems: 'center', backgroundColor: '#ae4537', borderRadius: 13, paddingHorizontal: 19, minWidth: 67 },
  searchButtonText: { color: '#fffaf4', fontSize: 13, fontWeight: '700' },
  resultCaption: { color: '#a09183', fontSize: 11, paddingHorizontal: 20, paddingTop: 18 },
  remoteList: { flexGrow: 1, paddingHorizontal: 16, paddingTop: 12, paddingBottom: 24 },
  remoteEmpty: { alignItems: 'center', paddingTop: 70 },
  remoteEmptyGlyph: { color: '#c8ad97', fontSize: 38 },
  remoteEmptyTitle: { color: '#6d5749', fontSize: 14, fontWeight: '700', marginTop: 9 },
  remoteEmptyCaption: { color: '#a99b8e', fontSize: 11, marginTop: 5 },
  remoteBookRow: { flexDirection: 'row', alignItems: 'center', backgroundColor: '#fffdf9', borderRadius: 16, padding: 12, marginBottom: 9, borderWidth: 1, borderColor: '#eee5da' },
  remoteCover: { width: 48, height: 61, borderRadius: 9, alignItems: 'center', justifyContent: 'center', backgroundColor: '#ecd2b8' },
  remoteCoverText: { color: '#8e5d43', fontSize: 22, fontWeight: '700' },
  remoteBookInfo: { flex: 1, paddingHorizontal: 12 },
  remoteAuthor: { color: '#9b806d', fontSize: 11, marginTop: 5 },
  remoteDescription: { color: '#a09183', fontSize: 11, lineHeight: 17, marginTop: 6 },
  remoteRowArrow: { color: '#ba9d87', fontSize: 24, paddingHorizontal: 3 },
  remoteBookDetail: { flexDirection: 'row', alignItems: 'center', marginHorizontal: 17, marginTop: 17, padding: 14, backgroundColor: '#fffdf9', borderRadius: 17, borderWidth: 1, borderColor: '#eee5da' },
  remoteCoverLarge: { width: 62, height: 78, borderRadius: 11, alignItems: 'center', justifyContent: 'center', backgroundColor: '#ecd2b8' },
  remoteCoverLargeText: { color: '#8e5d43', fontSize: 29, fontWeight: '700' },
  remoteDetailInfo: { flex: 1, paddingLeft: 14 },
  remoteChapterCount: { color: '#5a4b41', fontSize: 13, fontWeight: '700', marginTop: 4 },
  onlineBadge: { flexDirection: 'row', alignItems: 'center', alignSelf: 'flex-start', backgroundColor: '#eef1e8', borderRadius: 12, paddingHorizontal: 8, paddingVertical: 5, marginTop: 8 },
  onlineDot: { width: 5, height: 5, borderRadius: 3, backgroundColor: '#789063', marginRight: 5 },
  onlineBadgeText: { color: '#73835f', fontSize: 9, fontWeight: '600' },
  onlineNoteCard: { flexDirection: 'row', alignItems: 'center', backgroundColor: '#f0e8de', marginHorizontal: 17, marginTop: 10, paddingHorizontal: 12, paddingVertical: 10, borderRadius: 12 },
  onlineNoteMark: { width: 17, height: 17, borderRadius: 9, overflow: 'hidden', textAlign: 'center', textAlignVertical: 'center', color: '#fffaf4', backgroundColor: '#b48668', fontSize: 11, fontWeight: '700', marginRight: 8 },
  onlineNoteText: { flex: 1, color: '#907766', fontSize: 10, lineHeight: 15 },
  chapterRangeSection: { marginHorizontal: 17, marginTop: 15 },
  chapterRangeLabel: { color: '#6d5749', fontSize: 11, fontWeight: '700', marginBottom: 8 },
  chapterRangeRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 10 },
  chapterRangeInput: { minWidth: 74, height: 42, borderWidth: 1, borderColor: '#e8ded2', borderRadius: 11, backgroundColor: '#fffdf9', color: '#4a382f', textAlign: 'center', fontSize: 14, paddingHorizontal: 9 },
  chapterRangeDash: { color: '#9b806d', fontSize: 12 },
  chapterRangeTotal: { color: '#a09183', fontSize: 11 },
  rangeHint: { color: '#ad4a3b', fontSize: 10, marginTop: 7 },
  downloadBookButton: { minHeight: 48, justifyContent: 'center', alignItems: 'center', backgroundColor: '#ae4537', borderRadius: 13, marginHorizontal: 17, marginTop: 12, paddingHorizontal: 15 },
  downloadBookButtonDisabled: { opacity: 0.58 },
  downloadBookButtonText: { color: '#fffaf4', fontSize: 13, fontWeight: '700' },
  downloadProgress: { color: '#8d654e', fontSize: 11, textAlign: 'center', marginTop: 9, paddingHorizontal: 18 },
  remoteChapterRow: { minHeight: 56, flexDirection: 'row', alignItems: 'center', backgroundColor: '#fffdf9', borderWidth: 1, borderColor: '#eee5da', borderRadius: 13, marginBottom: 7, paddingHorizontal: 12 },
  remoteChapterNumber: { width: 31, height: 31, borderRadius: 10, alignItems: 'center', justifyContent: 'center', backgroundColor: '#f5eee6', marginRight: 11 },
  remoteChapterNumberText: { color: '#a98167', fontSize: 9, fontWeight: '700' },
  remoteChapterTitle: { flex: 1, color: '#534239', fontSize: 12, lineHeight: 18 },
});
