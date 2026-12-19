import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  FlatList,
  Modal,
  Pressable,
  ScrollView,
  Text,
  TextInput,
  View,
} from 'react-native';

import { styles } from './appStyles';
import ChapterRangeSelector from './ChapterRangeSelector';
import { alignSourceChapters, type ChapterAlignmentResult } from './chapterAlignment';
import type { DownloadTask } from './libraryRepository';
import {
  getBookCatalog,
  getReaderChapter,
  searchBooks,
  type RemoteBook,
  type RemoteChapter,
  type SourceSearchStatus,
} from './tomatoApi';
import { inspectDownloadTaskProgress } from './tomatoDownload';

type SourceSwitchModalProps = {
  task: DownloadTask | null;
  onClose(): void;
  onConfirmSwitch(
    task: DownloadTask,
    params: {
      newBookId: string;
      newSourceName?: string;
      keptCount: number;
      remainingChapters: RemoteChapter[];
    },
  ): Promise<boolean>;
};

export default function SourceSwitchModal({
  task,
  onClose,
  onConfirmSwitch,
}: SourceSwitchModalProps) {
  const [query, setQuery] = useState('');
  const [candidates, setCandidates] = useState<RemoteBook[]>([]);
  const [statuses, setStatuses] = useState<SourceSearchStatus[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [keptCount, setKeptCount] = useState(0);
  const [selected, setSelected] = useState<RemoteBook | null>(null);
  const [catalogChapters, setCatalogChapters] = useState<RemoteChapter[]>([]);
  const [alignment, setAlignment] = useState<ChapterAlignmentResult | null>(null);
  const [rangeStart, setRangeStart] = useState('1');
  const [rangeEnd, setRangeEnd] = useState('');
  const [verifiedStartIndex, setVerifiedStartIndex] = useState<number | null>(null);
  const [previewSnippet, setPreviewSnippet] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const controllerRef = useRef<AbortController | null>(null);

  const cancelPending = useCallback(() => {
    controllerRef.current?.abort();
    controllerRef.current = null;
    setBusy(false);
  }, []);

  const runSearch = useCallback(async (keyword: string, excludeBookId: string) => {
    const trimmed = keyword.trim();
    if (!trimmed) { setError('请输入书名或作者'); return; }
    cancelPending();
    const controller = new AbortController();
    controllerRef.current = controller;
    setBusy(true);
    setError('');
    setCandidates([]);
    setStatuses([]);
    setSelected(null);
    setCatalogChapters([]);
    setAlignment(null);
    setPreviewSnippet('');
    setVerifiedStartIndex(null);
    try {
      const results = await searchBooks(
        trimmed,
        undefined,
        undefined,
        controller.signal,
        (partial, nextStatuses) => {
          if (controller.signal.aborted) return;
          setCandidates(partial.filter((item) => item.id !== excludeBookId));
          setStatuses(nextStatuses);
        },
      );
      if (controller.signal.aborted) return;
      const filtered = results.filter((item) => item.id !== excludeBookId);
      setCandidates(filtered);
      if (!filtered.length) setError('没有找到其他可用来源，可调整关键词重试。');
    } catch (err) {
      if (!controller.signal.aborted) setError(`搜索失败：${message(err)}`);
    } finally {
      if (controllerRef.current === controller) {
        controllerRef.current = null;
        setBusy(false);
      }
    }
  }, [cancelPending]);

  useEffect(() => {
    if (!task) {
      cancelPending();
      return;
    }
    setQuery(task.title);
    setKeptCount(task.completedCount ?? 0);
    setSelected(null);
    setCatalogChapters([]);
    setAlignment(null);
    setPreviewSnippet('');
    setVerifiedStartIndex(null);
    setError('');
    void inspectDownloadTaskProgress({ officialBookId: task.officialBookId, chapters: task.chapters })
      .then((info) => {
        let contiguous = 0;
        for (let index = 0; index < task.chapters.length; index += 1) {
          if (task.chapters[index].skipped) {
            contiguous += 1;
            continue;
          }
          if (!info.cachedIndices[index]) break;
          contiguous += 1;
        }
        setKeptCount(contiguous);
      })
      .catch(() => {});
    void runSearch(task.title, task.officialBookId);
    return () => cancelPending();
  }, [task, cancelPending, runSearch]);

  const selectCandidate = async (candidate: RemoteBook) => {
    if (!task) return;
    cancelPending();
    const controller = new AbortController();
    controllerRef.current = controller;
    setBusy(true);
    setError('');
    setSelected(candidate);
    setCatalogChapters([]);
    setAlignment(null);
    setPreviewSnippet('');
    setVerifiedStartIndex(null);
    try {
      const catalog = await getBookCatalog(candidate.id, controller.signal);
      if (controller.signal.aborted) return;
      if (!catalog.chapters.length) throw new Error('新书源目录为空');
      const aligned = alignSourceChapters({
        previousChapters: task.chapters,
        firstChapterNumber: task.firstChapterNumber,
        keptCount,
        candidateChapters: catalog.chapters,
      });
      setCatalogChapters(catalog.chapters);
      setAlignment(aligned);
      setRangeStart(String(aligned.startIndex + 1));
      setRangeEnd(String(aligned.endIndex + 1));
      setSelected({
        ...candidate,
        title: catalog.title || candidate.title,
        author: catalog.author || candidate.author,
        sourceName: catalog.sourceName || candidate.sourceName,
      });
      const startChapter = catalog.chapters[aligned.startIndex];
      if (!startChapter || startChapter.accessible === false) {
        throw new Error('接续起始章不可试读，请手动调整起始章');
      }
      const preview = await getReaderChapter(candidate.id, startChapter.id, startChapter.title, controller.signal);
      if (controller.signal.aborted) return;
      setVerifiedStartIndex(aligned.startIndex);
      setPreviewSnippet(`试读：${startChapter.title}（${preview.text.length} 字）\n${preview.text.slice(0, 120)}`);
    } catch (err) {
      if (!controller.signal.aborted) setError(`检查新来源失败：${message(err)}`);
    } finally {
      if (controllerRef.current === controller) {
        controllerRef.current = null;
        setBusy(false);
      }
    }
  };

  const parsedStart = Number(rangeStart);
  const parsedEnd = Number(rangeEnd);
  const rangeValid = Number.isInteger(parsedStart) && Number.isInteger(parsedEnd)
    && parsedStart >= 1 && parsedEnd >= parsedStart && parsedEnd <= catalogChapters.length;

  const handleConfirm = async () => {
    if (!task || !selected || !rangeValid || busy || submitting) return;
    const startIdx = parsedStart - 1;
    const endIdx = parsedEnd - 1;
    const remaining = catalogChapters.slice(startIdx, endIdx + 1);
    if (!remaining.length) return;
    if (remaining.some((chapter) => chapter.accessible === false)) {
      setError('接续范围包含需要登录或购买的章节，请调整范围或更换来源。');
      return;
    }
    setSubmitting(true);
    setError('');
    try {
      if (verifiedStartIndex !== startIdx) {
        const startChapter = catalogChapters[startIdx];
        const controller = new AbortController();
        controllerRef.current = controller;
        const preview = await getReaderChapter(selected.id, startChapter.id, startChapter.title, controller.signal);
        setVerifiedStartIndex(startIdx);
        setPreviewSnippet(`试读：${startChapter.title}（${preview.text.length} 字）\n${preview.text.slice(0, 120)}`);
      }
      const ok = await onConfirmSwitch(task, {
        newBookId: selected.id,
        newSourceName: selected.sourceName,
        keptCount,
        remainingChapters: remaining,
      });
      if (ok) onClose();
    } catch (err) {
      setError(`接续起始章试读失败：${message(err)}`);
    } finally {
      controllerRef.current = null;
      setSubmitting(false);
    }
  };

  return (
    <Modal visible={Boolean(task)} animationType="slide" onRequestClose={onClose}>
      <View style={styles.remoteRoot}>
        <View style={styles.remoteHeader}>
          {selected ? (
            <Pressable disabled={busy || submitting} style={styles.remoteBackButton} onPress={() => { cancelPending(); setSelected(null); setError(''); }}>
              <Text style={styles.remoteBackText}>‹ 重选</Text>
            </Pressable>
          ) : (
            <Pressable style={styles.remoteBackButton} onPress={onClose}>
              <Text style={styles.remoteBackText}>关闭</Text>
            </Pressable>
          )}
          <Text style={styles.remoteTitle} numberOfLines={1}>中途换源 · {task?.title ?? ''}</Text>
          <View style={{ width: 54 }} />
        </View>

        {!selected ? (
          <>
            <View style={styles.searchIntro}>
              <Text style={styles.searchIntroCaption}>
                保留原源前 {keptCount} 章，选择新来源后可核对并调整接续章节范围。
              </Text>
            </View>
            <View style={styles.searchRow}>
              <TextInput
                value={query}
                onChangeText={setQuery}
                accessibilityLabel="换源搜索书名"
                onSubmitEditing={() => task && void runSearch(query, task.officialBookId)}
                placeholder="输入书名或作者搜索其他来源"
                returnKeyType="search"
                style={styles.searchInput}
                placeholderTextColor="#b4a79a"
              />
              <Pressable
                style={({ pressed }) => [styles.searchButton, pressed && styles.pressed]}
                disabled={busy}
                onPress={() => task && void runSearch(query, task.officialBookId)}
              >
                <Text style={styles.searchButtonText}>搜索</Text>
              </Pressable>
            </View>
            {statuses.length ? (
              <Text style={[styles.searchIntroCaption, { paddingHorizontal: 19, marginTop: 8 }]}>
                已查询 {statuses.filter((s) => s.state === 'success' || s.state === 'failed').length}/{statuses.length} 个来源
              </Text>
            ) : null}
            {error ? <Text style={[styles.error, { marginHorizontal: 17 }]}>{error}</Text> : null}
            {busy ? <ActivityIndicator color="#b64c3d" style={{ marginTop: 12 }} /> : null}
            <FlatList
              style={styles.flexList}
              data={candidates}
              keyExtractor={(item) => item.id}
              contentContainerStyle={styles.remoteList}
              renderItem={({ item }) => (
                <Pressable
                  style={({ pressed }) => [styles.remoteBookRow, pressed && styles.pressed]}
                  onPress={() => void selectCandidate(item)}
                >
                  <View style={styles.remoteCover}><Text style={styles.remoteCoverText}>{item.title.slice(0, 1)}</Text></View>
                  <View style={styles.remoteBookInfo}>
                    <Text style={styles.bookTitle} numberOfLines={2}>{item.title}</Text>
                    <Text style={styles.remoteAuthor}>{item.author || '作者未知'} · {item.sourceName || '小说来源'}</Text>
                  </View>
                  <Text style={styles.remoteRowArrow}>›</Text>
                </Pressable>
              )}
            />
          </>
        ) : (
          <ScrollView contentContainerStyle={styles.remoteList}>
            <View style={styles.webPreview}>
              <Text style={styles.downloadTaskTitle}>{selected.sourceName || '新来源'} · {selected.title}</Text>
              <Text style={styles.downloadTaskCaption}>
                原源保留：{keptCount} 章（{task?.sourceName || '原来源'}）
              </Text>
              <Text style={styles.downloadTaskCaption}>
                新源目录：共 {catalogChapters.length} 章
                {alignment ? ` · ${confidenceLabel(alignment.confidence)}` : ''}
              </Text>
              {alignment?.anchorTitle ? (
                <Text style={styles.downloadTaskCaption}>衔接锚点：{alignment.anchorTitle}</Text>
              ) : null}
              {alignment?.warning ? (
                <Text style={[styles.error, { marginTop: 8 }]}>{alignment.warning}</Text>
              ) : null}
            </View>
            {catalogChapters.length > 0 ? (
              <>
                <ChapterRangeSelector
                  chapterCount={catalogChapters.length}
                  start={rangeStart}
                  end={rangeEnd}
                  valid={rangeValid}
                  editable={!busy && !submitting}
                  onChangeStart={setRangeStart}
                  onChangeEnd={setRangeEnd}
                />
                {rangeValid ? (
                  <View style={styles.webPreview}>
                    <Text style={styles.downloadTaskCaption}>
                      接续起始章：{catalogChapters[parsedStart - 1]?.title}
                    </Text>
                    <Text style={styles.downloadTaskCaption}>
                      将接续下载：{parsedEnd - parsedStart + 1} 章
                    </Text>
                  </View>
                ) : null}
              </>
            ) : null}
            {previewSnippet ? (
              <View style={styles.webPreview}>
                <Text style={styles.downloadTaskCaption} numberOfLines={5}>{previewSnippet}</Text>
              </View>
            ) : null}
            {error ? <Text style={styles.error}>{error}</Text> : null}
            {busy || submitting ? <ActivityIndicator color="#b64c3d" style={{ marginTop: 12 }} /> : null}
            <Pressable
              style={({ pressed }) => [
                styles.downloadBookButton,
                pressed && styles.pressed,
                (busy || submitting || !rangeValid) && styles.downloadBookButtonDisabled,
              ]}
              disabled={busy || submitting || !rangeValid}
              onPress={() => void handleConfirm()}
            >
              <Text style={styles.downloadBookButtonText}>
                {submitting ? '正在校验并换源…' : busy ? '正在核对目录和试读…' : `确认换源并接续 ${rangeValid ? parsedEnd - parsedStart + 1 : 0} 章`}
              </Text>
            </Pressable>
          </ScrollView>
        )}
      </View>
    </Modal>
  );
}

function confidenceLabel(confidence: ChapterAlignmentResult['confidence']): string {
  if (confidence === 'title-exact') return '章名精确匹配';
  if (confidence === 'title-after-anchor') return '已按上一章锚点衔接';
  return '按章号/顺序估算';
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
