import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  FlatList,
  Modal,
  Pressable,
  Text,
  TextInput,
  View,
} from 'react-native';

import { searchBookChapters, type BookReaderSession, type BookSearchHit } from './bookReader';
import type { ReaderThemePalette } from './readerTheme';
import { styles } from './appStyles';

type ReaderSearchModalProps = {
  visible: boolean;
  reader: BookReaderSession;
  theme: ReaderThemePalette;
  onClose(): void;
  onSelectHit(hit: BookSearchHit): void;
};

export default function ReaderSearchModal({
  visible,
  reader,
  theme,
  onClose,
  onSelectHit,
}: ReaderSearchModalProps) {
  const [query, setQuery] = useState('');
  const [hits, setHits] = useState<BookSearchHit[]>([]);
  const [searching, setSearching] = useState(false);
  const [searched, setSearched] = useState(false);
  const [progress, setProgress] = useState<{ checked: number; total: number } | null>(null);
  const [searchError, setSearchError] = useState('');
  const controllerRef = useRef<AbortController | null>(null);

  const cancelSearch = useCallback(() => {
    controllerRef.current?.abort();
    controllerRef.current = null;
    setSearching(false);
  }, []);

  useEffect(() => {
    if (!visible) cancelSearch();
    return () => cancelSearch();
  }, [cancelSearch, visible]);

  const runSearch = async () => {
    const trimmed = query.trim();
    if (!trimmed) {
      setSearchError('请输入要查找的关键词');
      return;
    }
    cancelSearch();
    const controller = new AbortController();
    controllerRef.current = controller;
    setSearching(true);
    setSearched(true);
    setSearchError('');
    setHits([]);
    setProgress({ checked: 0, total: reader.chapters.length });
    try {
      const results = await searchBookChapters(reader, trimmed, {
        signal: controller.signal,
        onProgress: (checked, total) => {
          if (!controller.signal.aborted) setProgress({ checked, total });
        },
      });
      if (!controller.signal.aborted) setHits(results);
    } catch (error) {
      if (!controller.signal.aborted) {
        setSearchError(error instanceof Error ? error.message : String(error));
      }
    } finally {
      if (controllerRef.current === controller) {
        controllerRef.current = null;
        setSearching(false);
      }
    }
  };

  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose}>
      <View style={styles.modalBackdrop}>
        <View style={[styles.modalCard, { backgroundColor: theme.surface }]}>
          <View style={[styles.modalHeader, { borderBottomColor: theme.border }]}>
            <View style={styles.directoryHeaderTitle}>
              <Text style={[styles.modalTitle, { color: theme.title }]}>书内搜索</Text>
              <Text style={[styles.modalCaption, { color: theme.muted }]} numberOfLines={1}>
                {searching && progress
                  ? `正在扫描 ${progress.checked}/${progress.total} 章…`
                  : searched
                    ? `找到 ${hits.length} 处匹配`
                    : `共 ${reader.chapters.length} 章可搜索`}
              </Text>
            </View>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="关闭书内搜索"
              style={[styles.closeButton, { backgroundColor: theme.control }]}
              onPress={onClose}
            >
              <Text style={[styles.closeButtonText, { color: theme.controlText }]}>关闭</Text>
            </Pressable>
          </View>

          <View style={styles.directorySearchRow}>
            <TextInput
              accessibilityLabel="书内搜索关键词"
              placeholder="输入正文关键词"
              placeholderTextColor={theme.muted}
              value={query}
              onChangeText={setQuery}
              onSubmitEditing={() => void runSearch()}
              returnKeyType="search"
              autoCapitalize="none"
              autoCorrect={false}
              style={[
                styles.directorySearchInput,
                { backgroundColor: theme.background, borderColor: theme.border, color: theme.text },
              ]}
            />
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={searching ? '停止书内搜索' : '开始书内搜索'}
              style={[styles.closeButton, { backgroundColor: theme.accent }]}
              onPress={() => {
                if (searching) cancelSearch();
                else void runSearch();
              }}
            >
              <Text style={[styles.closeButtonText, { color: '#fffaf4' }]}>{searching ? '停止' : '搜索'}</Text>
            </Pressable>
          </View>

          {searchError ? <Text style={styles.error}>{searchError}</Text> : null}
          {searching ? <ActivityIndicator color={theme.accent} style={{ marginVertical: 8 }} /> : null}

          <FlatList
            style={styles.flexList}
            data={hits}
            keyExtractor={(item) => item.id}
            keyboardShouldPersistTaps="handled"
            showsVerticalScrollIndicator={false}
            ListEmptyComponent={!searching && searched ? (
              <View style={styles.directoryEmpty}>
                <Text style={[styles.directoryEmptyText, { color: theme.muted }]}>没有找到匹配的正文内容</Text>
              </View>
            ) : null}
            renderItem={({ item }) => (
              <Pressable
                accessibilityRole="button"
                style={[styles.searchHitRow, { borderBottomColor: theme.border }]}
                onPress={() => {
                  cancelSearch();
                  onSelectHit(item);
                }}
              >
                <Text style={[styles.searchHitChapter, { color: theme.accent }]} numberOfLines={1}>
                  第 {item.chapterIndex + 1} 章 · {item.chapterTitle}
                </Text>
                <Text style={[styles.searchHitSnippet, { color: theme.text }]} numberOfLines={2}>
                  {item.snippet}
                </Text>
              </Pressable>
            )}
          />
        </View>
      </View>
    </Modal>
  );
}
