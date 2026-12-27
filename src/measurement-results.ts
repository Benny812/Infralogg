// SPDX-License-Identifier: MPL-2.0
export interface ResultGraphic {
  label: HTMLElement;
  discard(): void;
}

type Space = Pick<DOMRect, 'left' | 'right' | 'top' | 'bottom'>;
const clamp = (x: number, min: number, max: number) => Math.max(min, Math.min(x, max));

// Keep maximal rectangles on either side of each visible obstacle. The card
// needs room for both actions and at least one scrollable row below them.
function availableSpaces(w: number, h: number, obstacles: Space[], margin: number) {
  let spaces: Space[] = [{ left: 6, top: 6, right: w - 6, bottom: h - 6 }];
  for (const b of obstacles) {
    const next: Space[] = [];
    for (const s of spaces) {
      if (s.left >= b.right + margin || s.right <= b.left - margin ||
          s.top >= b.bottom + margin || s.bottom <= b.top - margin) {
        next.push(s);
        continue;
      }
      for (const part of [{...s, right: b.left - margin}, {...s, left: b.right + margin},
                          {...s, bottom: b.top - margin}, {...s, top: b.bottom + margin}]) {
        if (part.right - part.left >= 220 && part.bottom - part.top >= 110) next.push(part);
      }
    }
    spaces = next.filter((a, i) => !next.some((b, j) => i !== j && b.left <= a.left && b.top <= a.top &&
      b.right >= a.right && b.bottom >= a.bottom && (j < i || b.left < a.left || b.top < a.top ||
        b.right > a.right || b.bottom > a.bottom)));
  }
  return spaces;
}

export function createResults(layer: HTMLElement) {
  const panel = document.getElementById('distance-results')!;
  const count = document.getElementById('result-count')!;
  const clearButton = document.querySelector<HTMLButtonElement>('#distance-clear')!;
  const popup = document.createElement('div');
  popup.className = 'result-popup';
  popup.hidden = true;
  layer.append(popup);
  let expanded: HTMLButtonElement | undefined;
  const anchors = new Map<HTMLElement, string>();
  const controls = document.querySelectorAll<HTMLElement>(
    '.side-panel, #tool-prompt, .tool-group, .tool-actions, #measure-exit, #viewer-menu summary, ' +
    '#viewer-menu .viewer-tools, #section-view-info, .viewer-credit, #precision-progress');
  let previousLayout = '';
  let previousPosition = '';
  let spaces: Space[] = [];
  let suspended = false;
  let sequence = 0;
  let total = 0;

  function collapse() {
    expanded?.setAttribute('aria-expanded', 'false');
    expanded = undefined;
    suspended = false;
    previousLayout = previousPosition = '';
    popup.hidden = true;
    popup.replaceChildren();
  }

  function suspend() {
    if (!expanded || suspended) return;
    if (popup.contains(document.activeElement)) expanded.focus({ preventScroll: true });
    popup.hidden = suspended = true;
    expanded.setAttribute('aria-expanded', 'false');
    previousLayout = previousPosition = '';
  }

  function position() {
    if (!anchors.size) return;
    const w = layer.clientWidth, h = layer.clientHeight;
    // CSS2D owns the transform and visibility. Only offset the child button
    // when its projected point (center 0.5, 1.25, offset -12px) is in view.
    const shifts: [HTMLElement, string][] = [];
    for (const [anchor, last] of anchors) {
      const key = anchor.style.transform + anchor.style.display + w + '/' + h;
      if (key === last) continue;
      anchors.set(anchor, key);
      const r = anchor.getBoundingClientRect();
      if (!r.width) continue;
      const x = r.left + r.width / 2, y = r.top + r.height * 1.25 + 12;
      const inside = x >= 0 && x <= w && y >= 0 && y <= h;
      const dx = clamp(r.left, 2, w - r.width - 2) - r.left;
      const dy = clamp(r.top, 2, h - r.height - 2) - r.top;
      shifts.push([anchor.firstElementChild as HTMLElement, inside && (dx || dy) ? dx + 'px ' + dy + 'px' : '']);
    }
    for (const [button, shift] of shifts) if (button.style.translate !== shift) button.style.translate = shift;
    if (!expanded) return;
    const rect = expanded.getBoundingClientRect();
    if (!rect.width || rect.right <= 0 || rect.bottom <= 0 || rect.left >= w || rect.top >= h) return suspend();
    // Closed details can retain a layout box for their invisible contents.
    const obstacles = Array.from(controls).filter(e => e.checkVisibility())
      .map(e => e.getBoundingClientRect()).filter(b => b.width && b.height);
    const layout = [w, h, ...obstacles.flatMap(b => [b.left, b.top, b.right, b.bottom])].join();
    if (layout !== previousLayout) {
      spaces = availableSpaces(w, h, obstacles, suspended ? 6 : 4);
      previousLayout = layout;
      previousPosition = '';
    }
    if (!spaces.length) return suspend();
    const key = [rect.x, rect.y, rect.width, rect.height].join();
    if (key === previousPosition) return;
    previousPosition = key;
    if (suspended) {
      popup.hidden = suspended = false;
      expanded.setAttribute('aria-expanded', 'true');
    }
    const cx = rect.left + rect.width / 2;
    const space = spaces.reduce((best, s) => {
      const width = Math.min(336, s.right - s.left);
      const height = Math.min(352, s.bottom - s.top);
      const dx = clamp(cx, s.left + width / 2, s.right - width / 2) - cx;
      const dy = clamp(rect.bottom, s.top, s.bottom) - rect.bottom;
      const cost = Math.hypot(dx, dy) + (336 - width) * 2 + (352 - height) * 0.5;
      return cost < best.cost ? { cost, s } : best;
    }, { cost: Infinity, s: spaces[0] }).s;
    popup.style.maxWidth = (space.right - space.left) + 'px';
    popup.style.maxHeight = Math.min(352, space.bottom - space.top) + 'px';
    const width = popup.offsetWidth, height = popup.offsetHeight;
    const top = rect.bottom + height + 4 <= space.bottom ? rect.bottom + 4 : rect.top - height - 4;
    popup.style.left = clamp(cx - width / 2, space.left, space.right - width) + 'px';
    popup.style.top = clamp(top, space.top, space.bottom - height) + 'px';
  }

  function updateCount() {
    count.textContent = String(total);
    clearButton.disabled = !total;
    if (!total) panel.innerHTML = '<p class="panel-empty">Inga mätningar.</p>';
  }

  function append(mode: string, primary: string, graphic: ResultGraphic, create: (index: number) => HTMLElement) {
    const index = ++sequence;
    const tool = document.getElementById(mode)!.textContent;
    const title = `Mätning ${index} · ${tool}`;
    const card = create(index);
    const row = document.createElement('details');
    row.className = 'result-row';
    const summary = document.createElement('summary');
    summary.textContent = `${title} · ${primary}`;
    const label = document.createElement('button');
    label.type = 'button';
    label.textContent = `${index} · ${primary}`;
    label.setAttribute('aria-label', summary.textContent);
    label.setAttribute('aria-expanded', 'false');
    label.title = title;
    graphic.label.classList.add('result-anchor');
    graphic.label.replaceChildren(label);
    anchors.set(graphic.label, '');
    for (const element of [row, label]) {
      element.dataset.result = String(index);
      element.style.setProperty('--result-color', `var(--${mode})`);
    }
    function removeButton() {
      const button = document.createElement('button');
      button.type = 'button';
      button.textContent = 'Ta bort';
      button.setAttribute('aria-label', `Ta bort mätning ${index}`);
      button.onclick = () => {
        if (expanded === label) collapse();
        anchors.delete(graphic.label);
        graphic.discard();
        row.remove();
        total--;
        updateCount();
      };
      return button;
    }
    label.onclick = () => {
      const closing = expanded === label;
      collapse();
      if (closing) return;
      expanded = label;
      label.setAttribute('aria-expanded', 'true');
      const header = document.createElement('div');
      header.className = 'result-actions';
      const close = document.createElement('button');
      close.type = 'button';
      close.textContent = 'Fäll ihop';
      close.onclick = () => { collapse(); label.focus({preventScroll: true}); };
      header.append(close, removeButton());
      const heading = document.createElement('strong');
      heading.textContent = title;
      popup.style.setProperty('--result-color', label.style.getPropertyValue('--result-color'));
      popup.append(header, heading, card.cloneNode(true));
      popup.hidden = false;
      popup.scrollTop = 0;
      position();
    };
    row.append(summary, card, removeButton());
    if (!total) panel.replaceChildren();
    panel.append(row);
    total++;
    updateCount();
  }

  return {
    append, position, clearButton,
    clear() {
      collapse();
      anchors.clear();
      sequence = total = 0;
      updateCount();
    },
  };
}

// Each measurement supplies its own quantities, units and presentation precision.
export function measurementCard(index: number, rows: [string, string][]) {
  const card = document.createElement('div');
  card.className = 'classification-card';
  const title = document.createElement('strong');
  title.textContent = `Mätning ${index}`;
  card.append(title, resultList(rows));
  return card;
}

type Rows = readonly (readonly [label: string, value: string, explanation?: string, boundary?: 'outer' | 'inner'])[];

function resultList(rows: Rows) {
  const list = document.createElement('dl');
  list.className = 'info-list';
  for (const [label, value, explanation, boundary] of rows) {
    const row = document.createElement('div');
    const term = document.createElement('dt');
    const data = document.createElement('dd');
    term.textContent = label;
    if (boundary) term.dataset.boundary = boundary;
    data.textContent = value;
    row.append(term, data);
    if (explanation) {
      const note = document.createElement('dd');
      note.className = 'surface-note';
      note.textContent = `(${explanation})`;
      row.append(note);
    }
    list.append(row);
  }
  return list;
}

export function surfaceCard(index: number, name: string, type: string, id: number,
  sections: readonly (readonly [string, Rows, string?])[]) {
  const card = document.createElement('div');
  card.className = 'classification-card surface-card';
  const title = document.createElement('strong');
  title.textContent = name;
  const details = document.createElement('small');
  details.textContent = `Mätning ${index} · ${type} · ExpressID #${id}`;
  card.append(title, details);
  for (const [heading, rows, explanation] of sections) {
    const section = document.createElement('h4');
    section.textContent = heading;
    card.append(section);
    if (explanation) {
      const note = document.createElement('p');
      note.className = 'surface-note';
      note.textContent = explanation;
      card.append(note);
    }
    card.append(resultList(rows));
  }
  return card;
}
