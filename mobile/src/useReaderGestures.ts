import { useCallback, useRef, type MutableRefObject } from 'react';

import { classifyReaderTouch } from './readerGestures';

type ReaderTouchEvent = { nativeEvent: { pageX: number; pageY: number } };
type ReaderGestureOptions = {
  allowSwipe: boolean;
  allowEdgeTap: boolean;
  closingRef: MutableRefObject<boolean>;
  getViewportWidth(): number;
  onTurnPage(direction: 'previous' | 'next'): void;
  onToggleMenu(): void;
};

export function useReaderGestures({
  allowSwipe,
  allowEdgeTap,
  closingRef,
  getViewportWidth,
  onTurnPage,
  onToggleMenu,
}: ReaderGestureOptions) {
  const touchStart = useRef<{ pageX: number; pageY: number; startedAt: number } | null>(null);

  const onPageTouchStart = useCallback((event: ReaderTouchEvent) => {
    if (closingRef.current) return;
    touchStart.current = {
      pageX: event.nativeEvent.pageX,
      pageY: event.nativeEvent.pageY,
      startedAt: Date.now(),
    };
  }, [closingRef]);

  const onPageTouchEnd = useCallback((event: ReaderTouchEvent) => {
    const start = touchStart.current;
    touchStart.current = null;
    if (!start || closingRef.current) return;
    const action = classifyReaderTouch({
      start: { x: start.pageX, y: start.pageY, startedAt: start.startedAt },
      end: { x: event.nativeEvent.pageX, y: event.nativeEvent.pageY, endedAt: Date.now() },
      width: getViewportWidth(),
      allowSwipe,
      allowEdgeTap,
    });
    if (action === 'previous' || action === 'next') onTurnPage(action);
    else if (action === 'toggle-menu') onToggleMenu();
  }, [allowEdgeTap, allowSwipe, closingRef, getViewportWidth, onToggleMenu, onTurnPage]);

  const onPageTouchCancel = useCallback(() => {
    touchStart.current = null;
  }, []);

  return { onPageTouchStart, onPageTouchEnd, onPageTouchCancel };
}
