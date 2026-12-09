const path = require('path');
const express = require('express');
const compression = require('compression');
const db = require('./db');
const feed = require('./feed');
const auth = require('./auth');
const api = require('./api');

const PORT = Number(process.env.PORT) || 3000;
const app = express();
app.disable('x-powered-by');
app.set('trust proxy', false);
app.use(compression());
app.use((req, res, next) => {
  res.set({ 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'strict-origin-when-cross-origin', 'X-Frame-Options': 'SAMEORIGIN' });
  next();
});
app.use(express.json({ limit: '20kb' }));
app.use('/api', api);
app.use('/api', (req, res) => res.status(404).json({ error: { message: 'Unknown API endpoint.' } }));
app.use(express.static(path.join(__dirname, 'public')));

// eslint-disable-next-line no-unused-vars
app.use((err, req, res, next) => {
  const status = err.type === 'entity.parse.failed' ? 400 : (err.status || 500);
  if (status >= 500) console.error('[error]', err);
  res.status(status).json({ error: { message: status >= 500 ? 'Internal server error.' : err.message } });
});

const created = auth.ensureAdmin();
if (created) {
  console.log(`\nAdmin account created: username "${created.user}"` + (created.password ? `, password "${created.password}" (shown once, save it)` : ' (password from ADMIN_PASSWORD)') + '\n');
}
if (!db.prepare('SELECT COUNT(*) c FROM gtfs_trips').get().c) console.warn('[warn] Static GTFS not imported yet. Run: npm run import-gtfs (vehicles will show without route/stop names until then).');

const server = app.listen(PORT, () => { console.log(`CatchTheBus running at http://localhost:${PORT}`); feed.start(); });
const bye = () => { feed.stop(); server.close(() => process.exit(0)); setTimeout(() => process.exit(0), 3000).unref(); };
process.on('SIGINT', bye); process.on('SIGTERM', bye);
process.on('unhandledRejection', e => console.error('[unhandledRejection]', e));
