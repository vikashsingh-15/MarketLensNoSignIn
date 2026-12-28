import { Info } from 'lucide-react';
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { METRIC_GLOSSARY, type MetricGlossaryId } from '../data/metricGlossary';

interface MetricTipProps {
  metric: MetricGlossaryId;
  children?: ReactNode;
  iconOnly?: boolean;
  label?: string;
}

interface TipPosition {
  top: number;
  left: number;
}

const EDGE_MARGIN = 10;
const TRIGGER_GAP = 8;

// One popover for every explained metric label. It opens on hover, focus and tap.
// The tip renders in a body portal so cards with overflow hidden cannot clip it.
export function MetricTip({ metric, children, iconOnly = false, label }: MetricTipProps) {
  const [open, setOpen] = useState(false);
  const [position, setPosition] = useState<TipPosition | null>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const tipRef = useRef<HTMLDivElement>(null);
  const pointerTypeRef = useRef('mouse');
  const tipId = useId();
  const text = METRIC_GLOSSARY[metric];

  const placeTip = useCallback(() => {
    const trigger = triggerRef.current;
    const tip = tipRef.current;
    if (!trigger || !tip) return;
    const triggerRect = trigger.getBoundingClientRect();
    const tipRect = tip.getBoundingClientRect();
    const maxLeft = Math.max(EDGE_MARGIN, window.innerWidth - tipRect.width - EDGE_MARGIN);
    const left = Math.min(maxLeft, Math.max(EDGE_MARGIN, triggerRect.left + triggerRect.width / 2 - tipRect.width / 2));
    const below = triggerRect.bottom + TRIGGER_GAP;
    const above = triggerRect.top - tipRect.height - TRIGGER_GAP;
    let top = below;
    if (below + tipRect.height > window.innerHeight - EDGE_MARGIN) {
      top = above >= EDGE_MARGIN ? above : Math.max(EDGE_MARGIN, window.innerHeight - tipRect.height - EDGE_MARGIN);
    }
    setPosition((previous) => previous && previous.top === top && previous.left === left ? previous : { top, left });
  }, []);

  useLayoutEffect(() => {
    if (!open) {
      setPosition(null);
      return;
    }
    placeTip();
  }, [open, placeTip]);

  useEffect(() => {
    if (!open) return;
    const closeOnOutsidePointer = (event: PointerEvent) => {
      const target = event.target as Node | null;
      if (target && (triggerRef.current?.contains(target) || tipRef.current?.contains(target))) return;
      setOpen(false);
    };
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      setOpen(false);
      triggerRef.current?.focus();
    };
    const reposition = () => placeTip();
    document.addEventListener('pointerdown', closeOnOutsidePointer);
    document.addEventListener('keydown', closeOnEscape);
    document.addEventListener('scroll', reposition, true);
    window.addEventListener('scroll', reposition, true);
    window.addEventListener('resize', reposition);
    // Some browsers throttle scroll events. A cheap timer keeps the fixed tip
    // anchored to its trigger while it is open; placeTip only updates on change.
    const tracker = window.setInterval(reposition, 120);
    return () => {
      window.clearInterval(tracker);
      document.removeEventListener('pointerdown', closeOnOutsidePointer);
      document.removeEventListener('keydown', closeOnEscape);
      document.removeEventListener('scroll', reposition, true);
      window.removeEventListener('scroll', reposition, true);
      window.removeEventListener('resize', reposition);
    };
  }, [open, placeTip]);

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        className={`metric-trigger${iconOnly ? ' icon-only' : ''}`}
        aria-label={iconOnly ? `Explain ${label ?? text}` : undefined}
        aria-expanded={open}
        aria-describedby={open ? tipId : undefined}
        onPointerEnter={(event) => {
          pointerTypeRef.current = event.pointerType;
          if (event.pointerType === 'mouse') setOpen(true);
        }}
        onPointerLeave={(event) => {
          if (event.pointerType === 'mouse') setOpen(false);
        }}
        onFocus={() => setOpen(true)}
        onBlur={() => setOpen(false)}
        onClick={(event) => {
          // Mouse users already opened the tip on hover. Touch and pen taps toggle it.
          if (event.detail === 0 || pointerTypeRef.current === 'mouse') {
            setOpen(true);
            return;
          }
          setOpen((value) => !value);
        }}
      >
        {children ?? <Info size={12} aria-hidden="true" />}
        {!iconOnly && <Info size={11} aria-hidden="true" />}
      </button>
      {open && typeof document !== 'undefined' && createPortal(
        <div
          ref={tipRef}
          id={tipId}
          role="tooltip"
          className="metric-tip"
          style={{
            top: position?.top ?? 0,
            left: position?.left ?? 0,
            visibility: position ? 'visible' : 'hidden',
          }}
        >
          {text}
        </div>,
        document.body,
      )}
    </>
  );
}
