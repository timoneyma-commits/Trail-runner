import {
  isIncluded, kindOn, normaliseChoices, setKind, setSurface, surfaceGroup, surfaceOn, toggleSegment,
  emptyChoices, type Choices, type SurfaceGroup,
} from './choices';
import { formatDistance } from './geo';
import { defaultStyle, EXCLUDED_STYLE, kindColour, type MapView } from './mapview';
import type { SavedArea, Segment, TrailGraph } from './types';

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);

interface Deps {
  next: () => void;
  view: MapView;
  root: HTMLElement;
  getState: () => { area: SavedArea | null; graph: TrailGraph | null };
  save: () => void;
}

/** Stage 2: check the trails, include / exclude them one by one or in bulk */
export function initReview({ view, root, getState, save, next }: Deps) {
  let choices: Choices = emptyChoices();
  let trails: Segment[] = [];
  let selected: Segment | null = null;
  let active = false;

  root.innerHTML = `
    <div id="rv-total" class="totalbar"></div>
    <p class="muted">Tap a trail on the map to leave it out or put it back. Trails you leave out stay available as links between the others – they just don't have to be covered.</p>
    <div id="rv-detail"></div>
    <h2>By type</h2><div id="rv-kinds"></div>
    <h2>By surface</h2>
    <div class="chips" id="rv-groups"></div>
    <div id="rv-surfaces"></div>
    <div class="legend muted">
      <span><i class="lg lg-in"></i>included (coloured by type)</span>
      <span><i class="lg lg-out"></i>left out</span>
      <span><i class="lg lg-con"></i>road / outside link</span>
    </div>
    <button id="rv-next" class="primary wide">Next: plan the route →</button>
    <button id="rv-reset" class="wide">Undo all my changes for this area</button>`;
  const q = <T extends HTMLElement>(sel: string) => root.querySelector(sel) as T;

  const style = (s: Segment) => (s.role !== 'trail' || isIncluded(s, choices) ? defaultStyle(s) : EXCLUDED_STYLE);

  function commit(changedIds?: string[]) {
    const { area } = getState();
    if (area) area.choices = choices;
    save();
    if (active) view.restyle(style, changedIds);
    render();
  }

  function totals() {
    let n = 0, len = 0;
    for (const s of trails)
      if (isIncluded(s, choices)) {
        n++;
        len += s.length;
      }
    return { n, len };
  }

  /** rows of tick-boxes for one attribute (type or surface) */
  function rows(attr: 'kind' | 'surface', el: HTMLElement) {
    const groups = new Map<string, Segment[]>();
    for (const s of trails) {
      const arr = groups.get(s[attr]);
      if (arr) arr.push(s);
      else groups.set(s[attr], [s]);
    }
    const sum = (a: Segment[]) => a.reduce((t, s) => t + s.length, 0);
    el.innerHTML = '';
    for (const [value, segs] of [...groups].sort((x, y) => sum(y[1]) - sum(x[1]))) {
      const inc = segs.filter((s) => isIncluded(s, choices));
      const label = document.createElement('label');
      label.className = 'check';
      const cb = document.createElement('input');
      cb.type = 'checkbox';
      cb.checked = inc.length === segs.length;
      cb.indeterminate = inc.length > 0 && inc.length < segs.length;
      cb.onchange = () => {
        (attr === 'kind' ? setKind : setSurface)(choices, trails, value, cb.checked);
        commit();
      };
      const sw = attr === 'kind' ? `<span class="swatch" style="background:${kindColour(value)}"></span>` : '';
      const span = document.createElement('span');
      span.className = 'grow';
      span.innerHTML = `${sw}${esc(value)}`;
      const num = document.createElement('span');
      num.className = 'num';
      num.textContent = `${formatDistance(sum(inc))} of ${formatDistance(sum(segs))}`;
      label.append(cb, span, num);
      el.appendChild(label);
    }
  }

  function renderDetail() {
    const el = q('#rv-detail');
    if (!selected) {
      el.innerHTML = '';
      return;
    }
    const s = selected;
    const isTrail = s.role === 'trail';
    const inc = isIncluded(s, choices);
    el.innerHTML = `<div class="card">
      <b>${esc(s.name || 'Unnamed ' + s.kind)}</b>
      <div>Type: ${esc(s.kind)} · Surface: ${esc(s.surface)} · Length: ${formatDistance(s.length)}</div>
      <div class="status ${inc ? 'in' : 'out'}">${
        isTrail
          ? inc
            ? '✓ Included – must be covered'
            : '✕ Left out – only used as a link'
          : (s.inside ? 'Road' : 'Outside the boundary') + ' – only ever used as a link'
      }</div>
      ${isTrail ? `<button id="rv-toggle">${inc ? 'Leave it out' : 'Put it back'}</button>` : ''}
    </div>`;
    const btn = el.querySelector<HTMLButtonElement>('#rv-toggle');
    if (btn)
      btn.onclick = () => {
        toggleSegment(choices, s);
        commit([s.id]);
      };
  }

  function render() {
    const t = totals();
    const all = trails.reduce((x, s) => x + s.length, 0);
    q('#rv-total').innerHTML = `<div><span class="big">${formatDistance(t.len)}</span> to cover</div>
      <div class="muted">${t.n} of ${trails.length} segments · ${formatDistance(all - t.len)} left out</div>`;
    renderDetail();
    rows('kind', q('#rv-kinds'));
    rows('surface', q('#rv-surfaces'));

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
      b.textContent = `${allOn ? '✓' : '＋'} ${g === 'unknown' ? 'not recorded' : 'all ' + g}`;
      b.title = members.join(', ');
      b.onclick = () => {
        for (const s of members) setSurface(choices, trails, s, !allOn);
        commit();
      };
      chips.appendChild(b);
    }
  }

  q<HTMLButtonElement>('#rv-next').onclick = next;
  q<HTMLButtonElement>('#rv-reset').onclick = () => {
    if (!confirm('Put every tick-box and every tapped trail back to how it started?')) return;
    choices = emptyChoices();
    commit();
  };

  return {
    /** a new area (or fresh data) was loaded */
    areaChanged() {
      const { area, graph } = getState();
      choices = normaliseChoices(area?.choices);
      trails = (graph?.segments ?? []).filter((s) => s.role === 'trail');
      // forget taps on segments that no longer exist (e.g. after "Download again")
      const ids = new Set(trails.map((s) => s.id));
      for (const id of Object.keys(choices.overrides)) if (!ids.has(id)) delete choices.overrides[id];
      selected = null;
      render();
    },
    /** entering / leaving the Review tab */
    setActive(on: boolean) {
      active = on;
      if (!getState().graph) return;
      // other tabs also show what is left out, so the map always matches your choices
      view.restyle(style);
      if (!on) view.highlight(null);
      else view.highlight(selected);
    },
    tapSegment(s: Segment) {
      selected = s;
      view.highlight(s);
      if (s.role === 'trail') {
        toggleSegment(choices, s);
        commit([s.id]);
      } else renderDetail();
      root.parentElement!.scrollTop = 0; // the details card sits at the top of the panel
    },
    getChoices: () => choices,
    /** choices were changed from outside (e.g. unreachable trails left out) */
    choicesEdited: () => commit(),
    isIncluded: (s: Segment) => isIncluded(s, choices),
    kindOn: (k: string) => kindOn(choices, k),
  };
}
