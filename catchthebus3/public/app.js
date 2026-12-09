'use strict';
const $ = s => document.querySelector(s), $$ = s => [...document.querySelectorAll(s)];
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const cls = s => String(s).replace(/\s/g, '');
const F = { q: '', from: '', dest: '', type: '', status: '' };
let VEH = [], META = null, SEL = null, SHOW = 60, user = [16.5062, 80.648], userMarker = null, sel3d = null, pollTimer = null, manualStyle = false, first = true;

/* ---------- API ---------- */
async function api(path) {
  const ctl = new AbortController(), t = setTimeout(() => ctl.abort(), 15000);
  try {
    const r = await fetch('/api' + path, { signal: ctl.signal }), j = await r.json().catch(() => null);
    if (!r.ok) throw new Error((j && j.error && j.error.message) || `Server error (${r.status})`);
    return j;
  } catch (e) {
    throw new Error(e.name === 'AbortError' ? 'The server took too long to respond.' : e.message === 'Failed to fetch' ? 'Cannot reach the CatchTheBus server. Is it running?' : e.message);
  } finally { clearTimeout(t); }
}
const qs = o => { const p = new URLSearchParams(); Object.entries(o).forEach(([k, v]) => v && p.set(k, v)); return p.toString(); };
const fmtAge = s => s == null ? 'unknown' : s < 90 ? `${s}s ago` : s < 5400 ? `${Math.round(s / 60)} min ago` : `${(s / 3600).toFixed(1)} h ago`;
const compass = b => b == null ? '–' : `${Math.round(b)}° ${['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'][Math.round(b / 45) % 8]}`;
const clock = ep => ep ? new Date(ep * 1000).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : '–';

/* ---------- map ---------- */
const map = L.map('map', {
    maxZoom: 19
}).setView([16.5, 80.6], 7);
const AP = L.latLngBounds([12.6, 76.7], [19.2, 84.8]);
const TILES = {
  osm: ['https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', '© OpenStreetMap contributors'],
  sat: ['https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}', 'Tiles © Esri']
};
let tile = null;
function setTiles(k) { if (tile) map.removeLayer(tile); tile = L.tileLayer(TILES[k][0], { attribution: TILES[k][1], maxZoom: 18 }).addTo(map); $('#mapStyle').value = k; }
const cluster = L.markerClusterGroup({ chunkedLoading: true, maxClusterRadius: 55, disableClusteringAtZoom: 15, showCoverageOnHover: false, spiderfyOnMaxZoom: true }).addTo(map);
const MK = new Map();
const iconFor = v => L.divIcon({ className: '', iconSize: [22, 22], html: `<div class="vm s-${cls(v.status)}"><i style="transform:rotate(${v.bearing ?? 0}deg)">${v.bearing == null ? '●' : '▲'}</i></div>` });
const iconKey = v => `${v.status}|${v.bearing == null ? 'n' : Math.round(v.bearing / 10)}`;

function syncMarkers(list) {
  const seen = new Set(), add = [];
  for (const v of list) {
    seen.add(v.id);
    let m = MK.get(v.id);
    if (!m) {
      m = L.marker([v.lat, v.lng], { icon: iconFor(v), title: v.reg || 'Unlabelled vehicle', keyboard: false }); m._k = iconKey(v);
      m.on('click', () => select(m._id)); m._id = v.id; MK.set(v.id, m); add.push(m);
    } else {
      const p = m.getLatLng(); if (p.lat !== v.lat || p.lng !== v.lng) m.setLatLng([v.lat, v.lng]);
      if (m._k !== iconKey(v)) { m.setIcon(iconFor(v)); m._k = iconKey(v); }
    }
  }
  const gone = []; MK.forEach((m, id) => { if (!seen.has(id)) { gone.push(m); MK.delete(id); } });
  if (gone.length) cluster.removeLayers(gone);
  if (add.length) cluster.addLayers(add);
}

/* ---------- 3D bus for the selected vehicle (CSS 3D, liveries from the supplied images) ---------- */
function set3d(d) {
  if (!d) { if (sel3d) { map.removeLayer(sel3d); sel3d = null; } return; }
  const model = d.type === 'Palle Velugu' ? 'pv' : 'ex', a = ((d.bearing ?? 90) - 90);
  const html = `<div class="bus3d sel"><div class="bx ${model}" style="--a:${a}deg"><i class="sh"></i><i class="sl"></i><i class="sr"></i><i class="fr"></i><i class="bk"></i><i class="tp"></i></div><span class="tag">${esc(d.reg || 'Bus')}</span></div>`;
  const icon = L.divIcon({ className: '', iconSize: [64, 24], iconAnchor: [32, 12], html });
  if (!sel3d) sel3d = L.marker([d.lat, d.lng], { icon, zIndexOffset: 2000, interactive: false }).addTo(map); else { sel3d.setLatLng([d.lat, d.lng]); sel3d.setIcon(icon); }
}

/* ---------- detail panel ---------- */
async function select(id, fly = true) {
  SEL = id;
  try {
    const d = await api('/vehicles/' + encodeURIComponent(id));
    if (SEL !== id) return;
    renderDetail(d); set3d(d);
    if (fly) map.flyTo([d.lat, d.lng], Math.max(map.getZoom(), 13), { duration: 1 });
  } catch (e) { if (/not found/i.test(e.message)) { closeDetail(); toast('That vehicle is no longer in the feed.'); } else toast(e.message); }
  renderList();
}
function closeDetail() { SEL = null; $('#dpanel').classList.add('hide'); set3d(null); renderList(); }
function renderDetail(d) {
  const stale = d.status === 'Stale' || d.status === 'Offline';
  const stops = d.stops.length ? `<ol class="stoplist">${d.stops.map(s => `<li class="${s.passed ? 'passed' : ''}"><span>${esc(s.name || s.stopId)}</span><em>${s.etaAt ? clock(s.etaAt) + (s.delayMin ? ` (${s.delayMin > 0 ? '+' : ''}${s.delayMin} min)` : '') : esc((s.scheduled || '').slice(0, 5)) + (s.scheduled ? ' sched.' : '')}</em></li>`).join('')}</ol>` : '<p class="muted">Stop list not available for this vehicle.</p>';
  $('#dpanel').innerHTML = `<button class="x" id="dx" aria-label="Close">×</button>
    <h3>${esc(d.reg || 'Unlabelled vehicle')} <span class="badge ${cls(d.status)}">${d.status}</span></h3>
    ${stale ? `<div class="warn">GPS position is ${fmtAge(d.ageSec)}. The bus may no longer be where the map shows it.</div>` : ''}
    <p class="muted">${esc(d.type)}${d.plate && d.plate !== d.label ? ' · plate ' + esc(d.plate) : ''}</p>
    ${d.hasTrip ? `<p><b>${esc(d.from || '–')}</b> → <b>${esc(d.to || '–')}</b></p><p class="muted">${esc(d.route || '')}</p>` : '<p class="muted">Trip and route information is not available for this vehicle in the feed.</p>'}
    <div class="kv"><span>Next stop</span><b>${d.nextStop ? esc(d.nextStop) : 'Not available'}</b>
      <span>ETA</span><b>${d.etaMin != null ? (d.etaMin === 0 ? 'Arriving now' : d.etaMin + ' min') + ' (' + clock(d.etaAt) + ')' : 'Not provided'}</b>
      <span>Delay</span><b>${d.delayMin != null ? d.delayMin + ' min' : 'Not provided'}</b>
      <span>Speed</span><b>${d.speedKmh != null ? d.speedKmh + ' km/h' : 'Not provided'}</b>
      <span>Heading</span><b>${compass(d.bearing)}</b>
      <span>GPS</span><b>${d.lat.toFixed(5)}, ${d.lng.toFixed(5)}</b>
      <span>GPS fix</span><b>${fmtAge(d.ageSec)}</b></div>
    ${d.note ? `<p class="muted">Note: ${esc(d.note)}</p>` : ''}
    <h4>Stops</h4>${stops}<p class="src">Source: reclaim.city community feed (unofficial, ODbL)</p>`;
  $('#dpanel').classList.remove('hide'); $('#dx').onclick = closeDetail;
}

/* ---------- supplied APSRTC bus photographs ---------- */
function busImage(type) {
  const t = String(type || '').toLowerCase();
  if (t.includes('palle') || t.includes('velugu')) return '/images/pallevelugu.webp';
  if (t.includes('dolphin')) return '/images/dolphin_cruiser.jpeg';
  if (t.includes('amarav') || t.includes('amaravat')) return '/images/amaravathi.jpeg';
  if (t.includes('indra')) return '/images/indra.webp';
  if (t.includes('super luxury') || t.includes('super-luxury')) return '/images/express_bus2.webp';
  if (t.includes('express')) return '/images/express_bus.webp';
  return '/images/express_bus.webp';
}

/* ---------- list, stats, feed bar ---------- */
const ORDER = { Live: 0, Delayed: 1, 'At stop': 2, Stale: 3, Offline: 4 };
function renderList() {
  const l = $('#list');
  if (!META) { l.innerHTML = '<div class="empty">Loading buses…</div>'; return; }
  if (!VEH.length) { l.innerHTML = `<div class="empty">${META.state === 'down' ? 'Live feed unavailable.' : 'No buses match your search or filters.'}</div>`; return; }
  const sorted = [...VEH].sort((a, b) => ORDER[a.status] - ORDER[b.status] || (a.reg || '~').localeCompare(b.reg || '~')), shown = sorted.slice(0, SHOW);
  l.innerHTML = shown.map(v => `<div class="bcard ${v.id === SEL ? 'sel' : ''}" data-id="${esc(v.id)}"><img src="${busImage(v.type)}" alt="APSRTC ${esc(v.type || 'bus')}" loading="lazy" onerror="this.onerror=null;this.src='/images/express_bus.webp'">
    <div><h4>${esc(v.reg || 'Unlabelled vehicle')}<span class="badge ${cls(v.status)}">${v.status}</span></h4>
    <p><b>${esc(v.type)}</b>${v.route ? ' · ' + esc(v.route) : ''}</p>
    <p>${v.hasTrip ? `${esc(v.from || '–')} → <b>${esc(v.to || '–')}</b>` : 'Route not available'}</p>
    <p>${v.nextStop ? `Next: <b>${esc(v.nextStop)}</b>${v.etaMin != null ? ` · ETA <b>${v.etaMin} min</b>` : ''}` : 'Next stop not available'}</p>
    <p class="gps">GPS ${v.lat.toFixed(4)}, ${v.lng.toFixed(4)} · ${v.speedKmh != null ? v.speedKmh + ' km/h · ' : ''}${fmtAge(v.ageSec)}</p></div></div>`).join('')
    + (sorted.length > SHOW ? `<button class="btn ghost" id="more">Show more (${sorted.length - SHOW} more in list; all ${sorted.length} are on the map)</button>` : '');
}
function renderFeed() {
  const m = META, bar = $('#feedbar'), st = m.state;
  bar.className = 'feedbar ' + st;
  const when = m.feedTimestamp ? `GPS data from ${new Date(m.feedTimestamp * 1000).toLocaleTimeString()} (${fmtAge(m.feedAgeSec)})` : 'no GPS timestamp yet';
  const label = { ok: 'Feed connected', delayed: 'Feed connected but positions are not updating', degraded: 'Feed temporarily unreachable (showing last data)', down: 'Feed unavailable', starting: 'Connecting…' }[st];
  $('#feedTxt').innerHTML = `<b>${label}</b> · ${when} · source: reclaim.city community feed (unofficial)${m.lastError && st !== 'ok' ? ` · ${esc(m.lastError)}` : ''}`;
}
function stats(c, total) {
  $('#sFeed').textContent = total.toLocaleString(); $('#sLive').textContent = (c.Live + c['At stop']).toLocaleString();
  $('#sDel').textContent = c.Delayed.toLocaleString(); $('#sStale').textContent = (c.Stale + c.Offline).toLocaleString();
}

/* ---------- polling ---------- */
function showBanner(msg) { const b = $('#banner'); b.textContent = msg || ''; b.classList.toggle('hide', !msg); }
async function refresh(fit) {
  try {
    const d = await api('/vehicles?' + qs(F));
    VEH = d.vehicles; META = d.meta; showBanner(''); syncMarkers(
  VEH.filter(v =>
    ['Live', 'Delayed', 'At stop'].includes(v.status)
  )
); stats(d.counts, d.feedTotal); renderFeed(); renderList();
    if (SEL) { const cur = VEH.find(v => v.id === SEL); if (cur) { api('/vehicles/' + encodeURIComponent(SEL)).then(x => { if (SEL === x.id) { renderDetail(x); set3d(x); } }).catch(() => {}); } }
    if (fit && VEH.length) map.flyToBounds(L.latLngBounds(VEH.map(v => [v.lat, v.lng])).pad(.2), { duration: 1, maxZoom: 12 });
    if (fit && !VEH.length) toast('No buses match.');
    if (first) { first = false; if (!fit) map.fitBounds(AP); }
  } catch (e) { showBanner(e.message + ' Retrying automatically…'); }
}
function schedule() { clearTimeout(pollTimer); const ms = Math.max(8000, (META && META.pollMs) || 15000); pollTimer = setTimeout(async () => { await refresh(); schedule(); }, ms); }
const go = () => { SHOW = 60; refresh(true); schedule(); $('#live').scrollIntoView(); };

/* ---------- controls ---------- */
$('#list').addEventListener('click', e => { if (e.target.id === 'more') { SHOW += 100; renderList(); return; } const c = e.target.closest('.bcard'); if (c) select(c.dataset.id); });
$$('.tab').forEach(t => t.onclick = () => { $$('.tab').forEach(x => x.classList.toggle('on', x === t)); $('#fNum').classList.toggle('hide', t.dataset.t !== 'num'); $('#fRoute').classList.toggle('hide', t.dataset.t !== 'route'); });
$('#fNum').onsubmit = e => { e.preventDefault(); Object.assign(F, { q: $('#qNum').value.trim(), from: '', dest: '' }); go(); };
$('#fRoute').onsubmit = e => { e.preventDefault(); Object.assign(F, { q: '', from: $('#qFrom').value.trim(), dest: $('#qTo').value.trim() }); if (!F.from && !F.dest) return toast('Enter a source or destination'); go(); };
$('#swap').onclick = () => { const a = $('#qFrom').value; $('#qFrom').value = $('#qTo').value; $('#qTo').value = a; };
$('#fType').onchange = e => { F.type = e.target.value; SHOW = 60; refresh(); };
$('#fStat').onchange = e => { F.status = e.target.value; SHOW = 60; refresh(); };
$('#reset').onclick = () => { Object.assign(F, { q: '', from: '', dest: '', type: '', status: '' }); ['#qNum', '#qFrom', '#qTo', '#fType', '#fStat'].forEach(s => $(s).value = ''); closeDetail(); refresh(); map.flyToBounds(AP); };
$('#fit').onclick = () => map.flyToBounds(AP, { duration: 1 });
$('#mapStyle').onchange = e => { manualStyle = true; setTiles(e.target.value); };

async function loadRoutes() {
  try {
    const { routes } = await api('/routes/popular');
    $('#routeGrid').innerHTML = routes.length ? routes.map(r => `<button class="rcard" data-to="${esc(r.to || '')}" data-from="${esc(r.from || '')}"><b>${esc(r.from || '–')} → ${esc(r.to || '–')}</b><span>${esc(r.name || 'Route ' + r.routeId)}</span><div class="go">${r.count} bus${r.count > 1 ? 'es' : ''} on the road · track</div></button>`).join('') : '<p class="muted">No route information available right now.</p>';
  } catch (e) { $('#routeGrid').innerHTML = `<p class="muted">${esc(e.message)}</p>`; }
}
$('#routeGrid').onclick = e => { const c = e.target.closest('.rcard'); if (!c) return; Object.assign(F, { q: '', from: c.dataset.from, dest: c.dataset.to }); $('#qFrom').value = F.from; $('#qTo').value = F.dest; go(); };

async function loadStops() {
  try {
    const { stops } = await api(`/stops/nearby?lat=${user[0]}&lng=${user[1]}`);
    $('#stops').innerHTML = stops.length ? stops.map(s => `<button class="scard" data-lat="${s.lat}" data-lng="${s.lng}"><b>${esc(s.name || s.stopId)}</b><span>${s.distanceKm} km away</span></button>`).join('') : '<p class="muted">No stop data. Run <code>npm run import-gtfs</code>.</p>';
  } catch (e) { $('#stops').innerHTML = `<p class="muted">${esc(e.message)}</p>`; }
}
$('#stops').onclick = e => { const c = e.target.closest('.scard'); if (c) { $('#map').scrollIntoView({ block: 'center' }); map.flyTo([+c.dataset.lat, +c.dataset.lng], 15); } };
$('#locate').onclick = () => {
  if (!navigator.geolocation) return toast('Location is not supported on this device');
  navigator.geolocation.getCurrentPosition(p => {
    user = [p.coords.latitude, p.coords.longitude]; $('#locTxt').textContent = 'Showing stops near your current location.';
    if (userMarker) map.removeLayer(userMarker);
    userMarker = L.circleMarker(user, { radius: 8, color: '#fff', weight: 3, fillColor: '#ef4444', fillOpacity: 1 }).addTo(map).bindTooltip('You are here'); loadStops();
  }, () => toast('Location blocked. Allow location access in your browser to find stops near you.'));
};

/* ---------- theme, nav, misc ---------- */
function theme(t) { document.documentElement.dataset.theme = t; $('#themeBtn').textContent = t === 'dark' ? '☀️' : '🌙'; localStorage.setItem('ctb-theme', t); if (!manualStyle) setTiles('osm'); }
$('#themeBtn').onclick = () => { manualStyle = false; theme(document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark'); };
$('#burger').onclick = () => $('#menu').classList.toggle('open');
$('#menu').onclick = () => $('#menu').classList.remove('open');
let tt; function toast(m) { const t = $('#toast'); t.textContent = m; t.classList.add('on'); clearTimeout(tt); tt = setTimeout(() => t.classList.remove('on'), 2600); }

theme(localStorage.getItem('ctb-theme') || (matchMedia('(prefers-color-scheme:dark)').matches ? 'dark' : 'light'));
api('/health').then(h => { $('#fType').insertAdjacentHTML('beforeend', h.types.map(t => `<option>${esc(t)}</option>`).join('')); }).catch(() => {});
(async () => { await refresh(); schedule(); loadRoutes(); loadStops(); setInterval(loadRoutes, 120000); $('#loader').classList.add('out'); })();
