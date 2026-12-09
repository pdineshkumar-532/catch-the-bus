const express = require('express');
const svc = require('./busService');
const feed = require('./feed');
const auth = require('./auth');
const db = require('./db');

const ATTRIBUTION = {
  source: 'reclaim.city community APSRTC GTFS / GTFS-Realtime feed',
  url: 'https://github.com/reclaimchennai/apsrtc',
  licence: 'Open Database License (ODbL) 1.0',
  licenceUrl: 'https://opendatacommons.org/licenses/odbl/1-0/',
  note: 'Unofficial data compiled from the public APSRTC Live Track app. Not provided or endorsed by APSRTC.',
  map: '© OpenStreetMap contributors',
  disclaimer: 'CatchTheBus is an independent passenger information project and is not affiliated with or endorsed by APSRTC.'
};
const r = express.Router();
const wrap = fn => (req, res, next) => Promise.resolve().then(() => fn(req, res, next)).catch(next);
const bad = (status, message) => Object.assign(new Error(message), { status });
const str = (v, max = 60) => (typeof v === 'string' ? v.trim().slice(0, max) : '');

r.get('/health', wrap((req, res) => {
  const meta = svc.feedMeta(), sc = db.prepare("SELECT value FROM meta WHERE key='static_counts'").get();
  res.json({ status: 'ok', feed: meta, staticGtfs: sc ? JSON.parse(sc.value) : null, vehiclesInMemory: feed.state.vehicles.size, types: svc.TYPE_LIST, attribution: ATTRIBUTION });
}));

r.get('/vehicles', wrap((req, res) => {
  const { vehicles, total, feedTotal, counts, meta } = svc.listVehicles({ q: str(req.query.q, 30), dest: str(req.query.dest), from: str(req.query.from), type: str(req.query.type, 30), status: str(req.query.status, 12) });
  const slim = vehicles.map(v => ({ id: v.id, reg: v.reg, lat: v.lat, lng: v.lng, bearing: v.bearing, speedKmh: v.speedKmh, ageSec: v.ageSec, status: v.status, type: v.type,
    route: v.route, from: v.from, to: v.to, nextStop: v.nextStop, etaMin: v.etaMin, delayMin: v.delayMin, hasTrip: v.hasTrip }));
  res.set('Cache-Control', 'no-store').json({ vehicles: slim, total, feedTotal, counts, meta, attribution: ATTRIBUTION.disclaimer });
}));

r.get('/vehicles/:id', wrap((req, res) => {
  const id = str(req.params.id, 120); if (!id) throw bad(400, 'Missing vehicle id.');
  const v = svc.getVehicle(id); if (!v) throw bad(404, 'Vehicle not found in the current feed.');
  res.set('Cache-Control', 'no-store').json(v);
}));

r.get('/stops/nearby', wrap((req, res) => {
  const lat = Number(req.query.lat), lng = Number(req.query.lng);
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) throw bad(400, 'lat and lng must be valid numbers.');
  res.json({ stops: svc.nearbyStops(lat, lng) });
}));
r.get('/routes/popular', wrap((req, res) => res.json({ routes: svc.popularRoutes() })));

/* ---- admin ---- */
r.post('/admin/login', wrap((req, res) => res.json(auth.login(req.body && req.body.username, req.body && req.body.password, req.ip))));
const A = auth.requireAdmin;
r.post('/admin/logout', A, wrap((req, res) => { auth.logout(req.token); res.json({ ok: true }); }));
r.get('/admin/summary', A, wrap((req, res) => res.json(svc.summary())));
r.get('/admin/vehicles', A, wrap((req, res) => res.json({ vehicles: svc.adminVehicles(str(req.query.q, 30)) })));
r.patch('/admin/vehicles/:key', A, wrap((req, res) => {
  const key = str(req.params.key, 120); if (!key) throw bad(400, 'Missing vehicle key.');
  svc.setVehicleOverride(key, { hidden: !!(req.body && req.body.hidden), note: str(req.body && req.body.note, 200) }); res.json({ ok: true });
}));
r.get('/admin/routes', A, wrap((req, res) => res.json({ routes: svc.adminRoutes(str(req.query.q, 40)) })));
r.patch('/admin/routes/:id', A, wrap((req, res) => {
  const id = str(req.params.id, 120); if (!id) throw bad(400, 'Missing route id.');
  svc.setRouteOverride(id, { alias: str(req.body && req.body.alias, 80), hidden: !!(req.body && req.body.hidden) }); res.json({ ok: true });
}));
r.get('/admin/log', A, wrap((req, res) => res.json({ log: feed.state.log })));
r.post('/admin/refresh', A, wrap(async (req, res) => { const ok = await feed.poll(); res.json({ ok, meta: svc.feedMeta() }); }));

module.exports = r;
