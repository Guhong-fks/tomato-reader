import React, { useEffect, useState } from 'react';
import { ActivityIndicator, Alert, FlatList, Image, Modal, Pressable, Text, TextInput, View } from 'react-native';
import { styles } from './appStyles';
import SourceSwitchModal from './SourceSwitchModal';
import type { Book, DownloadTask } from './libraryRepository';
import type { RemoteChapter } from './tomatoApi';

export type ShelfSortMode = 'lastRead' | 'recent' | 'title';

export type BookCoverPalette = {
  background: string;
  spine: string;
  title: string;
  rule: string;
};

const COVER_PALETTES: readonly BookCoverPalette[] = [
  { background: '#e7ccb2', spine: '#cfa987', title: '#5e3d2a', rule: '#b48766' },
  { background: '#d5dfcf', spine: '#b3c4aa', title: '#354932', rule: '#8ea384' },
  { background: '#cfdbe3', spine: '#a9becb', title: '#2d4452', rule: '#849fae' },
  { background: '#e4cfcd', spine: '#c8a7a3', title: '#5c3430', rule: '#ae8783' },
  { background: '#e5dbc3', spine: '#cbbd9c', title: '#55472a', rule: '#b19f78' },
  { background: '#dad4e3', spine: '#bab0ca', title: '#3f3552', rule: '#968aa8' },
  { background: '#d4dfd9', spine: '#afc3b8', title: '#2c473b', rule: '#88a194' },
  { background: '#dfd5cc', spine: '#c2b4a7', title: '#4d3e33', rule: '#a29182' },
];

export function pickCoverPalette(title: string): BookCoverPalette {
  let hash = 2166136261;
  for (let index = 0; index < title.length; index += 1) {
    hash ^= title.charCodeAt(index);
    hash = Math.imul(hash, 16777619) >>> 0;
  }
  return COVER_PALETTES[hash % COVER_PALETTES.length];
}

export function isRetiredTomatoSource(officialBookId?: string | null): boolean {
  return Boolean(officialBookId && /^(?:\d{1,30}$|tomato~)/.test(officialBookId));
}

export function canCheckBookUpdates(book: Book): boolean {
  return book.readingMode !== 'online'
    && book.format === 'txt'
    && Boolean(book.officialBookId?.trim())
    && !isRetiredTomatoSource(book.officialBookId);
}

export function formatBookProgress(book: Book): string {
  if (book.format === 'pdf') {
    if (book.lastReadAt != null && book.readPageIndex != null && book.chapterCount > 0) {
      const current = Math.min(book.chapterCount, Math.max(0, book.readPageIndex) + 1);
      return `${current}/${book.chapterCount} 页`;
    }
    return '未读';
  }
  if (book.lastReadAt != null && book.readChapterIndex != null && book.chapterCount > 0) {
    const current = Math.min(book.chapterCount, Math.max(0, book.readChapterIndex) + 1);
    const percent = Math.min(100, Math.max(1, Math.round((current / book.chapterCount) * 100)));
    return `${current}/${book.chapterCount}章 · ${percent}%`;
  }
  return '未读';
}

export function sortShelfBooks(books: readonly Book[], sortMode: ShelfSortMode): Book[] {
  const list = [...books];
  if (sortMode === 'title') {
    return list.sort((a, b) => a.title.localeCompare(b.title, 'zh-CN'));
  }
  if (sortMode === 'lastRead') {
    return list.sort((a, b) => {
      const aRead = a.lastReadAt ?? -1;
      const bRead = b.lastReadAt ?? -1;
      if (aRead !== bRead) return bRead - aRead;
      return b.createdAt - a.createdAt;
    });
  }
  return list.sort((a, b) => b.createdAt - a.createdAt);
}

const SORT_LABELS: Record<ShelfSortMode, string> = {
  lastRead: '最近阅读',
  recent: '最近添加',
  title: '按书名',
};

type ShelfScreenProps = {
  visible: boolean;
  books: Book[];
  busy: boolean;
  error: string;
  bookUpdateProgress: string;
  downloadTasks: DownloadTask[];
  downloadProgress: Record<string, string>;
  deletingBookId: string;
  updatingBookId: string;
  updatePausePending: boolean;
  initialSortMode?: ShelfSortMode;
  onSortModeChange?(mode: ShelfSortMode): void;
  isTaskActive(taskId: string): boolean;
  onOpenImport(): void;
  onOpenUpdates(): void;
  onOpenBackup?(): void;
  onOpenBook(book: Book): void;
  onPauseBookUpdate(bookId: string): void;
  onCheckBookUpdates(book: Book): void;
  onDeleteBook(book: Book): void;
  onRenameBook(book: Book, title: string): Promise<void>;
  onConvertOnlineBook?(book: Book): void;
  onPauseDownloadTask(task: DownloadTask): Promise<void>;
  onResumeDownloadTask(task: DownloadTask, openWhenComplete: boolean): Promise<void>;
  onDiscardDownloadTask(task: DownloadTask): Promise<void>;
  onSavePartialDownloadTask(task: DownloadTask): Promise<boolean>;
  onSkipFailedChapter(task: DownloadTask): Promise<void>;
  onSwitchTaskSource(
    task: DownloadTask,
    params: {
      newBookId: string;
      newSourceName?: string;
      keptCount: number;
      remainingChapters: RemoteChapter[];
    },
  ): Promise<boolean>;
};

type ShelfItem = { type: 'book'; book: Book } | { type: 'add' } | { type: 'spacer'; id: string };

export default function ShelfScreen({
  visible,
  books,
  busy,
  error,
  bookUpdateProgress,
  downloadTasks,
  downloadProgress,
  deletingBookId,
  updatingBookId,
  updatePausePending,
  initialSortMode = 'lastRead',
  onSortModeChange,
  isTaskActive,
  onOpenImport,
  onOpenUpdates,
  onOpenBackup,
  onOpenBook,
  onPauseBookUpdate,
  onCheckBookUpdates,
  onDeleteBook,
  onRenameBook,
  onConvertOnlineBook,
  onPauseDownloadTask,
  onResumeDownloadTask,
  onDiscardDownloadTask,
  onSavePartialDownloadTask,
  onSkipFailedChapter,
  onSwitchTaskSource,
}: ShelfScreenProps) {
  const [switchingTask, setSwitchingTask] = useState<DownloadTask | null>(null);
  const [shelfQuery, setShelfQuery] = useState('');
  const [shelfSortMode, setShelfSortMode] = useState<ShelfSortMode>(initialSortMode);
  const [managedBook, setManagedBook] = useState<Book | null>(null);
  const [editingBookTitle, setEditingBookTitle] = useState(false);
  const [bookTitleDraft, setBookTitleDraft] = useState('');
  const [bookTitleError, setBookTitleError] = useState('');
  const [renamingBook, setRenamingBook] = useState(false);
  const [failedCoverIds, setFailedCoverIds] = useState<Record<string, boolean>>({});

  useEffect(() => {
    setShelfSortMode(initialSortMode);
  }, [initialSortMode]);

  const updateSortMode = (mode: ShelfSortMode) => {
    setShelfSortMode(mode);
    onSortModeChange?.(mode);
  };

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
      await onRenameBook(managedBook, title);
      closeBookManager();
    } catch (error) {
      setBookTitleError(`修改失败：${message(error)}`);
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

  const normalizedShelfQuery = shelfQuery.trim().toLocaleLowerCase();
  const visibleBooks = sortShelfBooks(
    books.filter((book) => book.title.toLocaleLowerCase().includes(normalizedShelfQuery)),
    shelfSortMode,
  );
  const chooseShelfSort = () => Alert.alert('书架排序', '选择书籍排列方式', [
    { text: '最近阅读', onPress: () => updateSortMode('lastRead') },
    { text: '最近添加', onPress: () => updateSortMode('recent') },
    { text: '按书名', onPress: () => updateSortMode('title') },
    { text: '取消', style: 'cancel' },
  ]);
  const showAddTile = visibleBooks.length === 0;
  const gridItemCount = visibleBooks.length + (showAddTile ? 1 : 0);
  const data: ShelfItem[] = [
    ...visibleBooks.map((book) => ({ type: 'book' as const, book })),
    ...(showAddTile ? [{ type: 'add' as const }] : []),
    ...Array.from(
      { length: (3 - (gridItemCount % 3)) % 3 },
      (_, index) => ({ type: 'spacer' as const, id: `add-book-spacer-${index}` }),
    ),
  ];

  return (
    <View
      pointerEvents={visible ? 'auto' : 'none'}
      style={[styles.shelf, !visible && { display: 'none' }]}
    >
      <View style={styles.shelfHeader}>
        <View style={styles.shelfHeading}>
          <Text style={styles.brand}>番茄阅读器</Text>
          <Text style={styles.subtitle}>把喜欢的故事装进口袋</Text>
        </View>
        <View style={styles.shelfHeaderActions}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="顶部添加书籍"
            accessibilityHint="选择从本地导入或网络导入"
            disabled={busy}
            style={({ pressed }) => [styles.headerAddButton, pressed && styles.pressed, busy && styles.disabledTile]}
            onPress={onOpenImport}
          >
            <Text style={styles.headerAddButtonGlyph}>＋</Text>
            <Text style={styles.headerAddButtonText}>添加</Text>
          </Pressable>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="打开更新中心"
            style={({ pressed }) => [styles.updateCenterButton, pressed && styles.pressed]}
            onPress={onOpenUpdates}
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
          accessibilityLabel={`当前按${SORT_LABELS[shelfSortMode]}排序，点击更改`}
          style={({ pressed }) => [styles.shelfSortButton, pressed && styles.pressed]}
          onPress={chooseShelfSort}
        >
          <Text style={styles.shelfSortText}>{SORT_LABELS[shelfSortMode]}　⌄</Text>
        </Pressable>
        {onOpenBackup ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="数据备份与恢复"
            disabled={busy}
            style={({ pressed }) => [styles.shelfSortButton, { minWidth: 56 }, pressed && styles.pressed, busy && styles.disabledTile]}
            onPress={onOpenBackup}
          >
            <Text style={styles.shelfSortText}>备份</Text>
          </Pressable>
        ) : null}
      </View>
      {normalizedShelfQuery && visibleBooks.length === 0 ? (
        <Text style={styles.shelfSearchEmpty}>没有找到匹配的书籍</Text>
      ) : null}

      {downloadTasks.map((task) => {
        const isActive = isTaskActive(task.outputBookId);
        const isQueued = task.status === 'queued';
        const isPausing = task.status === 'paused' && isActive;
        const activeTotal = task.chapters.filter((chapter) => !chapter.skipped).length || task.chapters.length;
        const completedCount = Math.min(task.completedCount ?? 0, activeTotal);
        const progressRatio = activeTotal > 0 ? Math.max(0, Math.min(1, completedCount / activeTotal)) : 0;
        const hasPartial = completedCount > 0;
        const canSkipFailed = Boolean(task.lastFailure && activeTotal > 1);
        const failurePrefix = task.lastFailure
          ? `第 ${task.firstChapterNumber + task.lastFailure.chapterIndex} 章失败：`
          : '';
        const caption = isPausing
          ? '正在暂停…'
          : isQueued
            ? `排队中 · ${completedCount > 0 ? `已下载 ${completedCount}/${activeTotal} 章` : `${activeTotal} 章`}`
            : task.status === 'running'
              ? (downloadProgress[task.outputBookId] || `正在下载（${completedCount}/${activeTotal} 章），已完成章节已缓存`)
              : task.lastError
                ? `${failurePrefix}${task.lastError}`
                : hasPartial
                  ? `下载已暂停 · 已下载 ${completedCount}/${activeTotal} 章可继续`
                  : `下载已暂停 · ${activeTotal} 章可继续`;
        const confirmSavePartial = () => Alert.alert(
          '保存已下载章节？',
          `将把《${task.title}》已连续下载的章节（当前记录 ${completedCount} 章）保存到书架，并移除此下载任务。`,
          [
            { text: '取消', style: 'cancel' },
            { text: '保存并移除任务', onPress: () => { void onSavePartialDownloadTask(task); } },
          ],
        );
        const confirmDiscard = () => Alert.alert(
          '移除下载任务？',
          `将移除《${task.title}》下载任务并清理已缓存的章节文件。`,
          [
            { text: '取消', style: 'cancel' },
            { text: '移除并清理缓存', style: 'destructive', onPress: () => { void onDiscardDownloadTask(task); } },
          ],
        );
        return (
          <View key={task.outputBookId} style={styles.downloadTaskCard}>
            <View style={styles.downloadTaskHeader}>
              <View style={styles.downloadTaskCopy}>
                <View style={styles.downloadTaskTitleRow}>
                  <Text style={styles.downloadTaskTitle} numberOfLines={1}>{task.title}</Text>
                  {task.sourceName ? <Text style={styles.downloadTaskSource} numberOfLines={1}>{task.sourceName}</Text> : null}
                </View>
                <View style={styles.downloadTaskProgressTrack}>
                  <View style={[styles.downloadTaskProgressFill, { width: `${Math.round(progressRatio * 100)}%` }]} />
                </View>
                <Text style={styles.downloadTaskCaption} numberOfLines={2}>{caption}</Text>
              </View>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={isQueued ? `《${task.title}》正在排队`
                  : isPausing ? `《${task.title}》正在暂停`
                    : isActive ? `暂停《${task.title}》下载` : `继续《${task.title}》下载`}
                disabled={isQueued || isPausing}
                style={({ pressed }) => [styles.downloadTaskAction, pressed && styles.pressed]}
                onPress={() => task.status === 'running' ? void onPauseDownloadTask(task)
                  : !isActive ? void onResumeDownloadTask(task, true) : undefined}
              >
                <Text style={styles.downloadTaskActionText}>{isQueued ? '排队中' : isPausing ? '暂停中' : isActive ? '暂停' : '继续'}</Text>
              </Pressable>
            </View>
            {!isActive ? (
              <View style={styles.downloadTaskSecondaryRow}>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={`为《${task.title}》换源`}
                  style={({ pressed }) => [styles.downloadTaskSecondaryAction, pressed && styles.pressed]}
                  onPress={() => setSwitchingTask(task)}
                ><Text style={styles.downloadTaskSecondaryActionText}>换源</Text></Pressable>
                {hasPartial ? (
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={`保存《${task.title}》已下载章节`}
                    style={({ pressed }) => [styles.downloadTaskSecondaryAction, pressed && styles.pressed]}
                    onPress={confirmSavePartial}
                  ><Text style={styles.downloadTaskSecondaryActionText}>保存已下 ({completedCount})</Text></Pressable>
                ) : null}
                {canSkipFailed ? (
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={`跳过《${task.title}》失败章节并继续`}
                    style={({ pressed }) => [styles.downloadTaskSecondaryAction, pressed && styles.pressed]}
                    onPress={() => void onSkipFailedChapter(task)}
                  ><Text style={styles.downloadTaskSecondaryActionText}>跳过失败章</Text></Pressable>
                ) : null}
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={`移除《${task.title}》下载任务`}
                  style={({ pressed }) => [styles.downloadTaskRemove, pressed && styles.pressed]}
                  onPress={confirmDiscard}
                ><Text style={styles.downloadTaskRemoveText}>移除</Text></Pressable>
              </View>
            ) : null}
          </View>
        );
      })}

      {error ? <Text style={styles.error}>{error}</Text> : null}
      {bookUpdateProgress ? <Text style={styles.bookUpdateProgress}>{bookUpdateProgress}</Text> : null}
      <FlatList
        style={styles.flexList}
        data={data}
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
            onPress={onOpenImport}
          >
            <View style={styles.addBookCircle}><Text style={styles.addBookGlyph}>＋</Text></View>
            <Text style={styles.addBookTitle}>{busy ? '正在导入…' : '添加书籍'}</Text>
            <Text style={styles.addBookHint}>本地导入 · 网络发现</Text>
          </Pressable>
        ) : (
          <View style={styles.bookCard}>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={`打开《${item.book.title}》，${item.book.chapterCount}${item.book.format === 'pdf' ? '页' : '章'}`}
              accessibilityHint={updatingBookId === item.book.id ? '正在后台更新，点击仍可立即阅读，长按打开书籍管理' : '点击阅读，长按打开书籍管理'}
              disabled={busy || deletingBookId === item.book.id}
              style={({ pressed }) => [styles.bookCardMain, pressed && styles.pressed]}
              onPress={() => onOpenBook(item.book)}
              onLongPress={() => openBookManager(item.book)}
              delayLongPress={450}
            >
              <View style={styles.bookCoverBackdrop}>
                {item.book.coverUri && !failedCoverIds[item.book.id] ? (
                  <Image
                    accessibilityLabel={`《${item.book.title}》封面`}
                    source={{ uri: item.book.coverUri }}
                    resizeMode="cover"
                    style={styles.bookCoverImage}
                    onError={() => setFailedCoverIds((current) => ({ ...current, [item.book.id]: true }))}
                  />
                ) : (() => {
                  const palette = pickCoverPalette(item.book.title);
                  return (
                    <View style={[styles.bookCover, { backgroundColor: palette.background, borderLeftColor: palette.spine }]}>
                      <View style={[styles.coverRule, { backgroundColor: palette.rule }]} />
                      <Text style={[styles.coverText, { color: palette.title }]} numberOfLines={3}>
                        {item.book.title}
                      </Text>
                      <View style={[styles.coverRule, { backgroundColor: palette.rule }]} />
                    </View>
                  );
                })()}
              </View>
              <Text style={styles.bookTitle} numberOfLines={2}>{item.book.title}</Text>
              <Text style={styles.bookProgress} numberOfLines={1}>{formatBookProgress(item.book)}</Text>
            </Pressable>
            <View style={styles.bookCardFooter}>
              <View style={styles.bookMetaRow}>
                <Text style={styles.formatBadge}>{item.book.readingMode === 'online' ? '在线' : item.book.format.toUpperCase()}</Text>
                <Text style={styles.bookMeta}>{item.book.chapterCount} {item.book.format === 'pdf' ? '页' : '章'}</Text>
              </View>
              {canCheckBookUpdates(item.book) ? (
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={updatingBookId === item.book.id ? `暂停《${item.book.title}》更新` : `检查《${item.book.title}》更新`}
                  disabled={Boolean((updatingBookId && updatingBookId !== item.book.id) || deletingBookId === item.book.id || (updatingBookId === item.book.id && updatePausePending))}
                  style={({ pressed }) => [styles.bookUpdateButton, updatingBookId === item.book.id && styles.bookPauseButton, pressed && styles.pressed]}
                  onPress={() => updatingBookId === item.book.id ? onPauseBookUpdate(item.book.id) : onCheckBookUpdates(item.book)}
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
                {managedBook.readingMode === 'online' && onConvertOnlineBook ? (
                  <Pressable
                    accessibilityRole="button"
                    disabled={renamingBook || deletingBookId === managedBook.id}
                    style={({ pressed }) => [styles.bookManagerAction, pressed && styles.pressed, (renamingBook || deletingBookId === managedBook.id) && styles.bookManagerActionDisabled]}
                    onPress={() => runAfterManagerClose(onConvertOnlineBook)}
                  >
                    <View style={styles.bookManagerActionCopy}>
                      <Text style={styles.bookManagerActionTitle}>下载全本到本地（转离线）</Text>
                      <Text style={styles.bookManagerActionCaption}>下载完成后自动继承当前阅读进度并替换在线条目</Text>
                    </View>
                    <Text style={styles.bookManagerArrow}>›</Text>
                  </Pressable>
                ) : null}
                {canCheckBookUpdates(managedBook) ? (
                  <Pressable
                    accessibilityRole="button"
                    disabled={Boolean((updatingBookId && updatingBookId !== managedBook.id) || deletingBookId === managedBook.id)}
                    style={({ pressed }) => [styles.bookManagerAction, pressed && styles.pressed, ((updatingBookId && updatingBookId !== managedBook.id) || deletingBookId === managedBook.id) && styles.bookManagerActionDisabled]}
                    onPress={() => runAfterManagerClose((book) => updatingBookId === book.id ? onPauseBookUpdate(book.id) : onCheckBookUpdates(book))}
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
                        : isRetiredTomatoSource(managedBook.officialBookId)
                          ? '番茄来源已下线，无法联网检查更新，本地文件仍可阅读'
                          : '仅支持通过网络书源下载的 TXT 书籍'}</Text>
                    </View>
                    <Text style={styles.bookManagerArrow}>›</Text>
                  </View>
                )}
                <Pressable
                  accessibilityRole="button"
                  disabled={renamingBook || deletingBookId === managedBook.id || updatingBookId === managedBook.id}
                  style={({ pressed }) => [styles.bookManagerDelete, pressed && styles.pressed, (renamingBook || deletingBookId === managedBook.id || updatingBookId === managedBook.id) && styles.bookManagerActionDisabled]}
                  onPress={() => runAfterManagerClose(onDeleteBook)}
                >
                  <Text style={styles.bookManagerDeleteText}>删除书籍</Text>
                </Pressable>
              </View>
            ) : null}
          </View>
        </View>
      </Modal>
      <SourceSwitchModal
        task={switchingTask}
        onClose={() => setSwitchingTask(null)}
        onConfirmSwitch={onSwitchTaskSource}
      />
    </View>
  );
}

function message(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}
