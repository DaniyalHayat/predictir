import {useEffect, useRef, useState} from 'react';
import type {KeyboardEvent, PointerEvent} from 'react';

type Props = {paneId: string; label: string; axis?: 'horizontal' | 'vertical'; minimum: number; maximum: number; reserve: number; preference?: string; reservedPane?: string};
const storageKey = (id: string, preference: string) => `predictir:pane:${id}:${preference}:v1`;

export default function PaneResize({paneId, label, axis = 'horizontal', minimum, maximum, reserve, preference = 'default', reservedPane}: Props) {
  const [size, setSize] = useState(minimum);
  const [limit, setLimit] = useState(maximum);
  const [floor, setFloor] = useState(minimum);
  const pane = useRef<HTMLElement | null>(null);
  const original = useRef(minimum);
  const current = useRef(minimum);
  const bounds = useRef({min: minimum, max: maximum});
  const drag = useRef<{id: number; coordinate: number; size: number} | null>(null);
  const restored = useRef(minimum);
  const horizontal = axis === 'horizontal';
  const key = storageKey(paneId, preference);

  function apply(value: number, persist = false) {
    const next = Math.round(Math.min(bounds.current.max, Math.max(bounds.current.min, value)));
    current.current = next;
    pane.current?.style.setProperty('--pane-size', `${next}px`);
    setSize(next);
    if (persist) try { localStorage.setItem(key, String(next)); } catch {}
  }

  useEffect(() => {
    const target = document.getElementById(paneId);
    const container = target?.parentElement;
    if (!target || !container) return;
    pane.current = target;
    const measured = horizontal ? target.getBoundingClientRect().width : target.getBoundingClientRect().height;
    original.current = measured;
    let saved: number | null = null;
    try { const raw = localStorage.getItem(key); if (raw !== null && /^\d{2,4}$/.test(raw)) saved = Number(raw); } catch {}
    current.current = saved ?? measured;
    const update = () => {
      const available = horizontal ? container.clientWidth : container.clientHeight;
      if (!available) return;
      const style = getComputedStyle(target);
      const cssMaximum = horizontal ? style.maxWidth : style.maxHeight;
      const cssMinimum = horizontal ? style.minWidth : style.minHeight;
      const renderedMaximum = cssMaximum.endsWith('px') ? Number.parseFloat(cssMaximum) : Infinity;
      const renderedMinimum = cssMinimum.endsWith('px') ? Number.parseFloat(cssMinimum) : 1;
      const occupied = reservedPane ? [...container.querySelectorAll<HTMLElement>(reservedPane)].reduce((total, sibling) => {
        const siblingStyle = getComputedStyle(sibling);
        if (siblingStyle.display === 'none' || ['fixed', 'absolute'].includes(siblingStyle.position)) return total;
        const rect = sibling.getBoundingClientRect();
        return total + (horizontal ? rect.width : rect.height);
      }, 0) : 0;
      const max = Math.max(renderedMinimum, Math.floor(Math.min(maximum, available - reserve - occupied, renderedMaximum)));
      const min = Math.min(minimum, max);
      bounds.current = {min, max};
      setLimit(max);
      setFloor(min);
      apply(current.current);
    };
    const observer = new ResizeObserver(update);
    const watch = () => {
      observer.disconnect();
      observer.observe(container);
      if (reservedPane) container.querySelectorAll(reservedPane).forEach(sibling => observer.observe(sibling));
      update();
    };
    watch();
    const children = new MutationObserver(watch);
    if (reservedPane) children.observe(container, {childList: true});
    window.addEventListener('resize', update);
    return () => { observer.disconnect(); children.disconnect(); window.removeEventListener('resize', update); target.style.removeProperty('--pane-size'); pane.current = null; drag.current = null; };
  }, [paneId, horizontal, minimum, maximum, reserve, key, reservedPane]);

  function start(event: PointerEvent<HTMLDivElement>) {
    if (!event.isPrimary || event.button !== 0) return;
    event.preventDefault();
    event.currentTarget.focus();
    event.currentTarget.setPointerCapture(event.pointerId);
    drag.current = {id: event.pointerId, coordinate: horizontal ? event.clientX : event.clientY, size: current.current};
  }
  function move(event: PointerEvent<HTMLDivElement>) {
    if (drag.current?.id !== event.pointerId) return;
    apply(drag.current.size + (horizontal ? event.clientX : event.clientY) - drag.current.coordinate);
  }
  function finish(event: PointerEvent<HTMLDivElement>) {
    if (drag.current?.id !== event.pointerId) return;
    drag.current = null;
    apply(current.current, true);
  }
  function reset() { apply(original.current, true); }
  function keyboard(event: KeyboardEvent<HTMLDivElement>) {
    const previous = horizontal ? 'ArrowLeft' : 'ArrowUp', next = horizontal ? 'ArrowRight' : 'ArrowDown';
    let value;
    if (event.key === previous) value = current.current - (event.shiftKey ? 40 : 10);
    else if (event.key === next) value = current.current + (event.shiftKey ? 40 : 10);
    else if (event.key === 'Home') value = bounds.current.min;
    else if (event.key === 'End') value = bounds.current.max;
    else if (event.key === 'Enter') {
      if (current.current > bounds.current.min) { restored.current = current.current; value = bounds.current.min; }
      else value = Math.max(restored.current, original.current);
    } else if (event.key === 'Escape' && drag.current) {
      value = drag.current.size; drag.current = null;
    } else return;
    event.preventDefault();
    apply(value, true);
  }
  return <div className={`pane-resize pane-resize-${axis}`} role="separator" tabIndex={0}
    aria-label={label} aria-controls={paneId} aria-orientation={horizontal ? 'vertical' : 'horizontal'}
    aria-valuemin={floor} aria-valuemax={limit} aria-valuenow={size} aria-valuetext={`${size} pixels`}
    title={`Drag to resize ${label.toLowerCase()}. Arrow keys adjust; double-click resets.`}
    onPointerDown={start} onPointerMove={move} onPointerUp={finish} onPointerCancel={finish} onLostPointerCapture={finish}
    onDoubleClick={reset} onKeyDown={keyboard}><span aria-hidden="true"/></div>;
}
