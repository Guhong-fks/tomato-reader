import React from 'react';
import { Text, TextInput, View } from 'react-native';

import { styles } from './appStyles';

type ChapterRangeSelectorProps = {
  chapterCount: number;
  start: string;
  end: string;
  valid: boolean;
  editable: boolean;
  onChangeStart(value: string): void;
  onChangeEnd(value: string): void;
};

export default function ChapterRangeSelector({
  chapterCount,
  start,
  end,
  valid,
  editable,
  onChangeStart,
  onChangeEnd,
}: ChapterRangeSelectorProps) {
  return (
    <View style={styles.chapterRangeSection}>
      <Text style={styles.chapterRangeLabel}>下载章节范围（首尾包含）</Text>
      <View style={styles.chapterRangeRow}>
        <TextInput
          accessibilityLabel="起始章节"
          value={start}
          onChangeText={(value) => onChangeStart(value.replace(/\D/g, ''))}
          keyboardType="number-pad"
          editable={editable}
          placeholder="起始章"
          placeholderTextColor="#b4a79a"
          style={styles.chapterRangeInput}
        />
        <Text style={styles.chapterRangeDash}>至</Text>
        <TextInput
          accessibilityLabel="结束章节"
          value={end}
          onChangeText={(value) => onChangeEnd(value.replace(/\D/g, ''))}
          keyboardType="number-pad"
          editable={editable}
          placeholder="结束章"
          placeholderTextColor="#b4a79a"
          style={styles.chapterRangeInput}
        />
        <Text style={styles.chapterRangeTotal}>/ {chapterCount} 章</Text>
      </View>
      {chapterCount > 0 && !valid ? (
        <Text style={styles.rangeHint}>范围需在 1–{chapterCount} 章内，且起始章不能大于结束章。</Text>
      ) : null}
    </View>
  );
}
