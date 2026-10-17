import React from 'react';
import { Pressable, Text, View } from 'react-native';

import { styles } from './appStyles';
import type { RemoteBook } from './tomatoApi';

type RemoteSourceDetailsProps = {
  book: RemoteBook;
  chapterCount: number;
  busy: boolean;
  verified: boolean;
  preview: string;
  onOpenResource(url: string): void;
  onStartOnlineReading(): void;
};

export default function RemoteSourceDetails({
  book,
  chapterCount,
  busy,
  verified,
  preview,
  onOpenResource,
  onStartOnlineReading,
}: RemoteSourceDetailsProps) {
  const onlineReadingDisabled = busy || !verified || chapterCount === 0;

  return (
    <>
      <View style={styles.remoteBookDetail}>
        <View style={styles.remoteCoverLarge}><Text style={styles.remoteCoverLargeText}>{book.title.slice(0, 1)}</Text></View>
        <View style={styles.remoteDetailInfo}>
          <Text style={styles.remoteAuthor}>{book.author || '作者未知'}</Text>
          <Text style={styles.remoteAuthor}>{book.sourceName || '小说来源'}</Text>
          {book.resourceUrl ? <Text style={styles.remoteAuthor} numberOfLines={2}>{book.resourceUrl}</Text> : null}
          <Text style={styles.remoteChapterCount}>{chapterCount} 个章节</Text>
          <View style={styles.onlineBadge}>
            <View style={[styles.onlineDot, !verified && { backgroundColor: '#a99d90' }]} />
            <Text style={styles.onlineBadgeText}>{verified ? '试读可读 · 可选择章节下载'
              : busy ? '正在检查目录和正文' : '试读未通过 · 请选择其他来源'}</Text>
          </View>
        </View>
      </View>
      <View style={styles.onlineNoteCard}>
        <Text style={styles.onlineNoteMark}>i</Text>
        <Text style={styles.onlineNoteText}>{book.sourceId === 'web'
          ? '这是你选择的网页资源。请核对书名和已识别章节数；试读只验证首章，后续章节仍可能不可用。可返回网页选择其他网站。'
          : '试读只验证所显示章节，后续章节可能不可用或需要购买。下载按你选择的来源保存到手机，不会自动换源拼接。'}</Text>
      </View>
      <View style={styles.webPreview}>
        <Text style={styles.searchIntroCaption} numberOfLines={5}>{preview || (busy ? '正在读取试读正文…' : '试读未通过，可返回搜索结果选择其他来源。')}</Text>
        {book.resourceUrl ? <Pressable disabled={busy} onPress={() => onOpenResource(book.resourceUrl!)}>
          <Text style={styles.webSearchText}>打开原网页 · 核对资源</Text>
        </Pressable> : null}
      </View>
      {book.sourceId === 'web' ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="进入在线阅读模式"
          disabled={onlineReadingDisabled}
          style={({ pressed }) => [styles.onlineReaderAction,
            onlineReadingDisabled && styles.downloadBookButtonDisabled,
            pressed && styles.pressed]}
          onPress={onStartOnlineReading}
        >
          <View style={styles.onlineReaderCopy}>
            <Text style={styles.onlineReaderTitle}>{busy ? '正在打开阅读模式…' : '进入在线阅读'}</Text>
            <Text style={styles.onlineReaderHint}>提取章节正文，过滤广告和页面导航干扰</Text>
          </View>
          <Text style={styles.onlineReaderArrow}>›</Text>
        </Pressable>
      ) : null}
    </>
  );
}
