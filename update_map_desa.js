const fs = require('fs');
const path = require('path');
const { createClient } = require('@supabase/supabase-js');

const SUPABASE_URL = 'https://hmshfssjxudjllfgohal.supabase.co';
const SUPABASE_ANON_KEY = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6Imhtc2hmc3NqeHVkamxsZmdvaGFsIiwicm9sZSI6ImFub24iLCJpYXQiOjE3ODQ0Njc3NjEsImV4cCI6MjEwMDA0Mzc2MX0.4lt3iRVD9ktBUiatDk6DCJlSV1FAwQ1p5qPCwex31PM';
const SQL_URL = 'https://raw.githubusercontent.com/cahyadsn/wilayah_boundaries/main/db/kel/35/wilayah_boundaries_kel_35.08.sql';

const BOUNDARIES_FILE = path.join(__dirname, 'data', 'lumajang_desa_boundaries.json');
const MAP_NETWORK_FILE = path.join(__dirname, 'data', 'map_network.json');

function extractRings(rawPath) {
  const rings = [];
  function walk(arr) {
    if (!Array.isArray(arr) || arr.length === 0) return;
    if (Array.isArray(arr[0]) && typeof arr[0][0] === 'number') {
      rings.push(arr);
    } else {
      for (const child of arr) walk(child);
    }
  }
  walk(rawPath);
  return rings;
}

function computeBbox(rings) {
  let minLat = Infinity, maxLat = -Infinity, minLng = Infinity, maxLng = -Infinity;
  for (const ring of rings) {
    for (const pt of ring) {
      const lat = pt[0], lng = pt[1];
      if (lat < minLat) minLat = lat;
      if (lat > maxLat) maxLat = lat;
      if (lng < minLng) minLng = lng;
      if (lng > maxLng) maxLng = lng;
    }
  }
  return [minLat, maxLat, minLng, maxLng];
}

function pointInRing(lat, lng, ring) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const xi = ring[i][0], yi = ring[i][1];
    const xj = ring[j][0], yj = ring[j][1];
    const intersect = ((yi > lng) !== (yj > lng)) && (lat < (xj - xi) * (lng - yi) / ((yj - yi) || 1e-12) + xi);
    if (intersect) inside = !inside;
  }
  return inside;
}

function pointInRings(lat, lng, rings) {
  for (const ring of rings) {
    if (pointInRing(lat, lng, ring)) return true;
  }
  return false;
}

function fallbackDesaFromMeta(item) {
  const odp = String(item.odp || item.name || '').toUpperCase();
  const id = String(item.id || '').toUpperCase();
  const alamat = String(item.alamat || '').toUpperCase();
  const router = String(item.modemData?.router_name || item.modemData?.router_id || item.router_name || item.router_id || '').toUpperCase();
  const combined = `${odp} ${id} ${alamat} ${router}`;

  if (combined.includes('RDG') || combined.includes('RANDUAGUNG')) return 'DESA RANDUAGUNG';
  if (combined.includes('KRASAK')) return 'DESA KRASAK';
  if (combined.includes('WNJ') || combined.includes('WONOREJO') || combined.includes('KEDUNGJAJANG') || combined.includes('KDJ')) return 'DESA WONOREJO';
  if (combined.includes('BJW') || combined.includes('BANJARWARU')) return 'DESA BANJARWARU';
  if (combined.includes('TKNG') || combined.includes('TEKUNG')) return 'DESA TEKUNG';
  if (combined.includes('KBN') || combined.includes('KEBONAN') || combined.includes('KLAKAH') || combined.includes('KLK')) return 'DESA KEBONAN';
  if (combined.includes('KT-') || combined.includes('KT/') || combined.includes('ODP-KT') || combined.includes('KOTA') || combined.includes('LUMAJANG')) return 'KELURAHAN LUMAJANG';
  if (combined.includes('SDO') || combined.includes('SENDURO')) return 'DESA SENDURO';
  if (combined.includes('CDP') || combined.includes('CANDIPURO')) return 'DESA CANDIPURO';
  if (combined.includes('PSR') || combined.includes('PASRUJAMBE')) return 'DESA PASRUJAMBE';
  return 'DESA SUKODONO';
}

function resolveDesa(lat, lng, item, boundaries) {
  const latNum = Number(lat);
  const lngNum = Number(lng);
  if (!isNaN(latNum) && !isNaN(lngNum) && latNum > -8.4 && latNum < -7.8 && lngNum > 112.8 && lngNum < 113.5) {
    // 1. Ray casting within bounding boxes
    for (const d of boundaries) {
      const [minLat, maxLat, minLng, maxLng] = d.bbox;
      if (latNum >= minLat && latNum <= maxLat && lngNum >= minLng && lngNum <= maxLng) {
        if (pointInRings(latNum, lngNum, d.rings)) {
          return { label: d.label, method: 'polygon' };
        }
      }
    }
    // 2. Fallback nearest centroid for points right on river/road borders
    let nearest = null;
    let bestDist = Infinity;
    for (const d of boundaries) {
      const dist = Math.hypot(latNum - d.lat, lngNum - d.lng);
      if (dist < bestDist) {
        bestDist = dist;
        nearest = d;
      }
    }
    if (nearest) return { label: nearest.label, method: 'centroid' };
  }
  return { label: fallbackDesaFromMeta(item), method: 'meta' };
}

async function main() {
  console.log('1. Downloading official Lumajang village boundaries...');
  const resp = await fetch(SQL_URL);
  if (!resp.ok) {
    throw new Error(`HTTP ${resp.status} downloading ${SQL_URL}`);
  }
  const sqlText = await resp.text();
  const lines = sqlText.split(/\r?\n/);

  const boundaries = [];
  const rowRegex = /^\s*\('(35\.08\.[^']+)','((?:[^']|'')*)',(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?),'(\[.*\])'\)[,;]?\s*$/;

  for (const line of lines) {
    const m = line.match(rowRegex);
    if (!m) continue;
    const kode = m[1];
    const namaRaw = m[2].replace(/''/g, "'").trim();
    const lat = parseFloat(m[3]);
    const lng = parseFloat(m[4]);
    let rawPath;
    try {
      rawPath = JSON.parse(m[5]);
    } catch (e) {
      continue;
    }
    const parts = kode.split('.');
    const seg4 = parts[3] || '';
    const prefix = seg4.startsWith('1') ? 'KELURAHAN' : 'DESA';
    const label = `${prefix} ${namaRaw.toUpperCase()}`;
    const rings = extractRings(rawPath);
    if (rings.length === 0) continue;
    const bbox = computeBbox(rings);
    boundaries.push({ kode, nama: namaRaw, label, lat, lng, bbox, rings });
  }

  console.log(`Parsed ${boundaries.length} desa/kelurahan boundaries in Lumajang.`);
  if (boundaries.length === 0) {
    throw new Error('Zero boundaries parsed from SQL!');
  }

  fs.writeFileSync(BOUNDARIES_FILE, JSON.stringify(boundaries), 'utf8');
  console.log(`Saved ${BOUNDARIES_FILE}`);

  console.log('2. Updating data/map_network.json...');
  const mapData = JSON.parse(fs.readFileSync(MAP_NETWORK_FILE, 'utf8'));

  let stats = { polygon: 0, centroid: 0, meta: 0, validCoordsTotal: 0, validCoordsInPolygon: 0 };

  const applyToList = (list, isPelanggan = false) => {
    if (!Array.isArray(list)) return;
    for (const item of list) {
      const latNum = Number(item.lat);
      const lngNum = Number(item.lng);
      const isValidLumajang = !isNaN(latNum) && !isNaN(lngNum) && latNum > -8.4 && latNum < -7.8 && lngNum > 112.8 && lngNum < 113.5;
      const res = resolveDesa(item.lat, item.lng, item, boundaries);
      stats[res.method]++;
      if (isValidLumajang) {
        stats.validCoordsTotal++;
        if (res.method === 'polygon') stats.validCoordsInPolygon++;
      }

      item.desa = res.label;
      item.kec = res.label;

      if (isPelanggan) {
        const curAlamat = String(item.alamat || '').trim();
        const upperAlamat = curAlamat.toUpperCase();
        if (!curAlamat || curAlamat === '-' || /^KECAMATAN\b/i.test(curAlamat) || upperAlamat === 'KOTA') {
          item.alamat = res.label;
        }
      }
    }
  };

  applyToList(mapData.pelanggans, true);
  applyToList(mapData.odps, false);
  applyToList(mapData.odcs, false);

  const polygonRate = stats.validCoordsTotal > 0 ? ((stats.validCoordsInPolygon / stats.validCoordsTotal) * 100).toFixed(2) : '0';
  console.log('Resolution stats:', stats, `Polygon hit rate: ${polygonRate}%`);

  fs.writeFileSync(MAP_NETWORK_FILE, JSON.stringify(mapData, null, 2), 'utf8');
  console.log(`Updated ${MAP_NETWORK_FILE}`);

  console.log('3. Syncing updated map_network_full to Supabase...');
  const sb = createClient(SUPABASE_URL, SUPABASE_ANON_KEY);

  const { error: err1 } = await sb
    .from('app_settings')
    .upsert({ setting_key: 'map_network_full', setting_value: mapData }, { onConflict: 'setting_key' });

  if (err1) {
    throw new Error(`Supabase map_network_full upsert failed: ${err1.message}`);
  }

  const { error: err2 } = await sb
    .from('app_settings')
    .upsert({ setting_key: 'map_network_last_update', setting_value: String(Date.now()) }, { onConflict: 'setting_key' });

  if (err2) {
    throw new Error(`Supabase map_network_last_update upsert failed: ${err2.message}`);
  }

  console.log('Supabase sync successful!');
}

main().catch(err => {
  console.error('FATAL:', err);
  process.exit(1);
});
