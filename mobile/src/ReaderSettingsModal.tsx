import React from 'react';
import { Modal, Pressable, ScrollView, Text, View } from 'react-native';

import type { ReaderPreferences } from './libraryRepository';
import {
  HORIZONTAL_PADDING_OPTIONS,
  PARAGRAPH_SPACING_OPTIONS,
  READER_THEME_LIST,
  resolveHorizontalPadding,
  resolveParagraphSpacingMultiplier,
  resolveReaderTheme,
  resolveReaderThemeId,
} from './readerTheme';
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
  const { fontSize, lineSpacing, pageTurnMode } = preferences;
  const keepAwake = preferences.keepAwake ?? true;
  const customBrightness = preferences.customBrightness ?? null;
  const themeId = resolveReaderThemeId(preferences);
  const theme = resolveReaderTheme(preferences);
  const darkMode = theme.isDark;
  const horizontalPadding = resolveHorizontalPadding(preferences);
  const paragraphSpacing = preferences.paragraphSpacing ?? 'standard';
  const paragraphGap = Math.round(fontSize * lineSpacing * resolveParagraphSpacingMultiplier(preferences));

  const adjustFontSize = (delta: number) => {
    onChangePreferences({ fontSize: Math.max(14, Math.min(30, fontSize + delta)) });
  };

  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose}>
      <View style={styles.modalBackdrop}>
        <View style={[styles.settingsCard, { backgroundColor: theme.surface }]}>
          <View style={[styles.modalHeader, { borderBottomColor: theme.border }]}>
            <View>
              <Text style={[styles.modalTitle, { color: theme.title }]}>阅读设置</Text>
              <Text style={[styles.modalCaption, { color: theme.muted }]}>按你的习惯调整阅读体验</Text>
            </View>
            <Pressable style={[styles.closeButton, { backgroundColor: theme.control }]} onPress={onClose}>
              <Text style={[styles.closeButtonText, { color: theme.controlText }]}>完成</Text>
            </Pressable>
          </View>
          <ScrollView
            style={styles.settingsScroll}
            contentContainerStyle={styles.settingsScrollContent}
            showsVerticalScrollIndicator={false}
          >
            <View
              style={[
                styles.previewCard,
                {
                  backgroundColor: theme.background,
                  borderWidth: 1,
                  borderColor: theme.border,
                  paddingHorizontal: horizontalPadding,
                },
              ]}
            >
              <Text style={[styles.previewEyebrow, { color: theme.muted }]}>阅读预览</Text>
              <Text
                testID="reader-settings-preview-text"
                style={[styles.previewText, {
                  color: theme.text,
                  fontSize,
                  lineHeight: Math.round(fontSize * lineSpacing),
                  marginBottom: Math.round(paragraphGap * 0.6),
                }]}
              >
                好的故事值得慢慢读。你可以在这里调整文字大小和行间距。
              </Text>
              <Text
                style={[styles.previewText, {
                  color: theme.text,
                  fontSize,
                  lineHeight: Math.round(fontSize * lineSpacing),
                }]}
              >
                支持多套护眼配色、页边距与段间距。
              </Text>
            </View>

            <View style={styles.settingSection}>
              <View style={styles.settingSectionHeading}>
                <Text style={[styles.settingTitle, { color: theme.title }]}>阅读主题</Text>
                <Text style={[styles.settingValue, { color: theme.muted }]}>{theme.label}</Text>
              </View>
              <View style={styles.themePaletteRow}>
                {READER_THEME_LIST.map((option) => {
                  const selected = option.id === themeId;
                  return (
                    <Pressable
                      key={option.id}
                      accessibilityRole="button"
                      accessibilityLabel={`主题 ${option.label}`}
                      accessibilityState={{ selected }}
                      style={[
                        styles.themePaletteOption,
                        { backgroundColor: option.swatch, borderColor: selected ? theme.accent : option.border },
                        selected && styles.themePaletteOptionSelected,
                      ]}
                      onPress={() => onChangePreferences({ theme: option.id, darkMode: option.isDark })}
                    >
                      <Text style={[styles.themePaletteLabel, { color: option.title }]} numberOfLines={1}>
                        {option.label.slice(0, 2)}
                      </Text>
                    </Pressable>
                  );
                })}
              </View>
            </View>

            <View style={[styles.settingRow, { borderBottomColor: theme.border }]}>
              <View style={styles.settingCopy}>
                <Text style={[styles.settingTitle, { color: theme.title }]}>深色模式</Text>
                <Text style={[styles.settingCaption, { color: theme.muted }]}>夜间阅读时减少屏幕亮度感</Text>
              </View>
              <Pressable
                accessibilityRole="switch"
                accessibilityState={{ checked: darkMode }}
                accessibilityLabel="深色模式"
                style={[styles.themeSwitch, darkMode && styles.themeSwitchOn]}
                onPress={() => onChangePreferences({ darkMode: !darkMode, theme: darkMode ? 'paper' : 'dark' })}
              >
                <View style={[styles.themeSwitchThumb, darkMode && styles.themeSwitchThumbOn]} />
              </Pressable>
            </View>

            <View style={styles.settingSection}>
              <View style={styles.settingSectionHeading}>
                <Text style={[styles.settingTitle, { color: theme.title }]}>字号</Text>
                <Text style={[styles.settingValue, { color: theme.muted }]}>{fontSize}</Text>
              </View>
              <View style={styles.fontAdjustRow}>
                <Pressable accessibilityLabel="减小字号" style={[styles.adjustButton, { backgroundColor: theme.control }]} onPress={() => adjustFontSize(-1)}>
                  <Text style={[styles.adjustButtonSmall, { color: theme.controlText }]}>A−</Text>
                </Pressable>
                <View style={[styles.adjustTrack, darkMode && styles.adjustTrackDark]}>
                  <View style={[styles.adjustTrackFill, { width: `${((fontSize - 14) / 16) * 100}%`, backgroundColor: theme.accent }]} />
                </View>
                <Pressable accessibilityLabel="增大字号" style={[styles.adjustButton, { backgroundColor: theme.control }]} onPress={() => adjustFontSize(1)}>
                  <Text style={[styles.adjustButtonLarge, { color: theme.controlText }]}>A＋</Text>
                </Pressable>
              </View>
            </View>

            <View style={styles.settingSection}>
              <View style={styles.settingSectionHeading}>
                <Text style={[styles.settingTitle, { color: theme.title }]}>行间距</Text>
                <Text style={[styles.settingValue, { color: theme.muted }]}>{lineSpacing.toFixed(1)}</Text>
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
                <Text style={[styles.settingTitle, { color: theme.title }]}>页边距</Text>
                <Text style={[styles.settingValue, { color: theme.muted }]}>{horizontalPadding}px</Text>
              </View>
              <View style={styles.spacingOptions}>
                {HORIZONTAL_PADDING_OPTIONS.map((option) => {
                  const selected = horizontalPadding === option.value;
                  return (
                    <Pressable
                      key={option.value}
                      accessibilityRole="button"
                      accessibilityLabel={`页边距 ${option.label}`}
                      style={[styles.spacingOption, darkMode && styles.readerControlDark, selected && styles.spacingOptionSelected, selected && darkMode && styles.spacingOptionSelectedDark]}
                      onPress={() => onChangePreferences({ horizontalPadding: option.value })}
                    >
                      <Text style={[styles.spacingOptionTitle, darkMode && styles.textDarkSecondary, selected && styles.spacingOptionTitleSelected]}>{option.label}</Text>
                      <Text style={[styles.spacingOptionValue, darkMode && styles.textDarkMuted, selected && styles.spacingOptionTitleSelected]}>{option.value}</Text>
                    </Pressable>
                  );
                })}
              </View>
            </View>

            <View style={styles.settingSection}>
              <View style={styles.settingSectionHeading}>
                <Text style={[styles.settingTitle, { color: theme.title }]}>段间距</Text>
                <Text style={[styles.settingValue, { color: theme.muted }]}>
                  {PARAGRAPH_SPACING_OPTIONS.find((item) => item.value === paragraphSpacing)?.label ?? '标准'}
                </Text>
              </View>
              <View style={styles.spacingOptions}>
                {PARAGRAPH_SPACING_OPTIONS.map((option) => {
                  const selected = paragraphSpacing === option.value;
                  return (
                    <Pressable
                      key={option.value}
                      accessibilityRole="button"
                      accessibilityLabel={`段间距 ${option.label}`}
                      style={[styles.spacingOption, darkMode && styles.readerControlDark, selected && styles.spacingOptionSelected, selected && darkMode && styles.spacingOptionSelectedDark]}
                      onPress={() => onChangePreferences({ paragraphSpacing: option.value })}
                    >
                      <Text style={[styles.spacingOptionTitle, darkMode && styles.textDarkSecondary, selected && styles.spacingOptionTitleSelected]}>{option.label}</Text>
                    </Pressable>
                  );
                })}
              </View>
            </View>

            <View style={[styles.settingRow, { borderBottomColor: theme.border }]}>
              <View style={styles.settingCopy}>
                <Text style={[styles.settingTitle, { color: theme.title }]}>阅读时屏幕常亮</Text>
                <Text style={[styles.settingCaption, { color: theme.muted }]}>防止长篇阅读过程中自动熄屏，退出阅读自动恢复</Text>
              </View>
              <Pressable
                accessibilityRole="switch"
                accessibilityState={{ checked: keepAwake }}
                accessibilityLabel="阅读时屏幕常亮"
                style={[styles.themeSwitch, keepAwake && styles.themeSwitchOn]}
                onPress={() => onChangePreferences({ keepAwake: !keepAwake })}
              >
                <View style={[styles.themeSwitchThumb, keepAwake && styles.themeSwitchThumbOn]} />
              </Pressable>
            </View>

            <View style={styles.settingSection}>
              <View style={styles.settingSectionHeading}>
                <Text style={[styles.settingTitle, { color: theme.title }]}>阅读亮度</Text>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={customBrightness === null ? '开启自定义亮度' : '切换为跟随系统亮度'}
                  style={[styles.closeButton, { backgroundColor: theme.control, paddingVertical: 4, paddingHorizontal: 10 }]}
                  onPress={() => onChangePreferences({ customBrightness: customBrightness === null ? 0.5 : null })}
                >
                  <Text style={[styles.closeButtonText, { color: theme.controlText }]}>
                    {customBrightness === null ? '跟随系统（点击自定义）' : `${Math.round(customBrightness * 100)}% · 恢复系统`}
                  </Text>
                </Pressable>
              </View>
              {customBrightness !== null ? (
                <View style={styles.fontAdjustRow}>
                  <Pressable
                    accessibilityLabel="降低阅读亮度"
                    style={[styles.adjustButton, { backgroundColor: theme.control }]}
                    onPress={() => onChangePreferences({ customBrightness: Math.max(0.1, Number((customBrightness - 0.1).toFixed(2))) })}
                  >
                    <Text style={[styles.adjustButtonSmall, { color: theme.controlText }]}>☀−</Text>
                  </Pressable>
                  <View style={[styles.adjustTrack, darkMode && styles.adjustTrackDark]}>
                    <View style={[styles.adjustTrackFill, { width: `${Math.round(customBrightness * 100)}%`, backgroundColor: theme.accent }]} />
                  </View>
                  <Pressable
                    accessibilityLabel="提高阅读亮度"
                    style={[styles.adjustButton, { backgroundColor: theme.control }]}
                    onPress={() => onChangePreferences({ customBrightness: Math.min(1, Number((customBrightness + 0.1).toFixed(2))) })}
                  >
                    <Text style={[styles.adjustButtonLarge, { color: theme.controlText }]}>☀＋</Text>
                  </Pressable>
                </View>
              ) : null}
            </View>

            <View style={styles.settingSection}>
              <View style={styles.settingSectionHeading}>
                <Text style={[styles.settingTitle, { color: theme.title }]}>翻页方式</Text>
                <Text style={[styles.settingValue, { color: theme.muted }]}>{pageTurnMode === 'scroll' ? '滚动' : '点击翻页'}</Text>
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
            <Text style={[styles.settingsFootnote, { color: theme.muted }]}>设置会自动保存，并在下次阅读时继续使用</Text>
          </ScrollView>
        </View>
      </View>
    </Modal>
  );
}
