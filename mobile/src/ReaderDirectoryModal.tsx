import React from 'react';
import { FlatList, Modal, Pressable, Text, View } from 'react-native';

import type { BookReaderSession } from './bookReader';
import { styles } from './appStyles';

type ReaderDirectoryModalProps = {
  visible: boolean;
  bookTitle: string;
  chapters: BookReaderSession['chapters'];
  chapterIndex: number;
  chapterBusy: boolean;
  darkMode: boolean;
  onClose(): void;
  onSelectChapter(index: number): void;
};

export default function ReaderDirectoryModal({
  visible,
  bookTitle,
  chapters,
  chapterIndex,
  chapterBusy,
  darkMode,
  onClose,
  onSelectChapter,
}: ReaderDirectoryModalProps) {
  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose}>
      <View style={styles.modalBackdrop}>
        <View style={[styles.modalCard, darkMode && styles.modalCardDark]}>
          <View style={[styles.modalHeader, darkMode && styles.modalHeaderDark]}>
            <View>
              <Text style={[styles.modalTitle, darkMode && styles.textDarkPrimary]}>章节目录</Text>
              <Text style={[styles.modalCaption, darkMode && styles.textDarkMuted]}>{bookTitle}</Text>
            </View>
            <Pressable style={[styles.closeButton, darkMode && styles.readerControlDark]} onPress={onClose}>
              <Text style={[styles.closeButtonText, darkMode && styles.textDarkSecondary]}>关闭</Text>
            </Pressable>
          </View>
          <FlatList
            style={styles.flexList}
            data={chapters}
            keyExtractor={(_, index) => String(index)}
            showsVerticalScrollIndicator={false}
            renderItem={({ item, index }) => (
              <Pressable style={[styles.chapterRow, darkMode && styles.chapterRowDark]} onPress={() => onSelectChapter(index)} disabled={chapterBusy}>
                <Text style={[styles.directoryIndex, darkMode && styles.textDarkMuted, index === chapterIndex && styles.selected]}>{String(index + 1).padStart(2, '0')}</Text>
                <Text style={[styles.chapterRowTitle, darkMode && styles.textDarkSecondary, index === chapterIndex && styles.selected]} numberOfLines={1}>{item.title}</Text>
                {index === chapterIndex ? <Text style={styles.readingTag}>正在读</Text> : <Text style={styles.chapterRowArrow}>›</Text>}
              </Pressable>
            )}
          />
        </View>
      </View>
    </Modal>
  );
}
