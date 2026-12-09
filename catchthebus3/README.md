# CatchTheBus

Independent passenger information for APSRTC buses, built on the community **reclaim.city** GTFS / GTFS-Realtime feeds.

> CatchTheBus is an independent passenger information project and is not affiliated with or endorsed by APSRTC.

**Data attribution:** unofficial community feed by reclaim.city (https://github.com/reclaimchennai/apsrtc), compiled from the public APSRTC Live Track app, licensed under the Open Database License (ODbL) 1.0. Map data © OpenStreetMap contributors.

## Run on Windows

1. Install **Node.js 22 LTS or newer** from https://nodejs.org (the app uses Node's built-in SQLite, so no C++ build tools are needed). Check with `node -v`.
2. Open **Command Prompt** in the project folder (`catchthebus`) and run:
   ```
   npm install
   npm run import-gtfs
   npm start
   ```
   - `npm run import-gtfs` downloads the static GTFS zip (routes, trips, stops, timetables, roughly 5 MB) once and loads it into SQLite. It needs internet access and takes about a minute. Re-run it whenever you want fresh schedules. You can also pass a local file: `npm run import-gtfs -- C:\path\apsrtc-gtfs.zip`.
   - `npm start` starts the server and begins polling the live feeds every 15 s.
3. Open http://localhost:3000 for the public site and http://localhost:3000/admin.html for the admin dashboard.
4. **Admin login:** on first start the console prints `Admin account created: username "admin", password "..."`. Save it. To choose your own instead, set it before the first start:
   ```
   set ADMIN_PASSWORD=YourStrongPassword
   npm start
   ```
   (To reset the admin account, stop the server and delete `data\catchthebus.db`, then re-run the import.)

Optional environment variables: `PORT` (3000), `FEED_POLL_MS` (15000, minimum 10000), `GPS_LIVE_SEC` (180: a fix older than this is "Stale"), `GPS_OFFLINE_SEC` (1800: older is "Offline"), `SPEED_UNIT` (`mps` default, per the GTFS-Realtime spec; set `kmh` if the feed's speed turns out to be km/h), `FEED_BASE`, `DB_FILE`, `ADMIN_USER`.

## How it works

- `src/feed.js` polls `vehicle_positions.json`, `trip_updates.json` and `status.json`, keeps the last good snapshot in memory, and tracks failures. If the feed fails, the last data stays on screen, clearly aged. After 3 failures the status becomes "down".
- A vehicle is shown only if it has a real latitude/longitude (not `0,0`, inside India). Nothing is simulated or invented. Missing trip, route, speed, bearing, next stop or ETA are shown as "not available".
- `trip.tripId` links a vehicle to the static GTFS (route, headsign, stop list). If a vehicle has no trip but a trip update names the same `vehicle.label`, it is matched that way.
- Next stop uses the first trip-update stop at or after `currentStopSequence`; the stop name comes from the static GTFS `stopId`. ETA = `arrival.time` minus now; delay comes from `arrival.delay`.
- Freshness: Live (≤ 3 min), Stale (≤ 30 min), Offline (older or no timestamp). A bus with ≥ 5 min delay is "Delayed"; `STOPPED_AT` shows "At stop".
- Bus type is **inferred** from route/trip text (Palle Velugu, Express, etc.); anything else is "Unclassified", because the feed has no explicit type field.
- The map clusters markers (Leaflet.markercluster). The selected bus is drawn as a CSS 3D bus model.

## API

`GET /api/health` · `GET /api/vehicles?q=&from=&dest=&type=&status=` · `GET /api/vehicles/:id` · `GET /api/stops/nearby?lat=&lng=` · `GET /api/routes/popular`
Admin (Bearer token from `POST /api/admin/login`): `summary`, `vehicles`, `routes`, `log`, `refresh`, `PATCH vehicles/:key`, `PATCH routes/:id`.

## Tests

`npm test` runs 21 checks against a local mock feed (no internet needed).
