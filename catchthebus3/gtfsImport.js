// Imports the static GTFS (stops, routes, trips, stop_times) published by reclaim.city (ODbL 1.0).
// Usage: node src/gtfsImport.js [path-to-zip | folder-with-txt-files | https-url]
const fs = require('fs');
const path = require('path');
const db = require('./db');

const DEFAULT_URL = 'https://github.com/reclaimchennai/apsrtc/raw/main/data/apsrtc-gtfs.zip';
const NEED = ['stops', 'routes', 'trips', 'stop_times'];

function* csvRows(text) {
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  let row = [], f = '', q = false;
  for (let i = 0, n = text.length; i < n; i++) {
    const c = text[i];
    if (q) { if (c === '"') { if (text[i + 1] === '"') { f += '"'; i++; } else q = false; } else f += c; }
    else if (c === '"') q = true;
    else if (c === ',') { row.push(f); f = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      row.push(f); f = '';
      if (row.length > 1 || row[0] !== '') yield row;
      row = [];
    } else f += c;
  }
  if (f !== '' || row.length) { row.push(f); yield row; }
}
function* records(text) {
  const it = csvRows(text), head = it.next().value || [];
  const H = {}; head.forEach((h, i) => H[h.trim()] = i);
  for (const r of it) yield (k) => (H[k] === undefined ? '' : (r[H[k]] || '').trim());
}
function readFiles(src) {
  const out = {};
  if (fs.statSync(src).isDirectory()) NEED.forEach(n => out[n] = fs.readFileSync(path.join(src, n + '.txt'), 'utf8'));
  else {
    const AdmZip = require('adm-zip'), z = new AdmZip(src);
    NEED.forEach(n => { const e = z.getEntry(n + '.txt'); if (!e) throw new Error(`${n}.txt not found in ${src}`); out[n] = e.getData().toString('utf8'); });
  }
  return out;
}

async function importGtfs(src = DEFAULT_URL) {
  if (/^https?:\/\//.test(src)) {
    console.log('Downloading', src);
    const res = await fetch(src, { redirect: 'follow' });
    if (!res.ok) throw new Error(`Download failed: HTTP ${res.status}`);
    src = path.join(path.dirname(db.file), 'apsrtc-gtfs.zip');
    fs.mkdirSync(path.dirname(src), { recursive: true });
    fs.writeFileSync(src, Buffer.from(await res.arrayBuffer()));
  }
  const files = readFiles(src), counts = {};
  db.tx(() => {
    ['gtfs_stop_times', 'gtfs_trips', 'gtfs_routes', 'gtfs_stops'].forEach(t => db.exec(`DELETE FROM ${t}`));
    let st = db.prepare('INSERT OR REPLACE INTO gtfs_stops VALUES (?,?,?,?)'); counts.stops = 0;
    for (const g of records(files.stops)) {
      const lat = Number(g('stop_lat')), lng = Number(g('stop_lon'));
      if (g('stop_id') && g('stop_lat') !== '' && Number.isFinite(lat) && Number.isFinite(lng)) { st.run(g('stop_id'), g('stop_name') || null, lat, lng); counts.stops++; }
    }
    st = db.prepare('INSERT OR REPLACE INTO gtfs_routes VALUES (?,?,?,?)'); counts.routes = 0;
    for (const g of records(files.routes)) if (g('route_id')) { st.run(g('route_id'), g('route_short_name') || null, g('route_long_name') || null, g('route_desc') || null); counts.routes++; }
    st = db.prepare('INSERT OR REPLACE INTO gtfs_trips VALUES (?,?,?,?)'); counts.trips = 0;
    for (const g of records(files.trips)) if (g('trip_id')) { st.run(g('trip_id'), g('route_id') || null, g('trip_headsign') || null, g('trip_short_name') || null); counts.trips++; }
    st = db.prepare('INSERT OR REPLACE INTO gtfs_stop_times VALUES (?,?,?,?)'); counts.stop_times = 0;
    for (const g of records(files.stop_times)) {
      const seq = parseInt(g('stop_sequence'), 10);
      if (g('trip_id') && g('stop_id') && Number.isFinite(seq)) { st.run(g('trip_id'), seq, g('stop_id'), g('arrival_time') || g('departure_time') || null); counts.stop_times++; }
    }
    db.prepare('INSERT OR REPLACE INTO meta VALUES (?,?)').run('static_imported_at', new Date().toISOString());
    db.prepare('INSERT OR REPLACE INTO meta VALUES (?,?)').run('static_counts', JSON.stringify(counts));
  });
  require('./busService').clearCaches?.();
  console.log('Imported', counts);
  return counts;
}

module.exports = { importGtfs, csvRows };
if (require.main === module) importGtfs(process.argv[2]).catch(e => { console.error('Import failed:', e.message); process.exit(1); });
