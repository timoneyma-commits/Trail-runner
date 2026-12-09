import type { RoutePlan } from './plan';

const xml = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' })[c]!);
const f = (n: number) => n.toFixed(6);

/**
 * GPX file for a watch or for Strava / Garmin Connect ("import route / course").
 * One continuous track in walking order. Turn waypoints are optional because
 * some watches get cluttered by hundreds of them.
 */
export function toGpx(plan: RoutePlan, name: string, withTurns: boolean): string {
  const out: string[] = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<gpx version="1.1" creator="Every Trail" xmlns="http://www.topografix.com/GPX/1/1">',
    `  <metadata><name>${xml(name)}</name><desc>${xml(`${(plan.total / 1000).toFixed(2)} km covering every chosen trail. Map data © OpenStreetMap contributors.`)}</desc></metadata>`,
  ];
  if (withTurns)
    for (const st of plan.steps)
      out.push(`  <wpt lat="${f(st.at[0])}" lon="${f(st.at[1])}"><name>${st.n}</name><desc>${xml(st.text)}</desc></wpt>`);
  out.push(`  <trk><name>${xml(name)}</name><type>running</type><trkseg>`);
  let last = '';
  for (const c of plan.coords) {
    const line = `    <trkpt lat="${f(c[0])}" lon="${f(c[1])}"/>`;
    if (line !== last) out.push(line); // skip exact duplicates where pieces join
    last = line;
  }
  out.push('  </trkseg></trk>', '</gpx>', '');
  return out.join('\n');
}

export function downloadText(filename: string, text: string, mime: string) {
  const url = URL.createObjectURL(new Blob([text], { type: mime }));
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}
