import React from 'react';
import { Pressable, Text, View } from 'react-native';

import { styles } from './appStyles';
import type { RemoteBook } from './tomatoApi';

type RemoteSourceDetailsProps = {
  book: RemoteBook;
  chapterCount: number;
  busy: boolean;
  verified: boolean;
  onOpenResource(url: string): void;
};

export default function RemoteSourceDetails({
  book,
  chapterCount,
  busy,
  verified,
  onOpenResource,
}: RemoteSourceDetailsProps) {
  return (
    <>
      <View style={styles.remoteBookDetail}>
        <View style={styles.remoteCoverLarge}><Text style={styles.remoteCoverLargeText}>{book.title.slice(0, 1)}</Text></View>
        <View style={styles.remoteDetailInfo}>
          <Text style={styles.remoteAuthor}>{book.author || '作者未知'}</Text>
          <Text style={styles.remoteAuthor}>{book.sourceName || '小说来源'}</Text>
          {book.resourceUrl ? <Text style={styles.remoteAuthor} numberOfLines={2}>{book.resourceUrl}</Text> : null}
          {book.resourceUrl ? <Pressable
            accessibilityRole="button"
            accessibilityLabel={`打开原网页 ${book.title}`}
            disabled={busy}
            onPress={() => onOpenResource(book.resourceUrl!)}
          ><Text style={styles.webSearchText}>打开原网页</Text></Pressable> : null}
          <Text style={styles.remoteChapterCount}>{chapterCount} 个章节</Text>
          <View style={styles.onlineBadge}>
            <View style={[styles.onlineDot, !verified && { backgroundColor: '#a99d90' }]} />
            <Text style={styles.onlineBadgeText}>{verified ? '已检查 · 可选择章节下载'
              : busy ? '正在检查目录和正文' : '检查未通过 · 请选择其他来源'}</Text>
          </View>
        </View>
      </View>
    </>
  );
}
