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
    this.map.on('click', (e) => {
      if (!this.drawing) return;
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

  showSegments(segments: Segment[]) {
    this.segmentLayer.clearLayers();
    this.segmentLines.clear();
    // connectors first so trails are drawn on top
    const ordered = [...segments].sort((x, y) => Number(x.role === 'trail') - Number(y.role === 'trail'));
    for (const s of ordered) {
      const trail = s.role === 'trail';
      const line = L.polyline(s.coords, {
        renderer: this.renderer,
        color: trail ? kindColour(s.kind) : CONNECTOR_COLOUR,
        weight: trail ? 3.5 : 1.5,
        opacity: trail ? 0.95 : 0.6,
        dashArray: trail ? undefined : '4 5',
      });
      line.bindPopup(() => segmentPopup(s));
      line.addTo(this.segmentLayer);
      this.segmentLines.set(s.id, line);
    }
  }

  clearSegments() {
    this.segmentLayer.clearLayers();
    this.segmentLines.clear();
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
