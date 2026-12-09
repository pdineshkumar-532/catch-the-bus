// Polls the community GTFS-Realtime JSON feeds (reclaim.city, unofficial, ODbL) and keeps the last good snapshot in memory.
// Never fabricates data: if a feed fails, the previous snapshot is kept and flagged by age.
const BASE = (process.env.FEED_BASE || 'https://maps.reclaim.city/apsrtc/rt').replace(/\/$/, '');
const POLL_MS = Math.max(10000, Number(process.env.FEED_POLL_MS) || 15000);
const LIVE_SEC = Number(process.env.GPS_LIVE_SEC) || 180;       // GPS fix newer than this = live
const OFFLINE_SEC = Number(process.env.GPS_OFFLINE_SEC) || 1800; // older than this = offline
const SPEED_IS_MPS = (process.env.SPEED_UNIT || 'mps') === 'mps'; // GTFS-RT defines speed in m/s
const UA = 'CatchTheBus/2.0 (independent passenger information project)';

const state = {
  vehicles: new Map(),      // id -> normalised vehicle
  tripStops: new Map(),     // tripId -> [{seq, stopId, time, delay}]
  labelTrip: new Map(),     // vehicle label -> tripId (from trip updates)
  version: 0,
  feed: { lastAttempt: null, lastSuccess: null, consecutiveFailures: 0, lastError: null, warnings: [], rawCount: 0, invalid: 0, tripUpdates: 0, feedTimestamp: null, upstreamStatus: null },
  log: []
};

const num = x => { if (x === null || x === undefined || x === '') return null; const n = Number(x); return Number.isFinite(n) ? n : null; };
function toEpoch(x) {
  if (x === null || x === undefined || x === '') return null;
  let n = Number(x);
  if (!Number.isFinite(n)) { const d = Date.parse(x); if (Number.isNaN(d)) return null; n = d / 1000; }
  return n > 1e12 ? Math.round(n / 1000) : Math.round(n);
}
const entities = j => Array.isArray(j) ? j : (j && (j.entity || j.entities)) || [];
const STATUS = { 0: 'INCOMING_AT', 1: 'STOPPED_AT', 2: 'IN_TRANSIT_TO' };

function parseVehicles(json) {
  const list = [], ents = entities(json); let invalid = 0;
  for (const e of ents) {
    const v = (e && e.vehicle) || {}, pos = v.position || {}, trip = v.trip || {}, veh = (v.vehicle && typeof v.vehicle === 'object') ? v.vehicle : {};
    const lat = num(pos.latitude), lng = num(pos.longitude);
    // valid = real numbers, not the (0,0) placeholder, inside a box around India
    if (lat === null || lng === null || (lat === 0 && lng === 0) || lat < 5 || lat > 38 || lng < 67 || lng > 98) { invalid++; continue; }
    const label = veh.label ? String(veh.label).trim() : null, plate = (veh.licensePlate || veh.license_plate) ? String(veh.licensePlate || veh.license_plate).trim() : null;
    const id = String(veh.id || (e && e.id) || label || plate || '');
    if (!id) { invalid++; continue; }
    const sp = num(pos.speed), cs = v.currentStatus;
    list.push({
      id, label: label || null, plate: plate || null, lat, lng, bearing: num(pos.bearing),
      speedKmh: sp === null ? null : Math.round(SPEED_IS_MPS ? sp * 3.6 : sp),
      ts: toEpoch(v.timestamp), tripId: trip.tripId || null, routeId: trip.routeId || null,
      stopId: v.stopId || null, seq: num(v.currentStopSequence),
      currentStatus: typeof cs === 'number' ? (STATUS[cs] || null) : (cs ? String(cs).toUpperCase() : null)
    });
  }
  return { list, raw: ents.length, invalid, headerTs: toEpoch(json && json.header && json.header.timestamp) };
}

function parseTripUpdates(json) {
  const tripStops = new Map(), labelTrip = new Map();
  for (const e of entities(json)) {
    const tu = e && e.tripUpdate; if (!tu || !tu.trip || !tu.trip.tripId) continue;
    const stops = (tu.stopTimeUpdate || []).map(s => {
      const a = s.arrival || {}, d = s.departure || {};
      return { seq: num(s.stopSequence), stopId: s.stopId || null, time: toEpoch(a.time ?? d.time), delay: num(a.delay ?? d.delay) };
    }).sort((a, b) => (a.seq ?? 0) - (b.seq ?? 0));
    tripStops.set(tu.trip.tripId, stops);
    const lbl = tu.vehicle && tu.vehicle.label; if (lbl) labelTrip.set(String(lbl).trim(), tu.trip.tripId);
  }
  return { tripStops, labelTrip };
}

async function getJson(url) {
  const res = await fetch(url, { headers: { Accept: 'application/json', 'User-Agent': UA }, signal: AbortSignal.timeout(12000) });
  if (!res.ok) throw new Error(`HTTP ${res.status} from ${url}`);
  return res.json();
}
const msg = e => (e && e.cause && e.cause.code ? `${e.message} (${e.cause.code})` : (e && e.message) || String(e));

async function poll() {
  const f = state.feed, t0 = Date.now(); f.lastAttempt = t0; const warnings = [];
  const [p, t, s] = await Promise.allSettled([getJson(BASE + '/vehicle_positions.json'), getJson(BASE + '/trip_updates.json'), getJson(BASE + '/status.json')]);
  const entry = { at: t0, ok: false, ms: 0, vehicles: 0, invalid: 0, tripUpdates: 0, warnings, error: null };
  const finish = () => { entry.ms = Date.now() - t0; state.log.unshift(entry); state.log.length = Math.min(state.log.length, 50); f.warnings = warnings; return entry.ok; };

  if (t.status === 'fulfilled') { const r = parseTripUpdates(t.value); state.tripStops = r.tripStops; state.labelTrip = r.labelTrip; f.tripUpdates = r.tripStops.size; entry.tripUpdates = r.tripStops.size; }
  else warnings.push('Trip updates unavailable, using previous data: ' + msg(t.reason));
  if (s.status === 'fulfilled') f.upstreamStatus = s.value; else warnings.push('Upstream status.json unavailable: ' + msg(s.reason));

  if (p.status === 'rejected') { f.consecutiveFailures++; f.lastError = entry.error = msg(p.reason); return finish(); }
  const r = parseVehicles(p.value);
  if (r.raw === 0) { f.consecutiveFailures++; f.lastError = entry.error = 'Vehicle positions feed returned no vehicles'; return finish(); }
  state.vehicles = new Map(r.list.map(v => [v.id, v]));
  const maxTs = r.list.reduce((m, v) => Math.max(m, v.ts || 0), 0);
  f.feedTimestamp = r.headerTs || maxTs || null;
  f.rawCount = r.raw; f.invalid = r.invalid; f.lastSuccess = Date.now(); f.consecutiveFailures = 0; f.lastError = null;
  state.version++; entry.ok = true; entry.vehicles = r.list.length; entry.invalid = r.invalid;
  return finish();
}

let timer = null, running = false;
function start() {
  if (running) return; running = true;
  const loop = async () => { try { await poll(); } catch (e) { state.feed.lastError = msg(e); } if (running) timer = setTimeout(loop, POLL_MS); };
  loop();
}
function stop() { running = false; clearTimeout(timer); }

module.exports = { state, poll, start, stop, parseVehicles, parseTripUpdates, config: { BASE, POLL_MS, LIVE_SEC, OFFLINE_SEC } };
