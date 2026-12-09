const db = require('./db');
const geo = require('./geo');
const feed = require('./feed');
const { LIVE_SEC, OFFLINE_SEC, POLL_MS } = feed.config;

const Q = {
  trip: db.prepare('SELECT t.trip_id, t.route_id, t.headsign, t.short_name, r.short_name rs, r.long_name rl, r.desc_text rd FROM gtfs_trips t LEFT JOIN gtfs_routes r ON r.route_id = t.route_id WHERE t.trip_id = ?'),
  route: db.prepare('SELECT route_id, short_name rs, long_name rl, desc_text rd FROM gtfs_routes WHERE route_id = ?'),
  first: db.prepare('SELECT s.name FROM gtfs_stop_times st JOIN gtfs_stops s ON s.stop_id = st.stop_id WHERE st.trip_id = ? ORDER BY st.seq ASC LIMIT 1'),
  last: db.prepare('SELECT s.name FROM gtfs_stop_times st JOIN gtfs_stops s ON s.stop_id = st.stop_id WHERE st.trip_id = ? ORDER BY st.seq DESC LIMIT 1'),
  atSeq: db.prepare('SELECT s.name FROM gtfs_stop_times st JOIN gtfs_stops s ON s.stop_id = st.stop_id WHERE st.trip_id = ? AND st.seq >= ? ORDER BY st.seq ASC LIMIT 1'),
  stops: db.prepare('SELECT st.seq, st.stop_id, s.name, s.lat, s.lng, st.arr FROM gtfs_stop_times st LEFT JOIN gtfs_stops s ON s.stop_id = st.stop_id WHERE st.trip_id = ? ORDER BY st.seq'),
  stopName: db.prepare('SELECT name FROM gtfs_stops WHERE stop_id = ?'),
  allStops: db.prepare('SELECT stop_id, name, lat, lng FROM gtfs_stops'),
  vo: db.prepare('SELECT vkey, hidden, note FROM vehicle_overrides'),
  ro: db.prepare('SELECT route_id, alias, hidden FROM route_overrides')
};

const TYPES = [[/palle\s*velugu/i, 'Palle Velugu'], [/ultra\s*deluxe/i, 'Ultra Deluxe'], [/super\s*luxury/i, 'Super Luxury'], [/metro\s*express/i, 'Metro Express'],
  [/metro\s*luxury/i, 'Metro Luxury'], [/city\s*ordinary/i, 'City Ordinary'], [/express/i, 'Express'], [/ordinary/i, 'Ordinary']];
const TYPE_LIST = [...TYPES.map(t => t[1]).filter((v, i, a) => a.indexOf(v) === i), 'Unclassified'];
// The feed has no explicit bus-type field; type is inferred from route/trip text and is "Unclassified" when nothing matches.
const classify = text => { for (const [re, n] of TYPES) if (re.test(text || '')) return n; return 'Unclassified'; };

let tripCache = new Map(), routeCache = new Map(), endCache = new Map(), stopNameCache = new Map(), stopsAll = null;
let vHidden = new Set(), vNote = new Map(), rAlias = new Map(), rHidden = new Set();
function clearCaches() { tripCache = new Map(); routeCache = new Map(); endCache = new Map(); stopNameCache = new Map(); stopsAll = null; }
function loadOverrides() {
  const v = Q.vo.all(), r = Q.ro.all();
  vHidden = new Set(v.filter(x => x.hidden).map(x => x.vkey)); vNote = new Map(v.filter(x => x.note).map(x => [x.vkey, x.note]));
  rAlias = new Map(r.filter(x => x.alias).map(x => [x.route_id, x.alias])); rHidden = new Set(r.filter(x => x.hidden).map(x => x.route_id));
}
loadOverrides();

const trip = id => { if (!id) return null; if (!tripCache.has(id)) tripCache.set(id, Q.trip.get(id) || null); return tripCache.get(id); };
const route = id => { if (!id) return null; if (!routeCache.has(id)) routeCache.set(id, Q.route.get(id) || null); return routeCache.get(id); };
const stopName = id => { if (!id) return null; if (!stopNameCache.has(id)) { const r = Q.stopName.get(id); stopNameCache.set(id, r ? r.name : null); } return stopNameCache.get(id); };
function ends(tripId) {
  if (!endCache.has(tripId)) { const a = Q.first.get(tripId), b = Q.last.get(tripId); endCache.set(tripId, { from: a ? a.name : null, to: b ? b.name : null }); }
  return endCache.get(tripId);
}
const vkey = v => v.label || v.plate || v.id;

function freshness(age) { return age <= LIVE_SEC ? 'live' : age <= OFFLINE_SEC ? 'stale' : 'offline'; }
function statusOf(fresh, delayMin, cs) {
  if (fresh === 'offline') return 'Offline';
  if (fresh === 'stale') return 'Stale';
  if (delayMin !== null && delayMin >= 5) return 'Delayed';
  return cs === 'STOPPED_AT' ? 'At stop' : 'Live';
}

function derive(v, now) {
  const tripId = v.tripId || feed.state.labelTrip.get(v.label || '') || null;
  const t = trip(tripId), routeId = v.routeId || (t && t.route_id) || null, r = t ? t : route(routeId);
  const age = v.ts ? Math.max(0, now - v.ts) : null, fresh = age === null ? 'offline' : freshness(age);
  let next = null, nextName = null, etaMin = null, delayMin = null;
  const tu = tripId ? feed.state.tripStops.get(tripId) : null;
  if (tu && tu.length) {
    next = tu.find(s => v.seq === null || s.seq === null || s.seq >= v.seq) || null;
    if (next) {
      nextName = stopName(next.stopId);
      if (next.time !== null) { const d = next.time - now; if (d > -120) etaMin = Math.max(0, Math.round(d / 60)); }
      if (next.delay !== null) delayMin = Math.round(next.delay / 60);
    }
  }
  if (!nextName && t && v.seq !== null) { const row = Q.atSeq.get(t.trip_id, v.seq); nextName = row ? row.name : null; } // name only, no invented ETA
  const e = t ? ends(t.trip_id) : { from: null, to: null };
  const routeName = routeId ? (rAlias.get(routeId) || (r && (r.rl || r.rs)) || null) : null;
  const text = r ? `${r.rl || ''} ${r.rd || ''} ${r.rs || ''} ${t ? t.headsign || '' : ''}` : '';
  return {
    id: v.id, label: v.label, plate: v.plate, reg: v.label || v.plate || null, lat: +v.lat.toFixed(5), lng: +v.lng.toFixed(5),
    bearing: v.bearing, speedKmh: v.speedKmh, gpsTime: v.ts, ageSec: age, fresh, status: statusOf(fresh, delayMin, v.currentStatus),
    tripId, routeId, hasTrip: !!t, matchedBy: v.tripId ? 'trip' : (tripId ? 'label' : null),
    route: routeName, routeShort: r ? r.rs || null : null, headsign: t ? t.headsign || null : null,
    from: e.from, to: (t && t.headsign) || e.to, type: classify(text),
    nextStop: nextName, nextStopId: next ? next.stopId : null, etaMin, etaAt: next && next.time ? next.time : null, delayMin,
    currentStatus: v.currentStatus, hasEta: etaMin !== null
  };
}

function isHidden(v, d) { return vHidden.has(vkey(v)) || (d.routeId && rHidden.has(d.routeId)); }
const norm = s => (s || '').toString().toLowerCase().trim();

function feedMeta(now = Math.floor(Date.now() / 1000)) {
  const f = feed.state.feed, age = f.feedTimestamp ? Math.max(0, now - f.feedTimestamp) : null;
  let st = 'ok';
  if (!f.lastSuccess) st = f.lastAttempt ? 'down' : 'starting';
  else if (f.consecutiveFailures >= 3) st = 'down';
  else if (f.consecutiveFailures > 0) st = 'degraded';
  else if (age !== null && age > 120) st = 'delayed'; // polling works but the upstream positions stopped advancing
  return { state: st, lastSuccess: f.lastSuccess, feedTimestamp: f.feedTimestamp, feedAgeSec: age, failures: f.consecutiveFailures, lastError: f.lastError, warnings: f.warnings, pollMs: POLL_MS, liveSec: LIVE_SEC, offlineSec: OFFLINE_SEC, version: feed.state.version, upstream: f.upstreamStatus };
}

function listVehicles({ q, dest, from, type, status, includeHidden } = {}) {
  const now = Math.floor(Date.now() / 1000), all = [], counts = { Live: 0, Delayed: 0, 'At stop': 0, Stale: 0, Offline: 0 };
  for (const v of feed.state.vehicles.values()) {
    const d = derive(v, now);
    if (!includeHidden && isHidden(v, d)) continue;
    all.push(d); counts[d.status]++;
  }
  const nq = norm(q), nd = norm(dest), nf = norm(from);
  const out = all.filter(d =>
    (!nq || [d.label, d.plate, d.id].some(x => norm(x).includes(nq))) &&
    (!nd || [d.to, d.headsign, d.route].some(x => norm(x).includes(nd))) &&
    (!nf || norm(d.from).includes(nf)) && (!type || d.type === type) && (!status || d.status === status));
  return { vehicles: out, total: out.length, feedTotal: all.length, counts, meta: feedMeta(now) };
}

function getVehicle(id) {
  const v = feed.state.vehicles.get(id) || [...feed.state.vehicles.values()].find(x => norm(x.label) === norm(id) || norm(x.plate) === norm(id));
  if (!v) return null;
  const now = Math.floor(Date.now() / 1000), d = derive(v, now);
  if (isHidden(v, d)) return null;
  let stops = [];
  if (d.tripId && d.hasTrip) {
    const tu = new Map((feed.state.tripStops.get(d.tripId) || []).map(s => [s.seq, s]));
    stops = Q.stops.all(d.tripId).map(s => {
      const u = tu.get(s.seq);
      return { seq: s.seq, stopId: s.stop_id, name: s.name, lat: s.lat, lng: s.lng, scheduled: s.arr, passed: v.seq !== null ? s.seq < v.seq : null,
        etaAt: u && u.time ? u.time : null, etaMin: u && u.time && u.time - now > -120 ? Math.max(0, Math.round((u.time - now) / 60)) : null, delayMin: u && u.delay !== null ? Math.round(u.delay / 60) : null };
    });
  }
  return { ...d, note: vNote.get(vkey(v)) || null, stops, meta: feedMeta(now) };
}

function nearbyStops(lat, lng, limit = 6) {
  if (!stopsAll) stopsAll = Q.allStops.all().map(s => ({ stopId: s.stop_id, name: s.name, lat: s.lat, lng: s.lng }));
  return stopsAll.map(s => ({ ...s, distanceKm: +geo.haversine({ lat, lng }, s).toFixed(1) })).sort((a, b) => a.distanceKm - b.distanceKm).slice(0, limit);
}

function popularRoutes(limit = 12) {
  const g = new Map();
  for (const x of listVehicles().vehicles) {
    if (!x.routeId) continue;
    const e = g.get(x.routeId) || { routeId: x.routeId, name: x.route, from: x.from, to: x.to, count: 0 };
    e.count++; g.set(x.routeId, e);
  }
  return [...g.values()].sort((a, b) => b.count - a.count).slice(0, limit);
}

/* ---- admin ---- */
function summary() {
  const l = listVehicles({ includeHidden: true }), now = Math.floor(Date.now() / 1000);
  let withTrip = 0, hidden = 0;
  for (const v of feed.state.vehicles.values()) { const d = derive(v, now); if (d.hasTrip) withTrip++; if (isHidden(v, d)) hidden++; }
  const sc = db.prepare("SELECT value FROM meta WHERE key='static_counts'").get(), si = db.prepare("SELECT value FROM meta WHERE key='static_imported_at'").get();
  return { totalBuses: l.feedTotal, activeBuses: l.counts.Live + l.counts.Delayed + l.counts['At stop'], counts: l.counts, withTrip, withoutTrip: l.feedTotal - withTrip, hidden,
    static: sc ? { ...JSON.parse(sc.value), importedAt: si && si.value } : null, feed: feedMeta(now) };
}
function adminVehicles(q) {
  return listVehicles({ q, includeHidden: true }).vehicles.slice(0, 200).map(d => ({ key: d.label || d.plate || d.id, reg: d.reg, id: d.id, status: d.status, route: d.route, to: d.to, ageSec: d.ageSec, hidden: vHidden.has(d.label || d.plate || d.id) ? 1 : 0, note: vNote.get(d.label || d.plate || d.id) || '' }));
}
function setVehicleOverride(key, { hidden, note }) {
  db.prepare('INSERT INTO vehicle_overrides(vkey,hidden,note) VALUES (?,?,?) ON CONFLICT(vkey) DO UPDATE SET hidden=excluded.hidden, note=excluded.note').run(key, hidden ? 1 : 0, note || null);
  loadOverrides();
}
function adminRoutes(q) {
  const like = `%${(q || '').replace(/[%_]/g, '')}%`, live = new Map();
  for (const v of feed.state.vehicles.values()) { const id = v.routeId || (trip(v.tripId) || {}).route_id; if (id) live.set(id, (live.get(id) || 0) + 1); }
  return db.prepare('SELECT route_id, short_name, long_name FROM gtfs_routes WHERE route_id LIKE ? OR short_name LIKE ? OR long_name LIKE ? LIMIT 100').all(like, like, like)
    .map(r => ({ routeId: r.route_id, shortName: r.short_name, longName: r.long_name, alias: rAlias.get(r.route_id) || '', hidden: rHidden.has(r.route_id) ? 1 : 0, liveVehicles: live.get(r.route_id) || 0 }));
}
function setRouteOverride(id, { alias, hidden }) {
  db.prepare('INSERT INTO route_overrides(route_id,alias,hidden) VALUES (?,?,?) ON CONFLICT(route_id) DO UPDATE SET alias=excluded.alias, hidden=excluded.hidden').run(id, alias || null, hidden ? 1 : 0);
  loadOverrides();
}

module.exports = { listVehicles, getVehicle, nearbyStops, popularRoutes, feedMeta, summary, adminVehicles, setVehicleOverride, adminRoutes, setRouteOverride, clearCaches, TYPE_LIST };
