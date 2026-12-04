import React, { useLayoutEffect, useRef } from 'react';

interface FloatingScrollbarProps {
  scrollRef: React.RefObject<HTMLElement | null>;
  className?: string;
}

interface DragState {
  pointerId: number;
  startY: number;
  startScrollTop: number;
  prevUserSelect: string;
}

/**
 * Custom M3E floating overlay scrollbar attached to any native scrollable element
 * whose native scrollbar is hidden via `.custom-scroll-hide`.
 *
 * Updates thumb geometry directly on the DOM via requestAnimationFrame to keep
 * 60/120fps scrolling completely free of React re-renders.
 */
export const FloatingScrollbar: React.FC<FloatingScrollbarProps> = ({ scrollRef, className }) => {
  const trackRef = useRef<HTMLDivElement | null>(null);
  const thumbRef = useRef<HTMLDivElement | null>(null);
  const dragRef = useRef<DragState | null>(null);

  useLayoutEffect(() => {
    const scrollEl = scrollRef.current;
    const trackEl = trackRef.current;
    const thumbEl = thumbRef.current;
    if (!scrollEl || !trackEl || !thumbEl) return;

    let rafId: number | null = null;
    let scrollTimer: number | null = null;
    let observedChildren = new Set<Element>();

    const computeMetrics = () => {
      const clientH = scrollEl.clientHeight;
      const scrollH = scrollEl.scrollHeight;
      const trackH = trackEl.clientHeight;
      const maxScroll = Math.max(0, scrollH - clientH);
      if (maxScroll <= 1 || trackH <= 0 || clientH <= 0) {
        return { scrollable: false, maxScroll: 0, thumbH: 0, maxThumbTop: 0, thumbTop: 0 };
      }
      const minThumb = Math.min(36, Math.max(20, trackH * 0.35));
      const thumbH = Math.max(minThumb, Math.min(trackH, (clientH / scrollH) * trackH));
      const maxThumbTop = Math.max(0, trackH - thumbH);
      const ratio = Math.max(0, Math.min(1, scrollEl.scrollTop / maxScroll));
      return {
        scrollable: true,
        maxScroll,
        thumbH,
        maxThumbTop,
        thumbTop: ratio * maxThumbTop,
      };
    };

    const syncNow = () => {
      rafId = null;
      const m = computeMetrics();
      if (!m.scrollable) {
        trackEl.dataset.scrollable = '0';
        return;
      }
      trackEl.dataset.scrollable = '1';
      thumbEl.style.height = `${m.thumbH.toFixed(1)}px`;
      thumbEl.style.transform = `translate3d(0, ${m.thumbTop.toFixed(1)}px, 0)`;
    };

    const scheduleSync = () => {
      if (rafId !== null) return;
      rafId = window.requestAnimationFrame(syncNow);
    };

    const onScroll = () => {
      trackEl.dataset.scrolling = '1';
      if (scrollTimer !== null) window.clearTimeout(scrollTimer);
      scrollTimer = window.setTimeout(() => {
        delete trackEl.dataset.scrolling;
        scrollTimer = null;
      }, 900);
      scheduleSync();
    };

    const onTrackPointerDown = (e: PointerEvent) => {
      if (e.target !== trackEl) return;
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      const m = computeMetrics();
      if (!m.scrollable || m.maxThumbTop <= 0) return;
      e.preventDefault();
      const rect = trackEl.getBoundingClientRect();
      const targetThumbTop = Math.max(
        0,
        Math.min(m.maxThumbTop, e.clientY - rect.top - m.thumbH / 2),
      );
      const targetScrollTop = (targetThumbTop / m.maxThumbTop) * m.maxScroll;
      scrollEl.scrollTo({ top: targetScrollTop, behavior: 'smooth' });
    };

    const onThumbPointerDown = (e: PointerEvent) => {
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      const m = computeMetrics();
      if (!m.scrollable) return;
      e.preventDefault();
      e.stopPropagation();
      try {
        thumbEl.setPointerCapture(e.pointerId);
      } catch {
        // Ignore if capture is unavailable.
      }
      const prevUserSelect = document.body.style.userSelect;
      document.body.style.userSelect = 'none';
      dragRef.current = {
        pointerId: e.pointerId,
        startY: e.clientY,
        startScrollTop: scrollEl.scrollTop,
        prevUserSelect,
      };
      trackEl.dataset.dragging = '1';
    };

    const onThumbPointerMove = (e: PointerEvent) => {
      const drag = dragRef.current;
      if (!drag || e.pointerId !== drag.pointerId) return;
      const m = computeMetrics();
      if (!m.scrollable || m.maxThumbTop <= 0) return;
      const deltaY = e.clientY - drag.startY;
      const nextTop = Math.max(
        0,
        Math.min(m.maxScroll, drag.startScrollTop + (deltaY / m.maxThumbTop) * m.maxScroll),
      );
      scrollEl.scrollTop = nextTop;
    };

    const endDrag = (e?: PointerEvent) => {
      const drag = dragRef.current;
      if (!drag) return;
      if (e && e.pointerId !== drag.pointerId) return;
      try {
        if (thumbEl.hasPointerCapture(drag.pointerId)) {
          thumbEl.releasePointerCapture(drag.pointerId);
        }
      } catch {
        // Ignore release errors.
      }
      document.body.style.userSelect = drag.prevUserSelect;
      dragRef.current = null;
      delete trackEl.dataset.dragging;
    };

    const ro = new ResizeObserver(scheduleSync);
    ro.observe(scrollEl);
    ro.observe(trackEl);

    const syncObservedChildren = () => {
      const current = new Set(Array.from(scrollEl.children));
      for (const el of observedChildren) {
        if (!current.has(el)) {
          ro.unobserve(el);
        }
      }
      for (const el of current) {
        if (!observedChildren.has(el)) {
          ro.observe(el);
        }
      }
      observedChildren = current;
    };
    syncObservedChildren();

    const mo = new MutationObserver(() => {
      syncObservedChildren();
      scheduleSync();
    });
    mo.observe(scrollEl, { childList: true, subtree: true });

    scrollEl.addEventListener('scroll', onScroll, { passive: true });
    scrollEl.addEventListener('load', scheduleSync, true);
    window.addEventListener('resize', scheduleSync, { passive: true });
    trackEl.addEventListener('pointerdown', onTrackPointerDown);
    thumbEl.addEventListener('pointerdown', onThumbPointerDown);
    thumbEl.addEventListener('pointermove', onThumbPointerMove);
    thumbEl.addEventListener('pointerup', endDrag);
    thumbEl.addEventListener('pointercancel', endDrag);

    syncNow();

    return () => {
      endDrag();
      if (rafId !== null) window.cancelAnimationFrame(rafId);
      if (scrollTimer !== null) window.clearTimeout(scrollTimer);
      ro.disconnect();
      mo.disconnect();
      scrollEl.removeEventListener('scroll', onScroll);
      scrollEl.removeEventListener('load', scheduleSync, true);
      window.removeEventListener('resize', scheduleSync);
      trackEl.removeEventListener('pointerdown', onTrackPointerDown);
      thumbEl.removeEventListener('pointerdown', onThumbPointerDown);
      thumbEl.removeEventListener('pointermove', onThumbPointerMove);
      thumbEl.removeEventListener('pointerup', endDrag);
      thumbEl.removeEventListener('pointercancel', endDrag);
    };
  }, [scrollRef]);

  return (
    <div
      ref={trackRef}
      className={`floating-scrollbar-track${className ? ` ${className}` : ''}`}
      aria-hidden="true"
    >
      <div ref={thumbRef} className="floating-scrollbar-thumb" />
    </div>
  );
};

interface OverlayScrollBoxProps {
  className?: string;
  scrollClassName?: string;
  scrollRef?: React.RefObject<HTMLDivElement | null>;
  onScroll?: React.UIEventHandler<HTMLDivElement>;
  children: React.ReactNode;
}

/**
 * Convenience wrapper combining a scroll-hidden container with a FloatingScrollbar.
 */
export const OverlayScrollBox: React.FC<OverlayScrollBoxProps> = ({
  className,
  scrollClassName,
  scrollRef,
  onScroll,
  children,
}) => {
  const internalRef = useRef<HTMLDivElement | null>(null);
  const activeRef = scrollRef ?? internalRef;

  return (
    <div className={`scroll-area-shell scroll-area-flex${className ? ` ${className}` : ''}`}>
      <div
        ref={activeRef}
        className={`custom-scroll-hide${scrollClassName ? ` ${scrollClassName}` : ''}`}
        onScroll={onScroll}
      >
        {children}
      </div>
      <FloatingScrollbar scrollRef={activeRef} />
    </div>
  );
};
