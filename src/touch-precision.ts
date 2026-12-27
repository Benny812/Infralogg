// SPDX-License-Identifier: MPL-2.0
export const holdSettings = { durationMs: 1000, tolerancePx: 6 } as const;
const PICK_DRAG_THRESHOLD_PX = 6;

type Contact = {
  clientX: number;
  clientY: number;
  id: number;
  x: number;
  y: number;
  start: number;
  tool: string | null;
  phase: 'tap' | 'waiting' | 'active' | 'dragged';
};

// A single contact owns both the existing tap decision and the optional hold.
// No timeout survives cancellation. The viewer drives progress with its frame clock.
export function createPress() {
  let contact: Contact | undefined;

  function cancel() {
    contact = undefined;
  }

  function begin(event: PointerEvent, tool: string | null, now: number) {
    if (!event.isPrimary || (event.pointerType !== 'touch' && event.button !== 0)) {
      cancel();
      return;
    }
    const eligible = event.pointerType === 'touch' ? tool : null;
    contact = {
      clientX: event.clientX, clientY: event.clientY,
      id: event.pointerId, x: event.clientX, y: event.clientY, start: now,
      tool: eligible, phase: eligible ? 'waiting' : 'tap',
    };
  }

  function move(event: PointerEvent) {
    if (!contact || contact.id !== event.pointerId) return;
    contact.clientX = event.clientX;
    contact.clientY = event.clientY;
    if (contact.phase === 'active') return;
    const limit = contact.tool ? holdSettings.tolerancePx : PICK_DRAG_THRESHOLD_PX;
    if (Math.hypot(event.clientX - contact.x, event.clientY - contact.y) > limit) {
      contact.phase = 'dragged';
    }
  }

  function advance(tool: string | null, now: number) {
    if (contact?.tool && contact.tool !== tool) cancel();
    if (contact?.phase === 'waiting' && now - contact.start >= holdSettings.durationMs) {
      contact.phase = 'active';
    }
    return contact;
  }

  function release(event: PointerEvent, tool: string | null) {
    if (!contact || contact.id !== event.pointerId) return false;
    // A long frame must never confirm a crosshair the user has not seen.
    const { phase, tool: original } = contact;
    cancel();
    if (phase === 'active' && original === tool) return 'precision';
    return phase === 'tap' ? 'tap' : false;
  }

  return { begin, move, advance, release, cancel, get current() { return contact; } };
}

export const offsetPx = 75;

export function aimPosition(x: number, y: number, rect: Pick<DOMRect, 'left' | 'top' | 'width' | 'height'>) {
  const limit = (value: number, start: number, size: number) => {
    const margin = Math.min(15, size / 2);
    return Math.max(start + margin, Math.min(value, start + size - margin));
  };
  return { x: limit(x, rect.left, rect.width), y: limit(y - offsetPx, rect.top, rect.height) };
}

interface PrecisionContext {
  currentTool(): string | null;
  controls: { enableRotate: boolean; enablePan: boolean };
  preview(x: number, y: number): boolean;
  clearPreview(): void;
  target(): string;
}

export function createTouchPrecision(canvas: HTMLCanvasElement, context: PrecisionContext) {
  const press = createPress();
  const indicator = document.getElementById('precision-progress')!;
  const hint = document.getElementById('precision-hint')!;
  const seconds = holdSettings.durationMs / 1000;
  const duration = seconds.toLocaleString('sv-SE') + (seconds === 1 ? ' sekund' : ' sekunder');
  const idle = `Håll fingret mot modellen i ${duration}.`;
  let touch = false;
  let saved: { enableRotate: boolean; enablePan: boolean } | undefined;
  let bounds: DOMRect | undefined;
  let last: { x: number; y: number; blocked: boolean; valid: boolean } | undefined;

  function guide(text: string) {
    if (hint.textContent !== text) hint.textContent = text;
  }

  function reset() {
    press.cancel();
    indicator.hidden = true;
    guide('');
    bounds = last = undefined;
    if (saved) {
      Object.assign(context.controls, saved);
      saved = undefined;
      context.clearPreview();
    }
  }

  function cancelHold() {
    if (press.current?.tool) reset();
  }

  function aim(x: number, y: number, final = false) {
    const rect = canvas.getBoundingClientRect();
    if (!bounds || !rect.width || !rect.height || rect.left !== bounds.left || rect.top !== bounds.top ||
        rect.width !== bounds.width || rect.height !== bounds.height) {
      reset();
      return;
    }
    // Capture can deliver coordinates outside the viewer. Never turn those
    // into an edge pick, even if the offset crosshair would hit the model.
    if (x < rect.left || y < rect.top || x >= rect.right || y >= rect.bottom) {
      reset();
      return;
    }
    const point = aimPosition(x, y, rect);
    const blocked = document.elementFromPoint(point.x, point.y) !== canvas;
    if (final || !last || last.x !== point.x || last.y !== point.y || blocked !== last.blocked) {
      indicator.style.left = point.x + 'px';
      indicator.style.top = point.y + 'px';
      if (blocked) context.clearPreview();
      const valid = !blocked && context.preview(point.x, point.y);
      last = { ...point, blocked, valid };
      guide(valid ? `Flytta fingret för att sikta på ${context.target()}. Lyft för att bekräfta.`
        : 'Ingen giltig punkt. Flytta fingret för att sikta om.');
    }
    return last.valid ? point : undefined;
  }

  function update() {
    if (!touch) return;
    const now = performance.now();
    const tool = context.currentTool();
    const contact = press.advance(tool, now);
    if (!contact || (contact.phase !== 'waiting' && contact.phase !== 'active')) {
      if (saved) reset();
      indicator.hidden = true;
      guide(tool && !contact ? idle : '');
      return;
    }
    indicator.hidden = false;
    if (indicator.dataset.phase !== contact.phase) indicator.dataset.phase = contact.phase;
    if (contact.phase === 'waiting') {
      indicator.style.setProperty('--progress', (now - contact.start) / holdSettings.durationMs + 'turn');
      guide('Håll kvar fingret.');
      return;
    }
    if (!saved) {
      // OrbitControls still tracks both fingers and owns capture during aiming.
      const { enableRotate, enablePan } = context.controls;
      saved = { enableRotate, enablePan };
      context.controls.enableRotate = context.controls.enablePan = false;
    }
    aim(contact.clientX, contact.clientY);
  }

  document.addEventListener('pointerdown', event => {
    touch = event.pointerType === 'touch';
    if (!touch || !event.isPrimary) reset();
  }, true);
  document.addEventListener('pointermove', event => {
    if (touch && event.pointerType === 'mouse' && !press.current) {
      touch = false;
      guide('');
    }
  }, true);
  canvas.addEventListener('pointerdown', event => {
    press.begin(event, context.currentTool(), performance.now());
    if (press.current?.tool) {
      bounds = canvas.getBoundingClientRect();
      indicator.style.left = `clamp(22px, ${event.clientX}px, 100vw - 22px)`;
      indicator.style.top = `clamp(22px, ${event.clientY - 58}px, 100dvh - 22px)`;
      update();
    }
  });
  canvas.addEventListener('pointermove', event => {
    if (press.current?.phase === 'waiting') {
      for (const sample of event.getCoalescedEvents?.() ?? []) press.move(sample);
    }
    press.move(event);
    if (press.current?.phase === 'dragged') indicator.hidden = true;
  });
  function lost(event: PointerEvent) {
    if (press.current?.id === event.pointerId) reset();
  }
  canvas.addEventListener('pointercancel', lost);
  canvas.addEventListener('lostpointercapture', lost);
  window.addEventListener('blur', reset);
  window.addEventListener('resize', cancelHold);
  document.addEventListener('visibilitychange', () => { if (document.hidden) reset(); });
  return {
    update, reset, cancelHold,
    cameraChanged() { if (saved) reset(); },
    release(event: PointerEvent) {
      if (press.current?.id !== event.pointerId) return;
      const action = press.release(event, context.currentTool());
      try {
        if (action === 'precision') return aim(event.clientX, event.clientY, true);
        if (action === 'tap') return { x: event.clientX, y: event.clientY };
      } finally {
        reset();
      }
    },
  };
}
