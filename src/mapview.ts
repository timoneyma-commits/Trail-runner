import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import { formatDistance } from './geo';
import type { Boundary, LatLon, Segment } from './types';

export const KIND_COLOURS: Record<string, string> = {
  path: '#2e7d32',
  footway: '#1565c0',
  track: '#8d5524',
  steps: '#c62828',
  bridleway: '#6a1b9a',
  'shared path': '#00838f',
  'pedestrian street': '#ef6c00',
  'footway (roadside)': '#7986cb',
  'footway (road crossing)': '#9fa8da',
};
export const CONNECTOR_COLOUR = '#8a938d';
export const kindColour = (kind: string) => KIND_COLOURS[kind] ?? '#455a64';

export function defaultStyle(s: Segment): L.PolylineOptions {
  const trail = s.role === 'trail';
  return {
    color: trail ? kindColour(s.kind) : CONNECTOR_COLOUR,
    weight: trail ? 3.5 : 1.5,
    opacity: trail ? 0.95 : 0.6,
    dashArray: trail ? undefined : '4 5',
  };
}
/** Faded look used behind a calculated route */
export function fadedStyle(s: Segment): L.PolylineOptions {
  return { color: s.role === 'trail' ? '#607d8b' : CONNECTOR_COLOUR, weight: 1.5, opacity: 0.45, dashArray: s.role === 'trail' ? undefined : '4 5' };
}
export const EXCLUDED_STYLE: L.PolylineOptions = { color: '#b23c3c', weight: 2.5, opacity: 0.85, dashArray: '2 7' };

export class MapView {
  map: L.Map;
  private renderer = L.canvas({ padding: 0.3, tolerance: 8 });
  private boundaryLayer = L.layerGroup();
  private segmentLayer = L.layerGroup();
  private drawLayer = L.layerGroup();
  private drawPoints: LatLon[] = [];
  private drawing = false;
  segmentLines = new Map<string, L.Polyline>();
  onDrawChange: (points: number) => void = () => {};

  constructor(el: HTMLElement) {
    this.map = L.map(el, { zoomControl: false, preferCanvas: true }).setView([-31.96, 115.832], 13);
    L.control.zoom({ position: 'topright' }).addTo(this.map);
    L.control.scale({ imperial: false, position: 'bottomright' }).addTo(this.map);
    L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
      maxZoom: 19,
      attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
    }).addTo(this.map);
    this.boundaryLayer.addTo(this.map);
    this.segmentLayer.addTo(this.map);
    this.drawLayer.addTo(this.map);
    this.selectionLayer.addTo(this.map);
    this.map.on('click', (e) => {
      if (!this.drawing) return this.onMapClick(e.latlng);
      this.drawPoints.push([e.latlng.lat, e.latlng.lng]);
      this.redrawDraft();
    });
  }

  /** Call after the panel changes size so the map fills its space */
  resized() {
    this.map.invalidateSize();
  }

  flyTo(lat: number, lon: number) {
    this.map.setView([lat, lon], 15);
  }

  showBoundary(b: Boundary | null, fit = true) {
    this.boundaryLayer.clearLayers();
    if (!b) return;
    const layer = L.geoJSON(b as any, {
      style: { color: '#1f5f3a', weight: 2.5, dashArray: '8 6', fillColor: '#1f5f3a', fillOpacity: 0.05 },
      interactive: false,
    });
    layer.addTo(this.boundaryLayer);
    if (fit) this.map.fitBounds(layer.getBounds(), { padding: [20, 20] });
  }

  /** What happens when a line is tapped (set by the app) */
  onSegmentClick: (s: Segment, at: L.LatLng) => void = () => {};
  private styleFn: (s: Segment) => L.PolylineOptions = defaultStyle;
  private segs = new Map<string, Segment>();
  private highlightLayer = L.layerGroup();

  showSegments(segments: Segment[], styleFn: (s: Segment) => L.PolylineOptions = defaultStyle) {
    this.segmentLayer.clearLayers();
    this.segmentLines.clear();
    this.segs.clear();
    this.styleFn = styleFn;
    this.highlightLayer.addTo(this.map);
    this.highlight(null);
    // connectors first so trails are drawn on top
    const ordered = [...segments].sort((x, y) => Number(x.role === 'trail') - Number(y.role === 'trail'));
    for (const s of ordered) {
      const line = L.polyline(s.coords, { renderer: this.renderer, ...styleFn(s) });
      line.on('click', (e) => {
        if (this.drawing) return;
        L.DomEvent.stopPropagation(e);
        this.onSegmentClick(s, e.latlng);
      });
      line.addTo(this.segmentLayer);
      this.segmentLines.set(s.id, line);
      this.segs.set(s.id, s);
    }
  }

  /** Re-apply colours after choices change (all segments, or just the ones given) */
  restyle(styleFn?: (s: Segment) => L.PolylineOptions, ids?: Iterable<string>) {
    if (styleFn) this.styleFn = styleFn;
    for (const id of ids ?? this.segs.keys()) {
      const s = this.segs.get(id);
      if (s) this.segmentLines.get(id)?.setStyle(this.styleFn(s));
    }
  }

  /** Put a yellow glow behind one segment (or remove it with null) */
  highlight(s: Segment | null) {
    this.highlightLayer.clearLayers();
    if (s)
      L.polyline(s.coords, { renderer: this.renderer, color: '#ffd600', weight: 11, opacity: 0.75, interactive: false })
        .addTo(this.highlightLayer)
        .bringToBack();
  }

  /** Glow behind several segments at once (e.g. a whole trail, or ones that cannot be reached) */
  highlightMany(segs: Segment[], colour = '#ff1744', fit = true) {
    this.highlightLayer.clearLayers();
    for (const s of segs)
      L.polyline(s.coords, { renderer: this.renderer, color: colour, weight: 12, opacity: 0.6, interactive: false }).addTo(this.highlightLayer);
    if (fit && segs.length) this.map.fitBounds(L.latLngBounds(segs.flatMap((s) => s.coords)).pad(0.5), { maxZoom: 17 });
  }

  /** Show a selection shape (or clear it with null) */
  showSelection(b: Boundary | null) {
    this.selectionLayer.clearLayers();
    if (b) L.geoJSON(b as any, { style: { color: '#d81b60', weight: 2.5, fillColor: '#d81b60', fillOpacity: 0.1 }, interactive: false }).addTo(this.selectionLayer);
  }
  private selectionLayer = L.layerGroup();

  // ---- "Find trails": a light overview of natural-surface trails, separate from the planning layers ----
  private foundLayer = L.layerGroup();
  private foundLines: { spot: number; certain: boolean; line: L.Polyline }[] = [];
  private foundStyle = (certain: boolean, selected: boolean): L.PolylineOptions => ({
    color: selected ? '#e65100' : '#2e7d32',
    weight: selected ? 4.5 : 3,
    opacity: 0.95,
    dashArray: certain ? undefined : '6 5',
  });
  showFound(lines: { spot: number; certain: boolean; coords: LatLon[] }[], onClick: (spot: number) => void) {
    this.foundLayer.clearLayers();
    this.foundLines = lines.map((l) => {
      const line = L.polyline(l.coords, { renderer: this.renderer, ...this.foundStyle(l.certain, false) });
      line.on('click', (e) => {
        if (this.drawing) return;
        L.DomEvent.stopPropagation(e);
        onClick(l.spot);
      });
      line.addTo(this.foundLayer);
      return { spot: l.spot, certain: l.certain, line };
    });
  }
  selectFound(spot: number | null) {
    for (const l of this.foundLines) {
      l.line.setStyle(this.foundStyle(l.certain, l.spot === spot));
      if (l.spot === spot) l.line.bringToFront();
    }
  }
  /** Swap between the trail overview and the planning layers (boundary + segments) */
  setFindMode(on: boolean) {
    const set = (layer: L.Layer, show: boolean) => (show ? layer.addTo(this.map) : layer.remove());
    set(this.foundLayer, on);
    set(this.boundaryLayer, !on);
    set(this.segmentLayer, !on);
    set(this.highlightLayer, !on);
    set(this.selectionLayer, !on);
  }
  fitBox(south: number, west: number, north: number, east: number, maxZoom = 16) {
    this.map.fitBounds([[south, west], [north, east]], { padding: [30, 30], maxZoom, animate: false });
  }

  /** Taps on empty map (not on a line) */
  onMapClick: (at: L.LatLng) => void = () => {};

  popup(at: L.LatLngExpression, html: string) {
    L.popup().setLatLng(at).setContent(html).openOn(this.map);
  }
  closePopup() {
    this.map.closePopup();
  }

  clearSegments() {
    this.segmentLayer.clearLayers();
    this.segmentLines.clear();
    this.segs.clear();
    this.highlightLayer.clearLayers();
  }

  // ---- drawing your own boundary ----
  startDrawing() {
    this.drawing = true;
    this.drawPoints = [];
    this.map.getContainer().style.cursor = 'crosshair';
    this.redrawDraft();
  }
  undoDrawPoint() {
    this.drawPoints.pop();
    this.redrawDraft();
  }
  /** Ends drawing; returns the polygon, or null if there were fewer than 3 points */
  finishDrawing(): Boundary | null {
    const pts = this.drawPoints;
    this.cancelDrawing();
    if (pts.length < 3) return null;
    const ring = pts.map(([lat, lon]) => [lon, lat]);
    ring.push(ring[0]);
    return { type: 'Polygon', coordinates: [ring] };
  }
  cancelDrawing() {
    this.drawing = false;
    this.drawPoints = [];
    this.drawLayer.clearLayers();
    this.map.getContainer().style.cursor = '';
  }
  private redrawDraft() {
    this.drawLayer.clearLayers();
    const pts = this.drawPoints;
    if (pts.length >= 2)
      L.polygon(pts, { color: '#d81b60', weight: 2.5, fillOpacity: 0.08, interactive: false }).addTo(this.drawLayer);
    for (const p of pts)
      L.circleMarker(p, { radius: 6, color: '#d81b60', fillColor: '#fff', fillOpacity: 1, weight: 2.5, interactive: false }).addTo(this.drawLayer);
    this.onDrawChange(pts.length);
  }
}

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);

export function segmentPopup(s: Segment): string {
  const role =
    s.role === 'trail'
      ? ''
      : `<br><i>${s.inside ? 'Road' : 'Outside the boundary'} – only used as a link if it shortens the route</i>`;
  return `<b>${esc(s.name || 'Unnamed ' + s.kind)}</b><br>Type: ${esc(s.kind)}<br>Surface: ${esc(s.surface)}<br>Length: ${formatDistance(s.length)}${role}`;
}
