import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  FlatList,
  Keyboard,
  Modal,
  Pressable,
  ScrollView,
  Text,
  TextInput,
  View,
} from 'react-native';

import type { Book, DownloadTask, Progress } from './libraryRepository';
import {
  clearSearchHistory,
  loadProgress,
  loadSearchHistory,
  saveSearchHistoryTerm,
} from './libraryRepository';
import type { BookReaderChapter, BookReaderSession } from './bookReader';
import { createOnlineReaderSession } from './onlineReader';
import { styles } from './appStyles';
import WebNovelBrowser from './WebNovelBrowser';
import NetworkSearchResults from './NetworkSearchResults';
import ChapterRangeSelector from './ChapterRangeSelector';
import RemoteSourceDetails from './RemoteSourceDetails';
import {
  getBookCatalog,
  getReaderChapter,
  resolveBookLink,
  searchBooks,
  type RemoteBook,
  type RemoteChapter,
  type SourceSearchStatus,
} from './tomatoApi';
import { parseNetworkImportInput } from './networkImportInput';
import { splitSourceRef } from './sourceIdentity';
import { groupSearchBooks } from './bookSearchGroups';
import { inspectWebResource } from './webNovelSources';
import type { WebPageSnapshot } from './webPageSession';
import { useWebInspection } from './useWebInspection';

type OnlineReaderRequest = {
  book: Book;
  reader: BookReaderSession;
  initialProgress: Progress;
  initialChapter: BookReaderChapter;
  returnToImport: true;
  controller: AbortController;
};

type NetworkImportScreenProps = {
  visible: boolean;
  books: Book[];
  updatingBook: boolean;
  downloadTasks: DownloadTask[];
  downloadProgress: Record<string, string>;
  networkError: string;
  downloadResetKey: number;
  isTaskActive(taskId: string): boolean;
  onPauseDownloadTask(task: DownloadTask): Promise<void>;
  onResumeDownloadTask(task: DownloadTask, openWhenComplete: boolean): Promise<void>;
  onEnqueueDownloadTask(task: {
    title: string;
    officialBookId: string;
    sourceName?: string;
    chapters: RemoteChapter[];
    firstChapterNumber: number;
  }): Promise<boolean>;
  onClose(): void;
  onOpenOnlineReader(request: OnlineReaderRequest): void;
};

export default function NetworkImportScreen({
  visible,
  books,
  updatingBook,
  downloadTasks,
  downloadProgress,
  networkError,
  downloadResetKey,
  isTaskActive,
  onPauseDownloadTask,
  onResumeDownloadTask,
  onEnqueueDownloadTask,
  onClose,
  onOpenOnlineReader,
}: NetworkImportScreenProps) {
  const [remoteQuery, setRemoteQuery] = useState('');
  const [importLinks, setImportLinks] = useState<string[]>([]);
  const importController = useRef<AbortController | null>(null);
  const [remoteBooks, setRemoteBooks] = useState<RemoteBook[]>([]);
  const [sourceSearchStatus, setSourceSearchStatus] = useState<SourceSearchStatus[]>([]);
  const [bookAvailability, setBookAvailability] = useState<Record<string, { state: 'catalog' | 'readable' | 'failed'; count?: number; message?: string }>>({});
  const {
    showWebBrowser,
    browserQuery,
    webVerified,
    openWebBrowser,
    closeWebBrowser,
    resetWebVerification,
    verifyWebPreview,
  } = useWebInspection();
  const [searchWarning, setSearchWarning] = useState('');
  const [selectedRemote, setSelectedRemote] = useState<RemoteBook | null>(null);
  const [remoteChapters, setRemoteChapters] = useState<RemoteChapter[]>([]);
  const [chapterRangeStart, setChapterRangeStart] = useState('1');
  const [chapterRangeEnd, setChapterRangeEnd] = useState('');
  const [remoteBusy, setRemoteBusy] = useState(false);
  const [loadingStage, setLoadingStage] = useState('');
  const [remoteError, setRemoteError] = useState('');
  const [searchHistory, setSearchHistory] = useState<string[]>([]);

  useEffect(() => {
    setSelectedRemote(null);
  }, [downloadResetKey]);

  useEffect(() => {
    if (!visible || typeof loadSearchHistory !== 'function') return;
    let active = true;
    void Promise.resolve(loadSearchHistory())
      .then((history) => { if (active && Array.isArray(history)) setSearchHistory(history); })
      .catch(() => {});
    return () => { active = false; };
  }, [visible]);

  const cancelNetworkImport = () => {
    importController.current?.abort();
    importController.current = null;
    setSourceSearchStatus((current) => current.map((status) => status.state === 'searching'
      ? { ...status, state: 'stopped', message: '此次搜索已停止，可重新搜索' } : status));
    setRemoteBusy(false);
    setLoadingStage('');
  };

  const closeNetworkImport = () => {
    cancelNetworkImport();
    onClose();
  };

  const browseImportLink = (url: string) => {
    Keyboard.dismiss();
    openWebBrowser(url);
  };

  const importedWebBooks = useMemo(() => books.filter((book) => book.officialBookId?.startsWith('web~'))
    .filter((book, index, all) => all.findIndex((other) => other.officialBookId === book.officialBookId) === index).slice(0, 5), [books]);
  const bookGroups = useMemo(() => groupSearchBooks(remoteBooks), [remoteBooks]);

  const openRemoteBook = async (book: RemoteBook) => {
    importController.current?.abort();
    setSourceSearchStatus((current) => current.map((status) => status.state === 'searching'
      ? { ...status, state: 'stopped', message: '已选择书籍，此来源搜索已停止，可重新搜索' } : status));
    const controller = new AbortController();
    importController.current = controller;
    setRemoteBusy(true);
    setLoadingStage(`正在获取《${book.title}》目录…`);
    setRemoteError('');
    setRemoteChapters([]);
    setChapterRangeStart('1');
    setChapterRangeEnd('');
    resetWebVerification();
    setSelectedRemote(book);
    try {
      const catalog = await getBookCatalog(book.id, controller.signal);
      if (controller.signal.aborted) return;
      setSelectedRemote({ ...book, title: catalog.title,
        author: catalog.author || book.author,
        sourceId: catalog.sourceId || book.sourceId, sourceName: catalog.sourceName || book.sourceName });
      setRemoteBooks((current) => current.map((item) => item.id === book.id
        ? { ...item, title: catalog.title, author: catalog.author || item.author } : item));
      setRemoteChapters(catalog.chapters);
      setChapterRangeEnd(String(catalog.chapters.length));
      setBookAvailability((current) => ({ ...current, [book.id]: { state: 'catalog', count: catalog.chapters.length } }));
      const first = book.sourceId === 'web' ? catalog.chapters[0]
        : catalog.chapters.find((chapter) => chapter.accessible !== false && /第.+[章回节]/.test(chapter.title))
          ?? catalog.chapters.find((chapter) => chapter.accessible !== false);
      if (!first) throw new Error('目录中没有可试读的章节');
      setLoadingStage(`已获取 ${catalog.chapters.length} 章目录，正在试读首章验证正文…`);
      const preview = await getReaderChapter(book.id, first.id, first.title, controller.signal);
      if (controller.signal.aborted) return;
      verifyWebPreview(`试读第 ${catalog.chapters.indexOf(first) + 1} 章 · ${preview.text.length} 字\n${preview.text.slice(0, 240)}`);
      setBookAvailability((current) => ({ ...current, [book.id]: { state: 'readable', count: catalog.chapters.length } }));
    } catch (error) {
      if (!controller.signal.aborted) {
        setRemoteError(`目录或试读失败：${message(error)}。可返回结果选择其他来源。`);
        setBookAvailability((current) => ({ ...current, [book.id]: { ...current[book.id], state: 'failed', message: message(error) } }));
      }
    } finally {
      if (importController.current === controller) {
        importController.current = null;
        setRemoteBusy(false);
        setLoadingStage('');
      }
    }
  };

  const runSearch = async (overrideQuery?: string) => {
    if (remoteBusy) return;
    const rawQuery = overrideQuery ?? remoteQuery;
    if (overrideQuery !== undefined) setRemoteQuery(overrideQuery);
    const input = parseNetworkImportInput(rawQuery);
    if (input.kind === 'error') { setRemoteError(input.message); return; }
    Keyboard.dismiss();
    setRemoteError('');
    setRemoteBooks([]);
    setImportLinks([]);
    setSourceSearchStatus([]);
    setSelectedRemote(null);
    setSearchWarning('');
    setRemoteChapters([]);
    if (input.kind === 'links') {
      if (input.links.length > 1) { setImportLinks(input.links); return; }
    } else if (typeof saveSearchHistoryTerm === 'function') {
      void Promise.resolve(saveSearchHistoryTerm(input.keyword))
        .then((next) => { if (Array.isArray(next)) setSearchHistory(next); })
        .catch(() => {});
    }
    const controller = new AbortController();
    importController.current = controller;
    setRemoteBusy(true);
    setLoadingStage(input.kind === 'links' ? '正在解析链接…' : '正在聚合搜索书源…');
    try {
      if (input.kind === 'links') {
        const book = await resolveBookLink(input.links[0]);
        if (!controller.signal.aborted) await openRemoteBook(book);
      } else {
        const found = await searchBooks(input.keyword, undefined,
          (warning) => { if (!controller.signal.aborted) setSearchWarning(warning); }, controller.signal,
          (results, statuses) => {
            if (controller.signal.aborted) return;
            setRemoteBooks(results);
            setSourceSearchStatus(statuses);
          });
        if (controller.signal.aborted) return;
        setRemoteBooks(found);
        if (!found.length) setRemoteError('没有找到相关书籍，可用“网页找源”补充搜索。');
      }
    } catch (error) {
      if (!controller.signal.aborted) setRemoteError(`搜索失败：${message(error)}`);
    } finally {
      if (importController.current === controller) {
        importController.current = null;
        setRemoteBusy(false);
        setLoadingStage('');
      }
    }
  };

  const chooseWebResource = async (page: WebPageSnapshot, signal: AbortSignal) => {
    const entry = await inspectWebResource(page, signal);
    if (signal.aborted) return;
    if (entry.chapterIndex !== undefined && entry.initialChapter) {
      importController.current?.abort();
      const controller = new AbortController();
      const book = entry.book;
      const reader = createOnlineReaderSession(book, entry.catalog.chapters, controller.signal);
      reader.prefetchNextChapter?.(entry.chapterIndex);
      const readerBook: Book = {
        id: book.id, title: book.title, uri: book.resourceUrl ?? '', format: 'txt',
        createdAt: Date.now(), chapterCount: reader.chapters.length, officialBookId: book.id, readingMode: 'online',
      };
      onOpenOnlineReader({
        book: readerBook,
        reader,
        returnToImport: true,
        controller,
        initialProgress: { chapterIndex: entry.chapterIndex, scrollY: 0, textOffset: 0 },
        initialChapter: entry.initialChapter,
      });
      closeWebBrowser();
      return;
    }
    closeWebBrowser();
    await openRemoteBook(entry.book);
  };

  const startOnlineReading = async (requestedChapterIndex: number) => {
    const book = selectedRemote;
    if (!book || !remoteChapters.length || !webVerified || remoteBusy
      || !Number.isInteger(requestedChapterIndex) || requestedChapterIndex < 0
      || requestedChapterIndex >= remoteChapters.length) return;
    const controller = new AbortController();
    importController.current?.abort();
    importController.current = controller;
    setRemoteBusy(true);
    setRemoteError('');
    try {
      const reader = createOnlineReaderSession(book, remoteChapters, controller.signal);
      const progress = await loadProgress(book.id);
      const initialChapter = await reader.loadChapter(requestedChapterIndex);
      if (controller.signal.aborted) return;
      const readerBook: Book = {
        id: book.id, title: book.title, uri: book.resourceUrl ?? '', format: 'txt',
        createdAt: Date.now(), chapterCount: reader.chapters.length, officialBookId: book.id, readingMode: 'online',
      };
      onOpenOnlineReader({
        book: readerBook,
        reader,
        returnToImport: true,
        controller,
        initialProgress: {
          chapterIndex: requestedChapterIndex,
          scrollY: progress.chapterIndex === requestedChapterIndex ? progress.scrollY : 0,
          textOffset: 0,
        },
        initialChapter,
      });
    } catch (error) {
      if (!controller.signal.aborted) setRemoteError(`无法进入阅读模式：${message(error)}`);
    } finally {
      if (importController.current === controller) {
        importController.current = null;
        setRemoteBusy(false);
      }
    }
  };

  const downloadRemoteBook = async () => {
    if (!selectedRemote || remoteChapters.length === 0 || remoteBusy || !webVerified) return;
    const existingTask = downloadTasks.find((task) => task.officialBookId === selectedRemote.id);
    if (existingTask) {
      if (existingTask.status === 'paused') await onResumeDownloadTask(existingTask, true);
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
    await onEnqueueDownloadTask({
      title: selectedRemote.title,
      officialBookId: selectedRemote.id,
      ...(selectedRemote.sourceName ? { sourceName: selectedRemote.sourceName } : {}),
      chapters: selectedChapters,
      firstChapterNumber: rangeStart,
    });
  };

  const parsedRangeStart = Number(chapterRangeStart);
  const parsedRangeEnd = Number(chapterRangeEnd);
  const chapterRangeValid = Number.isInteger(parsedRangeStart) && Number.isInteger(parsedRangeEnd)
    && parsedRangeStart >= 1 && parsedRangeEnd >= parsedRangeStart
    && parsedRangeEnd <= remoteChapters.length;
  const chapterRangeCount = chapterRangeValid ? parsedRangeEnd - parsedRangeStart + 1 : 0;
  const selectedDownloadTask = selectedRemote
    ? downloadTasks.find((task) => task.officialBookId === selectedRemote.id)
    : undefined;
  const duplicateOtherSourceTask = selectedRemote && !selectedDownloadTask
    ? downloadTasks.find((task) => normalizeTitle(task.title) === normalizeTitle(selectedRemote.title))
    : undefined;
  const selectedDownloadTaskActive = selectedDownloadTask
    ? isTaskActive(selectedDownloadTask.outputBookId)
    : false;
  const selectedDownloadTaskPausing = selectedDownloadTask?.status === 'paused' && selectedDownloadTaskActive;

  return (
    <>
      <Modal visible={visible} animationType="slide" onRequestClose={closeNetworkImport}>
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
              <NetworkSearchResults
                groups={bookGroups}
                sourceResultCount={remoteBooks.length}
                busy={remoteBusy}
                error={remoteError}
                availability={bookAvailability}
                onSelectSource={(book) => { void openRemoteBook(book); }}
                header={(
                  <>
                    <View style={styles.searchIntro}>
                      <Text style={styles.searchIntroTitle}>寻找下一本好书</Text>
                      <Text style={styles.searchIntroCaption}>搜索书名或作者，查看匹配书籍；选择来源后核对目录和试读。</Text>
                    </View>
                    <Pressable style={styles.webSearchButton}
                      disabled={remoteBusy || updatingBook} onPress={() => openWebBrowser(remoteQuery)}>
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
                      <Pressable style={({ pressed }) => [styles.searchButton, pressed && styles.pressed]} onPress={() => void runSearch()} disabled={remoteBusy}>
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
                    {!remoteBusy && !remoteQuery.trim() && !remoteBooks.length && !importLinks.length && searchHistory.length ? (
                      <View style={styles.webPreview}>
                        <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 }}>
                          <Text style={styles.searchIntroCaption}>最近搜索</Text>
                          <Pressable
                            accessibilityRole="button"
                            accessibilityLabel="清空搜索历史"
                            onPress={() => {
                              setSearchHistory([]);
                              if (typeof clearSearchHistory === 'function') void clearSearchHistory().catch(() => {});
                            }}
                          >
                            <Text style={styles.remoteBackText}>清空</Text>
                          </Pressable>
                        </View>
                        <ScrollView horizontal showsHorizontalScrollIndicator={false}>
                          {searchHistory.map((term) => (
                            <Pressable
                              key={term}
                              accessibilityRole="button"
                              accessibilityLabel={`搜索历史 ${term}`}
                              style={styles.sourceChip}
                              onPress={() => void runSearch(term)}
                            >
                              <Text style={styles.sourceChipText}>{term}</Text>
                            </Pressable>
                          ))}
                        </ScrollView>
                      </View>
                    ) : null}
                    {!remoteBusy && !remoteBooks.length && !importLinks.length && importedWebBooks.length ? <View style={styles.webPreview}>
                      <Text style={styles.searchIntroCaption}>已导入网页 · 再次打开可检查目录</Text>
                      <ScrollView horizontal showsHorizontalScrollIndicator={false}>
                        {importedWebBooks.map((book) => <Pressable key={book.id} style={styles.sourceChip} onPress={() => {
                          try { browseImportLink(splitSourceRef(book.officialBookId!).raw); }
                          catch (error) { setRemoteError(message(error)); }
                        }}><Text style={styles.sourceChipText}>{book.title}</Text></Pressable>)}
                      </ScrollView>
                    </View> : null}
                    {networkError || remoteError ? <Text style={styles.error}>{remoteError || networkError}</Text> : null}
                    {searchWarning ? <Text style={styles.searchIntroCaption}>{searchWarning}</Text> : null}
                    {sourceSearchStatus.length ? <Text style={styles.searchIntroCaption}>
                      已完成 {sourceSearchStatus.filter((item) => item.state === 'success' || item.state === 'failed').length}/{sourceSearchStatus.length} 个来源
                      {sourceSearchStatus.some((item) => item.state === 'stopped') ? ` · ${sourceSearchStatus.filter((item) => item.state === 'stopped').length} 个已停止` : ''}
                      {sourceSearchStatus.some((item) => item.state === 'failed') ? ` · ${sourceSearchStatus.filter((item) => item.state === 'failed').length} 个暂不可用` : ''}
                    </Text> : null}
                    {remoteBusy ? <ActivityIndicator color="#b64c3d" style={{ marginTop: 12 }} /> : null}
                  </>
                )}
              />
            </>
          ) : (
            <FlatList
              testID="network-import-book-list"
              style={styles.flexList}
              data={remoteChapters}
              keyExtractor={(chapter) => chapter.id}
              contentContainerStyle={styles.remoteList}
              showsVerticalScrollIndicator={false}
              ListHeaderComponent={(
                <>
                  <RemoteSourceDetails
                    book={selectedRemote}
                    chapterCount={remoteChapters.length}
                    busy={remoteBusy}
                    verified={webVerified}
                    onOpenResource={browseImportLink}
                  />
                  <ChapterRangeSelector
                    chapterCount={remoteChapters.length}
                    start={chapterRangeStart}
                    end={chapterRangeEnd}
                    valid={chapterRangeValid}
                    editable={!remoteBusy && !selectedDownloadTask && remoteChapters.length > 0}
                    onChangeStart={setChapterRangeStart}
                    onChangeEnd={setChapterRangeEnd}
                  />
                  <Pressable
                    style={({ pressed }) => [styles.downloadBookButton, pressed && styles.pressed,
                      (selectedDownloadTask?.status === 'queued'
                        || selectedDownloadTaskPausing
                        || (!selectedDownloadTask && (remoteBusy || !chapterRangeValid || !webVerified || remoteChapters.length === 0)))
                        && styles.downloadBookButtonDisabled]}
                    onPress={() => {
                      if (selectedDownloadTask?.status === 'running') void onPauseDownloadTask(selectedDownloadTask);
                      else if (selectedDownloadTaskPausing) return;
                      else if (selectedDownloadTask) void onResumeDownloadTask(selectedDownloadTask, true);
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
                                : !webVerified ? '内容检查未通过，请选择其他来源'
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
                  {duplicateOtherSourceTask ? (
                    <Text style={styles.searchIntroCaption}>
                      书架已有《{duplicateOtherSourceTask.title}》的其他来源下载任务，可返回书架点击“换源”或“继续”。
                    </Text>
                  ) : null}
                  {networkError || remoteError ? <Text style={styles.error}>{remoteError || networkError}</Text> : null}
                  {remoteBusy && loadingStage ? <Text style={styles.downloadProgress}>{loadingStage}</Text> : null}
                  {remoteBusy ? <ActivityIndicator color="#b64c3d" style={{ marginTop: 12 }} /> : null}
                </>
              )}
              renderItem={({ item, index }) => {
                const chapterRow = (
                  <>
                    <View style={styles.remoteChapterNumber}><Text style={styles.remoteChapterNumberText}>{String(index + 1).padStart(2, '0')}</Text></View>
                    <Text style={styles.remoteChapterTitle} numberOfLines={2}>{item.title}</Text>
                    {item.accessible === false ? null : <Text style={styles.remoteRowArrow}>›</Text>}
                  </>
                );
                return (
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={`在线阅读 ${item.title}`}
                    disabled={remoteBusy || !webVerified || item.accessible === false}
                    style={({ pressed }) => [styles.remoteChapterRow,
                      (remoteBusy || !webVerified || item.accessible === false) && styles.downloadBookButtonDisabled,
                      pressed && styles.pressed]}
                    onPress={() => { void startOnlineReading(index); }}
                  >
                    {chapterRow}
                  </Pressable>
                );
              }}
            />
          )}
        </View>
      </Modal>
      <WebNovelBrowser visible={showWebBrowser} query={browserQuery} onClose={closeWebBrowser} onInspect={chooseWebResource} />
    </>
  );
}

function normalizeTitle(value: string): string {
  return value.normalize('NFKC').toLocaleLowerCase().replace(/[\s\p{P}\p{S}_]+/gu, '');
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
