import { fetchTrailTiles } from './find/tiles';
import { buildFindQuery, groupSpots, MIN_SPOT_M, parseFind, type FoundWay, type Green, type TrailSpot } from './find/trails';
import { boundaryBBox, formatDistance, hullBoundary, type BBox } from './geo';
import type { MapView } from './mapview';
import { OsmError } from './osm/errors';
import { searchPlaces, type PlaceMatch } from './osm/nominatim';
import { overpassJson } from './osm/overpass';
import type { SavedArea } from './types';

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);
const STRICT_KEY = 'everytrail.find.strict';
/** how far past the outermost trails the planning boundary is drawn */
const PLAN_MARGIN_M = 60;

interface Deps {
  view: MapView;
  root: HTMLElement;
  /** hand a spot over to the planner (step 1 onwards) */
  plan: (area: SavedArea) => void;
}

/** Step 0: show where the natural-surface trails are in a town or city, grouped into spots */
export function initFind({ view, root, plan }: Deps) {
  let found: { ways: FoundWay[]; greens: Green[] } | null = null;
  let spots: TrailSpot[] = [];
  let hiddenSmall = 0;
  let selected: TrailSpot | null = null;
  let active = false;
  let strict = localStorage.getItem(STRICT_KEY) === '1';

  root.innerHTML = `
    <div id="fd-detail"></div>
    <p class="muted" style="margin:0 0 12px">Not sure where to run? See where the <b>dirt, gravel and grass trails</b> are in a town or city – paved footpaths are left out. Then pick a spot and plan a route through it.</p>
    <form id="fd-form">
      <label for="fd-input">Town, suburb or city</label>
      <div class="row">
        <input id="fd-input" type="search" placeholder="e.g. Fremantle" autocomplete="off" enterkeyhint="search" />
        <button type="submit" class="primary">Search</button>
      </div>
    </form>
    <ul id="fd-places" class="list"></ul>
    <button id="fd-here" type="button" class="primary wide">Find trails in this map view</button>
    <button id="fd-locate" type="button" class="wide">📍 Move the map to where I am</button>
    <label class="check"><input id="fd-strict" type="checkbox" /><span class="grow">Only trails confirmed as unsealed<br><span class="muted">Leaves out paths and tracks where nobody has recorded the surface (dashed on the map). Most of those are dirt, but some are paved.</span></span></label>
    <div id="fd-msg" class="msg" hidden></div>
    <div id="fd-summary"></div>
    <ul id="fd-spots" class="list"></ul>`;
  const q = <T extends HTMLElement>(sel: string) => root.querySelector(sel) as T;
  q<HTMLInputElement>('#fd-strict').checked = strict;

  function message(html: string, kind: '' | 'error' | 'warn' = '', retry?: () => void) {
    const m = q('#fd-msg');
    m.hidden = false;
    m.className = 'msg ' + kind;
    m.innerHTML = html;
    if (retry) {
      const b = document.createElement('button');
      b.textContent = 'Retry';
      b.onclick = retry;
      m.appendChild(b);
    }
  }
  const busy = (text: string) => message(`<span class="spinner"></span>${esc(text)}`);

  // ---------- searching ----------
  async function findInView() {
    const b = view.map.getBounds();
    const bb: BBox = { south: b.getSouth(), west: b.getWest(), north: b.getNorth(), east: b.getEast() };
    q('#fd-places').innerHTML = '';
    const fail = (e: unknown, kind: 'error' | 'warn') =>
      message(esc(e instanceof OsmError ? e.message : 'Something unexpected went wrong. Please try again.'), kind, kind === 'error' ? () => void findInView() : undefined);
    try {
      // ready-made map tiles first: quick, and not affected when the trail servers are overloaded
      found = await fetchTrailTiles(bb, busy);
    } catch (e) {
      if (e instanceof OsmError && e.kind === 'toolarge') return fail(e, 'warn');
      try {
        found = parseFind(await overpassJson(buildFindQuery(bb), (m) => busy(m.replace('the trails', 'trails in this view'))));
      } catch (e2) {
        return fail(e2, e2 instanceof OsmError && e2.kind === 'toolarge' ? 'warn' : 'error');
      }
    }
    q('#fd-msg').hidden = true;
    regroup();
  }

  /** (re)build the spots from the downloaded trails – also used when the "confirmed only" setting changes */
  function regroup() {
    if (!found) return;
    const ways = strict ? found.ways.filter((w) => w.certain) : found.ways;
    const all = groupSpots(ways, found.greens, 0);
    spots = all.filter((s) => s.length >= MIN_SPOT_M);
    spots.forEach((s, i) => (s.id = i));
    hiddenSmall = all.length - spots.length;
    selected = null;
    view.showFound(
      spots.flatMap((s) => s.ways.map((w) => ({ spot: s.id, certain: w.certain, coords: w.coords }))),
      (id) => select(spots[id], false),
    );
    render();
  }

  function select(spot: TrailSpot | null, zoom: boolean) {
    selected = spot;
    view.selectFound(spot ? spot.id : null);
    if (spot && zoom) view.fitBox(spot.bb.south, spot.bb.west, spot.bb.north, spot.bb.east);
    renderDetail();
    for (const li of q('#fd-spots').children) li.classList.toggle('sel', (li as HTMLElement).dataset.id === String(spot?.id));
    if (spot) root.parentElement!.scrollTop = 0;
  }

  const confirmed = (s: TrailSpot) => {
    const pct = Math.round((s.certainLength / s.length) * 100);
    return pct >= 99 ? 'surface confirmed' : pct <= 0 ? 'surface not recorded' : `${pct}% surface confirmed`;
  };

  function renderDetail() {
    const el = q('#fd-detail');
    if (!selected) {
      el.innerHTML = '';
      return;
    }
    const s = selected;
    const names = s.trailNames.filter((n) => n !== s.name).slice(0, 5);
    el.innerHTML = `<div class="card">
      <b>${esc(s.name)}</b><br>
      ${formatDistance(s.length)} of trail · ${confirmed(s)}
      ${names.length ? `<br><span class="muted">Includes ${names.map(esc).join(', ')}${s.trailNames.length > names.length + 1 ? ' and more' : ''}</span>` : ''}
      <button type="button" class="primary wide" id="fd-plan">Plan a route here →</button>
      <div class="muted" style="margin-top:6px">Downloads every path in this spot. Paved paths start switched off; you can put them back in Review.</div>
    </div>`;
    q('#fd-plan').onclick = () =>
      plan({
        // same spot -> same id, so coming back reuses the saved copy and your choices
        id: `found:${((s.bb.south + s.bb.north) / 2).toFixed(4)},${((s.bb.west + s.bb.east) / 2).toFixed(4)}`,
        name: s.name,
        boundary: hullBoundary(s.ways.flatMap((w) => w.coords), PLAN_MARGIN_M),
        createdAt: Date.now(),
        trailsOnly: true,
      });
  }

  function render() {
    renderDetail();
    const total = spots.reduce((t, s) => t + s.length, 0);
    q('#fd-summary').innerHTML = !found
      ? ''
      : spots.length
        ? `<h2>${spots.length} trail spot${spots.length === 1 ? '' : 's'} · ${formatDistance(total)}</h2>
           <div class="muted">Biggest first. Tap one here or on the map.${hiddenSmall ? ` ${hiddenSmall} scrap${hiddenSmall === 1 ? '' : 's'} shorter than ${MIN_SPOT_M} m not shown.` : ''}</div>
           <div class="legend muted" style="margin-top:8px"><span><i class="lg lg-trail"></i>unsealed surface recorded</span><span><i class="lg lg-maybe"></i>surface not recorded</span></div>`
        : `<div class="msg warn">No trails found in this view${strict ? ' with a confirmed unsealed surface – try unticking the box above' : ''}. Try moving or zooming the map out a little.</div>`;
    const ul = q('#fd-spots');
    ul.innerHTML = '';
    for (const s of spots) {
      const li = document.createElement('li');
      li.dataset.id = String(s.id);
      const b = document.createElement('button');
      b.className = 'pick';
      b.innerHTML = `<span class="t">${esc(s.name)}</span><span class="s">${formatDistance(s.length)} · ${confirmed(s)}</span>`;
      b.onclick = () => select(s, true);
      li.appendChild(b);
      ul.appendChild(li);
    }
  }

  // ---------- controls ----------
  q<HTMLFormElement>('#fd-form').addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const text = q<HTMLInputElement>('#fd-input').value;
    if (!text.trim()) return;
    const ul = q('#fd-places');
    ul.innerHTML = '';
    busy('Searching…');
    let matches: PlaceMatch[];
    try {
      matches = await searchPlaces(text);
    } catch (e) {
      message(esc(e instanceof OsmError ? e.message : 'Something unexpected went wrong. Please try again.'), 'error');
      return;
    }
    if (!matches.length) {
      message('No places found with that name. Try adding the city or country, or just move the map there yourself.', 'warn');
      return;
    }
    q('#fd-msg').hidden = true;
    for (const m of matches) {
      const li = document.createElement('li');
      const b = document.createElement('button');
      b.className = 'pick';
      b.innerHTML = `<span class="t">${esc(m.name)}</span><span class="s">${esc(m.type)}</span>`;
      b.onclick = () => {
        if (m.boundary) {
          const bb = boundaryBBox(m.boundary);
          view.fitBox(bb.south, bb.west, bb.north, bb.east, 14);
        } else view.map.setView([m.lat, m.lon], 13, { animate: false });
        void findInView();
      };
      li.appendChild(b);
      ul.appendChild(li);
    }
  });
  q('#fd-here').onclick = () => void findInView();
  q('#fd-locate').onclick = () => {
    if (!navigator.geolocation) return message('This browser cannot share your location. Move the map yourself, or search for your town.', 'warn');
    busy('Finding where you are…');
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        view.map.setView([pos.coords.latitude, pos.coords.longitude], 13, { animate: false });
        void findInView();
      },
      () => message('Could not get your location (permission may be switched off). Move the map yourself, or search for your town.', 'warn'),
      { timeout: 15000, maximumAge: 300000 },
    );
  };
  q<HTMLInputElement>('#fd-strict').onchange = (ev) => {
    strict = (ev.target as HTMLInputElement).checked;
    localStorage.setItem(STRICT_KEY, strict ? '1' : '0');
    regroup();
  };

  return {
    setActive(on: boolean) {
      if (on === active) return;
      active = on;
      view.setFindMode(on);
    },
  };
}
