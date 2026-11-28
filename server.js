const express = require('express');
const { Pool } = require('pg');
const sat = require('satellite.js');

const app = express();
app.use(express.json());
app.use(express.static('public'));

const url = process.env.DATABASE_URL;
const pool = new Pool({
  connectionString: url,
  ssl: url && !/localhost|127\.0\.0\.1/.test(url) ? { rejectUnauthorized: false } : false,
});
const API = 'https://api.wheretheiss.at/v1/satellites/25544';
const cache = { iss: { t: 0, d: null }, tle: { t: 0, d: null } };

async function getJSON(u) {
  const r = await fetch(u);
  if (!r.ok) throw new Error('Upstream ' + r.status);
  return r.json();
}
async function current() {
  if (cache.iss.d && Date.now() - cache.iss.t < 4000) return cache.iss.d;
  cache.iss = { t: Date.now(), d: await getJSON(API) };
  return cache.iss.d;
}
async function tle() {
  if (cache.tle.d && Date.now() - cache.tle.t < 3600e3) return cache.tle.d;
  cache.tle = { t: Date.now(), d: await getJSON(API + '/tles') };
  return cache.tle.d;
}

async function init() {
  await pool.query(`CREATE TABLE IF NOT EXISTS positions (
    ts BIGINT PRIMARY KEY, lat DOUBLE PRECISION, lon DOUBLE PRECISION, alt DOUBLE PRECISION)`);
  await pool.query(`CREATE TABLE IF NOT EXISTS locations (
    id SERIAL PRIMARY KEY, cid TEXT NOT NULL, name TEXT NOT NULL,
    lat DOUBLE PRECISION NOT NULL, lon DOUBLE PRECISION NOT NULL, created TIMESTAMPTZ DEFAULT now())`);
  // Backfill the last 90 minutes so the trail is never empty on a fresh database
  const { rows } = await pool.query('SELECT count(*)::int AS n FROM positions WHERE ts > $1', [Math.floor(Date.now() / 1000) - 5400]);
  if (rows[0].n < 5) {
    try {
      const now = Math.floor(Date.now() / 1000);
      const ts = Array.from({ length: 10 }, (_, i) => now - i * 540);
      const pts = await getJSON(`${API}/positions?timestamps=${ts.join(',')}&units=kilometers`);
      for (const p of pts) await save(p);
    } catch (e) { console.warn('Backfill skipped:', e.message); }
  }
}
async function save(p) {
  await pool.query('INSERT INTO positions(ts,lat,lon,alt) VALUES($1,$2,$3,$4) ON CONFLICT DO NOTHING',
    [Math.floor(p.timestamp), p.latitude, p.longitude, p.altitude || 408]);
}
async function record() {
  try { await save(await current()); } catch (e) { console.warn('Record failed:', e.message); }
}

function nextPasses(lat, lon, l1, l2, count = 5) {
  const rec = sat.twoline2satrec(l1, l2);
  const obs = { latitude: sat.degreesToRadians(lat), longitude: sat.degreesToRadians(lon), height: 0 };
  const out = []; let cur = null; const now = Date.now();
  for (let s = 0; s <= 3 * 86400 && out.length < count; s += 20) {
    const d = new Date(now + s * 1000);
    const pv = sat.propagate(rec, d);
    if (!pv.position) continue;
    const la = sat.ecfToLookAngles(obs, sat.eciToEcf(pv.position, sat.gstime(d)));
    const el = sat.radiansToDegrees(la.elevation);
    if (el > 10) {
      if (!cur) cur = { start: d.toISOString(), maxElevation: el };
      cur.maxElevation = Math.max(cur.maxElevation, el);
      cur.end = d.toISOString();
    } else if (cur) { out.push(cur); cur = null; }
  }
  return out;
}

const wrap = fn => (req, res) => fn(req, res).catch(e => {
  console.error(e.message);
  res.status(502).json({ error: 'Something went wrong. Try again in a moment.' });
});

app.get('/api/iss', wrap(async (q, r) => r.json(await current())));

app.get('/api/trail', wrap(async (q, r) => {
  const { rows } = await pool.query('SELECT ts,lat,lon FROM positions WHERE ts > $1 ORDER BY ts', [Math.floor(Date.now() / 1000) - 7200]);
  r.json(rows);
}));

app.get('/api/passes', wrap(async (q, r) => {
  const lat = parseFloat(q.query.lat), lon = parseFloat(q.query.lon);
  if (!isFinite(lat) || !isFinite(lon)) return r.status(400).json({ error: 'lat and lon are required' });
  const t = await tle();
  r.json(nextPasses(lat, lon, t.line1, t.line2));
}));

app.get('/api/locations', wrap(async (q, r) => {
  const { rows } = await pool.query('SELECT id,name,lat,lon FROM locations WHERE cid=$1 ORDER BY id DESC', [String(q.query.cid || '')]);
  r.json(rows);
}));

app.post('/api/locations', wrap(async (q, r) => {
  const { cid, name, lat, lon } = q.body || {};
  if (!cid || !name || !isFinite(lat) || !isFinite(lon)) return r.status(400).json({ error: 'name, lat and lon are required' });
  const { rows } = await pool.query('INSERT INTO locations(cid,name,lat,lon) VALUES($1,$2,$3,$4) RETURNING id,name,lat,lon',
    [String(cid), String(name).slice(0, 60), lat, lon]);
  r.status(201).json(rows[0]);
}));

app.delete('/api/locations/:id', wrap(async (q, r) => {
  await pool.query('DELETE FROM locations WHERE id=$1 AND cid=$2', [q.params.id, String(q.query.cid || '')]);
  r.status(204).end();
}));

const port = process.env.PORT || 3000;
init().then(() => {
  record(); setInterval(record, 60000);
  app.listen(port, () => console.log('Orbit Watch on ' + port));
}).catch(e => { console.error('Database setup failed:', e.message); process.exit(1); });
