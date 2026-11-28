const $ = id => document.getElementById(id);
let cid = 'anon-' + Math.random().toString(36).slice(2);
try { cid = localStorage.getItem('cid') || (localStorage.setItem('cid', cid), cid); } catch (e) {}

const map = L.map('map', { worldCopyJump: true, minZoom: 2 }).setView([20, 0], 2);
L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors', maxZoom: 18, className: 'dark-tiles' }).addTo(map);
const icon = L.divIcon({ className: '', html: '<div style="width:18px;height:18px;border-radius:50%;background:#ffb347;box-shadow:0 0 0 6px #ffb34744,0 0 24px #ffb347"></div>', iconSize: [18, 18], iconAnchor: [9, 9] });
const marker = L.marker([0, 0], { icon }).addTo(map);
const trail = L.polyline([], { color: '#ffb347', weight: 2, opacity: .6, dashArray: '4 6' }).addTo(map);
const spots = L.layerGroup().addTo(map);
let pending = null, pendingMarker = null, followed = false;

const say = t => { $('msg').textContent = t || ''; };
async function api(path, opts) {
  try {
    const r = await fetch(path, opts);
    if (r.status === 204) return true;
    const d = await r.json();
    if (!r.ok) { say(d.error || 'Request failed.'); return null; }
    return d;
  } catch (e) { say('Cannot reach the server. Check your connection.'); return null; }
}

function segments(pts) { // split at the date line so the trail doesn't streak across the map
  const out = []; let cur = [];
  pts.forEach((p, i) => {
    if (i && Math.abs(p.lon - pts[i - 1].lon) > 180) { out.push(cur); cur = []; }
    cur.push([p.lat, p.lon]);
  });
  out.push(cur); return out;
}
async function loadTrail() {
  const pts = await api('/api/trail'); if (!pts) return;
  trail.setLatLngs(segments(pts));
}
async function tick() {
  const d = await api('/api/iss'); if (!d) return;
  say('');
  marker.setLatLng([d.latitude, d.longitude]);
  $('sLat').textContent = d.latitude.toFixed(2) + '°';
  $('sLon').textContent = d.longitude.toFixed(2) + '°';
  $('sAlt').textContent = Math.round(d.altitude).toLocaleString();
  $('sVel').textContent = Math.round(d.velocity).toLocaleString();
  if (!followed) { map.setView([d.latitude, d.longitude], 3); followed = true; }
}

function setPending(lat, lon) {
  pending = { lat, lon };
  if (pendingMarker) pendingMarker.remove();
  pendingMarker = L.circleMarker([lat, lon], { radius: 7, color: '#fff', fillOpacity: .2 }).addTo(map);
  say(`Selected ${lat.toFixed(2)}, ${lon.toFixed(2)}. Name it and save.`);
}
map.on('click', e => setPending(e.latlng.lat, e.latlng.lng));
$('loc').onclick = () => {
  if (!navigator.geolocation) return say('Your browser does not support location. Click the map instead.');
  navigator.geolocation.getCurrentPosition(p => { setPending(p.coords.latitude, p.coords.longitude); map.setView([p.coords.latitude, p.coords.longitude], 4); },
    () => say('Location blocked. Click the map to choose a spot instead.'));
};
$('f').onsubmit = async e => {
  e.preventDefault();
  if (!pending) return say('Click the map or use your location first.');
  const s = await api('/api/locations', { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ cid, name: $('name').value.trim(), ...pending }) });
  if (s) { $('name').value = ''; pending = null; if (pendingMarker) pendingMarker.remove(); say('Saved.'); loadSpots(); }
};

const fmt = iso => new Date(iso).toLocaleString([], { weekday: 'short', hour: 'numeric', minute: '2-digit' });
async function loadSpots() {
  const rows = await api('/api/locations?cid=' + encodeURIComponent(cid)); if (!rows) return;
  spots.clearLayers(); $('list').innerHTML = '';
  if (!rows.length) { const li = document.createElement('li'); li.textContent = 'No spots yet. Save one to see upcoming passes.'; li.style.color = 'var(--dim)'; $('list').append(li); }
  rows.forEach(s => {
    L.circleMarker([s.lat, s.lon], { radius: 6, color: '#7ec8ff', fillOpacity: .6 }).bindTooltip(s.name).addTo(spots);
    const li = document.createElement('li');
    const t = document.createElement('div'); t.className = 't';
    const n = document.createElement('span'); n.textContent = s.name;
    const del = document.createElement('button'); del.className = 'ghost'; del.textContent = 'Delete';
    del.onclick = async () => { if (await api(`/api/locations/${s.id}?cid=${encodeURIComponent(cid)}`, { method: 'DELETE' })) loadSpots(); };
    t.append(n, del);
    const sm = document.createElement('small'); sm.textContent = `${s.lat.toFixed(2)}, ${s.lon.toFixed(2)}`;
    const p = document.createElement('div'); p.className = 'p';
    const b = document.createElement('button'); b.textContent = 'Show next passes';
    b.onclick = async () => {
      b.disabled = true; b.textContent = 'Calculating...';
      const r = await api(`/api/passes?lat=${s.lat}&lon=${s.lon}`);
      if (!r) { b.disabled = false; b.textContent = 'Show next passes'; return; }
      p.textContent = r.length ? '' : 'No passes above 10° in the next 3 days.';
      r.forEach(x => { const d = document.createElement('div'); d.textContent = `${fmt(x.start)} to ${new Date(x.end).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}, peaks ${Math.round(x.maxElevation)}°`; p.append(d); });
      b.remove();
    };
    p.append(b); li.append(t, sm, p); $('list').append(li);
  });
}
tick(); loadTrail(); loadSpots();
setInterval(tick, 5000); setInterval(loadTrail, 60000);
