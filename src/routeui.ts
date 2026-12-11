import L from 'leaflet';
import { formatDistance } from './geo';
import type { MapView } from './mapview';
import { downloadText, toGpx } from './route/gpx';
import { bearing, buildPlan, pointAt, prepare, type Prepared, type RoutePlan } from './route/plan';
import type { Solution } from './solver/solve';
import type { LatLon, SavedArea, Segment, TrailGraph } from './types';

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);

interface RouteSettings {
  start: LatLon | null;
  finish: LatLon | null;
  differentFinish: boolean;
  allowRoads: boolean;
  /** every = cover every included trail; distance = a run of about targetKm on those trails */
  mode: 'every' | 'distance';
  targetKm: number;
  /** distance mode: how freely the route may leave the included trails */
  links: 'short' | 'none' | 'free';
}
const defaults = (): RouteSettings => ({
  start: null, finish: null, differentFinish: false, allowRoads: true, mode: 'every', targetKm: 10, links: 'short',
});
const LINK_PENALTY = { short: 3, none: Infinity, free: 1 };

interface Deps {
  view: MapView;
  root: HTMLElement;
  getState: () => { area: SavedArea | null; graph: TrailGraph | null };
  isIncluded: (s: Segment) => boolean;
  /** leave these segments out (used when some trails cannot be reached) */
  exclude: (segs: Segment[]) => void;
  save: () => void;
}

const PACE_KEY = 'everytrail.pace';
const COLOURS = { once: '#1a56db', twice: '#e53935', link: '#8e24aa' };

/** "6:30" or "6.5" -> seconds per km */
export function parsePace(text: string): number | null {
  const m = text.trim().match(/^(\d{1,2})(?:[:.](\d{1,2}))?$/);
  if (!m) return null;
  const colon = text.includes(':');
  const secs = colon ? +m[1] * 60 + +(m[2] ?? 0) : parseFloat(text.replace(',', '.')) * 60;
  return secs > 0 ? secs : null;
}
export function formatDuration(seconds: number): string {
  const mins = Math.round(seconds / 60);
  const h = Math.floor(mins / 60);
  return h ? `${h} h ${String(mins % 60).padStart(2, '0')} min` : `${mins} min`;
}

/** Stage 3: start / finish, solve, and show the route */
export function initRoute({ view, root, getState, isIncluded, exclude, save }: Deps) {
  const map = view.map;
  let settings = defaults();
  let active = false;
  let picking: 'start' | 'finish' | null = null;
  let plan: RoutePlan | null = null;
  let solution: Solution | null = null;
  /** set when the route on screen was made for a distance (not "every trail") */
  let made: { targetKm: number; ranOut: boolean } | null = null;
  let worker: Worker | null = null;
  let stale = false;

  root.innerHTML = `
    <div id="rt-setup">
      <div class="seg wideseg" id="rt-mode" role="group" aria-label="What kind of route">
        <button type="button" data-mode="every">Cover every trail</button>
        <button type="button" data-mode="distance">Run a set distance</button>
      </div>
      <div id="rt-dist" hidden>
        <div class="field">
          <label class="grow" for="rt-km" style="margin:0">How far <span class="muted">(km)</span></label>
          <input id="rt-km" type="number" inputmode="decimal" min="0.5" max="200" step="0.5" style="max-width:90px;flex:none">
        </div>
        <div class="field">
          <label class="grow" for="rt-links" style="margin:0">Off the trails <span class="muted">(roads and paths you removed in Review)</span></label>
          <select id="rt-links" style="flex:none">
            <option value="short">Short hops only</option>
            <option value="none">Never</option>
            <option value="free">Whenever handy</option>
          </select>
        </div>
      </div>
      <div class="field">
        <div class="grow"><b>Start</b><div class="muted" id="rt-start-status"></div></div>
        <button id="rt-set-start"></button>
      </div>
      <label class="check"><input type="checkbox" id="rt-diff"><span class="grow">Finish somewhere else <span class="muted">(otherwise loop back to the start)</span></span></label>
      <div class="field" id="rt-finish-row" hidden>
        <div class="grow"><b>Finish</b><div class="muted" id="rt-finish-status"></div></div>
        <button id="rt-set-finish"></button>
      </div>
      <label class="check" id="rt-roads-row"><input type="checkbox" id="rt-roads"><span class="grow">Allow roads as links <span class="muted">(only where it makes the route shorter)</span></span></label>
      <div class="field">
        <label class="grow" for="rt-pace" style="margin:0">My pace <span class="muted">(minutes per km, e.g. 6:30)</span></label>
        <input id="rt-pace" type="text" inputmode="decimal" style="max-width:90px;flex:none">
      </div>
      <button id="rt-solve" class="primary wide">Calculate shortest route</button>
      <div id="rt-msg" class="msg" hidden></div>
    </div>
    <div id="rt-result" hidden>
      <div class="stats" id="rt-stats"></div>
      <div id="rt-quality"></div>
      <div class="player">
        <div class="row">
          <button id="rt-play" class="primary" style="min-width:52px">▶</button>
          <input id="rt-scrub" type="range" min="0" max="1000" step="1" value="0" aria-label="Position along the route">
          <select id="rt-speed" aria-label="Playback speed"><option value="180">Slow</option><option value="75" selected>Normal</option><option value="30">Fast</option></select>
        </div>
        <div id="rt-now" class="muted"></div>
      </div>
      <div class="legend muted">
        <span><i class="lg" style="border-color:${COLOURS.once}"></i>once</span>
        <span><i class="lg" style="border-color:${COLOURS.twice};border-top-width:6px"></i>travelled twice or more</span>
        <span><i class="lg" style="border-top:4px dashed ${COLOURS.link}"></i>link (road / left-out path)</span>
      </div>
      <div id="rt-actions">
        <button id="rt-gpx" class="primary wide">⬇ Download GPX for watch / Strava / Garmin</button>
        <label class="check"><input type="checkbox" id="rt-gpx-turns"><span class="grow">Include a waypoint at every turn <span class="muted">(can clutter some watches)</span></span></label>
      </div>
      <h2>Turn by turn</h2>
      <ol id="rt-steps" class="steps"></ol>
    </div>`;
  const q = <T extends HTMLElement>(sel: string) => root.querySelector(sel) as T;
  const paceInput = q<HTMLInputElement>('#rt-pace');
  paceInput.value = localStorage.getItem(PACE_KEY) || '6:30';

  // ---------- map layers ----------
  const pane = map.createPane('route');
  pane.style.zIndex = '450';
  const renderer = L.canvas({ pane: 'route', padding: 0.3 });
  const routeLayer = L.layerGroup();
  const decoLayer = L.layerGroup(); // arrows + step numbers, rebuilt as you zoom
  const pinLayer = L.layerGroup();
  const progress = L.polyline([], { renderer, color: '#0b1f3a', weight: 7, opacity: 0.55, interactive: false });
  const runner = L.circleMarker([0, 0], { pane: 'markerPane', radius: 8, color: '#fff', weight: 3, fillColor: '#ff6d00', fillOpacity: 1, interactive: false });

  const pin = (p: LatLon, text: string, colour: string) =>
    L.marker(p, {
      interactive: false,
      zIndexOffset: 1000,
      icon: L.divIcon({ className: '', html: `<div class="pin" style="background:${colour}">${text}</div>`, iconSize: [30, 30], iconAnchor: [15, 15] }),
    });

  function drawPins() {
    pinLayer.clearLayers();
    // after solving, show the snapped positions; before, where the user tapped
    const s = plan ? plan.start : settings.start;
    const f = plan ? (plan.loop ? null : plan.end) : settings.differentFinish ? settings.finish : null;
    if (s) pin(s, f ? 'S' : 'S/F', '#1b7f3b').addTo(pinLayer);
    if (f) pin(f, 'F', '#b71c1c').addTo(pinLayer);
  }

  function drawRoute() {
    routeLayer.clearLayers();
    decoLayer.clearLayers();
    if (!plan) return;
    plan.pieces.forEach((pc, i) => {
      const n = plan!.passes[i];
      if (!n) return;
      const style: L.PolylineOptions =
        n > 1
          ? { color: COLOURS.twice, weight: 6.5, opacity: 0.9 }
          : pc.required
            ? { color: COLOURS.once, weight: 4, opacity: 0.9 }
            : { color: COLOURS.link, weight: 4, opacity: 0.9, dashArray: '7 7' };
      const line = L.polyline(pc.coords, { renderer, ...style });
      line.bindPopup(
        `<b>${esc(pc.seg.name || 'Unnamed ' + pc.seg.kind)}</b><br>${esc(pc.seg.kind)} · ${esc(pc.seg.surface)} · ${formatDistance(pc.length)}<br>` +
          (n > 1 ? `<b style="color:${COLOURS.twice}">Travelled ${n} times</b>` : pc.required ? 'Travelled once' : 'Link – travelled once'),
      );
      line.addTo(routeLayer);
    });
    progress.setLatLngs([]).addTo(routeLayer);
    runner.setLatLng(plan.coords[0]).addTo(routeLayer);
    drawDecorations();
  }

  /** Direction arrows and step numbers, thinned out so they never pile up at the current zoom */
  function drawDecorations() {
    decoLayer.clearLayers();
    if (!plan || !active) return;
    const bounds = map.getBounds().pad(0.1);
    const taken = new Set<string>();
    const cell = (pt: L.Point, size: number) => `${Math.round(pt.x / size)}:${Math.round(pt.y / size)}`;
    let count = 0;

    // numbered legs (turn-by-turn steps)
    for (const st of plan.steps) {
      if (count > 250) break;
      if (!bounds.contains(st.at)) continue;
      const key = cell(map.latLngToContainerPoint(st.at), 44);
      if (taken.has(key)) continue;
      taken.add(key);
      count++;
      L.marker(st.at, {
        interactive: false,
        icon: L.divIcon({ className: '', html: `<div class="legno">${st.n}</div>`, iconSize: [26, 18], iconAnchor: [13, 9] }),
      }).addTo(decoLayer);
    }

    // arrows: one per traversal, placed 1/3 of the way along in the direction of travel
    // (so a path walked both ways shows an arrow each way, at different spots)
    const arrowCells = new Set<string>();
    count = 0;
    for (const t of plan.traversals) {
      if (count > 400) break;
      const pc = plan.pieces[t.piece];
      if (pc.length < 15) continue;
      const a = pointAt(plan, t.startDist + pc.length * 0.36);
      if (!bounds.contains(a.point)) continue;
      const px = map.latLngToContainerPoint(a.point);
      const key = cell(px, 30);
      if (arrowCells.has(key) || taken.has(cell(px, 44))) continue;
      arrowCells.add(key);
      count++;
      const b = pointAt(plan, t.startDist + pc.length * 0.36 + 4);
      const deg = bearing(a.point, b.point);
      const colour = plan.passes[t.piece] > 1 ? COLOURS.twice : pc.required ? COLOURS.once : COLOURS.link;
      L.marker(a.point, {
        interactive: false,
        icon: L.divIcon({
          className: '',
          html: `<svg class="arrow" viewBox="0 0 20 20" style="transform:rotate(${deg.toFixed(0)}deg)"><path d="M10 1 L18 17 L10 12.5 L2 17 Z" fill="${colour}" stroke="#fff" stroke-width="1.6" stroke-linejoin="round"/></svg>`,
          iconSize: [20, 20],
          iconAnchor: [10, 10],
        }),
      }).addTo(decoLayer);
    }
  }
  map.on('moveend zoomend', () => {
    if (active && plan) drawDecorations();
  });

  // ---------- playback ----------
  let pos = 0; // metres along the route
  let playing = false;
  let lastFrame = 0;
  const scrub = q<HTMLInputElement>('#rt-scrub');
  const playBtn = q<HTMLButtonElement>('#rt-play');
  let currentStep = -1;

  function seek(d: number, follow = false) {
    if (!plan) return;
    pos = Math.max(0, Math.min(plan.total, d));
    const at = pointAt(plan, pos);
    runner.setLatLng(at.point);
    progress.setLatLngs([...plan.coords.slice(0, at.index + 1), at.point]);
    scrub.value = String(Math.round((pos / plan.total) * 1000));
    // which step are we on?
    let i = currentStep >= 0 && plan.steps[currentStep].startDist <= pos ? currentStep : 0;
    while (i + 1 < plan.steps.length && plan.steps[i + 1].startDist <= pos) i++;
    const st = plan.steps[i];
    q('#rt-now').innerHTML = `<b>${formatDistance(pos)}</b> of ${formatDistance(plan.total)} · step ${st.n}: ${esc(st.text)}`;
    if (i !== currentStep) {
      root.querySelector('.steps li.now')?.classList.remove('now');
      const li = root.querySelector<HTMLElement>(`.steps li[data-i="${i}"]`);
      li?.classList.add('now');
      currentStep = i;
    }
    if (follow && !map.getBounds().pad(-0.15).contains(at.point)) map.panTo(at.point, { animate: true, duration: 0.4 });
  }
  function frame(now: number) {
    if (!playing || !plan) return;
    const dt = Math.min(0.1, (now - lastFrame) / 1000);
    lastFrame = now;
    const wholeRouteSeconds = +q<HTMLSelectElement>('#rt-speed').value;
    seek(pos + (plan.total / wholeRouteSeconds) * dt, true);
    if (pos >= plan.total) setPlaying(false);
    else requestAnimationFrame(frame);
  }
  function setPlaying(on: boolean) {
    playing = on;
    playBtn.textContent = on ? '❚❚' : '▶';
    if (on) {
      if (plan && pos >= plan.total) seek(0);
      lastFrame = performance.now();
      requestAnimationFrame(frame);
    }
  }
  playBtn.onclick = () => setPlaying(!playing);
  scrub.oninput = () => {
    setPlaying(false);
    if (plan) seek((+scrub.value / 1000) * plan.total, true);
  };

  // ---------- results panel ----------
  function paceSeconds() {
    return parsePace(paceInput.value);
  }
  function renderStats() {
    if (!plan || !solution) return;
    const pace = paceSeconds();
    const pct = (x: number) => `${((x / plan!.total) * 100).toFixed(0)}%`;
    if (made) {
      const onTrail = plan.total - plan.repeated - plan.linkLength;
      const miss = Math.abs(plan.total - made.targetKm * 1000) / (made.targetKm * 1000);
      q('#rt-stats').innerHTML = `
        <div><span class="big">${formatDistance(plan.total)}</span><span class="muted">route (you asked for ${made.targetKm} km)</span></div>
        <div><span class="big">${pace ? formatDuration((plan.total / 1000) * pace) : '–'}</span><span class="muted">${pace ? 'at ' + esc(paceInput.value) + ' per km' : 'enter a pace like 6:30'}</span></div>
        <div><span class="big" style="color:${COLOURS.once}">${formatDistance(onTrail)}</span><span class="muted">fresh trail (${pct(onTrail)})</span></div>
        <div><span class="big" style="color:${COLOURS.link}">${formatDistance(plan.linkLength)}</span><span class="muted">off the trails (${pct(plan.linkLength)})</span></div>
        <div><span class="big" style="color:${COLOURS.twice}">${formatDistance(plan.repeated)}</span><span class="muted">repeated ground (${pct(plan.repeated)})</span></div>`;
      q('#rt-quality').innerHTML =
        (made.ranOut
          ? `<div class="badge warn"><b>This is every trail you can reach here</b> – there is not enough for ${made.targetKm} km. Add trails in Review, or pick a bigger area.</div>`
          : miss > 0.05
            ? `<div class="badge warn"><b>Closest route found.</b> The trails near your start do not add up to exactly ${made.targetKm} km.</div>`
            : `<div class="badge good"><b>A ${(plan.total / 1000).toFixed(1)} km run, ${pct(onTrail + plan.repeated)} on your trails.</b> A good route, not the only one – move the start for a different one.</div>`) +
        `<div class="muted">✓ Checked: the route is one continuous line${plan.loop ? ' back to the start' : ' from start to finish'}.</div>`;
      return;
    }
    q('#rt-stats').innerHTML = `
      <div><span class="big">${formatDistance(plan.total)}</span><span class="muted">total route</span></div>
      <div><span class="big" style="color:${COLOURS.twice}">${formatDistance(plan.repeated)}</span><span class="muted">repeated ground (${pct(plan.repeated)})</span></div>
      <div><span class="big">${pace ? formatDuration((plan.total / 1000) * pace) : '–'}</span><span class="muted">${pace ? 'at ' + esc(paceInput.value) + ' per km' : 'enter a pace like 6:30'}</span></div>
      <div><span class="big">${formatDistance(plan.requiredLength)}</span><span class="muted">trails covered${plan.linkLength > 0.5 ? ` + ${formatDistance(plan.linkLength)} of links` : ''}</span></div>`;
    const gap = solution.length - solution.lowerBound;
    const checked = `<div class="muted">✓ Checked: every included segment is in the route, and the route is one continuous line${plan.loop ? ' back to the start' : ' from start to finish'}.</div>`;
    q('#rt-quality').innerHTML = solution.exact
      ? `<div class="badge good"><b>Provably the shortest route.</b> ${
          solution.groups > 1 ? 'Your trails were in separate groups, but the answer matches the best that is mathematically possible.' : 'All your included trails join up, so the solver could find the exact answer.'
        }</div>${checked}`
      : `<div class="badge warn"><b>Good route, but not guaranteed to be the very shortest.</b>
          Your included trails${solution.startDetached ? ' and start/finish' : ''} form ${solution.groups} separate groups, so the solver had to estimate the best way to link them.
          It is at most <b>${formatDistance(gap)}</b> (${((gap / solution.lowerBound) * 100).toFixed(1)}%) longer than the best possible route.</div>${checked}`;
  }
  q('#rt-gpx').onclick = () => {
    if (!plan) return;
    const area = getState().area?.name || 'Every Trail route';
    const name = `${area} – ${made ? 'trail run' : 'every trail'} (${(plan.total / 1000).toFixed(1)} km)`;
    const file = area.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'route';
    downloadText(`${file}-${made ? (plan.total / 1000).toFixed(1).replace('.', '-') + 'km-trail-run' : 'every-trail'}.gpx`, toGpx(plan, name, q<HTMLInputElement>('#rt-gpx-turns').checked), 'application/gpx+xml');
  };
  paceInput.oninput = () => {
    localStorage.setItem(PACE_KEY, paceInput.value);
    renderStats();
  };

  function renderSteps() {
    const ol = q('#rt-steps');
    ol.innerHTML = '';
    if (!plan) return;
    const frag = document.createDocumentFragment();
    plan.steps.forEach((st, i) => {
      const li = document.createElement('li');
      li.dataset.i = String(i);
      li.innerHTML = `<span class="no">${st.n}</span><span class="grow">${esc(st.text)}${
        st.repeat ? ` <span class="tag rep">repeat</span>` : ''
      }${st.link ? ` <span class="tag lnk">link</span>` : ''}</span><span class="num">${formatDistance(st.dist)}</span>`;
      li.onclick = () => {
        setPlaying(false);
        seek(st.startDist);
        map.setView(st.at, Math.max(map.getZoom(), 17));
      };
      frag.appendChild(li);
    });
    const li = document.createElement('li');
    li.innerHTML = `<span class="no">🏁</span><span class="grow">${plan.loop ? 'Back at the start' : 'Arrive at the finish'}</span><span class="num">${formatDistance(plan.total)}</span>`;
    frag.appendChild(li);
    ol.appendChild(frag);
  }

  function showResult(prep: Prepared, sol: Solution, forDistance: typeof made = null) {
    solution = sol;
    made = forDistance;
    plan = buildPlan(prep, sol);
    stale = false;
    q('#rt-result').hidden = false;
    currentStep = -1;
    renderStats();
    renderSteps();
    drawRoute();
    drawPins();
    seek(0);
    map.fitBounds(L.latLngBounds(plan.coords).pad(0.05));
    onResult(plan);
  }
  let onResult: (plan: RoutePlan | null) => void = () => {};

  function clearResult() {
    setPlaying(false);
    plan = null;
    solution = null;
    q('#rt-result').hidden = true;
    routeLayer.clearLayers();
    decoLayer.clearLayers();
    drawPins();
    onResult(null);
  }

  // ---------- setup panel ----------
  function message(html: string, kind: '' | 'error' | 'warn' = '') {
    const m = q('#rt-msg');
    m.hidden = !html;
    m.className = 'msg ' + kind;
    m.innerHTML = html;
  }
  function renderSetup() {
    q('#rt-start-status').textContent = picking === 'start' ? 'Tap the map where you will start…' : settings.start ? 'Set ✓ (snaps to the nearest path)' : 'Not set yet';
    q('#rt-set-start').textContent = picking === 'start' ? 'Cancel' : settings.start ? 'Move' : 'Set on map';
    q<HTMLInputElement>('#rt-diff').checked = settings.differentFinish;
    q('#rt-finish-row').hidden = !settings.differentFinish;
    q('#rt-finish-status').textContent = picking === 'finish' ? 'Tap the map where you will finish…' : settings.finish ? 'Set ✓' : 'Not set yet';
    q('#rt-set-finish').textContent = picking === 'finish' ? 'Cancel' : settings.finish ? 'Move' : 'Set on map';
    q<HTMLInputElement>('#rt-roads').checked = settings.allowRoads;
    const dist = settings.mode === 'distance';
    for (const b of root.querySelectorAll<HTMLElement>('#rt-mode button')) b.classList.toggle('on', b.dataset.mode === settings.mode);
    q('#rt-dist').hidden = !dist;
    q('#rt-roads-row').hidden = dist; // distance mode has its own "off the trails" setting
    if (document.activeElement !== q('#rt-km')) q<HTMLInputElement>('#rt-km').value = String(settings.targetKm);
    q<HTMLSelectElement>('#rt-links').value = settings.links;
    q('#rt-solve').textContent = dist ? `Make my ${settings.targetKm} km route` : 'Calculate shortest route';
    const ready = !!settings.start && (!settings.differentFinish || !!settings.finish);
    q<HTMLButtonElement>('#rt-solve').disabled = !ready || !!worker;
    map.getContainer().style.cursor = picking ? 'crosshair' : '';
  }
  function changed() {
    const { area } = getState();
    if (area) area.routeSettings = settings;
    save();
    if (plan) {
      clearResult();
      message('Settings changed – press the button to update the route.', 'warn');
    }
    drawPins();
    renderSetup();
  }
  const pick = (which: 'start' | 'finish') => {
    picking = picking === which ? null : which;
    if (picking) onPickStart();
    renderSetup();
  };
  let onPickStart: () => void = () => {};
  q('#rt-set-start').onclick = () => pick('start');
  q('#rt-set-finish').onclick = () => pick('finish');
  q<HTMLInputElement>('#rt-diff').onchange = (e) => {
    settings.differentFinish = (e.target as HTMLInputElement).checked;
    changed();
  };
  q<HTMLInputElement>('#rt-roads').onchange = (e) => {
    settings.allowRoads = (e.target as HTMLInputElement).checked;
    changed();
  };

  for (const b of root.querySelectorAll<HTMLElement>('#rt-mode button'))
    b.onclick = () => {
      settings.mode = b.dataset.mode as RouteSettings['mode'];
      changed();
    };
  q<HTMLInputElement>('#rt-km').oninput = (e) => {
    const km = parseFloat((e.target as HTMLInputElement).value);
    if (!(km > 0)) return;
    settings.targetKm = Math.min(200, km);
    changed();
  };
  q<HTMLSelectElement>('#rt-links').onchange = (e) => {
    settings.links = (e.target as HTMLSelectElement).value as RouteSettings['links'];
    changed();
  };

  q('#rt-solve').onclick = () => {
    const { graph } = getState();
    if (!graph || !settings.start) return;
    const dist = settings.mode === 'distance' ? { targetKm: settings.targetKm, links: settings.links } : null;
    let prep: Prepared;
    try {
      prep = prepare(graph, {
        isIncluded,
        start: settings.start,
        finish: settings.differentFinish ? settings.finish : null,
        allowRoads: dist ? dist.links !== 'none' : settings.allowRoads,
        snapToTrails: dist?.links === 'none',
      });
    } catch (e) {
      message(esc(e instanceof Error ? e.message : String(e)), 'error');
      return;
    }
    if (!prep.problem.edges.some((e) => e.required)) {
      message('No trails are included. Go back to Review and tick some.', 'warn');
      return;
    }
    clearResult();
    message(`<span class="spinner"></span>${dist ? `Finding a good ${dist.targetKm} km route…` : 'Working out the shortest route…'}`);
    worker = new Worker(new URL('./solver/worker.ts', import.meta.url), { type: 'module' });
    renderSetup();
    const done = () => {
      worker?.terminate();
      worker = null;
      renderSetup();
    };
    worker.onerror = () => {
      done();
      message('The route calculation failed unexpectedly. Please try again.', 'error');
    };
    worker.onmessage = (ev) => {
      done();
      const r = ev.data;
      if (r.ok && r.problems.length === 0) {
        const far = Math.max(prep.startSnap, prep.endSnap);
        message(far > 60 ? `Note: your start or finish was ${formatDistance(far)} from the nearest path, so it was moved onto that path.` : '', 'warn');
        showResult(prep, r.solution, dist && { targetKm: dist.targetKm, ranOut: !!r.ranOut });
      } else if (r.ok) {
        message('The route failed its own safety check (' + esc(r.problems.join('; ')) + '). Please report this.', 'error');
      } else if (r.unreachable) {
        const segs = [...new Set((r.unreachable as number[]).map((i) => prep.pieces[i].seg))];
        const len = segs.reduce((t, s) => t + s.length, 0);
        message(
          `<b>${segs.length} included segment${segs.length > 1 ? 's' : ''} (${formatDistance(len)}) can't be reached</b> from your start on foot${
            settings.allowRoads ? '' : ' without using roads'
          }. They are highlighted on the map.<button id="rt-drop">Leave them out and try again</button>`,
          'error',
        );
        view.highlightMany(segs);
        q('#rt-drop').onclick = () => {
          view.highlightMany([]);
          exclude(segs);
          message('');
          q<HTMLButtonElement>('#rt-solve').click();
        };
      } else message(esc(r.message || 'The route could not be calculated.'), 'error');
    };
    worker.postMessage({
      problem: prep.problem,
      distance: dist ? { target: dist.targetKm * 1000, linkPenalty: LINK_PENALTY[dist.links] } : undefined,
    });
  };

  return {
    areaChanged() {
      const { area } = getState();
      settings = { ...defaults(), ...((area?.routeSettings as Partial<RouteSettings>) ?? {}) };
      picking = null;
      clearResult();
      message('');
      renderSetup();
    },
    setActive(on: boolean) {
      active = on;
      if (!on) {
        picking = null;
        setPlaying(false);
        routeLayer.remove();
        decoLayer.remove();
        pinLayer.remove();
      } else {
        routeLayer.addTo(map);
        decoLayer.addTo(map);
        pinLayer.addTo(map);
        drawPins();
        drawDecorations();
        if (stale) {
          stale = false;
          message('Your trail choices changed – press Calculate to update the route.', 'warn');
        }
      }
      renderSetup();
    },
    /** the review choices changed: any route on screen is out of date */
    invalidate() {
      if (plan) {
        clearResult();
        stale = true;
      }
    },
    /** returns true if the tap was used to place the start / finish */
    mapTapped(at: L.LatLng): boolean {
      if (!active || !picking) return false;
      const p: LatLon = [at.lat, at.lng];
      if (picking === 'start') settings.start = p;
      else settings.finish = p;
      picking = null;
      changed();
      message('');
      return true;
    },
    isPicking: () => picking !== null,
    onPickStart(fn: () => void) {
      onPickStart = fn;
    },
    onResult(fn: (plan: RoutePlan | null) => void) {
      onResult = fn;
    },
    getPlan: () => plan,
    actionsEl: () => q('#rt-actions'),
  };
}
