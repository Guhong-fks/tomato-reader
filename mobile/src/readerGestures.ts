export type ReaderTouchAction = 'previous' | 'next' | 'toggle-menu' | 'none';

export type ReaderTouchGesture = {
  start: { x: number; y: number; startedAt: number };
  end: { x: number; y: number; endedAt: number };
  width: number;
  allowSwipe: boolean;
  allowEdgeTap: boolean;
};

export function classifyReaderTouch({ start, end, width, allowSwipe, allowEdgeTap = true }: ReaderTouchGesture): ReaderTouchAction {
  if (!Number.isFinite(width) || width <= 0 || start.x < 0 || start.x > width) return 'none';

  const deltaX = end.x - start.x;
  const deltaY = end.y - start.y;
  const duration = end.endedAt - start.startedAt;
  if (allowSwipe && Math.abs(deltaX) >= 44 && Math.abs(deltaX) > Math.abs(deltaY) * 1.2) {
    return deltaX < 0 ? 'next' : 'previous';
  }
  if (duration < 0 || duration > 350 || Math.abs(deltaX) > 18 || Math.abs(deltaY) > 18) return 'none';

  const edge = width * 0.34;
  if (allowEdgeTap && start.x <= edge) return 'previous';
  if (allowEdgeTap && start.x >= width - edge) return 'next';
  return 'toggle-menu';
}
