import React from 'react';
import { Modal, Pressable, Text, View } from 'react-native';

import type { ReaderPreferences } from './libraryRepository';
import { styles } from './appStyles';

type ReaderSettingsModalProps = {
  visible: boolean;
  preferences: ReaderPreferences;
  onClose(): void;
  onChangePreferences(patch: Partial<ReaderPreferences>): void;
};

export default function ReaderSettingsModal({
  visible,
  preferences,
  onClose,
  onChangePreferences,
}: ReaderSettingsModalProps) {
  const { darkMode, fontSize, lineSpacing, pageTurnMode } = preferences;
  const adjustFontSize = (delta: number) => {
    onChangePreferences({ fontSize: Math.max(14, Math.min(30, fontSize + delta)) });
  };

  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose}>
      <View style={styles.modalBackdrop}>
        <View style={[styles.settingsCard, darkMode && styles.modalCardDark]}>
          <View style={[styles.modalHeader, darkMode && styles.modalHeaderDark]}>
            <View>
              <Text style={[styles.modalTitle, darkMode && styles.textDarkPrimary]}>阅读设置</Text>
              <Text style={[styles.modalCaption, darkMode && styles.textDarkMuted]}>按你的习惯调整阅读体验</Text>
            </View>
            <Pressable style={[styles.closeButton, darkMode && styles.readerControlDark]} onPress={onClose}>
              <Text style={[styles.closeButtonText, darkMode && styles.textDarkSecondary]}>完成</Text>
            </Pressable>
          </View>
          <View style={[styles.previewCard, darkMode && styles.previewCardDark]}>
            <Text style={[styles.previewEyebrow, darkMode && styles.textDarkMuted]}>阅读预览</Text>
            <Text style={[styles.previewText, darkMode && styles.chapterBodyDark, {
              fontSize: Math.min(fontSize, 20),
              lineHeight: Math.round(Math.min(fontSize, 20) * lineSpacing),
            }]}>好的故事值得慢慢读。你可以在这里调整文字大小和行间距。</Text>
          </View>
          <View style={[styles.settingRow, darkMode && styles.settingRowDark]}>
            <View style={styles.settingCopy}>
              <Text style={[styles.settingTitle, darkMode && styles.textDarkPrimary]}>深色模式</Text>
              <Text style={[styles.settingCaption, darkMode && styles.textDarkMuted]}>夜间阅读时减少屏幕亮度感</Text>
            </View>
            <Pressable
              accessibilityRole="switch"
              accessibilityState={{ checked: darkMode }}
              accessibilityLabel="深色模式"
              style={[styles.themeSwitch, darkMode && styles.themeSwitchOn]}
              onPress={() => onChangePreferences({ darkMode: !darkMode })}
            >
              <View style={[styles.themeSwitchThumb, darkMode && styles.themeSwitchThumbOn]} />
            </Pressable>
          </View>
          <View style={styles.settingSection}>
            <View style={styles.settingSectionHeading}>
              <Text style={[styles.settingTitle, darkMode && styles.textDarkPrimary]}>字号</Text>
              <Text style={[styles.settingValue, darkMode && styles.textDarkMuted]}>{fontSize}</Text>
            </View>
            <View style={styles.fontAdjustRow}>
              <Pressable accessibilityLabel="减小字号" style={[styles.adjustButton, darkMode && styles.readerControlDark]} onPress={() => adjustFontSize(-1)}>
                <Text style={[styles.adjustButtonSmall, darkMode && styles.textDarkSecondary]}>A−</Text>
              </Pressable>
              <View style={[styles.adjustTrack, darkMode && styles.adjustTrackDark]}>
                <View style={[styles.adjustTrackFill, { width: `${((fontSize - 14) / 16) * 100}%` }]} />
              </View>
              <Pressable accessibilityLabel="增大字号" style={[styles.adjustButton, darkMode && styles.readerControlDark]} onPress={() => adjustFontSize(1)}>
                <Text style={[styles.adjustButtonLarge, darkMode && styles.textDarkSecondary]}>A＋</Text>
              </Pressable>
            </View>
          </View>
          <View style={styles.settingSection}>
            <View style={styles.settingSectionHeading}>
              <Text style={[styles.settingTitle, darkMode && styles.textDarkPrimary]}>行间距</Text>
              <Text style={[styles.settingValue, darkMode && styles.textDarkMuted]}>{lineSpacing.toFixed(1)}</Text>
            </View>
            <View style={styles.spacingOptions}>
              {([{ value: 1.7, label: '紧凑' }, { value: 1.9, label: '标准' }, { value: 2.1, label: '宽松' }] as const).map((option) => {
                const selected = lineSpacing === option.value;
                return (
                  <Pressable key={option.value} style={[styles.spacingOption, darkMode && styles.readerControlDark, selected && styles.spacingOptionSelected, selected && darkMode && styles.spacingOptionSelectedDark]} onPress={() => onChangePreferences({ lineSpacing: option.value })}>
                    <Text style={[styles.spacingOptionTitle, darkMode && styles.textDarkSecondary, selected && styles.spacingOptionTitleSelected]}>{option.label}</Text>
                    <Text style={[styles.spacingOptionValue, darkMode && styles.textDarkMuted, selected && styles.spacingOptionTitleSelected]}>{option.value.toFixed(1)}</Text>
                  </Pressable>
                );
              })}
            </View>
          </View>
          <View style={styles.settingSection}>
            <View style={styles.settingSectionHeading}>
              <Text style={[styles.settingTitle, darkMode && styles.textDarkPrimary]}>翻页方式</Text>
              <Text style={[styles.settingValue, darkMode && styles.textDarkMuted]}>{pageTurnMode === 'scroll' ? '滚动' : '点击翻页'}</Text>
            </View>
            <View style={styles.spacingOptions}>
              {([{ value: 'scroll', label: '滚动阅读', caption: '上下滑动' }, { value: 'tap', label: '左右翻页', caption: '左右滑动或点边缘' }] as const).map((option) => {
                const selected = pageTurnMode === option.value;
                return (
                  <Pressable key={option.value} style={[styles.pageModeOption, darkMode && styles.readerControlDark, selected && styles.spacingOptionSelected, selected && darkMode && styles.spacingOptionSelectedDark]} onPress={() => onChangePreferences({ pageTurnMode: option.value })}>
                    <Text style={[styles.spacingOptionTitle, darkMode && styles.textDarkSecondary, selected && styles.spacingOptionTitleSelected]}>{option.label}</Text>
                    <Text style={[styles.spacingOptionValue, darkMode && styles.textDarkMuted, selected && styles.spacingOptionTitleSelected]}>{option.caption}</Text>
                  </Pressable>
                );
              })}
            </View>
          </View>
          <Text style={[styles.settingsFootnote, darkMode && styles.textDarkMuted]}>设置会自动保存，并在下次阅读时继续使用</Text>
        </View>
      </View>
    </Modal>
  );
}
