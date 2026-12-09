import {
  isIncluded, kindOn, normaliseChoices, setKind, setSurface, surfaceGroup, surfaceOn,
  emptyChoices, type Choices, type SurfaceGroup,
} from './choices';
import { formatDistance, pointInBoundary } from './geo';
import { defaultStyle, EXCLUDED_STYLE, kindColour, type MapView } from './mapview';
import type { Boundary, SavedArea, Segment, TrailGraph } from './types';

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);
const sum = (a: Segment[]) => a.reduce((t, s) => t + s.length, 0);
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

interface Deps {
  next: () => void;
  view: MapView;
  root: HTMLElement;
  /** the floating toolbar on the map */
  bar: HTMLElement;
  /** let the user draw a shape on the map; `done` gets the shape, `end` is called when drawing stops either way */
  drawShape: (done: (b: Boundary) => void, end: () => void) => void;
  getState: () => { area: SavedArea | null; graph: TrailGraph | null };
  save: () => void;
}

type Mode = 'remove' | 'add' | 'info';
type Scope = 'section' | 'trail';

/** Stage 2: check the trails, add / remove them one by one, by whole trail, by area, or in bulk */
export function initReview({ view, root, bar, drawShape, getState, save, next }: Deps) {
  let choices: Choices = emptyChoices();
  let trails: Segment[] = [];
  let selected: Segment | null = null;
  let lastAction = '';
  let active = false;
  let mode: Mode = 'remove';
  let scope: Scope = 'section';
  let pendingArea: Segment[] | null = null; // trails inside a shape the user just drew
  const undoStack: string[] = [];

  root.innerHTML = `
    <div id="rv-total" class="totalbar"></div>
    <div class="how">
      <b>How to add or remove trails</b>
      <ol>
        <li>Pick <b>✕ Remove</b> or <b>＋ Add</b> on the map.</li>
        <li>Tap a trail. Removed trails turn into <span class="rm">red dots</span>.</li>
        <li>For lots at once use <b>▭ Area</b>, or the tick-boxes below. <b>↶ Undo</b> reverses the last change.</li>
      </ol>
      <div class="field" style="border:0;padding-bottom:0">
        <span class="grow">One tap changes:</span>
        <div class="seg" id="rv-scope">
          <button type="button" data-scope="section">One section</button>
          <button type="button" data-scope="trail">Whole named trail</button>
        </div>
      </div>
    </div>
    <div id="rv-detail"></div>
    <button id="rv-next" class="primary wide">Next: plan the route →</button>
    <details id="rv-names-wrap"><summary>By trail name <span class="muted" id="rv-names-count"></span></summary><div id="rv-names"></div></details>
    <details open><summary>By type</summary><div id="rv-kinds"></div></details>
    <details open><summary>By surface</summary>
      <div class="chips" id="rv-groups"></div>
      <div id="rv-surfaces"></div>
    </details>
    <div class="legend muted">
      <span><i class="lg lg-in"></i>included (coloured by type)</span>
      <span><i class="lg lg-out"></i>removed (still usable as a link)</span>
      <span><i class="lg lg-con"></i>road / outside link</span>
    </div>
    <button id="rv-reset" class="wide">Start again: undo all my changes for this area</button>`;
  const q = <T extends HTMLElement>(sel: string) => root.querySelector(sel) as T;

  const style = (s: Segment) => (s.role !== 'trail' || isIncluded(s, choices) ? defaultStyle(s) : EXCLUDED_STYLE);
  const rulesSay = (s: Segment) => kindOn(choices, s.kind) && surfaceOn(choices, s.surface);

  // ---------- making changes ----------
  /** remember the current state so Undo can come back to it */
  const checkpoint = () => {
    undoStack.push(JSON.stringify(choices));
    if (undoStack.length > 60) undoStack.shift();
  };
  function setIncluded(segs: Segment[], on: boolean): Segment[] {
    const changed = segs.filter((s) => s.role === 'trail' && isIncluded(s, choices) !== on);
    for (const s of changed) {
      if (rulesSay(s) === on) delete choices.overrides[s.id];
      else choices.overrides[s.id] = on;
    }
    return changed;
  }
  function commit() {
    const { area } = getState();
    if (area) area.choices = choices;
    save();
    view.restyle(style);
    render();
  }
  /** make a change the user asked for, with undo and a short confirmation message */
  function act(segs: Segment[], on: boolean, what: string) {
    checkpoint();
    const changed = setIncluded(segs, on);
    if (!changed.length) {
      undoStack.pop();
      lastAction = `${what} ${on ? 'is already included' : 'is already removed'}. Switch to <b>${on ? '✕ Remove' : '＋ Add'}</b> on the map to ${on ? 'remove' : 'add'} it.`;
    } else lastAction = `<b>${on ? 'Added' : 'Removed'}</b> ${what} (${formatDistance(sum(changed))}).`;
    commit();
  }
  function undo() {
    const prev = undoStack.pop();
    if (!prev) return;
    choices = normaliseChoices(JSON.parse(prev));
    lastAction = 'Last change undone.';
    commit();
  }

  /** every section of the same named trail that connects to this one */
  function wholeTrail(s: Segment): Segment[] {
    if (!s.name) return [s];
    const same = trails.filter((t) => t.name === s.name);
    const at = new Map<string, Segment[]>();
    for (const t of same) for (const k of [t.a, t.b]) (at.get(k) ?? at.set(k, []).get(k)!).push(t);
    const seen = new Set<Segment>([s]);
    const queue = [s];
    while (queue.length) {
      const t = queue.pop()!;
      for (const k of [t.a, t.b]) for (const n of at.get(k) ?? []) if (!seen.has(n)) seen.add(n), queue.push(n);
    }
    return [...seen];
  }
  const nameOf = (s: Segment) => s.name || `unnamed ${s.kind}`;

  // ---------- floating toolbar on the map ----------
  function renderBar() {
    bar.hidden = !active || !getState().graph;
    bar.querySelectorAll<HTMLButtonElement>('[data-mode]').forEach((b) => b.classList.toggle('on', b.dataset.mode === mode));
    bar.dataset.mode = mode;
    (bar.querySelector('#rb-undo') as HTMLButtonElement).disabled = !undoStack.length;
    const unit = scope === 'trail' ? 'trail (the whole named trail)' : 'section of trail';
    bar.querySelector('#rb-hint')!.textContent =
      mode === 'remove' ? `Tap a ${unit} to remove it` : mode === 'add' ? `Tap a removed ${unit} to add it back` : 'Tap a trail to see its details';
    root.querySelectorAll<HTMLButtonElement>('#rv-scope button').forEach((b) => b.classList.toggle('on', b.dataset.scope === scope));
  }
  bar.querySelectorAll<HTMLButtonElement>('[data-mode]').forEach(
    (b) =>
      (b.onclick = () => {
        mode = b.dataset.mode as Mode;
        renderBar();
      }),
  );
  root.querySelectorAll<HTMLButtonElement>('#rv-scope button').forEach(
    (b) =>
      (b.onclick = () => {
        scope = b.dataset.scope as Scope;
        renderBar();
      }),
  );
  (bar.querySelector('#rb-undo') as HTMLButtonElement).onclick = undo;
  (bar.querySelector('#rb-area') as HTMLButtonElement).onclick = () => {
    bar.hidden = true;
    drawShape(
      (shape) => {
        // a trail counts as inside when most of its points are inside the shape
        const inside = trails.filter((s) => s.coords.filter((c) => pointInBoundary(c, shape)).length * 2 > s.coords.length);
        pendingArea = inside;
        selected = null;
        view.showSelection(shape);
        view.highlightMany(inside, '#ffd600', false);
        lastAction = '';
        render();
        root.parentElement!.scrollTop = 0;
      },
      () => renderBar(),
    );
  };

  // ---------- panel ----------
  /** rows of tick-boxes for one attribute (type, surface or name) */
  function rows(attr: 'kind' | 'surface' | 'name', el: HTMLElement) {
    const groups = new Map<string, Segment[]>();
    for (const s of trails) {
      if (attr === 'name' && !s.name) continue;
      const arr = groups.get(s[attr]);
      if (arr) arr.push(s);
      else groups.set(s[attr], [s]);
    }
    el.innerHTML = '';
    for (const [value, segs] of [...groups].sort((x, y) => (attr === 'name' ? x[0].localeCompare(y[0]) : sum(y[1]) - sum(x[1])))) {
      const inc = segs.filter((s) => isIncluded(s, choices));
      const row = document.createElement('div');
      row.className = 'check';
      const cb = document.createElement('input');
      cb.type = 'checkbox';
      cb.checked = inc.length === segs.length;
      cb.indeterminate = inc.length > 0 && inc.length < segs.length;
      cb.setAttribute('aria-label', value);
      cb.onchange = () => {
        checkpoint();
        if (attr === 'kind') setKind(choices, trails, value, cb.checked);
        else if (attr === 'surface') setSurface(choices, trails, value, cb.checked);
        else setIncluded(segs, cb.checked);
        lastAction = `<b>${cb.checked ? 'Added' : 'Removed'}</b> all ${esc(value)} (${formatDistance(sum(segs))}).`;
        commit();
      };
      const sw = attr === 'kind' ? `<span class="swatch" style="background:${kindColour(value)}"></span>` : '';
      const label = document.createElement('button');
      label.type = 'button';
      label.className = 'grow rowname';
      label.innerHTML = `${sw}${esc(value)}`;
      label.title = 'Show on the map';
      label.onclick = () => view.highlightMany(segs, '#ffd600', true);
      const num = document.createElement('span');
      num.className = 'num';
      num.textContent = inc.length === segs.length ? formatDistance(sum(segs)) : `${formatDistance(sum(inc))} of ${formatDistance(sum(segs))}`;
      row.append(cb, label, num);
      el.appendChild(row);
    }
    return groups.size;
  }

  function renderDetail() {
    const el = q('#rv-detail');
    el.innerHTML = '';
    const card = document.createElement('div');
    card.className = 'card';

    if (pendingArea) {
      const inc = pendingArea.filter((s) => isIncluded(s, choices));
      const out = pendingArea.length - inc.length;
      card.innerHTML = `<b>${plural(pendingArea.length, 'section')} inside your shape</b>
        <div>${formatDistance(sum(pendingArea))} in total · ${inc.length} included, ${out} removed</div>
        <div class="btnrow"></div>`;
      const row = card.querySelector('.btnrow')!;
      const btn = (text: string, cls: string, fn: () => void) => {
        const b = document.createElement('button');
        b.textContent = text;
        b.className = cls;
        b.onclick = fn;
        row.appendChild(b);
      };
      const finish = (on: boolean | null) => {
        const segs = pendingArea!;
        pendingArea = null;
        view.showSelection(null);
        view.highlightMany([]);
        if (on === null) {
          lastAction = '';
          render();
        } else act(segs, on, `${plural(segs.length, 'section')} in the area`);
      };
      if (inc.length) btn(`✕ Remove all ${inc.length}`, 'danger', () => finish(false));
      if (out) btn(`＋ Add all ${out}`, 'primary', () => finish(true));
      btn('Cancel', '', () => finish(null));
      el.appendChild(card);
      return;
    }

    if (!selected && !lastAction) return;
    let html = lastAction ? `<div class="did">${lastAction}</div>` : '';
    if (selected) {
      const s = selected;
      const inc = isIncluded(s, choices);
      html += `<b>${esc(nameOf(s))}</b>
        <div>Type: ${esc(s.kind)} · Surface: ${esc(s.surface)} · This section: ${formatDistance(s.length)}</div>`;
      if (s.role === 'trail') {
        const whole = wholeTrail(s);
        html += `<div class="status ${inc ? 'in' : 'out'}">${inc ? '✓ Included – will be covered' : '✕ Removed – only used as a link'}</div><div class="btnrow">
          <button id="rv-one" class="${inc ? 'danger' : 'primary'}">${inc ? '✕ Remove this section' : '＋ Add this section'}</button>
          ${
            whole.length > 1
              ? `<button id="rv-whole-rm" class="danger">✕ Remove whole trail (${whole.length} sections, ${formatDistance(sum(whole))})</button>
                 <button id="rv-whole-add" class="primary">＋ Add whole trail</button>`
              : ''
          }</div>`;
      } else html += `<div class="status out">${s.inside ? 'Road' : 'Outside the boundary'} – never has to be covered, only used as a link</div>`;
    }
    card.innerHTML = html;
    el.appendChild(card);
    if (selected && selected.role === 'trail') {
      const s = selected;
      const whole = wholeTrail(s);
      const label = `“${esc(nameOf(s))}”`;
      (card.querySelector('#rv-one') as HTMLButtonElement).onclick = () => act([s], !isIncluded(s, choices), `this section of ${label}`);
      const rm = card.querySelector<HTMLButtonElement>('#rv-whole-rm');
      const add = card.querySelector<HTMLButtonElement>('#rv-whole-add');
      if (rm) {
        rm.hidden = !whole.some((t) => isIncluded(t, choices));
        rm.onclick = () => act(whole, false, `the whole of ${label}`);
      }
      if (add) {
        add.hidden = whole.every((t) => isIncluded(t, choices));
        add.onclick = () => act(whole, true, `the whole of ${label}`);
      }
    }
  }

  function render() {
    let n = 0, len = 0;
    for (const s of trails)
      if (isIncluded(s, choices)) {
        n++;
        len += s.length;
      }
    const all = sum(trails);
    q('#rv-total').innerHTML = `<div><span class="big">${formatDistance(len)}</span> to cover</div>
      <div class="muted">${n} of ${trails.length} sections included · ${formatDistance(all - len)} removed</div>`;
    renderDetail();
    rows('kind', q('#rv-kinds'));
    rows('surface', q('#rv-surfaces'));
    const names = rows('name', q('#rv-names'));
    q('#rv-names-count').textContent = `(${names} named trails – tap a name to see it on the map)`;
    q('#rv-names-wrap').hidden = names === 0;

    // quick buttons: all sealed / unsealed / unknown surfaces at once
    const chips = q('#rv-groups');
    chips.innerHTML = '';
    const surfaces = [...new Set(trails.map((s) => s.surface))];
    for (const g of ['sealed', 'unsealed', 'unknown'] as SurfaceGroup[]) {
      const members = surfaces.filter((s) => surfaceGroup(s) === g);
      if (!members.length) continue;
      const allOn = members.every((s) => surfaceOn(choices, s));
      const b = document.createElement('button');
      b.className = 'chip' + (allOn ? ' on' : '');
      const what = g === 'unknown' ? 'surface not recorded' : 'all ' + g;
      b.textContent = `${allOn ? '✕ Remove' : '＋ Add'} ${what}`;
      b.title = members.join(', ');
      b.onclick = () => {
        checkpoint();
        for (const s of members) setSurface(choices, trails, s, !allOn);
        lastAction = `<b>${allOn ? 'Removed' : 'Added'}</b> ${what}.`;
        commit();
      };
      chips.appendChild(b);
    }
    renderBar();
  }

  q<HTMLButtonElement>('#rv-next').onclick = next;
  q<HTMLButtonElement>('#rv-reset').onclick = () => {
    if (!confirm('Put every tick-box and every trail back to how it started?')) return;
    checkpoint();
    choices = emptyChoices();
    selected = null;
    lastAction = 'Everything is back to how it started.';
    commit();
  };

  return {
    /** a new area (or fresh data) was loaded */
    areaChanged() {
      const { area, graph } = getState();
      choices = normaliseChoices(area?.choices);
      trails = (graph?.segments ?? []).filter((s) => s.role === 'trail');
      // forget changes to sections that no longer exist (e.g. after "Download again")
      const ids = new Set(trails.map((s) => s.id));
      for (const id of Object.keys(choices.overrides)) if (!ids.has(id)) delete choices.overrides[id];
      selected = null;
      pendingArea = null;
      lastAction = '';
      undoStack.length = 0;
      view.showSelection(null);
      render();
    },
    /** entering / leaving the Review tab */
    setActive(on: boolean) {
      active = on;
      renderBar();
      if (!getState().graph) return;
      // other tabs also show what is removed, so the map always matches your choices
      view.restyle(style);
      if (on) view.highlight(selected);
      else {
        view.highlight(null);
        if (pendingArea) {
          pendingArea = null;
          view.showSelection(null);
          renderDetail();
        }
      }
    },
    tapSegment(s: Segment) {
      if (pendingArea) return; // answer the area question first
      selected = s;
      view.highlight(s);
      lastAction = '';
      if (mode === 'info' || s.role !== 'trail') render();
      else {
        const target = scope === 'trail' ? wholeTrail(s) : [s];
        const what = target.length > 1 ? `the whole of “${esc(nameOf(s))}” (${target.length} sections)` : `this section of “${esc(nameOf(s))}”`;
        act(target, mode === 'add', what);
      }
      root.parentElement!.scrollTop = 0; // the details card sits at the top of the panel
    },
    getChoices: () => choices,
    /** choices were changed from outside (e.g. unreachable trails left out) */
    choicesEdited: () => commit(),
    isIncluded: (s: Segment) => isIncluded(s, choices),
    kindOn: (k: string) => kindOn(choices, k),
  };
}
