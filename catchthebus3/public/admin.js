'use strict';
const $ = s => document.querySelector(s), $$ = s => [...document.querySelectorAll(s)];
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
let token = sessionStorage.getItem('ctb-admin'), timer = null, panel = 'pv';

async function api(path, opt = {}) {
  const r = await fetch('/api' + path, { ...opt, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) }, body: opt.body ? JSON.stringify(opt.body) : undefined });
  const j = await r.json().catch(() => null);
  if (r.status === 401 && token) { logout(true); throw new Error('Session expired. Please log in again.'); }
  if (!r.ok) throw new Error((j && j.error && j.error.message) || `Server error (${r.status})`);
  return j;
}
function show(on) { $('#login').classList.toggle('hide', on); $('#dash').classList.toggle('hide', !on); $('#out').classList.toggle('hide', !on); }
function logout(silent) { if (!silent && token) api('/admin/logout', { method: 'POST' }).catch(() => {}); token = null; sessionStorage.removeItem('ctb-admin'); clearInterval(timer); show(false); }
$('#out').onclick = () => logout();
$('#login').onsubmit = async e => {
  e.preventDefault(); $('#err').textContent = '';
  try { const r = await api('/admin/login', { method: 'POST', body: { username: $('#u').value.trim(), password: $('#p').value } }); token = r.token; sessionStorage.setItem('ctb-admin', token); $('#p').value = ''; start(); }
  catch (er) { $('#err').textContent = er.message; }
};

async function summary() {
  const s = await api('/admin/summary'), c = s.counts, f = s.feed;
  $('#cards').innerHTML = [['Total buses (in feed)', s.totalBuses], ['Active buses (live GPS)', s.activeBuses], ['Delayed', c.Delayed], ['Stale / offline', c.Stale + c.Offline], ['With trip & route', s.withTrip], ['Without trip info', s.withoutTrip], ['Hidden by admin', s.hidden],
    ['Static GTFS trips', s.static ? s.static.trips.toLocaleString() : 'not imported']].map(([l, v]) => `<div><b>${typeof v === 'number' ? v.toLocaleString() : esc(v)}</b><span>${l}</span></div>`).join('');
  $('#feedbar').className = 'feedbar ' + f.state;
  $('#feedTxt').innerHTML = `<b>Feed ${f.state}</b> · last success ${f.lastSuccess ? new Date(f.lastSuccess).toLocaleTimeString() : 'never'} · GPS timestamp ${f.feedTimestamp ? new Date(f.feedTimestamp * 1000).toLocaleTimeString() : '–'} · failures ${f.failures}${f.lastError ? ' · ' + esc(f.lastError) : ''}`;
}
async function vehicles() {
  const { vehicles } = await api('/admin/vehicles?q=' + encodeURIComponent($('#sv').value.trim()));
  $('#tv').innerHTML = vehicles.map(v => `<tr data-k="${esc(v.key)}"><td><b>${esc(v.reg || '(unlabelled) ' + v.id)}</b></td><td>${v.status}</td><td>${esc(v.route || '–')}${v.to ? ' → ' + esc(v.to) : ''}</td><td>${v.ageSec ?? '–'} s</td>
    <td><input type="checkbox" class="h" ${v.hidden ? 'checked' : ''}></td><td><input type="text" class="n" value="${esc(v.note)}" maxlength="200"></td><td><button class="btn sm save">Save</button></td></tr>`).join('') || '<tr><td colspan="7">No vehicles.</td></tr>';
}
async function routes() {
  const { routes } = await api('/admin/routes?q=' + encodeURIComponent($('#sr').value.trim()));
  $('#tr').innerHTML = routes.map(r => `<tr data-k="${esc(r.routeId)}"><td><b>${esc(r.shortName || r.routeId)}</b><br><span class="muted">${esc(r.longName || '')}</span></td><td>${r.liveVehicles}</td><td><input type="text" class="a" value="${esc(r.alias)}" maxlength="80"></td>
    <td><input type="checkbox" class="h" ${r.hidden ? 'checked' : ''}></td><td><button class="btn sm save">Save</button></td></tr>`).join('') || '<tr><td colspan="5">No routes found (import the static GTFS first).</td></tr>';
}
async function log() {
  const { log } = await api('/admin/log');
  $('#tl').innerHTML = log.map(l => `<tr><td>${new Date(l.at).toLocaleTimeString()}</td><td>${l.ok ? 'OK' : 'FAILED'}</td><td>${l.vehicles}</td><td>${l.invalid}</td><td>${l.tripUpdates}</td><td>${l.ms}</td><td>${esc(l.error || l.warnings.join('; '))}</td></tr>`).join('') || '<tr><td colspan="7">No polls yet.</td></tr>';
}
const load = { pv: vehicles, pr: routes, pl: log };
async function tick() { try { await summary(); await load[panel](); } catch (e) { if (token) $('#feedTxt').textContent = e.message; } }
function start() { show(true); tick(); clearInterval(timer); timer = setInterval(tick, 15000); }

$$('.tab').forEach(t => t.onclick = () => { $$('.tab').forEach(x => x.classList.toggle('on', x === t)); panel = t.dataset.p; ['pv', 'pr', 'pl'].forEach(p => $('#' + p).classList.toggle('hide', p !== panel)); tick(); });
$('#sv').oninput = () => { clearTimeout($('#sv')._t); $('#sv')._t = setTimeout(vehicles, 300); };
$('#sr').oninput = () => { clearTimeout($('#sr')._t); $('#sr')._t = setTimeout(routes, 300); };
$('#refreshNow').onclick = async () => { try { await api('/admin/refresh', { method: 'POST' }); tick(); } catch (e) { alert(e.message); } };
document.addEventListener('click', async e => {
  const b = e.target.closest('.save'); if (!b) return; const tr = b.closest('tr'), k = encodeURIComponent(tr.dataset.k);
  try {
    if (panel === 'pv') await api('/admin/vehicles/' + k, { method: 'PATCH', body: { hidden: tr.querySelector('.h').checked, note: tr.querySelector('.n').value } });
    else await api('/admin/routes/' + k, { method: 'PATCH', body: { hidden: tr.querySelector('.h').checked, alias: tr.querySelector('.a').value } });
    b.textContent = 'Saved ✓'; setTimeout(() => b.textContent = 'Save', 1500); summary();
  } catch (er) { alert(er.message); }
});
const th = localStorage.getItem('ctb-theme') || 'light'; document.documentElement.dataset.theme = th; $('#themeBtn').textContent = th === 'dark' ? '☀️' : '🌙';
$('#themeBtn').onclick = () => { const n = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark'; document.documentElement.dataset.theme = n; localStorage.setItem('ctb-theme', n); $('#themeBtn').textContent = n === 'dark' ? '☀️' : '🌙'; };
if (token) start();
