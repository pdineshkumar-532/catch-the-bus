const rad = Math.PI / 180;

function haversine(a, b) {
  const dLa = (b.lat - a.lat) * rad, dLo = (b.lng - a.lng) * rad;
  const h = Math.sin(dLa / 2) ** 2 + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLo / 2) ** 2;
  return 12742 * Math.asin(Math.sqrt(h));
}

function bearing(a, b) {
  const p1 = a.lat * rad, p2 = b.lat * rad, dl = (b.lng - a.lng) * rad;
  const y = Math.sin(dl) * Math.cos(p2), x = Math.cos(p1) * Math.sin(p2) - Math.sin(p1) * Math.cos(p2) * Math.cos(dl);
  return (Math.atan2(y, x) / rad + 360) % 360;
}

// stops: [{lat,lng,cum}] where cum = km travelled along the route at that stop
function pointAt(stops, d) {
  d = Math.max(0, Math.min(stops[stops.length - 1].cum, d));
  let i = 0;
  while (i < stops.length - 2 && stops[i + 1].cum < d) i++;
  const a = stops[i], b = stops[i + 1], t = (d - a.cum) / ((b.cum - a.cum) || 1);
  return { lat: a.lat + (b.lat - a.lat) * t, lng: a.lng + (b.lng - a.lng) * t, heading: bearing(a, b) };
}

// Snap a GPS fix onto the route line -> distance along the route (km) and offset from the line (km)
function project(stops, lat, lng) {
  const k = Math.cos(lat * rad);
  let best = { distKm: 0, offKm: Infinity };
  for (let i = 0; i < stops.length - 1; i++) {
    const a = stops[i], b = stops[i + 1];
    const vx = (b.lng - a.lng) * k, vy = b.lat - a.lat, px = (lng - a.lng) * k, py = lat - a.lat;
    const t = Math.max(0, Math.min(1, (vx * px + vy * py) / ((vx * vx + vy * vy) || 1)));
    const off = Math.hypot(px - vx * t, py - vy * t) * 111.2;
    if (off < best.offKm) best = { distKm: a.cum + t * (b.cum - a.cum), offKm: off };
  }
  return best;
}

module.exports = { haversine, bearing, pointAt, project };
