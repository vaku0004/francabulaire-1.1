import { RefObject, useEffect, useRef } from 'react';

interface Options {
  enabled: boolean;
  /** Next card allowed (the current one is answered) */
  canNext: boolean;
  canPrevious: boolean;
  next: () => void;
  previous: () => void;
}

const GAP = 180;       // ms of silence that ends a wheel gesture
const THRESHOLD = 30;  // px of travel before a gesture counts (ignores a resting finger)
const HEADER = 80;     // height of the sticky header

/**
 * Turn cards with the wheel (vertical) or a finger (horizontal swipe) while over the card.
 * One gesture turns one card, however long a trackpad keeps coasting. A gesture belongs either to the
 * page or to the card, decided at its first event: while the card's end (its `data-card-end` button) is
 * still off screen, the page scrolls as usual, so a card is never turned before it could be read.
 */
export function useCardGestures(ref: RefObject<HTMLElement | null>, options: Options) {
  const latest = useRef(options);
  latest.current = options;

  useEffect(() => {
    const el = ref.current;
    if (!el) return;

    let lastTime = 0, lastSize = 0, travel = 0, firedAt = 0;
    let owner: 'page' | 'card' | null = null;

    const onWheel = (e: WheelEvent) => {
      const o = latest.current;
      if (!o.enabled || e.ctrlKey || Math.abs(e.deltaX) > Math.abs(e.deltaY) || !e.deltaY) return;
      const now = performance.now();
      const dy = e.deltaMode === 1 ? e.deltaY * 16 : e.deltaMode === 2 ? e.deltaY * innerHeight : e.deltaY;
      const size = Math.abs(dy);
      // A push that speeds up again while the last one is still coasting is a new gesture
      const pushedAgain = owner === 'card' && firedAt > 0 && now - firedAt > 450 && size > 24 && size > lastSize * 1.8;
      if (now - lastTime > GAP || pushedAgain) {
        const down = dy > 0;
        const inView = down
          ? (el.querySelector('[data-card-end]') ?? el).getBoundingClientRect().bottom <= innerHeight
          : el.getBoundingClientRect().top >= HEADER - 8;
        owner = inView && (down ? o.canNext : o.canPrevious) ? 'card' : 'page';
        travel = 0;
        firedAt = 0;
      }
      lastTime = now;
      lastSize = size;
      if (owner !== 'card') return;
      if (e.cancelable) e.preventDefault();
      if (firedAt) return;
      travel += dy;
      if (Math.abs(travel) < THRESHOLD) return;
      firedAt = now;
      if (travel > 0 && o.canNext) o.next();
      else if (travel < 0 && o.canPrevious) o.previous();
    };

    let from: { x: number; y: number } | null = null;
    const onStart = (e: TouchEvent) => { from = e.touches.length === 1 ? { x: e.touches[0].clientX, y: e.touches[0].clientY } : null; };
    const onEnd = (e: TouchEvent) => {
      const o = latest.current;
      if (!from || !o.enabled) return;
      const dx = e.changedTouches[0].clientX - from.x, dy = e.changedTouches[0].clientY - from.y;
      from = null;
      if (Math.abs(dx) < 60 || Math.abs(dx) < Math.abs(dy) * 1.5) return;
      if (dx < 0 && o.canNext) o.next();
      else if (dx > 0 && o.canPrevious) o.previous();
    };

    // preventDefault needs a non-passive listener, which React's onWheel is not
    el.addEventListener('wheel', onWheel, { passive: false });
    el.addEventListener('touchstart', onStart, { passive: true });
    el.addEventListener('touchend', onEnd, { passive: true });
    return () => {
      el.removeEventListener('wheel', onWheel);
      el.removeEventListener('touchstart', onStart);
      el.removeEventListener('touchend', onEnd);
    };
  }, []);
}
