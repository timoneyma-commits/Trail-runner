import './style.css';
import { formatDistance } from './geo';
import { buildGraph } from './graph/build';
import { CONNECTOR_COLOUR, fadedStyle, kindColour, MapView, segmentPopup } from './mapview';
import { initReview } from './review';
import { initRoute } from './routeui';
import { toggleSegment, trailsOnlyChoices } from './choices';
import { initFind } from './findui';
import { kindIncludedByDefault } from './osm/classify';
import { OsmError } from './osm/errors';
import { searchPlaces, type PlaceMatch } from './osm/nominatim';
import { BOUNDARY_BUFFER_M, fetchWays } from './osm/overpass';
import { deleteArea, getArea, listAreas, saveArea } from './store';
import type { Boundary, SavedArea, TrailGraph } from './types';

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);

const view = new MapView($('map'));
const state: { area: SavedArea | null; graph: TrailGraph | null } = { area: null, graph: null };
const LAST_KEY = 'everytrail.lastArea';

// ---------- tabs ----------
type Tab = 'find' | 'area' | 'review' | 'route';
let currentTab: Tab = 'area';
const tabButtons = [...document.querySelectorAll<HTMLButtonElement>('#tabs button')];
function showTab(tab: Tab) {
  currentTab = tab;
  for (const b of tabButtons) b.classList.toggle('active', b.dataset.tab === tab);
  for (const t of ['find', 'area', 'review', 'route']) $('tab-' + t).hidden = t !== tab;
  view.closePopup();
  find.setActive(tab === 'find');
  review.setActive(tab === 'review');
  route.setActive(tab === 'route');
  if (tab === 'route' && route.getPlan()) view.restyle(fadedStyle);
  $('panel-body').scrollTop = 0;
}
for (const b of tabButtons) b.onclick = () => showTab(b.dataset.tab as Tab);

const tabButton = (tab: Tab) => tabButtons.find((b) => b.dataset.tab === tab)!;

const find = initFind({
  view,
  root: $('tab-find'),
  plan: (area) => void openArea(area),
});
const review = initReview({
  next: () => showTab('route'),
  bar: $('review-bar'),
  drawShape: (done, end) => startDraw(done, end),
  view,
  root: $('tab-review'),
  getState: () => state,
  save: () => {
    if (state.area) void saveArea(state.area).catch(() => {});
    route.invalidate();
  },
});
const route = initRoute({
  view,
  root: $('tab-route'),
  getState: () => state,
  isIncluded: (s) => review.isIncluded(s),
  exclude: (segs) => {
    const c = review.getChoices();
    for (const s of segs) if (review.isIncluded(s)) toggleSegment(c, s);
    review.choicesEdited();
  },
  save: () => {
    if (state.area) void saveArea(state.area).catch(() => {});
  },
});
route.onResult((plan) => {
  if (currentTab !== 'route') return;
  if (plan) view.restyle(fadedStyle); // fade the trails so the route stands out
  else review.setActive(false); // back to the normal colours
});
// on a phone, shrink the panel while you tap the map to place the start / finish
route.onPickStart(() => {
  if (matchMedia('(max-width: 760px)').matches) {
    $('panel').classList.add('collapsed');
    setTimeout(() => view.resized(), 250);
  }
});
const afterPick = () => {
  $('panel').classList.remove('collapsed');
  setTimeout(() => view.resized(), 250);
};
view.onSegmentClick = (s, at) => {
  if (route.mapTapped(at)) afterPick();
  else if (currentTab === 'review') review.tapSegment(s);
  else if (!(currentTab === 'route' && route.getPlan())) view.popup(at, segmentPopup(s));
};
view.onMapClick = (at) => {
  if (route.mapTapped(at)) afterPick();
};

function onAreaLoaded() {
  tabButton('review').disabled = tabButton('route').disabled = false;
  review.areaChanged();
  route.areaChanged();
  review.setActive(currentTab === 'review');
}
function onAreaClosed() {
  tabButton('review').disabled = tabButton('route').disabled = true;
  showTab('area');
}

// ---------- messages ----------
function showMessage(html: string, kind: '' | 'error' | 'warn' = '', retry?: () => void) {
  const m = $('message');
  m.hidden = false;
  m.className = kind;
  m.innerHTML = html;
  if (retry) {
    const b = document.createElement('button');
    b.textContent = 'Retry';
    b.onclick = retry;
    m.appendChild(b);
  }
}
const busy = (text: string) => showMessage(`<span class="spinner"></span>${esc(text)}`);
const hideMessage = () => ($('message').hidden = true);
const errorText = (e: unknown) =>
  e instanceof OsmError ? e.message : 'Something unexpected went wrong. Please try again.';

// ---------- place search ----------
$('search-form').addEventListener('submit', async (ev) => {
  ev.preventDefault();
  const q = $<HTMLInputElement>('search-input').value;
  if (!q.trim()) return;
  $('results').innerHTML = '';
  busy('Searching…');
  try {
    const matches = await searchPlaces(q);
    hideMessage();
    renderResults(matches);
  } catch (e) {
    showMessage(esc(errorText(e)), 'error');
  }
});

function renderResults(matches: PlaceMatch[]) {
  const ul = $('results');
  ul.innerHTML = '';
  if (!matches.length) {
    showMessage('No places found with that name. Try adding the city or country, or draw your own boundary.', 'warn');
    return;
  }
  for (const m of matches) {
    const li = document.createElement('li');
    const b = document.createElement('button');
    b.className = 'pick';
    b.innerHTML = `<span class="t">${esc(m.name)}</span><span class="s">${esc(m.type)}${
      m.boundary ? '' : ' · no outline in OpenStreetMap – tap to go there, then draw your own boundary'
    }</span>`;
    b.onclick = () => {
      if (m.boundary) {
        ul.innerHTML = '';
        void openArea({ id: 'osm:' + m.id, name: m.name.split(',').slice(0, 2).join(','), boundary: m.boundary, createdAt: Date.now() });
      } else view.flyTo(m.lat, m.lon);
    };
    li.appendChild(b);
    ul.appendChild(li);
  }
}

// ---------- drawing a shape on the map (new boundary, or selecting trails in Review) ----------
let drawDone: (b: Boundary) => void = () => {};
let drawEnded: () => void = () => {};
function startDraw(onDone: (b: Boundary) => void, onEnd: () => void = () => {}) {
  drawDone = onDone;
  drawEnded = onEnd;
  $('draw-bar').hidden = false;
  $('panel').classList.add('collapsed');
  setTimeout(() => view.resized(), 250);
  view.startDrawing();
}
$('go-find').onclick = () => showTab('find');
$('draw-start').onclick = () =>
  startDraw((boundary) => {
    const name = (prompt('Name this area', 'My area') || 'My area').trim();
    void openArea({ id: 'drawn:' + Date.now(), name, boundary, createdAt: Date.now() });
  });
view.onDrawChange = (n) => {
  $('draw-hint').textContent =
    n === 0 ? 'Tap the map to add corner points' : n < 3 ? `${n} point${n > 1 ? 's' : ''} – keep going` : `${n} points – tap Finish when done`;
  $<HTMLButtonElement>('draw-finish').disabled = n < 3;
  $<HTMLButtonElement>('draw-undo').disabled = n === 0;
};
const endDrawUi = () => {
  $('draw-bar').hidden = true;
  $('panel').classList.remove('collapsed');
  setTimeout(() => view.resized(), 250);
  drawEnded();
};
$('draw-undo').onclick = () => view.undoDrawPoint();
$('draw-cancel').onclick = () => {
  view.cancelDrawing();
  endDrawUi();
};
$('draw-finish').onclick = () => {
  const boundary = view.finishDrawing();
  endDrawUi();
  if (boundary) drawDone(boundary);
};

// ---------- open an area: fetch (or reuse saved) trails, build the graph, draw ----------
async function openArea(area: SavedArea, forceRefresh = false) {
  // reuse a saved copy (and its trail data) if we already have this area
  const saved = await getArea(area.id).catch(() => undefined);
  if (saved) area = saved;
  state.area = area;
  state.graph = null;
  $('summary').hidden = true;
  onAreaClosed();
  view.clearSegments();
  view.showBoundary(area.boundary);

  if (!area.ways || forceRefresh) {
    try {
      area.ways = await fetchWays(area.boundary, busy);
      area.fetchedAt = Date.now();
    } catch (e) {
      showMessage(esc(errorText(e)), 'error', () => void openArea(area, forceRefresh));
      return;
    }
  }
  await saveArea(area).catch(() => showMessage('Could not save this area on your device (storage may be full or blocked). It will still work for now.', 'warn'));
  localStorage.setItem(LAST_KEY, area.id);
  hideMessage();

  state.graph = buildGraph(area.ways, area.boundary);
  // opened from "Find trails": begin with just the natural-surface trails ticked
  if (area.trailsOnly && !area.choices) {
    area.choices = trailsOnlyChoices(state.graph.segments);
    void saveArea(area).catch(() => {});
  }
  view.showSegments(state.graph.segments);
  renderSummary();
  onAreaLoaded();
  void renderSaved();
}

function renderSummary() {
  const { area, graph } = state;
  if (!area || !graph) return;
  const trails = graph.segments.filter((s) => s.role === 'trail');
  const byKind = new Map<string, { n: number; len: number }>();
  for (const s of trails) {
    const k = byKind.get(s.kind) ?? { n: 0, len: 0 };
    k.n++;
    k.len += s.length;
    byKind.set(s.kind, k);
  }
  const total = trails.reduce((t, s) => t + s.length, 0);
  const connectors = graph.segments.length - trails.length;
  const rows = [...byKind.entries()]
    .sort((x, y) => y[1].len - x[1].len)
    .map(
      ([kind, v]) =>
        `<tr><td><span class="swatch" style="background:${kindColour(kind)}"></span>${esc(kind)}${
          kindIncludedByDefault(kind) ? '' : ' <span class="muted">(off by default)</span>'
        }</td><td class="n">${v.n}</td><td class="n">${formatDistance(v.len)}</td></tr>`,
    )
    .join('');
  const when = area.fetchedAt ? new Date(area.fetchedAt).toLocaleDateString() : '';
  const el = $('summary');
  el.hidden = false;
  el.innerHTML = `
    <h2>${esc(area.name)}</h2>
    <div class="big">${formatDistance(total)} of trails</div>
    <div class="muted">${trails.length} segments inside the boundary. Tap any line on the map for its name, type, surface and length.</div>
    ${area.trailsOnly ? '<div class="note" style="margin-bottom:10px">Opened from <b>Find trails</b>: paved paths start switched off (red dots on the map). Put any back in Review.</div>' : ''}
    <button class="primary wide" id="go-review">Next: review the trails →</button>
    <table class="kinds">${rows}</table>
    <div class="muted" style="margin-top:8px"><span class="swatch" style="background:${CONNECTOR_COLOUR}"></span>${connectors} grey dashed links (roads, and paths just outside the boundary). Never required – only used if they make the route shorter.</div>
    <div class="note"><b>Trails that cross the boundary</b> are cut at the boundary line. Only the part inside has to be covered; the part outside is kept for ${BOUNDARY_BUFFER_M} m as an optional link.<br><b>Left out completely:</b> motorways and trunk roads, and anything tagged private or no access.</div>
    <div class="muted" style="margin-top:10px">Trail data saved on this device${when ? ' on ' + when : ''}. <button class="link" id="refresh">Download again</button></div>`;
  $('refresh').onclick = () => void openArea(area, true);
  $('go-review').onclick = () => showTab('review');
}

// ---------- saved areas ----------
async function renderSaved() {
  const areas = await listAreas().catch(() => []);
  $('saved-wrap').hidden = areas.length === 0;
  const ul = $('saved');
  ul.innerHTML = '';
  for (const a of areas) {
    const li = document.createElement('li');
    const b = document.createElement('button');
    b.className = 'pick';
    b.innerHTML = `<span class="t">${esc(a.name)}</span><span class="s">${a.id.startsWith('drawn:') ? 'Drawn boundary' : a.id.startsWith('found:') ? 'From Find trails' : 'From place search'}${state.area?.id === a.id ? ' · open now' : ''}</span>`;
    b.onclick = () => void openArea(a);
    const d = document.createElement('button');
    d.className = 'del';
    d.textContent = '✕';
    d.title = 'Delete this saved area';
    d.onclick = async () => {
      if (!confirm(`Delete "${a.name}" and its saved choices from this device?`)) return;
      await deleteArea(a.id);
      if (state.area?.id === a.id) {
        state.area = null;
        state.graph = null;
        view.clearSegments();
        view.showBoundary(null);
        onAreaClosed();
        $('summary').hidden = true;
        localStorage.removeItem(LAST_KEY);
      }
      void renderSaved();
    };
    li.append(b, d);
    ul.appendChild(li);
  }
}

// ---------- phone: collapse / expand the bottom panel ----------
$('panel-toggle').onclick = () => {
  $('panel').classList.toggle('collapsed');
  setTimeout(() => view.resized(), 250);
};

// ---------- start-up: reopen the last area ----------
(async () => {
  await renderSaved();
  const last = localStorage.getItem(LAST_KEY);
  const area = last ? await getArea(last).catch(() => undefined) : undefined;
  if (area) void openArea(area);
  else showTab('find'); // first visit: start by showing where the trails are
})();
