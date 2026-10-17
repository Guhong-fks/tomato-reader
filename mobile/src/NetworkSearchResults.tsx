import React from 'react';
import { FlatList, Pressable, Text, View } from 'react-native';

import type { BookSearchGroup } from './bookSearchGroups';
import { styles } from './appStyles';
import type { RemoteBook } from './tomatoApi';

type BookAvailability = {
  state: 'catalog' | 'readable' | 'failed';
  count?: number;
  message?: string;
};

type NetworkSearchResultsProps = {
  groups: BookSearchGroup[];
  sourceResultCount: number;
  busy: boolean;
  error: string;
  availability: Record<string, BookAvailability>;
  onSelectSource(book: RemoteBook): void;
  header?: React.ReactElement;
};

export default function NetworkSearchResults({
  groups,
  sourceResultCount,
  busy,
  error,
  availability,
  onSelectSource,
  header,
}: NetworkSearchResultsProps) {
  return (
    <FlatList
      testID="network-import-results-list"
      style={styles.flexList}
      data={groups}
      keyExtractor={(book) => book.id}
      contentContainerStyle={styles.remoteList}
      showsVerticalScrollIndicator={false}
      ListHeaderComponent={(
        <>
          {header}
          {sourceResultCount > 0 ? (
            <Text style={styles.resultCaption}>找到 {groups.length} 本书 · 共 {sourceResultCount} 条匹配结果</Text>
          ) : null}
        </>
      )}
      ListEmptyComponent={!busy && !error ? (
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
              const sourceAvailability = availability[source.id];
              const label = sourceAvailability?.state === 'readable' ? `试读可读 · ${sourceAvailability.count} 章`
                : sourceAvailability?.state === 'catalog' ? `目录 ${sourceAvailability.count} 章 · 试读未完成`
                  : sourceAvailability?.state === 'failed' ? '获取失败 · 可重试' : '未试读 · 点击检查';
              return <Pressable key={source.id} style={styles.remoteChapterRow}
                accessibilityLabel={`${source.sourceName || '小说来源'} ${label}`}
                onPress={() => onSelectSource(source)}>
                <View style={{ flex: 1 }}>
                  <Text style={styles.webSearchText}>{source.sourceName || '小说来源'}　›</Text>
                  <Text style={styles.remoteAuthor}>{label}</Text>
                  {sourceAvailability?.state === 'failed' ? <Text style={styles.error} numberOfLines={2}>{sourceAvailability.message}</Text> : null}
                </View>
              </Pressable>;
            })}
          </View>
        </View>
      )}
    />
  );
}
