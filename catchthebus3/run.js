// Tests the feed/GTFS/matching/ETA/stale logic against a LOCAL MOCK feed (same field names as the real GTFS-RT JSON).
// It does not contact reclaim.city. Run: npm test
const fs = require('fs'), os = require('os'), path = require('path'), http = require('http'), assert = require('assert');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ctb-'));
process.env.DB_FILE = path.join(tmp, 'test.db');

const now = Math.floor(Date.now() / 1000);
const gtfs = path.join(tmp, 'gtfs'); fs.mkdirSync(gtfs);
fs.writeFileSync(path.join(gtfs, 'stops.txt'), 'stop_id,stop_name,stop_lat,stop_lon\nS1,Vijayawada PNBS,16.5193,80.6188\nS2,"Guntur, Bus Station",16.3067,80.4365\nS3,Tenali,16.2430,80.6400\nS9,NoCoords,,\n');
fs.writeFileSync(path.join(gtfs, 'routes.txt'), 'route_id,route_short_name,route_long_name,route_desc\nR1,400,Vijayawada - Guntur,Palle Velugu\n');
fs.writeFileSync(path.join(gtfs, 'trips.txt'), 'route_id,service_id,trip_id,trip_headsign\nR1,daily,T1,Guntur\nR1,daily,T2,Tenali\n');
fs.writeFileSync(path.join(gtfs, 'stop_times.txt'), 'trip_id,arrival_time,departure_time,stop_id,stop_sequence\nT1,06:00:00,06:00:00,S1,1\nT1,06:40:00,06:40:00,S3,2\nT1,07:30:00,07:30:00,S2,3\nT2,08:00:00,08:00:00,S1,1\nT2,08:40:00,08:40:00,S3,2\n');

const veh = (id, o) => ({ id: 'e' + id, vehicle: { trip: o.trip || {}, position: o.pos, timestamp: o.ts, currentStopSequence: o.seq, currentStatus: o.cs, stopId: o.stop, vehicle: { id, label: o.label, licensePlate: o.plate } } });
let mode = 'ok';
const feedJson = {
  vp: () => ({ header: { timestamp: now }, entity: [
    veh('1', { label: 'AP39Z1234', plate: 'AP39Z1234', pos: { latitude: 16.4, longitude: 80.55, bearing: 200, speed: 10 }, ts: now - 20, seq: 2, cs: 'IN_TRANSIT_TO', stop: 'S3', trip: { tripId: 'T1', routeId: 'R1' } }),
    veh('2', { label: 'AP16Z0001', pos: { latitude: '15.9', longitude: '80.1' }, ts: String(now - 600) }),   // string numbers, stale, no trip
    veh('3', { pos: { latitude: 0, longitude: 0 }, ts: now }),                                                // invalid placeholder
    veh('4', { pos: { latitude: 17.7, longitude: 83.2 }, ts: now - 4000 }),                                  // offline, no label
    veh('5', { pos: { latitude: 'abc', longitude: 80 }, ts: now }),                                          // invalid
    veh('6', { label: 'AP39Z9999', pos: { latitude: 16.5, longitude: 80.6, speed: 0 }, ts: now - 5, seq: 1, cs: 'STOPPED_AT' })  // trip matched only via trip-update label
  ] }),
  tu: () => ({ entity: [
    { id: 't1', tripUpdate: { trip: { tripId: 'T1', routeId: 'R1' }, vehicle: { label: 'AP39Z1234' }, stopTimeUpdate: [
      { stopSequence: 2, stopId: 'S3', arrival: { time: now + 600, delay: 420 } }, { stopSequence: 3, stopId: 'S2', arrival: { time: now + 4200, delay: 420 } }] } },
    { id: 't2', tripUpdate: { trip: { tripId: 'T2', routeId: 'R1' }, vehicle: { label: 'AP39Z9999' }, stopTimeUpdate: [{ stopSequence: 1, stopId: 'S1', arrival: { time: now + 60, delay: 0 } }] } }] }),
  st: () => ({ feed_time: now, vehicles: 6 })
};
const srv = http.createServer((req, res) => {
  if (mode === 'down') { res.statusCode = 500; return res.end('boom'); }
  const k = req.url.includes('vehicle_positions') ? 'vp' : req.url.includes('trip_updates') ? 'tu' : 'st';
  res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify(feedJson[k]()));
});

(async () => {
  await new Promise(r => srv.listen(0, r));
  process.env.FEED_BASE = `http://127.0.0.1:${srv.address().port}`;
  const db = require('../src/db'), feed = require('../src/feed'), svc = require('../src/busService'), auth = require('../src/auth');
  const { importGtfs } = require('../src/gtfsImport');
  let n = 0; const ok = (name, fn) => { fn(); n++; console.log('  ok -', name); };

  const c = await importGtfs(gtfs);
  ok('static GTFS import (skips stop without coordinates, handles quoted commas)', () => { assert.deepStrictEqual(c, { stops: 3, routes: 1, trips: 2, stop_times: 5 }); assert.strictEqual(db.prepare("SELECT name FROM gtfs_stops WHERE stop_id='S2'").get().name, 'Guntur, Bus Station'); });

  assert.strictEqual(await feed.poll(), true);
  ok('only valid vehicles kept (6 raw, 2 invalid dropped)', () => { assert.strictEqual(feed.state.vehicles.size, 4); assert.strictEqual(feed.state.feed.invalid, 2); });

  const all = svc.listVehicles(), by = r => all.vehicles.find(v => v.reg === r);
  ok('no artificial limit: every valid vehicle returned', () => assert.strictEqual(all.total, 4));
  ok('registration from vehicle.label; unlabeled vehicle has reg=null (not invented)', () => { assert.ok(by('AP39Z1234')); assert.strictEqual(all.vehicles.find(v => v.id === '4').reg, null); });
  const a = by('AP39Z1234');
  ok('real lat/lng, speed m/s->km/h, bearing preserved', () => { assert.strictEqual(a.lat, 16.4); assert.strictEqual(a.lng, 80.55); assert.strictEqual(a.speedKmh, 36); assert.strictEqual(a.bearing, 200); });
  ok('trip/route matched, source/destination from static GTFS', () => { assert.strictEqual(a.route, 'Vijayawada - Guntur'); assert.strictEqual(a.from, 'Vijayawada PNBS'); assert.strictEqual(a.to, 'Guntur'); assert.strictEqual(a.type, 'Palle Velugu'); });
  ok('next stop resolved via stopId in static GTFS, ETA from arrival.time', () => { assert.strictEqual(a.nextStop, 'Tenali'); assert.ok(a.etaMin >= 9 && a.etaMin <= 10); assert.strictEqual(a.delayMin, 7); });
  ok('delay >= 5 min => Delayed', () => assert.strictEqual(a.status, 'Delayed'));
  const b = by('AP16Z0001');
  ok('missing trip/route handled: no route, no ETA, no invented next stop', () => { assert.strictEqual(b.hasTrip, false); assert.strictEqual(b.route, null); assert.strictEqual(b.nextStop, null); assert.strictEqual(b.etaMin, null); assert.strictEqual(b.type, 'Unclassified'); });
  ok('string coordinates/timestamps parsed; 600 s old fix => Stale', () => { assert.strictEqual(b.lat, 15.9); assert.strictEqual(b.status, 'Stale'); });
  ok('4000 s old fix => Offline', () => assert.strictEqual(all.vehicles.find(v => v.id === '4').status, 'Offline'));
  const f6 = by('AP39Z9999');
  ok('trip matched through trip-update vehicle label; STOPPED_AT => At stop', () => { assert.strictEqual(f6.matchedBy, 'label'); assert.strictEqual(f6.hasTrip, true); assert.strictEqual(f6.nextStop, 'Vijayawada PNBS'); assert.strictEqual(f6.status, 'At stop'); });
  ok('filters: number, destination, status, type, from', () => {
    assert.strictEqual(svc.listVehicles({ q: '1234' }).total, 1); assert.strictEqual(svc.listVehicles({ dest: 'guntur' }).total >= 1, true);
    assert.strictEqual(svc.listVehicles({ status: 'Stale' }).total, 1); assert.strictEqual(svc.listVehicles({ type: 'Palle Velugu' }).total >= 1, true); assert.strictEqual(svc.listVehicles({ from: 'vijayawada' }).total >= 1, true);
  });
  const d = svc.getVehicle('AP39Z1234');
  ok('detail lists intermediate stops with passed flag and ETAs', () => { assert.strictEqual(d.stops.length, 3); assert.strictEqual(d.stops[0].passed, true); assert.strictEqual(d.stops[1].passed, false); assert.ok(d.stops[1].etaMin >= 9); assert.strictEqual(svc.getVehicle('nope'), null); });
  ok('feed meta ok', () => assert.strictEqual(svc.feedMeta().state, 'ok'));

  mode = 'down';
  assert.strictEqual(await feed.poll(), false);
  ok('feed failure keeps last good vehicles, counts failures, reports degraded', () => { assert.strictEqual(feed.state.vehicles.size, 4); assert.strictEqual(svc.feedMeta().failures, 1); assert.strictEqual(svc.feedMeta().state, 'degraded'); assert.ok(svc.feedMeta().lastError); });
  await feed.poll(); await feed.poll();
  ok('3 consecutive failures => down', () => assert.strictEqual(svc.feedMeta().state, 'down'));
  mode = 'ok'; await feed.poll();
  ok('recovery', () => assert.strictEqual(svc.feedMeta().state, 'ok'));

  ok('admin overrides hide a vehicle from public results only', () => {
    svc.setVehicleOverride('AP16Z0001', { hidden: true, note: 'test' });
    assert.strictEqual(svc.listVehicles().total, 3); assert.strictEqual(svc.listVehicles({ includeHidden: true }).total, 4); assert.strictEqual(svc.summary().hidden, 1); assert.strictEqual(svc.summary().totalBuses, 4);
  });
  ok('nearby stops sorted by distance', () => { const s = svc.nearbyStops(16.51, 80.62); assert.strictEqual(s[0].name, 'Vijayawada PNBS'); });

  process.env.ADMIN_PASSWORD = 'correct-horse';
  ok('admin auth: create, wrong password rejected, right password gives token, rate limit', () => {
    assert.ok(auth.ensureAdmin()); assert.strictEqual(auth.ensureAdmin(), null);
    for (let i = 0; i < 5; i++) assert.throws(() => auth.login('admin', 'bad', '1.1.1.1'), e => e.status === 401);
    assert.throws(() => auth.login('admin', 'correct-horse', '1.1.1.1'), e => e.status === 429);
    const t = auth.login('admin', 'correct-horse', '2.2.2.2'); assert.match(t.token, /^[a-f0-9]{64}$/);
    let err = null; auth.requireAdmin({ headers: { authorization: 'Bearer ' + t.token } }, {}, e => err = e); assert.strictEqual(err, undefined);
    auth.requireAdmin({ headers: {} }, {}, e => err = e); assert.strictEqual(err.status, 401);
  });

  console.log(`\n${n} checks passed`); srv.close(); feed.stop(); fs.rmSync(tmp, { recursive: true, force: true }); process.exit(0);
})().catch(e => { console.error('\nFAILED:', e); process.exit(1); });
