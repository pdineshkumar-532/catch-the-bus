const fs = require('fs');
const path = require('path');
const { DatabaseSync } = require('node:sqlite'); // built into Node 22.5+, no native build needed

const file = process.env.DB_FILE || path.join(__dirname, '..', 'data', 'catchthebus.db');
fs.mkdirSync(path.dirname(file), { recursive: true });
const db = new DatabaseSync(file);

db.exec(`
PRAGMA journal_mode = WAL;
PRAGMA synchronous = NORMAL;
-- Static GTFS (imported from the community feed, ODbL)
CREATE TABLE IF NOT EXISTS gtfs_stops (stop_id TEXT PRIMARY KEY, name TEXT, lat REAL NOT NULL, lng REAL NOT NULL);
CREATE TABLE IF NOT EXISTS gtfs_routes (route_id TEXT PRIMARY KEY, short_name TEXT, long_name TEXT, desc_text TEXT);
CREATE TABLE IF NOT EXISTS gtfs_trips (trip_id TEXT PRIMARY KEY, route_id TEXT, headsign TEXT, short_name TEXT);
CREATE TABLE IF NOT EXISTS gtfs_stop_times (trip_id TEXT NOT NULL, seq INTEGER NOT NULL, stop_id TEXT NOT NULL, arr TEXT, PRIMARY KEY (trip_id, seq)) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT);
-- Admin
CREATE TABLE IF NOT EXISTS admin_users (username TEXT PRIMARY KEY, salt TEXT NOT NULL, hash TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS vehicle_overrides (vkey TEXT PRIMARY KEY, hidden INTEGER NOT NULL DEFAULT 0, note TEXT);
CREATE TABLE IF NOT EXISTS route_overrides (route_id TEXT PRIMARY KEY, alias TEXT, hidden INTEGER NOT NULL DEFAULT 0);
`);

db.file = file;
db.tx = fn => {
  db.exec('BEGIN');
  try { const r = fn(); db.exec('COMMIT'); return r; } catch (e) { db.exec('ROLLBACK'); throw e; }
};
module.exports = db;
