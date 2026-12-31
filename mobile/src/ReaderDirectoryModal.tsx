import React, { useEffect, useMemo, useRef, useState } from 'react';
import { FlatList, Modal, Pressable, Text, TextInput, View } from 'react-native';

import type { BookReaderSession } from './bookReader';
import type { Bookmark } from './libraryRepository';
import { READER_THEMES, type ReaderThemePalette } from './readerTheme';
import { styles } from './appStyles';

const CHAPTER_ROW_HEIGHT = 54;

type DirectoryEntry = {
  title: string;
  index: number;
};

type ReaderDirectoryModalProps = {
  visible: boolean;
  bookTitle: string;
  chapters: BookReaderSession['chapters'];
  chapterIndex: number;
  chapterBusy: boolean;
  darkMode: boolean;
  theme?: ReaderThemePalette;
  bookmarks?: readonly Bookmark[];
  onClose(): void;
  onSelectChapter(index: number): void;
  onSelectBookmark?(bookmark: Bookmark): void;
  onDeleteBookmark?(id: string): void;
};

export default function ReaderDirectoryModal({
  visible,
  bookTitle,
  chapters,
  chapterIndex,
  chapterBusy,
  darkMode,
  theme,
  bookmarks = [],
  onClose,
  onSelectChapter,
  onSelectBookmark,
  onDeleteBookmark,
}: ReaderDirectoryModalProps) {
  const palette = theme ?? (darkMode ? READER_THEMES.dark : READER_THEMES.paper);
  const [activeTab, setActiveTab] = useState<'chapters' | 'bookmarks'>('chapters');
  const [reversed, setReversed] = useState(false);
  const [query, setQuery] = useState('');
  const listRef = useRef<FlatList<DirectoryEntry>>(null);

  const normalizedQuery = query.trim().toLocaleLowerCase();

  const displayedChapters = useMemo<DirectoryEntry[]>(() => {
    const indexed = chapters.map((chapter, index) => ({ title: chapter.title, index }));
    const ordered = reversed ? indexed.reverse() : indexed;
    if (!normalizedQuery) return ordered;
    return ordered.filter((entry) => entry.title.toLocaleLowerCase().includes(normalizedQuery));
  }, [chapters, normalizedQuery, reversed]);

  useEffect(() => {
    if (!visible) {
      setQuery('');
      setActiveTab('chapters');
      return;
    }
    if (activeTab !== 'chapters' || normalizedQuery) return;
    const targetDisplayIndex = displayedChapters.findIndex((entry) => entry.index === chapterIndex);
    if (targetDisplayIndex < 0) return;
    const timer = setTimeout(() => {
      listRef.current?.scrollToIndex({
        index: targetDisplayIndex,
        animated: false,
        viewPosition: 0.35,
      });
    }, 0);
    return () => clearTimeout(timer);
  }, [activeTab, chapterIndex, displayedChapters, normalizedQuery, visible]);

  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose}>
      <View style={styles.modalBackdrop}>
        <View style={[styles.modalCard, { backgroundColor: palette.surface }]}>
          <View style={[styles.modalHeader, { borderBottomColor: palette.border }]}>
            <View style={styles.directoryHeaderTitle}>
              <Text style={[styles.modalTitle, { color: palette.title }]}>
                {activeTab === 'chapters' ? '章节目录' : '我的书签'}
              </Text>
              <Text style={[styles.modalCaption, { color: palette.muted }]} numberOfLines={1}>
                {bookTitle} · 共 {chapters.length} 章
              </Text>
            </View>
            <View style={styles.directoryHeaderActions}>
              {activeTab === 'chapters' ? (
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={reversed ? '切换为正序目录' : '切换为倒序目录'}
                  style={[styles.closeButton, { backgroundColor: palette.control }]}
                  onPress={() => setReversed((current) => !current)}
                >
                  <Text style={[styles.closeButtonText, { color: palette.controlText }]}>
                    {reversed ? '倒序 ↓' : '正序 ↑'}
                  </Text>
                </Pressable>
              ) : null}
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="关闭目录"
                style={[styles.closeButton, { backgroundColor: palette.control }]}
                onPress={onClose}
              >
                <Text style={[styles.closeButtonText, { color: palette.controlText }]}>关闭</Text>
              </Pressable>
            </View>
          </View>

          <View style={[styles.directoryTabs, { borderBottomColor: palette.border }]}>
            <Pressable
              accessibilityRole="tab"
              accessibilityState={{ selected: activeTab === 'chapters' }}
              style={[styles.directoryTab, activeTab === 'chapters' && { borderBottomColor: palette.accent }]}
              onPress={() => setActiveTab('chapters')}
            >
              <Text style={[styles.directoryTabText, { color: activeTab === 'chapters' ? palette.accent : palette.muted }]}>
                目录 ({chapters.length})
              </Text>
            </Pressable>
            <Pressable
              accessibilityRole="tab"
              accessibilityState={{ selected: activeTab === 'bookmarks' }}
              style={[styles.directoryTab, activeTab === 'bookmarks' && { borderBottomColor: palette.accent }]}
              onPress={() => setActiveTab('bookmarks')}
            >
              <Text style={[styles.directoryTabText, { color: activeTab === 'bookmarks' ? palette.accent : palette.muted }]}>
                书签 ({bookmarks.length})
              </Text>
            </Pressable>
          </View>

          {activeTab === 'chapters' ? (
            <>
              <View style={styles.directorySearchRow}>
                <TextInput
                  accessibilityLabel="搜索章节"
                  placeholder="搜索章节名称"
                  placeholderTextColor={palette.muted}
                  value={query}
                  onChangeText={setQuery}
                  returnKeyType="search"
                  autoCapitalize="none"
                  autoCorrect={false}
                  style={[
                    styles.directorySearchInput,
                    { backgroundColor: palette.background, borderColor: palette.border, color: palette.text },
                  ]}
                />
                {query ? (
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel="清空章节搜索"
                    style={[styles.closeButton, { backgroundColor: palette.control }]}
                    onPress={() => setQuery('')}
                  >
                    <Text style={[styles.closeButtonText, { color: palette.controlText }]}>清空</Text>
                  </Pressable>
                ) : null}
              </View>
              <FlatList
                ref={listRef}
                style={styles.flexList}
                data={displayedChapters}
                keyExtractor={(entry) => String(entry.index)}
                showsVerticalScrollIndicator={false}
                keyboardShouldPersistTaps="handled"
                getItemLayout={(_data, index) => ({
                  length: CHAPTER_ROW_HEIGHT,
                  offset: CHAPTER_ROW_HEIGHT * index,
                  index,
                })}
                onScrollToIndexFailed={({ index }) => {
                  listRef.current?.scrollToOffset({
                    offset: Math.max(0, index * CHAPTER_ROW_HEIGHT),
                    animated: false,
                  });
                }}
                ListEmptyComponent={(
                  <View style={styles.directoryEmpty}>
                    <Text style={[styles.directoryEmptyText, { color: palette.muted }]}>
                      {normalizedQuery ? '没有找到匹配的章节' : '暂无章节'}
                    </Text>
                  </View>
                )}
                renderItem={({ item }) => (
                  <Pressable
                    accessibilityRole="button"
                    style={[styles.chapterRow, { borderBottomColor: palette.border }]}
                    onPress={() => onSelectChapter(item.index)}
                    disabled={chapterBusy}
                  >
                    <Text style={[styles.directoryIndex, { color: item.index === chapterIndex ? palette.accent : palette.muted }, item.index === chapterIndex && styles.selected]}>
                      {String(item.index + 1).padStart(2, '0')}
                    </Text>
                    <Text
                      style={[styles.chapterRowTitle, { color: item.index === chapterIndex ? palette.accent : palette.text }, item.index === chapterIndex && styles.selected]}
                      numberOfLines={1}
                    >
                      {item.title}
                    </Text>
                    {item.index === chapterIndex ? <Text style={styles.readingTag}>正在读</Text> : <Text style={styles.chapterRowArrow}>›</Text>}
                  </Pressable>
                )}
              />
            </>
          ) : (
            <FlatList
              style={styles.flexList}
              data={bookmarks}
              keyExtractor={(item) => item.id}
              showsVerticalScrollIndicator={false}
              ListEmptyComponent={(
                <View style={styles.directoryEmpty}>
                  <Text style={[styles.directoryEmptyText, { color: palette.muted }]}>
                    暂无书签，在阅读菜单点击“加书签”即可收藏当前位置
                  </Text>
                </View>
              )}
              renderItem={({ item }) => (
                <View style={[styles.bookmarkRow, { borderBottomColor: palette.border }]}>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={`跳转到书签 ${item.chapterTitle}`}
                    style={styles.bookmarkRowMain}
                    disabled={chapterBusy}
                    onPress={() => {
                      if (onSelectBookmark) onSelectBookmark(item);
                      else onSelectChapter(item.chapterIndex);
                    }}
                  >
                    <Text style={[styles.searchHitChapter, { color: palette.accent }]} numberOfLines={1}>
                      第 {item.chapterIndex + 1} 章 · {item.chapterTitle}
                    </Text>
                    {item.excerpt ? (
                      <Text style={[styles.searchHitSnippet, { color: palette.text }]} numberOfLines={2}>
                        {item.excerpt}
                      </Text>
                    ) : null}
                  </Pressable>
                  {onDeleteBookmark ? (
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel={`删除书签 ${item.chapterTitle}`}
                      style={[styles.closeButton, { backgroundColor: palette.control }]}
                      onPress={() => onDeleteBookmark(item.id)}
                    >
                      <Text style={[styles.closeButtonText, { color: palette.controlText }]}>删除</Text>
                    </Pressable>
                  ) : null}
                </View>
              )}
            />
          )}
        </View>
      </View>
    </Modal>
  );
}
