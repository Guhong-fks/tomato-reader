import { StatusBar } from 'expo-status-bar';
import * as DocumentPicker from 'expo-document-picker';
import { Directory, File, Paths } from 'expo-file-system';
import { strFromU8 } from 'fflate';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import {
  ActivityIndicator,
  Alert,
  FlatList,
  Keyboard,
  Modal,
  Pressable,
  ScrollView,
  Text,
  TextInput,
  View,
} from 'react-native';
import { importBookContent, type BookFormat, type Chapter } from './src/epub';
import { openBookReader, deleteBookReaderIndex, type BookReaderChapter, type BookReaderSession } from './src/bookReader';
import ReaderScreen from './src/ReaderScreen';
import { styles } from './src/appStyles';
import UpdateCenter from './src/UpdateCenter';
import { createOnlineReaderSession, openOnlineShelfBook } from './src/onlineReader';
import { readerBenchmark } from './src/readerBenchmark';
import { createLocalId } from './src/id';
import {
  defaultReaderPreferences,
  loadBooks,
  loadProgress,
  loadDownloadTasks,
  loadReaderPreferences,
  loadTomatoChapterIds,
  persistBook,
  persistOnlineBook,
  renameBookInLibrary,
  persistDownloadTask,
  clearDownloadTask,
  removeBookFromLibrary,
  saveTomatoBookSource,
  type Book,
  type Progress,
  type ReaderPreferences,
  type DownloadTask,
} from './src/libraryRepository';
import { appendTomatoChapters, chaptersAfterSaved, downloadTomatoBook, discardTomatoDownloadFiles, recoverTomatoUpdates } from './src/tomatoDownload';
import { MAX_CONCURRENT_DOWNLOAD_TASKS, selectRunnableDownloadTasks } from './src/downloadTaskQueue';
import { getBookCatalog, getBookChapters, getDownloadSources, resolveBookLink, searchBooks,
  getReaderChapter, type RemoteBook, type RemoteChapter, type RemoteSource } from './src/tomatoApi';
import WebNovelBrowser, { WebPageWorker } from './src/WebNovelBrowser';
import { inspectWebResource } from './src/webNovelSources';
import type { WebPageSnapshot } from './src/webPageSession';
import { parseNetworkImportInput } from './src/networkImportInput';
import { splitSourceRef } from './src/sourceIdentity';
import { groupSearchBooks } from './src/bookSearchGroups';
import type { SourceSearchStatus } from './src/tomatoApi';

type Screen = { kind: 'shelf' } | {
  kind: 'reader'; book: Book; reader: BookReaderSession; initialProgress: Progress; initialChapter: BookReaderChapter; readerSource: 'local' | 'online';
  returnToImport?: boolean;
};

export default function App() {
  const [screen, setScreen] = useState<Screen>({ kind: 'shelf' });
  const [books, setBooks] = useState<Book[]>([]);
  const [shelfQuery, setShelfQuery] = useState('');
  const [shelfSortMode, setShelfSortMode] = useState<'recent' | 'title'>('recent');
  const [managedBook, setManagedBook] = useState<Book | null>(null);
  const [showUpdateCenter, setShowUpdateCenter] = useState(false);
  const [editingBookTitle, setEditingBookTitle] = useState(false);
  const [bookTitleDraft, setBookTitleDraft] = useState('');
  const [bookTitleError, setBookTitleError] = useState('');
  const [renamingBook, setRenamingBook] = useState(false);
  const [readerPreferences, setReaderPreferences] = useState<ReaderPreferences>(defaultReaderPreferences);
  const [busy, setBusy] = useState(false);
  const [deletingBookId, setDeletingBookId] = useState('');
  const [updatingBookId, setUpdatingBookId] = useState('');
  const [updatePausePending, setUpdatePausePending] = useState(false);
  const [bookUpdateProgress, setBookUpdateProgress] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [showRemote, setShowRemote] = useState(false);
  const [remoteQuery, setRemoteQuery] = useState('');
  const [importLinks, setImportLinks] = useState<string[]>([]);
  const importController = useRef<AbortController | null>(null);
  const [remoteBooks, setRemoteBooks] = useState<RemoteBook[]>([]);
  const [remoteSources, setRemoteSources] = useState<RemoteSource[]>([]);
  const [sourceScope, setSourceScope] = useState('all');
  const [sourceSearchStatus, setSourceSearchStatus] = useState<SourceSearchStatus[]>([]);
  const [bookAvailability, setBookAvailability] = useState<Record<string, { state: 'catalog' | 'readable' | 'failed'; count?: number; message?: string }>>({});
  const [showWebBrowser, setShowWebBrowser] = useState(false);
  const [browserQuery, setBrowserQuery] = useState('');
  const [webPreview, setWebPreview] = useState('');
  const [webVerified, setWebVerified] = useState(false);
  const [searchWarning, setSearchWarning] = useState('');
  const [loadingSources, setLoadingSources] = useState(false);
  const [selectedRemote, setSelectedRemote] = useState<RemoteBook | null>(null);
  const [remoteChapters, setRemoteChapters] = useState<RemoteChapter[]>([]);
  const [chapterRangeStart, setChapterRangeStart] = useState('1');
  const [chapterRangeEnd, setChapterRangeEnd] = useState('');
  const [remoteBusy, setRemoteBusy] = useState(false);
  const [remoteError, setRemoteError] = useState('');
  const [downloadProgress, setDownloadProgress] = useState<Record<string, string>>({});
  const [downloadTasks, setDownloadTasks] = useState<DownloadTask[]>([]);
  const downloadControllers = useRef(new Map<string, AbortController>());
  const openWhenDownloadCompletes = useRef(new Set<string>());
  const onlineReaderController = useRef<AbortController | null>(null);
  const updatePauseRequested = useRef(false);

  const refresh = useCallback(async () => setBooks(await loadBooks()), []);
  const updateDownloadTaskState = useCallback((task: DownloadTask) => {
    setDownloadTasks((current) => [task, ...current.filter((item) => item.outputBookId !== task.outputBookId)]);
  }, []);
  const removeDownloadTaskState = useCallback((taskId: string) => {
    setDownloadTasks((current) => current.filter((task) => task.outputBookId !== taskId));
    setDownloadProgress((current) => {
      const next = { ...current };
      delete next[taskId];
      return next;
    });
  }, []);
  const openBookManager = (book: Book) => {
    setManagedBook(book);
    setEditingBookTitle(false);
    setBookTitleDraft(book.title);
    setBookTitleError('');
  };
  const closeBookManager = () => {
    setManagedBook(null);
    setEditingBookTitle(false);
    setBookTitleError('');
  };
  const saveBookTitle = async () => {
    if (!managedBook || renamingBook) return;
    const title = bookTitleDraft.trim();
    if (!title) { setBookTitleError('书名不能为空'); return; }
    if (title.length > 120) { setBookTitleError('书名不能超过120个字符'); return; }
    setRenamingBook(true);
    setBookTitleError('');
    try {
      await renameBookInLibrary(managedBook.id, title);
      await refresh();
      closeBookManager();
    } catch (e) {
      setBookTitleError(`修改失败：${message(e)}`);
    } finally {
      setRenamingBook(false);
    }
  };
  const runAfterManagerClose = (action: (book: Book) => void) => {
    if (!managedBook) return;
    const book = managedBook;
    closeBookManager();
    setTimeout(() => action(book), 320);
  };
  useEffect(() => {
    const initializeBooks = async () => {
      const loaded = await loadBooks();
      await recoverTomatoUpdates(loaded);
      setBooks(loaded);
      const tasks = await loadDownloadTasks();
      const pendingTasks: DownloadTask[] = [];
      for (const task of tasks) {
        if (loaded.some((book) => book.id === task.outputBookId)) {
          await clearDownloadTask(task.outputBookId);
        } else {
          pendingTasks.push(task);
        }
      }
      setDownloadTasks(pendingTasks);
    };
    Promise.all([initializeBooks(), loadReaderPreferences()])
      .then(([, preferences]) => {
        setReaderPreferences(preferences);
      })
      .catch((e: unknown) => setError(message(e)))
      .finally(() => setLoading(false));
  }, [refresh]);
  useEffect(() => {
    if (!showRemote) return;
    let active = true;
    setLoadingSources(true);
    setRemoteSources([]);
    setSourceScope('all');
    getDownloadSources().then((sources) => {
      if (!active) return;
      setRemoteSources(sources);
      setSourceScope('all');
    }).catch((e: unknown) => { if (active) setRemoteError(`书源加载失败：${message(e)}`); })
      .finally(() => { if (active) setLoadingSources(false); });
    return () => { active = false; };
  }, [showRemote]);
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
                if (book.readingMode !== 'online') deleteBookReaderIndex(book.id);
                await refresh();
                try {
                  if (book.readingMode !== 'online') {
                    const file = new File(book.uri);
                    if (file.exists) file.delete();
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
    if (downloadTasks.length > 0) {
      Alert.alert('先处理下载任务', '请先从书架继续或移除尚未完成的下载任务。');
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
      const localBytes = await file.bytes();
      if (!strFromU8(localBytes).trimStart().startsWith('=== TOMATO_BOOK_EXPORT_V1 ===')) {
        throw new Error('此 TXT 不是番茄阅读器下载文件，无法安全追加章节。');
      }
      const localContent = importBookContent(localBytes, 'txt', `${sourceTitle}.txt`);
      let downloadedIds = await loadTomatoChapterIds(book.id);
      if (downloadedIds.length === 0) {
        const matched = matchDownloadedTomatoChapters(localContent.chapters, officialChapters);
        if (!matched || matched.length !== localContent.chapters.length) {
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
        { ...book, officialBookId, chapterCount: localContent.chapters.length },
        newChapters,
        controller.signal,
        setBookUpdateProgress,
        () => updatePauseRequested.current,
      );
      await refresh();
      if (result.paused) {
        Alert.alert('更新已暂停', result.count
          ? `已将 ${result.count} 个已完成章节追加到原 TXT 文件末尾。再次点击“更新”即可继续。`
          : '本次更新已暂停，尚未写入新章节。再次点击“更新”即可继续。');
      } else {
        Alert.alert('更新完成', `已将 ${result.count} 个新章节追加到原 TXT 文件末尾。`);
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

  const importBook = async () => {
    setError('');
    const importStartedAt = Date.now();
    let stored: File | undefined;
    let savedToShelf = false;
    let localId = '';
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
      const book: Book = { ...provisional, title: reader.title || provisional.title, chapterCount: reader.chapters.length };
      await persistBook(book);
      savedToShelf = true;
      await refresh();
      await openBook(book, reader);
    } catch (e) {
      if (!savedToShelf) {
        try { if (stored?.exists) stored.delete(); } catch { /* Preserve the import error. */ }
        if (localId) { try { deleteBookReaderIndex(localId); } catch { /* Index data is disposable. */ } }
      }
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

  const cancelNetworkImport = () => {
    importController.current?.abort();
    importController.current = null;
    setSourceSearchStatus((current) => current.map((status) => status.state === 'searching'
      ? { ...status, state: 'stopped', message: '此次搜索已停止，可重新搜索' } : status));
    setRemoteBusy(false);
  };
  const closeNetworkImport = () => {
    cancelNetworkImport();
    setShowRemote(false);
  };
  const browseImportLink = (url: string) => {
    Keyboard.dismiss();
    setBrowserQuery(url);
    setShowWebBrowser(true);
  };
  const importedWebBooks = books.filter((book) => book.officialBookId?.startsWith('web~'))
    .filter((book, index, all) => all.findIndex((other) => other.officialBookId === book.officialBookId) === index).slice(0, 5);

  const bookGroups = groupSearchBooks(remoteBooks);

  const runSearch = async () => {
    if (remoteBusy || loadingSources) return;
    const input = parseNetworkImportInput(remoteQuery);
    if (input.kind === 'error') { setRemoteError(input.message); return; }
    Keyboard.dismiss();
    setRemoteError(''); setRemoteBooks([]); setImportLinks([]); setSourceSearchStatus([]);
    setSelectedRemote(null); setSearchWarning(''); setRemoteChapters([]);
    if (input.kind === 'links') {
      if (input.links.length > 1) { setImportLinks(input.links); return; }
      if (sourceScope === 'web') { browseImportLink(input.links[0]); return; }
    } else if (sourceScope === 'web') { browseImportLink(input.keyword); return; }
    const controller = new AbortController();
    importController.current = controller;
    setRemoteBusy(true);
    try {
      if (input.kind === 'links') {
        const book = await resolveBookLink(input.links[0]);
        if (!controller.signal.aborted) await openRemoteBook(book);
      } else {
        const found = await searchBooks(input.keyword, sourceScope || undefined,
          (warning) => { if (!controller.signal.aborted) setSearchWarning(warning); }, controller.signal,
          (results, statuses) => {
            if (controller.signal.aborted) return;
            setRemoteBooks(results); setSourceSearchStatus(statuses);
          });
        if (controller.signal.aborted) return;
        setRemoteBooks(found);
        if (!found.length) setRemoteError('没有找到相关书籍，可用“网页找源”补充搜索。');
      }
    } catch (e) { if (!controller.signal.aborted) setRemoteError(`搜索失败：${message(e)}`); }
    finally {
      if (importController.current === controller) { importController.current = null; setRemoteBusy(false); }
    }
  };

  const openRemoteBook = async (book: RemoteBook) => {
    importController.current?.abort();
    setSourceSearchStatus((current) => current.map((status) => status.state === 'searching'
      ? { ...status, state: 'stopped', message: '已选择书籍，此来源搜索已停止，可重新搜索' } : status));
    const controller = new AbortController();
    importController.current = controller;
    setRemoteBusy(true); setRemoteError(''); setRemoteChapters([]);
    setChapterRangeStart('1'); setChapterRangeEnd('');
    setWebPreview(''); setWebVerified(false); setSelectedRemote(book);
    try {
      const catalog = await getBookCatalog(book.id, controller.signal);
      if (controller.signal.aborted) return;
      setSelectedRemote({ ...book, title: catalog.title,
        author: catalog.author || book.author,
        sourceId: catalog.sourceId || book.sourceId, sourceName: catalog.sourceName || book.sourceName });
      setRemoteBooks((current) => current.map((item) => item.id === book.id
        ? { ...item, title: catalog.title, author: catalog.author || item.author } : item));
      setRemoteChapters(catalog.chapters); setChapterRangeEnd(String(catalog.chapters.length));
      setBookAvailability((current) => ({ ...current, [book.id]: { state: 'catalog', count: catalog.chapters.length } }));
      const first = book.sourceId === 'web' ? catalog.chapters[0]
        : catalog.chapters.find((chapter) => chapter.accessible !== false && /第.+[章回节]/.test(chapter.title))
          ?? catalog.chapters.find((chapter) => chapter.accessible !== false);
      if (!first) throw new Error('目录中没有可试读的章节');
      const preview = await getReaderChapter(book.id, first.id, first.title, controller.signal);
      if (controller.signal.aborted) return;
      setWebPreview(`试读第 ${catalog.chapters.indexOf(first) + 1} 章 · ${preview.text.length} 字\n${preview.text.slice(0, 240)}`);
      setWebVerified(true);
      setBookAvailability((current) => ({ ...current, [book.id]: { state: 'readable', count: catalog.chapters.length } }));
    } catch (e) {
      if (!controller.signal.aborted) {
        setRemoteError(`目录或试读失败：${message(e)}。可返回结果选择其他来源。`);
        setBookAvailability((current) => ({ ...current, [book.id]: { ...current[book.id], state: 'failed', message: message(e) } }));
      }
    } finally {
      if (importController.current === controller) { importController.current = null; setRemoteBusy(false); }
    }
  };

  const chooseWebResource = async (page: WebPageSnapshot, signal: AbortSignal) => {
    const entry = await inspectWebResource(page, signal);
    if (signal.aborted) return;
    if (entry.chapterIndex !== undefined && entry.initialChapter) {
      importController.current?.abort();
      onlineReaderController.current?.abort();
      const controller = new AbortController();
      onlineReaderController.current = controller;
      const book = entry.book;
      const reader = createOnlineReaderSession(book, entry.catalog.chapters, controller.signal);
      const readerBook: Book = {
        id: book.id, title: book.title, uri: book.resourceUrl ?? '', format: 'txt',
        createdAt: Date.now(), chapterCount: reader.chapters.length, officialBookId: book.id, readingMode: 'online',
      };
      setScreen({ kind: 'reader', readerSource: 'online', returnToImport: true, book: readerBook, reader,
        initialProgress: { chapterIndex: entry.chapterIndex, scrollY: 0, textOffset: 0 },
        initialChapter: entry.initialChapter });
      setShowWebBrowser(false);
      setShowRemote(false);
      return;
    }
    setShowWebBrowser(false);
    await openRemoteBook(entry.book);
  };

  const startOnlineReading = async () => {
    const book = selectedRemote;
    if (!book || book.sourceId !== 'web' || !remoteChapters.length || !webVerified || remoteBusy) return;
    const controller = new AbortController();
    importController.current?.abort();
    importController.current = controller;
    onlineReaderController.current?.abort();
    onlineReaderController.current = controller;
    setRemoteBusy(true);
    setRemoteError('');
    let readerOpened = false;
    try {
      const reader = createOnlineReaderSession(book, remoteChapters, controller.signal);
      const progress = await loadProgress(book.id);
      const chapterIndex = Math.max(0, Math.min(reader.chapters.length - 1, progress.chapterIndex));
      const initialChapter = await reader.loadChapter(chapterIndex);
      if (controller.signal.aborted) return;
      const readerBook: Book = {
        id: book.id, title: book.title, uri: book.resourceUrl ?? '', format: 'txt',
        createdAt: Date.now(), chapterCount: reader.chapters.length, officialBookId: book.id, readingMode: 'online',
      };
      setScreen({ kind: 'reader', readerSource: 'online', returnToImport: true, book: readerBook, reader,
        initialProgress: { chapterIndex, scrollY: progress.scrollY, textOffset: 0 }, initialChapter });
      setShowRemote(false);
      readerOpened = true;
    } catch (e) {
      if (!controller.signal.aborted) setRemoteError(`无法进入阅读模式：${message(e)}`);
    } finally {
      if (!readerOpened && onlineReaderController.current === controller) onlineReaderController.current = null;
      if (importController.current === controller) {
        importController.current = null;
        setRemoteBusy(false);
      }
    }
  };

  const downloadRemoteBook = async () => {
    if (!selectedRemote || remoteChapters.length === 0 || remoteBusy
      || !webVerified) return;
    const existingTask = downloadTasks.find((task) => task.officialBookId === selectedRemote.id);
    if (existingTask) {
      if (existingTask.status === 'paused') await resumeDownloadTask(existingTask, true);
      else setRemoteError(existingTask.status === 'queued' ? '此书的下载任务正在排队。' : '此书已有下载任务正在运行。');
      return;
    }
    const rangeStart = Number(chapterRangeStart);
    const rangeEnd = Number(chapterRangeEnd);
    if (!Number.isInteger(rangeStart) || !Number.isInteger(rangeEnd)
      || rangeStart < 1 || rangeEnd < rangeStart || rangeEnd > remoteChapters.length) {
      setRemoteError(`请输入 1 到 ${remoteChapters.length} 之间的有效章节范围，起始章不能大于结束章。`);
      return;
    }
    const selectedChapters = remoteChapters.slice(rangeStart - 1, rangeEnd);
    setRemoteError('');
    try {
      const task: DownloadTask = {
        version: 1,
        outputBookId: createLocalId(),
        title: selectedRemote.title,
        officialBookId: selectedRemote.id,
        chapters: selectedChapters,
        firstChapterNumber: rangeStart,
        status: downloadControllers.current.size < MAX_CONCURRENT_DOWNLOAD_TASKS ? 'running' : 'queued',
        lastError: '',
      };
      const openWhenComplete = downloadControllers.current.size === 0
        && !downloadTasks.some((item) => item.status === 'running' || item.status === 'queued');
      await persistDownloadTask(task);
      updateDownloadTaskState(task);
      if (openWhenComplete) openWhenDownloadCompletes.current.add(task.outputBookId);
      if (task.status === 'running') void runDownloadTask(task, openWhenComplete);
    } catch (e) {
      setRemoteError(`无法保存下载任务：${message(e)}`);
    }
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
    try {
      const reader = preparedReader ?? await openBookReader(book);
      const indexReadyAt = Date.now();
      readerBenchmark('index-ready', { bookId: book.id, format: book.format, chapterCount: reader.chapters.length, durationMs: indexReadyAt - openStartedAt, source: preparedReader ? 'prepared' : 'cache-or-build' });
      const progress = await loadProgress(book.id);
      const chapterIndex = Math.max(0, Math.min(reader.chapters.length - 1, progress.chapterIndex));
      const textOffset = reader.loadNextTextWindow ? (progress.textOffset ?? 0) : 0;
      const initialChapter = await reader.loadChapter(chapterIndex, textOffset);
      readerBenchmark('chapter-ready', { bookId: book.id, chapterIndex, textChars: initialChapter.text.length, durationMs: Date.now() - indexReadyAt });
      setScreen({ kind: 'reader', readerSource: 'local', book, reader,
        initialProgress: { chapterIndex, scrollY: textOffset > 0 ? 0 : progress.scrollY, textOffset }, initialChapter });
    } catch (e) {
      setError(message(e));
      Alert.alert('打开失败', message(e));
    } finally {
      setBusy(false);
    }
  };

  const runDownloadTask = async (task: DownloadTask, openWhenComplete: boolean) => {
    if (downloadControllers.current.has(task.outputBookId)
      || downloadControllers.current.size >= MAX_CONCURRENT_DOWNLOAD_TASKS) return;
    if (openWhenComplete) openWhenDownloadCompletes.current.add(task.outputBookId);
    if (/^(?:\d{1,30}$|tomato~)/.test(task.officialBookId)) {
      const paused: DownloadTask = { ...task, status: 'paused', lastError: '番茄来源已下线，无法继续联网下载；已完成章节仍保留。' };
      try { await persistDownloadTask(paused); } catch { /* Keep the task visible even if its status cannot be saved. */ }
      updateDownloadTaskState(paused);
      openWhenDownloadCompletes.current.delete(task.outputBookId);
      setError(paused.lastError);
      return;
    }
    const controller = new AbortController();
    downloadControllers.current.set(task.outputBookId, controller);
    const running: DownloadTask = { ...task, status: 'running', lastError: '' };
    updateDownloadTaskState(running);
    setRemoteError('');
    setError('');
    try {
      await persistDownloadTask(running);
      const { book } = await downloadTomatoBook({
        title: task.title,
        officialBookId: task.officialBookId,
        chapters: task.chapters,
        firstChapterNumber: task.firstChapterNumber,
        localBookId: task.outputBookId,
        signal: controller.signal,
        onProgress: (progress) => setDownloadProgress((current) => ({ ...current, [task.outputBookId]: progress })),
      });
      await clearDownloadTask(task.outputBookId);
      removeDownloadTaskState(task.outputBookId);
      await refresh();
      const shouldOpenWhenComplete = openWhenDownloadCompletes.current.has(task.outputBookId);
      openWhenDownloadCompletes.current.delete(task.outputBookId);
      if (shouldOpenWhenComplete) {
        setShowRemote(false);
        setSelectedRemote(null);
        void openBook(book);
      }
    } catch (e) {
      const detail = controller.signal.aborted ? '' : message(e);
      const paused: DownloadTask = {
        ...running,
        status: 'paused',
        lastError: detail,
      };
      try { await persistDownloadTask(paused); } catch (saveError) {
        setError(`下载已停止，但任务状态保存失败：${message(saveError)}`);
      }
      updateDownloadTaskState(paused);
      openWhenDownloadCompletes.current.delete(task.outputBookId);
      if (controller.signal.aborted) {
        setRemoteError('下载已暂停；已完成章节已保留，继续任务即可接着下载。');
      } else if (showRemote || openWhenComplete) {
        setRemoteError(`下载暂时中断：${detail}。任务已保留，可从书架继续。`);
      }
    } finally {
      if (downloadControllers.current.get(task.outputBookId) === controller) {
        downloadControllers.current.delete(task.outputBookId);
      }
      setDownloadTasks((current) => [...current]);
      setDownloadProgress((current) => {
        const next = { ...current };
        delete next[task.outputBookId];
        return next;
      });
    }
  };

  const pauseDownloadTask = async (task: DownloadTask) => {
    const controller = downloadControllers.current.get(task.outputBookId);
    if (!controller) return;
    const paused: DownloadTask = { ...task, status: 'paused', lastError: '' };
    try {
      await persistDownloadTask(paused);
      updateDownloadTaskState(paused);
      controller.abort();
    } catch (e) {
      setError(`无法暂停下载：${message(e)}`);
    }
  };

  const resumeDownloadTask = async (task: DownloadTask, openWhenComplete: boolean) => {
    if (task.status === 'running' || task.status === 'queued'
      || downloadControllers.current.has(task.outputBookId)) return;
    if (downloadControllers.current.size >= MAX_CONCURRENT_DOWNLOAD_TASKS) {
      const queued: DownloadTask = { ...task, status: 'queued', lastError: '' };
      try {
        await persistDownloadTask(queued);
        updateDownloadTaskState(queued);
        if (openWhenComplete) openWhenDownloadCompletes.current.add(task.outputBookId);
      } catch (e) {
        setError(`无法排队下载：${message(e)}`);
      }
      return;
    }
    await runDownloadTask(task, openWhenComplete);
  };

  const discardDownloadTask = async (task: DownloadTask) => {
    if (downloadControllers.current.has(task.outputBookId)) return;
    try {
      await discardTomatoDownloadFiles(task.outputBookId);
      await clearDownloadTask(task.outputBookId);
      openWhenDownloadCompletes.current.delete(task.outputBookId);
      removeDownloadTaskState(task.outputBookId);
      setError('');
    } catch (e) { setError(`移除下载任务失败：${message(e)}`); }
  };

  useEffect(() => {
    if (loading) return;
    const activeIds = new Set(downloadControllers.current.keys());
    const runnable = selectRunnableDownloadTasks(downloadTasks, activeIds);
    for (const task of runnable) {
      void runDownloadTask(task, openWhenDownloadCompletes.current.has(task.outputBookId));
    }
  }, [loading, downloadTasks]);

  const parsedRangeStart = Number(chapterRangeStart);
  const parsedRangeEnd = Number(chapterRangeEnd);
  const chapterRangeValid = Number.isInteger(parsedRangeStart) && Number.isInteger(parsedRangeEnd)
    && parsedRangeStart >= 1 && parsedRangeEnd >= parsedRangeStart
    && parsedRangeEnd <= remoteChapters.length;
  const chapterRangeCount = chapterRangeValid ? parsedRangeEnd - parsedRangeStart + 1 : 0;
  const selectedDownloadTask = selectedRemote
    ? downloadTasks.find((task) => task.officialBookId === selectedRemote.id)
    : undefined;
  const selectedDownloadTaskActive = selectedDownloadTask
    ? downloadControllers.current.has(selectedDownloadTask.outputBookId)
    : false;
  const selectedDownloadTaskPausing = selectedDownloadTask?.status === 'paused' && selectedDownloadTaskActive;
  const normalizedShelfQuery = shelfQuery.trim().toLocaleLowerCase();
  const visibleBooks = books.filter((book) => book.title.toLocaleLowerCase().includes(normalizedShelfQuery));
  if (shelfSortMode === 'title') visibleBooks.sort((a, b) => a.title.localeCompare(b.title, 'zh-CN'));
  const chooseShelfSort = () => Alert.alert('书架排序', '选择书籍排列方式', [
    { text: '最近添加', onPress: () => setShelfSortMode('recent') },
    { text: '按书名', onPress: () => setShelfSortMode('title') },
    { text: '取消', style: 'cancel' },
  ]);

  if (loading) return <View style={styles.center}><ActivityIndicator color="#b64c3d" size="large" /></View>;

  return (
    <SafeAreaProvider style={styles.root}>
      <StatusBar
        hidden={screen.kind === 'reader'}
        style={screen.kind === 'reader' && readerPreferences.darkMode ? 'light' : 'dark'}
        animated
      />
      {screen.kind === 'shelf' ? (
        <View style={styles.shelf}>
          <View style={styles.shelfHeader}>
            <View style={styles.shelfHeading}>
              <Text style={styles.brand}>番茄阅读器</Text>
              <Text style={styles.subtitle}>把喜欢的故事装进口袋</Text>
            </View>
            <View style={styles.shelfHeaderActions}>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="打开更新中心"
                style={({ pressed }) => [styles.updateCenterButton, pressed && styles.pressed]}
                onPress={() => setShowUpdateCenter(true)}
              >
                <Text style={styles.updateCenterButtonGlyph}>↻</Text>
                <Text style={styles.updateCenterButtonText}>更新</Text>
              </Pressable>
              <View style={styles.bookCount}>
                <Text style={styles.bookCountValue}>{books.length}</Text>
                <Text style={styles.bookCountLabel}>本书</Text>
              </View>
            </View>
          </View>

          <View style={styles.shelfTools}>
            <TextInput
              accessibilityLabel="搜索书架"
              placeholder="搜索书名"
              placeholderTextColor="#a09183"
              returnKeyType="search"
              value={shelfQuery}
              onChangeText={setShelfQuery}
              style={styles.shelfSearchInput}
            />
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={`当前按${shelfSortMode === 'recent' ? '最近添加' : '书名'}排序，点击更改`}
              style={({ pressed }) => [styles.shelfSortButton, pressed && styles.pressed]}
              onPress={chooseShelfSort}
            >
              <Text style={styles.shelfSortText}>{shelfSortMode === 'recent' ? '最近添加' : '按书名'}　⌄</Text>
            </Pressable>
          </View>
          {normalizedShelfQuery && visibleBooks.length === 0 ? (
            <Text style={styles.shelfSearchEmpty}>没有找到匹配的书籍</Text>
          ) : null}

          {downloadTasks.map((task) => {
            const isActive = downloadControllers.current.has(task.outputBookId);
            const isQueued = task.status === 'queued';
            const isPausing = task.status === 'paused' && isActive;
            const caption = isPausing
              ? '正在暂停…'
              : isQueued
              ? `排队中 · ${task.chapters.length} 章`
              : task.status === 'running'
                ? (downloadProgress[task.outputBookId] || '正在下载，完成的章节已缓存')
                : task.lastError || `下载已暂停 · ${task.chapters.length} 章可继续`;
            return (
              <View key={task.outputBookId} style={styles.downloadTaskCard}>
                <View style={styles.downloadTaskCopy}>
                  <Text style={styles.downloadTaskTitle} numberOfLines={1}>{task.title}</Text>
                  <Text style={styles.downloadTaskCaption} numberOfLines={2}>{caption}</Text>
                </View>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={isQueued ? `《${task.title}》正在排队`
                    : isPausing ? `《${task.title}》正在暂停`
                      : isActive ? `暂停《${task.title}》下载` : `继续《${task.title}》下载`}
                  disabled={isQueued || isPausing}
                  style={({ pressed }) => [styles.downloadTaskAction, pressed && styles.pressed]}
                  onPress={() => task.status === 'running' ? void pauseDownloadTask(task)
                    : !isActive ? void resumeDownloadTask(task, true) : undefined}
                >
                  <Text style={styles.downloadTaskActionText}>{isQueued ? '排队中' : isPausing ? '暂停中' : isActive ? '暂停' : '继续'}</Text>
                </Pressable>
                {!isActive ? (
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={`移除《${task.title}》下载任务`}
                    style={({ pressed }) => [styles.downloadTaskRemove, pressed && styles.pressed]}
                    onPress={() => void discardDownloadTask(task)}
                  ><Text style={styles.downloadTaskRemoveText}>移除</Text></Pressable>
                ) : null}
              </View>
            );
          })}

          {error ? <Text style={styles.error}>{error}</Text> : null}
          {bookUpdateProgress ? <Text style={styles.bookUpdateProgress}>{bookUpdateProgress}</Text> : null}
          <FlatList
            style={styles.flexList}
            data={[
              ...visibleBooks.map((book) => ({ type: 'book' as const, book })),
              { type: 'add' as const },
              ...Array.from(
                { length: (3 - ((visibleBooks.length + 1) % 3)) % 3 },
                (_, index) => ({ type: 'spacer' as const, id: `add-book-spacer-${index}` }),
              ),
            ]}
            numColumns={3}
            columnWrapperStyle={styles.bookGridRow}
            keyExtractor={(item) => item.type === 'add' ? 'add-book' : item.type === 'spacer' ? item.id : item.book.id}
            contentContainerStyle={styles.bookList}
            keyboardShouldPersistTaps="handled"
            keyboardDismissMode="on-drag"
            showsVerticalScrollIndicator={false}
            renderItem={({ item }) => item.type === 'spacer' ? (
              <View style={styles.bookGridSpacer} />
            ) : item.type === 'add' ? (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="添加书籍"
                accessibilityHint="选择从本地导入或网络导入"
                disabled={busy}
                style={({ pressed }) => [styles.addBookCard, pressed && styles.pressed, busy && styles.disabledTile]}
                onPress={openBookImportOptions}
              >
                <View style={styles.addBookCircle}><Text style={styles.addBookGlyph}>＋</Text></View>
                <Text style={styles.addBookTitle}>{busy ? '正在导入…' : '添加书籍'}</Text>
                <Text style={styles.addBookHint}>本地导入 · 网络发现</Text>
              </Pressable>
            ) : (
              <View style={styles.bookCard}>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={`打开《${item.book.title}》，${item.book.chapterCount}章`}
                  accessibilityHint="点击阅读，长按打开书籍管理"
                  disabled={busy || updatingBookId === item.book.id}
                  style={({ pressed }) => [styles.bookCardMain, pressed && styles.pressed]}
                  onPress={() => void openBook(item.book)}
                  onLongPress={() => openBookManager(item.book)}
                  delayLongPress={450}
                >
                  <View style={styles.bookCoverBackdrop}>
                    <View style={[styles.bookCover, item.book.format === 'txt' && styles.bookCoverTxt]}>
                      <Text style={styles.coverEyebrow}>番茄阅读</Text>
                      <View style={styles.coverRule} />
                      <Text style={styles.coverText}>{item.book.title.slice(0, 1)}</Text>
                    </View>
                  </View>
                  <Text style={styles.bookTitle} numberOfLines={2}>{item.book.title}</Text>
                </Pressable>
                <View style={styles.bookCardFooter}>
                  <View style={styles.bookMetaRow}>
                    <Text style={styles.formatBadge}>{item.book.readingMode === 'online' ? '在线' : item.book.format.toUpperCase()}</Text>
                    <Text style={styles.bookMeta}>{item.book.chapterCount} 章</Text>
                  </View>
                  {item.book.readingMode !== 'online' && item.book.format === 'txt' ? (
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel={updatingBookId === item.book.id ? `暂停《${item.book.title}》更新` : `检查《${item.book.title}》更新`}
                      disabled={Boolean((updatingBookId && updatingBookId !== item.book.id) || deletingBookId === item.book.id || (updatingBookId === item.book.id && updatePausePending))}
                      style={({ pressed }) => [styles.bookUpdateButton, updatingBookId === item.book.id && styles.bookPauseButton, pressed && styles.pressed]}
                      onPress={() => updatingBookId === item.book.id ? pauseBookUpdate(item.book.id) : void checkBookUpdates(item.book)}
                    >
                      {updatingBookId === item.book.id
                        ? updatePausePending
                          ? <Text style={styles.bookPauseText}>暂停中</Text>
                          : <Text style={styles.bookPauseText}>暂停</Text>
                        : <Text style={styles.bookUpdateText}>更新</Text>}
                    </Pressable>
                  ) : null}
                </View>
              </View>
            )}
          />
          <Text style={styles.footer}>本地文件保存 · 阅读进度自动记忆</Text>
        </View>
      ) : (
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
          error={error}
          onClose={() => {
            if (screen.readerSource === 'online') {
              onlineReaderController.current?.abort();
              onlineReaderController.current = null;
              setShowRemote(Boolean(screen.returnToImport) && !books.some((book) => book.id === screen.book.id));
            }
            setScreen({ kind: 'shelf' });
            setError('');
          }}
          onError={setError}
          onPreferencesChange={setReaderPreferences}
        />
      )}
      <Modal visible={showRemote} animationType="slide" onRequestClose={closeNetworkImport}>
        <View style={styles.remoteRoot}>
          <View style={styles.remoteHeader}>
            {selectedRemote ? (
              <Pressable disabled={remoteBusy} style={styles.remoteBackButton} onPress={() => { setSelectedRemote(null); setRemoteError(''); }}><Text style={styles.remoteBackText}>‹ 搜索</Text></Pressable>
            ) : <Pressable style={styles.remoteBackButton} onPress={closeNetworkImport}><Text style={styles.remoteBackText}>关闭</Text></Pressable>}
            <Text style={styles.remoteTitle} numberOfLines={1}>{selectedRemote?.title ?? '网络导入'}</Text>
            {selectedRemote ? <Pressable disabled={remoteBusy} style={styles.remoteBackButton} onPress={closeNetworkImport}><Text style={styles.remoteBackText}>完成</Text></Pressable> : <View style={{ width: 48 }} />}
          </View>
          {remoteBusy ? <Pressable style={styles.webSearchButton} onPress={cancelNetworkImport}>
            <Text style={styles.webSearchText}>取消加载</Text>
          </Pressable> : null}
          {!selectedRemote ? (
            <>
              <View style={styles.searchIntro}>
                <Text style={styles.searchIntroTitle}>寻找下一本好书</Text>
                <Text style={styles.searchIntroCaption}>搜索书名或作者，直接查看书籍与不同来源；确认目录和试读后保存到手机。</Text>
              </View>
              <View style={styles.serviceCard}>
                {remoteSources.length ? (
                  <>
                    <Text style={styles.searchIntroCaption}>搜索 {remoteSources.length} 个小说来源 · 同书多源可选择</Text>
                    <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ marginTop: 10 }}>
                      {[{ id: 'all', name: '聚合找书', searchable: true }, ...remoteSources.filter((source) => source.searchable),
                        { id: 'web', name: '网页找源', searchable: true }].map((source) => (
                        <Pressable key={source.id} disabled={remoteBusy}
                          accessibilityRole="button" accessibilityState={{ selected: sourceScope === source.id }}
                          onPress={() => { setSourceScope(source.id); setRemoteBooks([]); setSourceSearchStatus([]); setImportLinks([]); setRemoteError(''); setSearchWarning(''); }}
                          onLongPress={() => { const status = sourceSearchStatus.find((item) => item.id === source.id); if (status?.message) Alert.alert(source.name, status.message); }}
                          style={[styles.sourceChip, sourceScope === source.id && styles.sourceChipSelected]}>
                          <Text style={[styles.sourceChipText, sourceScope === source.id && styles.sourceChipTextSelected]}>{source.name}{sourceSearchStatus.find((item) => item.id === source.id)?.state === 'failed' ? ' · 暂不可用'
                            : sourceSearchStatus.find((item) => item.id === source.id)?.state === 'stopped' ? ' · 已停止' : ''}</Text>
                        </Pressable>
                      ))}
                    </ScrollView>
                  </>
                ) : null}
              </View>
              <Pressable style={styles.webSearchButton}
                disabled={remoteBusy || Boolean(updatingBookId)} onPress={() => { setBrowserQuery(remoteQuery); setShowWebBrowser(true); }}>
                <Text style={styles.webSearchText}>网页找源 · 搜不到时补充搜索</Text>
              </Pressable>
              <View style={styles.searchRow}>
                <TextInput
                  value={remoteQuery}
                  onChangeText={setRemoteQuery}
                  autoCapitalize="none"
                  autoCorrect={false}
                  accessibilityLabel="书名作者或目录链接"
                  onSubmitEditing={() => void runSearch()}
              placeholder="目录网址、分享文案或书名"
                  returnKeyType="search"
                  style={styles.searchInput}
                  placeholderTextColor="#b4a79a"
                />
                <Pressable style={({ pressed }) => [styles.searchButton, pressed && styles.pressed]} onPress={() => void runSearch()} disabled={remoteBusy || loadingSources || loading}>
                  <Text style={styles.searchButtonText}>搜索</Text>
                </Pressable>
              </View>
              {importLinks.length > 1 ? <View style={styles.webPreview}>
                <Text style={styles.searchIntroCaption}>发现 {importLinks.length} 个链接，请选择要打开的资源</Text>
                <ScrollView style={{ maxHeight: 160 }}>
                  {importLinks.map((url) => <Pressable key={url} style={styles.remoteChapterRow} onPress={() => browseImportLink(url)}>
                    <Text style={styles.webSearchText} numberOfLines={2}>{url}</Text>
                  </Pressable>)}
                </ScrollView>
              </View> : null}
              {!remoteBusy && !remoteBooks.length && !importLinks.length && importedWebBooks.length ? <View style={styles.webPreview}>
                <Text style={styles.searchIntroCaption}>已导入网页 · 再次打开可检查目录</Text>
                <ScrollView horizontal showsHorizontalScrollIndicator={false}>
                  {importedWebBooks.map((book) => <Pressable key={book.id} style={styles.sourceChip} onPress={() => {
                    try { browseImportLink(splitSourceRef(book.officialBookId!).raw); }
                    catch (e) { setRemoteError(message(e)); }
                  }}><Text style={styles.sourceChipText}>{book.title}</Text></Pressable>)}
                </ScrollView>
              </View> : null}
              {remoteError ? <Text style={styles.error}>{remoteError}</Text> : null}
              {searchWarning ? <Text style={styles.searchIntroCaption}>{searchWarning}</Text> : null}
              {sourceSearchStatus.length ? <Text style={styles.searchIntroCaption}>
                已完成 {sourceSearchStatus.filter((item) => item.state === 'success' || item.state === 'failed').length}/{sourceSearchStatus.length} 个来源
                {sourceSearchStatus.some((item) => item.state === 'stopped') ? ` · ${sourceSearchStatus.filter((item) => item.state === 'stopped').length} 个已停止` : ''}
                {sourceSearchStatus.some((item) => item.state === 'failed') ? ` · ${sourceSearchStatus.filter((item) => item.state === 'failed').length} 个暂不可用（长按来源查看原因）` : ''}
              </Text> : null}
              {remoteBusy ? <ActivityIndicator color="#b64c3d" style={{ marginTop: 12 }} /> : null}
              {remoteBooks.length > 0 ? (
                <Text style={styles.resultCaption}>找到 {bookGroups.length} 本书 · {remoteBooks.length} 个来源结果</Text>
              ) : null}
              <FlatList
                style={styles.flexList}
                data={bookGroups}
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
                  <View style={styles.remoteBookRow}>
                    <View style={styles.remoteCover}><Text style={styles.remoteCoverText}>{item.title.slice(0, 1)}</Text></View>
                    <View style={styles.remoteBookInfo}>
                      <Text style={styles.bookTitle} numberOfLines={2}>{item.title}</Text>
                      <Text style={styles.remoteAuthor}>{item.author || '作者未知'} · {item.sources.length} 个来源</Text>
                      {item.sources.map((source) => {
                        const availability = bookAvailability[source.id];
                        const label = availability?.state === 'readable' ? `试读可读 · ${availability.count} 章`
                          : availability?.state === 'catalog' ? `目录 ${availability.count} 章 · 试读未完成`
                            : availability?.state === 'failed' ? '获取失败 · 可重试' : '未试读 · 点击检查';
                        return <Pressable key={source.id} style={styles.remoteChapterRow}
                          accessibilityLabel={`${source.sourceName || '小说来源'} ${label}`}
                          onPress={() => void openRemoteBook(source)}>
                          <View style={{ flex: 1 }}>
                            <Text style={styles.webSearchText}>{source.sourceName || '小说来源'}　›</Text>
                            <Text style={styles.remoteAuthor}>{label}</Text>
                            {availability?.state === 'failed' ? <Text style={styles.error} numberOfLines={2}>{availability.message}</Text> : null}
                          </View>
                        </Pressable>;
                      })}
                    </View>
                  </View>
                )}
              />
            </>
          ) : (
            <>
              <View style={styles.remoteBookDetail}>
                <View style={styles.remoteCoverLarge}><Text style={styles.remoteCoverLargeText}>{selectedRemote.title.slice(0, 1)}</Text></View>
                <View style={styles.remoteDetailInfo}>
                  <Text style={styles.remoteAuthor}>{selectedRemote.author || '作者未知'}</Text>
                  <Text style={styles.remoteAuthor}>{selectedRemote.sourceName || '小说来源'}</Text>
                  {selectedRemote.resourceUrl ? <Text style={styles.remoteAuthor} numberOfLines={2}>{selectedRemote.resourceUrl}</Text> : null}
                  <Text style={styles.remoteChapterCount}>{remoteChapters.length} 个章节</Text>
                  <View style={styles.onlineBadge}>
                    <View style={[styles.onlineDot, !webVerified && { backgroundColor: '#a99d90' }]} />
                    <Text style={styles.onlineBadgeText}>{webVerified ? '试读可读 · 可选择章节下载'
                      : remoteBusy ? '正在检查目录和正文' : '试读未通过 · 请选择其他来源'}</Text>
                  </View>
                </View>
              </View>
              <View style={styles.onlineNoteCard}>
                <Text style={styles.onlineNoteMark}>i</Text>
                <Text style={styles.onlineNoteText}>{selectedRemote.sourceId === 'web'
                  ? '这是你选择的网页资源。请核对书名和已识别章节数；试读只验证首章，后续章节仍可能不可用。可返回网页选择其他网站。'
                  : '试读只验证所显示章节，后续章节可能不可用或需要购买。下载按你选择的来源保存到手机，不会自动换源拼接。'}</Text>
              </View>
              <View style={styles.webPreview}>
                <Text style={styles.searchIntroCaption} numberOfLines={5}>{webPreview || (remoteBusy ? '正在读取试读正文…' : '试读未通过，可返回搜索结果选择其他来源。')}</Text>
                {selectedRemote.resourceUrl ? <Pressable disabled={remoteBusy} onPress={() => browseImportLink(selectedRemote.resourceUrl!)}>
                  <Text style={styles.webSearchText}>打开原网页 · 核对资源</Text>
                </Pressable> : null}
              </View>
              {selectedRemote.sourceId === 'web' ? (
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="进入在线阅读模式"
                  disabled={remoteBusy || !webVerified || remoteChapters.length === 0}
                  style={({ pressed }) => [styles.onlineReaderAction,
                    (remoteBusy || !webVerified || remoteChapters.length === 0) && styles.downloadBookButtonDisabled,
                    pressed && styles.pressed]}
                  onPress={() => void startOnlineReading()}
                >
                  <View style={styles.onlineReaderCopy}>
                    <Text style={styles.onlineReaderTitle}>{remoteBusy ? '正在打开阅读模式…' : '进入在线阅读'}</Text>
                    <Text style={styles.onlineReaderHint}>提取章节正文，过滤广告和页面导航干扰</Text>
                  </View>
                  <Text style={styles.onlineReaderArrow}>›</Text>
                </Pressable>
              ) : null}
              <View style={styles.chapterRangeSection}>
                <Text style={styles.chapterRangeLabel}>下载章节范围（首尾包含）</Text>
                <View style={styles.chapterRangeRow}>
                  <TextInput
                    accessibilityLabel="起始章节"
                    value={chapterRangeStart}
                    onChangeText={(value) => setChapterRangeStart(value.replace(/\D/g, ''))}
                    keyboardType="number-pad"
                    editable={!remoteBusy && !selectedDownloadTask && remoteChapters.length > 0}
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
                    editable={!remoteBusy && !selectedDownloadTask && remoteChapters.length > 0}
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
                style={({ pressed }) => [styles.downloadBookButton, pressed && styles.pressed,
                  (selectedDownloadTask?.status === 'queued'
                    || selectedDownloadTaskPausing
                    || (!selectedDownloadTask && (remoteBusy || !chapterRangeValid || !webVerified || remoteChapters.length === 0)))
                    && styles.downloadBookButtonDisabled]}
                onPress={() => {
                  if (selectedDownloadTask?.status === 'running') void pauseDownloadTask(selectedDownloadTask);
                  else if (selectedDownloadTaskPausing) return;
                  else if (selectedDownloadTask) void resumeDownloadTask(selectedDownloadTask, true);
                  else void downloadRemoteBook();
                }}
                disabled={selectedDownloadTask?.status === 'queued' || selectedDownloadTaskPausing
                  || (!selectedDownloadTask && (remoteChapters.length === 0 || !webVerified || remoteBusy || !chapterRangeValid))}
              >
                <Text style={styles.downloadBookButtonText}>
                  {selectedDownloadTaskPausing
                    ? '暂停中…'
                    : selectedDownloadTask?.status === 'running'
                    ? '暂停下载'
                    : selectedDownloadTask?.status === 'queued'
                      ? '正在排队…'
                      : selectedDownloadTask
                        ? '继续此下载任务'
                        : remoteBusy
                          ? '正在检查目录和正文…'
                          : !webVerified ? '试读未通过，请选择其他来源'
                          : !chapterRangeValid
                            ? '请输入有效的章节范围'
                            : parsedRangeStart === 1 && parsedRangeEnd === remoteChapters.length
                              ? `下载全部目录章节 · ${chapterRangeCount} 章`
                              : `下载第 ${parsedRangeStart}–${parsedRangeEnd} 章 · ${chapterRangeCount} 章`}
                </Text>
              </Pressable>
              {selectedDownloadTask ? (
                <Text style={styles.downloadProgress}>
                  {downloadProgress[selectedDownloadTask.outputBookId]
                    || (selectedDownloadTask.status === 'queued' ? '任务正在排队，空出下载位后会自动开始。' : '')}
                </Text>
              ) : null}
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
      <Modal
        transparent
        visible={Boolean(managedBook)}
        animationType="slide"
        statusBarTranslucent
        onRequestClose={closeBookManager}
      >
        <View style={styles.bookManagerBackdrop}>
          <View style={styles.bookManagerCard}>
            <View style={styles.bookManagerHeader}>
              <View style={styles.bookManagerHeading}>
                <Text style={styles.bookManagerTitle}>{editingBookTitle ? '修改书名' : '管理书籍'}</Text>
                <Text style={styles.bookManagerCaption} numberOfLines={1}>{managedBook?.title}</Text>
              </View>
              <Pressable accessibilityRole="button" accessibilityLabel="关闭书籍管理" style={styles.bookManagerClose} onPress={closeBookManager}>
                <Text style={styles.bookManagerCloseText}>关闭</Text>
              </Pressable>
            </View>
            {editingBookTitle ? (
              <View style={styles.bookManagerEdit}>
                <TextInput
                  accessibilityLabel="书架显示名称"
                  autoCapitalize="none"
                  maxLength={120}
                  returnKeyType="done"
                  value={bookTitleDraft}
                  onChangeText={(value) => { setBookTitleDraft(value); setBookTitleError(''); }}
                  onSubmitEditing={() => void saveBookTitle()}
                  style={styles.bookManagerInput}
                />
                {bookTitleError ? <Text style={styles.bookManagerError}>{bookTitleError}</Text> : null}
                <View style={styles.bookManagerButtons}>
                  <Pressable style={styles.bookManagerCancel} onPress={() => { setEditingBookTitle(false); setBookTitleError(''); }}>
                    <Text style={styles.bookManagerCancelText}>取消</Text>
                  </Pressable>
                  <Pressable disabled={renamingBook} style={[styles.bookManagerSave, renamingBook && styles.disabledTile]} onPress={() => void saveBookTitle()}>
                    {renamingBook ? <ActivityIndicator color="#fffaf4" size="small" /> : <Text style={styles.bookManagerSaveText}>保存</Text>}
                  </Pressable>
                </View>
              </View>
            ) : managedBook ? (
              <View style={styles.bookManagerActions}>
                <Pressable
                  accessibilityRole="button"
                  disabled={renamingBook || deletingBookId === managedBook.id || updatingBookId === managedBook.id}
                  style={({ pressed }) => [styles.bookManagerAction, pressed && styles.pressed, (renamingBook || deletingBookId === managedBook.id || updatingBookId === managedBook.id) && styles.bookManagerActionDisabled]}
                  onPress={() => { setBookTitleDraft(managedBook.title); setEditingBookTitle(true); setBookTitleError(''); }}
                >
                  <View style={styles.bookManagerActionCopy}>
                    <Text style={styles.bookManagerActionTitle}>修改书名</Text>
                    <Text style={styles.bookManagerActionCaption}>只修改书架显示名称，阅读进度和原文件会保留</Text>
                  </View>
                  <Text style={styles.bookManagerArrow}>›</Text>
                </Pressable>
                {managedBook.readingMode !== 'online' && managedBook.format === 'txt' ? (
                  <Pressable
                    accessibilityRole="button"
                    disabled={Boolean((updatingBookId && updatingBookId !== managedBook.id) || deletingBookId === managedBook.id)}
                    style={({ pressed }) => [styles.bookManagerAction, pressed && styles.pressed, ((updatingBookId && updatingBookId !== managedBook.id) || deletingBookId === managedBook.id) && styles.bookManagerActionDisabled]}
                    onPress={() => runAfterManagerClose((book) => updatingBookId === book.id ? pauseBookUpdate(book.id) : void checkBookUpdates(book))}
                  >
                    <View style={styles.bookManagerActionCopy}>
                      <Text style={styles.bookManagerActionTitle}>{updatingBookId === managedBook.id ? '暂停更新检查' : '检查更新'}</Text>
                      <Text style={styles.bookManagerActionCaption}>{updatingBookId && updatingBookId !== managedBook.id ? '另一本书正在更新' : '检查是否有可追加的新章节'}</Text>
                    </View>
                    <Text style={styles.bookManagerArrow}>›</Text>
                  </Pressable>
                ) : (
                  <View style={[styles.bookManagerAction, styles.bookManagerActionDisabled]}>
                    <View style={styles.bookManagerActionCopy}>
                      <Text style={styles.bookManagerActionTitle}>检查更新</Text>
                      <Text style={styles.bookManagerActionCaption}>{managedBook.readingMode === 'online'
                        ? '在线书籍打开时获取目录，无需更新本地 TXT'
                        : '目前仅支持番茄阅读器下载的 TXT 书籍'}</Text>
                    </View>
                    <Text style={styles.bookManagerArrow}>›</Text>
                  </View>
                )}
                <Pressable
                  accessibilityRole="button"
                  disabled={renamingBook || deletingBookId === managedBook.id || updatingBookId === managedBook.id}
                  style={({ pressed }) => [styles.bookManagerDelete, pressed && styles.pressed, (renamingBook || deletingBookId === managedBook.id || updatingBookId === managedBook.id) && styles.bookManagerActionDisabled]}
                  onPress={() => runAfterManagerClose(confirmDeleteBook)}
                >
                  <Text style={styles.bookManagerDeleteText}>删除书籍</Text>
                </Pressable>
              </View>
            ) : null}
          </View>
        </View>
      </Modal>
      <WebPageWorker />
      <WebNovelBrowser visible={showWebBrowser} query={browserQuery} onClose={() => setShowWebBrowser(false)} onInspect={chooseWebResource} />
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
  localChapters: Chapter[],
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
