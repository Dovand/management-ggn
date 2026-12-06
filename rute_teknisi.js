// ============================================================================
// RUTE & JARAK TEKNISI (TRACKING PERJALANAN HARIAN BERBASIS TAGING & TIKET)
// ============================================================================
(function () {
  'use strict';

  const DEFAULT_OFFICE = {
    name: 'Kantor PT. Mahawira Nusantara Grup',
    lat: -8.133303,
    lng: 113.229962
  };

  const INVALID_TECH_NAMES = ['PSB', 'GGN', 'GAMAS', 'PROJECT', 'MIGRASI', 'LAINNYA', 'PSB/GGN', '-', ''];

  const R = {
    map: null,
    routeLayer: null,
    markerLayer: null,
    office: null,
    mapLookup: null, // { byId, byName, byOdp }
    lastDayTickets: [],
    lastTechSummaries: [],
    isLoading: false
  };

  function escapeHtml(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function calcDistKm(lat1, lng1, lat2, lng2) {
    const rad = Math.PI / 180;
    const dLat = (lat2 - lat1) * rad;
    const dLng = (lng2 - lng1) * rad;
    const a = Math.sin(dLat / 2) ** 2 +
      Math.cos(lat1 * rad) * Math.cos(lat2 * rad) * Math.sin(dLng / 2) ** 2;
    return 6371 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  }

  function parseCoordStr(raw) {
    if (!raw || raw === '-') return null;
    const str = String(raw).trim();
    // Format URL Google Maps ?q=-8.123,113.234 atau @-8.123,113.234
    const urlM = str.match(/(-?\d{1,2}\.\d{3,})\s*[,\s]\s*(-?\d{2,3}\.\d{3,})/);
    if (urlM) {
      const lat = parseFloat(urlM[1]);
      const lng = parseFloat(urlM[2]);
      if (!isNaN(lat) && !isNaN(lng) && lat < -5 && lat > -10 && lng > 110 && lng < 116) {
        return { lat, lng };
      }
    }
    return null;
  }

  function getOfficeCoord() {
    if (R.office) return R.office;
    try {
      const saved = JSON.parse(localStorage.getItem('mahawira_office_coord') || 'null');
      if (saved && typeof saved.lat === 'number' && typeof saved.lng === 'number') {
        R.office = saved;
        return R.office;
      }
    } catch (_) {}
    R.office = { ...DEFAULT_OFFICE };
    return R.office;
  }

  function saveOfficeCoord(name, lat, lng) {
    R.office = { name: name || DEFAULT_OFFICE.name, lat, lng };
    try { localStorage.setItem('mahawira_office_coord', JSON.stringify(R.office)); } catch (_) {}
    if (window.sb) {
      window.sb.from('app_settings').upsert({
        setting_key: 'mahawira_office_coord',
        setting_value: JSON.stringify(R.office),
        setting_type: 'json',
        updated_at: new Date().toISOString()
      }, { onConflict: 'setting_key' }).then(() => {}).catch(() => {});
    }
  }

  async function loadOfficeFromDb() {
    if (!window.sb) return;
    try {
      const { data } = await window.sb
        .from('app_settings')
        .select('setting_value')
        .eq('setting_key', 'mahawira_office_coord')
        .maybeSingle();
      if (data && data.setting_value) {
        const parsed = typeof data.setting_value === 'string' ? JSON.parse(data.setting_value) : data.setting_value;
        if (parsed && typeof parsed.lat === 'number' && typeof parsed.lng === 'number') {
          R.office = parsed;
          try { localStorage.setItem('mahawira_office_coord', JSON.stringify(R.office)); } catch (_) {}
        }
      }
    } catch (_) {}
  }

  async function ensureMapLookup() {
    if (R.mapLookup) return R.mapLookup;
    let mapData = (window.GisMapState && window.GisMapState.data && (window.GisMapState.data.pelanggans || []).length > 0)
      ? window.GisMapState.data
      : null;

    if (!mapData && window.sb) {
      try {
        const { data } = await window.sb
          .from('app_settings')
          .select('setting_value')
          .eq('setting_key', 'map_network_full')
          .maybeSingle();
        if (data && data.setting_value) {
          mapData = typeof data.setting_value === 'string' ? JSON.parse(data.setting_value) : data.setting_value;
        }
      } catch (_) {}
    }

    if (!mapData) {
      try {
        const res = await fetch('data/map_network.json?v=' + Date.now());
        if (res.ok) mapData = await res.json();
      } catch (_) {}
    }

    const byId = new Map();
    const byName = new Map();
    const byOdp = new Map();
    const norm = s => String(s || '').toLowerCase().replace(/[^a-z0-9]/g, '');

    if (mapData) {
      (mapData.pelanggans || []).forEach(p => {
        if (!p || typeof p.lat !== 'number' || typeof p.lng !== 'number') return;
        const cid = norm(p.id);
        if (cid && !cid.startsWith('plg')) byId.set(cid, { lat: p.lat, lng: p.lng, label: p.nama, desa: p.desa || p.kec });
        const cn = norm(p.nama);
        if (cn && cn.length >= 4 && !byName.has(cn)) byName.set(cn, { lat: p.lat, lng: p.lng, label: p.nama, desa: p.desa || p.kec });
      });
      (mapData.odps || []).forEach(o => {
        if (!o || typeof o.lat !== 'number' || typeof o.lng !== 'number') return;
        const co = norm(o.name);
        if (co) byOdp.set(co, { lat: o.lat, lng: o.lng, label: o.name, desa: o.desa || o.kec });
      });
    }

    R.mapLookup = { byId, byName, byOdp };
    return R.mapLookup;
  }

  function resolveTicketCoord(t, lookup) {
    // Prioritas 1: Taging lokasi yang dikirim teknisi saat progres!
    const c1 = parseCoordStr(t.taging_lokasi);
    if (c1) return { ...c1, source: 'Taging Lokasi' };

    // Prioritas 2: Taging ODP / koordinat titik putus
    const c2 = parseCoordStr(t.taging_odp) || parseCoordStr(t.koordinat_tipus);
    if (c2) return { ...c2, source: 'Taging ODP/Tipus' };

    // Prioritas 3: Cocokkan ID Pelanggan / Nama / ODP dengan Peta Jaringan
    if (lookup) {
      const norm = s => String(s || '').toLowerCase().replace(/[^a-z0-9]/g, '');
      const cid = norm(t.kodePelanggan);
      if (cid && lookup.byId.has(cid)) {
        const hit = lookup.byId.get(cid);
        return { lat: hit.lat, lng: hit.lng, source: 'Pin Peta (ID)' };
      }
      const cn = norm(t.customer);
      if (cn && lookup.byName.has(cn)) {
        const hit = lookup.byName.get(cn);
        return { lat: hit.lat, lng: hit.lng, source: 'Pin Peta (Nama)' };
      }
      const co = norm(t.odppelanggan || t.odp);
      if (co && lookup.byOdp.has(co)) {
        const hit = lookup.byOdp.get(co);
        return { lat: hit.lat, lng: hit.lng, source: 'Pin ODP' };
      }
    }
    return null;
  }

  function parseTicketTechs(t) {
    let arr = t.technicians || [];
    if (typeof arr === 'string') {
      try { arr = JSON.parse(arr); } catch (_) { arr = arr.split(',').map(s => s.trim()); }
    }
    if (!Array.isArray(arr)) return [];
    return arr
      .map(n => String(n || '').trim())
      .filter(n => n && !INVALID_TECH_NAMES.includes(n.toUpperCase()));
  }

  function getTicketTimeMs(t) {
    const raw = t.closedAt || t.closedat || t.closeticket || t.createdAt;
    if (!raw) return 0;
    const d = new Date(raw);
    return isNaN(d.getTime()) ? 0 : d.getTime();
  }

  function fmtJam(ms) {
    if (!ms) return '-';
    const d = new Date(ms);
    if (isNaN(d.getTime())) return '-';
    return d.toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit' });
  }

  const osrmRouteCache = new Map();

  async function fetchOsrmRoute(waypoints) {
    // waypoints: [{lat, lng}, ...]
    if (!waypoints || waypoints.length < 2) return null;
    // Batasi max 25 titik per request OSRM publik
    const pts = waypoints.slice(0, 25);
    const coordStr = pts.map(p => `${p.lng.toFixed(6)},${p.lat.toFixed(6)}`).join(';');
    if (osrmRouteCache.has(coordStr)) return osrmRouteCache.get(coordStr);

    const endpoints = [
      `https://router.project-osrm.org/route/v1/driving/${coordStr}?overview=full&geometries=geojson`,
      `https://routing.openstreetmap.de/routed-car/route/v1/driving/${coordStr}?overview=full&geometries=geojson`
    ];

    for (const url of endpoints) {
      try {
        const ctrl = new AbortController();
        const timer = setTimeout(() => ctrl.abort(), 10000);
        const res = await fetch(url, { signal: ctrl.signal });
        clearTimeout(timer);
        if (!res.ok) continue;
        const json = await res.json();
        if (json && json.code === 'Ok' && json.routes && json.routes[0]) {
          const route = json.routes[0];
          const latlngs = (route.geometry && route.geometry.coordinates || []).map(c => [c[1], c[0]]);
          const legKm = (route.legs || []).map(l => (l.distance || 0) / 1000);
          const result = {
            totalKm: (route.distance || 0) / 1000,
            durationMin: Math.round((route.duration || 0) / 60),
            latlngs,
            legKm,
            isRoadRoute: true
          };
          osrmRouteCache.set(coordStr, result);
          return result;
        }
      } catch (_) {}
    }
    return null;
  }

  function buildFallbackRoute(waypoints) {
    const latlngs = waypoints.map(p => [p.lat, p.lng]);
    const legKm = [];
    let totalKm = 0;
    for (let i = 0; i < waypoints.length - 1; i++) {
      // Faktor jalan raya 1.25x dari garis lurus
      const d = calcDistKm(waypoints[i].lat, waypoints[i].lng, waypoints[i + 1].lat, waypoints[i + 1].lng) * 1.25;
      legKm.push(d);
      totalKm += d;
    }
    return {
      totalKm,
      durationMin: Math.round((totalKm / 30) * 60), // estimasi kecepatan rata-rata motor 30 km/jam
      latlngs,
      legKm,
      isRoadRoute: false
    };
  }

  function ensureMapInitialized() {
    const el = document.getElementById('ruteTechMap');
    if (!el || typeof L === 'undefined') return;
    if (R.map) {
      setTimeout(() => R.map.invalidateSize(), 120);
      return;
    }

    const off = getOfficeCoord();
    R.map = L.map('ruteTechMap', {
      center: [off.lat, off.lng],
      zoom: 13,
      zoomControl: true
    });

    const googleHybrid = L.tileLayer('https://mt{s}.google.com/vt/lyrs=y&x={x}&y={y}&z={z}', {
      subdomains: ['0', '1', '2', '3'],
      maxZoom: 21,
      attribution: 'Google Satelit'
    });
    const googleStreets = L.tileLayer('https://mt{s}.google.com/vt/lyrs=m&x={x}&y={y}&z={z}', {
      subdomains: ['0', '1', '2', '3'],
      maxZoom: 21,
      attribution: 'Google Maps'
    });
    googleStreets.addTo(R.map);
    L.control.layers({ '🗺️ Jalan (Maps)': googleStreets, '🛰️ Satelit': googleHybrid }, null, { position: 'topright' }).addTo(R.map);

    R.routeLayer = L.layerGroup().addTo(R.map);
    R.markerLayer = L.layerGroup().addTo(R.map);
    setTimeout(() => R.map.invalidateSize(), 200);
  }

  async function loadMonicaGpsTracksForDate(dateStr) {
    if (!window.sb) return {};
    try {
      const { data, error } = await window.sb
        .from('app_settings')
        .select('setting_value')
        .eq('setting_key', 'tech_gps_track_' + dateStr)
        .maybeSingle();
      if (!error && data && data.setting_value) {
        const parsed = typeof data.setting_value === 'string' ? JSON.parse(data.setting_value) : data.setting_value;
        return parsed && typeof parsed === 'object' ? parsed : {};
      }
    } catch (_) {}
    return {};
  }

  async function loadTicketsForDate(dateStr) {
    // Ambil dari Supabase langsung agar 100% akurat & lengkap untuk tanggal berapa pun
    if (window.sb) {
      try {
        const startIso = `${dateStr}T00:00:00+07:00`;
        const endIso = `${dateStr}T23:59:59+07:00`;
        const { data, error } = await window.sb
          .from('tickets')
          .select('id,ticketid,customer,jenistiket,jenisgangguan,technicians,status,createdAt,closedAt,closedat,closeticket,taging_lokasi,taging_odp,koordinat_tipus,odppelanggan,odp,kodePelanggan,wilayahpelanggan,alamat')
          .or(`and(createdAt.gte.${startIso},createdAt.lte.${endIso}),and(closedAt.gte.${startIso},closedAt.lte.${endIso})`)
          .order('createdAt', { ascending: true });
        if (!error && Array.isArray(data)) return data;
      } catch (e) {
        console.warn('[RUTE TEKNISI] Gagal query Supabase:', e);
      }
    }

    // Fallback ke window.tickets
    const all = Array.isArray(window.tickets) ? window.tickets : [];
    return all.filter(t => {
      const c = String(t.createdAt || '').slice(0, 10);
      const cl = String(t.closedAt || t.closedat || '').slice(0, 10);
      return c === dateStr || cl === dateStr;
    });
  }

  async function renderAllTechniciansSummary(techMap, includeReturn) {
    const office = getOfficeCoord();
    const listEl = document.getElementById('ruteTimelineContainer');
    const techNames = Object.keys(techMap).sort();

    if (techNames.length === 0) {
      setKpis(0, 0, '-', '-', false);
      if (R.routeLayer) R.routeLayer.clearLayers();
      if (R.markerLayer) R.markerLayer.clearLayers();
      drawOfficeMarker(office);
      if (listEl) {
        listEl.innerHTML = `<div style="padding:28px;text-align:center;color:#64748b;font-size:13px;">Tidak ada tiket / aktivitas teknisi pada tanggal ini.</div>`;
      }
      return;
    }

    if (listEl) {
      listEl.innerHTML = `<div style="padding:24px;text-align:center;color:#0284c7;font-size:12.5px;font-weight:700;"><i class="fas fa-spinner fa-spin"></i> Menghitung rute jalan raya untuk ${techNames.length} teknisi...</div>`;
    }

    // Hitung rute jalan raya ASLI (OSRM) untuk setiap teknisi secara paralel (bukan garis lurus potong kompas!)
    const summaries = await Promise.all(techNames.map(async (name) => {
      const stops = techMap[name].sort((a, b) => a.timeMs - b.timeMs);
      const validStops = stops.filter(s => s.coord);
      const waypoints = [office, ...validStops.map(s => s.coord)];
      if (includeReturn && validStops.length > 0) waypoints.push(office);

      let route = null;
      if (validStops.length > 0) {
        route = await fetchOsrmRoute(waypoints);
        if (!route) route = buildFallbackRoute(waypoints);
      } else {
        route = { totalKm: 0, durationMin: 0, latlngs: [], legKm: [], isRoadRoute: false };
      }

      return {
        name,
        totalTickets: stops.length,
        locatedCount: validStops.length,
        startTime: stops[0] ? fmtJam(stops[0].timeMs) : '-',
        endTime: stops[stops.length - 1] ? fmtJam(stops[stops.length - 1].timeMs) : '-',
        estKm: route.totalKm,
        durationMin: route.durationMin,
        route,
        stops
      };
    }));

    summaries.sort((a, b) => b.estKm - a.estKm);
    R.lastTechSummaries = summaries;

    const grandKm = summaries.reduce((acc, s) => acc + (s.estKm || 0), 0);
    const grandStops = summaries.reduce((acc, s) => acc + (s.totalTickets || 0), 0);
    const grandDur = summaries.reduce((acc, s) => acc + (s.durationMin || 0), 0);
    const anyRoad = summaries.some(s => s.route && s.route.isRoadRoute);

    setKpis(grandKm, grandStops, `${summaries.length} Teknisi`, `${grandDur} mnt`, anyRoad);

    // Tampilkan semua rute jalan raya asli di peta
    if (R.routeLayer) R.routeLayer.clearLayers();
    if (R.markerLayer) R.markerLayer.clearLayers();
    const boundsPts = [[office.lat, office.lng]];
    drawOfficeMarker(office);

    const colors = ['#2563eb', '#dc2626', '#16a34a', '#9333ea', '#ea580c', '#0891b2', '#be185d'];
    summaries.forEach((s, idx) => {
      const col = colors[idx % colors.length];
      const vStops = s.stops.filter(x => x.coord);
      if (vStops.length === 0) return;

      const linePts = (s.route && s.route.latlngs && s.route.latlngs.length >= 2)
        ? s.route.latlngs
        : [[office.lat, office.lng], ...vStops.map(x => [x.coord.lat, x.coord.lng])];
      vStops.forEach(x => boundsPts.push([x.coord.lat, x.coord.lng]));

      L.polyline(linePts, { color: '#ffffff', weight: 6.5, opacity: 0.7, lineCap: 'round', lineJoin: 'round', interactive: false }).addTo(R.routeLayer);
      L.polyline(linePts, {
        color: col,
        weight: 4,
        opacity: 0.9,
        dashArray: (s.route && s.route.isRoadRoute) ? null : '6,5',
        lineCap: 'round',
        lineJoin: 'round'
      })
        .bindTooltip(`🛵 ${escapeHtml(s.name)} (${s.estKm.toFixed(1)} km)`, { sticky: true })
        .addTo(R.routeLayer);

      vStops.forEach((st, si) => {
        L.circleMarker([st.coord.lat, st.coord.lng], {
          radius: 6, color: '#ffffff', fillColor: col, fillOpacity: 0.95, weight: 2
        })
          .bindPopup(`<b>${escapeHtml(s.name)}</b> (#${si + 1})<br>${escapeHtml(st.ticketid)} — ${escapeHtml(st.customer)}<br>Jam: ${fmtJam(st.timeMs)} · ${escapeHtml(st.coord.source)}`)
          .addTo(R.markerLayer);
      });
    });

    if (R.map && boundsPts.length > 1) {
      try { R.map.fitBounds(L.latLngBounds(boundsPts), { padding: [35, 35], maxZoom: 15 }); } catch (_) {}
    }

    if (listEl) {
      listEl.innerHTML = `
        <div style="font-size:12px; font-weight:800; color:#0f172a; margin-bottom:8px;">
          📊 Ringkasan Perjalanan Semua Teknisi (Rute Jalan Raya Asli)
        </div>
        <div style="display:flex; flex-direction:column; gap:7px;">
          ${summaries.map((s, idx) => {
            const col = colors[idx % colors.length];
            const safeN = s.name.replace(/\\/g, '\\\\').replace(/'/g, "\\'");
            return `
              <div style="display:flex; align-items:center; justify-content:space-between; gap:10px; background:#f8fafc; border:1px solid #e2e8f0; border-left:4px solid ${col}; border-radius:10px; padding:9px 11px;">
                <div style="min-width:0;">
                  <div style="font-weight:800; font-size:13px; color:#0f172a;">👷 ${escapeHtml(s.name)}</div>
                  <div style="font-size:11px; color:#64748b; margin-top:2px;">
                    🎫 <b>${s.totalTickets}</b> tiket (${s.locatedCount} ada GPS) &bull; 🕒 ${s.startTime} – ${s.endTime}
                  </div>
                </div>
                <div style="display:flex; align-items:center; gap:8px; flex-shrink:0;">
                  <div style="text-align:right;">
                    <div style="font-size:14px; font-weight:900; color:#0284c7;">${s.estKm.toFixed(1)} km</div>
                    <div style="font-size:9.5px; color:${s.route && s.route.isRoadRoute ? '#16a34a' : '#d97706'};">${s.route && s.route.isRoadRoute ? 'rute jalan' : 'estimasi'}</div>
                  </div>
                  <button type="button" onclick="window.ruteSelectTech('${safeN}')"
                    style="background:#0284c7; color:#fff; border:none; border-radius:8px; padding:6px 10px; font-size:11px; font-weight:800; cursor:pointer;">
                    🗺️ Detail
                  </button>
                </div>
              </div>
            `;
          }).join('')}
        </div>
      `;
    }
  }

  function drawOfficeMarker(office) {
    if (!R.markerLayer) return;
    const icon = L.divIcon({
      className: 'rute-office-pin',
      html: `<div style="background:#0f172a; color:#fff; border:2.5px solid #38bdf8; border-radius:50%; width:32px; height:32px; display:flex; align-items:center; justify-content:center; font-size:15px; box-shadow:0 4px 12px rgba(15,23,42,0.4);">🏢</div>`,
      iconSize: [32, 32],
      iconAnchor: [16, 16]
    });
    L.marker([office.lat, office.lng], { icon, zIndexOffset: 1000 })
      .bindPopup(`<b>🏢 ${escapeHtml(office.name)}</b><br>Titik Berangkat / Pulang<br><small>${office.lat.toFixed(6)}, ${office.lng.toFixed(6)}</small>`)
      .addTo(R.markerLayer);
  }

  function setKpis(km, stopsCount, timeRange, durationStr, isRoad) {
    const kKm = document.getElementById('ruteKpiKm');
    const kStops = document.getElementById('ruteKpiStops');
    const kTime = document.getElementById('ruteKpiTime');
    const kDur = document.getElementById('ruteKpiDur');
    if (kKm) kKm.innerHTML = `${Number(km || 0).toFixed(1)} <span style="font-size:13px;font-weight:700;">km</span> <span style="display:block;font-size:10px;font-weight:600;color:${isRoad ? '#16a34a' : '#d97706'};">${isRoad ? '✓ Rute Jalan Raya Asli' : '≈ Estimasi Jarak'}</span>`;
    if (kStops) kStops.textContent = `${stopsCount} Titik`;
    if (kTime) kTime.textContent = timeRange || '-';
    if (kDur) kDur.textContent = durationStr || '-';
  }

  async function renderSingleTechnicianRoute(techName, stops, includeReturn) {
    const office = getOfficeCoord();
    const sorted = stops.slice().sort((a, b) => a.timeMs - b.timeMs);
    const validStops = sorted.filter(s => s.coord);
    const listEl = document.getElementById('ruteTimelineContainer');

    if (R.routeLayer) R.routeLayer.clearLayers();
    if (R.markerLayer) R.markerLayer.clearLayers();
    drawOfficeMarker(office);

    if (validStops.length === 0) {
      setKpis(0, sorted.length, sorted.length ? `${fmtJam(sorted[0].timeMs)} – ${fmtJam(sorted[sorted.length - 1].timeMs)}` : '-', '-', false);
      if (listEl) {
        listEl.innerHTML = `
          <div style="padding:18px; background:#fffbeb; border:1px solid #fde68a; border-radius:10px; color:#92400e; font-size:12.5px;">
            <b>${escapeHtml(techName)}</b> mengerjakan <b>${sorted.length} tiket</b> pada tanggal ini, namun belum ada titik koordinat / taging lokasi yang terdeteksi.
          </div>
        `;
      }
      return;
    }

    const waypoints = [office, ...validStops.map(s => s.coord)];
    if (includeReturn) waypoints.push(office);

    if (listEl) {
      listEl.innerHTML = `<div style="padding:20px; text-align:center; color:#0284c7; font-size:12.5px; font-weight:700;"><i class="fas fa-spinner fa-spin"></i> Menghitung rute jalan raya untuk ${escapeHtml(techName)}...</div>`;
    }

    const roadRoute = await fetchOsrmRoute(waypoints);
    const route = roadRoute || buildFallbackRoute(waypoints);

    // Gambar rute jalan raya di peta
    if (route.latlngs && route.latlngs.length >= 2) {
      L.polyline(route.latlngs, {
        color: '#ffffff',
        weight: 8,
        opacity: 0.85,
        lineCap: 'round',
        lineJoin: 'round'
      }).addTo(R.routeLayer);

      L.polyline(route.latlngs, {
        color: '#0284c7',
        weight: 4.8,
        opacity: 0.95,
        dashArray: route.isRoadRoute ? null : '8, 6',
        lineCap: 'round',
        lineJoin: 'round'
      }).addTo(R.routeLayer);
    }

    // Gambar pin bernomor 1, 2, 3, ...
    const boundsPts = [[office.lat, office.lng]];
    validStops.forEach((st, idx) => {
      boundsPts.push([st.coord.lat, st.coord.lng]);
      const legDist = route.legKm[idx] != null ? route.legKm[idx] : 0;
      const numIcon = L.divIcon({
        className: 'rute-num-pin',
        html: `<div style="background:#ef4444; color:#ffffff; border:2.5px solid #ffffff; border-radius:50%; width:26px; height:26px; display:flex; align-items:center; justify-content:center; font-size:12px; font-weight:900; box-shadow:0 3px 10px rgba(220,38,38,0.45);">${idx + 1}</div>`,
        iconSize: [26, 26],
        iconAnchor: [13, 13]
      });

      L.marker([st.coord.lat, st.coord.lng], { icon: numIcon, zIndexOffset: 900 })
        .bindPopup(`
          <div style="font-family:'Segoe UI',Inter,sans-serif; min-width:200px; font-size:12px;">
            <div style="font-weight:900; color:#dc2626; margin-bottom:2px;">Titik #${idx + 1} &bull; ${fmtJam(st.timeMs)}</div>
            <div style="font-weight:800; color:#0f172a;">${escapeHtml(st.customer || '-')}</div>
            <div style="color:#475569; font-size:11px;">${escapeHtml(st.ticketid)} (${escapeHtml(st.jenistiket || 'GGN')})</div>
            <div style="color:#0284c7; font-size:11px; font-weight:700; margin-top:4px;">+${legDist.toFixed(2)} km dari titik sebelumnya</div>
            <div style="color:#64748b; font-size:10.5px;">Sumber GPS: ${escapeHtml(st.coord.source)}</div>
          </div>
        `)
        .addTo(R.markerLayer);
    });

    if (R.map && boundsPts.length > 0) {
      try { R.map.fitBounds(L.latLngBounds(boundsPts), { padding: [40, 40], maxZoom: 16 }); } catch (_) {}
    }

    const startJam = fmtJam(sorted[0].timeMs);
    const endJam = fmtJam(sorted[sorted.length - 1].timeMs);
    setKpis(route.totalKm, validStops.length, `${startJam} – ${endJam}`, `${route.durationMin} menit`, route.isRoadRoute);

    // Render Timeline Detail
    const returnLegKm = includeReturn && route.legKm[validStops.length] != null ? route.legKm[validStops.length] : 0;
    const unlocatedStops = sorted.filter(s => !s.coord);

    if (listEl) {
      let html = `
        <div style="display:flex; align-items:center; justify-content:space-between; margin-bottom:10px;">
          <div style="font-size:12.5px; font-weight:800; color:#0f172a;">
            🛵 Rute Perjalanan: <span style="color:#0284c7;">${escapeHtml(techName)}</span>
          </div>
          <button type="button" onclick="window.ruteSelectTech('ALL')"
            style="background:#f1f5f9; color:#334155; border:1px solid #cbd5e1; border-radius:7px; padding:4px 9px; font-size:11px; font-weight:700; cursor:pointer;">
            ← Semua Teknisi
          </button>
        </div>

        <div style="display:flex; flex-direction:column; gap:8px;">
          <div onclick="window.ruteFocusStop(${office.lat}, ${office.lng})" style="cursor:pointer; display:flex; align-items:center; gap:10px; background:#0f172a; color:#ffffff; border-radius:10px; padding:9px 12px;">
            <span style="font-size:18px;">🏢</span>
            <div>
              <div style="font-size:12px; font-weight:800;">START: ${escapeHtml(office.name)}</div>
              <div style="font-size:10.5px; color:#94a3b8;">Titik awal keberangkatan</div>
            </div>
          </div>
      `;

      validStops.forEach((st, idx) => {
        const legDist = route.legKm[idx] != null ? route.legKm[idx] : 0;
        html += `
          <div onclick="window.ruteFocusStop(${st.coord.lat}, ${st.coord.lng})"
            style="cursor:pointer; display:flex; align-items:flex-start; justify-content:space-between; gap:8px; background:#ffffff; border:1px solid #e2e8f0; border-left:4px solid #ef4444; border-radius:10px; padding:9px 11px; transition:background 0.15s;"
            onmouseover="this.style.background='#f8fafc'" onmouseout="this.style.background='#ffffff'">
            <div style="display:flex; gap:9px; min-width:0;">
              <span style="width:22px; height:22px; border-radius:50%; background:#ef4444; color:#fff; font-size:11px; font-weight:900; display:inline-flex; align-items:center; justify-content:center; flex-shrink:0;">${idx + 1}</span>
              <div style="min-width:0;">
                <div style="font-weight:800; font-size:12.5px; color:#0f172a; word-break:break-word;">${escapeHtml(st.customer || '-')}</div>
                <div style="font-size:11px; color:#475569; margin-top:2px;">
                  🕒 <b>${fmtJam(st.timeMs)}</b> &bull; ${escapeHtml(st.ticketid)} (${escapeHtml(st.jenistiket || 'GGN')})
                </div>
                <div style="font-size:10.5px; color:#64748b; margin-top:2px;">
                  📍 ${escapeHtml(st.wilayah || st.alamat || '-')} <span style="color:#0284c7;">[${escapeHtml(st.coord.source)}]</span>
                </div>
              </div>
            </div>
            <div style="text-align:right; flex-shrink:0;">
              <span style="background:#e0f2fe; color:#0369a1; font-size:11px; font-weight:800; padding:2px 7px; border-radius:999px;">+${legDist.toFixed(2)} km</span>
            </div>
          </div>
        `;
      });

      if (includeReturn) {
        html += `
          <div onclick="window.ruteFocusStop(${office.lat}, ${office.lng})" style="cursor:pointer; display:flex; align-items:center; justify-content:space-between; gap:10px; background:#f0fdf4; border:1.5px solid #86efac; border-radius:10px; padding:9px 12px;">
            <div style="display:flex; align-items:center; gap:9px;">
              <span style="font-size:17px;">🏁</span>
              <div>
                <div style="font-size:12px; font-weight:800; color:#14532d;">KEMBALI KE KANTOR</div>
                <div style="font-size:10.5px; color:#166534;">${escapeHtml(office.name)}</div>
              </div>
            </div>
            <span style="background:#dcfce7; color:#15803d; font-size:11px; font-weight:800; padding:2px 8px; border-radius:999px;">+${returnLegKm.toFixed(2)} km</span>
          </div>
        `;
      }

      if (unlocatedStops.length > 0) {
        html += `
          <div style="background:#fffbeb; border:1px solid #fde68a; border-radius:9px; padding:8px 10px; font-size:11px; color:#92400e;">
            ⚠️ <b>${unlocatedStops.length} tiket</b> belum memiliki taging lokasi / koordinat di peta: ${unlocatedStops.map(x => escapeHtml(x.customer || x.ticketid)).join(', ')}
          </div>
        `;
      }

      html += `</div>`;
      listEl.innerHTML = html;
    }
  }

  window.ruteRefreshData = async function () {
    if (R.isLoading) return;
    R.isLoading = true;
    try {
      ensureMapInitialized();
      const dateEl = document.getElementById('ruteTechDate');
      const techSel = document.getElementById('ruteTechSelect');
      const retEl = document.getElementById('ruteIncludeReturn');

      const todayIso = new Date(Date.now() + 7 * 3600 * 1000).toISOString().slice(0, 10);
      if (dateEl && !dateEl.value) dateEl.value = todayIso;
      const dateStr = dateEl ? dateEl.value : todayIso;
      const selectedTech = techSel ? techSel.value : 'ALL';
      const includeReturn = retEl ? retEl.checked : true;

      const [ticketsDay, gpsTracksDay, lookup] = await Promise.all([
        loadTicketsForDate(dateStr),
        loadMonicaGpsTracksForDate(dateStr),
        ensureMapLookup()
      ]);
      R.lastDayTickets = ticketsDay;

      // Kelompokkan tiket & GPS Monica per teknisi
      const techMap = {};

      // 1. PRIORITAS UTAMA: Masukkan titik GPS langsung dari Bot Monica (izin GPS / Live Location)
      Object.entries(gpsTracksDay || {}).forEach(([techName, pts]) => {
        if (!Array.isArray(pts) || pts.length === 0) return;
        const cleanName = String(techName || '').trim();
        if (!cleanName) return;
        if (!techMap[cleanName]) techMap[cleanName] = [];
        pts.forEach((pt, idx) => {
          if (typeof pt.lat !== 'number' || typeof pt.lng !== 'number') return;
          techMap[cleanName].push({
            id: 'gps_' + idx,
            ticketid: pt.isLive ? 'LIVE-GPS' : 'GPS-MONICA',
            customer: pt.isLive ? `Titik Live GPS #${idx + 1}` : `Check-in GPS Monica #${idx + 1}`,
            jenistiket: pt.isLive ? '📡 Live GPS' : '📍 GPS Monica',
            wilayah: `${pt.lat.toFixed(5)}, ${pt.lng.toFixed(5)}`,
            alamat: '',
            timeMs: Number(pt.ts) || 0,
            isGpsMonica: true,
            coord: { lat: pt.lat, lng: pt.lng, source: pt.isLive ? '📡 Live GPS Monica' : '📍 GPS Monica' }
          });
        });
      });

      // 2. Gabungkan juga titik dari tiket yang dikerjakan teknisi (sebagai pelengkap / fallback jika belum ada GPS Monica)
      ticketsDay.forEach(t => {
        const tNames = parseTicketTechs(t);
        if (tNames.length === 0) return;
        const coord = resolveTicketCoord(t, lookup);
        const stopObj = {
          id: t.id,
          ticketid: t.ticketid || '-',
          customer: t.customer || '-',
          jenistiket: t.jenistiket || t.jenisgangguan || 'GGN',
          wilayah: t.wilayahpelanggan || '',
          alamat: t.alamat || '',
          timeMs: getTicketTimeMs(t),
          isGpsMonica: false,
          coord
        };
        tNames.forEach(tn => {
          if (!techMap[tn]) techMap[tn] = [];
          techMap[tn].push(stopObj);
        });
      });

      // Isi dropdown teknisi
      if (techSel) {
        const names = Object.keys(techMap).sort();
        const prevVal = selectedTech;
        techSel.innerHTML = `<option value="ALL">👥 Semua Teknisi (${names.length} aktif)</option>` +
          names.map(n => {
            const gpsCnt = techMap[n].filter(x => x.isGpsMonica).length;
            const tktCnt = techMap[n].filter(x => !x.isGpsMonica).length;
            const infoTag = gpsCnt > 0 ? `📡 ${gpsCnt} GPS` + (tktCnt ? ` · ${tktCnt} tiket` : '') : `${tktCnt} tiket`;
            return `<option value="${escapeHtml(n)}" ${n === prevVal ? 'selected' : ''}>👷 ${escapeHtml(n)} (${infoTag})</option>`;
          }).join('');
      }

      const activeTech = techSel ? techSel.value : 'ALL';
      if (activeTech && activeTech !== 'ALL' && techMap[activeTech]) {
        await renderSingleTechnicianRoute(activeTech, techMap[activeTech], includeReturn);
      } else {
        await renderAllTechniciansSummary(techMap, includeReturn);
      }
    } finally {
      R.isLoading = false;
    }
  };

  window.ruteSelectTech = function (techName) {
    const sel = document.getElementById('ruteTechSelect');
    if (sel) sel.value = techName || 'ALL';
    window.ruteRefreshData();
  };

  window.ruteFocusStop = function (lat, lng) {
    if (!R.map || isNaN(lat) || isNaN(lng)) return;
    R.map.flyTo([lat, lng], 17, { duration: 0.6 });
  };

  window.ruteOpenOfficeModal = function () {
    const off = getOfficeCoord();
    Swal.fire({
      title: '🏢 Atur Titik Lokasi Kantor',
      html: `
        <div style="text-align:left; font-size:12.5px;">
          <label style="font-weight:700; display:block; margin-bottom:4px;">Nama Kantor:</label>
          <input id="swalOfficeName" class="swal2-input" value="${escapeHtml(off.name)}" style="width:100%; margin:0 0 10px 0;">
          <label style="font-weight:700; display:block; margin-bottom:4px;">Koordinat (Lat, Lng):</label>
          <input id="swalOfficeCoord" class="swal2-input" value="${off.lat.toFixed(6)}, ${off.lng.toFixed(6)}" placeholder="-8.133303, 113.229962" style="width:100%; margin:0; font-family:monospace;">
        </div>
      `,
      showCancelButton: true,
      confirmButtonText: '💾 Simpan Kantor',
      cancelButtonText: 'Batal',
      confirmButtonColor: '#0284c7',
      preConfirm: () => {
        const name = (document.getElementById('swalOfficeName').value || '').trim();
        const c = parseCoordStr(document.getElementById('swalOfficeCoord').value);
        if (!c) {
          Swal.showValidationMessage('Format koordinat tidak valid! Contoh: -8.133303, 113.229962');
          return false;
        }
        return { name: name || DEFAULT_OFFICE.name, lat: c.lat, lng: c.lng };
      }
    }).then(res => {
      if (res.isConfirmed && res.value) {
        saveOfficeCoord(res.value.name, res.value.lat, res.value.lng);
        window.ruteRefreshData();
        Swal.fire({ toast: true, position: 'top-end', icon: 'success', title: '🏢 Titik Kantor diperbarui!', timer: 2000, showConfirmButton: false });
      }
    });
  };

  window.initRuteTeknisiPage = async function () {
    await loadOfficeFromDb();
    ensureMapInitialized();
    await window.ruteRefreshData();
  };
})();
