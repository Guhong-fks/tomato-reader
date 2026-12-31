/**
 * Computes tap-mode vertical page step aligned to lineHeight with at least one
 * line of overlap so text is not clipped across page turns.
 */
export function computeTapPageStep(viewportHeight: number, lineHeight: number): number {
  const safeLine = Math.max(16, Math.round(lineHeight));
  const safeViewport = Math.max(viewportHeight, 240);
  const aligned = Math.floor((safeViewport - safeLine) / safeLine) * safeLine;
  return Math.max(safeLine * 3, aligned);
}

/**
 * Maps a horizontal touch position on the chapter slider track to a chapter index.
 */
export function computeSliderChapterIndex(x: number, width: number, totalChapters: number): number {
  if (totalChapters <= 1 || width <= 0) return 0;
  const ratio = Math.max(0, Math.min(1, x / width));
  return Math.round(ratio * (totalChapters - 1));
}

/**
 * Formats book-level chapter progress percentage for the immersive footer.
 */
export function formatImmersiveProgress(chapterIndex: number, totalChapters: number): string {
  const total = Math.max(1, totalChapters);
  const current = Math.max(1, Math.min(total, chapterIndex + 1));
  const percent = ((current / total) * 100).toFixed(1);
  return `${current}/${total} · ${percent}%`;
}
