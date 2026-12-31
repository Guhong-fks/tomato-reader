import { StatusBar } from 'expo-status-bar';
import * as DocumentPicker from 'expo-document-picker';
import { Directory, File, Paths } from 'expo-file-system';
import { scanTxtMetadata } from './src/txtMetadata';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import {
  ActivityIndicator,
  Alert,
  View,
} from 'react-native';
import { extractEpubCover, type BookFormat, type Chapter } from './src/epub';
import { openBookReader, deleteBookReaderIndex, type BookReaderChapter, type BookReaderSession } from './src/bookReader';
import ReaderScreen from './src/ReaderScreen';
import PdfReaderScreen from './src/PdfReaderScreen';
import { styles } from './src/appStyles';
import UpdateCenter from './src/UpdateCenter';
import { openOnlineShelfBook } from './src/onlineReader';
import { readerBenchmark } from './src/readerBenchmark';
import { createLocalId } from './src/id';
import { cleanupPdfImportStaging, importPdfToLibrary } from './src/pdfImport';
import { deletePdfPageCache } from './src/pdfPageCache';
import {
  applyLibraryBackup,
  defaultReaderPreferences,
  exportLibrarySnapshot,
  loadAppSetting,
  loadPdfProgress,
  loadProgress,
  loadReaderPreferences,
  loadShelfBooks,
  loadTomatoChapterIds,
  persistAppSetting,
  persistBook,
  persistOnlineBook,
  persistPdfProgress,
  persistProgress,
  renameBookInLibrary,
  removeBookFromLibrary,
  saveTomatoBookSource,
  type Book,
  type Progress,
  type ReaderPreferences,
} from './src/libraryRepository';
import { formatBackupFileName, parseLibraryBackup } from './src/libraryBackup';
import { formatBatchImportSummary, importLocalAssetBatch, type LocalImportAsset } from './src/localImport';
import { appendTomatoChapters, chaptersAfterSaved, recoverTomatoUpdates } from './src/tomatoDownload';
import { getBookCatalog, getBookChapters, searchBooks, type RemoteChapter } from './src/tomatoApi';
import { WebPageWorker } from './src/WebNovelBrowser';
import { useDownloadTasks } from './src/useDownloadTasks';
import NetworkImportScreen from './src/NetworkImportScreen';
import ShelfScreen, { type ShelfSortMode } from './src/ShelfScreen';

type Screen =
  | { kind: 'shelf' }
  | {
    kind: 'reader'; book: Book; reader: BookReaderSession; initialProgress: Progress; initialChapter: BookReaderChapter; readerSource: 'local' | 'online';
    returnToImport?: boolean;
  }
  | { kind: 'pdf-reader'; book: Book; initialPageIndex: number; pageCount: number };

export default function App() {
  const [screen, setScreen] = useState<Screen>({ kind: 'shelf' });
  const [books, setBooks] = useState<Book[]>([]);
  const [shelfSortMode, setShelfSortMode] = useState<ShelfSortMode>('lastRead');
  const [showUpdateCenter, setShowUpdateCenter] = useState(false);
  const [readerPreferences, setReaderPreferences] = useState<ReaderPreferences>(defaultReaderPreferences);
  const [busy, setBusy] = useState(false);
  const [deletingBookId, setDeletingBookId] = useState('');
  const [updatingBookId, setUpdatingBookId] = useState('');
  const [updatePausePending, setUpdatePausePending] = useState(false);
  const [bookUpdateProgress, setBookUpdateProgress] = useState('');
  const [readerUpdateNotice, setReaderUpdateNotice] = useState<{ bookId: string; message: string } | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [showRemote, setShowRemote] = useState(false);
  const [remoteError, setRemoteError] = useState('');
  const [downloadResetKey, setDownloadResetKey] = useState(0);
  const screenRef = useRef<Screen>(screen);
  screenRef.current = screen;
  const readerUpdateNoticeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const onlineReaderController = useRef<AbortController | null>(null);
  const updatePauseRequested = useRef(false);

  const showReaderUpdateNotice = useCallback((bookId: string, text: string) => {
    if (readerUpdateNoticeTimer.current) clearTimeout(readerUpdateNoticeTimer.current);
    setReaderUpdateNotice({ bookId, message: text });
    readerUpdateNoticeTimer.current = setTimeout(() => {
      readerUpdateNoticeTimer.current = null;
      setReaderUpdateNotice((current) => current?.bookId === bookId ? null : current);
    }, 4000);
  }, []);

  useEffect(() => () => {
    if (readerUpdateNoticeTimer.current) clearTimeout(readerUpdateNoticeTimer.current);
  }, []);

  const refreshActiveReaderAfterUpdate = useCallback(async (
    updatedBook: Book,
    result: { count: number; paused: boolean },
  ): Promise<boolean> => {
    const active = screenRef.current;
    if (active.kind !== 'reader' || active.readerSource !== 'local' || active.book.id !== updatedBook.id) {
      return false;
    }
    if (result.count > 0) {
      try {
        const refreshedReader = await openBookReader(updatedBook);
        setScreen((current) => (
          current.kind === 'reader' && current.readerSource === 'local' && current.book.id === updatedBook.id
            ? { ...current, book: updatedBook, reader: refreshedReader }
            : current
        ));
      } catch {
        // Keep current reader session intact; next chapter open or reopen will pick up the updated file.
      }
    }
    const notice = result.paused
      ? (result.count ? `更新已暂停，已追加 ${result.count} 章，目录已更新` : '更新已暂停，尚未写入新章节')
      : `已追加 ${result.count} 个新章节，目录已更新`;
    showReaderUpdateNotice(updatedBook.id, notice);
    return true;
  }, [showReaderUpdateNotice]);

  const refresh = useCallback(async () => setBooks(await loadShelfBooks()), []);
  const handleShelfSortModeChange = useCallback((mode: ShelfSortMode) => {
    setShelfSortMode(mode);
    void persistAppSetting('shelf_sort_mode', mode).catch(() => {});
  }, []);
  const renameBook = async (book: Book, title: string) => {
    await renameBookInLibrary(book.id, title);
    await refresh();
  };
  const {
    downloadTasks,
    downloadProgress,
    restoreTasks,
    isTaskActive,
    enqueueDownloadTask,
    pauseDownloadTask,
    resumeDownloadTask,
    discardDownloadTask,
    savePartialDownloadTask,
    skipFailedChapterAndResume,
    switchTaskSource,
  } = useDownloadTasks({
    loading,
    refresh,
    openBook: (book) => openBook(book),
    isNetworkImportOpen: showRemote,
    setError,
    setNetworkImportError: setRemoteError,
    onCompletedOpen: () => {
      setShowRemote(false);
      setDownloadResetKey((current) => current + 1);
    },
  });

  useEffect(() => {
    cleanupPdfImportStaging();
    const initializeBooks = async () => {
      const loaded = await loadShelfBooks();
      await recoverTomatoUpdates(loaded);
      setBooks(loaded);
      await restoreTasks(loaded);
    };
    Promise.all([initializeBooks(), loadReaderPreferences(), loadAppSetting('shelf_sort_mode')])
      .then(([, preferences, savedSort]) => {
        setReaderPreferences(preferences);
        if (savedSort === 'lastRead' || savedSort === 'recent' || savedSort === 'title') {
          setShelfSortMode(savedSort);
        }
      })
      .catch((e: unknown) => setError(message(e)))
      .finally(() => setLoading(false));
  }, [refresh, restoreTasks]);

  const confirmDeleteBook = (book: Book) => {
    Alert.alert(
      '删除这本书？',
      book.readingMode === 'online'
        ? `「${book.title}」及其阅读进度会从书架移除，不影响另行下载的本地书籍。此操作无法撤销。`
        : `「${book.title}」及其阅读进度会从书架移除，本地保存文件也会删除。此操作无法撤销。`,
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
                if (book.readingMode !== 'online') {
                  if (book.format === 'pdf') deletePdfPageCache(book.id);
                  else deleteBookReaderIndex(book.id);
                }
                await refresh();
                try {
                  if (book.readingMode !== 'online') {
                    const file = new File(book.uri);
                    if (file.exists) file.delete();
                  }
                  if (book.coverUri) {
                    const coverFile = new File(book.coverUri);
                    if (coverFile.exists) coverFile.delete();
                  }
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

  const checkBookUpdates = async (book: Book) => {
    if (book.readingMode === 'online' || book.format !== 'txt' || updatingBookId || deletingBookId) return;
    if (downloadTasks.some((task) => task.outputBookId === book.id
      || (Boolean(book.officialBookId) && task.officialBookId === book.officialBookId))) {
      Alert.alert('先处理下载任务', '这本书有尚未完成的下载任务，请先继续或移除后再检查更新。');
      return;
    }
    updatePauseRequested.current = false;
    setUpdatePausePending(false);
    setUpdatingBookId(book.id);
    setBookUpdateProgress('正在检查目录…');
    try {
      let officialBookId = book.officialBookId ?? '';
      const sourceTitle = book.sourceTitle?.trim() || book.title;
      if (/^(?:\d{1,30}$|tomato~)/.test(officialBookId)) {
        throw new Error('番茄来源已下线，无法联网检查更新；本地 TXT 和书架记录仍可阅读。');
      }
      if (!officialBookId) {
        const matches = await searchBooks(sourceTitle);
        const exactMatches = matches.filter((candidate) => normalizeBookTitle(candidate.title) === normalizeBookTitle(sourceTitle));
        const ids = [...new Set(exactMatches.map((candidate) => candidate.id))];
        if (ids.length !== 1) {
          throw new Error('无法在第三方书库中唯一确认这本书。旧版书籍没有保存来源信息，请重新从书库搜索并下载后再检查更新。');
        }
        officialBookId = ids[0];
      }

      const officialChapters = await getBookChapters(officialBookId);
      if (!officialChapters.length) throw new Error('第三方书库没有返回章节目录，暂时无法检查更新');
      const file = new File(book.uri);
      if (!file.exists) throw new Error('本地 TXT 文件不存在');
      let downloadedIds = await loadTomatoChapterIds(book.id);
      const localContent = scanTxtMetadata(file, { collectTitles: downloadedIds.length === 0 });
      if (downloadedIds.length === 0) {
        const matched = matchDownloadedTomatoChapters(localContent.chapters, officialChapters);
        if (!matched || matched.length !== localContent.chapterCount) {
          throw new Error('无法安全地将本地章节与第三方目录对应，未修改文件。');
        }
        await saveTomatoBookSource(book.id, officialBookId, matched);
        downloadedIds = matched.map((chapter) => chapter.id);
      } else if (book.officialBookId !== officialBookId) {
        await saveTomatoBookSource(book.id, officialBookId, []);
      }

      const newChapters = chaptersAfterSaved(officialChapters, downloadedIds);
      if (!newChapters.length) {
        Alert.alert('已是最新', '本书没有尚未下载的章节。');
        return;
      }

      const controller = new AbortController();
      const result = await appendTomatoChapters(
        { ...book, officialBookId, chapterCount: localContent.chapterCount },
        newChapters,
        controller.signal,
        setBookUpdateProgress,
        () => updatePauseRequested.current,
      );
      await refresh();
      const updatedTargetBook: Book = { ...book, officialBookId, chapterCount: localContent.chapterCount + result.count };
      const handledInReader = typeof refreshActiveReaderAfterUpdate === 'function'
        ? await refreshActiveReaderAfterUpdate(updatedTargetBook, result)
        : false;
      if (!handledInReader) {
        if (result.paused) {
          Alert.alert('更新已暂停', result.count
            ? `已将 ${result.count} 个已完成章节追加到原 TXT 文件末尾。再次点击“更新”即可继续。`
            : '本次更新已暂停，尚未写入新章节。再次点击“更新”即可继续。');
        } else {
          Alert.alert('更新完成', `已将 ${result.count} 个新章节追加到原 TXT 文件末尾。`);
        }
      }
    } catch (e) {
      Alert.alert('检查更新失败', message(e));
    } finally {
      updatePauseRequested.current = false;
      setUpdatePausePending(false);
      setUpdatingBookId('');
      setBookUpdateProgress('');
    }
  };

  const pauseBookUpdate = (bookId: string) => {
    if (updatingBookId !== bookId || updatePauseRequested.current) return;
    updatePauseRequested.current = true;
    setUpdatePausePending(true);
    setBookUpdateProgress('正在安全暂停…');
  };

  const importSingleAsset = async (asset: LocalImportAsset, importStartedAt: number) => {
    let stored: File | undefined;
    let coverFile: File | undefined;
    let savedToShelf = false;
    let localId = '';
    try {
      const name = asset.name || 'book.txt';
      const isPdfCandidate = name.toLowerCase().endsWith('.pdf') || asset.mimeType === 'application/pdf';
      if (isPdfCandidate) {
        readerBenchmark('file-selected', { format: 'pdf', selectionWaitMs: Date.now() - importStartedAt });
        const imported = await importPdfToLibrary({
          sourceUri: asset.uri,
          fileName: name,
          declaredSize: asset.size ?? undefined,
        });
        savedToShelf = imported.savedToShelf;
        return { book: imported.book };
      }

      const format: BookFormat = name.toLowerCase().endsWith('.epub') ? 'epub' : 'txt';
      if (format === 'txt' && !name.toLowerCase().endsWith('.txt')) {
        throw new Error('请选择 EPUB、TXT 或 PDF 文件');
      }

      localId = createLocalId();
      const directory = new Directory(Paths.document, 'books');
      directory.create({ idempotent: true, intermediates: true });
      stored = new File(directory, `${localId}.${format}`);
      readerBenchmark('file-selected', { format, selectionWaitMs: Date.now() - importStartedAt });
      const copyStartedAt = Date.now();
      await new File(asset.uri).copy(stored);
      const fileBytes = stored.size;
      readerBenchmark('import-copy', { format, fileBytes, durationMs: Date.now() - copyStartedAt });
      const provisional: Book = {
        id: localId, title: stripExtension(name), uri: stored.uri,
        format, createdAt: Date.now(), chapterCount: 0,
      };
      const indexStartedAt = Date.now();
      const reader = await openBookReader(provisional);
      readerBenchmark('index-ready', { format, fileBytes, chapterCount: reader.chapters.length, durationMs: Date.now() - indexStartedAt, source: 'import' });
      let coverUri: string | undefined;
      if (format === 'epub') {
        try {
          const extractedCover = await extractEpubCover(stored);
          if (extractedCover) {
            const coverDir = new Directory(Paths.document, 'books', 'covers');
            coverDir.create({ idempotent: true, intermediates: true });
            coverFile = new File(coverDir, `${localId}.${extractedCover.extension}`);
            coverFile.create({ overwrite: true, intermediates: true });
            coverFile.write(extractedCover.bytes);
            coverUri = coverFile.uri;
          }
        } catch { /* Optional cover extraction must never block EPUB import. */ }
      }
      const book: Book = {
        ...provisional,
        title: reader.title || provisional.title,
        chapterCount: reader.chapters.length,
        ...(coverUri ? { coverUri } : {}),
      };
      await persistBook(book);
      savedToShelf = true;
      return { book, reader };
    } catch (error) {
      if (!savedToShelf) {
        try { if (stored?.exists) stored.delete(); } catch { /* Preserve the import error. */ }
        try { if (coverFile?.exists) coverFile.delete(); } catch { /* Preserve the import error. */ }
        if (localId) { try { deleteBookReaderIndex(localId); } catch { /* Index data is disposable. */ } }
      }
      throw error;
    }
  };

  const convertOnlineBookToOffline = async (book: Book) => {
    if (book.readingMode !== 'online' || !book.officialBookId) return;
    const existingTask = downloadTasks.find((task) => task.officialBookId === book.officialBookId);
    if (existingTask) {
      if (existingTask.status === 'paused') {
        await resumeDownloadTask(existingTask, false);
        Alert.alert('已继续转离线下载', `《${book.title}》正在继续下载。`);
      } else {
        Alert.alert('已在下载队列中', `《${book.title}》正在下载或排队中，请从书架查看进度。`);
      }
      return;
    }
    setBusy(true);
    setError('');
    try {
      const catalog = await getBookCatalog(book.officialBookId);
      if (!catalog.chapters.length) throw new Error('未能获取到该书的可下载章节目录');
      const queued = await enqueueDownloadTask({
        title: book.title,
        officialBookId: book.officialBookId,
        ...(catalog.sourceName ? { sourceName: catalog.sourceName } : {}),
        chapters: catalog.chapters,
        firstChapterNumber: 1,
        replaceBookId: book.id,
      });
      if (queued) {
        Alert.alert('已开始转离线下载', `共 ${catalog.chapters.length} 章。下载完成后将自动继承当前阅读进度并替换书架上的在线条目。`);
      }
    } catch (e) {
      setError(`转离线失败：${message(e)}`);
      Alert.alert('转离线失败', message(e));
    } finally {
      setBusy(false);
    }
  };

  const importBook = async () => {
    setError('');
    const importStartedAt = Date.now();
    try {
      const picked = await DocumentPicker.getDocumentAsync({
        type: ['application/epub+zip', 'application/zip', 'text/plain', 'application/pdf'],
        copyToCacheDirectory: false,
        multiple: true,
      });
      if (picked.canceled || !picked.assets.length) return;
      setBusy(true);
      const summary = await importLocalAssetBatch(picked.assets, (asset) => importSingleAsset(asset, importStartedAt));
      if (picked.assets.length === 1) {
        if (summary.succeeded.length === 1) {
          const single = summary.succeeded[0];
          try {
            await refresh();
          } catch (refreshError) {
            setError(`书籍已保存到书架，但刷新列表失败：${message(refreshError)}`);
            return;
          }
          await openBook(single.book, single.reader);
          return;
        }
        const reason = summary.failed[0]?.reason ?? '导入失败';
        setError(reason);
        Alert.alert('导入失败', reason);
        return;
      }
      if (summary.succeeded.length > 0) {
        try {
          await refresh();
        } catch (refreshError) {
          setError(`部分书籍已保存到书架，但刷新列表失败：${message(refreshError)}`);
        }
      }
      const report = formatBatchImportSummary(summary);
      if (summary.succeeded.length === 0) setError(report.body);
      Alert.alert(report.title, report.body);
    } catch (e) {
      setError(message(e));
      Alert.alert('导入失败', message(e));
    } finally {
      setBusy(false);
    }
  };

  const openBookImportOptions = () => {
    Alert.alert('添加书籍', '选择一种导入方式', [
      { text: '取消', style: 'cancel' },
      { text: '本地导入', onPress: () => void importBook() },
      { text: '网络导入', onPress: () => { setShowRemote(true); setRemoteError(''); } },
    ]);
  };

  const exportBackupFile = async () => {
    setBusy(true);
    setError('');
    try {
      const targetDir = await Directory.pickDirectoryAsync();
      const snapshot = await exportLibrarySnapshot();
      const fileName = formatBackupFileName(snapshot.exportedAt);
      const outputFile = targetDir.createFile(fileName, 'application/json');
      outputFile.write(JSON.stringify(snapshot, null, 2));
      Alert.alert(
        '备份已导出',
        `已保存为 ${fileName}\n包含 ${snapshot.books.length} 本书元数据、${snapshot.readingProgress.length + snapshot.pdfProgress.length} 条阅读进度、${snapshot.bookmarks.length} 条书签及阅读偏好。`,
      );
    } catch (e) {
      const detail = message(e);
      if (!/cancel/i.test(detail)) {
        setError(`导出备份失败：${detail}`);
        Alert.alert('导出备份失败', detail);
      }
    } finally {
      setBusy(false);
    }
  };

  const restoreBackupFile = async () => {
    setError('');
    try {
      const picked = await DocumentPicker.getDocumentAsync({
        type: ['application/json', 'text/plain'],
        copyToCacheDirectory: true,
      });
      if (picked.canceled || !picked.assets[0]) return;
      setBusy(true);
      const rawJson = await new File(picked.assets[0].uri).text();
      const backup = parseLibraryBackup(rawJson);
      const report = await applyLibraryBackup(backup);
      await refresh();
      setReaderPreferences(await loadReaderPreferences());
      const missingNotice = report.missingLocalBooks.length
        ? `\n\n以下 ${report.missingLocalBooks.length} 本本地书籍文件不在当前设备，未写入空记录（重新导入原文件后再次恢复即可匹配进度）：\n· ${report.missingLocalBooks.slice(0, 5).join('\n· ')}${report.missingLocalBooks.length > 5 ? `\n· 其余 ${report.missingLocalBooks.length - 5} 本` : ''}`
        : '';
      Alert.alert(
        '备份恢复完成',
        `匹配书架书籍 ${report.matchedBooks} 本，恢复在线书 ${report.restoredOnlineBooks} 本，同步进度 ${report.restoredProgress} 条，恢复书签 ${report.restoredBookmarks} 条，已同步阅读偏好。${missingNotice}`,
      );
    } catch (e) {
      const detail = message(e);
      setError(`恢复备份失败：${detail}`);
      Alert.alert('恢复备份失败', detail);
    } finally {
      setBusy(false);
    }
  };

  const openBackupOptions = () => {
    Alert.alert('数据备份与恢复', '导出或恢复书架元数据、阅读进度、书签与阅读偏好（不含本地大文件本身）', [
      { text: '取消', style: 'cancel' },
      { text: '导出 JSON 备份', onPress: () => void exportBackupFile() },
      { text: '从 JSON 恢复', onPress: () => void restoreBackupFile() },
    ]);
  };

  const openBook = async (book: Book, preparedReader?: BookReaderSession) => {
    setBusy(true);
    setError('');
    const openStartedAt = Date.now();
    if (book.readingMode === 'online') {
      onlineReaderController.current?.abort();
      const controller = new AbortController();
      onlineReaderController.current = controller;
      try {
        const opened = await openOnlineShelfBook(book, controller.signal);
        if (controller.signal.aborted) return;
        void persistProgress(book.id, opened.initialProgress).catch(() => {});
        setScreen({ kind: 'reader', readerSource: 'online', book, ...opened });
      } catch (e) {
        if (!controller.signal.aborted) {
          setError(`在线阅读打开失败：${message(e)}。书架和进度已保留，可稍后重试。`);
          Alert.alert('打开失败', message(e));
        }
        if (onlineReaderController.current === controller) onlineReaderController.current = null;
      } finally { setBusy(false); }
      return;
    }
    let fileBytes = 0;
    try { fileBytes = new File(book.uri).size; } catch { /* Read timing is still useful without a size. */ }
    readerBenchmark('open-start', { bookId: book.id, format: book.format, fileBytes });
    if (book.format === 'pdf') {
      try {
        const pdfFile = new File(book.uri);
        if (!pdfFile.exists) throw new Error('本地 PDF 文件不存在，请重新导入');
        const pdfProgress = await loadPdfProgress(book.id);
        const pageCount = Math.max(1, book.chapterCount || pdfProgress.pageCount || 1);
        const initialPageIndex = Math.max(0, Math.min(pageCount - 1, pdfProgress.pageIndex));
        void persistPdfProgress(book.id, { pageIndex: initialPageIndex, pageCount }).catch(() => {});
        setScreen({ kind: 'pdf-reader', book, initialPageIndex, pageCount });
      } catch (e) {
        setError(message(e));
        Alert.alert('打开失败', message(e));
      } finally {
        setBusy(false);
      }
      return;
    }
    try {
      const reader = preparedReader ?? await openBookReader(book);
      const indexReadyAt = Date.now();
      readerBenchmark('index-ready', { bookId: book.id, format: book.format, chapterCount: reader.chapters.length, durationMs: indexReadyAt - openStartedAt, source: preparedReader ? 'prepared' : 'cache-or-build' });
      const storedProgress = await loadProgress(book.id);
      const progress = reader.restoreProgress?.(storedProgress) ?? storedProgress;
      const chapterIndex = Math.max(0, Math.min(reader.chapters.length - 1, progress.chapterIndex));
      const textOffset = reader.loadNextTextWindow ? (progress.textOffset ?? 0) : 0;
      const initialChapter = await reader.loadChapter(chapterIndex, textOffset);
      readerBenchmark('chapter-ready', { bookId: book.id, chapterIndex, textChars: initialChapter.text.length, durationMs: Date.now() - indexReadyAt });
      const initialProgress = { chapterIndex, scrollY: textOffset > 0 ? 0 : progress.scrollY, textOffset };
      void persistProgress(book.id, initialProgress).catch(() => {});
      setScreen({ kind: 'reader', readerSource: 'local', book, reader,
        initialProgress, initialChapter });
    } catch (e) {
      setError(message(e));
      Alert.alert('打开失败', message(e));
    } finally {
      setBusy(false);
    }
  };



  if (loading) return <View style={styles.center}><ActivityIndicator color="#b64c3d" size="large" /></View>;

  return (
    <SafeAreaProvider style={styles.root}>
      <StatusBar
        hidden={screen.kind === 'reader' || screen.kind === 'pdf-reader'}
        style={(screen.kind === 'reader' || screen.kind === 'pdf-reader') && readerPreferences.darkMode ? 'light' : 'dark'}
        animated
      />
      <ShelfScreen
        visible={screen.kind === 'shelf'}
        books={books}
        busy={busy}
        error={error}
        bookUpdateProgress={bookUpdateProgress}
        downloadTasks={downloadTasks}
        downloadProgress={downloadProgress}
        deletingBookId={deletingBookId}
        updatingBookId={updatingBookId}
        updatePausePending={updatePausePending}
        initialSortMode={shelfSortMode}
        onSortModeChange={handleShelfSortModeChange}
        isTaskActive={isTaskActive}
        onOpenImport={openBookImportOptions}
        onOpenUpdates={() => setShowUpdateCenter(true)}
        onOpenBackup={openBackupOptions}
        onOpenBook={(book) => void openBook(book)}
        onPauseBookUpdate={pauseBookUpdate}
        onCheckBookUpdates={(book) => void checkBookUpdates(book)}
        onDeleteBook={confirmDeleteBook}
        onRenameBook={renameBook}
        onConvertOnlineBook={(book) => void convertOnlineBookToOffline(book)}
        onPauseDownloadTask={pauseDownloadTask}
        onResumeDownloadTask={resumeDownloadTask}
        onDiscardDownloadTask={discardDownloadTask}
        onSavePartialDownloadTask={savePartialDownloadTask}
        onSkipFailedChapter={skipFailedChapterAndResume}
        onSwitchTaskSource={switchTaskSource}
      />
      {screen.kind === 'reader' ? (
        <ReaderScreen
          book={screen.book}
          reader={screen.reader}
          initialProgress={screen.initialProgress}
          initialChapter={screen.initialChapter}
          initialPreferences={readerPreferences}
          sourceLabel={screen.readerSource === 'online' ? '网页在线' : undefined}
          isOnShelf={books.some((book) => book.id === screen.book.id)}
          onAddToShelf={screen.readerSource === 'online' ? async () => {
            await persistOnlineBook({ ...screen.book, chapterCount: screen.reader.chapters.length });
            await refresh();
          } : undefined}
          onConvertToOffline={screen.readerSource === 'online' ? () => {
            void convertOnlineBookToOffline(screen.book);
          } : undefined}
          error={error}
          updateStatusText={screen.readerSource === 'local' && updatingBookId === screen.book.id ? bookUpdateProgress : undefined}
          updateNotice={readerUpdateNotice?.bookId === screen.book.id ? readerUpdateNotice.message : undefined}
          updatePausePending={screen.readerSource === 'local' && updatingBookId === screen.book.id ? updatePausePending : false}
          onPauseUpdate={screen.readerSource === 'local' && updatingBookId === screen.book.id ? () => pauseBookUpdate(screen.book.id) : undefined}
          onClose={() => {
            if (screen.readerSource === 'online') {
              onlineReaderController.current?.abort();
              onlineReaderController.current = null;
              setShowRemote(Boolean(screen.returnToImport) && !books.some((book) => book.id === screen.book.id));
            }
            setScreen({ kind: 'shelf' });
            setError('');
            void refresh().catch(() => {});
          }}
          onError={setError}
          onPreferencesChange={setReaderPreferences}
        />
      ) : screen.kind === 'pdf-reader' ? (
        <PdfReaderScreen
          book={screen.book}
          initialPageIndex={screen.initialPageIndex}
          pageCount={screen.pageCount}
          darkMode={readerPreferences.darkMode}
          keepAwake={readerPreferences.keepAwake}
          customBrightness={readerPreferences.customBrightness}
          onClose={() => {
            setScreen({ kind: 'shelf' });
            setError('');
            void refresh().catch(() => {});
          }}
          onError={setError}
        />
      ) : null}
      <NetworkImportScreen
        visible={showRemote}
        books={books}
        updatingBook={Boolean(updatingBookId)}
        downloadTasks={downloadTasks}
        downloadProgress={downloadProgress}
        networkError={remoteError}
        downloadResetKey={downloadResetKey}
        isTaskActive={isTaskActive}
        onPauseDownloadTask={pauseDownloadTask}
        onResumeDownloadTask={resumeDownloadTask}
        onEnqueueDownloadTask={enqueueDownloadTask}
        onClose={() => setShowRemote(false)}
        onOpenOnlineReader={({ book, reader, initialProgress, initialChapter, returnToImport, controller }) => {
          onlineReaderController.current?.abort();
          onlineReaderController.current = controller;
          setScreen({ kind: 'reader', readerSource: 'online', returnToImport, book, reader, initialProgress, initialChapter });
          setShowRemote(false);
        }}
      />
      <WebPageWorker />
      <UpdateCenter visible={showUpdateCenter} onClose={() => setShowUpdateCenter(false)} />
      {busy ? <View style={styles.busy}><ActivityIndicator color="#b64c3d" size="large" /></View> : null}
    </SafeAreaProvider>
  );
}

function stripExtension(value: string) { return value.replace(/\.[^.]+$/, ''); }
function message(error: unknown) { return error instanceof Error ? error.message : String(error); }
function normalizeBookTitle(value: string) {
  return value.normalize('NFKC').toLocaleLowerCase().replace(/[\s\p{P}\p{S}_]+/gu, '');
}
function matchDownloadedTomatoChapters(
  localChapters: Pick<Chapter, 'title'>[],
  officialChapters: RemoteChapter[],
): Array<{ id: string; title: string; order: number }> | null {
  const matched: Array<{ id: string; title: string; order: number }> = [];
  let nextIndex = 0;
  for (const localChapter of localChapters) {
    const title = normalizeBookTitle(localChapter.title);
    const index = officialChapters.findIndex((chapter, candidateIndex) =>
      candidateIndex >= nextIndex && normalizeBookTitle(chapter.title) === title,
    );
    if (index < 0) return null;
    matched.push({ id: officialChapters[index].id, title: officialChapters[index].title, order: index });
    nextIndex = index + 1;
  }
  return matched;
}
