import type { ParagraphSpacingPreset, ReaderPreferences, ReaderThemeId } from './libraryRepository';

export type ReaderThemePalette = {
  id: ReaderThemeId;
  label: string;
  swatch: string;
  isDark: boolean;
  background: string;
  surface: string;
  text: string;
  title: string;
  muted: string;
  border: string;
  control: string;
  controlText: string;
  badgeBackground: string;
  badgeText: string;
  accent: string;
};

export const READER_THEMES: Record<ReaderThemeId, ReaderThemePalette> = {
  paper: {
    id: 'paper',
    label: '米白纸张',
    swatch: '#f8f5ef',
    isDark: false,
    background: '#f8f5ef',
    surface: '#fffdf9',
    text: '#51443a',
    title: '#382b24',
    muted: '#a09183',
    border: '#ede5db',
    control: '#efe6dc',
    controlText: '#7c5c49',
    badgeBackground: 'rgba(255,253,249,0.78)',
    badgeText: '#795b49',
    accent: '#ae4537',
  },
  sepia: {
    id: 'sepia',
    label: '暖黄羊皮纸',
    swatch: '#f3ead6',
    isDark: false,
    background: '#f3ead6',
    surface: '#fbf4e4',
    text: '#4a3b2c',
    title: '#332518',
    muted: '#8f795e',
    border: '#e4d6bb',
    control: '#e9dcc2',
    controlText: '#6d563c',
    badgeBackground: 'rgba(251,244,228,0.82)',
    badgeText: '#6d563c',
    accent: '#a15035',
  },
  green: {
    id: 'green',
    label: '护眼豆沙绿',
    swatch: '#e3efe4',
    isDark: false,
    background: '#e3efe4',
    surface: '#eef6ef',
    text: '#2f4534',
    title: '#1f3324',
    muted: '#648069',
    border: '#cee0d0',
    control: '#d4e6d6',
    controlText: '#45624b',
    badgeBackground: 'rgba(238,246,239,0.82)',
    badgeText: '#45624b',
    accent: '#3e7a52',
  },
  dark: {
    id: 'dark',
    label: '夜间深色',
    swatch: '#211f1c',
    isDark: true,
    background: '#171614',
    surface: '#211f1c',
    text: '#ded5c9',
    title: '#e8e0d6',
    muted: '#94897e',
    border: '#38332e',
    control: '#39342f',
    controlText: '#c7b7a6',
    badgeBackground: 'rgba(33,31,28,0.82)',
    badgeText: '#c7b7a6',
    accent: '#bd5948',
  },
};

export const READER_THEME_LIST: readonly ReaderThemePalette[] = [
  READER_THEMES.paper,
  READER_THEMES.sepia,
  READER_THEMES.green,
  READER_THEMES.dark,
];

export const HORIZONTAL_PADDING_OPTIONS = [
  { value: 16, label: '窄边距' },
  { value: 22, label: '标准' },
  { value: 28, label: '宽边距' },
] as const;

export const PARAGRAPH_SPACING_OPTIONS: ReadonlyArray<{ value: ParagraphSpacingPreset; label: string; multiplier: number }> = [
  { value: 'compact', label: '紧凑', multiplier: 0.55 },
  { value: 'standard', label: '标准', multiplier: 1.0 },
  { value: 'loose', label: '宽松', multiplier: 1.45 },
];

export function resolveReaderThemeId(preferences: Pick<ReaderPreferences, 'darkMode' | 'theme'>): ReaderThemeId {
  if (preferences.theme && preferences.theme in READER_THEMES) {
    return preferences.theme;
  }
  return preferences.darkMode ? 'dark' : 'paper';
}

export function resolveReaderTheme(preferences: Pick<ReaderPreferences, 'darkMode' | 'theme'>): ReaderThemePalette {
  return READER_THEMES[resolveReaderThemeId(preferences)];
}

export function resolveHorizontalPadding(preferences: Pick<ReaderPreferences, 'horizontalPadding'>): number {
  const value = preferences.horizontalPadding;
  return typeof value === 'number' && Number.isFinite(value) && value >= 12 && value <= 40 ? value : 22;
}

export function resolveParagraphSpacingMultiplier(preferences: Pick<ReaderPreferences, 'paragraphSpacing'>): number {
  const preset = preferences.paragraphSpacing ?? 'standard';
  return PARAGRAPH_SPACING_OPTIONS.find((item) => item.value === preset)?.multiplier ?? 1.0;
}
