/**
 * ==============================================================================
 * NOC MAHAWIRA - PETA JARINGAN FIBER OPTIK FTTH (WEB GIS HIGH PERFORMANCE)
 * ==============================================================================
 * Fitur Utama:
 * 1. Tampilan Visual Bersih & Terang (BEBAS DARI BACKGROUND HITAM / DARK MODE)
 * 2. High Performance 60 FPS Canvas Rendering (Smooth Zoom In / Zoom Out tanpa Lag)
 * 3. Indikator Statis Ringan (0% CPU impact, tanpa animasi berkedip berat)
 * 4. Hak Akses (Role Base):
 *    - Admin: Full CRUD (Tambah/Edit/Hapus Pelanggan, ODP, ODC, Kabel, Import & Export)
 *    - Teknisi / Viewer Link: Hanya Melihat, Mencari, Memfilter, dan Navigasi GPS
 * 5. Warna Kabel Sesuai Standar:
 *    - Feeder: BIRU (#2563eb)
 *    - Distribusi: MERAH (#dc2626)
 *    - Drop Core: KUNING (#eab308)
 * 6. Fitur Hapus Kabel (Klik kabel langsung untuk hapus + Tombol Undo Kabel Terakhir)
 * 7. Search Multifungsi:
 *    - Cari Nama Pelanggan / Kode ODP dengan Dropdown List Multi-Hasil
 *    - Cari Berdasarkan Koordinat GPS / Latitude / Longitude
 * 8. Otomasi Pasang Baru (PSB): Otomatis menarik kabel dropcore ke ODP tujuan
 * 9. Import & Export KML / KMZ secara Real-Time
 */

(function () {
  'use strict';

  // State Global Peta Jaringan
  window.GisMapState = {
    map: null,
    canvasRenderer: null,
    layers: {
      feeder: null,
      distribusi: null,
      dropcore: null,
      closure: null,
      odc: null,
      odp: null,
      pelangganConnected: null,
      pelangganUnconnected: null,
      userGps: null,
      searchPin: null,
      lainnya: null,
      kmlPreview: null,
      coordProbe: null,
      cableHighlight: null
    },
    pelangganMarkerMap: new Map(),
    pendingKmlPreview: null,
    activeKmlViewId: null,
    undoStack: [],
    lastCommittedSnapshot: null,
    baseLayers: {},
    activeBaseLayer: 'hybrid',
    data: {
      odcs: [],
      odps: [],
      pelanggans: [],
      closures: [],
      feederLines: [],
      distLines: [],
      dropLines: [],
      cutPoints: [],
      uploadedFiles: []
    },
    filterKecamatan: 'ALL',
    filterTanpaId: false,
    activeTool: null, // 'add-pelanggan', 'add-odp', 'add-odc', 'draw-cable'
    pendingDropcoreCust: null,
    pendingDropcoreOdp: null,
    pendingMovePin: null,
    drawPoints: [],
    drawTempPolyline: null,
    lastAddedCableId: null,
    lastAddedCableType: null,
    isInitialized: false
  };

  const S = window.GisMapState;

  // Cek apakah user saat ini adalah Admin
  function isAdmin() {
    try {
      const urlParams = new URLSearchParams(window.location.search);
      if (urlParams.get('mode') === 'view' || urlParams.get('role') === 'technician') return false;
      const sess = JSON.parse(localStorage.getItem('user_session') || '{}');
      return sess.role === 'admin' || sess.username === 'admin';
    } catch (_) {
      return false;
    }
  }

  // Hitung jarak meter dua koordinat GPS
  function calcDistM(lat1, lon1, lat2, lon2) {
    const R = 6371000;
    const dLat = (lat2 - lat1) * Math.PI / 180;
    const dLon = (lon2 - lon1) * Math.PI / 180;
    const a = Math.sin(dLat / 2) ** 2 + Math.cos(lat1 * Math.PI / 180) * Math.cos(lat2 * Math.PI / 180) * Math.sin(dLon / 2) ** 2;
    return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  }

  // UKURAN DINAMIS JALUR KABEL BERDASARKAN LEVEL ZOOM
  // Saat Zoom Out (Jauh): kabel diperbesar agar sangat mudah diklik dan diarahkan kursor
  // Saat Zoom In (Dekat): kabel diperkecil agar presisi, rapi, dan tidak menutupi jalan/bangunan
  function getCableWeight(type, zoom) {
    const isMobile = window.innerWidth <= 768;
    const m = isMobile ? 1.2 : 1.0;
    const z = typeof zoom === 'number' ? zoom : (S.map ? S.map.getZoom() : 16);

    if (z <= 13) {
      if (type === 'feeder') return 12.0 * m;
      if (type === 'distribusi') return 9.0 * m;
      return 4.5 * m; // dropcore
    } else if (z <= 15) {
      if (type === 'feeder') return 9.0 * m;
      if (type === 'distribusi') return 6.8 * m;
      return 3.5 * m;
    } else if (z === 16) {
      if (type === 'feeder') return 7.0 * m;
      if (type === 'distribusi') return 5.2 * m;
      return 2.8 * m;
    } else if (z === 17) {
      if (type === 'feeder') return 5.5 * m;
      if (type === 'distribusi') return 4.2 * m;
      return 2.4 * m;
    } else if (z === 18) {
      if (type === 'feeder') return 4.5 * m;
      if (type === 'distribusi') return 3.5 * m;
      return 2.0 * m;
    } else {
      // Zoom >= 19 (detail rumah): tetap cukup mudah diklik & jelas bedanya
      if (type === 'feeder') return 3.5 * m;
      if (type === 'distribusi') return 2.8 * m;
      return 1.8 * m;
    }
  }

  // Update bobot garis kabel real-time saat zoom berubah (cepat <1ms tanpa re-render semua layer)
  function updateDynamicCableWeights() {
    if (!S.map) return;
    const z = Math.round(S.map.getZoom());
    const wFeeder = getCableWeight('feeder', z);
    const wDist = getCableWeight('distribusi', z);
    const wDrop = getCableWeight('dropcore', z);

    const applyWeight = (group, w) => {
      if (!group) return;
      group.eachLayer(l => {
        if (!l) return;
        if (typeof l.setStyle === 'function') l.setStyle({ weight: w });
        if (l._path) l._path.setAttribute('stroke-width', String(w));
      });
    };

    applyWeight(S.layers.feeder, wFeeder);
    applyWeight(S.layers.distribusi, wDist);
    applyWeight(S.layers.dropcore, wDrop);
  }
  window.updateDynamicCableWeights = updateDynamicCableWeights;

  function decodeHtmlEntities(str) {
    if (!str) return '';
    let txt = String(str);
    for (let i = 0; i < 3; i++) {
      if (!txt.includes('&')) break;
      txt = txt.replace(/&amp;/gi, '&')
        .replace(/&apos;/gi, "'")
        .replace(/&#39;/gi, "'")
        .replace(/&quot;/gi, '"')
        .replace(/&lt;/gi, '<')
        .replace(/&gt;/gi, '>');
    }
    return txt;
  }
  window.decodeHtmlEntities = decodeHtmlEntities;

  function escapeHtml(str) {
    if (!str) return '';
    return String(decodeHtmlEntities(str)).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }

  function escapeJsAttr(str) {
    if (!str) return '';
    return String(decodeHtmlEntities(str)).replace(/\\/g, '\\\\').replace(/'/g, "\\'").replace(/"/g, '&quot;');
  }

  // ============================================================================
  // 1. INJEKSI CSS STYLING TERANG / PUTIH BERSIH (NO BACKGROUND HITAM)
  // ============================================================================
  function injectMapStyles() {
    if (document.getElementById('gisMapCustomStyles')) return;
    const style = document.createElement('style');
    style.id = 'gisMapCustomStyles';
    style.innerHTML = `
      /* KUNCI BODY HP: HANYA BERLAKU DI LAYAR MOBILE / SMARTPHONE */
      @media (max-width: 768px) {
        html.gis-tab-active, body.gis-tab-active {
          overflow: hidden !important;
          position: fixed !important;
          width: 100vw !important;
          height: 100vh !important;
          height: 100dvh !important;
          margin: 0 !important;
          padding: 0 !important;
          touch-action: none !important;
        }

        body.gis-tab-active .main {
          height: 100vh !important;
          height: 100dvh !important;
          max-height: 100dvh !important;
          padding: 2px 4px 4px !important;
          margin: 0 !important;
          display: flex !important;
          flex-direction: column !important;
          overflow: hidden !important;
          box-sizing: border-box !important;
        }

        body.gis-tab-active .top-bar {
          display: flex !important;
          flex-direction: row !important;
          align-items: center !important;
          justify-content: space-between !important;
          padding: 6px 10px !important;
          margin-bottom: 6px !important;
          height: 44px !important;
          min-height: 44px !important;
          flex-shrink: 0 !important;
          box-sizing: border-box !important;
          z-index: 1025 !important;
          background: #ffffff !important;
          border-bottom: 1px solid #e2e8f0 !important;
        }

        body.gis-tab-active .top-bar h1 {
          font-size: 15px !important;
          font-weight: 800 !important;
          margin: 0 !important;
          color: #0f172a !important;
          display: block !important;
        }

        body.gis-tab-active .top-bar > div:last-child {
          display: none !important;
        }

        body.gis-tab-active #gisMapSection {
          flex: 1 1 auto !important;
          min-height: 0 !important;
          height: calc(100% - 50px) !important;
          padding: 0 4px 4px 4px !important;
          margin: 0 !important;
          display: flex !important;
          flex-direction: column !important;
          overflow: hidden !important;
          box-sizing: border-box !important;
        }
      }

      /* TAMPILAN DESKTOP LAPTOP: LEGA, MENYESUAIKAN DENGAN SIDEBAR TANPA OVERLAP / GLITCH HITAM */
      @media (min-width: 769px) {
        body.gis-tab-active {
          overflow: hidden !important;
        }
        body.gis-tab-active .main {
          height: 100vh !important;
          max-height: 100vh !important;
          padding: 6px 14px 10px !important;
          box-sizing: border-box !important;
          display: flex !important;
          flex-direction: column !important;
          overflow: hidden !important;
        }
        body.gis-tab-active .top-bar {
          height: 48px !important;
          min-height: 48px !important;
          margin-bottom: 8px !important;
          padding: 6px 14px !important;
          flex-shrink: 0 !important;
          z-index: 1025 !important;
          background: #ffffff !important;
          border-bottom: 1px solid #e2e8f0 !important;
        }
        body.gis-tab-active .top-bar h1 {
          font-size: 18px !important;
          font-weight: 800 !important;
          color: #0f172a !important;
          display: block !important;
        }
        body.gis-tab-active #gisMapSection {
          flex: 1 1 auto !important;
          min-height: 0 !important;
          height: calc(100% - 44px) !important;
          padding: 0 !important;
          margin: 0 !important;
          display: flex !important;
          flex-direction: column !important;
          overflow: hidden !important;
        }
      }

      /* Layout Wrapper: Mengisi Sisa Ruang Tanpa Overflow Vertikal */
      .gis-layout-wrapper {
        display: flex;
        flex-direction: column;
        width: 100%;
        height: 100%;
        max-height: 100%;
        box-sizing: border-box;
        overflow: hidden;
        position: relative;
        flex: 1 1 auto;
        min-height: 0;
      }

      /* 1. TOOLBAR ATAS: SEJAJAR SATU BARIS DENGAN KOLOM SEARCH */
      .gis-toolbar-outer {
        display: flex;
        flex-direction: row;
        align-items: center;
        gap: 6px;
        background: #ffffff;
        padding: 4px 8px;
        border-radius: 8px;
        border: 1px solid #cbd5e1;
        box-shadow: 0 2px 6px rgba(0,0,0,0.06);
        margin-bottom: 4px;
        flex-shrink: 0;
        z-index: 1010;
        position: relative;
        overflow: visible;
        width: 100%;
        box-sizing: border-box;
        flex-wrap: nowrap;
      }

      /* Kolom Search */
      .gis-search-box {
        position: relative;
        min-width: 180px;
        max-width: 260px;
        flex-shrink: 0;
        z-index: 1020;
      }

      .gis-search-input {
        width: 100%;
        background: #f8fafc;
        color: #0f172a;
        border: 1px solid #cbd5e1;
        border-radius: 6px;
        padding: 6px 8px 6px 28px;
        font-size: 11.5px;
        font-weight: 600;
        outline: none;
        transition: all 0.2s;
        box-sizing: border-box;
      }
      .gis-search-input:focus {
        background: #ffffff;
        border-color: #2563eb;
        box-shadow: 0 0 0 2px rgba(37, 99, 235, 0.15);
      }
      .gis-search-icon {
        position: absolute;
        left: 8px;
        top: 50%;
        transform: translateY(-50%);
        color: #64748b;
        font-size: 11.5px;
        pointer-events: none;
      }

      /* Dropdown Hasil Pencarian Bebas Mengambang */
      .gis-search-dropdown {
        position: absolute;
        top: calc(100% + 4px);
        left: 0;
        min-width: 280px;
        max-width: 90vw;
        background: #ffffff;
        border: 1.5px solid #2563eb;
        border-radius: 8px;
        box-shadow: 0 16px 36px rgba(0,0,0,0.3);
        max-height: 280px;
        overflow-y: auto !important;
        -webkit-overflow-scrolling: touch !important;
        touch-action: pan-y !important;
        overscroll-behavior: contain !important;
        z-index: 9999999 !important;
        padding: 4px;
      }
      @media (max-width: 768px) {
        .gis-search-dropdown {
          position: absolute !important;
          top: calc(100% + 4px) !important;
          left: 0 !important;
          width: max(280px, calc(100vw - 32px)) !important;
          max-width: calc(100vw - 32px) !important;
          max-height: 52vh !important;
          z-index: 9999999 !important;
          box-shadow: 0 16px 36px rgba(0,0,0,0.35) !important;
        }
      }

      @keyframes gisPulseBanner {
        from { transform: translateX(-50%) scale(1); box-shadow: 0 10px 25px rgba(37,99,235,0.4); }
        to { transform: translateX(-50%) scale(1.02); box-shadow: 0 12px 32px rgba(37,99,235,0.7); }
      }
      .leaflet-tile {
        outline: 1px solid transparent;
      }

      /* Icon transparan untuk marker divIcon kustom agar tidak ada background kotak putih Leaflet */
      .custom-cust-icon,
      .custom-odp-icon,
      .custom-odc-icon {
        background: transparent !important;
        border: none !important;
      }

      /* Pin Pelanggan Mati / Padam (Sesuai Cek Modem) */
      .marker-cust-dead {
        width: 28px;
        height: 36px;
        background-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 32 40' width='32' height='40'%3E%3Cdefs%3E%3CradialGradient id='gr' cx='35%25' cy='35%25' r='65%25'%3E%3Cstop offset='0%25' stop-color='%23fecaca'/%3E%3Cstop offset='50%25' stop-color='%23ef4444'/%3E%3Cstop offset='100%25' stop-color='%23b91c1c'/%3E%3C/radialGradient%3E%3C/defs%3E%3Cpath d='M16 22 L15 39 L17 39 Z' fill='%23475569' stroke='%231e293b' stroke-width='0.5'/%3E%3Ccircle cx='16' cy='14' r='11' fill='url(%23gr)' stroke='%23991b1b' stroke-width='1.5'/%3E%3Ccircle cx='13' cy='11' r='3.5' fill='%23fff' fill-opacity='0.6'/%3E%3C/svg%3E");
        background-size: contain;
        background-repeat: no-repeat;
        cursor: pointer;
        position: relative;
        filter: drop-shadow(0 0 5px #ef4444);
      }
      .marker-cust-dead::after {
        content: 'OFFLINE';
        position: absolute;
        top: -4px;
        right: -8px;
        background: #dc2626;
        color: #ffffff;
        font-size: 8px;
        font-weight: 900;
        padding: 1px 4px;
        border-radius: 6px;
        border: 1px solid #ffffff;
        box-shadow: 0 1px 3px rgba(0,0,0,0.4);
        line-height: 1.1;
      }
      .marker-cust-online {
        width: 28px;
        height: 36px;
        background-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 32 40' width='32' height='40'%3E%3Cdefs%3E%3CradialGradient id='gg' cx='35%25' cy='35%25' r='65%25'%3E%3Cstop offset='0%25' stop-color='%23bbf7d0'/%3E%3Cstop offset='50%25' stop-color='%2322c55e'/%3E%3Cstop offset='100%25' stop-color='%2315803d'/%3E%3C/radialGradient%3E%3C/defs%3E%3Cpath d='M16 22 L15 39 L17 39 Z' fill='%23475569' stroke='%231e293b' stroke-width='0.5'/%3E%3Ccircle cx='16' cy='14' r='11' fill='url(%23gg)' stroke='%23166534' stroke-width='1.5'/%3E%3Ccircle cx='13' cy='11' r='3.5' fill='%23fff' fill-opacity='0.6'/%3E%3C/svg%3E");
        background-size: contain;
        background-repeat: no-repeat;
        cursor: pointer;
        position: relative;
        filter: drop-shadow(0 2px 4px rgba(0,0,0,0.35));
      }
      .marker-cust-online::after {
        content: '';
        position: absolute;
        top: 2px;
        right: 0px;
        width: 9px;
        height: 9px;
        background: #16a34a;
        border: 1.5px solid #ffffff;
        border-radius: 50%;
        box-shadow: 0 0 6px rgba(22, 163, 74, 0.9);
      }
      .marker-cust-online-nodrop {
        width: 28px;
        height: 36px;
        background-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 32 40' width='32' height='40'%3E%3Cdefs%3E%3CradialGradient id='go' cx='35%25' cy='35%25' r='65%25'%3E%3Cstop offset='0%25' stop-color='%23ffedd5'/%3E%3Cstop offset='50%25' stop-color='%23f97316'/%3E%3Cstop offset='100%25' stop-color='%23c2410c'/%3E%3C/radialGradient%3E%3C/defs%3E%3Cpath d='M16 22 L15 39 L17 39 Z' fill='%23475569' stroke='%231e293b' stroke-width='0.5'/%3E%3Ccircle cx='16' cy='14' r='11' fill='url(%23go)' stroke='%239a3412' stroke-width='1.5'/%3E%3Ccircle cx='13' cy='11' r='3.5' fill='%23fff' fill-opacity='0.6'/%3E%3C/svg%3E");
        background-size: contain;
        background-repeat: no-repeat;
        cursor: pointer;
        position: relative;
        filter: drop-shadow(0 2px 4px rgba(0,0,0,0.35));
      }
      .marker-cust-online-nodrop::after {
        content: '!';
        position: absolute;
        top: -3px;
        right: -3px;
        width: 14px;
        height: 14px;
        background: #f59e0b;
        color: white;
        border-radius: 50%;
        font-size: 9px;
        font-weight: 900;
        display: flex;
        align-items: center;
        justify-content: center;
        border: 1.5px solid white;
        box-shadow: 0 1px 3px rgba(0,0,0,0.3);
      }
      .earth-label-dead {
        background: #fee2e2 !important;
        color: #991b1b !important;
        border: 1.5px solid #dc2626 !important;
        font-weight: 800 !important;
        box-shadow: 0 2px 6px rgba(220,38,38,0.25) !important;
      }
      .earth-label-online {
        background: #ffffff !important;
        border: 1.5px solid #16a34a !important;
        color: #14532d !important;
      }

      .gis-search-item {
        padding: 6px 10px;
        border-radius: 6px;
        cursor: pointer;
        display: flex;
        align-items: center;
        justify-content: space-between;
        font-size: 11px;
        color: #1e293b;
        transition: background 0.15s;
        border-bottom: 1px solid #f1f5f9;
        touch-action: pan-y !important;
      }
      .gis-search-item:last-child {
        border-bottom: none;
      }
      .gis-search-item:hover {
        background: #eff6ff;
        color: #1d4ed8;
      }

      /* Optimasi Zooming & Panning Ringan di HP (60 FPS) */
      .earth-label {
        pointer-events: none !important;
        user-select: none;
      }
      .leaflet-zoom-anim .leaflet-zoom-animated {
        will-change: transform;
      }

      /* Penanda Khusus Titik Koordinat Hasil Pencarian */
      .custom-search-beacon {
        background: transparent !important;
        border: none !important;
      }
      .gis-search-beacon-wrap {
        position: relative;
        width: 44px;
        height: 44px;
        display: flex;
        flex-direction: column;
        align-items: center;
        justify-content: center;
        pointer-events: auto;
        cursor: pointer;
      }
      .gis-beacon-center {
        position: relative;
        z-index: 999999;
        animation: gisTargetBounce 0.9s infinite alternate ease-in-out;
      }
      .gis-beacon-label {
        position: absolute;
        top: -26px;
        left: 50%;
        transform: translateX(-50%);
        background: #dc2626;
        color: #ffffff;
        font-size: 10px;
        font-weight: 900;
        padding: 3px 8px;
        border-radius: 12px;
        border: 2px solid #ffffff;
        box-shadow: 0 4px 14px rgba(220,38,38,0.85);
        white-space: nowrap;
        letter-spacing: 0.5px;
        z-index: 999999;
        pointer-events: none;
      }
      .gis-beacon-wave {
        position: absolute;
        top: 50%;
        left: 50%;
        transform: translate(-50%, -50%);
        width: 16px;
        height: 16px;
        border-radius: 50%;
        background: rgba(239, 68, 68, 0.4);
        border: 2px solid #dc2626;
        animation: gisBeaconWave 1.6s infinite ease-out;
        pointer-events: none;
        z-index: 10;
      }
      .gis-beacon-wave.wave-2 {
        animation-delay: 0.8s;
      }
      @keyframes gisBeaconWave {
        0% { width: 14px; height: 14px; opacity: 1; border-width: 3px; }
        100% { width: 90px; height: 90px; opacity: 0; border-width: 1px; }
      }
      @keyframes gisTargetBounce {
        0% { transform: translateY(0) scale(1); }
        100% { transform: translateY(-7px) scale(1.15); }
      }

      /* Tombol Action Toolbar Sejajar dengan Search */
      .gis-tools-scroll {
        display: flex;
        align-items: center;
        gap: 5px;
        overflow-x: auto;
        -webkit-overflow-scrolling: touch;
        flex: 1;
        min-width: 0;
        scrollbar-width: thin;
        padding-bottom: 1px;
        touch-action: pan-x;
      }

      .gis-tool-btn {
        background: #ffffff;
        color: #1e293b;
        border: 1px solid #cbd5e1;
        border-radius: 6px;
        padding: 5px 9px;
        font-size: 11px;
        font-weight: 700;
        cursor: pointer;
        display: inline-flex;
        align-items: center;
        gap: 5px;
        transition: all 0.2s ease;
        white-space: nowrap;
        flex-shrink: 0;
      }

      .gis-tool-btn:hover {
        background: #2563eb;
        border-color: #1d4ed8;
        color: #ffffff !important;
      }
      .gis-tool-btn:hover i {
        color: #ffffff !important;
      }
      .gis-tool-btn.active {
        background: #dc2626 !important;
        border-color: #b91c1c !important;
        color: #ffffff !important;
      }

      /* 2. PETA LEAFLET (DI TENGAH - MEMENUHI SISA TINGGI SCREEN) */
      #gisMapContainer {
        flex: 1 1 auto;
        min-height: 0;
        width: 100% !important;
        height: 100% !important;
        border-radius: 8px;
        overflow: hidden;
        border: 1.5px solid #cbd5e1;
        box-shadow: 0 4px 16px rgba(0,0,0,0.08);
        background: #f8fafc;
        position: relative;
        z-index: 1;
        touch-action: pan-x pan-y;
      }

      /* CARD RINCIAN ODC, ODP, TERHUBUNG, TANPA DROPCORE DI DALAM MAP BAGIAN BAWAH */
      .gis-stats-badge {
        position: absolute;
        bottom: 10px;
        left: 10px;
        z-index: 1000;
        background: rgba(255, 255, 255, 0.96);
        backdrop-filter: blur(4px);
        color: #1e293b;
        border: 1.5px solid #cbd5e1;
        border-radius: 8px;
        padding: 4px 10px;
        font-size: 11px;
        font-weight: 700;
        display: flex;
        gap: 8px;
        box-shadow: 0 4px 14px rgba(0,0,0,0.14);
        pointer-events: auto;
        user-select: none;
        white-space: nowrap;
        max-width: calc(100% - 60px);
        overflow-x: auto;
      }

      /* 3. FILTER LAYER BAWAH: MENEMPEL DI BAWAH PETA, TIDAK TENGGELAM */
      .gis-layer-bar-outer {
        display: flex;
        align-items: center;
        gap: 6px;
        background: #ffffff;
        padding: 4px 8px;
        border-radius: 8px;
        border: 1px solid #cbd5e1;
        box-shadow: 0 2px 6px rgba(0,0,0,0.06);
        margin-top: 4px;
        flex-shrink: 0;
        z-index: 1005;
        overflow: hidden;
        width: 100%;
        box-sizing: border-box;
      }

      .gis-layer-scroll {
        display: flex;
        align-items: center;
        gap: 5px;
        overflow-x: auto;
        -webkit-overflow-scrolling: touch;
        flex: 1;
        min-width: 0;
        scrollbar-width: none;
        touch-action: pan-x;
      }
      .gis-layer-scroll::-webkit-scrollbar {
        display: none;
      }

      .gis-pill {
        background: #ffffff !important;
        color: #1e293b !important;
        border: 1.5px solid #cbd5e1 !important;
        border-radius: 20px;
        padding: 3px 9px;
        font-size: 10.5px;
        font-weight: 700;
        cursor: pointer;
        display: inline-flex;
        align-items: center;
        gap: 5px;
        user-select: none;
        transition: all 0.2s ease;
        white-space: nowrap;
        flex-shrink: 0;
      }
      .gis-pill.active {
        background: #ffffff !important;
        color: #0f172a !important;
        box-shadow: 0 2px 6px rgba(0,0,0,0.12) !important;
      }
      .gis-pill.active[data-layer="odp"] { border: 2px solid #dc2626 !important; }
      .gis-pill.active[data-layer="odc"] { border: 2px solid #d97706 !important; }
      .gis-pill.active[data-layer="pelangganConnected"] { border: 2px solid #16a34a !important; }
      .gis-pill.active[data-layer="pelangganUnconnected"] { border: 2px solid #ef4444 !important; }
      .gis-pill.active[data-layer="feeder"] { border: 2px solid #2563eb !important; }
      .gis-pill.active[data-layer="distribusi"] { border: 2px solid #dc2626 !important; }
      .gis-pill.active[data-layer="dropcore"] { border: 2px solid #ca8a04 !important; }

      .gis-pill:not(.active) {
        background: #f8fafc !important;
        color: #94a3b8 !important;
        border: 1.5px dashed #cbd5e1 !important;
        opacity: 0.55;
      }

      /* POPUP MODAL: SPEECH-BUBBLE STYLE DENGAN UJUNG LANCIP TEPAT DI TENGAH BAWAH MENGARAH KE PIN */
      .leaflet-popup {
        display: flex !important;
        flex-direction: column !important;
        align-items: center !important;
        max-width: calc(100vw - 20px) !important;
        margin-bottom: 0 !important;
        z-index: 999999 !important;
      }
      .leaflet-popup-content-wrapper {
        position: relative !important;
        margin: 0 auto !important;
        padding: 0 !important;
        border-radius: 14px !important;
        overflow: hidden !important;
        box-shadow: 0 16px 36px rgba(15,23,42,0.3) !important;
        border: 1.5px solid #cbd5e1 !important;
        background: #ffffff !important;
        max-width: calc(100vw - 24px) !important;
        box-sizing: border-box !important;
      }
      .leaflet-popup-content {
        margin: 0 !important;
        line-height: 1.4 !important;
        width: min(320px, calc(100vw - 32px)) !important;
        max-width: calc(100vw - 32px) !important;
        max-height: 65vh !important;
        overflow-y: auto !important;
        overflow-x: hidden !important;
        -webkit-overflow-scrolling: touch !important;
        box-sizing: border-box !important;
      }
      .leaflet-popup-tip-container {
        width: 28px !important;
        height: 14px !important;
        position: relative !important;
        margin: -2px auto 0 !important;
        left: auto !important;
        right: auto !important;
        top: auto !important;
        bottom: auto !important;
        transform: none !important;
        padding: 0 !important;
        overflow: hidden !important;
        pointer-events: none !important;
        z-index: 1000 !important;
      }
      .leaflet-popup-tip {
        width: 14px !important;
        height: 14px !important;
        padding: 0 !important;
        margin: -7px auto 0 !important;
        transform: rotate(45deg) !important;
        background: #ffffff !important;
        border-right: 1.5px solid #cbd5e1 !important;
        border-bottom: 1.5px solid #cbd5e1 !important;
        border-top: none !important;
        border-left: none !important;
        box-shadow: 2px 2px 4px rgba(15,23,42,0.12) !important;
      }
      .leaflet-container a.leaflet-popup-close-button {
        top: 8px !important;
        right: 8px !important;
        width: 26px !important;
        height: 26px !important;
        background: #f1f5f9 !important;
        border: 1px solid #cbd5e1 !important;
        border-radius: 50% !important;
        color: #475569 !important;
        font-size: 16px !important;
        font-weight: 900 !important;
        display: flex !important;
        align-items: center !important;
        justify-content: center !important;
        box-shadow: 0 1px 3px rgba(0,0,0,0.15) !important;
        z-index: 10 !important;
      }

      .earth-label {
        background: #ffffff !important;
        border: 1.5px solid #2563eb !important;
        border-radius: 6px !important;
        box-shadow: 0 2px 6px rgba(0,0,0,0.2) !important;
        color: #0f172a !important;
        font-family: 'Segoe UI', Roboto, sans-serif !important;
        font-weight: 800 !important;
        font-size: 10.5px !important;
        padding: 2px 7px !important;
        pointer-events: none !important;
        white-space: nowrap !important;
        letter-spacing: 0.3px !important;
      }
      .earth-label::before {
        display: none !important;
      }

      .marker-triangle-red {
        width: 0; height: 0;
        border-left: 9px solid transparent;
        border-right: 9px solid transparent;
        border-bottom: 18px solid #dc2626;
        cursor: pointer;
      }
      .marker-triangle-yellow {
        width: 0; height: 0;
        border-left: 11px solid transparent;
        border-right: 11px solid transparent;
        border-bottom: 22px solid #facc15;
        cursor: pointer;
      }
      .marker-yellow-pin {
        width: 28px;
        height: 36px;
        background-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 32 40' width='32' height='40'%3E%3Cdefs%3E%3CradialGradient id='gy' cx='35%25' cy='35%25' r='65%25'%3E%3Cstop offset='0%25' stop-color='%23fef08a'/%3E%3Cstop offset='50%25' stop-color='%23eab308'/%3E%3Cstop offset='100%25' stop-color='%23ca8a04'/%3E%3C/radialGradient%3E%3C/defs%3E%3Cpath d='M16 22 L15 39 L17 39 Z' fill='%23475569' stroke='%231e293b' stroke-width='0.5'/%3E%3Ccircle cx='16' cy='14' r='11' fill='url(%23gy)' stroke='%23a16207' stroke-width='1.5'/%3E%3Ccircle cx='13' cy='11' r='3.5' fill='%23fff' fill-opacity='0.6'/%3E%3C/svg%3E");
        background-size: contain;
        background-repeat: no-repeat;
        cursor: pointer;
        filter: drop-shadow(0 2px 4px rgba(0,0,0,0.35));
      }
      .marker-yellow-pin-unconnected {
        width: 28px;
        height: 36px;
        background-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 32 40' width='32' height='40'%3E%3Cdefs%3E%3CradialGradient id='gu' cx='35%25' cy='35%25' r='65%25'%3E%3Cstop offset='0%25' stop-color='%23ffedd5'/%3E%3Cstop offset='50%25' stop-color='%23f97316'/%3E%3Cstop offset='100%25' stop-color='%23c2410c'/%3E%3C/radialGradient%3E%3C/defs%3E%3Cpath d='M16 22 L15 39 L17 39 Z' fill='%23475569' stroke='%231e293b' stroke-width='0.5'/%3E%3Ccircle cx='16' cy='14' r='11' fill='url(%23gu)' stroke='%239a3412' stroke-width='1.5'/%3E%3Ccircle cx='13' cy='11' r='3.5' fill='%23fff' fill-opacity='0.6'/%3E%3C/svg%3E");
        background-size: contain;
        background-repeat: no-repeat;
        cursor: pointer;
        position: relative;
        filter: drop-shadow(0 2px 4px rgba(0,0,0,0.35));
      }
      .marker-yellow-pin-unconnected::after {
        content: '!';
        position: absolute;
        top: -3px;
        right: -3px;
        width: 14px;
        height: 14px;
        background: #dc2626;
        color: white;
        border-radius: 50%;
        font-size: 10px;
        font-weight: 900;
        display: flex;
        align-items: center;
        justify-content: center;
        border: 1.5px solid white;
        box-shadow: 0 1px 3px rgba(0,0,0,0.3);
      }

      /* MODAL FLOATING CARD ELEGAN & MODERN (TAMPIL DI ATAS PETA - PIN DI BAWAHNYA TIDAK TERTUTUP) */
      .gis-center-modal {
        position: absolute;
        top: 10px;
        left: 50%;
        transform: translate(-50%, -10px) scale(0.97);
        width: calc(100% - 24px);
        max-width: 375px;
        max-height: 55vh;
        background: #ffffff;
        border-radius: 20px;
        box-shadow: 0 20px 45px -12px rgba(15, 23, 42, 0.3), 0 0 0 1px rgba(226, 232, 240, 0.9), 0 8px 16px -4px rgba(0, 0, 0, 0.08);
        z-index: 9999999;
        overflow-y: auto;
        overflow-x: hidden;
        -webkit-overflow-scrolling: touch;
        display: none;
        opacity: 0;
        transition: all 0.25s cubic-bezier(0.16, 1, 0.3, 1);
        box-sizing: border-box;
      }
      .gis-center-modal.show {
        display: block !important;
        opacity: 1 !important;
        transform: translate(-50%, 0) scale(1) !important;
      }

      /* Tombol Tutup Floating Frosted Glass */
      .gis-modal-close-btn {
        position: absolute;
        top: 10px;
        right: 12px;
        width: 30px;
        height: 30px;
        border-radius: 50%;
        background: rgba(255, 255, 255, 0.85);
        backdrop-filter: blur(8px);
        border: 1px solid rgba(203, 213, 225, 0.8);
        color: #475569;
        font-size: 13px;
        font-weight: 900;
        cursor: pointer;
        display: flex;
        align-items: center;
        justify-content: center;
        box-shadow: 0 2px 6px rgba(0, 0, 0, 0.1);
        transition: all 0.2s cubic-bezier(0.16, 1, 0.3, 1);
        z-index: 100;
      }
      .gis-modal-close-btn:hover {
        background: #fee2e2;
        color: #dc2626;
        border-color: #fca5a5;
        transform: scale(1.1);
      }

      /* Marker Titik Potong / Ujung Kabel */
      .custom-cut-icon {
        background: transparent !important;
        border: none !important;
      }
      .marker-cut-endpoint {
        position: relative;
        width: 30px;
        height: 30px;
        display: flex;
        align-items: center;
        justify-content: center;
        cursor: pointer;
      }
      .cut-ping-ring {
        position: absolute;
        width: 100%;
        height: 100%;
        border-radius: 50%;
        background: rgba(239, 68, 68, 0.35);
        border: 2px solid #ef4444;
        animation: cutPing 1.8s infinite cubic-bezier(0, 0, 0.2, 1);
      }
      @keyframes cutPing {
        0% { transform: scale(0.8); opacity: 1; }
        100% { transform: scale(2.2); opacity: 0; }
      }
      .cut-core-badge {
        position: relative;
        z-index: 10;
        width: 24px;
        height: 24px;
        border-radius: 50%;
        background: #ef4444;
        border: 2px solid #ffffff;
        box-shadow: 0 2px 6px rgba(220, 38, 38, 0.5);
        display: flex;
        align-items: center;
        justify-content: center;
        font-size: 12px;
        color: #ffffff;
      }

      /* Efek Animasi Sambung Kabel (Electric Welding Flash & Spark) */
      .gis-weld-anim-icon {
        background: transparent !important;
        border: none !important;
      }
      .gis-weld-wrapper {
        position: relative;
        width: 60px;
        height: 60px;
        display: flex;
        align-items: center;
        justify-content: center;
      }
      .gis-weld-shockwave {
        position: absolute;
        width: 100%;
        height: 100%;
        border-radius: 50%;
        border: 3px solid #10b981;
        background: rgba(16, 185, 129, 0.4);
        box-shadow: 0 0 25px #10b981, inset 0 0 15px #34d399;
        animation: gisWeldExpand 1.1s cubic-bezier(0.1, 0.8, 0.3, 1) forwards;
      }
      .gis-weld-shockwave-2 {
        position: absolute;
        width: 100%;
        height: 100%;
        border-radius: 50%;
        border: 2px solid #38bdf8;
        background: rgba(56, 189, 248, 0.35);
        box-shadow: 0 0 30px #38bdf8;
        animation: gisWeldExpand 1.1s 0.2s cubic-bezier(0.1, 0.8, 0.3, 1) forwards;
      }
      .gis-weld-core {
        position: relative;
        z-index: 30;
        font-size: 26px;
        animation: gisWeldSpark 0.2s infinite alternate;
        filter: drop-shadow(0 0 10px #fef08a);
      }
      @keyframes gisWeldExpand {
        0% { transform: scale(0.2); opacity: 1; }
        60% { transform: scale(1.6); opacity: 0.8; }
        100% { transform: scale(2.8); opacity: 0; }
      }
      @keyframes gisWeldSpark {
        0% { transform: scale(0.9) rotate(-15deg); }
        100% { transform: scale(1.35) rotate(20deg); }
      }

      /* Snap Target Beacon */
      .gis-snap-target {
        animation: gisSnapPulse 0.8s infinite alternate !important;
        box-shadow: 0 0 0 4px #10b981, 0 0 20px #10b981 !important;
      }
      @keyframes gisSnapPulse {
        0% { transform: scale(1); filter: brightness(1); }
        100% { transform: scale(1.3); filter: brightness(1.5); }
      }

      .earth-label-target {
        background: #ffffff !important;
        border: 2px solid #1d4ed8 !important;
        color: #1d4ed8 !important;
        font-weight: 900 !important;
        font-size: 11px !important;
        box-shadow: 0 3px 10px rgba(29,78,216,0.4) !important;
        z-index: 999999 !important;
      }

      /* Modern One-Click Coordinate Popup */
      .gis-coord-popup .leaflet-popup-content-wrapper {
        padding: 0 !important;
        border-radius: 16px !important;
        overflow: hidden !important;
        background: #ffffff !important;
        box-shadow: 0 18px 40px rgba(15, 23, 42, 0.28), 0 0 0 1px rgba(148, 163, 184, 0.25) !important;
      }
      .gis-coord-popup .leaflet-popup-content {
        margin: 0 !important;
        width: 288px !important;
      }
      .gis-coord-popup .leaflet-popup-tip {
        background: #ffffff !important;
        box-shadow: 0 6px 14px rgba(15, 23, 42, 0.16) !important;
      }
      .gis-coord-popup a.leaflet-popup-close-button {
        color: rgba(255, 255, 255, 0.85) !important;
        top: 9px !important;
        right: 9px !important;
        width: 24px !important;
        height: 24px !important;
        line-height: 22px !important;
        border-radius: 50% !important;
        background: rgba(255, 255, 255, 0.14) !important;
        font-size: 16px !important;
        font-weight: 700 !important;
        transition: background 0.15s ease !important;
      }
      .gis-coord-popup a.leaflet-popup-close-button:hover {
        color: #ffffff !important;
        background: rgba(255, 255, 255, 0.28) !important;
      }

      @media (max-width: 768px) {
        .gis-search-box {
          min-width: 130px !important;
          max-width: 170px !important;
        }
        .gis-stats-badge {
          bottom: 6px !important;
          left: 6px !important;
          font-size: 9.5px !important;
          padding: 3px 6px !important;
          gap: 6px !important;
        }
        .gis-layer-bar-outer > span {
          display: none !important;
        }
      }
    `;
    document.head.appendChild(style);
  }
  function initNetworkMap() {
    injectMapStyles();

    const container = document.getElementById('gisMapContainer');
    if (!container) return;

    const urlParams = new URLSearchParams(window.location.search);
    const pLat = parseFloat(urlParams.get('lat'));
    const pLng = parseFloat(urlParams.get('lng'));
    const pName = urlParams.get('name') || urlParams.get('id') || 'Lokasi Pelanggan';
    const pId = urlParams.get('id') || '';
    const hasInitialCoord = !isNaN(pLat) && !isNaN(pLng) && pLat !== 0 && pLng !== 0;

    if (S.map) {
      setTimeout(() => { S.map.invalidateSize(); }, 200);
      applyRoleAccessToUi();
      if (hasInitialCoord) {
        window.gisSelectSearchResult(pLat, pLng, 'pelanggan', pName, pId);
      }
      return;
    }

    console.log('🗺️ Inisialisasi Peta Jaringan FTTH Mahawira (High-Performance Engine)...');

    let initialCenter = [-8.133, 113.224];
    let initialZoom = 14;
    if (hasInitialCoord) {
      initialZoom = 17;
      const isMobile = window.innerWidth <= 768;
      const offY = isMobile ? Math.round(window.innerHeight * 0.18) : Math.round(window.innerHeight * 0.12);
      const latOffsetDeg = (offY / 256) * (360 / Math.pow(2, 17));
      initialCenter = [pLat + latOffsetDeg, pLng];
    }

    // Buat Peta Leaflet Berpusat LANGSUNG di bawah modal (SVG Renderer Murni: 100% presisi akurat di jalan)
    S.map = L.map('gisMapContainer', {
      center: initialCenter,
      zoom: initialZoom,
      zoomControl: false,
      doubleClickZoom: false,
      maxZoom: 24,
      preferCanvas: false, // SVG Renderer Murni: Presisi 100% di jalan & pin, 0 drift, kabel tidak lari / berantakan
      zoomAnimation: true,
      fadeAnimation: true,
      wheelPxPerZoomLevel: 120
    });

    // Custom Pane Khusus Pin Target yang Dicari (Z-INDEX 620: DI BAWAH POPUP 700 AGAR TIDAK MENUTUPI MODAL / TOMBOL RUTE)
    if (!S.map.getPane('searchPinPane')) {
      const spPane = S.map.createPane('searchPinPane');
      spPane.style.zIndex = '620';
    }

    // Kontrol Zoom di Kanan Bawah
    L.control.zoom({ position: 'bottomright' }).addTo(S.map);

    // BASEMAP SATELIT GOOGLE HYBRID (MULTI-SUBDOMAIN MT0-MT3 & AUTO-SCALED ZOOM)
    const googleHybrid = L.tileLayer('https://mt{s}.google.com/vt/lyrs=y&x={x}&y={y}&z={z}', {
      subdomains: ['0', '1', '2', '3'],
      maxZoom: 24,
      maxNativeZoom: 20,
      attribution: 'Satelit &copy; Google Maps'
    });

    const googleSat = L.tileLayer('https://mt{s}.google.com/vt/lyrs=s&x={x}&y={y}&z={z}', {
      subdomains: ['0', '1', '2', '3'],
      maxZoom: 24,
      maxNativeZoom: 20,
      attribution: 'Satelit Murni &copy; Google'
    });

    const googleStreets = L.tileLayer('https://mt{s}.google.com/vt/lyrs=m&x={x}&y={y}&z={z}', {
      subdomains: ['0', '1', '2', '3'],
      maxZoom: 24,
      maxNativeZoom: 20,
      attribution: '&copy; Google Maps'
    });

    const esriWorld = L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}', {
      maxZoom: 24,
      maxNativeZoom: 19,
      attribution: '&copy; Esri World Imagery'
    });

    // Default: Google Hybrid
    googleHybrid.addTo(S.map);
    S.baseLayers = {
      hybrid: googleHybrid,
      satellite: googleSat,
      streets: googleStreets,
      esri: esriWorld
    };
    S.activeBaseLayer = 'hybrid';

    // Layer Groups
    S.layers.feeder = L.layerGroup().addTo(S.map);
    S.layers.distribusi = L.layerGroup().addTo(S.map);
    S.layers.dropcore = L.layerGroup().addTo(S.map);
    S.layers.closure = L.layerGroup().addTo(S.map);
    S.layers.odc = L.layerGroup().addTo(S.map);
    S.layers.odp = L.layerGroup().addTo(S.map);
    S.layers.pelangganConnected = L.layerGroup().addTo(S.map);
    S.layers.pelangganUnconnected = L.layerGroup().addTo(S.map);
    S.layers.pelangganMati = L.layerGroup().addTo(S.map);
    S.layers.userGps = L.layerGroup().addTo(S.map);
    S.layers.searchPin = L.layerGroup().addTo(S.map);
    S.layers.cutPoints = L.layerGroup().addTo(S.map);
    S.layers.kmlPreview = L.layerGroup().addTo(S.map);
    S.layers.coordProbe = L.layerGroup().addTo(S.map);
    S.layers.cableHighlight = L.layerGroup().addTo(S.map);
    S.layers.lainnya = L.layerGroup(); // Hidden by default

    // Jika dibuka langsung via Bot Telegram dengan parameter lat & lng, tampilkan beacon dan buka modal seketika!
    if (hasInitialCoord) {
      setTimeout(() => {
        if (typeof window.gisSelectSearchResult === 'function') {
          window.gisSelectSearchResult(pLat, pLng, 'pelanggan', pName, pId);
        }
      }, 50);
    }

    // Event Klik Peta untuk Tool Mode & Klik 2x untuk Munculkan Titik Koordinat (Tikor)
    S.map.on('click', handleMapClick);
    S.map.on('dblclick', handleMapDblClick);

    // PREVENT MAP SCROLL & DRAG INTERFERENCE ON CONTROLS & DROPDOWN (BUG 1 FIX)
    const toolbar = document.querySelector('.gis-toolbar-outer');
    if (toolbar && window.L && L.DomEvent) {
      L.DomEvent.disableScrollPropagation(toolbar);
      L.DomEvent.disableClickPropagation(toolbar);
    }
    const layerBar = document.querySelector('.gis-layer-bar-outer');
    if (layerBar && window.L && L.DomEvent) {
      L.DomEvent.disableScrollPropagation(layerBar);
      L.DomEvent.disableClickPropagation(layerBar);
    }
    const searchDropdown = document.getElementById('gisSearchResultsDropdown');
    if (searchDropdown && window.L && L.DomEvent) {
      L.DomEvent.disableScrollPropagation(searchDropdown);
      // Hanya hentikan event scroll (wheel & touchmove) agar tap/click item hasil pencarian tetap berfungsi normal di HP!
      ['wheel', 'mousewheel', 'DOMMouseScroll', 'touchmove'].forEach(evt => {
        searchDropdown.addEventListener(evt, e => e.stopPropagation(), { passive: true });
      });
    }

    // Auto Invalidate Size (Cegah Peta Terpotong di Desktop & Mobile)
    if (window.ResizeObserver) {
      const ro = new ResizeObserver(() => {
        if (S.map) S.map.invalidateSize({ pan: false });
      });
      ro.observe(container);
    }
    window.addEventListener('resize', () => {
      if (S.map) S.map.invalidateSize({ pan: false });
    });
    window.addEventListener('orientationchange', () => {
      setTimeout(() => { if (S.map) S.map.invalidateSize({ pan: false }); }, 200);
    });

    // Debounced listener untuk Mobilitas Super Ringan di HP (60 FPS tanpa stutter & tanpa kedip/hilang)
    let renderTimer = null;
    function schedulePelangganRender(force = false) {
      if (renderTimer) clearTimeout(renderTimer);
      renderTimer = setTimeout(() => {
        window.gisRenderPelangganMarkers(force);
      }, 60);
    }

    // Update inkremental saat geser (pan) maupun zoom - pin yang sudah tampil TIDAK dihapus/hilang!
    S.map.on('moveend', () => {
      schedulePelangganRender(false);
    });
    S.map.on('zoom', () => {
      updateDynamicCableWeights();
    });
    S.map.on('zoomend', () => {
      schedulePelangganRender(false);
      updateDynamicCableWeights();
    });

    // Close search dropdown on click outside
    document.addEventListener('click', (e) => {
      if (!e.target.closest('.gis-search-box')) {
        const dd = document.getElementById('gisSearchResultsDropdown');
        if (dd) dd.style.display = 'none';
      }
    });

    // Terapkan hak akses UI (Admin vs Teknisi/Viewer)
    applyRoleAccessToUi();

    // Load Data
    loadInitialData();
  }

  // Terapkan batasan Role (Admin vs Teknisi/Viewer)
  function applyRoleAccessToUi() {
    const admin = isAdmin();
    document.querySelectorAll('.gis-admin-only').forEach(el => {
      el.style.display = admin ? 'inline-flex' : 'none';
    });

    const roleBadge = document.getElementById('gisRoleIndicator');
    if (roleBadge) {
      roleBadge.innerHTML = admin ? '👑 Mode Admin (Full CRUD)' : '👁️ Mode Teknisi (View Only)';
      roleBadge.style.color = admin ? '#2563eb' : '#059669';
    }
  }

  // ============================================================================
  // 3. LOAD & SIMPAN DATA JARINGAN (MULTI-DEVICE CLOUD & DISK SYNC)
  // ============================================================================
  let lastKnownMapUpdateTs = '0';
  let isMapSyncing = false;
  let isMapSaving = false;
  let lastLocalSaveAt = 0;

  async function loadInitialData() {
    try {
      let json = null;

      // 1. PRIORITAS UTAMA: SELALU muat data LIVE terbaru langsung dari Supabase Cloud!
      // (Mencegah cache browser lama menimpa atau menampilkan data usang saat refresh)
      if (window.sb) {
        try {
          const [{ data: supaRow, error }, { data: tsRow }] = await Promise.all([
            window.sb
              .from('app_settings')
              .select('setting_value, updated_at')
              .eq('setting_key', 'map_network_full')
              .maybeSingle(),
            window.sb
              .from('app_settings')
              .select('setting_value')
              .eq('setting_key', 'map_network_last_update')
              .maybeSingle()
          ]);

          if (!error && supaRow && supaRow.setting_value) {
            const parsed = typeof supaRow.setting_value === 'string' ? JSON.parse(supaRow.setting_value) : supaRow.setting_value;
            if (parsed && (parsed.pelanggans || parsed.odps)) {
              json = parsed;
              const tsVal = String((tsRow && tsRow.setting_value) || Date.now());
              lastKnownMapUpdateTs = tsVal;
              console.log('☁️ [MAP GIS] Berhasil memuat data LIVE terbaru dari Supabase Cloud');
              try {
                localStorage.setItem('mahawira_map_network_cache_v7', JSON.stringify({ data: json, ts: tsVal }));
              } catch (_) { }
            }
          }
        } catch (supaErr) {
          console.warn('[MAP GIS] Gagal load dari Supabase Cloud:', supaErr.message);
        }
      }

      // 2. Fallback ke Local Cache Browser hanya jika Supabase tidak merespon (offline)
      if (!json) {
        try {
          const cachedRaw = localStorage.getItem('mahawira_map_network_cache_v7');
          if (cachedRaw) {
            const parsedCache = JSON.parse(cachedRaw);
            if (parsedCache && parsedCache.data && (parsedCache.data.pelanggans || parsedCache.data.odps)) {
              json = parsedCache.data;
              lastKnownMapUpdateTs = String(parsedCache.ts || '0');
              console.log('⚡ [MAP GIS] Fallback: memuat dari Local Cache Browser');
            }
          }
        } catch (_) { }
      }

      // 3. Fallback terakhir ke file disk CDN jika Supabase & cache lokal kosong
      if (!json) {
        try {
          const res = await fetch('data/map_network.json?v=' + Date.now());
          if (res.ok) {
            json = await res.json();
            console.log('⚡ [MAP GIS] Fallback: memuat data jaringan dari disk CDN');
            try {
              localStorage.setItem('mahawira_map_network_cache_v7', JSON.stringify({ data: json, ts: '0' }));
            } catch (_) { }
          }
        } catch (e) {
          console.warn('[MAP GIS] Gagal load file lokal disk:', e);
        }
      }

      function deduplicatePelanggans(list) {
        if (!Array.isArray(list)) return [];
        const result = [];
        const seen = [];
        list.forEach(p => {
          if (!p || typeof p.lat !== 'number' || typeof p.lng !== 'number') return;
          const cleanName = (p.nama || '').trim().toUpperCase();
          const hasRealId = p.id && !String(p.id).startsWith('plg_') && p.id !== '-';

          const dupIdx = seen.findIndex(s => {
            const sameName = cleanName && s.name && cleanName === s.name;
            const d = Math.hypot(p.lat - s.lat, p.lng - s.lng);
            const sameCoord = d < 0.00015; // ~15 meter (lokasi rumah yang sama persis)
            const sameId = hasRealId && s.id && p.id === s.id;
            // HANYA anggap duplikat jika berada di koordinat yang SAMA (<= 15m)!
            // JANGAN pernah hapus pin pelanggan yang berada di rumah/lokasi berbeda meskipun namanya sama!
            return sameCoord && (sameName || sameId);
          });

          if (dupIdx === -1) {
            seen.push({ name: cleanName, id: p.id, lat: p.lat, lng: p.lng });
            p.kec = getCorrectKecamatan(p);
            result.push(p);
          } else {
            const existing = result[dupIdx];
            if (hasRealId && (!existing.id || String(existing.id).startsWith('plg_') || existing.id === '-')) {
              existing.id = p.id;
            }
            if (cleanName && (!existing.nama || existing.nama.length < cleanName.length)) {
              existing.nama = cleanName;
            }
            if (p.odp && p.odp !== '-' && (!existing.odp || existing.odp === '-')) {
              existing.odp = p.odp;
            }
            if (p.alamat && p.alamat !== '-' && (!existing.alamat || existing.alamat === '-')) {
              existing.alamat = p.alamat;
            }
            if (p.modemData && !existing.modemData) {
              existing.modemData = p.modemData;
              existing.isModemDead = p.isModemDead;
            }
            existing.kec = getCorrectKecamatan(existing);
          }
        });
        return result;
      }
      window.deduplicatePelanggans = deduplicatePelanggans;

      if (json) {
        S.data = {
          odcs: json.odcs || [],
          odps: json.odps || [],
          pelanggans: deduplicatePelanggans(json.pelanggans || []),
          closures: json.closures || [],
          lainnya: json.lainnya || [],
          feederLines: json.feederLines || [],
          distLines: json.distLines || [],
          dropLines: json.dropLines || [],
          cutPoints: Array.isArray(json.cutPoints) ? json.cutPoints : [],
          uploadedFiles: Array.isArray(json.uploadedFiles) ? json.uploadedFiles : []
        };

        // Cross-reference dengan window.allPelangganData jika sudah dimuat dari Supabase di script.js
        if (window.allPelangganData && Array.isArray(window.allPelangganData)) {
          window.allPelangganData.forEach(sp => {
            if (sp.nama) {
              const cleanSpName = sp.nama.trim().toUpperCase();
              let coord = null;
              if (sp.taging_lokasi && sp.taging_lokasi !== '-') {
                coord = parseCoordinates(sp.taging_lokasi);
              }

              const cust = S.data.pelanggans.find(p => {
                const sameCoord = coord && Math.hypot(p.lat - coord.lat, p.lng - coord.lng) < 0.0002;
                const spId = (sp.id_pelanggan || sp.id || '').trim();
                const sameId = spId && p.id && p.id.trim().toLowerCase() === spId.toLowerCase();
                return sameCoord || sameId;
              });

              if (cust) {
                if (sp.id_pelanggan && sp.id_pelanggan !== '-' && (!cust.id || cust.id === '-' || cust.id.startsWith('plg_'))) {
                  cust.id = sp.id_pelanggan.trim();
                }
                if (cleanSpName && (!cust.nama || cust.nama.length < cleanSpName.length)) {
                  cust.nama = cleanSpName;
                }
                if (sp.odp && sp.odp !== '-') cust.odp = sp.odp;
                if (sp.alamat && sp.alamat !== '-') cust.alamat = sp.alamat;
                if (coord && (!cust.lat || !cust.lng)) {
                  cust.lat = coord.lat;
                  cust.lng = coord.lng;
                }
              } else if (coord) {
                const autoDesa = getCorrectKecamatan({ lat: coord.lat, lng: coord.lng, odp: sp.odp, alamat: sp.alamat });
                S.data.pelanggans.push({
                  id: sp.id_pelanggan || ('plg_' + (sp.id || Date.now())),
                  nama: cleanSpName,
                  lat: coord.lat,
                  lng: coord.lng,
                  odp: sp.odp || '-',
                  desa: autoDesa,
                  kec: autoDesa,
                  alamat: sp.alamat || '-',
                  hasDropcore: false
                });
              }
            }
          });
          S.data.pelanggans = deduplicatePelanggans(S.data.pelanggans);
        }

        populateDesaFilter();
        renderAllLayers();
        if (typeof captureCurrentMapSnapshot === 'function') {
          S.lastCommittedSnapshot = captureCurrentMapSnapshot();
          S.undoStack = [];
          if (typeof updateUndoBtnUi === 'function') updateUndoBtnUi();
        }
        syncModemStatusWithMap();
        setInterval(syncModemStatusWithMap, 60000);

        // Aktifkan Real-Time Cross-Device Polling setiap 10 detik agar edit di HP langsung tampil di Laptop
        if (!window.__gisCrossDevicePollTimer) {
          window.__gisCrossDevicePollTimer = setInterval(checkCrossDeviceMapSync, 10000);
        }

        // Cek URL parameters jika dibuka via bot Telegram (view=map)
        try {
          const urlParams = new URLSearchParams(window.location.search);
          const pLat = parseFloat(urlParams.get('lat'));
          const pLng = parseFloat(urlParams.get('lng'));
          const pName = urlParams.get('name') || urlParams.get('id') || 'Lokasi Pelanggan';
          const pId = urlParams.get('id') || '';
          const pSearch = urlParams.get('search');

          if (!isNaN(pLat) && !isNaN(pLng) && pLat !== 0 && pLng !== 0) {
            // Langsung arahkan ke titik koordinat pelanggan dan buka modalnya secara otomatis
            setTimeout(() => {
              if (typeof window.gisSelectSearchResult === 'function') {
                window.gisSelectSearchResult(pLat, pLng, 'pelanggan', pName, pId);
              }
            }, 100);
          } else if (pSearch) {
            setTimeout(() => {
              const sBox = document.getElementById('gisSearchInputField') || document.getElementById('gisSearchInput');
              if (sBox) {
                sBox.value = pSearch;
              }
              if (typeof window.gisSearchInput === 'function') {
                window.gisSearchInput(pSearch);
              }
              const urlRouter = urlParams.get('router');

              // Cari langsung data pelanggan yang cocok dengan memperhitungkan server router
              const qTarget = pSearch.trim().toLowerCase().replace(/[^a-z0-9]/g, '');
              let matched = S.data.pelanggans.find(p => {
                const pId = (p.id || '').toLowerCase().replace(/[^a-z0-9]/g, '');
                if (!pId || pId !== qTarget) return false;
                if (urlRouter && !isItemMatchRouter(p, urlRouter)) return false;
                return true;
              });
              if (!matched) {
                const allMatches = S.data.pelanggans.filter(p => {
                  const pName = (p.nama || '').toLowerCase().replace(/[^a-z0-9]/g, '');
                  if (!pName || (!pName.includes(qTarget) && !qTarget.includes(pName))) return false;
                  if (urlRouter && !isItemMatchRouter(p, urlRouter)) return false;
                  return true;
                });
                if (allMatches.length === 1) {
                  matched = allMatches[0];
                } else if (allMatches.length > 1) {
                  // Ada banyak pelanggan dengan nama mirip (misal Agus)!
                  // Jangan asal buka orang pertama agar tidak nyasar; biarkan dropdown hasil pencarian terbuka
                  const dropdown = document.getElementById('gisSearchResultsDropdown');
                  if (dropdown) dropdown.style.display = 'block';
                  return;
                }
              }

              if (matched) {
                window.gisSelectSearchResult(matched.lat, matched.lng, 'pelanggan', matched.nama, matched.id);
              } else {
                // Jika pelanggan belum terpetakan di router ini, arahkan map ke pusat wilayah router yang dicari
                if (urlRouter) {
                  const rLower = urlRouter.toLowerCase();
                  if (rLower.includes('randuagung') || rLower.includes('rdg')) {
                    centerMapOnPinWithPopup(-8.0552, 113.2925, 15);
                  } else if (rLower.includes('wonorejo') || rLower.includes('wnj')) {
                    centerMapOnPinWithPopup(-8.0750, 113.2450, 15);
                  } else if (rLower.includes('sukodono') || rLower.includes('skd')) {
                    centerMapOnPinWithPopup(-8.1150, 113.2350, 15);
                  } else if (rLower.includes('senduro') || rLower.includes('sdo')) {
                    centerMapOnPinWithPopup(-8.0980, 113.1250, 15);
                  } else if (rLower.includes('candipuro') || rLower.includes('cdp')) {
                    centerMapOnPinWithPopup(-8.2100, 113.0800, 15);
                  } else if (rLower.includes('tekung') || rLower.includes('tkng')) {
                    centerMapOnPinWithPopup(-8.1550, 113.2550, 15);
                  } else if (rLower.includes('banjarwaru') || rLower.includes('bjw')) {
                    centerMapOnPinWithPopup(-8.1850, 113.2100, 15);
                  }
                }
              }
            }, 100);
          }
        } catch (_) { }
      }
    } catch (err) {
      console.warn('Gagal memuat map data:', err);
    }
  }

  // Muat batas resmi 205 Desa/Kelurahan Lumajang agar penentuan Desa dari koordinat (lat, lng) 100% akurat!
  let lumajangDesaPolygons = null;
  let lumajangDesaLoading = false;
  function loadLumajangDesaBoundaries() {
    if (lumajangDesaPolygons || lumajangDesaLoading) return;
    lumajangDesaLoading = true;
    fetch('data/lumajang_desa_boundaries.json?v=20261204')
      .then(r => r.ok ? r.json() : null)
      .then(arr => {
        if (Array.isArray(arr) && arr.length > 0) {
          lumajangDesaPolygons = arr;
          console.log(`[MAP GIS] ✅ Batas resmi ${arr.length} Desa/Kelurahan Lumajang termuat.`);
        }
      })
      .catch(() => {})
      .finally(() => { lumajangDesaLoading = false; });
  }
  loadLumajangDesaBoundaries();

  function pointInDesaRing(lat, lng, ring) {
    let inside = false;
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const yi = ring[i][0], xi = ring[i][1];
      const yj = ring[j][0], xj = ring[j][1];
      const intersect = ((yi > lat) !== (yj > lat)) && (lng < (xj - xi) * (lat - yi) / (yj - yi + 1e-12) + xi);
      if (intersect) inside = !inside;
    }
    return inside;
  }

  function findOfficialDesaByCoord(lat, lng) {
    if (!lumajangDesaPolygons || isNaN(lat) || isNaN(lng) || lat === 0 || lng === 0) return '';
    for (let i = 0; i < lumajangDesaPolygons.length; i++) {
      const d = lumajangDesaPolygons[i];
      if (d.bbox && (lat < d.bbox[0] || lat > d.bbox[1] || lng < d.bbox[2] || lng > d.bbox[3])) continue;
      const rings = d.rings || [];
      for (let r = 0; r < rings.length; r++) {
        if (pointInDesaRing(lat, lng, rings[r])) return d.label || '';
      }
    }
    // Fallback centroid terdekat jika berada persis di garis perbatasan desa
    let bestLabel = '';
    let bestDist = Infinity;
    for (let i = 0; i < lumajangDesaPolygons.length; i++) {
      const d = lumajangDesaPolygons[i];
      const dist = Math.hypot(lat - d.lat, lng - d.lng);
      if (dist < bestDist) {
        bestDist = dist;
        bestLabel = d.label || '';
      }
    }
    return bestDist < 0.05 ? bestLabel : '';
  }

  // Helper untuk menentukan Desa / Kelurahan yang tepat berdasarkan batas resmi poligon koordinat (lat, lng)
  function getCorrectKecamatan(item) {
    if (!item) return '-';
    const lat = Number(item.lat);
    const lng = Number(item.lng);

    // PRIORITAS 1: Cocokkan koordinat (lat, lng) dengan poligon resmi 205 Desa/Kelurahan Lumajang!
    if (!isNaN(lat) && !isNaN(lng) && lat !== 0 && lng !== 0) {
      const exactDesa = findOfficialDesaByCoord(lat, lng);
      if (exactDesa) return exactDesa;
    }

    const rawDesa = String(item.desa || '').trim().toUpperCase();
    if (rawDesa && rawDesa !== '-' && !rawDesa.startsWith('KECAMATAN') && rawDesa !== 'KOTA' && rawDesa !== 'IMPORT') {
      return rawDesa;
    }

    const rawKec = String(item.kec || '').trim().toUpperCase();
    if (rawKec && rawKec !== '-' && !rawKec.startsWith('KECAMATAN') && rawKec !== 'KOTA' && rawKec !== 'IMPORT') {
      return rawKec;
    }

    const odp = String(item.odp || item.name || '').toUpperCase();
    const id = String(item.id || '').toUpperCase();
    const nama = String(item.nama || '').toUpperCase();
    const rawAlamat = String(item.alamat || '').toUpperCase();
    const combined = `${odp} ${id} ${nama} ${rawKec} ${rawAlamat}`;

    // 1. Cek kode spesifik ODP / ID / Router
    if (combined.includes('RDG') || combined.includes('RANDUAGUNG')) {
      return 'DESA RANDUAGUNG';
    }
    if (combined.includes('KRASAK')) {
      return 'DESA KRASAK';
    }
    if (combined.includes('WNJ') || combined.includes('KEDUNGJAJANG') || combined.includes('WONOREJO') || combined.includes('KDJ')) {
      return 'DESA WONOREJO';
    }
    if (combined.includes('SDO') || combined.includes('SENDURO')) {
      return 'DESA SENDURO';
    }
    if (combined.includes('CDP') || combined.includes('CANDIPURO')) {
      return 'DESA CANDIPURO';
    }
    if (combined.includes('TKNG') || combined.includes('TEKUNG') || combined.includes('TUKUM') || combined.includes('WONOKERTO')) {
      return 'DESA TEKUNG';
    }
    if (combined.includes('BJW') || combined.includes('BANJARWARU')) {
      return 'DESA BANJARWARU';
    }
    if (combined.includes('KBN') || combined.includes('KLK') || combined.includes('KLAKAH') || combined.includes('KEBONAN')) {
      return 'DESA KEBONAN';
    }
    if (combined.includes('PSR') || combined.includes('PASRUJAMBE')) {
      return 'DESA PASRUJAMBE';
    }
    if (combined.includes('KT-') || combined.includes('KT/') || combined.includes('ODP-KT') || combined.includes('LUMAJANG')) {
      return 'KELURAHAN LUMAJANG';
    }
    if (combined.includes('SKD') || combined.includes('CHSN') || combined.includes('SUKODONO')) {
      return 'DESA SUKODONO';
    }

    // 2. Berdasarkan Koordinat jika ODP/ID tidak spesifik
    if (!isNaN(lat) && !isNaN(lng) && lat !== 0 && lng !== 0) {
      if (lng > 113.27 && lat > -8.08) return 'DESA RANDUAGUNG';
      if (lng >= 113.21 && lng <= 113.27 && lat >= -8.09 && lat <= -8.04) return 'DESA WONOREJO';
      if (lat > -8.03 && lng >= 113.20) return 'DESA KEBONAN';
      if (lat < -8.17) return 'DESA CANDIPURO';
      if (lng < 113.16) return 'DESA SENDURO';
      if (lng >= 113.22 && lat <= -8.15) return 'DESA BANJARWARU';
      if (lng >= 113.23 && lat <= -8.13 && lat > -8.17) return 'DESA TEKUNG';
      if (lng >= 113.18 && lng <= 113.25 && lat >= -8.14 && lat <= -8.09) return 'DESA SUKODONO';
    }

    return 'DESA SUKODONO';
  }
  window.gisGetCorrectKecamatan = getCorrectKecamatan;

  function getUniqueDesaList() {
    const desaSet = new Set();
    (S.data.pelanggans || []).forEach(p => {
      const d = getCorrectKecamatan(p);
      if (d && d !== '-') desaSet.add(d);
    });
    (S.data.odps || []).forEach(o => {
      const d = getCorrectKecamatan(o);
      if (d && d !== '-') desaSet.add(d);
    });
    [
      'DESA SUKODONO',
      'DESA WONOREJO',
      'DESA KRASAK',
      'DESA KEBONAN',
      'DESA BANJARWARU',
      'DESA RANDUAGUNG',
      'DESA TEKUNG',
      'DESA SENDURO',
      'DESA CANDIPURO',
      'DESA PASRUJAMBE',
      'KELURAHAN LUMAJANG'
    ].forEach(d => desaSet.add(d));
    return Array.from(desaSet).sort();
  }

  function populateDesaFilter() {
    const sel = document.getElementById('gisKecamatanSelect');
    if (!sel) return;
    const currentVal = S.filterKecamatan || sel.value || 'ALL';
    const desaSet = new Set();
    (S.data.pelanggans || []).forEach(p => {
      const d = getCorrectKecamatan(p);
      if (d && d !== '-') desaSet.add(d);
    });
    (S.data.odps || []).forEach(o => {
      const d = getCorrectKecamatan(o);
      if (d && d !== '-') desaSet.add(d);
    });
    const sorted = Array.from(desaSet).sort();
    sel.innerHTML = '<option value="ALL">🏘️ Semua Desa</option>' +
      sorted.map(d => `<option value="${escapeHtml(d)}">${escapeHtml(d)}</option>`).join('');
    if (currentVal !== 'ALL' && sorted.includes(currentVal)) {
      sel.value = currentVal;
    } else {
      sel.value = 'ALL';
    }
  }

  // Helper untuk mengecek apakah item pelanggan/ODP sesuai dengan server router yang dimaksud
  function isItemMatchRouter(item, routerStr) {
    if (!routerStr) return true;
    const r = String(routerStr).toLowerCase();
    const correctKec = getCorrectKecamatan(item).toLowerCase();
    const k = String(item.kec || '').toLowerCase();
    const a = String(item.alamat || '').toLowerCase();
    const o = String(item.odp || item.name || '').toLowerCase();
    const combined = `${correctKec} ${k} ${a} ${o}`;

    if (r.includes('randuagung') || r.includes('rdg')) {
      return combined.includes('randuagung') || combined.includes('rdg');
    }
    if (r.includes('wonorejo') || r.includes('wnj')) {
      return combined.includes('wonorejo') || combined.includes('kedungjajang') || combined.includes('wnj');
    }
    if (r.includes('sukodono') || r.includes('skd')) {
      return combined.includes('sukodono') || combined.includes('skd') || combined.includes('krasak') || combined.includes('chsn');
    }
    if (r.includes('senduro') || r.includes('sdo')) {
      return combined.includes('senduro') || combined.includes('sdo');
    }
    if (r.includes('candipuro') || r.includes('cdp')) {
      return combined.includes('candipuro') || combined.includes('cdp');
    }
    if (r.includes('tekung') || r.includes('tkng')) {
      return combined.includes('tekung') || combined.includes('tkng') || combined.includes('tukum') || combined.includes('wonokerto');
    }
    if (r.includes('banjarwaru') || r.includes('bjw')) {
      return combined.includes('banjarwaru') || combined.includes('bjw');
    }
    if (r.includes('klakah') || r.includes('kebonan') || r.includes('kbn')) {
      return combined.includes('klakah') || combined.includes('kebonan') || combined.includes('kbn');
    }
    if (r.includes('kota') || r.includes('lmj') || r.includes('lumajang')) {
      return combined.includes('kota') || combined.includes('lumajang') || combined.includes('sumberjo') || combined.includes('kta');
    }
    return true;
  }

  // Cek apakah ada perangkat lain (misal HP) yang baru saja mengedit atau menambah data
  async function checkCrossDeviceMapSync() {
    // JANGAN pernah menimpa data lokal saat sedang menyimpan, ada debounce simpan aktif, atau baru saja menyimpan (<15 detik)!
    if (isMapSyncing || isMapSaving || saveDebounceTimer || (Date.now() - lastLocalSaveAt < 15000) || !window.sb || S.activeTool) return;
    try {
      const { data: tsRow } = await window.sb
        .from('app_settings')
        .select('setting_value')
        .eq('setting_key', 'map_network_last_update')
        .maybeSingle();

      const remoteTs = Number(tsRow && tsRow.setting_value ? tsRow.setting_value : 0);
      const localTs = Number(lastKnownMapUpdateTs || 0);

      // HANYA tarik dari server jika timestamp server BENAR-BENAR LEBIH BARU (strictly >), BUKAN !==!
      if (remoteTs > 0 && remoteTs > localTs && !isMapSaving && !saveDebounceTimer) {
        console.log('🔄 [MAP GIS] Deteksi perubahan data lebih baru dari perangkat lain. Memperbarui map...');
        isMapSyncing = true;

        const { data: supaRow } = await window.sb
          .from('app_settings')
          .select('setting_value')
          .eq('setting_key', 'map_network_full')
          .maybeSingle();

        // Cek ulang: jika user kebetulan baru saja mengedit/menghapus saat download berlangsung, BATALKAN timpa!
        if (isMapSaving || saveDebounceTimer || (Date.now() - lastLocalSaveAt < 15000)) {
          isMapSyncing = false;
          return;
        }

        if (supaRow && supaRow.setting_value) {
          const parsed = typeof supaRow.setting_value === 'string' ? JSON.parse(supaRow.setting_value) : supaRow.setting_value;
          if (parsed && (parsed.pelanggans || parsed.odps)) {
            lastKnownMapUpdateTs = String(remoteTs);
            S.data.odcs = parsed.odcs || [];
            S.data.odps = parsed.odps || [];
            S.data.pelanggans = parsed.pelanggans || [];
            S.data.closures = parsed.closures || [];
            S.data.lainnya = parsed.lainnya || [];
            S.data.feederLines = parsed.feederLines || [];
            S.data.distLines = parsed.distLines || [];
            S.data.dropLines = parsed.dropLines || [];
            S.data.uploadedFiles = Array.isArray(parsed.uploadedFiles) ? parsed.uploadedFiles : (S.data.uploadedFiles || []);

            if (Array.isArray(window.allModemList) && window.allModemList.length > 0) {
              applyModemClientsToMap(window.allModemList);
            }
            populateDesaFilter();
            renderAllLayers();
            updateStatsBadge();
            try { localStorage.setItem('mahawira_map_network_cache_v7', JSON.stringify({ data: parsed, ts: lastKnownMapUpdateTs })); } catch (_) { }

            // Jika laptop sedang membuka peta di localhost, otomatis simpan juga ke file disk backend
            const isLocal = window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1';
            if (isLocal && window.location.protocol === 'http:') {
              fetch('http://127.0.0.1:7878/api/map/save', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: typeof supaRow.setting_value === 'string' ? supaRow.setting_value : JSON.stringify(supaRow.setting_value)
              }).catch(() => { });
            }
          }
        }
        isMapSyncing = false;
      }
    } catch (_) {
      isMapSyncing = false;
    }
  }

  // ============================================================================
  // SINKRONISASI STATUS KONEKSI MODEM PELANGGAN LANGSUNG DARI MIKROTIK (CEK MODEM)
  // ============================================================================
  function applyModemClientsToMap(clientList) {
    if (!clientList || !Array.isArray(clientList) || clientList.length === 0) return;
    window.allModemList = clientList;

    // Strict 1-to-1 matching structures
    function extractIdFromCommentStr(comm) {
      if (!comm || comm === '-') return '';
      const parts = String(comm).split(/[\x7c,]/);
      for (const p of parts) {
        const s = p.trim();
        if (/\/RTL\//i.test(s) || /^[0-9a-zA-Z\-_]{1,10}\/[a-z0-9\-\/]+$/i.test(s) || /^cl\d{3,5}$/i.test(s)) {
          return s;
        }
      }
      const m = String(comm).match(/\b([0-9a-zA-Z\-_]{1,10}\/RTL\/[0-9a-zA-Z\-_\/]+)\b/i) ||
        String(comm).match(/\b([0-9a-zA-Z\-_]{1,10}\/[0-9a-zA-Z\-_\/]{3,})\b/i);
      return m ? m[1].trim() : '';
    }

    const clientsByUser = new Map();
    const clientsByName = new Map();
    const clientsNameCount = new Map();
    const clientsByCommentId = new Map();
    const clientsByNumPrefix = new Map();
    const clientsNumPrefixCount = new Map();

    const extractNumPrefix = (idStr) => {
      const mNum = String(idStr || '').trim().match(/^(\d{2,6})\s*\//);
      return mNum ? mNum[1] : '';
    };

    clientList.forEach(m => {
      if (!m) return;

      // 1. SUMBER 1: COMMENT PPPOE (HANYA ID Pelanggan resmi, JANGAN masukkan bagian nama ke index ID!)
      const commId = (m.customer_id && m.customer_id !== '-') ? m.customer_id : extractIdFromCommentStr(m.raw_comment);
      if (commId && commId !== '-') {
        m.customer_id = commId;
        const rawC = commId.toLowerCase().trim();
        const cleanC = rawC.replace(/[^a-z0-9]/g, '');
        clientsByCommentId.set(rawC, m);
        if (cleanC) clientsByCommentId.set(cleanC, m);
        const baseC = cleanC.replace(/0+$/, '');
        if (baseC.length >= 4) clientsByCommentId.set(baseC, m);

        const numP = extractNumPrefix(commId);
        if (numP) {
          clientsNumPrefixCount.set(numP, (clientsNumPrefixCount.get(numP) || 0) + 1);
          if (!clientsByNumPrefix.has(numP)) clientsByNumPrefix.set(numP, m);
        }
      }

      // 2. SUMBER 2: NAME / USER PPPOE
      if (m.pppoe_user) {
        const u = m.pppoe_user.trim().toLowerCase();
        clientsByUser.set(u, m);
        const cleanU = u.replace(/[^a-z0-9]/g, '');
        if (cleanU) clientsByUser.set(cleanU, m);
        const baseU = cleanU.replace(/0+$/, '');
        if (baseU.length >= 4) clientsByUser.set(baseU, m);

        const numU = extractNumPrefix(m.pppoe_user);
        if (numU && !clientsByNumPrefix.has(numU)) {
          clientsNumPrefixCount.set(numU, (clientsNumPrefixCount.get(numU) || 0) + 1);
          clientsByNumPrefix.set(numU, m);
        }
      }

      // 3. Nama Pelanggan (hitung duplikat — HANYA nama unik yang boleh dicocokkan jika pin benar-benar tanpa ID)
      if (m.customer_name && m.customer_name !== '-') {
        const c = m.customer_name.trim().toLowerCase();
        const cleanC = c.replace(/[^a-z0-9]/g, '');
        if (cleanC && cleanC.length >= 6 && cleanC !== 'pelanggan' && cleanC !== 'unknown') {
          clientsNameCount.set(cleanC, (clientsNameCount.get(cleanC) || 0) + 1);
          if (!clientsByName.has(cleanC)) clientsByName.set(cleanC, m);
        }
      }
    });

    let deadCount = 0;
    let liveCount = 0;
    let statusChanged = false;
    const claimedClients = new Set();
    const claimedSerials = new Set();

    (S.data.pelanggans || []).forEach(c => {
      const prevDead = !!c.isModemDead;
      const prevOnline = !!(c.modemData && c.modemData.is_active);
      const kId = (c.id || '').trim().toLowerCase();
      const kName = (c.nama || '').replace(/&[a-z0-9#]+;/gi, "'").trim().toLowerCase();
      const cleanId = kId.replace(/[^a-z0-9]/g, '');
      const cleanName = kName.replace(/[^a-z0-9]/g, '');
      const hasFormalId = !!(cleanId && cleanId.length >= 3 && !cleanId.startsWith('plg'));

      let m = null;

      if (hasFormalId) {
        // PIN SUDAH PUNYA ID RESMI: WAJIB COCOKKAN HANYA BERDASARKAN ID (TIDAK BOLEH NYASAR KE NAMA ORANG LAIN!)
        const candExact = clientsByCommentId.get(cleanId) ||
          clientsByCommentId.get(kId) ||
          clientsByUser.get(cleanId) ||
          clientsByUser.get(kId);
        if (candExact && !claimedClients.has(candExact.pppoe_user)) {
          m = candExact;
        }

        // Prioritas 1B: ID sama tetapi beda angka 0 di belakang (/000, /001, /0)
        if (!m && cleanId.length >= 4) {
          const baseId = cleanId.replace(/0+$/, '');
          if (baseId && baseId.length >= 4) {
            const candBase = clientsByCommentId.get(baseId) || clientsByUser.get(baseId);
            if (candBase && !claimedClients.has(candBase.pppoe_user)) {
              m = candBase;
            }
          }
        }

        // Prioritas 1C: Nomor ID unik di depan garis miring sama (misal 1315/RTL/SKD-001/001 vs 1315/RTL/SKD-001/002)
        if (!m) {
          const numP = extractNumPrefix(c.id);
          if (numP && clientsNumPrefixCount.get(numP) === 1) {
            const candNum = clientsByNumPrefix.get(numP);
            if (candNum && !claimedClients.has(candNum.pppoe_user)) {
              m = candNum;
            }
          }
        }
      } else if (cleanName && cleanName.length >= 6 && cleanName !== 'pelanggan' && cleanName !== 'unknown') {
        // PIN BELUM PUNYA ID RESMI: HANYA cocokkan nama lengkap PERSIS SAMA yang 100% UNIK (bukan nama pasaran / prefix!)
        if (clientsNameCount.get(cleanName) === 1) {
          const cand = clientsByName.get(cleanName);
          if (cand && !claimedClients.has(cand.pppoe_user)) {
            m = cand;
          }
        }
      }

      if (m) {
        claimedClients.add(m.pppoe_user);

        // JANGAN pernah menimpa c.id pin dari hasil pencocokan nama agar ID pin tidak nyasar!
        // Hanya isi c.id jika pin memang cocok lewat ID resmi.
        if (hasFormalId) {
          // Pertahankan ID resmi dari pin/file master apa adanya
        }

        // Cek serial number: Cegah 2 pelanggan berbeda menampilkan serial yang sama
        const sn = (m.serial || m.optical?.serial || '').trim();
        if (sn && sn !== '-' && sn !== m.pppoe_user) {
          if (claimedSerials.has(sn)) {
            // Jika serial ini sudah diklaim pelanggan lain, kosongkan serial di pelanggan kedua
            c.modemData = Object.assign({}, m, { serial: '-', optical: m.optical ? Object.assign({}, m.optical, { serial: '-' }) : null });
          } else {
            claimedSerials.add(sn);
            c.modemData = m;
          }
        } else {
          c.modemData = m;
        }

        // isModemDead bernilai true jika di MikroTik statusnya offline / padam
        c.isModemDead = !m.is_active;
        if (c.isModemDead) deadCount++; else liveCount++;
      } else {
        // Cek apakah pelanggan ini merupakan target dari URL bot dengan status offline
        const urlP = new URLSearchParams(window.location.search);
        const urlStatus = urlP.get('status');
        const urlId = (urlP.get('id') || '').toLowerCase().replace(/[^a-z0-9]/g, '');
        const urlName = (urlP.get('name') || '').toLowerCase().replace(/[^a-z0-9]/g, '');
        const isUrlTarget = (urlId && cleanId && (cleanId === urlId || urlId.includes(cleanId) || cleanId.includes(urlId))) ||
          (urlName && cleanName && (cleanName === urlName || urlName.includes(cleanName) || cleanName.includes(urlName)));

        if (isUrlTarget && urlStatus === 'offline') {
          c.isModemDead = true;
          c.modemData = {
            is_active: false,
            last_logged_out: urlP.get('last_off') || 'Hari ini',
            router_name: urlP.get('router') || '-'
          };
          deadCount++;
        } else {
          c.modemData = null;
          c.isModemDead = false;
        }
      }

      const nextDead = !!c.isModemDead;
      const nextOnline = !!(c.modemData && c.modemData.is_active);
      if (prevDead !== nextDead || prevOnline !== nextOnline) {
        statusChanged = true;
      }
    });

    console.log(`[MAP GIS] Status Modem Sinkron: ${liveCount} Online, ${deadCount} Mati/Offline. (${claimedClients.size} modem terikat 1-ke-1, changed=${statusChanged})`);
    // HANYA perbarui marker pelanggan yang benar-benar berubah agar pin tidak pernah berkedip / hilang sesaat
    if (statusChanged || !window.__gisModemRenderedOnce) {
      window.__gisModemRenderedOnce = true;
      window.gisRenderPelangganMarkers(false);
    }
    updateStatsBadge(null, null, deadCount);
  }

  async function syncModemStatusWithMap() {
    // 0. Jika daftar modem sudah ada di memori, langsung terapkan seketika (0ms) agar pin yang baru diedit langsung berubah warna (Hijau/Merah)
    if (Array.isArray(window.allModemList) && window.allModemList.length > 0) {
      applyModemClientsToMap(window.allModemList);
    }

    // 1. Prioritas Utama: Muat instant static cache (~30ms di HP / Vercel)
    if (!window.__gisCacheLoaded) {
      try {
        const cacheRes = await fetch(`data/modem_clients_cache.json?v=${Date.now()}`, { cache: 'no-store' });
        if (cacheRes.ok) {
          const cacheData = await cacheRes.json();
          if (Array.isArray(cacheData) && cacheData.length > 0) {
            window.__gisCacheLoaded = true;
            applyModemClientsToMap(cacheData);
          }
        }
      } catch (errCache) {
        console.warn('[MAP GIS] Gagal memuat static modem cache:', errCache.message);
      }
    }

    // 2. Jika sudah ada allModemList di window (misal dari Cek Modem), terapkan segera
    if (window.allModemList && window.allModemList.length > 0) {
      applyModemClientsToMap(window.allModemList);
    }

    // 3. Background refresh live data langsung dari router MikroTik (timeout 18 detik)
    try {
      const isLocal = window.location.protocol === 'file:' || window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1';
      const apiBase = isLocal ? 'http://127.0.0.1:7878' : 'https://noc-mahawira.tail6b7a38.ts.net';

      const res = await fetch(`${apiBase}/api/modem/clients?router=all&refresh=1&_t=${Date.now()}`, {
        signal: AbortSignal.timeout(18000),
        cache: 'no-store'
      });
      const json = await res.json();
      if (json && json.success && Array.isArray(json.data) && json.data.length > 0) {
        window.allModemList = json.data;
        applyModemClientsToMap(json.data);
      }
    } catch (e) {
      console.warn('[MAP GIS] Live background sync timeout / offline (tetap menggunakan cache):', e.message);
    }
  }
  window.gisSyncModemStatus = syncModemStatusWithMap;
  let saveDebounceTimer = null;
  window.gisSaveLocalData = function () {
    saveLocalData();
  };

  function captureCurrentMapSnapshot() {
    if (!S.data) return null;
    const cleanPelanggans = (S.data.pelanggans || []).map(p => {
      if (!p) return p;
      const { modemData, isModemDead, ...rest } = p;
      return rest;
    });
    return JSON.stringify({
      odcs: S.data.odcs || [],
      odps: S.data.odps || [],
      pelanggans: cleanPelanggans,
      closures: S.data.closures || [],
      lainnya: S.data.lainnya || [],
      feederLines: S.data.feederLines || [],
      distLines: S.data.distLines || [],
      dropLines: S.data.dropLines || [],
      cutPoints: S.data.cutPoints || [],
      uploadedFiles: S.data.uploadedFiles || []
    });
  }

  function updateUndoBtnUi() {
    const btn = document.getElementById('gisUndoAllBtn');
    if (!btn) return;
    const n = (S.undoStack || []).length;
    btn.innerHTML = n > 0
      ? `<i class="fas fa-undo" style="color:#ea580c;"></i> Undo (${n})`
      : `<i class="fas fa-undo" style="color:#94a3b8;"></i> Undo`;
    btn.style.opacity = n > 0 ? '1' : '0.65';
  }

  window.gisUndoLastAction = function () {
    if (!isAdmin()) {
      Swal.fire('Akses Dibatasi', 'Hanya Admin yang dapat melakukan Undo!', 'warning');
      return;
    }
    if (!S.undoStack || S.undoStack.length === 0) {
      Swal.fire({
        toast: true,
        position: 'top-end',
        icon: 'info',
        title: 'Belum ada perubahan yang bisa di-Undo',
        showConfirmButton: false,
        timer: 1800
      });
      return;
    }

    const prevSnapStr = S.undoStack.pop();
    try {
      const prev = JSON.parse(prevSnapStr);
      S.data.odcs = prev.odcs || [];
      S.data.odps = prev.odps || [];
      S.data.pelanggans = prev.pelanggans || [];
      S.data.closures = prev.closures || [];
      S.data.lainnya = prev.lainnya || [];
      S.data.feederLines = prev.feederLines || [];
      S.data.distLines = prev.distLines || [];
      S.data.dropLines = prev.dropLines || [];
      S.data.cutPoints = prev.cutPoints || [];
      S.data.uploadedFiles = prev.uploadedFiles || [];

      S.lastCommittedSnapshot = prevSnapStr;
      updateUndoBtnUi();

      if (S.map) S.map.closePopup();
      if (typeof window.gisCloseCustomerDetailModal === 'function') window.gisCloseCustomerDetailModal();
      if (Array.isArray(window.allModemList) && window.allModemList.length > 0) {
        applyModemClientsToMap(window.allModemList);
      }

      S.__isUndoing = true;
      saveLocalData();
      populateDesaFilter();
      renderAllLayers();

      Swal.fire({
        toast: true,
        position: 'top-end',
        icon: 'success',
        title: `↩️ Perubahan terakhir dibatalkan! (sisa Undo: ${S.undoStack.length})`,
        showConfirmButton: false,
        timer: 2000
      });
    } catch (e) {
      Swal.fire('Gagal Undo', e.message, 'error');
    }
  };

  // Shortcut Ctrl+Z untuk Undo cepat di peta
  document.addEventListener('keydown', function (e) {
    if ((e.ctrlKey || e.metaKey) && e.key && e.key.toLowerCase() === 'z' && !e.shiftKey) {
      const tag = (document.activeElement && document.activeElement.tagName || '').toLowerCase();
      if (tag === 'input' || tag === 'textarea' || tag === 'select') return;
      const mapEl = document.getElementById('gisMapContainer');
      if (mapEl && mapEl.offsetParent !== null && isAdmin() && S.undoStack && S.undoStack.length > 0) {
        e.preventDefault();
        window.gisUndoLastAction();
      }
    }
  });

  async function saveLocalData() {
    if (!S.data) return;

    // Catat snapshot sebelum perubahan ke Undo Stack (maks 25 langkah) untuk SEMUA aksi peta!
    const isUndoCall = !!S.__isUndoing;
    S.__isUndoing = false;
    const nextSnap = captureCurrentMapSnapshot();
    if (!isUndoCall && S.lastCommittedSnapshot && nextSnap && S.lastCommittedSnapshot !== nextSnap) {
      if (!S.undoStack) S.undoStack = [];
      S.undoStack.push(S.lastCommittedSnapshot);
      if (S.undoStack.length > 25) S.undoStack.shift();
      S.lastCommittedSnapshot = nextSnap;
      updateUndoBtnUi();
    } else if (nextSnap && !S.lastCommittedSnapshot) {
      S.lastCommittedSnapshot = nextSnap;
    }

    // Kunci sinkronisasi dari perangkat lain SEGERA agar edit/hapus lokal tidak pernah ditimpa balik!
    isMapSaving = true;
    lastLocalSaveAt = Date.now();

    // Tampilkan indikator status sinkronisasi di toolbar
    const syncBadge = document.getElementById('gisSyncStatusBadge');
    if (syncBadge) {
      syncBadge.innerHTML = '💾 <span class="sync-text">Menyimpan...</span>';
      syncBadge.style.display = 'inline-flex';
      syncBadge.style.color = '#d97706';
      syncBadge.style.borderColor = '#fde68a';
      syncBadge.style.background = '#fffbeb';
    }

    if (saveDebounceTimer) clearTimeout(saveDebounceTimer);
    saveDebounceTimer = setTimeout(async () => {
      saveDebounceTimer = null;
      isMapSaving = true;
      try {
        // Buang modemData & isModemDead saat simpan agar ukuran file turun drastis (~1.5MB -> ~350KB) & simpan 4x lebih cepat!
        const cleanPelanggans = (S.data.pelanggans || []).map(p => {
          if (!p) return p;
          const { modemData, isModemDead, ...rest } = p;
          return rest;
        });

        const payload = {
          odcs: S.data.odcs || [],
          odps: S.data.odps || [],
          pelanggans: cleanPelanggans,
          closures: S.data.closures || [],
          lainnya: S.data.lainnya || [],
          feederLines: S.data.feederLines || [],
          distLines: S.data.distLines || [],
          dropLines: S.data.dropLines || [],
          cutPoints: S.data.cutPoints || [],
          uploadedFiles: S.data.uploadedFiles || []
        };

        // ANTI-WIPE GUARD: Cegah state peta kosong/belum selesai load menimpa seluruh database peta!
        if (!S.__allowFullReplace && payload.odps.length < 10 && payload.pelanggans.length < 50 && payload.dropLines.length < 10) {
          console.error('[MAP GIS] 🛑 DIBLOKIR: Mencegah penyimpanan data peta kosong/parsial ke server!', {
            odps: payload.odps.length, pelanggans: payload.pelanggans.length, dropLines: payload.dropLines.length
          });
          if (syncBadge) {
            syncBadge.innerHTML = '⚠️ <span class="sync-text">Data peta belum termuat penuh</span>';
            syncBadge.style.color = '#dc2626';
          }
          isMapSaving = false;
          return;
        }
        S.__allowFullReplace = false;
        const jsonStr = JSON.stringify(payload);
        const nowIso = new Date().toISOString();
        const nowTs = String(Date.now());
        lastKnownMapUpdateTs = nowTs;
        lastLocalSaveAt = Date.now();
        try { localStorage.setItem('mahawira_map_network_cache_v7', JSON.stringify({ data: payload, ts: nowTs })); } catch (_) { }

        // 1. Simpan ke Supabase Cloud (onConflict: setting_key agar upsert selalu berhasil dan tersinkron ke semua perangkat)
        if (window.sb) {
          const { error: err1 } = await window.sb.from('app_settings').upsert({
            setting_key: 'map_network_full',
            setting_value: jsonStr,
            setting_type: 'json',
            updated_at: nowIso
          }, { onConflict: 'setting_key' });
          if (err1) throw err1;

          const { error: err2 } = await window.sb.from('app_settings').upsert({
            setting_key: 'map_network_last_update',
            setting_value: nowTs,
            setting_type: 'string',
            updated_at: nowIso
          }, { onConflict: 'setting_key' });
          if (err2) throw err2;
        }

        lastLocalSaveAt = Date.now();

        // 2. Simpan juga ke Server Lokal (hanya jika berjalan di localhost/127.0.0.1 via HTTP)
        const isLocalHost = (window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1') && window.location.protocol === 'http:';
        if (isLocalHost) {
          fetch('http://127.0.0.1:7878/api/map/save', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: jsonStr
          }).catch(() => { });
        }

        if (syncBadge) {
          syncBadge.innerHTML = '✅ <span class="sync-text">Tersimpan ke Server</span>';
          syncBadge.style.color = '#15803d';
          syncBadge.style.borderColor = '#bbf7d0';
          syncBadge.style.background = '#f0fdf4';
          setTimeout(() => {
            if (syncBadge && syncBadge.innerHTML.includes('Tersimpan')) {
              syncBadge.style.display = 'none';
            }
          }, 3500);
        }
      } catch (err) {
        console.error('[GIS SYNC SAVE ERROR]', err);
        if (syncBadge) {
          syncBadge.innerHTML = '⚠️ <span class="sync-text">Gagal Simpan</span>';
          syncBadge.style.color = '#dc2626';
          syncBadge.style.borderColor = '#fecaca';
          syncBadge.style.background = '#fef2f2';
          syncBadge.style.display = 'inline-flex';
          setTimeout(() => {
            if (syncBadge && syncBadge.innerHTML.includes('Gagal Simpan')) {
              syncBadge.style.display = 'none';
            }
          }, 4000);
        }
      } finally {
        isMapSaving = false;
      }
    }, 350);
  }

  // ============================================================================
  // 4. RENDER SEMUA LAYER (HIGH PERFORMANCE CANVAS + WARNA SESUAI INSTRUKSI)
  // ============================================================================
  function renderAllLayers() {
    if (!S.map) return;
    populateDesaFilter();

    Object.entries(S.layers).forEach(([k, layer]) => {
      if (k === 'kmlPreview' || k === 'coordProbe' || k === 'cableHighlight') return;
      if (layer && typeof layer.clearLayers === 'function') layer.clearLayers();
    });
    if (S.pelangganMarkerMap) S.pelangganMarkerMap.clear();

    const isMatchKec = (kec) => {
      if (!S.filterKecamatan || S.filterKecamatan === 'ALL') return true;
      return String(kec || '').toUpperCase().includes(S.filterKecamatan.toUpperCase());
    };

    const admin = isAdmin();

    // Global Popup Options: Posisi modal dijamin tidak tertutup menu toolbar di atasnya (Bug 4 Fix)
    const GIS_POPUP_OPTIONS = {
      autoPan: false,
      closeButton: true,
      autoClose: false,
      closeOnClick: true,
      offset: L.point(0, -10),
      maxWidth: 320
    };

    const currentMapZoom = S.map ? S.map.getZoom() : 16;

    // Helper menyalakan jalur kabel yang diklik agar terlihat sangat terang & jelas
    window.gisClearCableHighlight = function (forceAll = false) {
      if (!forceAll && S.activeKmlViewId) return;
      if (S.layers.cableHighlight) S.layers.cableHighlight.clearLayers();
    };

    window.gisHighlightCable = function (line, type) {
      if (!S.map || !S.layers.cableHighlight || !line || !Array.isArray(line.coords) || line.coords.length < 2) return;
      if (S.activeKmlViewId) {
        S.activeKmlViewId = null;
        const oldBar = document.getElementById('gisKmlViewBar');
        if (oldBar) oldBar.remove();
      }
      S.layers.cableHighlight.clearLayers();

      const palette = {
        feeder: { glow: '#38bdf8', core: '#00e5ff' },
        distribusi: { glow: '#fb7185', core: '#ff1744' },
        dropcore: { glow: '#fde047', core: '#ffea00' }
      };
      const pal = palette[type] || { glow: '#38bdf8', core: '#00e5ff' };

      // 1. Lapisan cahaya luar (Neon Glow)
      L.polyline(line.coords, {
        color: pal.glow,
        weight: 18,
        opacity: 0.42,
        lineCap: 'round',
        lineJoin: 'round',
        interactive: false
      }).addTo(S.layers.cableHighlight);

      // 2. Lapisan halo putih terang agar kontras di peta satelit & jalan
      L.polyline(line.coords, {
        color: '#ffffff',
        weight: 9.5,
        opacity: 0.95,
        lineCap: 'round',
        lineJoin: 'round',
        interactive: false
      }).addTo(S.layers.cableHighlight);

      // 3. Inti jalur kabel menyala terang
      L.polyline(line.coords, {
        color: pal.core,
        weight: 5,
        opacity: 1,
        lineCap: 'round',
        lineJoin: 'round',
        interactive: false
      }).addTo(S.layers.cableHighlight);

      // 4. Penanda ujung awal (hijau) & ujung akhir (oranye) agar arah jalur jelas
      const startPt = line.coords[0];
      const endPt = line.coords[line.coords.length - 1];
      L.circleMarker(startPt, {
        radius: 6.5, color: '#ffffff', fillColor: '#10b981', fillOpacity: 1, weight: 2.5, interactive: false
      }).addTo(S.layers.cableHighlight);
      L.circleMarker(endPt, {
        radius: 6.5, color: '#ffffff', fillColor: '#f97316', fillOpacity: 1, weight: 2.5, interactive: false
      }).addTo(S.layers.cableHighlight);
    };

    // 1. RENDER JALUR FEEDER: WARNA BIRU (#2563eb)
    S.data.feederLines.forEach(l => {
      if (!l.coords || l.coords.length < 2) return;
      const poly = L.polyline(l.coords, {
        color: '#2563eb', // BIRU
        weight: getCableWeight('feeder', currentMapZoom),
        opacity: 0.95,
        lineCap: 'round',
        lineJoin: 'round'
      }).addTo(S.layers.feeder);

      poly.bindTooltip(`🔵 Feeder: ${escapeHtml(l.name)}${l.sourceFileName ? ' · 📄 ' + escapeHtml(l.sourceFileName) : ''}`, { sticky: false });
      poly.bindPopup(() => buildCablePopupHtml(l, 'feeder', '#2563eb'), GIS_POPUP_OPTIONS);
      poly.on('click', function (e) {
        if (S.activeTool === 'cut-cable') {
          if (e && e.originalEvent) L.DomEvent.stopPropagation(e.originalEvent);
          window.gisExecuteCutCable(l, 'feeder', e.latlng);
          return;
        }
        window.gisHighlightCable(l, 'feeder');
      });
      poly.on('popupclose', () => window.gisClearCableHighlight(false));
    });

    // 2. RENDER JALUR DISTRIBUSI: WARNA MERAH (#dc2626)
    S.data.distLines.forEach(l => {
      if (!l.coords || l.coords.length < 2) return;
      const poly = L.polyline(l.coords, {
        color: '#dc2626', // MERAH
        weight: getCableWeight('distribusi', currentMapZoom),
        opacity: 0.95,
        lineCap: 'round',
        lineJoin: 'round'
      }).addTo(S.layers.distribusi);

      poly.bindTooltip(`🔴 Distribusi: ${escapeHtml(l.name)}${l.sourceFileName ? ' · 📄 ' + escapeHtml(l.sourceFileName) : ''}`, { sticky: false });
      poly.bindPopup(() => buildCablePopupHtml(l, 'distribusi', '#dc2626'), GIS_POPUP_OPTIONS);
      poly.on('click', function (e) {
        if (S.activeTool === 'cut-cable') {
          if (e && e.originalEvent) L.DomEvent.stopPropagation(e.originalEvent);
          window.gisExecuteCutCable(l, 'distribusi', e.latlng);
          return;
        }
        window.gisHighlightCable(l, 'distribusi');
      });
      poly.on('popupclose', () => window.gisClearCableHighlight(false));
    });

    // 3. RENDER JALUR DROP CORE: KUNING TERANG (#eab308) - SUPER RINGAN CANVAS
    S.data.dropLines.forEach(l => {
      if (!l.coords || l.coords.length < 2) return;
      const poly = L.polyline(l.coords, {
        color: '#eab308', // KUNING TERANG DROPCORE
        weight: getCableWeight('dropcore', currentMapZoom),
        opacity: 0.85,
        lineCap: 'round',
        lineJoin: 'round'
      }).addTo(S.layers.dropcore);

      poly.bindPopup(() => buildCablePopupHtml(l, 'dropcore', '#ca8a04'), GIS_POPUP_OPTIONS);
      poly.on('click', function (e) {
        if (S.activeTool === 'cut-cable') {
          if (e && e.originalEvent) L.DomEvent.stopPropagation(e.originalEvent);
          window.gisExecuteCutCable(l, 'dropcore', e.latlng);
          return;
        }
        window.gisHighlightCable(l, 'dropcore');
      });
      poly.on('popupclose', () => window.gisClearCableHighlight(false));
    });

    // 4. RENDER ODC: Segitiga Kuning (▲)
    S.data.odcs.forEach(odc => {
      if (!isMatchKec(getCorrectKecamatan(odc))) return;
      const icon = L.divIcon({
        className: 'custom-odc-icon',
        html: `<div class="marker-triangle-yellow" title="${escapeHtml(odc.name)}"></div>`,
        iconSize: [22, 22],
        iconAnchor: [11, 22]
      });

      const odcMarker = L.marker([odc.lat, odc.lng], { icon })
        .bindTooltip(escapeHtml(odc.name), {
          permanent: S.map.getZoom() >= 16,
          direction: 'top',
          className: 'earth-label',
          offset: [0, -20]
        })
        .bindPopup(() => buildOdcPopupHtml(odc), GIS_POPUP_OPTIONS);
      odcMarker.on('click', function (e) {
        window.__justClickedPin = true;
        setTimeout(() => { window.__justClickedPin = false; }, 350);
        if (e && e.originalEvent) {
          L.DomEvent.stopPropagation(e.originalEvent);
        }
        if (window.gisClearSearchPin) window.gisClearSearchPin();
        L.DomEvent.stop(e);
        window.gisOpenOdcDetailModal(odc);
      });
      odcMarker.addTo(S.layers.odc);
    });

    // 5. RENDER ODP: Segitiga Merah (▲)
    S.data.odps.forEach(odp => {
      if (!isMatchKec(getCorrectKecamatan(odp))) return;
      const icon = L.divIcon({
        className: 'custom-odp-icon',
        html: `<div class="marker-triangle-red" title="${escapeHtml(odp.name)}"></div>`,
        iconSize: [18, 18],
        iconAnchor: [9, 18]
      });

      const isTargetOdp = S.selectedTargetCoord &&
        ((odp.id && odp.id === S.selectedTargetCoord.id) ||
          (odp.name && odp.name === S.selectedTargetCoord.name) ||
          Math.hypot(odp.lat - S.selectedTargetCoord.lat, odp.lng - S.selectedTargetCoord.lng) < 0.00015);

      const marker = L.marker([odp.lat, odp.lng], { icon });

      // Sembunyikan label default jika pin sedang diberi label khusus agar tidak menutupi label khusus!
      // Dan gunakan permanent: false agar tidak me-render ratusan DOM tooltip yang bikin Chrome freeze / Page Unresponsive
      if (!isTargetOdp) {
        marker.bindTooltip(escapeHtml(odp.name), {
          permanent: false,
          direction: 'top',
          className: 'earth-label',
          offset: [0, -18]
        });
      }
      marker.bindPopup(() => buildOdpPopupHtml(odp), GIS_POPUP_OPTIONS);

      marker.on('click', function (e) {
        window.__justClickedPin = true;
        setTimeout(() => { window.__justClickedPin = false; }, 350);
        if (e && e.originalEvent) {
          L.DomEvent.stopPropagation(e.originalEvent);
        }
        if (window.gisClearSearchPin) window.gisClearSearchPin();
        if (S.pendingDropcoreCust) {
          L.DomEvent.stop(e);
          marker.closePopup();
          window.gisCompleteDropcoreConnection(S.pendingDropcoreCust, odp);
          return;
        }
        if (S.activeTool === 'draw-cable' && !S.pendingDropcoreCust && !S.pendingDropcoreOdp) {
          L.DomEvent.stop(e);
          marker.closePopup();
          window.gisStartConnectDropcoreFromOdp(odp);
          return;
        }
        L.DomEvent.stop(e);
        window.gisOpenOdpDetailModal(odp);
      });

      marker.addTo(S.layers.odp);
    });

    // 5.5. RENDER TITIK UJUNG KABEL YANG DI-CUT (Tanpa Menghilangkan Kabel)
    if (S.layers.cutPoints) S.layers.cutPoints.clearLayers();
    if (Array.isArray(S.data.cutPoints)) {
      S.data.cutPoints.forEach(cp => {
        if (!cp || typeof cp.lat !== 'number' || typeof cp.lng !== 'number') return;
        const icon = L.divIcon({
          className: 'custom-cut-icon',
          html: `
            <div class="marker-cut-endpoint" title="✂️ Ujung Kabel: ${escapeHtml(cp.originalName || 'Kabel')}">
              <div class="cut-ping-ring"></div>
              <div class="cut-core-badge"><i class="fas fa-cut"></i></div>
            </div>
          `,
          iconSize: [30, 30],
          iconAnchor: [15, 15]
        });

        const cutMarker = L.marker([cp.lat, cp.lng], { icon });
        cutMarker.bindPopup(`
          <div style="font-family:'Segoe UI',Inter,sans-serif; width:100%; max-width:260px; padding:12px; box-sizing:border-box; text-align:center;">
            <div style="font-size:13px; font-weight:800; color:#ef4444; margin-bottom:4px; display:flex; align-items:center; justify-content:center; gap:6px;">
              <i class="fas fa-cut"></i> Titik Ujung Kabel
            </div>
            <div style="font-size:11px; color:#64748b; margin-bottom:12px;">
              Kabel: <b>${escapeHtml(cp.originalName || 'Kabel')}</b>
            </div>
            <div style="display:flex; flex-direction:column; gap:6px;">
              <button onclick="window.gisMergeCutCable('${cp.id}')"
                style="width:100%; padding:8px 10px; background:#10b981; color:#ffffff; border:none; border-radius:8px; font-size:11px; font-weight:700; cursor:pointer; display:flex; align-items:center; justify-content:center; gap:5px; box-shadow:0 1px 3px rgba(16,185,129,0.3);">
                <i class="fas fa-link"></i> Sambung Kembali Kabel
              </button>
              <button onclick="window.gisOpenModalTambahOdp(${cp.lat}, ${cp.lng})"
                style="width:100%; padding:8px 10px; background:#2563eb; color:#ffffff; border:none; border-radius:8px; font-size:11px; font-weight:700; cursor:pointer; display:flex; align-items:center; justify-content:center; gap:5px; box-shadow:0 1px 3px rgba(37,99,235,0.3);">
                <i class="fas fa-box"></i> Pasang ODP di Titik Ini
              </button>
              <button onclick="window.gisDeleteCutPoint('${cp.id}')"
                style="width:100%; padding:6px 10px; background:#f1f5f9; color:#64748b; border:1px solid #cbd5e1; border-radius:8px; font-size:10px; font-weight:600; cursor:pointer;">
                Hapus Tanda Ujung Kabel
              </button>
            </div>
          </div>
        `, GIS_POPUP_OPTIONS);

        if (S.layers.cutPoints) cutMarker.addTo(S.layers.cutPoints);
      });
    }

    // 6. RENDER PELANGGAN (INCREMENTAL ANTI-KEDIP: TANPA HAPUS-BUAT ULANG PIN YANG SUDAH ADA)
    window.gisRenderPelangganMarkers(true);
  }

  window.gisRenderPelangganMarkers = function (forceRebuild = false) {
    if (!S.map || !S.layers.pelangganConnected || !S.layers.pelangganUnconnected) return;
    if (!S.pelangganMarkerMap) S.pelangganMarkerMap = new Map();

    if (forceRebuild) {
      S.layers.pelangganConnected.clearLayers();
      S.layers.pelangganUnconnected.clearLayers();
      if (S.layers.pelangganMati) S.layers.pelangganMati.clearLayers();
      S.pelangganMarkerMap.clear();
    }

    const currentZoom = S.map.getZoom();
    // Di zoom >= 15: tampilkan Pushpin SVG. Di zoom < 15: CircleMarker ringan (60 FPS anti macet)
    const isDetailed = currentZoom >= 15;
    const isMatchKec = (kec) => {
      if (!S.filterKecamatan || S.filterKecamatan === 'ALL') return true;
      return String(kec || '').toUpperCase().includes(S.filterKecamatan.toUpperCase());
    };

    const isMobile = window.innerWidth <= 768;
    const GIS_POPUP_OPTIONS = {
      autoPan: false,
      closeButton: true,
      offset: L.point(0, -10),
      maxWidth: isMobile ? Math.min(275, window.innerWidth - 24) : 310
    };

    // Buffer 45% di luar layar agar saat menggeser peta pin langsung siap tanpa jeda/hilang
    const bounds = S.map.getBounds().pad(0.45);

    let countConn = 0;
    let countUnconn = 0;
    let countDead = 0;

    const visibleKeys = new Set();
    const bindPelangganClick = (marker, c) => {
      marker.on('click', function (e) {
        window.__justClickedPin = true;
        setTimeout(() => { window.__justClickedPin = false; }, 350);
        if (e && e.originalEvent) {
          L.DomEvent.stopPropagation(e.originalEvent);
        }
        if (S.pendingDropcoreOdp) {
          window.gisCompleteDropcoreConnection(c, S.pendingDropcoreOdp);
          return;
        }
        if (S.activeTool === 'draw-cable' && !S.pendingDropcoreCust && !S.pendingDropcoreOdp) {
          window.gisStartConnectDropcore(c.id || c.nama);
          return;
        }
        window.gisOpenCustomerDetailModal(c);
      });
    };

    (S.data.pelanggans || []).forEach((c, idx) => {
      const isSelectedTarget = !!(S.selectedTargetCoord &&
        ((c.id && c.id === S.selectedTargetCoord.id) ||
          Math.hypot(c.lat - S.selectedTargetCoord.lat, c.lng - S.selectedTargetCoord.lng) < 0.00015));

      // Pelanggan yang sedang dicari/ditargetkan WAJIB selalu dirender (meskipun filter desa atau status berbeda)
      if (!isSelectedTarget && !isMatchKec(getCorrectKecamatan(c))) return;

      // Filter Pelanggan Tanpa ID: Jika tombol filter aktif, HANYA tampilkan pelanggan yang belum memiliki ID
      const hasNoFormalId = !c.id || c.id === '-' || String(c.id).toLowerCase().startsWith('plg_');
      if (S.filterTanpaId && !hasNoFormalId && !isSelectedTarget) return;
      const hasLine = c.hasDropcore !== false;
      const isDead = !!c.isModemDead;
      const isOnline = !!(c.modemData && c.modemData.is_active);
      if (isDead) countDead++;
      if (hasLine) countConn++; else countUnconn++;

      // Hanya render titik pelanggan di dalam batas buffer viewport (kecuali target pencarian aktif)
      if (!isSelectedTarget && !bounds.contains([c.lat, c.lng])) return;

      const key = `${c.id || ''}|${c.nama || ''}|${Number(c.lat).toFixed(6)}|${Number(c.lng).toFixed(6)}|${idx}`;
      const targetLayerName = (isDead && S.layers.pelangganMati)
        ? 'pelangganMati'
        : (hasLine ? 'pelangganConnected' : 'pelangganUnconnected');
      const modeFlag = (isDetailed || isSelectedTarget) ? 'pin' : 'dot';
      const sig = `${modeFlag}|${targetLayerName}|${isDead ? 1 : 0}|${isOnline ? 1 : 0}|${hasLine ? 1 : 0}|${isSelectedTarget ? 1 : 0}|${c.nama || ''}|${Number(c.lat).toFixed(6)}|${Number(c.lng).toFixed(6)}`;

      visibleKeys.add(key);

      // Jika marker sudah ada & status/posisi/tampilan tidak berubah, BIARKAN TETAP DI PETA (0ms, anti-kedip!)
      const existing = S.pelangganMarkerMap.get(key);
      if (existing && existing.sig === sig) {
        return;
      }

      // Hapus versi lama hanya untuk marker yang memang berubah status/zoom-nya
      if (existing) {
        const oldLayer = S.layers[existing.layerName];
        if (oldLayer && existing.marker) oldLayer.removeLayer(existing.marker);
        S.pelangganMarkerMap.delete(key);
      }

      let marker;
      if (isDetailed || isSelectedTarget) {
        let iconClass = 'marker-yellow-pin';
        if (isDead) {
          iconClass = 'marker-cust-dead';
        } else if (isOnline) {
          iconClass = hasLine ? 'marker-cust-online' : 'marker-cust-online-nodrop';
        } else {
          iconClass = hasLine ? 'marker-yellow-pin' : 'marker-yellow-pin-unconnected';
        }

        const icon = L.divIcon({
          className: 'custom-cust-icon',
          html: `<div class="${iconClass}" title="${escapeHtml(c.nama)}${isDead ? ' (MODEM MATI / PADAM)' : (isOnline ? ' (MODEM ONLINE)' : '')}"></div>`,
          iconSize: [28, 36],
          iconAnchor: [14, 35]
        });

        const labelText = isDead
          ? `🔴 ${escapeHtml(c.nama)} (MODEM MATI)`
          : (isOnline ? `🟢 ${escapeHtml(c.nama)}` : escapeHtml(c.nama));
        let labelClass = isDead
          ? 'earth-label earth-label-dead'
          : (isOnline ? 'earth-label earth-label-online' : 'earth-label');

        if (isSelectedTarget) {
          labelClass += ' earth-label-target';
        }

        marker = L.marker([c.lat, c.lng], { icon });
        if (!isSelectedTarget) {
          marker.bindTooltip(labelText, {
            permanent: false,
            direction: 'top',
            className: labelClass,
            offset: [0, -32]
          });
        }
        bindPelangganClick(marker, c);
      } else {
        // Low Zoom (<15): Circle Marker super ringan (Render 1.000 titik dalam 2ms tanpa lag)
        const radius = isDead ? 5.5 : (isOnline ? (hasLine ? 4 : 4.5) : (hasLine ? 3.5 : 4.5));
        const color = isDead ? '#991b1b' : (isOnline ? '#15803d' : (hasLine ? '#ca8a04' : '#b91c1c'));
        const fillColor = isDead ? '#ef4444' : (isOnline ? '#22c55e' : (hasLine ? '#facc15' : '#ef4444'));
        const weight = isDead ? 2 : 1;

        const tooltipText = isDead
          ? `🔴 ${escapeHtml(c.nama)} (MODEM MATI)`
          : (isOnline ? `🟢 ${escapeHtml(c.nama)}` : escapeHtml(c.nama));
        const tooltipClass = isDead
          ? 'earth-label earth-label-dead'
          : (isOnline ? 'earth-label earth-label-online' : 'earth-label');

        marker = L.circleMarker([c.lat, c.lng], {
          radius: radius,
          color: color,
          fillColor: fillColor,
          fillOpacity: isDead ? 1 : 0.9,
          weight: weight
        });
        if (!isSelectedTarget) {
          marker.bindTooltip(tooltipText, {
            permanent: false,
            direction: 'top',
            className: tooltipClass
          });
        }
        bindPelangganClick(marker, c);
      }

      const targetLayer = S.layers[targetLayerName];
      if (targetLayer) {
        marker.addTo(targetLayer);
        S.pelangganMarkerMap.set(key, { marker, layerName: targetLayerName, sig });
      }
    });

    // Bersihkan hanya marker yang sudah keluar dari viewport / terfilter / terhapus
    for (const [key, entry] of S.pelangganMarkerMap.entries()) {
      if (!visibleKeys.has(key)) {
        const layer = S.layers[entry.layerName];
        if (layer && entry.marker) layer.removeLayer(entry.marker);
        S.pelangganMarkerMap.delete(key);
      }
    }

    // 7. RENDER INFRASTRUKTUR LAINNYA HANYA JIKA LAYER DIAKTIFKAN OLEH USER (Super Ringan di HP)
    if (S.data.lainnya && S.layers.lainnya && S.map.hasLayer(S.layers.lainnya)) {
      if (forceRebuild || S.layers.lainnya.getLayers().length === 0) {
        S.layers.lainnya.clearLayers();
        S.data.lainnya.forEach(item => {
          if (!isMatchKec(getCorrectKecamatan(item))) return;
          const icon = L.divIcon({
            className: 'custom-lainnya-icon',
            html: `<div style="width:10px; height:10px; background:#64748b; border:1.5px solid #ffffff; border-radius:2px; box-shadow:0 1px 3px rgba(0,0,0,0.5);" title="${escapeHtml(item.nama)}"></div>`,
            iconSize: [10, 10],
            iconAnchor: [5, 5]
          });

          L.marker([item.lat, item.lng], { icon })
            .bindTooltip(`${escapeHtml(item.nama)} (${escapeHtml(item.type || 'Lainnya')})`, {
              permanent: false,
              direction: 'top',
              className: 'earth-label'
            })
            .bindPopup(`
              <div style="font-family:'Segoe UI',Inter,sans-serif; width:100%; max-width:260px; background:#ffffff; color:#1e293b; box-sizing:border-box;">
                <div style="background:#f8fafc; border-bottom:1.5px solid #e2e8f0; padding:12px 14px 10px;">
                  <div style="display:flex; align-items:center; justify-content:space-between; margin-bottom:4px;">
                    <span style="background:#f1f5f9; color:#475569; font-size:9.5px; font-weight:800; padding:2px 8px; border-radius:12px; border:1px solid #cbd5e1;">
                      📍 INFRASTRUKTUR
                    </span>
                    <span style="color:#64748b; font-size:9.5px; font-weight:700;">MAHAWIRA</span>
                  </div>
                  <div style="font-weight:900; font-size:14px; color:#0f172a; line-height:1.25; word-break:break-word;">
                    ${escapeHtml(item.nama)}
                  </div>
                </div>
                <div style="padding:10px 14px 12px;">
                  <div style="background:#f8fafc; border:1px solid #e2e8f0; border-radius:8px; padding:6px 10px; margin-bottom:8px; font-size:11px;">
                    <span style="color:#64748b;">Tipe:</span> <b style="color:#1e293b;">${escapeHtml(item.type || 'Infrastruktur')}</b>
                  </div>
                  <div style="background:#f8fafc; border:1px solid #e2e8f0; border-radius:8px; padding:6px 10px; font-size:11px; display:flex; justify-content:space-between;">
                    <span style="color:#64748b;"><i class="fas fa-globe"></i> GPS:</span>
                    <span style="font-family:'Consolas',monospace; color:#0284c7; font-weight:700;">${item.lat.toFixed(6)}, ${item.lng.toFixed(6)}</span>
                  </div>
                </div>
              </div>
            `, GIS_POPUP_OPTIONS)
            .addTo(S.layers.lainnya);
        });
      }
    }

    updateStatsBadge(countConn, countUnconn, countDead);
  };
  function updateStatsBadge(conn, unconn, deadCount) {
    const el = document.getElementById('gisStatsBadge');
    if (!el || !S.data) return;
    const allPel = S.data.pelanggans || [];
    const connNum = (typeof conn === 'number' && !isNaN(conn)) ? conn : allPel.filter(p => p.hasDropcore !== false).length;
    const unconnNum = (typeof unconn === 'number' && !isNaN(unconn)) ? unconn : allPel.filter(p => p.hasDropcore === false).length;
    const deadNum = (typeof deadCount === 'number' && !isNaN(deadCount)) ? deadCount : allPel.filter(p => !!p.isModemDead).length;
    const noIdCount = allPel.filter(p => !p.id || p.id === '-' || String(p.id).toLowerCase().startsWith('plg_')).length;
    const lainnyaCount = (S.data.lainnya || []).length;

    const noIdBadge = document.getElementById('gisCountTanpaId');
    if (noIdBadge) noIdBadge.innerText = noIdCount;

    el.innerHTML = `
      <span>📦 <b>${(S.data.odps || []).length}</b> ODP</span>
      <span>🏢 <b>${(S.data.odcs || []).length}</b> ODC</span>
      <span>👤 <b>${connNum}</b> Terhubung</span>
      <span style="color:#dc2626;">⚠️ <b>${unconnNum}</b> Tanpa Dropcore</span>
      ${noIdCount > 0 ? `<span onclick="window.gisToggleFilterTanpaId()" style="cursor:pointer; color:#b45309; font-weight:800; background:#fef3c7; padding:2px 8px; border-radius:12px; border:1px solid #fde68a;" title="Klik untuk filter dan HANYA tampilkan ${noIdCount} pelanggan tanpa ID">❓ <b>${noIdCount}</b> Tanpa ID</span>` : ''}
      ${deadNum > 0 ? `<span style="color:#dc2626; font-weight:800; background:#fee2e2; padding:2px 8px; border-radius:12px; border:1px solid #fecaca;">🔴 <b>${deadNum}</b> Modem Mati</span>` : ''}
      ${lainnyaCount > 0 ? `<span style="color:#64748b;">📍 <b>${lainnyaCount}</b> Lainnya</span>` : ''}
    `;
  }

  // ============================================================================
  // 5. POPUP TEMPLATES - TEMA BERSIH / TERANG (NO BACKGROUND HITAM)
  // ============================================================================

  // Popup Kabel dengan Fitur HAPUS KABEL
  function buildCablePopupHtml(line, type, colorHex) {
    const admin = isAdmin();
    let totalLenM = 0;
    for (let i = 0; i < line.coords.length - 1; i++) {
      totalLenM += calcDistM(line.coords[i][0], line.coords[i][1], line.coords[i + 1][0], line.coords[i + 1][1]);
    }

    const typeNames = { feeder: 'Jalur Feeder (Biru)', distribusi: 'Jalur Distribusi (Merah)', dropcore: 'Jalur Drop Core (Kuning)' };
    const matchedUpload = !line.sourceFileName && line.sourceFileId
      ? (S.data.uploadedFiles || []).find(f => f.id === line.sourceFileId)
      : null;
    const sourceFileLabel = line.sourceFileName || (matchedUpload && matchedUpload.name) || '';
    const safeFileQuery = sourceFileLabel.replace(/\\/g, '\\\\').replace(/'/g, "\\'");

    return `
      <div style="font-family:'Segoe UI',Inter,sans-serif; width:100%; max-width:275px; background:#ffffff; color:#1e293b; box-sizing:border-box;">
        <!-- Cable Header -->
        <div style="background:#f8fafc; border-bottom:1.5px solid #e2e8f0; padding:12px 14px 10px;">
          <div style="display:flex; align-items:center; justify-content:space-between; margin-bottom:6px;">
            <span style="display:inline-flex; align-items:center; gap:5px; background:#ffffff; color:${colorHex}; font-size:10px; font-weight:800; padding:3px 9px; border-radius:20px; border:1.5px solid ${colorHex}; box-shadow:0 1px 2px rgba(0,0,0,0.05);">
              <span style="width:7px; height:7px; border-radius:50%; background:${colorHex};"></span>
              ${typeNames[type] || 'JALUR KABEL'}
            </span>
            <span style="color:#64748b; font-size:9.5px; font-weight:700;">NOC MAHAWIRA</span>
          </div>

          <div style="font-size:14px; font-weight:900; color:#0f172a; line-height:1.25; word-break:break-word;">
            ${escapeHtml(line.name)}
          </div>
        </div>

        <!-- Body -->
        <div style="padding:10px 14px 12px;">
          <div style="background:#f8fafc; border:1px solid #e2e8f0; border-radius:10px; padding:8px 10px; margin-bottom:10px;">
            <div style="display:flex; justify-content:space-between; margin-bottom:4px; font-size:11px;">
              <span style="color:#64748b; font-weight:600;"><i class="fas fa-ruler-horizontal"></i> Panjang Kabel:</span>
              <b style="color:#0f172a; font-size:12px;">${Math.round(totalLenM)} meter</b>
            </div>
            <div style="display:flex; justify-content:space-between; margin-bottom:4px; font-size:11px;">
              <span style="color:#64748b; font-weight:600;"><i class="fas fa-code-branch"></i> Jumlah Titik:</span>
              <b style="color:#0f172a; font-size:12px;">${line.coords.length} titik</b>
            </div>
            <div style="border-top:1px dashed #cbd5e1; margin-top:6px; padding-top:6px; font-size:11px;">
              <div style="color:#64748b; font-weight:600; margin-bottom:2px;"><i class="fas fa-file-code"></i> File KML / KMZ:</div>
              <div style="display:flex; align-items:center; justify-content:space-between; gap:6px;">
                <b style="color:${sourceFileLabel ? '#0369a1' : '#64748b'}; font-size:11.5px; word-break:break-word;">
                  ${sourceFileLabel ? '📄 ' + escapeHtml(sourceFileLabel) : 'Data Peta Utama / Manual'}
                </b>
                ${sourceFileLabel ? `
                  <button type="button" onclick="window.gisOpenKmlManagerModal('${safeFileQuery}')"
                    style="flex-shrink:0; background:#e0f2fe; color:#0369a1; border:1px solid #7dd3fc; border-radius:6px; padding:3px 7px; font-size:10px; font-weight:800; cursor:pointer;"
                    title="Cari file ini di daftar File KML/KMZ">
                    🔍 Cari
                  </button>
                ` : ''}
              </div>
            </div>
          </div>

          ${admin ? `
            <div style="display:flex; flex-direction:column; gap:6px; width:100%;">
              <div style="display:flex; gap:6px; width:100%;">
                <button onclick="window.gisStartEditCablePoints('${escapeHtml(line.id)}', '${type}')"
                  style="flex:1.4; padding:8px 10px; background:linear-gradient(135deg, #eff6ff 0%, #dbeafe 100%); color:#1d4ed8; border:1.5px solid #93c5fd; border-radius:8px; font-size:11px; font-weight:800; cursor:pointer; display:flex; align-items:center; justify-content:center; gap:5px; box-shadow:0 2px 4px rgba(37,99,235,0.12);"
                  title="Tarik ujung kabel atau titik tikungan langsung di peta">
                  <i class="fas fa-arrows-alt"></i> Geser Ujung / Titik
                </button>
                <button onclick="window.gisPromptCutCable('${escapeHtml(line.id)}', '${type}')"
                  style="flex:1.2; padding:8px 10px; background:#fff1f2; color:#e11d48; border:1.5px solid #fecdd3; border-radius:8px; font-size:11px; font-weight:800; cursor:pointer; display:flex; align-items:center; justify-content:center; gap:5px;"
                  title="Potong kabel di titik tertentu tanpa menghilangkannya">
                  <i class="fas fa-cut"></i> Potong Kabel
                </button>
              </div>
              <div style="display:flex; gap:6px; width:100%;">
                <button onclick="window.gisEditCableMeta('${escapeHtml(line.id)}', '${type}')"
                  style="flex:1; padding:8px 10px; background:#f8fafc; color:#334155; border:1.5px solid #cbd5e1; border-radius:8px; font-size:11px; font-weight:700; cursor:pointer; display:flex; align-items:center; justify-content:center; gap:4px;"
                  title="Ganti Nama / Jenis Kabel">
                  <i class="fas fa-pen"></i> Edit Info
                </button>
                <button onclick="window.gisDeleteCable('${escapeHtml(line.id)}', '${type}')"
                  style="padding:8px 14px; background:#fee2e2; color:#dc2626; border:1.5px solid #fecaca; border-radius:8px; font-size:11px; font-weight:800; cursor:pointer; display:flex; align-items:center; justify-content:center; gap:4px;"
                  title="Hapus Jalur Kabel">
                  <i class="fas fa-trash-alt"></i> Hapus
                </button>
              </div>
            </div>
          ` : `
            <div style="font-size:10px; color:#94a3b8; font-style:italic; text-align:center;">Mode Teknisi: Hanya Lihat</div>
          `}
        </div>
      </div>
    `;
  }

  // Popup Pelanggan - TEMA BERSIH PUTIH / LIGHT (TIDAK ADA BACKGROUND GELAP/HITAM)
  function buildCustomerPopupHtml(c) {
    const admin = isAdmin();
    const isConn = c.hasDropcore !== false;

    // AMBIL ID RESMI DARI COMMENT PPPOE MIKROTIK atau User PPPoE atau Pin
    const commId = c.modemData?.customer_id || (c.modemData?.raw_comment ? (function (r) {
      const parts = String(r).split(/[\x7c,]/);
      for (const p of parts) {
        const s = p.trim();
        if (/\/RTL\//i.test(s) || /^[0-9a-zA-Z\-_]{1,10}\/[a-z0-9\-\/]+$/i.test(s) || /^cl\d{3,5}$/i.test(s)) return s;
      }
      const m = String(r).match(/\b([0-9a-zA-Z\-_]{1,10}\/RTL\/[0-9a-zA-Z\-_\/]+)\b/i) || String(r).match(/\b([0-9a-zA-Z\-_]{1,10}\/[0-9a-zA-Z\-_\/]{3,})\b/i);
      return m ? m[1].trim() : '';
    })(c.modemData.raw_comment) : '');

    const rawRealId = (c.id && !c.id.startsWith('plg_') && c.id !== '-')
      ? c.id
      : (commId || (c.modemData?.pppoe_user && !c.modemData.pppoe_user.startsWith('plg') ? c.modemData.pppoe_user : null));
    const realId = rawRealId ? String(rawRealId).trim().toUpperCase() : null;

    const hasModemData = !!(c.modemData && (c.modemData.is_active || c.modemData.ip_address || c.modemData.last_logged_out || c.modemData.mac_address || c.modemData.brand || c.modemData.router_name));
    let mBrand = '-';
    let mModel = '-';
    let mSerial = '-';
    let isTendaOrHtb = false;

    if (hasModemData) {
      const mData = c.modemData;
      const rawBrand = (mData.brand || '').trim();
      const rawModel = (mData.model || mData.optical?.model || '').trim();
      const rawSerial = (mData.serial || mData.optical?.serial || '').trim();
      const rawMac = (mData.mac_address || '').replace(/[^A-Fa-f0-9]/g, '').toUpperCase();
      isTendaOrHtb = mData.isHtb || (!mData.isOlt && (rawBrand.toLowerCase().includes('tenda') || rawBrand.toLowerCase().includes('totolink') || rawBrand.toLowerCase().includes('tp-link') || rawBrand.toLowerCase().includes('mercusys') || rawBrand.toLowerCase().includes('router') || rawModel.toLowerCase().includes('router') || rawModel.toLowerCase().includes('ap')));

      if (isTendaOrHtb || rawBrand.toLowerCase().includes('tenda')) {
        mBrand = rawBrand || 'Tenda';
        mModel = (rawModel && !rawModel.includes('F670') && !rawModel.includes('ONT')) ? rawModel : 'Router WiFi (HTB)';
        // Router WiFi / Tenda TIDAK PERNAH pakai SN GPON ZTEG!
        if (rawSerial && rawSerial !== '-' && !rawSerial.toUpperCase().startsWith('ZTEG')) {
          mSerial = rawSerial;
        } else if (rawMac && rawMac.length === 12 && /^[0-9A-F]{12}$/.test(rawMac)) {
          mSerial = mData.mac_address;
        } else {
          mSerial = '-';
        }
      } else if (rawBrand.toLowerCase().includes('huawei')) {
        mBrand = 'Huawei';
        mModel = rawModel || 'HG8245H';
        if (rawSerial && rawSerial !== '-' && rawSerial.toUpperCase().startsWith('HWTC')) {
          mSerial = rawSerial;
        } else {
          mSerial = '-';
        }
      } else if (rawBrand.toLowerCase().includes('fiberhome')) {
        mBrand = 'Fiberhome';
        mModel = rawModel || 'AN5506';
        if (rawSerial && rawSerial !== '-' && rawSerial.toUpperCase().startsWith('FHTT')) {
          mSerial = rawSerial;
        } else {
          mSerial = '-';
        }
      } else {
        // ONT GPON (Ambil brand dan model riil, jangan berasumsi ZTE F670L jika belum dicek)
        mBrand = rawBrand || '-';
        mModel = (rawModel && rawModel !== '-' && rawModel !== 'Perangkat Pelanggan' && rawModel !== 'GPON ONT') ? rawModel : '-';
        if (rawSerial && rawSerial !== '-' && rawSerial !== mData.pppoe_user && !rawSerial.includes('Belum')) {
          mSerial = rawSerial;
        } else {
          mSerial = '-';
        }
      }
    }

    return `
      <div style="font-family:'Segoe UI',Inter,sans-serif; width:100%; max-width:100%; background:#ffffff; color:#1e293b; box-sizing:border-box;">
        <!-- Header -->
        <div style="background:linear-gradient(135deg, #eff6ff 0%, #f0fdf4 100%); border-bottom:1.5px solid #e2e8f0; padding:8px 12px 6px; position:relative;">
          <div style="display:flex; align-items:center; gap:6px; margin-bottom:4px; padding-right:24px; flex-wrap:wrap;">
            <span style="background:#dbeafe; color:#1d4ed8; font-size:9.5px; font-weight:800; padding:2px 8px; border-radius:12px; user-select:none;">
              📍 PELANGGAN FTTH
            </span>
            ${c.modemData && c.modemData.pppoe_user && String(c.modemData.pppoe_user).trim().toUpperCase() !== realId ? `
              <span style="background:#f1f5f9; color:#475569; font-family:'Consolas',monospace; font-size:9.5px; font-weight:700; padding:1px 5px; border-radius:4px; border:1px solid #cbd5e1;" title="Username PPPoE MikroTik">
                User: ${escapeHtml(String(c.modemData.pppoe_user).toUpperCase())}
              </span>
            ` : ''}
          </div>
          <div style="font-size:13.5px; font-weight:900; color:#0f172a; line-height:1.2; text-transform:uppercase; word-break:break-word; padding-right:24px; margin-bottom:5px;">
            ${escapeHtml((c.nama || '').replace(/&[a-z0-9#]+;/gi, "'"))}
          </div>
          <div style="display:flex; align-items:center; justify-content:space-between; gap:6px; background:#ffffff; border:1px solid #bfdbfe; border-radius:6px; padding:4px 8px;">
            <span style="font-size:9.5px; font-weight:800; color:#64748b; text-transform:uppercase; user-select:none; white-space:nowrap;">ID Pelanggan</span>
            ${realId ? `
              <div style="display:flex; align-items:center; gap:5px; min-width:0;">
                <span style="color:#1d4ed8; font-family:'Consolas',monospace; font-size:11px; font-weight:800; letter-spacing:0.2px; user-select:all; word-break:break-all;" title="Klik/blok untuk salin ID Pelanggan">${escapeHtml(realId)}</span>
                <button type="button" onclick="window.gisCopyCoord('${escapeJsAttr(realId)}')" title="Salin ID Pelanggan"
                  style="flex-shrink:0; background:#eff6ff; color:#1d4ed8; border:1px solid #bfdbfe; border-radius:4px; padding:1px 5px; font-size:9.5px; font-weight:800; cursor:pointer; user-select:none;">Copy</button>
              </div>
            ` : `
              <span style="background:#fef3c7; color:#b45309; font-family:'Consolas',monospace; font-size:9.5px; font-weight:800; padding:1px 6px; border-radius:4px; border:1px solid #fde68a; user-select:none;">ID BELUM TERISI</span>
            `}
          </div>
        </div>

        <!-- NOTIFIKASI STATUS KONEKSI MODEM (CEK MODEM MIKROTIK) -->
        ${(c.isModemDead || (c.modemData && !c.modemData.is_active)) ? `
          <div style="background:linear-gradient(135deg, #fef2f2 0%, #fee2e2 100%); border-bottom:1.5px solid #fca5a5; border-left:4px solid #dc2626; padding:7px 12px; display:flex; align-items:center; gap:8px;">
            <span style="font-size:18px; line-height:1; flex-shrink:0;">🔴</span>
            <div style="min-width:0; flex:1;">
              <div style="font-size:11px; font-weight:900; color:#991b1b; text-transform:uppercase; letter-spacing:0.3px;">KONEKSI MODEM: MATI (OFFLINE)</div>
              <div style="font-size:10px; color:#7f1d1d; font-weight:700; margin-top:2px;">
                Terputus: <b>${escapeHtml((c.modemData && (c.modemData.last_logged_out || c.modemData.last_reason_raw)) || 'Hari ini')}</b> ${c.modemData && c.modemData.router_name && c.modemData.router_name !== '-' ? `(${escapeHtml(c.modemData.router_name)})` : ''}
              </div>
            </div>
          </div>
        ` : (c.modemData && c.modemData.is_active) ? `
          <div style="background:linear-gradient(135deg, #f0fdf4 0%, #dcfce7 100%); border-bottom:1.5px solid #86efac; border-left:4px solid #16a34a; padding:7px 12px; display:flex; align-items:center; justify-content:space-between; gap:8px;">
            <div style="display:flex; align-items:center; gap:8px; min-width:0; flex:1;">
              <span style="font-size:18px; line-height:1; flex-shrink:0;">🟢</span>
              <div style="min-width:0;">
                <div style="font-size:11px; font-weight:900; color:#15803d; text-transform:uppercase; letter-spacing:0.3px;">KONEKSI MODEM: HIDUP (ONLINE)</div>
                <div style="font-size:10px; color:#166534; font-weight:700; margin-top:2px;">
                  Uptime: <b>${escapeHtml(c.modemData.uptime || '-')}</b> ${c.modemData.router_name && c.modemData.router_name !== '-' ? `(${escapeHtml(c.modemData.router_name)})` : ''}
                </div>
              </div>
            </div>
            <div style="text-align:right; flex-shrink:0;">
              <span style="background:#ffffff; color:#166534; font-family:'Consolas',monospace; font-size:10px; font-weight:800; padding:2px 6px; border-radius:5px; border:1px solid #86efac;">
                ${escapeHtml(c.modemData.ip_address || '-')}
              </span>
            </div>
          </div>
        ` : `
          <div style="background:#f8fafc; border-bottom:1.5px solid #e2e8f0; border-left:4px solid #94a3b8; padding:6px 12px; display:flex; align-items:center; gap:8px;">
            <span style="font-size:15px; flex-shrink:0;">⚪</span>
            <div style="min-width:0; flex:1;">
              <div style="font-size:10.5px; font-weight:800; color:#475569;">STATUS MODEM: BELUM TERHUBUNG MIKROTIK</div>
              <div style="font-size:9px; color:#64748b;">Data modem belum tersinkronisasi dari router</div>
            </div>
          </div>
        `}

        <!-- Body Info -->
        <div style="padding:8px 12px;">
          <!-- ODP & Jalur Dropcore -->
          <div style="display:flex; gap:6px; margin-bottom:6px;">
            <div style="flex:1; background:#fff1f2; border:1px solid #fecaca; border-radius:8px; padding:5px 8px; min-width:0;">
              <div style="font-size:8.5px; color:#991b1b; font-weight:800; text-transform:uppercase;">ODP TERHUBUNG</div>
              <div style="font-size:11px; color:#b91c1c; font-weight:900; white-space:nowrap; overflow:hidden; text-overflow:ellipsis;">📦 ${escapeHtml(c.odp || '-')}</div>
            </div>
            <div style="flex:1; background:#f8fafc; border:1px solid #e2e8f0; border-radius:8px; padding:5px 8px; min-width:0;">
              <div style="font-size:8.5px; color:#64748b; font-weight:800; text-transform:uppercase;">JALUR DROPCORE</div>
              <div style="font-size:11px; color:${isConn ? '#16a34a' : '#dc2626'}; font-weight:900;">
                ${isConn ? '🟢 Terkoneksi' : '🔴 Belum Ada'}
              </div>
            </div>
          </div>

          <!-- Desa & Koordinat GPS -->
          <div style="background:#f8fafc; border:1px solid #e2e8f0; border-radius:8px; padding:5px 8px; margin-bottom:8px; font-size:10.5px;">
            <div style="display:flex; justify-content:space-between; margin-bottom:2px;">
              <span style="color:#64748b; font-weight:600;"><i class="fas fa-landmark" style="color:#3b82f6;"></i> Desa:</span>
              <span style="color:#0f172a; font-weight:700;">${escapeHtml(getCorrectKecamatan(c))}</span>
            </div>
            <div style="display:flex; justify-content:space-between;">
              <span style="color:#64748b; font-weight:600;"><i class="fas fa-globe" style="color:#06b6d4;"></i> GPS:</span>
              <span style="font-family:'Consolas',monospace; color:#0284c7; font-weight:800; font-size:10px;">${c.lat.toFixed(6)}, ${c.lng.toFixed(6)}</span>
            </div>
          </div>

          <!-- Actions -->
          <div style="display:flex; gap:6px; flex-wrap:wrap;">
            <button onclick="window.gisNavigasiGoogleMaps(${c.lat}, ${c.lng})"
              style="flex:1 1 100%; padding:7px 10px; background:linear-gradient(135deg, #10b981 0%, #059669 100%); color:#ffffff; border:none; border-radius:8px; font-size:11px; font-weight:800; cursor:pointer; display:flex; align-items:center; justify-content:center; gap:6px; box-shadow:0 2px 4px rgba(16,185,129,0.25);">
              <i class="fas fa-location-arrow"></i> Buka Rute Google Maps
            </button>
            ${admin ? `
              <button onclick="window.gisEditPelanggan('${escapeJsAttr(c.id || c.nama)}', ${c.lat}, ${c.lng})"
                style="flex:1; padding:5px 6px; background:#f1f5f9; color:#1e293b; border:1.5px solid #cbd5e1; border-radius:6px; font-size:10px; font-weight:700; cursor:pointer; display:flex; align-items:center; justify-content:center; gap:3px;"
                title="Edit Data Pelanggan">
                <i class="fas fa-edit" style="color:#2563eb;"></i> Edit
              </button>
              <button onclick="window.gisStartConnectDropcore('${escapeJsAttr(c.id || c.nama)}', ${c.lat}, ${c.lng})"
                style="flex:1.2; padding:5px 6px; background:linear-gradient(135deg, #fef08a 0%, #facc15 100%); color:#854d0e; border:1.5px solid #eab308; border-radius:6px; font-size:10px; font-weight:800; cursor:pointer; display:flex; align-items:center; justify-content:center; gap:3px;"
                title="Tarik Dropcore">
                <i class="fas fa-bolt" style="color:#ca8a04;"></i> Dropcore
              </button>
              <button onclick="window.gisDeletePelanggan('${escapeJsAttr(c.id || c.nama)}', ${c.lat}, ${c.lng})"
                style="padding:5px 8px; background:#fee2e2; color:#dc2626; border:1.5px solid #fecaca; border-radius:6px; font-size:10px; font-weight:700; cursor:pointer;"
                title="Hapus Pelanggan">
                <i class="fas fa-trash-alt"></i>
              </button>
            ` : ''}
          </div>
        </div>
      </div>
    `;
  }

  // Popup ODP - TEMA BERSIH PUTIH / LIGHT
  function buildOdpPopupHtml(odp) {
    const admin = isAdmin();
    const cleanOdpName = (odp.name || '').trim();
    const norm = (str) => (str || '').replace(/[^a-z0-9]/gi, '').toLowerCase();
    const odpNorm = norm(cleanOdpName);

    // 1. Cari pelanggan yang terikat ke ODP ini berdasarkan field odp
    const connectedCusts = S.data.pelanggans.filter(p => {
      if (!p) return false;
      const pOdp = (p.odp || '').trim();
      if (!pOdp || pOdp === '-') return false;
      const pNorm = norm(pOdp);
      return pNorm === odpNorm ||
        (pOdp.length >= 3 && cleanOdpName.toUpperCase().includes(pOdp.toUpperCase())) ||
        (cleanOdpName.length >= 3 && pOdp.toUpperCase().includes(cleanOdpName.toUpperCase()));
    });

    // 2. Cross-check melalui kabel dropcore yang terhubung ke ODP ini
    if (Array.isArray(S.data.dropLines)) {
      S.data.dropLines.forEach(l => {
        if (!l || !l.coords || l.coords.length < 2) return;
        const lineName = (l.name || '').toUpperCase();
        const matchesOdpName = lineName.includes(cleanOdpName.toUpperCase());
        const lastPt = l.coords[l.coords.length - 1];
        const isNearOdp = Math.abs(lastPt[0] - odp.lat) < 0.0002 && Math.abs(lastPt[1] - odp.lng) < 0.0002;
        if (matchesOdpName || isNearOdp) {
          const cust = S.data.pelanggans.find(c => {
            if (!c) return false;
            if (lineName.startsWith(c.nama.toUpperCase())) return true;
            const firstPt = l.coords[0];
            return Math.abs(firstPt[0] - c.lat) < 0.0002 && Math.abs(firstPt[1] - c.lng) < 0.0002;
          });
          if (cust && !connectedCusts.includes(cust)) {
            connectedCusts.push(cust);
          }
        }
      });
    }

    // Urutkan pelanggan: Padam/Mati di posisi atas, lalu Online, lalu Standby
    connectedCusts.sort((a, b) => {
      const aDead = a.isModemDead ? 1 : 0;
      const bDead = b.isModemDead ? 1 : 0;
      if (aDead !== bDead) return bDead - aDead;
      const aOn = (a.modemData && a.modemData.is_active) ? 1 : 0;
      const bOn = (b.modemData && b.modemData.is_active) ? 1 : 0;
      if (aOn !== bOn) return bOn - aOn;
      return (a.nama || '').localeCompare(b.nama || '');
    });

    return `
      <div style="font-family:'Segoe UI',Inter,sans-serif; width:100%; max-width:100%; background:#ffffff; color:#1e293b; box-sizing:border-box;">
        <!-- ODP Header -->
        <div style="background:linear-gradient(135deg, #fff1f2 0%, #fef2f2 100%); border-bottom:1.5px solid #fecaca; padding:12px 14px 10px;">
          <div style="display:flex; align-items:center; justify-content:space-between; margin-bottom:6px;">
            <span style="display:inline-flex; align-items:center; gap:4px; background:#fee2e2; color:#dc2626; font-size:10px; font-weight:800; padding:3px 9px; border-radius:20px; box-shadow:0 1px 2px rgba(220,38,38,0.1);">
              <i class="fas fa-box" style="font-size:9.5px;"></i> ODP FIBER
            </span>
            <span style="font-size:10.5px; font-weight:800; color:#dc2626; background:#fff; padding:2px 8px; border-radius:10px; border:1px solid #fecaca;">
              ${connectedCusts.length} Pelanggan
            </span>
          </div>

          <div style="font-size:16px; font-weight:900; color:#0f172a; line-height:1.25; text-transform:uppercase; letter-spacing:-0.2px; word-break:break-word;">
            ${escapeHtml(odp.name)}
          </div>

          <div style="color:#64748b; font-size:11px; margin-top:4px;">
            Desa: <b style="color:#0f172a;">${escapeHtml(getCorrectKecamatan(odp))}</b>
          </div>
        </div>

        <!-- Body Info -->
        <div style="padding:10px 14px 12px;">
          <!-- Port Usage Card -->
          <div style="background:linear-gradient(135deg, #f8fafc 0%, #f1f5f9 100%); border:1px solid #e2e8f0; border-radius:10px; padding:8px 12px; margin-bottom:10px; display:flex; justify-content:space-between; align-items:center;">
            <div>
              <div style="font-size:9px; color:#64748b; font-weight:800; text-transform:uppercase; letter-spacing:0.5px;">TOTAL PORT TERPAKAI</div>
              <div style="font-size:18px; font-weight:900; color:#0f172a;">
                ${connectedCusts.length} <span style="font-size:11px; color:#64748b; font-weight:600;">Port Terisi</span>
              </div>
            </div>
            <div style="background:#fee2e2; color:#dc2626; width:34px; height:34px; border-radius:10px; display:flex; align-items:center; justify-content:center; font-size:16px; box-shadow:0 2px 5px rgba(220,38,38,0.15);">
              ⚡
            </div>
          </div>

          <!-- DAFTAR NAMA PELANGGAN TERHUBUNG -->
          <div style="margin-bottom:10px;">
            <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:5px;">
              <span style="font-size:11px; font-weight:800; color:#334155; text-transform:uppercase; letter-spacing:0.3px; display:flex; align-items:center; gap:5px;">
                <i class="fas fa-users" style="color:#0284c7;"></i> Daftar Pelanggan (${connectedCusts.length})
              </span>
              <span style="font-size:9.5px; color:#64748b;">(Klik nama untuk ke lokasi)</span>
            </div>

            <div style="max-height:200px; overflow-y:auto; border:1px solid #e2e8f0; border-radius:8px; background:#f8fafc; padding:5px;">
              ${connectedCusts.length === 0 ? `
                <div style="padding:16px; text-align:center; color:#94a3b8; font-size:11.5px; font-style:italic;">
                  <i class="fas fa-inbox" style="font-size:22px; display:block; margin-bottom:4px; opacity:0.5;"></i>
                  Belum ada pelanggan terhubung ke ODP ini (Port Kosong)
                </div>
              ` : connectedCusts.map((c, idx) => {
      const isDead = !!c.isModemDead;
      const isOnline = !!(c.modemData && c.modemData.is_active);
      let badgeColor = '#ca8a04';
      let badgeBg = '#fef9c3';
      let statusLabel = 'Standby';
      let dotIcon = '🟡';
      if (isDead) {
        badgeColor = '#dc2626';
        badgeBg = '#fee2e2';
        statusLabel = 'Mati / Offline';
        dotIcon = '🔴';
      } else if (isOnline) {
        badgeColor = '#16a34a';
        badgeBg = '#dcfce7';
        statusLabel = 'Online';
        dotIcon = '🟢';
      }

      const dist = (typeof c.lat === 'number' && typeof c.lng === 'number' && typeof odp.lat === 'number' && typeof odp.lng === 'number')
        ? Math.round(calcDistM(c.lat, c.lng, odp.lat, odp.lng))
        : null;

      const custKey = c.id || c.nama;
      const ipStr = (c.modemData && c.modemData.ip_address) ? c.modemData.ip_address : '';

      return `
                  <div onclick="window.gisClickCustomerFromOdp('${escapeJsAttr(custKey)}')"
                    style="display:flex; align-items:center; justify-content:space-between; padding:7px 9px; margin-bottom:4px; background:#ffffff; border:1px solid #e2e8f0; border-radius:6px; cursor:pointer; transition:all 0.15s ease;"
                    onmouseover="this.style.borderColor='#38bdf8'; this.style.background='#f0f9ff';"
                    onmouseout="this.style.borderColor='#e2e8f0'; this.style.background='#ffffff';"
                    title="Klik untuk membuka detail pelanggan & lokasi ${escapeHtml(c.nama)}">
                    <div style="display:flex; align-items:center; gap:7px; min-width:0; flex:1;">
                      <span style="font-size:11px; font-weight:800; color:#64748b; width:16px; flex-shrink:0;">${idx + 1}.</span>
                      <div style="min-width:0; flex:1;">
                        <div style="font-size:12px; font-weight:800; color:#0f172a; white-space:nowrap; overflow:hidden; text-overflow:ellipsis;">
                          ${escapeHtml(c.nama)}
                        </div>
                        <div style="font-size:10px; color:#64748b; display:flex; align-items:center; gap:6px; margin-top:1px;">
                          ${c.id ? `<span style="font-family:monospace; background:#f1f5f9; padding:0 3px; border-radius:3px;">${escapeHtml(c.id)}</span>` : ''}
                          ${ipStr ? `<span style="font-family:monospace; color:#2563eb;">${escapeHtml(ipStr)}</span>` : ''}
                          ${dist !== null ? `<span style="color:#0284c7; font-weight:700;"><i class="fas fa-arrows-alt-h" style="font-size:9px;"></i> ${dist}m</span>` : ''}
                        </div>
                      </div>
                    </div>
                    <div style="display:flex; align-items:center; gap:5px; flex-shrink:0; margin-left:6px;">
                      <span style="font-size:9.5px; font-weight:800; color:${badgeColor}; background:${badgeBg}; padding:2px 7px; border-radius:12px; display:inline-flex; align-items:center; gap:3px;">
                        ${dotIcon} ${statusLabel}
                      </span>
                      <i class="fas fa-chevron-right" style="font-size:9px; color:#cbd5e1;"></i>
                    </div>
                  </div>
                `;
    }).join('')}
            </div>
          </div>

          <!-- Coordinate Chip -->
          <div style="background:#f8fafc; border:1px solid #e2e8f0; border-radius:8px; padding:6px 10px; margin-bottom:10px; font-size:11px; display:flex; justify-content:space-between; align-items:center;">
            <span style="color:#64748b; font-weight:600;"><i class="fas fa-globe" style="color:#0284c7;"></i> Koordinat GPS:</span>
            <span style="font-family:'Consolas',monospace; color:#0284c7; font-weight:800; font-size:10.5px;">${odp.lat.toFixed(6)}, ${odp.lng.toFixed(6)}</span>
          </div>

          <!-- Actions -->
          <div style="display:flex; gap:6px; flex-wrap:wrap;">
            <button onclick="window.gisNavigasiGoogleMaps(${odp.lat}, ${odp.lng})"
              style="flex:1 1 100%; padding:7px 12px; background:linear-gradient(135deg, #10b981 0%, #059669 100%); color:#ffffff; border:none; border-radius:8px; font-size:11px; font-weight:800; cursor:pointer; display:flex; align-items:center; justify-content:center; gap:6px; box-shadow:0 3px 6px rgba(16,185,129,0.25);">
              <i class="fas fa-location-arrow"></i> Rute Google Maps
            </button>

            ${admin ? `
              <button onclick="window.gisEditOdp('${escapeJsAttr(odp.name)}')"
                style="flex:1; padding:6px; background:#f1f5f9; color:#1e293b; border:1.5px solid #cbd5e1; border-radius:8px; font-size:10.5px; font-weight:700; cursor:pointer; display:flex; align-items:center; justify-content:center; gap:4px;">
                <i class="fas fa-edit" style="color:#2563eb;"></i> Edit ODP
              </button>
              <button onclick="window.gisDeleteOdp('${escapeJsAttr(odp.name)}')"
                style="padding:6px 10px; background:#fee2e2; color:#dc2626; border:1.5px solid #fecaca; border-radius:8px; font-size:10.5px; font-weight:700; cursor:pointer;"
                title="Hapus ODP">
                <i class="fas fa-trash-alt"></i>
              </button>
            ` : ''}
          </div>
        </div>
      </div>
    `;
  }

  // Helper: Deteksi ODP yang BENAR-BENAR terhubung melalui KABEL DISTRIBUSI (distLines) dari ODC ini
  function getConnectedOdpsForOdc(odc) {
    if (!odc || !Array.isArray(S.data.odps) || !Array.isArray(S.data.distLines)) return [];

    // Fungsi jarak titik ke segmen garis (meter)
    function ptToSegDistM(px, py, x1, y1, x2, y2) {
      const dx = x2 - x1;
      const dy = y2 - y1;
      if (dx === 0 && dy === 0) return calcDistM(px, py, x1, y1);
      const t = Math.max(0, Math.min(1, ((px - x1) * dx + (py - y1) * dy) / (dx * dx + dy * dy)));
      return calcDistM(px, py, x1 + t * dx, y1 + t * dy);
    }

    function ptToPolyDistM(lat, lng, coords) {
      if (!coords || coords.length === 0) return 999999;
      if (coords.length === 1) return calcDistM(lat, lng, coords[0][0], coords[0][1]);
      let minD = 999999;
      for (let i = 0; i < coords.length - 1; i++) {
        const d = ptToSegDistM(lat, lng, coords[i][0], coords[i][1], coords[i + 1][0], coords[i + 1][1]);
        if (d < minD) minD = d;
      }
      return minD;
    }

    function endToEndDistM(c1, c2) {
      const e1a = c1[0], e1b = c1[c1.length - 1];
      const e2a = c2[0], e2b = c2[c2.length - 1];
      return Math.min(
        calcDistM(e1a[0], e1a[1], e2a[0], e2a[1]),
        calcDistM(e1a[0], e1a[1], e2b[0], e2b[1]),
        calcDistM(e1b[0], e1b[1], e2a[0], e2a[1]),
        calcDistM(e1b[0], e1b[1], e2b[0], e2b[1])
      );
    }

    // 1. Ambil kabel distribusi (distLines) yang LANGSUNG menempel ke ODC ini (jarak <= 35m)
    const directCables = S.data.distLines.filter(l => l.coords && l.coords.length > 0 && ptToPolyDistM(odc.lat, odc.lng, l.coords) <= 35);

    // Jika ODC belum memiliki kabel distribusi sama sekali, kembalikan kosong (TIDAK ASAL MENGIRA-NGIRA)
    if (directCables.length === 0) return [];

    // 2. Telusuri sambungan kabel distribusi berantai (ujung kabel menempel ke ujung kabel lain <= 15m)
    const odcDistCables = [...directCables];
    const visitedCableIds = new Set(directCables.map(c => c.id || c.name));
    const queue = [...directCables];

    while (queue.length > 0) {
      const curr = queue.shift();
      S.data.distLines.forEach(next => {
        const nextId = next.id || next.name;
        if (!visitedCableIds.has(nextId) && next.coords && next.coords.length > 0) {
          if (endToEndDistM(curr.coords, next.coords) <= 15) {
            visitedCableIds.add(nextId);
            odcDistCables.push(next);
            queue.push(next);
          }
        }
      });
    }

    // 3. Cari ODP yang dilalui atau menempel di sepanjang jalur kabel distribusi ODC ini (jarak <= 30m)
    const connectedOdps = [];
    S.data.odps.forEach(o => {
      if (!o || typeof o.lat !== 'number' || typeof o.lng !== 'number') return;
      for (const cable of odcDistCables) {
        if (ptToPolyDistM(o.lat, o.lng, cable.coords) <= 30) {
          connectedOdps.push(o);
          break;
        }
      }
    });

    // Urutkan ODP dari yang terdekat dengan ODC
    return connectedOdps.sort((a, b) => {
      const da = calcDistM(odc.lat, odc.lng, a.lat, a.lng);
      const db = calcDistM(odc.lat, odc.lng, b.lat, b.lng);
      return da - db;
    });
  }

  // Popup ODC - TEMA MODERN TERANG DENGAN DAFTAR ODP TERHUBUNG
  function buildOdcPopupHtml(odc) {
    const admin = isAdmin();
    const connectedOdps = getConnectedOdpsForOdc(odc);

    // Hitung total pelanggan di bawah seluruh ODP yang terhubung ke ODC ini
    const odpNameSet = new Set(connectedOdps.map(o => (o.name || '').trim().toUpperCase()));
    let totalCustUnderOdc = 0;
    if (Array.isArray(S.data.pelanggans)) {
      S.data.pelanggans.forEach(p => {
        const pOdp = (p.odp || '').trim().toUpperCase();
        if (pOdp && odpNameSet.has(pOdp)) {
          totalCustUnderOdc++;
        }
      });
    }

    return `
      <div style="font-family:'Segoe UI',Inter,sans-serif; width:100%; max-width:100%; background:#ffffff; color:#1e293b; box-sizing:border-box;">
        <!-- ODC Header -->
        <div style="background:linear-gradient(135deg, #fffbeb 0%, #fef3c7 100%); border-bottom:1.5px solid #fde68a; padding:12px 14px 10px;">
          <div style="display:flex; align-items:center; justify-content:space-between; margin-bottom:6px;">
            <span style="display:inline-flex; align-items:center; gap:4px; background:#fef3c7; color:#b45309; font-size:10px; font-weight:800; padding:3px 9px; border-radius:20px; box-shadow:0 1px 2px rgba(180,83,9,0.1);">
              <i class="fas fa-server" style="font-size:9.5px;"></i> ODC CENTRAL
            </span>
            <span style="font-size:10.5px; font-weight:800; color:#b45309; background:#fff; padding:2px 8px; border-radius:10px; border:1px solid #fde68a;">
              ${connectedOdps.length} ODP Terhubung
            </span>
          </div>

          <div style="font-size:16px; font-weight:900; color:#0f172a; line-height:1.25; text-transform:uppercase; letter-spacing:-0.2px; word-break:break-word;">
            ${escapeHtml(odc.name)}
          </div>

          <div style="color:#64748b; font-size:11px; margin-top:4px;">
            Desa: <b style="color:#0f172a;">${escapeHtml(getCorrectKecamatan(odc))}</b>
          </div>
        </div>

        <!-- Body Info -->
        <div style="padding:10px 14px 12px;">
          <!-- ODC Summary Card -->
          <div style="background:linear-gradient(135deg, #f8fafc 0%, #f1f5f9 100%); border:1px solid #e2e8f0; border-radius:10px; padding:8px 12px; margin-bottom:10px; display:flex; justify-content:space-between; align-items:center;">
            <div>
              <div style="font-size:9px; color:#64748b; font-weight:800; text-transform:uppercase; letter-spacing:0.5px;">DISTRIBUSI ODP & PELANGGAN</div>
              <div style="font-size:17px; font-weight:900; color:#0f172a;">
                ${connectedOdps.length} <span style="font-size:11px; color:#64748b; font-weight:600;">ODP</span>
                <span style="color:#cbd5e1; margin:0 4px;">•</span>
                <span style="color:#0284c7;">${totalCustUnderOdc}</span> <span style="font-size:11px; color:#64748b; font-weight:600;">Pelanggan</span>
              </div>
            </div>
            <div style="background:#fef3c7; color:#d97706; width:34px; height:34px; border-radius:10px; display:flex; align-items:center; justify-content:center; font-size:16px; box-shadow:0 2px 5px rgba(217,119,6,0.15);">
              📦
            </div>
          </div>

          <!-- DAFTAR ODP TERHUBUNG (KABEL DISTRIBUSI FISIK) -->
          <div style="margin-bottom:10px;">
            <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:5px;">
              <span style="font-size:11px; font-weight:800; color:#334155; text-transform:uppercase; letter-spacing:0.3px; display:flex; align-items:center; gap:5px;">
                <i class="fas fa-boxes" style="color:#d97706;"></i> Jalur Kabel Distribusi (${connectedOdps.length} ODP)
              </span>
              <span style="font-size:9.5px; color:#64748b;">(Klik ODP untuk sorot pin)</span>
            </div>

            <div style="max-height:210px; overflow-y:auto; border:1px solid #e2e8f0; border-radius:8px; background:#f8fafc; padding:5px;">
              ${connectedOdps.length === 0 ? `
                <div style="padding:16px; text-align:center; color:#94a3b8; font-size:11.5px; font-style:italic;">
                  <i class="fas fa-network-wired" style="font-size:22px; display:block; margin-bottom:6px; opacity:0.4;"></i>
                  Belum ada jalur kabel distribusi yang terhubung ke ODC ini di peta.
                </div>
              ` : connectedOdps.map((o, idx) => {
      const dist = Math.round(calcDistM(odc.lat, odc.lng, o.lat, o.lng));
      const oClean = (o.name || '').trim().toUpperCase();
      let custCount = 0;
      if (Array.isArray(S.data.pelanggans)) {
        custCount = S.data.pelanggans.filter(p => {
          const pOdp = (p.odp || '').trim().toUpperCase();
          return pOdp === oClean || (pOdp.length >= 3 && oClean.includes(pOdp));
        }).length;
      }

      return `
                  <div class="odc-odp-item" onclick="window.gisHighlightOdpFromOdc('${escapeJsAttr(o.name)}', this)"
                    style="display:flex; align-items:center; justify-content:space-between; padding:8px 10px; margin-bottom:5px; background:#ffffff; border:1.5px solid #e2e8f0; border-radius:7px; cursor:pointer; transition:all 0.15s ease;"
                    onmouseover="if(this.style.borderColor!=='rgb(234, 88, 12)') { this.style.borderColor='#fbbf24'; this.style.background='#fffbeb'; }"
                    onmouseout="if(this.style.borderColor!=='rgb(234, 88, 12)') { this.style.borderColor='#e2e8f0'; this.style.background='#ffffff'; }"
                    title="Klik untuk menyorot ODP ${escapeHtml(o.name)} di peta">
                    <div style="display:flex; align-items:center; gap:8px; min-width:0; flex:1;">
                      <span style="font-size:11px; font-weight:800; color:#64748b; width:16px; flex-shrink:0;">${idx + 1}.</span>
                      <div style="min-width:0; flex:1;">
                        <div style="font-size:12px; font-weight:800; color:#0f172a; white-space:nowrap; overflow:hidden; text-overflow:ellipsis;">
                          ${escapeHtml(o.name)}
                        </div>
                        <div style="font-size:10px; color:#64748b; display:flex; align-items:center; gap:6px; margin-top:2px;">
                          <span style="color:#d97706; font-weight:700;"><i class="fas fa-arrows-alt-h" style="font-size:9px;"></i> ${dist}m</span>
                          <span>•</span>
                          <span style="color:#0284c7; font-weight:700;"><i class="fas fa-user" style="font-size:9px;"></i> ${custCount} Port</span>
                        </div>
                      </div>
                    </div>
                    <div style="display:flex; align-items:center; gap:5px; flex-shrink:0; margin-left:6px;">
                      <span style="font-size:9.5px; font-weight:800; color:#ea580c; background:#ffedd5; padding:2px 8px; border-radius:12px; border:1px solid #fed7aa;">
                        📍 Sorot Pin
                      </span>
                    </div>
                  </div>
                `;
    }).join('')}
            </div>
          </div>

          <!-- Coordinate Chip -->
          <div style="background:#f8fafc; border:1px solid #e2e8f0; border-radius:8px; padding:6px 10px; margin-bottom:10px; font-size:11px; display:flex; justify-content:space-between; align-items:center;">
            <span style="color:#64748b; font-weight:600;"><i class="fas fa-globe" style="color:#d97706;"></i> Koordinat GPS:</span>
            <span style="font-family:'Consolas',monospace; color:#d97706; font-weight:800; font-size:10.5px;">${odc.lat.toFixed(6)}, ${odc.lng.toFixed(6)}</span>
          </div>

          <!-- Actions -->
          <div style="display:flex; gap:6px; flex-wrap:wrap;">
            <button onclick="window.gisNavigasiGoogleMaps(${odc.lat}, ${odc.lng})" 
              style="flex:1 1 100%; padding:7px 12px; background:linear-gradient(135deg, #10b981 0%, #059669 100%); color:#ffffff; border:none; border-radius:8px; font-size:11px; font-weight:800; cursor:pointer; display:flex; align-items:center; justify-content:center; gap:6px; box-shadow:0 3px 6px rgba(16,185,129,0.25);">
              <i class="fas fa-location-arrow"></i> Buka Rute Google Maps
            </button>

            ${admin ? `
              <button onclick="window.gisEditOdc('${escapeJsAttr(odc.name)}')" 
                style="flex:1; padding:6px; background:#f1f5f9; color:#1e293b; border:1.5px solid #cbd5e1; border-radius:8px; font-size:10.5px; font-weight:700; cursor:pointer; display:flex; align-items:center; justify-content:center; gap:4px;">
                <i class="fas fa-edit" style="color:#d97706;"></i> Edit ODC
              </button>
              <button onclick="window.gisDeleteOdc('${escapeJsAttr(odc.name)}')" 
                style="padding:6px 10px; background:#fee2e2; color:#dc2626; border:1.5px solid #fecaca; border-radius:8px; font-size:10.5px; font-weight:700; cursor:pointer;"
                title="Hapus ODC">
                <i class="fas fa-trash-alt"></i>
              </button>
            ` : ''}
          </div>
        </div>
      </div>
    `;
  }

  // ============================================================================
  // FOCUS MAP DI BAWAH MODAL (AUTO ZOOM LEVEL 19 DENGAN PIN BERADA DI TENGAH TEPAT DI BAWAH POPUP)
  // ============================================================================
  function centerMapOnPinWithPopup(lat, lng, zoomLevel) {
    if (!S.map || typeof lat !== 'number' || typeof lng !== 'number') return;
    const z = typeof zoomLevel === 'number' ? zoomLevel : 19;
    const isMobile = window.innerWidth <= 768;
    const offsetY = isMobile ? Math.round(window.innerHeight * 0.18) : Math.round(window.innerHeight * 0.14);

    const targetPoint = S.map.project([lat, lng], z);
    const centerPoint = targetPoint.subtract([0, offsetY]);
    const centerLatLng = S.map.unproject(centerPoint, z);

    S.map.setView(centerLatLng, z, { animate: true, duration: 0.35 });
  }
  window.centerMapOnPinWithPopup = centerMapOnPinWithPopup;
  window.focusMapBelowModal = centerMapOnPinWithPopup;

  // ============================================================================
  // MODAL DETAIL PELANGGAN & ODP (LEAFLET POPUP ANCHORED DENGAN PANAH KE ARAH PIN & ZOOM 19)
  // ============================================================================
  window.gisOpenCustomerDetailModal = function (c) {
    if (!c || typeof c.lat !== 'number' || typeof c.lng !== 'number') return;

    window.__justClickedPin = true;
    setTimeout(() => { window.__justClickedPin = false; }, 350);

    S.selectedTargetCoord = { lat: c.lat, lng: c.lng, id: c.id, nama: c.nama };
    S.lastTargetCust = c;

    // Pastikan layer pin aktif di map (meskipun status belum connect / padam / unconnected)
    if (S.map) {
      if (c.hasDropcore === false && S.layers.pelangganUnconnected && !S.map.hasLayer(S.layers.pelangganUnconnected)) {
        S.layers.pelangganUnconnected.addTo(S.map);
        const chk = document.getElementById('gisLayerPelangganUnconnected');
        if (chk) chk.checked = true;
      }
      if (c.isModemDead && S.layers.pelangganMati && !S.map.hasLayer(S.layers.pelangganMati)) {
        S.layers.pelangganMati.addTo(S.map);
        const chk = document.getElementById('gisLayerPelangganMati');
        if (chk) chk.checked = true;
      }
      if (c.hasDropcore !== false && !c.isModemDead && S.layers.pelangganConnected && !S.map.hasLayer(S.layers.pelangganConnected)) {
        S.layers.pelangganConnected.addTo(S.map);
        const chk = document.getElementById('gisLayerPelangganConnected');
        if (chk) chk.checked = true;
      }
    }

    // Reset filter kecamatan jika pelanggan yang dicari berada di wilayah lain agar tidak tersembunyi
    if (S.filterKecamatan && S.filterKecamatan !== 'ALL') {
      const custKec = String(c.kec || getCorrectKecamatan(c) || '').toUpperCase();
      if (!custKec.includes(S.filterKecamatan.toUpperCase())) {
        S.filterKecamatan = 'ALL';
        const sel = document.getElementById('gisKecamatanSelect');
        if (sel) sel.value = 'ALL';
      }
    }

    const oldModal = document.getElementById('gisCustomerCenterModal');
    if (oldModal) {
      oldModal.classList.remove('show');
      oldModal.style.display = 'none';
    }

    // Auto zoom level 19 agar teknisi tidak perlu zoom manual lagi
    centerMapOnPinWithPopup(c.lat, c.lng, 19);

    const isMobile = window.innerWidth <= 768;
    const POPUP_OPT = {
      offset: [0, -36], // Tepat di atas pushpin pelanggan (tinggi 36px), ujung lancip menyentuh kepala pin
      autoPan: false,
      closeButton: true,
      className: 'gis-pin-anchored-popup',
      maxWidth: isMobile ? Math.min(320, window.innerWidth - 20) : 340
    };

    if (S.map) {
      L.popup(POPUP_OPT)
        .setLatLng([c.lat, c.lng])
        .setContent(buildCustomerPopupHtml(c))
        .openOn(S.map);
    }

    if (typeof window.gisRenderPelangganMarkers === 'function') {
      window.gisRenderPelangganMarkers();
    }
  };

  window.gisCloseCustomerDetailModal = function () {
    const modalEl = document.getElementById('gisCustomerCenterModal');
    if (modalEl) {
      modalEl.classList.remove('show');
      modalEl.style.display = 'none';
    }
    const backdropEl = document.getElementById('gisModalBackdrop');
    if (backdropEl) backdropEl.remove();

    S.selectedTargetCoord = null;
    if (S.layers.searchPin) S.layers.searchPin.clearLayers();
    if (S.map) S.map.closePopup();
    if (typeof window.gisRenderPelangganMarkers === 'function') {
      window.gisRenderPelangganMarkers();
    }
  };

  window.gisOpenOdpDetailModal = function (odp) {
    if (!odp || typeof odp.lat !== 'number' || typeof odp.lng !== 'number') return;

    window.__justClickedPin = true;
    setTimeout(() => { window.__justClickedPin = false; }, 350);

    const oldModal = document.getElementById('gisCustomerCenterModal');
    if (oldModal) {
      oldModal.classList.remove('show');
      oldModal.style.display = 'none';
    }

    centerMapOnPinWithPopup(odp.lat, odp.lng, 19);

    const isMobile = window.innerWidth <= 768;
    const POPUP_OPT = {
      offset: [0, -20], // Tepat di atas segitiga ODP (tinggi 18px)
      autoPan: false,
      closeButton: true,
      className: 'gis-pin-anchored-popup',
      maxWidth: isMobile ? Math.min(320, window.innerWidth - 20) : 340
    };

    if (S.map) {
      L.popup(POPUP_OPT)
        .setLatLng([odp.lat, odp.lng])
        .setContent(buildOdpPopupHtml(odp))
        .openOn(S.map);
    }
  };

  window.gisOpenOdcDetailModal = function (odc) {
    if (!odc || typeof odc.lat !== 'number' || typeof odc.lng !== 'number') return;

    window.__justClickedPin = true;
    setTimeout(() => { window.__justClickedPin = false; }, 350);

    const oldModal = document.getElementById('gisCustomerCenterModal');
    if (oldModal) {
      oldModal.classList.remove('show');
      oldModal.style.display = 'none';
    }

    centerMapOnPinWithPopup(odc.lat, odc.lng, 19);

    const isMobile = window.innerWidth <= 768;
    const POPUP_OPT = {
      offset: [0, -20], // Tepat di atas marker ODC
      autoPan: false,
      closeButton: true,
      className: 'gis-pin-anchored-popup',
      maxWidth: isMobile ? Math.min(320, window.innerWidth - 20) : 340
    };

    if (S.map) {
      L.popup(POPUP_OPT)
        .setLatLng([odc.lat, odc.lng])
        .setContent(buildOdcPopupHtml(odc))
        .openOn(S.map);
    }
  };

  // Menyorot lokasi ODP di peta dengan tanda khusus (Radar Beacon) TANPA menutup modal ODC
  window.gisHighlightOdpFromOdc = function (odpName, el) {
    if (!odpName) return;
    const odpKey = String(odpName).trim().toUpperCase();
    const targetOdp = S.data.odps.find(o =>
      (o.id && String(o.id).trim().toUpperCase() === odpKey) ||
      (o.name && String(o.name).trim().toUpperCase() === odpKey)
    );
    if (!targetOdp) return;

    // 1. Berikan efek aktif / terpilih pada baris ODP yang diklik di modal ODC
    if (el) {
      const parentList = el.parentElement;
      if (parentList) {
        const allItems = parentList.querySelectorAll('.odc-odp-item');
        allItems.forEach(item => {
          item.style.borderColor = '#e2e8f0';
          item.style.background = '#ffffff';
        });
      }
      el.style.borderColor = '#ea580c';
      el.style.background = '#fff7ed';
    }

    // 2. Tampilkan penanda khusus di titik ODP (Radar Beacon + Pin Menyala + Label Nama)
    if (S.layers.searchPin) S.layers.searchPin.clearLayers();

    const beaconHtml = `
      <div class="gis-search-beacon-wrap" title="ODP Terpilih: ${escapeHtml(targetOdp.name)}">
        <div class="gis-beacon-wave" style="border-color:#ea580c; background:rgba(234,88,12,0.4);"></div>
        <div class="gis-beacon-wave wave-2" style="border-color:#ea580c; background:rgba(234,88,12,0.2);"></div>
        <div class="gis-beacon-center">
          <span style="font-size:34px; line-height:1; filter:drop-shadow(0 4px 10px rgba(0,0,0,0.65));">📍</span>
        </div>
        <div class="gis-beacon-label" style="background:#ea580c; color:#ffffff; font-size:11.5px; font-weight:800; padding:4px 12px; border-radius:14px; border:2px solid #ffffff; box-shadow:0 4px 14px rgba(234,88,12,0.9); top:-36px; white-space:nowrap; z-index:9999999;">
          ⭐ ${escapeHtml(targetOdp.name)}
        </div>
      </div>
    `;

    const beaconMarker = L.marker([targetOdp.lat, targetOdp.lng], {
      icon: L.divIcon({
        className: 'custom-search-beacon',
        html: beaconHtml,
        iconSize: [44, 44],
        iconAnchor: [22, 22]
      }),
      zIndexOffset: 100000
    });
    beaconMarker.addTo(S.layers.searchPin);

    // 3. Geser peta ke lokasi ODP di bawah modal (modal ODC tetap terbuka!)
    const currentZ = S.map ? S.map.getZoom() : 17;
    const targetZ = currentZ >= 16 ? currentZ : 17;
    focusMapBelowModal(targetOdp.lat, targetOdp.lng, targetZ);
  };
  window.gisClickOdpFromOdc = window.gisHighlightOdpFromOdc;

  // Navigasi cepat dari daftar pelanggan di dalam popup/modal ODP ke pin pelanggan
  window.gisClickCustomerFromOdp = function (custIdOrName) {
    if (!custIdOrName) return;
    const custKey = String(custIdOrName).trim().toUpperCase();
    const target = S.data.pelanggans.find(p =>
      (p.id && String(p.id).trim().toUpperCase() === custKey) ||
      (p.nama && String(p.nama).trim().toUpperCase() === custKey)
    );
    if (target) {
      S.selectedTargetCoord = { lat: target.lat, lng: target.lng, id: target.id };
      window.gisRenderPelangganMarkers();
      window.gisOpenCustomerDetailModal(target);
    }
  };

  // ============================================================================
  // 6. FITUR HAPUS KABEL (KLIK LANGSUNG & UNDO KABEL TERAKHIR)
  // ============================================================================
  window.gisDeleteCable = function (lineId, type) {
    if (!isAdmin()) {
      Swal.fire('Akses Dibatasi', 'Hanya Admin yang dapat menghapus kabel!', 'warning');
      return;
    }

    Swal.fire({
      title: 'Hapus Jalur Kabel?',
      text: 'Yakin ingin menghapus jalur kabel ini?',
      icon: 'warning',
      showCancelButton: true,
      confirmButtonColor: '#dc2626',
      confirmButtonText: 'Ya, Hapus!'
    }).then(res => {
      if (res.isConfirmed) {
        if (type === 'feeder') S.data.feederLines = S.data.feederLines.filter(l => l.id !== lineId);
        else if (type === 'distribusi') S.data.distLines = S.data.distLines.filter(l => l.id !== lineId);
        else S.data.dropLines = S.data.dropLines.filter(l => l.id !== lineId);

        saveLocalData();
        populateDesaFilter();
        renderAllLayers();
        Swal.fire({ icon: 'success', title: 'Kabel Berhasil Dihapus!', timer: 1600, showConfirmButton: false });
      }
    });
  };

  // Undo / Hapus kabel yang baru saja ditarik
  window.gisUndoLastCable = function () {
    if (!isAdmin()) {
      Swal.fire('Akses Dibatasi', 'Hanya Admin yang dapat menghapus kabel!', 'warning');
      return;
    }

    if (!S.lastAddedCableId) {
      // Hapus kabel dropcore terakhir jika ada
      if (S.data.dropLines.length > 0) {
        const removed = S.data.dropLines.pop();
        saveLocalData();
        populateDesaFilter();
        renderAllLayers();
        Swal.fire({ icon: 'success', title: 'Kabel Terakhir Dihapus', text: `Jalur "${removed.name}" telah dihapus.`, timer: 1800, showConfirmButton: false });
        return;
      }
      Swal.fire('Info', 'Tidak ada riwayat kabel yang baru ditarik.', 'info');
      return;
    }

    const cid = S.lastAddedCableId;
    const ctype = S.lastAddedCableType;

    if (ctype === 'feeder') S.data.feederLines = S.data.feederLines.filter(l => l.id !== cid);
    else if (ctype === 'distribusi') S.data.distLines = S.data.distLines.filter(l => l.id !== cid);
    else S.data.dropLines = S.data.dropLines.filter(l => l.id !== cid);

    S.lastAddedCableId = null;
    S.lastAddedCableType = null;

    saveLocalData();
    renderAllLayers();
    Swal.fire({ icon: 'success', title: 'Kabel Berhasil Dibatalkan (Undo)!', timer: 1800, showConfirmButton: false });
  };

  // ============================================================================
  // 7. PENCARIAN (NAMA PELANGGAN / ODP / KOORDINAT LAT-LNG UNIVERSAL PARSER)
  // ============================================================================

  // Helper: Konversi Koordinat Decimal ke Derajat Menit Detik (DMS)
  function toDms(val, type) {
    if (typeof val !== 'number' || isNaN(val)) return '-';
    const abs = Math.abs(val);
    const deg = Math.floor(abs);
    const minFloat = (abs - deg) * 60;
    const min = Math.floor(minFloat);
    const sec = ((minFloat - min) * 60).toFixed(1);
    const dir = type === 'lat' ? (val >= 0 ? 'N' : 'S') : (val >= 0 ? 'E' : 'W');
    return `${deg}°${String(min).padStart(2, '0')}'${String(sec).padStart(4, '0')}"${dir}`;
  }

  // Universal Coordinate Parser:
  // Mendukung:
  // 1. DMS: 8°04'32.3"S 113°14'42.3"E, 8°04'32,3"S 113°14'42,3"E, 8 04 32.3 S 113 14 42.3 E
  // 2. Koma Desimal: -8,1256254, 113,2309915 atau -8,1256254 113,2309915 atau -8,1256254,113,2309915
  // 3. Titik Desimal Standar: -8.075411609192914, 113.24509189964833
  // 4. URL Google Maps: https://maps.google.com/?q=-8.1256254,113.2309915 atau @-8.125,113.230
  function parseCoordinates(input) {
    if (!input || typeof input !== 'string') return null;
    let str = input.trim();

    // 1. Deteksi Google Maps URL pattern: @-8.125,113.230 atau ?q=-8.125,113.230
    const urlMatch = str.match(/[@?&]q?=([ -]?\d+[\.,]\d+)[,\s]+([ -]?\d+[\.,]\d+)/i);
    if (urlMatch) {
      str = urlMatch[1] + ', ' + urlMatch[2];
    }

    // 2. Deteksi DMS (Degrees Minutes Seconds):
    // Contoh: 8°04'32.3"S 113°14'42.3"E atau 8° 04' 32.3" S, 113° 14' 42.3" E
    const dmsRegex = /([0-9]{1,3})\s*[°d:\s]\s*([0-9]{1,2})\s*['m:\s]\s*([0-9]{1,2}(?:[\.,][0-9]+)?)\s*["s]?\s*([NSEW])/gi;
    const dmsMatches = [...str.matchAll(dmsRegex)];
    if (dmsMatches.length === 2) {
      let lat = null, lng = null;
      for (const m of dmsMatches) {
        const deg = parseFloat(m[1]);
        const min = parseFloat(m[2]);
        const sec = parseFloat(m[3].replace(',', '.'));
        const dir = m[4].toUpperCase();
        let dec = deg + (min / 60) + (sec / 3600);
        if (dir === 'S' || dir === 'W') dec = -dec;
        if (dir === 'N' || dir === 'S') lat = dec;
        else if (dir === 'E' || dir === 'W') lng = dec;
      }
      if (lat !== null && lng !== null) {
        return sanitizeLatLng(lat, lng);
      }
    }

    // DMS format spasi biasa: 8 04 32.3 S 113 14 42.3 E
    const dmsLooseRegex = /([0-9]{1,3})\s+([0-9]{1,2})\s+([0-9]{1,2}(?:[\.,][0-9]+)?)\s*([NSEW])/gi;
    const dmsLoose = [...str.matchAll(dmsLooseRegex)];
    if (dmsLoose.length === 2) {
      let lat = null, lng = null;
      for (const m of dmsLoose) {
        const deg = parseFloat(m[1]);
        const min = parseFloat(m[2]);
        const sec = parseFloat(m[3].replace(',', '.'));
        const dir = m[4].toUpperCase();
        let dec = deg + (min / 60) + (sec / 3600);
        if (dir === 'S' || dir === 'W') dec = -dec;
        if (dir === 'N' || dir === 'S') lat = dec;
        else if (dir === 'E' || dir === 'W') lng = dec;
      }
      if (lat !== null && lng !== null) {
        return sanitizeLatLng(lat, lng);
      }
    }

    // 3. Format Desimal dengan Koma atau Titik
    let cleaned = str.replace(/[°"']/gi, '').trim();

    // Kasus A: Dipisah tanda titik koma, slash, atau pipe: '-8,1256; 113,2309'
    let parts = cleaned.split(/[;/|]/).map(s => s.trim()).filter(Boolean);
    if (parts.length === 2) {
      const p0 = parseFloat(parts[0].replace(',', '.'));
      const p1 = parseFloat(parts[1].replace(',', '.'));
      if (!isNaN(p0) && !isNaN(p1)) return sanitizeLatLng(p0, p1);
    }

    // Kasus B: Dipisah koma dan spasi: '-8,1256254, 113,2309915'
    if (cleaned.includes(', ')) {
      parts = cleaned.split(/,\s+/).map(s => s.trim()).filter(Boolean);
      if (parts.length === 2) {
        const p0 = parseFloat(parts[0].replace(',', '.'));
        const p1 = parseFloat(parts[1].replace(',', '.'));
        if (!isNaN(p0) && !isNaN(p1)) return sanitizeLatLng(p0, p1);
      }
    }

    // Kasus C: Dipisah spasi: '-8,1256254 113,2309915' atau '-8.1256254 113.2309915'
    parts = cleaned.split(/\s+/).map(s => s.trim()).filter(Boolean);
    if (parts.length === 2) {
      const p0 = parseFloat(parts[0].replace(',', '.'));
      const p1 = parseFloat(parts[1].replace(',', '.'));
      if (!isNaN(p0) && !isNaN(p1)) return sanitizeLatLng(p0, p1);
    }

    // Kasus D: Koma rapat tanpa spasi: '-8,1256254,113,2309915' (4 bagian koma)
    const commaParts = cleaned.split(',').map(s => s.trim());
    if (commaParts.length === 4) {
      const p0 = parseFloat(commaParts[0] + '.' + commaParts[1]);
      const p1 = parseFloat(commaParts[2] + '.' + commaParts[3]);
      if (!isNaN(p0) && !isNaN(p1)) return sanitizeLatLng(p0, p1);
    }

    // Kasus E: Titik desimal standar: '-8.075411609192914, 113.24509189964833'
    const dotMatch = cleaned.match(/^([+-]?\d+\.?\d*)[,\s]+([+-]?\d+\.?\d*)$/);
    if (dotMatch) {
      const p0 = parseFloat(dotMatch[1]);
      const p1 = parseFloat(dotMatch[2]);
      if (!isNaN(p0) && !isNaN(p1)) return sanitizeLatLng(p0, p1);
    }

    // Kasus F: Loose search inside any text for two numbers with 3+ decimals
    const looseMatch = cleaned.match(/([-+]?\d{1,2}[\.,]\d{3,})[^\d\-+]+([-+]?\d{1,3}[\.,]\d{3,})/);
    if (looseMatch) {
      const p0 = parseFloat(looseMatch[1].replace(',', '.'));
      const p1 = parseFloat(looseMatch[2].replace(',', '.'));
      if (!isNaN(p0) && !isNaN(p1)) return sanitizeLatLng(p0, p1);
    }

    return null;
  }

  function sanitizeLatLng(lat, lng) {
    // Balik jika user input Longitude duluan lalu Latitude (misal 113..., -8...)
    if (Math.abs(lat) > 90 && Math.abs(lng) <= 90) {
      const t = lat; lat = lng; lng = t;
    }
    if (Math.abs(lat) <= 90 && Math.abs(lng) <= 180) {
      return { lat, lng };
    }
    return null;
  }

  window.gisParseCoordinates = parseCoordinates;

  window.gisSearchInput = function (query) {
    const dropdown = document.getElementById('gisSearchResultsDropdown');
    if (!dropdown) return;

    const q = (query || '').trim();
    if (!q || q.length < 1) {
      dropdown.style.display = 'none';
      dropdown.innerHTML = '';
      return;
    }

    const results = [];
    const qUpper = q.toUpperCase();

    // 1. CEK KOORDINAT UNIVERSAL (DMS / DECIMAL KOMA / DECIMAL TITIK / GOOGLE MAPS)
    const coord = parseCoordinates(q);
    if (coord) {
      const lat = coord.lat;
      const lng = coord.lng;
      results.push({
        type: 'coord',
        title: `📍 Koordinat GPS: ${lat.toFixed(6)}, ${lng.toFixed(6)}`,
        subtitle: `DMS: ${toDms(lat, 'lat')} ${toDms(lng, 'lng')} ➜ Klik untuk langsung menuju titik ini`,
        lat,
        lng
      });

      // Cari pelanggan atau ODP terdekat di sekitar koordinat ini (<500 meter)
      const nearbyCust = S.data.pelanggans
        .map(c => ({ item: c, dist: Math.round(calcDistM(lat, lng, c.lat, c.lng)) }))
        .filter(c => c.dist <= 500)
        .sort((a, b) => a.dist - b.dist)
        .slice(0, 3);

      nearbyCust.forEach(nc => {
        results.push({
          type: 'pelanggan',
          title: `👤 ${nc.item.nama} (${nc.dist}m dari koordinat)`,
          subtitle: `ODP: ${nc.item.odp || '-'} | Koordinat: ${nc.item.lat.toFixed(6)}, ${nc.item.lng.toFixed(6)}`,
          lat: nc.item.lat,
          lng: nc.item.lng,
          item: nc.item
        });
      });
    } else {
      // User mengetik 1 angka saja (contoh 113.2206 atau -8.137)
      const cleanSingle = q.replace(/[^\d.,\-]/g, '').trim().replace(',', '.');
      const num = parseFloat(cleanSingle);
      if (!isNaN(num) && (num > 100 || num < -5) && cleanSingle.length >= 4) {
        const matchCustCoords = S.data.pelanggans.filter(p => {
          return Math.abs(p.lng - num) < 0.005 || Math.abs(p.lat - num) < 0.005;
        }).slice(0, 5);

        matchCustCoords.forEach(c => {
          results.push({
            type: 'pelanggan',
            title: `👤 ${c.nama}`,
            subtitle: `ODP: ${c.odp} | Koordinat: ${c.lat.toFixed(6)}, ${c.lng.toFixed(6)}`,
            lat: c.lat,
            lng: c.lng,
            item: c
          });
        });
      }
    }

    // 2. CARI DI PELANGGAN (NAMA, ID, ODP, ALAMAT, ATAU KATA KUNCI TANPA ID)
    if (qUpper === 'TANPA ID' || qUpper === 'NO ID' || qUpper === 'BELUM ADA ID' || qUpper === 'TIDAK ADA ID') {
      const noIdList = S.data.pelanggans.filter(p => !p.id || p.id === '-' || String(p.id).toLowerCase().startsWith('plg_'));
      noIdList.slice(0, 30).forEach(c => {
        results.push({
          type: 'pelanggan',
          title: `👤 ${c.nama} (Tanpa ID)`,
          subtitle: `ODP: ${c.odp || '-'} | ${getCorrectKecamatan(c)}`,
          lat: c.lat,
          lng: c.lng,
          item: c
        });
      });
    }

    S.data.pelanggans.forEach(c => {
      if (
        c.nama.toUpperCase().includes(qUpper) ||
        (c.id && c.id.toUpperCase().includes(qUpper)) ||
        (c.odp && c.odp.toUpperCase().includes(qUpper)) ||
        (c.alamat && c.alamat.toUpperCase().includes(qUpper))
      ) {
        const hasNoId = !c.id || c.id === '-' || String(c.id).toLowerCase().startsWith('plg_');
        results.push({
          type: 'pelanggan',
          title: `👤 ${c.nama}${hasNoId ? ' (Tanpa ID)' : ''}`,
          subtitle: `ODP: ${c.odp || '-'} | ${getCorrectKecamatan(c)}`,
          lat: c.lat,
          lng: c.lng,
          item: c
        });
      }
    });

    // 3. CARI DI ODP
    S.data.odps.forEach(o => {
      const oDesa = getCorrectKecamatan(o);
      if (o.name.toUpperCase().includes(qUpper) || oDesa.toUpperCase().includes(qUpper)) {
        results.push({
          type: 'odp',
          title: `📦 ${o.name}`,
          subtitle: `ODP Fiber | ${oDesa}`,
          lat: o.lat,
          lng: o.lng,
          item: o
        });
      }
    });

    // 4. CARI DI ODC
    S.data.odcs.forEach(odc => {
      const odcDesa = getCorrectKecamatan(odc);
      if (odc.name.toUpperCase().includes(qUpper) || odcDesa.toUpperCase().includes(qUpper)) {
        results.push({
          type: 'odc',
          title: `🏢 ${odc.name}`,
          subtitle: `ODC Fiber | ${odcDesa}`,
          lat: odc.lat,
          lng: odc.lng,
          item: odc
        });
      }
    });

    // Batasi 25 hasil teratas
    const displayResults = results.slice(0, 25);
    window._gisSearchCache = displayResults;

    if (displayResults.length === 0) {
      dropdown.style.display = 'block';
      dropdown.innerHTML = `<div style="padding:10px; color:#64748b; font-size:12px; text-align:center;">Tidak ada hasil untuk "${escapeHtml(q)}"</div>`;
      return;
    }

    dropdown.style.display = 'block';
    dropdown.innerHTML = displayResults.map((r, idx) => {
      return `
        <div class="gis-search-item" onclick="window.gisSelectSearchResultIndex(${idx})">
          <div style="min-width:0; flex:1; padding-right:8px;">
            <div style="font-weight:700; word-break:break-word;">${escapeHtml(r.title)}</div>
            <div style="font-size:11px; color:#64748b; word-break:break-word;">${escapeHtml(r.subtitle)}</div>
          </div>
          <span style="font-size:11px; color:#2563eb; font-weight:800; white-space:nowrap; flex-shrink:0;">Lihat ➜</span>
        </div>
      `;
    }).join('');

    // KUNCI PROPAGASI SCROLL AGAR MAP TIDAK IKUT GESER (BUG 1 FIX)
    if (window.L && L.DomEvent) {
      L.DomEvent.disableScrollPropagation(dropdown);
      L.DomEvent.disableClickPropagation(dropdown);
    }
    dropdown.onwheel = function (e) { e.stopPropagation(); };
    dropdown.ontouchstart = function (e) { e.stopPropagation(); };
    dropdown.ontouchmove = function (e) { e.stopPropagation(); };
  };

  // Keyboard Enter shortcut untuk Search Input (Support Koordinat langsung walau tanpa pilihan dropdown)
  window.gisSearchKeyDown = function (e) {
    if (e.key === 'Enter') {
      e.preventDefault();
      const input = document.getElementById('gisSearchInputField');
      const val = (input ? input.value : '').trim();
      if (!val) return;

      let coord = parseCoordinates(val);
      if (!coord) {
        const m = val.match(/([-+]?\d{1,2}[\.,]\d{3,})[\s,;]+([-+]?\d{1,3}[\.,]\d{3,})/);
        if (m) {
          const lat = parseFloat(m[1].replace(',', '.'));
          const lng = parseFloat(m[2].replace(',', '.'));
          if (!isNaN(lat) && !isNaN(lng) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180) {
            coord = { lat, lng };
          }
        }
      }

      if (coord) {
        window.gisSelectSearchResult(coord.lat, coord.lng, 'coord', `Titik Koordinat: ${coord.lat.toFixed(6)}, ${coord.lng.toFixed(6)}`);
        return;
      }

      // Pilih item pertama dari hasil pencarian yang sedang tampil
      const firstItem = document.querySelector('#gisSearchResultsDropdown .gis-search-item');
      if (firstItem) {
        firstItem.click();
      }
    }
  };

  // Saat salah satu hasil pencarian diklik berdasarkan index (MUTLAK LANGSUNG BUKA ITEM TERSEBUT!)
  window.gisSelectSearchResultIndex = function (idx) {
    const dropdown = document.getElementById('gisSearchResultsDropdown');
    if (dropdown) dropdown.style.display = 'none';

    if (!Array.isArray(window._gisSearchCache) || !window._gisSearchCache[idx]) return;
    const r = window._gisSearchCache[idx];

    // Bersihkan penanda pencarian bebas sebelumnya
    if (S.layers.searchPin) S.layers.searchPin.clearLayers();

    if (r.type === 'pelanggan' && r.item) {
      window.gisOpenCustomerDetailModal(r.item);
      return;
    } else if (r.type === 'odp' && r.item) {
      window.gisOpenOdpDetailModal(r.item);
      return;
    } else if (r.type === 'odc' && r.item) {
      centerMapOnPinWithPopup(r.lat, r.lng, 19);
      const isMobile = window.innerWidth <= 768;
      const POPUP_OPT = {
        offset: [0, -20],
        autoPan: false,
        closeButton: true,
        className: 'gis-pin-anchored-popup',
        maxWidth: isMobile ? Math.min(300, window.innerWidth - 20) : 320
      };
      L.popup(POPUP_OPT).setLatLng([r.lat, r.lng]).setContent(buildOdcPopupHtml(r.item)).openOn(S.map);
      return;
    } else {
      window.gisSelectSearchResult(r.lat, r.lng, r.type, r.title, (r.item && r.item.id) || '', r.item);
    }
  };

  // Saat salah satu hasil pencarian diklik via URL atau pemanggilan programmatic
  window.gisSelectSearchResult = function (lat, lng, type, title, id, directItem) {
    const dropdown = document.getElementById('gisSearchResultsDropdown');
    if (dropdown) dropdown.style.display = 'none';

    // Bersihkan penanda pencarian sebelumnya
    S.layers.searchPin.clearLayers();

    // Simpan koordinat target aktif untuk sembunyikan nama tetangga rapat (<45m) agar tidak menimpa nama target
    const displayTitle = (title || 'Pelanggan').replace(/^[🟢🔴🟡👤\s]+/, '').trim();
    S.selectedTargetCoord = { lat, lng, id: id || '', nama: displayTitle };

    // 1. AUTO ZOOM IN KE ZOOM 19 & GESER PIN KE TENGAH DI BAWAH MODAL
    centerMapOnPinWithPopup(lat, lng, 19);

    // Segera render ulang penanda pelanggan di viewport baru
    window.gisRenderPelangganMarkers();

    const isMobile = window.innerWidth <= 768;

    // 2. PENANDA KHUSUS TITIK PENCARIAN (HANYA UNTUK PENCARIAN TITIK KOORDINAT BEBAS)
    if (type === 'coord') {
      const beaconHtml = `
        <div class="gis-search-beacon-wrap" style="pointer-events:none; width:32px; height:32px; display:flex; align-items:center; justify-content:center;">
          <div class="gis-beacon-wave" style="border-color:#2563eb; background:rgba(37,99,235,0.25);"></div>
          <div class="gis-beacon-center" style="position:relative; z-index:2;">
            <span style="font-size:26px; line-height:1; filter:drop-shadow(0 2px 5px rgba(0,0,0,0.45));">📍</span>
          </div>
        </div>
      `;

      const searchTargetIcon = L.divIcon({
        className: 'custom-search-beacon',
        html: beaconHtml,
        iconSize: [32, 32],
        iconAnchor: [16, 28]
      });

      const targetMarker = L.marker([lat, lng], {
        pane: 'searchPinPane',
        icon: searchTargetIcon,
        zIndexOffset: 100 // Di bawah popup agar tidak menutupi modal
      }).addTo(S.layers.searchPin);

      let nearestOdp = null;
      let minOdpDist = Infinity;
      if (Array.isArray(S.data.odps)) {
        S.data.odps.forEach(o => {
          if (typeof o.lat === 'number' && typeof o.lng === 'number') {
            const d = calcDistM(lat, lng, o.lat, o.lng);
            if (d < minOdpDist) {
              minOdpDist = d;
              nearestOdp = o;
            }
          }
        });
      }

      const distLabel = nearestOdp ? (minOdpDist < 1000 ? `${Math.round(minOdpDist)} M` : `${(minOdpDist / 1000).toFixed(2)} KM`) : '-';
      const odpName = nearestOdp ? (nearestOdp.name || nearestOdp.id) : 'Tidak Terdeteksi';

      const popupContent = `
        <div style="font-family:'Segoe UI',Inter,sans-serif; width:100%; max-width:310px; background:#ffffff; color:#1e293b; box-sizing:border-box;">
          <div style="background:linear-gradient(135deg, #eff6ff 0%, #f0fdf4 100%); border-bottom:1.5px solid #e2e8f0; padding:10px 14px 8px; position:relative;">
            <div style="display:flex; justify-content:space-between; align-items:center;">
              <span style="display:inline-flex; align-items:center; gap:5px; background:#dbeafe; color:#1d4ed8; font-size:10px; font-weight:800; padding:2px 8px; border-radius:12px;">
                🎯 TITIK KOORDINAT
              </span>
              <span style="font-size:10px; font-family:'Consolas',monospace; color:#475569; font-weight:700;">
                ${lat.toFixed(6)}, ${lng.toFixed(6)}
              </span>
            </div>
          </div>
          <div style="padding:12px 14px; display:flex; flex-direction:column; gap:8px;">
            <!-- HANYA MENUNJUKKAN ODP TERDEKAT DAN JARAK KE ODP -->
            <div style="background:#f8fafc; border:1.5px solid #cbd5e1; border-radius:10px; padding:9px 12px; display:flex; align-items:center; justify-content:space-between;">
              <div style="min-width:0; flex:1; padding-right:8px;">
                <div style="font-size:9px; color:#64748b; font-weight:800; text-transform:uppercase; letter-spacing:0.3px;">ODP TERDEKAT</div>
                <div style="font-size:12.5px; font-weight:900; color:#0f172a; margin-top:2px; font-family:'Consolas',monospace; white-space:nowrap; overflow:hidden; text-overflow:ellipsis;">
                  ${escapeHtml(odpName)}
                </div>
              </div>
              <div style="text-align:right; flex-shrink:0;">
                <div style="font-size:9px; color:#64748b; font-weight:800; text-transform:uppercase;">JARAK KE ODP</div>
                <div style="font-size:14px; font-weight:900; color:#16a34a; margin-top:2px;">
                  ${distLabel}
                </div>
              </div>
            </div>

            <button onclick="window.gisNavigasiGoogleMaps(${lat}, ${lng})"
              style="width:100%; padding:8px 12px; background:linear-gradient(135deg, #10b981 0%, #059669 100%); color:#ffffff; border:none; border-radius:8px; font-size:11px; font-weight:800; cursor:pointer; display:flex; align-items:center; justify-content:center; gap:6px; box-shadow:0 2px 4px rgba(16,185,129,0.25);">
              <i class="fas fa-location-arrow"></i> Buka Rute Google Maps
            </button>
            ${isAdmin() ? `
              <button onclick="window.gisOpenModalTambahPelanggan(${lat}, ${lng})"
                style="width:100%; padding:8px 12px; background:#2563eb; color:#ffffff; border:none; border-radius:8px; font-size:11px; font-weight:800; cursor:pointer; display:flex; align-items:center; justify-content:center; gap:6px;">
                <i class="fas fa-user-plus"></i> + Pasang Baru di Sini
              </button>
            ` : ''}
          </div>
        </div>
      `;

      targetMarker.bindPopup(popupContent, {
        offset: [0, -30],
        autoPan: false,
        closeButton: true,
        className: 'gis-pin-anchored-popup',
        maxWidth: isMobile ? Math.min(310, window.innerWidth - 20) : 330
      }).openPopup();
      return;
    }

    // Jika mencari Pelanggan / ODP / ODC: Buka Modal Otomatis Tepat di Titik Pelanggan (SEKETIKA TANPA DELAY)
    if (type === 'pelanggan') {
      let cust = directItem || null;

      // Prioritas 1: Jika sudah ada objek pelanggan langsung, PAKAI LANGSUNG TANPA TEBAK-TEBAKAN!
      if (!cust && typeof lat === 'number' && typeof lng === 'number' && lat !== 0 && lng !== 0) {
        // Cari yang koordinatnya persis sama (< 15 meter)
        const atCoord = S.data.pelanggans.filter(p => Math.hypot(p.lat - lat, p.lng - lng) < 0.00015);
        if (atCoord.length === 1) {
          cust = atCoord[0];
        } else if (atCoord.length > 1) {
          const cleanTargetId = (id || '').trim().toLowerCase().replace(/[^a-z0-9]/g, '');
          const cleanTargetName = (title || '').replace(/^[^a-zA-Z0-9]+/, '').trim().toLowerCase().replace(/[^a-z0-9]/g, '');
          cust = atCoord.find(p => {
            const pId = (p.id || '').trim().toLowerCase().replace(/[^a-z0-9]/g, '');
            return cleanTargetId && pId && pId === cleanTargetId;
          }) || atCoord.find(p => {
            const pName = (p.nama || '').trim().toLowerCase().replace(/[^a-z0-9]/g, '');
            return cleanTargetName && pName && pName === cleanTargetName;
          }) || atCoord[0];
        }
      }

      // Prioritas 2: Match persis ID Pelanggan
      if (!cust) {
        const cleanTargetId = (id || '').trim().toLowerCase().replace(/[^a-z0-9]/g, '');
        if (cleanTargetId && cleanTargetId.length >= 3) {
          cust = S.data.pelanggans.find(p => {
            const pId = (p.id || '').trim().toLowerCase().replace(/[^a-z0-9]/g, '');
            return pId && pId === cleanTargetId;
          });
        }
      }

      // Prioritas 3: Match PERSIS Nama Pelanggan (hanya jika strict exact match nama dan hanya ada 1 orang)
      if (!cust) {
        const cleanTargetName = (title || '').replace(/^[^a-zA-Z0-9]+/, '').trim().toLowerCase().replace(/[^a-z0-9]/g, '');
        if (cleanTargetName && cleanTargetName.length >= 3) {
          const exactNamed = S.data.pelanggans.filter(p => {
            const pName = (p.nama || '').trim().toLowerCase().replace(/[^a-z0-9]/g, '');
            return pName && pName === cleanTargetName;
          });
          if (exactNamed.length === 1) {
            cust = exactNamed[0];
          }
        }
      }

      // Fallback: Jika tidak ditemukan di data lokal, buat objek agar modal tetap otomatis muncul
      if (!cust) {
        cust = {
          id: id || '-',
          nama: (title || '').replace(/^[^a-zA-Z0-9]+/, '').trim() || 'Pelanggan',
          lat: lat,
          lng: lng,
          odp: '-',
          kec: '-',
          alamat: '-'
        };
      }

      // SINKRONKAN STATUS OFFLINE / ONLINE DARI URL PARAMETERS / BOT
      const urlP = new URLSearchParams(window.location.search);
      const urlStatus = urlP.get('status');
      const urlLastOff = urlP.get('last_off');
      const urlRouter = urlP.get('router');
      if (urlStatus === 'offline') {
        cust.isModemDead = true;
        if (!cust.modemData) cust.modemData = {};
        cust.modemData.is_active = false;
        cust.modemData.last_logged_out = urlLastOff || cust.modemData.last_logged_out || 'Hari ini';
        cust.modemData.router_name = urlRouter || cust.modemData.router_name || '-';
      } else if (urlStatus === 'online') {
        cust.isModemDead = false;
        if (!cust.modemData) cust.modemData = {};
        cust.modemData.is_active = true;
        cust.modemData.router_name = urlRouter || cust.modemData.router_name || '-';
      }

      window.gisOpenCustomerDetailModal(cust);
      return;
    } else if (type === 'odp') {
      let odp = S.data.odps.find(o => o.name === title || (id && o.id === id));
      if (!odp) {
        let minDist = Infinity;
        S.data.odps.forEach(o => {
          const d = Math.hypot(o.lat - lat, o.lng - lng);
          if (d < 0.00035 && d < minDist) {
            minDist = d;
            odp = o;
          }
        });
      }
      if (odp) {
        window.gisOpenOdpDetailModal(odp);
        return;
      }
    } else if (type === 'odc') {
      const odc = S.data.odcs.find(o => Math.abs(o.lat - lat) < 0.00015 && Math.abs(o.lng - lng) < 0.00015);
      if (odc) {
        L.popup(POPUP_OPT).setLatLng([odc.lat, odc.lng]).setContent(buildOdcPopupHtml(odc)).openOn(S.map);
        return;
      }
    }
  };

  // Hapus Penanda Pencarian Sementara & Tutup Modal
  window.gisClearSearchPin = function () {
    if (S.layers.searchPin) S.layers.searchPin.clearLayers();
    if (S.map) S.map.closePopup();
    S.selectedTargetCoord = null;
    const modalEl = document.getElementById('gisCustomerCenterModal');
    if (modalEl) {
      modalEl.classList.remove('show');
      modalEl.style.display = 'none';
    }
    if (typeof window.gisRenderPelangganMarkers === 'function') {
      window.gisRenderPelangganMarkers();
    }
  };

  // Alias untuk kompatibilitas
  window.gisSearchQuery = window.gisSearchInput;

  // Tutup search dropdown jika klik di luar
  document.addEventListener('click', function (e) {
    const box = document.querySelector('.gis-search-box');
    const dropdown = document.getElementById('gisSearchResultsDropdown');
    if (box && dropdown && !box.contains(e.target)) {
      dropdown.style.display = 'none';
    }
  });

  // ============================================================================
  // 8. CRUD PELANGGAN, ODP, ODC & OTOMASI PSB (HANYA ADMIN)
  // ============================================================================
  window.gisSetTool = function (toolName) {
    if (!isAdmin()) {
      Swal.fire('Akses Terbatas', 'Fitur edit & gambar hanya dapat digunakan oleh Admin!', 'warning');
      return;
    }

    S.activeTool = (S.activeTool === toolName) ? null : toolName;
    if (!S.activeTool) {
      window.gisCancelConnectDropcore();
    }

    document.querySelectorAll('.gis-tool-btn[data-tool]').forEach(btn => {
      btn.classList.toggle('active', btn.getAttribute('data-tool') === S.activeTool);
    });

    if (S.activeTool) {
      const labels = {
        'add-pelanggan': '👤 Klik di peta pada lokasi rumah pelanggan baru!',
        'add-odp': '📦 Klik di peta pada lokasi tiang ODP baru!',
        'add-odc': '🏢 Klik di peta pada lokasi ODC baru!',
        'draw-cable': '✏️ Klik Pin Pelanggan lalu Pin ODP untuk otomatis membuat dropcore, atau klik peta!',
        'cut-cable': '✂️ Klik pada jalur kabel di peta untuk memotong kabel di titik tersebut!'
      };
      Swal.fire({
        toast: true,
        position: 'top-end',
        icon: 'info',
        title: labels[S.activeTool],
        showConfirmButton: false,
        timer: 3000
      });
    }
  };

  window.gisCopyCoord = function (coordStr) {
    const val = String(coordStr || '').trim();
    if (!val) return;
    const onDone = () => {
      Swal.fire({
        toast: true,
        position: 'top-end',
        icon: 'success',
        title: `📋 Koordinat disalin: ${val}`,
        showConfirmButton: false,
        timer: 2000
      });
    };
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(val).then(onDone).catch(() => {
        const ta = document.createElement('textarea');
        ta.value = val;
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.select();
        try { document.execCommand('copy'); } catch (_) { }
        document.body.removeChild(ta);
        onDone();
      });
    } else {
      const ta = document.createElement('textarea');
      ta.value = val;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      try { document.execCommand('copy'); } catch (_) { }
      document.body.removeChild(ta);
      onDone();
    }
  };

  function handleMapDblClick(e) {
    // Jangan munculkan popup tikor jika klik di atas pin yang sudah ada, popup, atau saat tool aktif
    if (window.__justClickedPin) return;
    if (e && e.originalEvent && e.originalEvent.target && e.originalEvent.target.closest('.leaflet-marker-icon, .leaflet-popup')) return;
    if (S.activeTool || S.pendingMovePin || S.pendingDropcoreCust || S.pendingDropcoreOdp) return;

    const lat = e.latlng.lat;
    const lng = e.latlng.lng;
    const latStr = lat.toFixed(6);
    const lngStr = lng.toFixed(6);
    const coordText = `${latStr}, ${lngStr}`;
    const desaName = getCorrectKecamatan({ lat, lng }) || '-';

    if (S.layers.coordProbe) {
      S.layers.coordProbe.clearLayers();
      L.circleMarker([lat, lng], {
        radius: 13,
        color: '#0ea5e9',
        fillColor: '#38bdf8',
        fillOpacity: 0.22,
        weight: 1.5
      }).addTo(S.layers.coordProbe);
      L.circleMarker([lat, lng], {
        radius: 5.5,
        color: '#ffffff',
        fillColor: '#0284c7',
        fillOpacity: 1,
        weight: 2.5
      }).addTo(S.layers.coordProbe);
    }

    const popup = L.popup({
      autoPan: false,
      closeButton: true,
      className: 'gis-coord-popup',
      offset: L.point(0, -10),
      maxWidth: 300
    })
      .setLatLng([lat, lng])
      .setContent(`
        <div style="font-family:'Inter','Segoe UI',sans-serif; color:#0f172a; background:#ffffff;">
          <div style="background:linear-gradient(135deg,#0f172a 0%,#0369a1 100%); padding:12px 14px 11px; color:#ffffff;">
            <div style="display:flex; align-items:center; gap:7px; padding-right:24px;">
              <span style="width:24px; height:24px; border-radius:8px; background:rgba(56,189,248,0.22); border:1px solid rgba(125,211,252,0.45); display:inline-flex; align-items:center; justify-content:center; font-size:13px;">📍</span>
              <div>
                <div style="font-size:12px; font-weight:800; letter-spacing:0.2px; line-height:1.15;">Koordinat Lokasi</div>
                <div style="font-size:10px; color:#bae6fd; margin-top:2px;">Klik 2× di Peta · Tanpa Pasang Pin</div>
              </div>
            </div>
          </div>

          <div style="padding:12px 14px 13px;">
            <div style="display:flex; align-items:center; justify-content:space-between; background:#f8fafc; border:1px solid #e2e8f0; border-radius:10px; padding:7px 10px; margin-bottom:9px;">
              <span style="font-size:10.5px; font-weight:700; color:#64748b;">🏘️ Desa / Area</span>
              <span style="font-size:11.5px; font-weight:800; color:#0f172a; background:#e0f2fe; color:#0369a1; padding:2px 8px; border-radius:999px;">${escapeHtml(desaName)}</span>
            </div>

            <div style="background:#0f172a; border-radius:10px; padding:9px 11px; margin-bottom:9px; display:flex; align-items:center; justify-content:space-between; gap:8px;">
              <div style="min-width:0;">
                <div style="font-size:9.5px; font-weight:700; color:#94a3b8; text-transform:uppercase; letter-spacing:0.6px; margin-bottom:2px;">GPS (Lat, Lng)</div>
                <div style="font-family:'Consolas','JetBrains Mono',monospace; font-size:12.5px; font-weight:700; color:#38bdf8; user-select:all; white-space:nowrap; overflow:hidden; text-overflow:ellipsis;">${coordText}</div>
              </div>
              <button type="button" onclick="window.gisCopyCoord('${coordText}')" title="Salin Koordinat"
                style="flex-shrink:0; background:rgba(56,189,248,0.18); color:#7dd3fc; border:1px solid rgba(56,189,248,0.45); border-radius:8px; padding:6px 9px; font-size:11px; font-weight:700; cursor:pointer;">
                📋 Copy
              </button>
            </div>

            <div style="display:grid; grid-template-columns:1fr 1fr; gap:6px; margin-bottom:10px;">
              <div style="background:#f8fafc; border:1px solid #e2e8f0; border-radius:8px; padding:5px 8px;">
                <div style="font-size:9.5px; color:#64748b; font-weight:700;">LATITUDE</div>
                <div style="font-family:'Consolas',monospace; font-size:11.5px; font-weight:700; color:#1e293b; user-select:all;">${latStr}</div>
              </div>
              <div style="background:#f8fafc; border:1px solid #e2e8f0; border-radius:8px; padding:5px 8px;">
                <div style="font-size:9.5px; color:#64748b; font-weight:700;">LONGITUDE</div>
                <div style="font-family:'Consolas',monospace; font-size:11.5px; font-weight:700; color:#1e293b; user-select:all;">${lngStr}</div>
              </div>
            </div>

            <div style="display:flex; gap:7px;">
              <button type="button" onclick="window.gisCopyCoord('${coordText}')"
                style="flex:1.25; background:linear-gradient(135deg,#0284c7 0%,#0369a1 100%); color:#ffffff; border:none; border-radius:9px; padding:8px 10px; font-size:11.5px; font-weight:800; cursor:pointer; box-shadow:0 3px 10px rgba(2,132,199,0.28);">
                📋 Salin Koordinat
              </button>
              <a href="https://www.google.com/maps?q=${latStr},${lngStr}" target="_blank" rel="noopener"
                style="flex:0.9; background:#10b981; color:#ffffff; text-decoration:none; border-radius:9px; padding:8px 9px; font-size:11.5px; font-weight:800; display:inline-flex; align-items:center; justify-content:center; gap:4px; box-shadow:0 3px 10px rgba(16,185,129,0.24);">
                🗺️ Maps
              </a>
            </div>
          </div>
        </div>
      `)
      .openOn(S.map);

    popup.on('remove', () => {
      if (S.layers.coordProbe) S.layers.coordProbe.clearLayers();
    });
  }

  function handleMapClick(e) {
    // Jika baru saja mengklik pin marker, JANGAN tutup modal!
    if (window.__justClickedPin) return;

    // Hilangkan modal dan penanda pin target saat klik sembarang tempat kosong di peta
    window.gisCloseCustomerDetailModal();
    if (typeof window.gisClearCableHighlight === 'function') {
      window.gisClearCableHighlight(false);
    }
    if (S.layers.searchPin && S.layers.searchPin.getLayers().length > 0) {
      window.gisClearSearchPin();
    }

    const lat = e.latlng.lat;
    const lng = e.latlng.lng;

    // Jika sedang tidak memakai alat tambah/pindah/gambar kabel: klik 1x jangan munculkan popup tikor (harus klik 2x)
    if (!S.activeTool && !S.pendingMovePin && !S.pendingDropcoreCust && !S.pendingDropcoreOdp) {
      if (S.layers.coordProbe) S.layers.coordProbe.clearLayers();
      return;
    }

    if (!isAdmin()) return;

    if (S.pendingMovePin) {
      const { type, idOrName } = S.pendingMovePin;
      S.pendingMovePin = null;
      removeConnectingBanner();

      let item = null;
      if (type === 'pelanggan') item = S.data.pelanggans.find(p => p.id === idOrName || p.nama === idOrName);
      else if (type === 'odp') item = S.data.odps.find(o => o.name === idOrName || o.id === idOrName);
      else if (type === 'odc') item = S.data.odcs.find(o => o.name === idOrName || o.id === idOrName);
      else if (type === 'lainnya') item = S.data.lainnya.find(l => l.nama === idOrName || l.id === idOrName);

      if (item) {
        const oldLat = item.lat;
        const oldLng = item.lng;
        item.lat = lat;
        item.lng = lng;

        // Pindahkan HANYA pin saja; jalur kabel dibiarkan tetap di posisi semula!
        saveLocalData();
        populateDesaFilter();
        renderAllLayers();

        Swal.fire({
          icon: 'success',
          title: '📍 Lokasi Pin Dipindahkan!',
          text: `Posisi ${item.name || item.nama} diperbarui ke (${lat.toFixed(6)}, ${lng.toFixed(6)}). Jalur kabel tetap di posisi semula.`,
          timer: 2200,
          showConfirmButton: false
        });
      }
      return;
    }

    if (S.activeTool === 'add-pelanggan') {
      window.gisOpenModalTambahPelanggan(lat, lng);
      window.gisSetTool(null);
    } else if (S.activeTool === 'add-odp') {
      window.gisOpenModalTambahOdp(lat, lng);
      window.gisSetTool(null);
    } else if (S.activeTool === 'add-odc') {
      window.gisOpenModalTambahOdc(lat, lng);
      window.gisSetTool(null);
    } else if (S.activeTool === 'draw-cable') {
      handleDrawCableClick(lat, lng);
    } else if (S.activeTool === 'cut-cable') {
      window.gisFindAndCutCableNear(lat, lng);
    }
  }

  // Modal Tambah Pelanggan + OTOMATIS TARIK KABEL (RINGAN & CEPAT)
  window.gisOpenModalTambahPelanggan = function (lat, lng) {
    const odpsWithDist = S.data.odps.map(o => ({
      name: o.name,
      dist: Math.round(calcDistM(lat, lng, o.lat, o.lng))
    })).sort((a, b) => a.dist - b.dist);

    // Ambil 30 ODP terdekat agar modal terbuka instan (<10ms)
    const closestOdps = odpsWithDist.slice(0, 30);
    const odpOptions = closestOdps.map((o, idx) => `
      <option value="${escapeHtml(o.name)}" ${idx === 0 ? 'selected' : ''}>
        ${escapeHtml(o.name)} (${o.dist} meter) ${idx === 0 ? '⭐ Terdekat' : ''}
      </option>
    `).join('');

    const defaultKec = getCorrectKecamatan({ lat, lng, odp: closestOdps[0]?.name });
    const kecList = getUniqueDesaList();
    if (defaultKec && defaultKec !== '-' && !kecList.includes(defaultKec)) kecList.unshift(defaultKec);
    const kecOptions = kecList.map(k => `
      <option value="${escapeHtml(k)}" ${k === defaultKec ? 'selected' : ''}>${escapeHtml(k)}</option>
    `).join('');

    Swal.fire({
      title: '👤 Pasang Baru (PSB)',
      html: `
        <div style="text-align:left; font-size:13px;">
          <div style="margin-bottom:8px;">
            <label style="font-weight:700;">Nama Pelanggan <span style="color:#dc2626;">*</span></label>
            <input type="text" id="swalCustNama" class="swal2-input" placeholder="Nama Pelanggan" style="width:100%; margin:4px 0;">
          </div>
          <div style="margin-bottom:8px;">
            <label style="font-weight:700;">ID Pelanggan (Opsional)</label>
            <input type="text" id="swalCustId" class="swal2-input" placeholder="ID Pelanggan" style="width:100%; margin:4px 0;">
          </div>
          <div style="margin-bottom:8px;">
            <label style="font-weight:700;">ODP Tujuan (Otomatis Tarik Dropcore) <span style="color:#dc2626;">*</span></label>
            <select id="swalCustOdp" class="swal2-select" style="width:100%; margin:4px 0; display:block;" onchange="
              const autoKec = window.gisGetCorrectKecamatan ? window.gisGetCorrectKecamatan({ odp: this.value, lat: ${lat}, lng: ${lng} }) : '';
              if (autoKec) {
                const kSel = document.getElementById('swalCustKec');
                if (kSel) kSel.value = autoKec;
              }
            ">
              ${odpOptions}
            </select>
          </div>
          <div style="margin-bottom:8px;">
            <label style="font-weight:700;">Desa</label>
            <select id="swalCustKec" class="swal2-select" style="width:100%; margin:4px 0; display:block;">
              ${kecOptions}
            </select>
          </div>
          <div style="font-size:11px; color:#64748b;">Koordinat: <b>${lat.toFixed(6)}, ${lng.toFixed(6)}</b></div>
        </div>
      `,
      confirmButtonText: '⚡ Simpan & Tarik Dropcore',
      cancelButtonText: 'Batal',
      showCancelButton: true,
      confirmButtonColor: '#2563eb',
      preConfirm: () => {
        const nama = document.getElementById('swalCustNama').value.trim();
        const id = document.getElementById('swalCustId').value.trim();
        const odp = document.getElementById('swalCustOdp').value;
        const kec = document.getElementById('swalCustKec').value;
        if (!nama) {
          Swal.showValidationMessage('Nama pelanggan wajib diisi!');
          return false;
        }
        return { nama, id, odp, kec, lat, lng };
      }
    }).then(res => {
      if (res.isConfirmed && res.value) {
        const c = res.value;
        const newCust = {
          id: c.id || ('plg_' + Date.now()),
          nama: c.nama.toUpperCase(),
          lat: c.lat,
          lng: c.lng,
          odp: c.odp,
          desa: c.kec,
          kec: c.kec,
          alamat: c.kec,
          hasDropcore: true
        };
        S.data.pelanggans.push(newCust);

        // OTOMATIS TARIK KABEL DROPCORE KE ODP
        const targetOdp = S.data.odps.find(o => o.name === c.odp);
        if (targetOdp) {
          const newDropLine = {
            id: 'drop_' + Date.now(),
            name: `${c.nama} -> ${targetOdp.name}`,
            coords: [
              [c.lat, c.lng],
              [targetOdp.lat, targetOdp.lng]
            ]
          };
          S.data.dropLines.push(newDropLine);
          S.lastAddedCableId = newDropLine.id;
          S.lastAddedCableType = 'dropcore';
        }

        saveLocalData();
        populateDesaFilter();
        renderAllLayers();
        Swal.fire({ icon: 'success', title: 'Pelanggan & Dropcore Berhasil Ditambahkan!', timer: 2000, showConfirmButton: false });
      }
    });
  };

  // Tambah ODP Baru
  window.gisOpenModalTambahOdp = function (lat, lng) {
    const defaultOdpDesa = getCorrectKecamatan({ lat, lng }) || 'DESA SUKODONO';
    Swal.fire({
      title: '📦 Tambah ODP Baru',
      html: `
        <div style="text-align:left; font-size:13px;">
          <label style="font-weight:700;">Nama / Label ODP <span style="color:#dc2626;">*</span></label>
          <input type="text" id="swalOdpNama" class="swal2-input" placeholder="Contoh: ODP-KT-001/009" style="width:100%; margin:4px 0 10px;">
          <label style="font-weight:700;">Desa</label>
          <input type="text" id="swalOdpKec" class="swal2-input" value="${escapeHtml(defaultOdpDesa)}" style="width:100%; margin:4px 0;">
        </div>
      `,
      confirmButtonText: 'Simpan ODP',
      showCancelButton: true,
      confirmButtonColor: '#dc2626',
      preConfirm: () => {
        const name = document.getElementById('swalOdpNama').value.trim();
        const kec = document.getElementById('swalOdpKec').value.trim();
        if (!name) {
          Swal.showValidationMessage('Nama ODP wajib diisi!');
          return false;
        }
        return { name: name.toUpperCase(), kec, lat, lng };
      }
    }).then(res => {
      if (res.isConfirmed && res.value) {
        S.data.odps.push({
          id: 'odp_' + Date.now(),
          name: res.value.name,
          lat: res.value.lat,
          lng: res.value.lng,
          desa: res.value.kec,
          kec: res.value.kec
        });
        saveLocalData();
        populateDesaFilter();
        renderAllLayers();
      }
    });
  };

  // Tambah ODC Baru
  window.gisOpenModalTambahOdc = function (lat, lng) {
    const defaultOdcDesa = getCorrectKecamatan({ lat, lng }) || 'DESA SUKODONO';
    Swal.fire({
      title: '🏢 Tambah ODC Baru',
      html: `
        <div style="text-align:left; font-size:13px;">
          <label style="font-weight:700;">Nama ODC <span style="color:#dc2626;">*</span></label>
          <input type="text" id="swalOdcNama" class="swal2-input" placeholder="Contoh: ODC-SKDN/03" style="width:100%; margin:4px 0 10px;">
          <label style="font-weight:700;">Desa</label>
          <input type="text" id="swalOdcKec" class="swal2-input" value="${escapeHtml(defaultOdcDesa)}" style="width:100%; margin:4px 0;">
        </div>
      `,
      confirmButtonText: 'Simpan ODC',
      showCancelButton: true,
      confirmButtonColor: '#d97706',
      preConfirm: () => {
        const name = document.getElementById('swalOdcNama').value.trim();
        const kec = document.getElementById('swalOdcKec').value.trim();
        if (!name) {
          Swal.showValidationMessage('Nama ODC wajib diisi!');
          return false;
        }
        return { name: name.toUpperCase(), kec, lat, lng };
      }
    }).then(res => {
      if (res.isConfirmed && res.value) {
        S.data.odcs.push({
          id: 'odc_' + Date.now(),
          name: res.value.name,
          lat: res.value.lat,
          lng: res.value.lng,
          desa: res.value.kec,
          kec: res.value.kec
        });
        saveLocalData();
        populateDesaFilter();
        renderAllLayers();
      }
    });
  };

  // Tool Tarik Kabel Manual
  function handleDrawCableClick(lat, lng) {
    S.drawPoints.push([lat, lng]);

    if (S.drawPoints.length === 1) {
      Swal.fire({
        toast: true,
        position: 'top-end',
        icon: 'info',
        title: 'Titik awal diset. Klik titik tujuan kabel!',
        showConfirmButton: false,
        timer: 3000
      });
      return;
    }

    if (S.drawPoints.length >= 2) {
      const coords = [...S.drawPoints];
      S.drawPoints = [];
      window.gisSetTool(null);

      Swal.fire({
        title: 'Tarik Jalur Kabel Baru',
        html: `
          <div style="text-align:left; font-size:13px;">
            <label style="font-weight:700;">Nama Kabel:</label>
            <input type="text" id="swalCableName" class="swal2-input" value="Jalur Baru" style="width:100%; margin:4px 0 10px;">
            <label style="font-weight:700;">Jenis Kabel:</label>
            <select id="swalCableType" class="swal2-select" style="width:100%; margin:4px 0 10px; display:block;">
              <option value="dropcore">🟡 Drop Core (Kuning)</option>
              <option value="distribusi">🔴 Distribusi (Merah)</option>
              <option value="feeder">🔵 Feeder (Biru)</option>
            </select>
          </div>
        `,
        confirmButtonText: 'Simpan Kabel',
        showCancelButton: true,
        preConfirm: () => {
          return {
            name: document.getElementById('swalCableName').value.trim() || 'Jalur Baru',
            type: document.getElementById('swalCableType').value,
            coords
          };
        }
      }).then(res => {
        if (res.isConfirmed && res.value) {
          const l = {
            id: 'line_' + Date.now(),
            name: res.value.name,
            coords: res.value.coords
          };
          if (res.value.type === 'feeder') S.data.feederLines.push(l);
          else if (res.value.type === 'distribusi') S.data.distLines.push(l);
          else S.data.dropLines.push(l);

          S.lastAddedCableId = l.id;
          S.lastAddedCableType = res.value.type;

          saveLocalData();
          populateDesaFilter();
          renderAllLayers();
          Swal.fire({ icon: 'success', title: 'Kabel Berhasil Disimpan!', timer: 1800, showConfirmButton: false });
        }
      });
    }
  }

  // ============================================================================
  // EDIT & DELETE PIN UNIVERSAL (PELANGGAN, ODP, ODC) + KABEL MENGIKUTI POSISI PIN
  // ============================================================================

  // 1. UPDATE TITIK KOORDINAT KABEL YANG TERHUBUNG (KABEL MENGIKUTI LOKASI PIN)
  function moveConnectedCables(oldLat, oldLng, newLat, newLng, pinName) {
    const THRESHOLD = 0.00018; // Toleransi radius ~18 meter

    let movedCount = 0;
    const updateCoordsInList = (list) => {
      list.forEach(line => {
        if (!line.coords || !Array.isArray(line.coords)) return;
        line.coords.forEach(pt => {
          if (Array.isArray(pt) && pt.length >= 2) {
            const d = Math.abs(pt[0] - oldLat) + Math.abs(pt[1] - oldLng);
            if (d < THRESHOLD) {
              pt[0] = newLat;
              pt[1] = newLng;
              movedCount++;
            }
          }
        });
      });
    };

    updateCoordsInList(S.data.feederLines);
    updateCoordsInList(S.data.distLines);
    updateCoordsInList(S.data.dropLines);
    console.log(`[MAP GIS] Memindahkan ${movedCount} titik ujung kabel mengikuti pin ${pinName}.`);
  }

  // 2. TRANSFORMASI TIPE PIN OTOMATIS BERDASARKAN NAMA / LABEL
  function transformPinType(item, currentType, newName, newLat, newLng, newId = null) {
    const upper = newName.trim().toUpperCase();
    let targetType = 'pelanggan';
    if (upper.startsWith('ODC') || upper.includes('ODC-') || upper.includes('ODC/')) {
      targetType = 'odc';
    } else if (upper.startsWith('ODP') || upper.startsWith('LMJ/') || upper.includes('ODP-') || upper.includes('ODP/')) {
      targetType = 'odp';
    } else if (upper.startsWith('TIANG') || upper.startsWith('SLACK') || upper.startsWith('COLE') || upper.startsWith('CLOSURE')) {
      targetType = 'lainnya';
    }

    const oldLat = item.lat;
    const oldLng = item.lng;
    const finalLat = typeof newLat === 'number' && !isNaN(newLat) ? newLat : oldLat;
    const finalLng = typeof newLng === 'number' && !isNaN(newLng) ? newLng : oldLng;

    // Pindahkan HANYA pin saja; jalur kabel tidak ikut ditarik/dipindah!

    const resolvedDesa = getCorrectKecamatan({ lat: finalLat, lng: finalLng, odp: item.odp || upper, kec: item.kec, desa: item.desa }) || 'DESA SUKODONO';
    let activePin = item;

    // Jika jenis pin berubah (contoh: dari ODP jadi ODC atau dari Pelanggan jadi ODP/ODC)
    if (targetType !== currentType) {
      if (currentType === 'odc') S.data.odcs = S.data.odcs.filter(x => x !== item);
      else if (currentType === 'odp') S.data.odps = S.data.odps.filter(x => x !== item);
      else if (currentType === 'pelanggan') S.data.pelanggans = S.data.pelanggans.filter(x => x !== item);
      else if (currentType === 'lainnya') S.data.lainnya = S.data.lainnya.filter(x => x !== item);

      if (targetType === 'odc') {
        const finalName = upper.startsWith('ODC') ? upper : ('ODC-' + upper);
        activePin = {
          id: item.id || ('odc_' + Date.now()),
          name: finalName,
          lat: finalLat,
          lng: finalLng,
          desa: resolvedDesa,
          kec: resolvedDesa
        };
        S.data.odcs.push(activePin);
        Swal.fire({ icon: 'success', title: 'Berubah Menjadi Pin ODC!', text: `Pin "${finalName}" berhasil diubah menjadi ODC.`, timer: 2200, showConfirmButton: false });
      } else if (targetType === 'odp') {
        const finalName = (upper.startsWith('ODP') || upper.startsWith('LMJ/')) ? upper : ('ODP-' + upper);
        activePin = {
          id: item.id || ('odp_' + Date.now()),
          name: finalName,
          lat: finalLat,
          lng: finalLng,
          desa: resolvedDesa,
          kec: resolvedDesa
        };
        S.data.odps.push(activePin);
        Swal.fire({ icon: 'success', title: 'Berubah Menjadi Pin ODP!', text: `Pin "${finalName}" berhasil diubah menjadi ODP.`, timer: 2200, showConfirmButton: false });
      } else if (targetType === 'pelanggan') {
        const finalCustId = (newId !== null && String(newId).trim()) ? String(newId).trim().toUpperCase() : (item.id || ('plg_' + Date.now()));
        activePin = {
          id: finalCustId,
          nama: upper,
          lat: finalLat,
          lng: finalLng,
          odp: item.odp || '-',
          desa: resolvedDesa,
          kec: resolvedDesa,
          alamat: item.alamat || '-',
          hasDropcore: item.hasDropcore || false
        };
        S.data.pelanggans.push(activePin);
        Swal.fire({ icon: 'success', title: 'Berubah Menjadi Pin Pelanggan!', text: `Pin "${upper}" berhasil diubah menjadi Pelanggan.`, timer: 2200, showConfirmButton: false });
      } else if (targetType === 'lainnya') {
        activePin = {
          id: item.id || ('lainnya_' + Date.now()),
          nama: upper,
          lat: finalLat,
          lng: finalLng,
          type: 'Infrastruktur',
          desa: resolvedDesa,
          kec: resolvedDesa
        };
        S.data.lainnya.push(activePin);
      }
    } else {
      // Tipe sama, perbarui data nama & koordinat
      if (currentType === 'odc' || currentType === 'odp') item.name = upper;
      else if (currentType === 'pelanggan') {
        item.nama = upper;
        if (newId !== null) {
          const trimmedId = String(newId).trim().toUpperCase();
          item.id = trimmedId ? trimmedId : '';
        }
      }
      else if (currentType === 'lainnya') item.nama = upper;
      item.lat = finalLat;
      item.lng = finalLng;
      item.desa = resolvedDesa;
      item.kec = resolvedDesa;
      Swal.fire({ icon: 'success', title: 'Perubahan Disimpan!', timer: 1400, showConfirmButton: false });
    }

    saveLocalData();
    if (currentType === 'pelanggan' || targetType === 'pelanggan') {
      if (Array.isArray(window.allModemList) && window.allModemList.length > 0) {
        applyModemClientsToMap(window.allModemList);
      }
      if (typeof syncModemStatusWithMap === 'function') {
        syncModemStatusWithMap();
      }
    }
    renderAllLayers();

    // Langsung perbarui popup pin yang sedang terbuka di layar (0ms, tanpa perlu tutup-buka ulang!)
    if (targetType === 'pelanggan' && activePin && typeof window.gisOpenCustomerDetailModal === 'function') {
      window.gisOpenCustomerDetailModal(activePin);
    } else if (targetType === 'odp' && activePin && typeof window.gisOpenOdpDetailModal === 'function') {
      window.gisOpenOdpDetailModal(activePin);
    } else if (S.map) {
      S.map.closePopup();
    }
  }

  // 3. UNIVERSAL PIN EDIT MODAL (PELANGGAN, ODP, ODC, LAINNYA)
  window.gisEditAnyPin = function (type, idOrName, lat, lng) {
    if (!isAdmin()) return;

    let item = null;
    const targetStr = decodeHtmlEntities(String(idOrName || '')).trim();
    const cleanTarget = targetStr.replace(/[^a-z0-9]/gi, '').toLowerCase();

    if (type === 'pelanggan') {
      // PRIORITAS 0: Gunakan referensi objek pin PERSIS yang sedang dibuka popup-nya (anti salah sasaran pada pin dobel!)
      const nLat = lat != null ? parseFloat(lat) : NaN;
      const nLng = lng != null ? parseFloat(lng) : NaN;
      if (S.lastTargetCust && S.data.pelanggans.includes(S.lastTargetCust)) {
        const ref = S.lastTargetCust;
        const coordOk = isNaN(nLat) || isNaN(nLng) || Math.hypot(ref.lat - nLat, ref.lng - nLng) < 0.00005;
        const idOrNameOk = !targetStr || String(ref.id || '') === targetStr || String(ref.nama || '') === targetStr || decodeHtmlEntities(ref.nama || '') === targetStr;
        if (coordOk && idOrNameOk) {
          item = ref;
        }
      }

      // PRIORITAS 1: Cocokkan koordinat (lat, lng) + ID/Nama yang paling persis
      if (!item && !isNaN(nLat) && !isNaN(nLng)) {
        let bestScore = -1;
        let bestDist = Infinity;
        let best = null;
        S.data.pelanggans.forEach(p => {
          if (!p) return;
          const d = Math.hypot(p.lat - nLat, p.lng - nLng);
          if (d >= 0.0002) return;
          let score = 0;
          if (targetStr && String(p.id || '') === targetStr) score += 10;
          if (targetStr && (String(p.nama || '') === targetStr || decodeHtmlEntities(p.nama || '') === targetStr)) score += 5;
          if (score > bestScore || (score === bestScore && d < bestDist)) {
            bestScore = score;
            bestDist = d;
            best = p;
          }
        });
        if (best) item = best;
      }

      // Fallback via ID / Nama hanya jika koordinat tidak tersedia
      if (!item) {
        item = S.data.pelanggans.find(p => {
          if (!p) return false;
          if (p.id && (p.id === targetStr || p.id.toLowerCase() === cleanTarget || p.id.replace(/[^a-z0-9]/gi, '').toLowerCase() === cleanTarget)) return true;
          if (p.nama && (p.nama === targetStr || decodeHtmlEntities(p.nama) === targetStr)) return true;
          const pCleanNama = decodeHtmlEntities(p.nama || '').trim().toLowerCase();
          return pCleanNama && (pCleanNama === cleanTarget || pCleanNama.replace(/[^a-z0-9]/gi, '') === cleanTarget);
        });
      }
    } else if (type === 'odp') {
      item = S.data.odps.find(o => o.name === targetStr || o.id === targetStr || (o.name && decodeHtmlEntities(o.name) === targetStr));
      if (!item && lat != null && lng != null) {
        const nLat = parseFloat(lat);
        const nLng = parseFloat(lng);
        if (!isNaN(nLat) && !isNaN(nLng)) {
          let minD = Infinity;
          let best = null;
          S.data.odps.forEach(o => {
            const d = Math.hypot(o.lat - nLat, o.lng - nLng);
            if (d < 0.001 && d < minD) { minD = d; best = o; }
          });
          if (best) item = best;
        }
      }
    } else if (type === 'odc') {
      item = S.data.odcs.find(o => o.name === targetStr || o.id === targetStr || (o.name && decodeHtmlEntities(o.name) === targetStr));
      if (!item && lat != null && lng != null) {
        const nLat = parseFloat(lat);
        const nLng = parseFloat(lng);
        if (!isNaN(nLat) && !isNaN(nLng)) {
          let minD = Infinity;
          let best = null;
          S.data.odcs.forEach(o => {
            const d = Math.hypot(o.lat - nLat, o.lng - nLng);
            if (d < 0.001 && d < minD) { minD = d; best = o; }
          });
          if (best) item = best;
        }
      }
    } else if (type === 'lainnya') {
      item = S.data.lainnya.find(l => l.nama === targetStr || l.id === targetStr || (l.nama && decodeHtmlEntities(l.nama) === targetStr));
      if (!item && lat != null && lng != null) {
        const nLat = parseFloat(lat);
        const nLng = parseFloat(lng);
        if (!isNaN(nLat) && !isNaN(nLng)) {
          let minD = Infinity;
          let best = null;
          S.data.lainnya.forEach(l => {
            const d = Math.hypot(l.lat - nLat, l.lng - nLng);
            if (d < 0.001 && d < minD) { minD = d; best = l; }
          });
          if (best) item = best;
        }
      }
    }

    if (!item) {
      Swal.fire('Error', 'Data pin tidak ditemukan!', 'error');
      return;
    }

    const currentName = item.name || item.nama || '';
    const currentId = (item.id && !item.id.startsWith('plg_') && item.id !== '-') ? String(item.id).toUpperCase() : (item.id || '');
    const currentLat = item.lat;
    const currentLng = item.lng;

    Swal.fire({
      title: `✏️ Edit Pin (${type.toUpperCase()})`,
      html: `
        <div style="text-align:left; font-size:13px; color:#1e293b;">
          ${type === 'pelanggan' ? `
            <div style="margin-bottom:8px;">
              <label style="font-weight:700; color:#1e293b;">ID Pelanggan:</label>
              <input type="text" id="swalEditPinId" class="swal2-input" value="${escapeHtml(currentId)}" placeholder="Contoh: 1510/RTL/KT-034/005" style="width:100%; margin:4px 0; text-transform:uppercase; font-family:'Consolas','Courier New',monospace; font-weight:700; letter-spacing:0.3px;">
              <div style="font-size:11px; color:#64748b; margin-top:2px;">
                💡 Masukkan ID Pelanggan MikroTik / Billing untuk sinkronisasi status modem & ODP.
              </div>
            </div>
          ` : ''}

          <div style="margin-bottom:8px;">
            <label style="font-weight:700;">Nama / Label Pin:</label>
            <input type="text" id="swalEditPinName" class="swal2-input" value="${escapeHtml(currentName)}" style="width:100%; margin:4px 0;">
            <div style="font-size:11px; color:#64748b; margin-top:2px;">
              💡 <b>Auto-Convert:</b> Awali dengan <b>ODC-</b> untuk Pin ODC, <b>ODP-</b> untuk Pin ODP, atau nama biasa untuk Pelanggan.
            </div>
          </div>

          ${type === 'pelanggan' ? `
            <div style="margin-bottom:8px;">
              <label style="font-weight:700;">ODP Terhubung:</label>
              <input type="text" id="swalEditPinOdp" class="swal2-input" value="${escapeHtml(item.odp || '-')}" style="width:100%; margin:4px 0;">
            </div>
            <div style="margin-bottom:8px;">
              <label style="font-weight:700;">Alamat / Desa:</label>
              <input type="text" id="swalEditPinAlamat" class="swal2-input" value="${escapeHtml((item.alamat && item.alamat !== '-') ? item.alamat : (getCorrectKecamatan(item) || '-'))}" style="width:100%; margin:4px 0;">
            </div>
          ` : ''}

          <div style="margin-bottom:8px; background:#f8fafc; border:1px solid #e2e8f0; border-radius:8px; padding:6px 10px;">
            <label style="font-weight:700; font-size:11px; color:#475569;">Paste Koordinat Bebas (DMS / Google Maps / Koma):</label>
            <input type="text" id="swalEditPinQuickCoord" placeholder="Contoh: 8°04'32.3&quot;S 113°14'42.3&quot;E atau -8,125..., 113,230..."
              oninput="window.gisQuickParseCoordInput(this.value)"
              class="swal2-input" style="width:100%; margin:4px 0; font-size:11px; padding:6px 8px; height:auto;">
            <div style="font-size:10px; color:#64748b;">Mendukung format DMS, desimal koma, dan link Google Maps.</div>
          </div>

          <div style="display:flex; gap:8px; margin-bottom:8px;">
            <div style="flex:1;">
              <label style="font-weight:700; font-size:11.5px;">Latitude:</label>
              <input type="number" step="any" id="swalEditPinLat" class="swal2-input" value="${currentLat.toFixed(6)}" style="width:100%; margin:4px 0; font-family:monospace; font-size:12px;">
            </div>
            <div style="flex:1;">
              <label style="font-weight:700; font-size:11.5px;">Longitude:</label>
              <input type="number" step="any" id="swalEditPinLng" class="swal2-input" value="${currentLng.toFixed(6)}" style="width:100%; margin:4px 0; font-family:monospace; font-size:12px;">
            </div>
          </div>

          <button type="button" onclick="window.gisPickNewLocation('${type}', '${escapeHtml(idOrName)}')"
            style="width:100%; padding:8px 12px; background:#eff6ff; color:#1d4ed8; border:1.5px solid #93c5fd; border-radius:8px; font-size:12px; font-weight:800; cursor:pointer; display:flex; align-items:center; justify-content:center; gap:6px; margin-top:4px;">
            <i class="fas fa-crosshairs"></i> 📍 Geser / Pilih Posisi Baru di Peta
          </button>
        </div>
      `,
      showCancelButton: true,
      confirmButtonText: '💾 Simpan Perubahan',
      cancelButtonText: 'Batal',
      confirmButtonColor: '#2563eb',
      preConfirm: () => {
        const nameVal = document.getElementById('swalEditPinName').value.trim();
        let latVal = parseFloat(document.getElementById('swalEditPinLat').value);
        let lngVal = parseFloat(document.getElementById('swalEditPinLng').value);

        const quickEl = document.getElementById('swalEditPinQuickCoord');
        if (quickEl && quickEl.value.trim()) {
          const parsed = parseCoordinates(quickEl.value.trim());
          if (parsed) {
            latVal = parsed.lat;
            lngVal = parsed.lng;
          }
        }
        if (!nameVal) {
          Swal.showValidationMessage('Nama / label pin tidak boleh kosong!');
          return false;
        }
        if (isNaN(latVal) || isNaN(lngVal)) {
          Swal.showValidationMessage('Koordinat latitude dan longitude tidak valid!');
          return false;
        }
        return {
          name: nameVal,
          lat: latVal,
          lng: lngVal,
          id: document.getElementById('swalEditPinId') ? document.getElementById('swalEditPinId').value.trim().toUpperCase() : null,
          odp: document.getElementById('swalEditPinOdp') ? document.getElementById('swalEditPinOdp').value.trim() : null,
          alamat: document.getElementById('swalEditPinAlamat') ? document.getElementById('swalEditPinAlamat').value.trim() : null
        };
      }
    }).then(res => {
      if (res.isConfirmed && res.value) {
        if (type === 'pelanggan' && item) {
          if (res.value.id !== null) {
            item.id = res.value.id ? res.value.id : (item.id || ('plg_' + Date.now()));
          }
          if (res.value.odp !== null) item.odp = res.value.odp;
          if (res.value.alamat !== null) item.alamat = res.value.alamat;
        }
        transformPinType(item, type, res.value.name, res.value.lat, res.value.lng, res.value.id);
      }
    });
  };

  window.gisQuickParseCoordInput = function (val) {
    const c = parseCoordinates(val);
    if (c) {
      const latEl = document.getElementById('swalEditPinLat');
      const lngEl = document.getElementById('swalEditPinLng');
      if (latEl) latEl.value = c.lat.toFixed(6);
      if (lngEl) lngEl.value = c.lng.toFixed(6);
    }
  };

  window.gisEditPelanggan = (id, lat, lng) => window.gisEditAnyPin('pelanggan', id, lat, lng);
  window.gisEditOdp = (name, lat, lng) => window.gisEditAnyPin('odp', name, lat, lng);
  window.gisEditOdc = (name, lat, lng) => window.gisEditAnyPin('odc', name, lat, lng);

  // 4. PICK NEW LOCATION ON MAP (GESER POSISI PIN)
  window.gisPickNewLocation = function (type, idOrName) {
    if (!isAdmin()) return;
    if (S.map) S.map.closePopup();
    Swal.close();

    S.pendingMovePin = { type, idOrName };

    showDropcoreConnectingBanner(`📍 <b>Pindah Lokasi:</b> Klik posisi baru di peta untuk memindahkan pin!`);
  };

  // 5. HAPUS PIN TANPA MEMUTUS / MEMINDAHKAN JALUR KABEL
  window.gisDeletePelanggan = function (identifier, lat, lng) {
    if (!isAdmin()) return;
    const targetStr = decodeHtmlEntities(String(identifier || '')).trim();
    const cleanTarget = targetStr.replace(/[^a-z0-9]/gi, '').toLowerCase();

    let target = null;
    const nLat = lat != null ? parseFloat(lat) : NaN;
    const nLng = lng != null ? parseFloat(lng) : NaN;

    // PRIORITAS 0: Hapus PERSIS objek pin yang sedang dibuka popup-nya (anti salah hapus pada pin dobel!)
    if (S.lastTargetCust && S.data.pelanggans.includes(S.lastTargetCust)) {
      const ref = S.lastTargetCust;
      const coordOk = isNaN(nLat) || isNaN(nLng) || Math.hypot(ref.lat - nLat, ref.lng - nLng) < 0.00005;
      const idOrNameOk = !targetStr || String(ref.id || '') === targetStr || String(ref.nama || '') === targetStr || decodeHtmlEntities(ref.nama || '') === targetStr;
      if (coordOk && idOrNameOk) {
        target = ref;
      }
    }

    // PRIORITAS 1: Cocokkan koordinat (lat, lng) + ID/Nama yang paling persis
    if (!target && !isNaN(nLat) && !isNaN(nLng)) {
      let bestScore = -1;
      let bestDist = Infinity;
      let best = null;
      S.data.pelanggans.forEach(p => {
        if (!p) return;
        const d = Math.hypot(p.lat - nLat, p.lng - nLng);
        if (d >= 0.0002) return;
        let score = 0;
        if (targetStr && String(p.id || '') === targetStr) score += 10;
        if (targetStr && (String(p.nama || '') === targetStr || decodeHtmlEntities(p.nama || '') === targetStr)) score += 5;
        if (score > bestScore || (score === bestScore && d < bestDist)) {
          bestScore = score;
          bestDist = d;
          best = p;
        }
      });
      if (best) target = best;
    }

    // Fallback via ID / Nama hanya jika koordinat tidak tersedia
    if (!target) {
      target = S.data.pelanggans.find(p => {
        if (!p) return false;
        if (p.id && (p.id === targetStr || p.id.toLowerCase() === cleanTarget || p.id.replace(/[^a-z0-9]/gi, '').toLowerCase() === cleanTarget)) return true;
        if (p.nama && (p.nama === targetStr || decodeHtmlEntities(p.nama) === targetStr)) return true;
        const pCleanNama = decodeHtmlEntities(p.nama || '').trim().toLowerCase();
        return pCleanNama && (pCleanNama === cleanTarget || pCleanNama.replace(/[^a-z0-9]/gi, '') === cleanTarget);
      });
    }

    const dispName = target ? (target.nama || target.id) : identifier;
    const dispId = target && target.id && !String(target.id).startsWith('plg_') && target.id !== '-' ? target.id : '(Tanpa ID)';
    const dispOdp = target && target.odp ? target.odp : '-';
    Swal.fire({
      title: 'Hapus Pelanggan?',
      html: `Hapus <b>${escapeHtml(dispName)}</b><br><span style="font-size:12px;color:#475569;">ID: <b>${escapeHtml(dispId)}</b> &bull; ODP: <b>${escapeHtml(dispOdp)}</b></span><br><br><span style="font-size:11.5px;color:#64748b;">Kabel yang terhubung tetap aman di posisinya (bisa dibatalkan lewat tombol Undo).</span>`,
      icon: 'warning',
      showCancelButton: true,
      confirmButtonColor: '#dc2626',
      confirmButtonText: 'Ya, Hapus Pin Ini!'
    }).then(res => {
      if (res.isConfirmed) {
        if (target) {
          S.data.pelanggans = S.data.pelanggans.filter(p => p !== target);
        } else {
          S.data.pelanggans = S.data.pelanggans.filter(p => p.id !== identifier && p.nama !== identifier);
        }
        S.selectedTargetCoord = null;
        S.lastTargetCust = null;
        if (typeof window.gisCloseCustomerDetailModal === 'function') window.gisCloseCustomerDetailModal();
        if (S.layers.searchPin) S.layers.searchPin.clearLayers();
        if (S.map) S.map.closePopup();

        saveLocalData();
        populateDesaFilter();
        renderAllLayers();

        Swal.fire({
          toast: true,
          position: 'top-end',
          icon: 'success',
          title: `🗑️ ${dispName} (${dispId}) dihapus`,
          showConfirmButton: false,
          timer: 1800
        });
      }
    });
  };

  window.gisDeleteOdp = function (odpName) {
    if (!isAdmin()) return;
    Swal.fire({
      title: 'Hapus ODP?',
      text: `Hapus ${odpName}? Jalur kabel distribusi dan dropcore akan tetap terhubung di posisinya.`,
      icon: 'warning',
      showCancelButton: true,
      confirmButtonColor: '#dc2626',
      confirmButtonText: 'Ya, Hapus!'
    }).then(res => {
      if (res.isConfirmed) {
        S.data.odps = S.data.odps.filter(o => o.name !== odpName);
        saveLocalData();
        populateDesaFilter();
        renderAllLayers();
      }
    });
  };

  window.gisDeleteOdc = function (odcName) {
    if (!isAdmin()) return;
    Swal.fire({
      title: 'Hapus ODC?',
      text: `Hapus ${odcName}? Jalur kabel feeder dan distribusi akan tetap terhubung di posisinya.`,
      icon: 'warning',
      showCancelButton: true,
      confirmButtonColor: '#dc2626',
      confirmButtonText: 'Ya, Hapus!'
    }).then(res => {
      if (res.isConfirmed) {
        S.data.odcs = S.data.odcs.filter(o => o.name !== odcName);
        saveLocalData();
        populateDesaFilter();
        renderAllLayers();
      }
    });
  };

  // ============================================================================
  // GESER JALUR / UJUNG KABEL SECARA INTERAKTIF (DRAGGABLE VERTICES)
  // ============================================================================
  window.gisStartEditCablePoints = function (lineId, cableType) {
    if (!isAdmin()) return;
    if (S.cableEditSession) {
      window.gisCancelCableEdit();
    }

    let targetArray = null;
    if (cableType === 'feeder') {
      targetArray = S.data.feederLines;
    } else if (cableType === 'distribusi') {
      targetArray = S.data.distLines;
    } else {
      targetArray = S.data.dropLines;
    }

    const line = targetArray.find(l => l.id === lineId);
    if (!line || !Array.isArray(line.coords) || line.coords.length < 2) {
      Swal.fire({ icon: 'warning', title: 'Data Titik Kabel Tidak Ditemukan', timer: 1500, showConfirmButton: false });
      return;
    }

    if (S.map && S.map._popup) S.map.closePopup();

    // Simpan koordinat awal (clone)
    const originalCoords = line.coords.map(pt => [pt[0], pt[1]]);
    const currentCoords = line.coords.map(pt => [pt[0], pt[1]]);

    // Buat layer editing khusus (highlight glow)
    const editPolyline = L.polyline(currentCoords, {
      color: '#2563eb',
      weight: 6,
      opacity: 0.95,
      dashArray: '8, 8',
      lineCap: 'round',
      lineJoin: 'round'
    }).addTo(S.map);

    // Buat Draggable Markers untuk setiap titik (terutama ujung awal & ujung akhir)
    const handleMarkers = [];

    function updateHandles() {
      // Hapus handle lama
      handleMarkers.forEach(m => S.map.removeLayer(m));
      handleMarkers.length = 0;

      const totalPts = currentCoords.length;

      currentCoords.forEach((pt, idx) => {
        const isStart = idx === 0;
        const isEnd = idx === totalPts - 1;

        let iconHtml = '';
        let iconSize = [20, 20];
        let iconAnchor = [10, 10];

        if (isStart) {
          // Handle Ujung Awal (Hijau)
          iconHtml = `<div style="width:24px; height:24px; background:#10b981; border:3px solid #ffffff; border-radius:50%; box-shadow:0 0 0 2px #059669, 0 3px 8px rgba(0,0,0,0.35); cursor:move; display:flex; align-items:center; justify-content:center; color:#ffffff; font-size:11px; font-weight:900;">A</div>`;
          iconSize = [24, 24];
          iconAnchor = [12, 12];
        } else if (isEnd) {
          // Handle Ujung Akhir (Merah)
          iconHtml = `<div style="width:24px; height:24px; background:#ef4444; border:3px solid #ffffff; border-radius:50%; box-shadow:0 0 0 2px #dc2626, 0 3px 8px rgba(0,0,0,0.35); cursor:move; display:flex; align-items:center; justify-content:center; color:#ffffff; font-size:11px; font-weight:900;">B</div>`;
          iconSize = [24, 24];
          iconAnchor = [12, 12];
        } else {
          // Handle Titik Tikungan Tengah (Biru Putih)
          iconHtml = `<div style="width:16px; height:16px; background:#ffffff; border:3px solid #2563eb; border-radius:50%; box-shadow:0 2px 6px rgba(37,99,235,0.35); cursor:move;"></div>`;
          iconSize = [16, 16];
          iconAnchor = [8, 8];
        }

        const handleIcon = L.divIcon({
          className: 'gis-vertex-handle',
          html: iconHtml,
          iconSize: iconSize,
          iconAnchor: iconAnchor
        });

        const handleMarker = L.marker([pt[0], pt[1]], {
          icon: handleIcon,
          draggable: true,
          zIndexOffset: 2000
        }).addTo(S.map);

        handleMarker.bindTooltip(
          isStart ? '🟢 Ujung Awal (Tarik untuk geser)' : (isEnd ? '🔴 Ujung Akhir (Tarik untuk geser)' : `Titik #${idx + 1} (Klik kanan hapus)`),
          { direction: 'top', offset: [0, -12] }
        );

        // Event Drag Real-time (Smooth 60 FPS)
        handleMarker.on('drag', function (e) {
          const newPos = e.target.getLatLng();
          currentCoords[idx] = [newPos.lat, newPos.lng];
          editPolyline.setLatLngs(currentCoords);

          if (isStart || isEnd) {
            window.gisCheckEndpointSnap(newPos, line.id, cableType);
          }
        });

        handleMarker.on('dragend', function (e) {
          const newPos = e.target.getLatLng();
          currentCoords[idx] = [newPos.lat, newPos.lng];
          editPolyline.setLatLngs(currentCoords);

          if (isStart || isEnd) {
            window.gisHandleEndpointDrop(newPos, isStart ? 'start' : 'end', line, cableType, currentCoords, editPolyline, updateHandles);
          }
        });

        // Klik kanan pada titik tengah untuk menghapus titik tersebut
        if (!isStart && !isEnd) {
          handleMarker.on('contextmenu', function (e) {
            L.DomEvent.stop(e);
            if (currentCoords.length <= 2) return;
            currentCoords.splice(idx, 1);
            editPolyline.setLatLngs(currentCoords);
            updateHandles();
          });
        }

        handleMarkers.push(handleMarker);
      });
    }

    updateHandles();

    // Klik pada garis edit untuk menambahkan titik tikungan baru
    editPolyline.on('click', function (e) {
      L.DomEvent.stop(e);
      const clickedLat = e.latlng.lat;
      const clickedLng = e.latlng.lng;

      let bestIdx = 1;
      let minDst = Infinity;
      for (let i = 0; i < currentCoords.length - 1; i++) {
        const midLat = (currentCoords[i][0] + currentCoords[i + 1][0]) / 2;
        const midLng = (currentCoords[i][1] + currentCoords[i + 1][1]) / 2;
        const d = calcDistM(clickedLat, clickedLng, midLat, midLng);
        if (d < minDst) {
          minDst = d;
          bestIdx = i + 1;
        }
      }

      currentCoords.splice(bestIdx, 0, [clickedLat, clickedLng]);
      editPolyline.setLatLngs(currentCoords);
      updateHandles();
    });

    // Simpan sesi aktif
    S.cableEditSession = {
      line,
      cableType,
      editPolyline,
      handleMarkers,
      originalCoords,
      currentCoords
    };

    // Tampilkan Floating Toolbar di Layar
    showCableEditorDock(line.name, cableType);
  };

  function showCableEditorDock(lineName, cableType) {
    removeCableEditorDock();

    const dock = document.createElement('div');
    dock.id = 'gisCableEditorDock';
    dock.style.cssText = `
      position: absolute;
      top: 75px;
      left: 50%;
      transform: translateX(-50%);
      z-index: 1500;
      background: #ffffff;
      border: 1.5px solid #3b82f6;
      border-radius: 14px;
      box-shadow: 0 8px 24px rgba(15,23,42,0.18);
      padding: 10px 16px;
      display: flex;
      align-items: center;
      gap: 14px;
      font-family: 'Segoe UI', Inter, sans-serif;
      animation: gisDockSlideIn 0.25s ease-out;
      max-width: 90vw;
    `;

    dock.innerHTML = `
      <div style="display:flex; align-items:center; gap:9px; min-width:0;">
        <span style="font-size:22px; flex-shrink:0;">📍</span>
        <div style="min-width:0;">
          <div style="font-weight:900; font-size:12.5px; color:#0f172a; white-space:nowrap; overflow:hidden; text-overflow:ellipsis;">
            Mode Geser Kabel: <span style="color:#2563eb;">${escapeHtml(lineName)}</span>
          </div>
          <div style="font-size:10.5px; color:#64748b; margin-top:1px;">
            Tarik lingkaran ujung <b>A</b> (awal) atau <b>B</b> (akhir/ODP) untuk memindahkan kabel
          </div>
        </div>
      </div>
      <div style="display:flex; align-items:center; gap:6px; flex-shrink:0;">
        <button onclick="window.gisSaveCableEdit()"
          style="padding:7px 14px; background:linear-gradient(135deg, #10b981 0%, #059669 100%); color:#ffffff; border:none; border-radius:8px; font-weight:800; font-size:11.5px; cursor:pointer; box-shadow:0 2px 6px rgba(16,185,129,0.3); display:flex; align-items:center; gap:5px;">
          <i class="fas fa-check"></i> Simpan Posisi
        </button>
        <button onclick="window.gisCancelCableEdit()"
          style="padding:7px 12px; background:#f1f5f9; color:#475569; border:1px solid #cbd5e1; border-radius:8px; font-weight:700; font-size:11.5px; cursor:pointer;">
          ✕ Batal
        </button>
      </div>
    `;

    document.getElementById('gisMapContainer').appendChild(dock);
  }

  function removeCableEditorDock() {
    const el = document.getElementById('gisCableEditorDock');
    if (el) el.remove();
  }

  window.gisSaveCableEdit = function () {
    if (!S.cableEditSession) return;
    const { line, cableType, editPolyline, handleMarkers, currentCoords } = S.cableEditSession;

    // Simpan koordinat baru
    line.coords = currentCoords.map(pt => [pt[0], pt[1]]);

    // Jika kabel dropcore dipindahkan ke ODP lain, perbarui otomatis nama ODP pada data pelanggan terkait
    if (cableType === 'dropcore' && line.coords.length >= 2) {
      const startPt = line.coords[0];
      const endPt = line.coords[line.coords.length - 1];
      const findNearestOdp = (pt) => {
        let best = null;
        let bestD = 25;
        (S.data.odps || []).forEach(o => {
          const d = calcDistM(pt[0], pt[1], o.lat, o.lng);
          if (d <= bestD) { bestD = d; best = o; }
        });
        return best;
      };
      const findNearestPel = (pt) => {
        let best = null;
        let bestD = 25;
        (S.data.pelanggans || []).forEach(p => {
          const d = calcDistM(pt[0], pt[1], p.lat, p.lng);
          if (d <= bestD) { bestD = d; best = p; }
        });
        return best;
      };

      const odpAtStart = findNearestOdp(startPt);
      const odpAtEnd = findNearestOdp(endPt);
      const pelAtStart = findNearestPel(startPt);
      const pelAtEnd = findNearestPel(endPt);
      const matchedOdp = odpAtEnd || odpAtStart;
      const matchedPel = (odpAtEnd ? pelAtStart : null) || (odpAtStart ? pelAtEnd : null) || pelAtStart || pelAtEnd;

      if (matchedOdp && matchedPel) {
        matchedPel.odp = matchedOdp.name;
        matchedPel.hasDropcore = true;
      }
    }

    // Bersihkan sesi edit
    if (editPolyline) S.map.removeLayer(editPolyline);
    if (handleMarkers) handleMarkers.forEach(m => S.map.removeLayer(m));
    removeCableEditorDock();
    S.cableEditSession = null;

    // Simpan ke database / backend
    saveLocalData();
    renderAllLayers();

    // Notifikasi modern & elegan
    Swal.fire({
      icon: 'success',
      title: 'Posisi Jalur Kabel Tersimpan!',
      text: 'Ujung dan titik kabel berhasil digeser dan diperbarui.',
      timer: 1800,
      showConfirmButton: false
    });
  };

  // ============================================================================
  // FITUR CUT KABEL (MEMOTONG KABEL TANPA MENGHILANGKANNYA & MENANDAI UJUNG KABEL)
  // FITUR SAMBUNG KABEL (SNAPPING UJUNG KABEL + POP UP + ANIMASI PENYAMBUNGAN ⚡)
  // ============================================================================

  // Proyeksi titik P ke segmen garis A-B (mencari titik potong terdekat)
  function projectPointOnSegment(pLat, pLng, aLat, aLng, bLat, bLng) {
    const dx = bLng - aLng;
    const dy = bLat - aLat;
    const lenSq = dx * dx + dy * dy;
    if (lenSq === 0) return [aLat, aLng];
    let t = ((pLng - aLng) * dx + (pLat - aLat) * dy) / lenSq;
    t = Math.max(0, Math.min(1, t));
    return [aLat + t * dy, aLng + t * dx];
  }

  // Cari kabel terdekat dalam radius ~25 meter saat klik peta dengan tool cut-cable
  window.gisFindAndCutCableNear = function (lat, lng) {
    let closestLine = null;
    let closestType = null;
    let minDistance = 25; // max 25 meter
    let bestCutPoint = null;

    const checkList = [
      { list: S.data.dropLines || [], type: 'dropcore' },
      { list: S.data.distLines || [], type: 'distribusi' },
      { list: S.data.feederLines || [], type: 'feeder' }
    ];

    checkList.forEach(({ list, type }) => {
      list.forEach(l => {
        if (!l.coords || l.coords.length < 2) return;
        for (let i = 0; i < l.coords.length - 1; i++) {
          const pCut = projectPointOnSegment(lat, lng, l.coords[i][0], l.coords[i][1], l.coords[i + 1][0], l.coords[i + 1][1]);
          const d = calcDistM(lat, lng, pCut[0], pCut[1]);
          if (d < minDistance) {
            minDistance = d;
            closestLine = l;
            closestType = type;
            bestCutPoint = pCut;
          }
        }
      });
    });

    if (closestLine && bestCutPoint) {
      window.gisExecuteCutCable(closestLine, closestType, { lat: bestCutPoint[0], lng: bestCutPoint[1] });
    } else {
      Swal.fire({
        icon: 'info',
        title: 'Tidak Ada Kabel Terdeteksi',
        text: 'Klik tepat pada garis kabel yang ingin Anda potong (jarak maksimal 25 meter dari garis kabel).',
        timer: 2500,
        showConfirmButton: false
      });
    }
  };

  // Eksekusi pemotongan kabel: membagi polyline menjadi 2 segmen dan menandai titik potong tanpa menghilangkan kabel
  window.gisExecuteCutCable = function (line, type, cutLatLng) {
    if (!isAdmin()) {
      Swal.fire('Akses Dibatasi', 'Hanya Admin yang dapat memotong jalur kabel!', 'warning');
      return;
    }
    if (!line || !line.coords || line.coords.length < 2) return;

    const cutLat = cutLatLng.lat || cutLatLng[0];
    const cutLng = cutLatLng.lng || cutLatLng[1];

    // Cari segmen terdekat
    let bestSegIdx = 0;
    let minDist = Infinity;
    let bestCutPoint = [cutLat, cutLng];

    for (let i = 0; i < line.coords.length - 1; i++) {
      const pCut = projectPointOnSegment(cutLat, cutLng, line.coords[i][0], line.coords[i][1], line.coords[i + 1][0], line.coords[i + 1][1]);
      const d = calcDistM(cutLat, cutLng, pCut[0], pCut[1]);
      if (d < minDist) {
        minDist = d;
        bestSegIdx = i;
        bestCutPoint = pCut;
      }
    }

    // Bentuk dua segmen kabel baru
    const coordsA = line.coords.slice(0, bestSegIdx + 1);
    coordsA.push(bestCutPoint);

    const coordsB = [bestCutPoint];
    for (let j = bestSegIdx + 1; j < line.coords.length; j++) {
      coordsB.push(line.coords[j]);
    }

    let targetArray = null;
    if (type === 'feeder') targetArray = S.data.feederLines;
    else if (type === 'distribusi') targetArray = S.data.distLines;
    else targetArray = S.data.dropLines;

    if (!targetArray) return;

    // Perbarui segmen pertama (tetap pakai ID lama)
    const oldName = line.name || 'Kabel';
    line.coords = coordsA;

    // Buat segmen kedua
    const lineBId = (line.id || 'cable_' + Date.now()) + '_seg2';
    const lineB = {
      id: lineBId,
      name: oldName + ' (Segmen 2)',
      kec: line.kec || 'ALL',
      color: line.color,
      coords: coordsB
    };
    targetArray.push(lineB);

    // Tambah titik ujung kabel (cut endpoint)
    if (!Array.isArray(S.data.cutPoints)) S.data.cutPoints = [];
    const cutId = 'cut_' + Date.now();
    S.data.cutPoints.push({
      id: cutId,
      lat: bestCutPoint[0],
      lng: bestCutPoint[1],
      cableType: type,
      originalName: oldName,
      lineAId: line.id,
      lineBId: lineBId,
      createdAt: new Date().toISOString()
    });

    window.gisSetTool(null);
    saveLocalData();
    renderAllLayers();

    Swal.fire({
      icon: 'success',
      title: '✂️ Kabel Berhasil Dipotong!',
      html: `
        <div style="font-size:13px; color:#1e293b; text-align:center;">
          Kabel <b>${escapeHtml(oldName)}</b> telah dipotong menjadi 2 segmen.<br>
          <span style="display:inline-block; margin-top:6px; color:#ef4444; font-weight:700;">
            📍 Titik ujung kabel (cut point) kini muncul di peta.
          </span>
          <div style="font-size:11px; color:#64748b; margin-top:4px;">
            Kabel tidak hilang. Anda dapat menyambung kembali atau memasang ODP di titik ini kapan saja.
          </div>
        </div>
      `,
      timer: 3500,
      showConfirmButton: false
    });
  };

  // Sambung kembali kabel yang dipotong (Merge / Reconnect)
  window.gisMergeCutCable = function (cutId) {
    if (!isAdmin()) {
      Swal.fire('Akses Dibatasi', 'Hanya Admin yang dapat menyambung kabel!', 'warning');
      return;
    }
    if (!Array.isArray(S.data.cutPoints)) return;
    const cpIdx = S.data.cutPoints.findIndex(c => c.id === cutId);
    if (cpIdx === -1) return;
    const cp = S.data.cutPoints[cpIdx];

    let targetArray = null;
    if (cp.cableType === 'feeder') targetArray = S.data.feederLines;
    else if (cp.cableType === 'distribusi') targetArray = S.data.distLines;
    else targetArray = S.data.dropLines;

    if (!targetArray) return;

    const lineA = targetArray.find(l => l.id === cp.lineAId);
    const lineB = targetArray.find(l => l.id === cp.lineBId);

    if (lineA && lineB) {
      const mergedCoords = [...lineA.coords];
      const startB = (lineB.coords.length > 1 && Math.hypot(lineB.coords[0][0] - cp.lat, lineB.coords[0][1] - cp.lng) < 0.00005) ? 1 : 0;
      for (let k = startB; k < lineB.coords.length; k++) {
        mergedCoords.push(lineB.coords[k]);
      }
      lineA.coords = mergedCoords;

      const bIdx = targetArray.findIndex(l => l.id === cp.lineBId);
      if (bIdx !== -1) targetArray.splice(bIdx, 1);
    }

    S.data.cutPoints.splice(cpIdx, 1);

    if (S.map) S.map.closePopup();
    saveLocalData();
    renderAllLayers();

    Swal.fire({
      icon: 'success',
      title: '🔗 Kabel Berhasil Disambung!',
      text: 'Kedua segmen kabel telah digabungkan kembali secara utuh.',
      timer: 2000,
      showConfirmButton: false
    });
  };

  // Hapus hanya marker titik cut tanpa menghapus kabel
  window.gisDeleteCutPoint = function (cutId) {
    if (!isAdmin()) return;
    if (!Array.isArray(S.data.cutPoints)) return;
    const idx = S.data.cutPoints.findIndex(c => c.id === cutId);
    if (idx !== -1) {
      S.data.cutPoints.splice(idx, 1);
      if (S.map) S.map.closePopup();
      saveLocalData();
      renderAllLayers();
    }
  };

  // Buka dialog untuk memotong kabel dari popup kabel
  window.gisPromptCutCable = function (lineId, type) {
    if (!isAdmin()) return;
    let targetArray = null;
    if (type === 'feeder') targetArray = S.data.feederLines;
    else if (type === 'distribusi') targetArray = S.data.distLines;
    else targetArray = S.data.dropLines;
    if (!targetArray) return;
    const line = targetArray.find(l => l.id === lineId);
    if (!line) return;

    if (S.map) S.map.closePopup();
    window.gisSetTool('cut-cable');
    Swal.fire({
      icon: 'info',
      title: '✂️ Mode Cut Kabel Aktif',
      html: `Silakan klik pada titik garis <b>${escapeHtml(line.name || 'Kabel')}</b> di peta tempat Anda ingin memotong kabel.`,
      timer: 3000,
      showConfirmButton: false
    });
  };

  // SNAP UJUNG KABEL KE PIN ODP / ODC / PELANGGAN SAAT DIGESER (TANPA POPUP SAMBUNG KABEL)
  let activeSnapBeacon = null;

  function findNearestPinSnapTarget(pos, thresholdM) {
    let best = null;
    let bestDist = thresholdM;

    (S.data.odps || []).forEach(o => {
      if (isNaN(o.lat) || isNaN(o.lng)) return;
      const d = calcDistM(pos.lat, pos.lng, o.lat, o.lng);
      if (d <= bestDist) {
        bestDist = d;
        best = { kind: 'ODP', label: o.name || 'ODP', coord: [o.lat, o.lng], color: '#ef4444' };
      }
    });

    (S.data.odcs || []).forEach(o => {
      if (isNaN(o.lat) || isNaN(o.lng)) return;
      const d = calcDistM(pos.lat, pos.lng, o.lat, o.lng);
      if (d <= bestDist) {
        bestDist = d;
        best = { kind: 'ODC', label: o.name || 'ODC', coord: [o.lat, o.lng], color: '#f59e0b' };
      }
    });

    (S.data.pelanggans || []).forEach(p => {
      if (isNaN(p.lat) || isNaN(p.lng)) return;
      const d = calcDistM(pos.lat, pos.lng, p.lat, p.lng);
      if (d <= bestDist) {
        bestDist = d;
        best = { kind: 'Pelanggan', label: p.nama || 'Pelanggan', coord: [p.lat, p.lng], color: '#0ea5e9' };
      }
    });

    return best;
  }

  window.gisCheckEndpointSnap = function (pos, currentLineId, cableType) {
    const target = findNearestPinSnapTarget(pos, 18);

    if (target) {
      const tipText = `📍 Tempel ke ${target.kind}: ${escapeHtml(target.label)}`;
      if (!activeSnapBeacon) {
        const icon = L.divIcon({
          className: 'gis-snap-icon',
          html: `
            <div style="position:relative; width:34px; height:34px; display:flex; align-items:center; justify-content:center;">
              <div style="position:absolute; width:100%; height:100%; border-radius:50%; background:rgba(14,165,233,0.28); border:2.5px solid #0284c7; animation:gisSnapPulse 0.6s infinite alternate;"></div>
              <div style="position:relative; z-index:10; font-size:15px;">📍</div>
            </div>
          `,
          iconSize: [34, 34],
          iconAnchor: [17, 17]
        });
        activeSnapBeacon = L.marker([target.coord[0], target.coord[1]], { icon, zIndexOffset: 3000 }).addTo(S.map);
        activeSnapBeacon.bindTooltip(tipText, { permanent: true, direction: 'top', offset: [0, -18] }).openTooltip();
      } else {
        activeSnapBeacon.setLatLng([target.coord[0], target.coord[1]]);
        activeSnapBeacon.setTooltipContent(tipText);
      }
    } else {
      if (activeSnapBeacon) {
        S.map.removeLayer(activeSnapBeacon);
        activeSnapBeacon = null;
      }
    }
  };

  window.gisHandleEndpointDrop = function (dropPos, whichEnd, line, cableType, currentCoords, editPolyline, updateHandles) {
    if (activeSnapBeacon) {
      S.map.removeLayer(activeSnapBeacon);
      activeSnapBeacon = null;
    }

    // Tempel rapi ke titik ODP / ODC / Pelanggan terdekat tanpa memunculkan popup sambung kabel
    const target = findNearestPinSnapTarget(dropPos, 20);
    if (!target) return;

    const targetIdx = whichEnd === 'start' ? 0 : currentCoords.length - 1;
    currentCoords[targetIdx] = [target.coord[0], target.coord[1]];
    if (editPolyline) editPolyline.setLatLngs(currentCoords);
    if (updateHandles) updateHandles();
  };

  // ANIMASI PENYAMBUNGAN KABEL
  window.gisPlayCableMergeAnimation = function (junctionCoord, onComplete) {
    if (!S.map || !junctionCoord) {
      if (onComplete) onComplete();
      return;
    }

    const lat = junctionCoord[0] || junctionCoord.lat;
    const lng = junctionCoord[1] || junctionCoord.lng;

    const weldIcon = L.divIcon({
      className: 'gis-weld-anim-icon',
      html: `
        <div class="gis-weld-wrapper">
          <div class="gis-weld-shockwave"></div>
          <div class="gis-weld-shockwave-2"></div>
          <div class="gis-weld-core">⚡</div>
        </div>
      `,
      iconSize: [60, 60],
      iconAnchor: [30, 30]
    });

    const animMarker = L.marker([lat, lng], { icon: weldIcon, zIndexOffset: 9999 }).addTo(S.map);

    const neonFlash = L.circle([lat, lng], {
      radius: 15,
      color: '#34d399',
      fillColor: '#10b981',
      fillOpacity: 0.65,
      weight: 3
    }).addTo(S.map);

    setTimeout(() => {
      if (S.map) {
        S.map.removeLayer(animMarker);
        S.map.removeLayer(neonFlash);
      }
      if (typeof onComplete === 'function') onComplete();
    }, 1100);
  };

  // PROSES PENGGABUNGAN KEDUA KABEL MENJADI SATU JALUR UTUH
  window.gisExecuteMergeTwoCables = function (lineA, whichEndA, lineB, whichEndB, currentCoordsA, cableType) {
    let coordsA = currentCoordsA.map(pt => [pt[0], pt[1]]);
    let coordsB = (lineB.coords || []).map(pt => [pt[0], pt[1]]);

    // Pastikan orientasi: sambungkan ujung A ke awal B
    if (whichEndA === 'start') {
      coordsA.reverse();
    }
    if (whichEndB === 'end') {
      coordsB.reverse();
    }

    // Gabungkan coordsA + coordsB (buang titik awal B jika duplikat koordinat pertemuan)
    const merged = [...coordsA];
    const junctionLat = coordsA[coordsA.length - 1][0];
    const junctionLng = coordsA[coordsA.length - 1][1];
    const startIdxB = (coordsB.length > 0 && Math.hypot(coordsB[0][0] - junctionLat, coordsB[0][1] - junctionLng) < 0.0001) ? 1 : 0;
    for (let k = startIdxB; k < coordsB.length; k++) {
      merged.push(coordsB[k]);
    }

    // Update lineA dengan koordinat gabungan
    lineA.coords = merged;

    // Hapus lineB dari array miliknya
    const findAndRemove = (list) => {
      if (!Array.isArray(list)) return;
      const idx = list.findIndex(l => l.id === lineB.id);
      if (idx !== -1) list.splice(idx, 1);
    };
    findAndRemove(S.data.feederLines);
    findAndRemove(S.data.distLines);
    findAndRemove(S.data.dropLines);

    // Hapus titik cut terkait jika ada di cutPoints
    if (Array.isArray(S.data.cutPoints)) {
      S.data.cutPoints = S.data.cutPoints.filter(cp =>
        !(cp.lineAId === lineA.id && cp.lineBId === lineB.id) &&
        !(cp.lineAId === lineB.id && cp.lineBId === lineA.id) &&
        Math.hypot(cp.lat - junctionLat, cp.lng - junctionLng) > 0.0002
      );
    }

    // Akhiri session edit
    if (typeof window.gisCancelCableEdit === 'function') {
      window.gisCancelCableEdit();
    }

    saveLocalData();
    renderAllLayers();

    Swal.fire({
      icon: 'success',
      title: '⚡ Kabel Berhasil Tersambung!',
      html: `
        <div style="font-size:13px; color:#1e293b; text-align:center;">
          Kedua kabel telah disatukan secara sempurna menjadi 1 jalur utuh.<br>
          <span style="display:inline-block; margin-top:6px; color:#10b981; font-weight:800;">
            Total Panjang: ${Math.round(merged.reduce((acc, cur, i, arr) => i > 0 ? acc + calcDistM(arr[i - 1][0], arr[i - 1][1], cur[0], cur[1]) : 0, 0))} meter
          </span>
        </div>
      `,
      timer: 3000,
      showConfirmButton: false
    });
  };

  window.gisCancelCableEdit = function () {
    if (activeSnapBeacon) {
      if (S.map) S.map.removeLayer(activeSnapBeacon);
      activeSnapBeacon = null;
    }
    if (!S.cableEditSession) return;
    const { editPolyline, handleMarkers } = S.cableEditSession;

    // Batalkan tanpa menyimpan
    if (editPolyline) S.map.removeLayer(editPolyline);
    if (handleMarkers) handleMarkers.forEach(m => S.map.removeLayer(m));
    removeCableEditorDock();
    S.cableEditSession = null;

    renderAllLayers();
  };

  // 6. EDIT METADATA KABEL (NAMA & TIPE)
  window.gisEditCableMeta = function (lineId, cableType) {
    if (!isAdmin()) return;

    let targetArray = null;
    if (cableType === 'feeder') targetArray = S.data.feederLines;
    else if (cableType === 'distribusi') targetArray = S.data.distLines;
    else targetArray = S.data.dropLines;

    const line = targetArray.find(l => l.id === lineId);
    if (!line) return;

    Swal.fire({
      title: '',
      html: `
        <div style="text-align:left; font-family:'Segoe UI',Inter,sans-serif;">
          <div style="display:flex; align-items:center; gap:8px; margin-bottom:12px; padding-bottom:10px; border-bottom:1px solid #e2e8f0;">
            <span style="font-size:20px;">🏷️</span>
            <div>
              <div style="font-size:15px; font-weight:800; color:#0f172a;">Edit Informasi Kabel</div>
              <div style="font-size:11px; color:#64748b;">Ubah nama label atau jenis kabel</div>
            </div>
          </div>
          <div style="margin-bottom:10px;">
            <label style="font-size:11px; font-weight:700; color:#334155; display:block; margin-bottom:4px;">Nama Jalur Kabel:</label>
            <input type="text" id="swalEditCableName" value="${escapeHtml(line.name)}" style="width:100%; padding:8px 12px; border:1.5px solid #cbd5e1; border-radius:8px; font-size:13px; font-weight:600; outline:none; box-sizing:border-box;">
          </div>
          <div style="margin-bottom:10px;">
            <label style="font-size:11px; font-weight:700; color:#334155; display:block; margin-bottom:4px;">Kategori Jalur:</label>
            <select id="swalEditCableType" style="width:100%; padding:8px 12px; border:1.5px solid #cbd5e1; border-radius:8px; font-size:13px; font-weight:600; outline:none; box-sizing:border-box;">
              <option value="feeder" ${cableType === 'feeder' ? 'selected' : ''}>🔵 Feeder (Biru)</option>
              <option value="distribusi" ${cableType === 'distribusi' ? 'selected' : ''}>🔴 Distribusi (Merah)</option>
              <option value="dropcore" ${cableType === 'dropcore' ? 'selected' : ''}>🟡 Drop Core (Kuning)</option>
            </select>
          </div>
        </div>
      `,
      showCancelButton: true,
      confirmButtonText: '💾 Simpan',
      cancelButtonText: '✕ Batal',
      confirmButtonColor: '#2563eb',
      cancelButtonColor: '#94a3b8',
      preConfirm: () => {
        return {
          name: document.getElementById('swalEditCableName').value.trim() || line.name,
          type: document.getElementById('swalEditCableType').value
        };
      }
    }).then(res => {
      if (res.isConfirmed && res.value) {
        line.name = res.value.name;
        const newType = res.value.type;
        if (newType !== cableType) {
          if (cableType === 'feeder') S.data.feederLines = S.data.feederLines.filter(l => l !== line);
          else if (cableType === 'distribusi') S.data.distLines = S.data.distLines.filter(l => l !== line);
          else S.data.dropLines = S.data.dropLines.filter(l => l !== line);

          if (newType === 'feeder') S.data.feederLines.push(line);
          else if (newType === 'distribusi') S.data.distLines.push(line);
          else S.data.dropLines.push(line);
        }
        saveLocalData();
        populateDesaFilter();
        renderAllLayers();
      }
    });
  };

  // Alias gisEditCable langsung membuka mode geser titik/ujung kabel
  window.gisEditCable = window.gisStartEditCablePoints;

  // ============================================================================
  // TARIK DROPCORE INTERAKTIF: KLIK PIN PELANGGAN -> KLIK PIN ODP (OTOMATIS)
  // ============================================================================
  function showDropcoreConnectingBanner(msgHtml) {
    removeConnectingBanner();

    const banner = document.createElement('div');
    banner.id = 'gisConnectingBanner';
    banner.style.cssText = `
      position: fixed;
      top: 68px;
      left: 50%;
      transform: translateX(-50%);
      background: #1d4ed8;
      color: #ffffff;
      padding: 8px 16px;
      border-radius: 30px;
      z-index: 99999999;
      box-shadow: 0 10px 30px rgba(0,0,0,0.35);
      display: flex;
      align-items: center;
      gap: 12px;
      font-size: 12.5px;
      font-weight: 700;
      animation: gisPulseBanner 1.5s infinite alternate;
      border: 2px solid #93c5fd;
      max-width: 90vw;
      box-sizing: border-box;
    `;
    banner.innerHTML = `
      <span style="white-space:nowrap; overflow:hidden; text-overflow:ellipsis;">${msgHtml}</span>
      <button onclick="window.gisCancelConnectDropcore()" style="background:#ef4444; color:#ffffff; border:none; padding:4px 10px; border-radius:14px; font-size:11px; font-weight:800; cursor:pointer; flex-shrink:0;">Batal ✕</button>
    `;

    document.body.appendChild(banner);
  }

  function removeConnectingBanner() {
    const b = document.getElementById('gisConnectingBanner');
    if (b && b.parentNode) b.parentNode.removeChild(b);
  }

  window.gisCancelConnectDropcore = function () {
    S.pendingDropcoreCust = null;
    S.pendingDropcoreOdp = null;
    if (S.activeTool === 'draw-cable') {
      window.gisSetTool(null);
    }
    removeConnectingBanner();
  };

  window.gisStartConnectDropcore = function (identifier, lat, lng) {
    if (!isAdmin()) {
      Swal.fire('Akses Terbatas', 'Hanya Admin yang dapat menghubungkan dropcore!', 'warning');
      return;
    }
    const targetStr = String(identifier || '').trim();
    const cleanTarget = targetStr.replace(/&[a-z0-9#]+;/gi, "'").replace(/[^a-z0-9]/gi, '').toLowerCase();

    let cust = S.data.pelanggans.find(p => {
      if (!p) return false;
      if (p.id && (p.id === targetStr || p.id.toLowerCase() === cleanTarget || p.id.replace(/[^a-z0-9]/gi, '').toLowerCase() === cleanTarget)) return true;
      if (p.nama && p.nama === targetStr) return true;
      const pCleanNama = (p.nama || '').replace(/&[a-z0-9#]+;/gi, "'").trim().toLowerCase();
      return pCleanNama && (pCleanNama === cleanTarget || pCleanNama.replace(/[^a-z0-9]/gi, '') === cleanTarget);
    });

    if (!cust && lat && lng) {
      cust = S.data.pelanggans.find(p => Math.abs(p.lat - lat) < 0.00005 && Math.abs(p.lng - lng) < 0.00005);
    }
    if (!cust) return;

    S.pendingDropcoreCust = cust;
    S.pendingDropcoreOdp = null;

    if (S.map) S.map.closePopup();

    showDropcoreConnectingBanner(`⚡ <b>${escapeHtml(cust.nama)}</b>: Silakan klik PIN ODP (▲) di peta!`);
  };

  window.gisStartConnectDropcoreFromOdp = function (odp) {
    if (!isAdmin() || !odp) return;
    S.pendingDropcoreOdp = odp;
    S.pendingDropcoreCust = null;

    if (S.map) S.map.closePopup();

    showDropcoreConnectingBanner(`📦 <b>ODP ${escapeHtml(odp.name)}</b>: Silakan klik PIN Pelanggan di peta!`);
  };

  window.gisCompleteDropcoreConnection = function (cust, odp) {
    if (!cust || !odp) return;

    const dist = Math.round(calcDistM(cust.lat, cust.lng, odp.lat, odp.lng));

    // Bersihkan jalur dropcore lama untuk pelanggan ini jika sebelumnya ada
    const oldLineIdx = S.data.dropLines.findIndex(l => {
      const matchName = l.name && l.name.toUpperCase().startsWith(cust.nama.toUpperCase());
      const matchCoord = l.coords && l.coords.length >= 2 &&
        Math.abs(l.coords[0][0] - cust.lat) < 0.0001 && Math.abs(l.coords[0][1] - cust.lng) < 0.0001;
      return matchName || matchCoord;
    });
    if (oldLineIdx !== -1) {
      S.data.dropLines.splice(oldLineIdx, 1);
    }

    // Buat jalur dropcore baru
    const newDropLine = {
      id: 'drop_' + Date.now(),
      name: `${cust.nama} -> ${odp.name}`,
      coords: [
        [cust.lat, cust.lng],
        [odp.lat, odp.lng]
      ]
    };

    S.data.dropLines.push(newDropLine);
    cust.hasDropcore = true;
    cust.odp = odp.name;
    cust.distToDropcore = dist;

    S.lastAddedCableId = newDropLine.id;
    S.lastAddedCableType = 'dropcore';

    S.pendingDropcoreCust = null;
    S.pendingDropcoreOdp = null;
    if (S.activeTool === 'draw-cable') {
      window.gisSetTool(null);
    }
    removeConnectingBanner();

    saveLocalData();
    renderAllLayers();

    Swal.fire({
      icon: 'success',
      title: '⚡ Dropcore Terhubung!',
      html: `
        <div style="font-size:13px; color:#1e293b; text-align:center;">
          <div style="font-size:15px; font-weight:800; color:#0f172a; margin-bottom:4px;">${escapeHtml(cust.nama)} ➔ ${escapeHtml(odp.name)}</div>
          <div style="display:inline-block; background:#dcfce7; color:#15803d; font-weight:800; padding:4px 12px; border-radius:20px; font-size:12px; margin-top:4px;">
            Panjang Dropcore: ${dist} meter
          </div>
        </div>
      `,
      timer: 2400,
      showConfirmButton: false
    });
  };

  window.gisAutoConnectDropcore = window.gisStartConnectDropcore;

  // Navigasi Google Maps (Mobile Friendly)
  window.gisNavigasiGoogleMaps = function (lat, lng) {
    window.open(`https://www.google.com/maps/dir/?api=1&destination=${lat},${lng}`, '_blank');
  };

  // Otomasi Bulk Pasang Baru (PSB)
  window.gisSyncPsbAutoConnect = async function () {
    if (!isAdmin()) return;
    Swal.fire({
      title: 'Menghubungkan Pasang Baru...',
      html: 'Menarik jalur dropcore otomatis ke ODP tujuan...',
      allowOutsideClick: false,
      didOpen: () => Swal.showLoading()
    });

    let count = 0;
    S.data.pelanggans.forEach(c => {
      if (!c.hasDropcore) {
        let targetOdp = null;
        if (c.odp && c.odp !== '-') {
          targetOdp = S.data.odps.find(o => o.name.toUpperCase().includes(c.odp.toUpperCase()) || c.odp.toUpperCase().includes(o.name.toUpperCase()));
        }
        if (!targetOdp) {
          let minD = Infinity;
          S.data.odps.forEach(o => {
            const d = calcDistM(c.lat, c.lng, o.lat, o.lng);
            if (d < minD) { minD = d; targetOdp = o; }
          });
        }
        if (targetOdp) {
          S.data.dropLines.push({
            id: 'drop_psb_' + Date.now() + '_' + count,
            name: `${c.nama} -> ${targetOdp.name}`,
            coords: [
              [c.lat, c.lng],
              [targetOdp.lat, targetOdp.lng]
            ]
          });
          c.hasDropcore = true;
          c.odp = targetOdp.name;
          count++;
        }
      }
    });

    saveLocalData();
    renderAllLayers();
    Swal.fire({
      icon: 'success',
      title: 'Tarik Dropcore Selesai',
      text: `${count} pelanggan baru berhasil terhubung ke ODP tujuan!`,
      confirmButtonColor: '#2563eb'
    });
  };

  // ============================================================================
  // 9. IMPORT & EXPORT KML / KMZ (REAL-TIME UPDATE)
  // ============================================================================
  window.gisTriggerImport = function () {
    if (!isAdmin()) {
      Swal.fire('Akses Dibatasi', 'Hanya Admin yang dapat mengimport file KML/KMZ!', 'warning');
      return;
    }
    const input = document.getElementById('gisKmlFileInput');
    if (input) input.click();
  };

  function removeKmlPreviewBar() {
    const oldBar = document.getElementById('gisKmlPreviewBar');
    if (oldBar) oldBar.remove();
  }

  window.gisCancelKmlPreview = function (silent = false) {
    S.pendingKmlPreview = null;
    if (S.layers.kmlPreview) S.layers.kmlPreview.clearLayers();
    removeKmlPreviewBar();
    if (!silent) {
      Swal.fire({
        toast: true,
        position: 'top-end',
        icon: 'info',
        title: 'Preview import KML/KMZ dibatalkan',
        showConfirmButton: false,
        timer: 2000
      });
    }
  };

  window.gisCommitKmlPreview = function (mode) {
    if (!isAdmin()) {
      Swal.fire('Akses Dibatasi', 'Hanya Admin yang dapat menyimpan hasil import KML/KMZ!', 'warning');
      return;
    }
    const pending = S.pendingKmlPreview;
    if (!pending) return;

    const { fileId, fileName, parsed, totalItems } = pending;
    const fileRecord = {
      id: fileId,
      name: fileName,
      uploadedAt: new Date().toISOString(),
      total: totalItems,
      counts: {
        odcs: parsed.odcs.length,
        odps: parsed.odps.length,
        pelanggans: parsed.pelanggans.length,
        feederLines: parsed.feederLines.length,
        distLines: parsed.distLines.length,
        dropLines: parsed.dropLines.length
      }
    };

    if (mode === 'replace') {
      Swal.fire({
        title: '⚠️ Ganti Seluruh Isi Peta?',
        html: `Pilihan ini akan <b>menghapus seluruh pin & jalur kabel yang ada di peta saat ini</b> lalu menggantinya hanya dengan isi file <b>${escapeHtml(fileName)}</b>.<br><br>Jika hanya ingin menambah tanpa menghapus data lama, pilih <b>Simpan & Gabungkan</b>.`,
        icon: 'warning',
        showCancelButton: true,
        confirmButtonText: 'Ya, Ganti Seluruh Peta',
        cancelButtonText: 'Batal',
        confirmButtonColor: '#dc2626',
        cancelButtonColor: '#64748b'
      }).then((confirmRes) => {
        if (!confirmRes.isConfirmed) return;
        S.data.odcs = parsed.odcs;
        S.data.odps = parsed.odps;
        S.data.pelanggans = parsed.pelanggans;
        S.data.feederLines = parsed.feederLines;
        S.data.distLines = parsed.distLines;
        S.data.dropLines = parsed.dropLines;
        S.data.cutPoints = [];
        S.data.uploadedFiles = [fileRecord];

        window.gisCancelKmlPreview(true);
        saveLocalData();
        populateDesaFilter();
        renderAllLayers();

        Swal.fire({
          icon: 'success',
          title: '🔄 Seluruh Data Peta Diganti!',
          text: `${totalItems} data dari "${fileName}" kini menjadi isi peta.`,
          timer: 2600,
          showConfirmButton: false
        });
      });
      return;
    }

    S.data.odcs = [...(S.data.odcs || []), ...parsed.odcs];
    S.data.odps = [...(S.data.odps || []), ...parsed.odps];
    S.data.pelanggans = window.deduplicatePelanggans
      ? window.deduplicatePelanggans([...(S.data.pelanggans || []), ...parsed.pelanggans])
      : [...(S.data.pelanggans || []), ...parsed.pelanggans];
    S.data.feederLines = [...(S.data.feederLines || []), ...parsed.feederLines];
    S.data.distLines = [...(S.data.distLines || []), ...parsed.distLines];
    S.data.dropLines = [...(S.data.dropLines || []), ...parsed.dropLines];
    S.data.uploadedFiles = [...(S.data.uploadedFiles || []), fileRecord];

    window.gisCancelKmlPreview(true);
    saveLocalData();
    populateDesaFilter();
    renderAllLayers();

    Swal.fire({
      icon: 'success',
      title: '✅ Data KML/KMZ Berhasil Disimpan!',
      text: `${totalItems} data dari "${fileName}" telah digabungkan ke peta.`,
      timer: 2600,
      showConfirmButton: false
    });
  };

  function showKmlPreviewOnMap(pending) {
    if (!S.map || !S.layers.kmlPreview) return;
    S.layers.kmlPreview.clearLayers();
    removeKmlPreviewBar();

    const { fileName, parsed, totalItems } = pending;
    const allLatLngs = [];

    // Gambar preview garis kabel (putus-putus menyala agar jelas bedanya dengan data lama)
    const addPreviewLines = (lines, color, labelPrefix) => {
      lines.forEach(l => {
        if (!l.coords || l.coords.length < 2) return;
        l.coords.forEach(pt => allLatLngs.push(pt));
        L.polyline(l.coords, {
          color,
          weight: 4,
          opacity: 0.9,
          dashArray: '8, 6'
        })
          .bindTooltip(`👁️ PREVIEW ${labelPrefix}: ${escapeHtml(l.name)}`, { sticky: true })
          .addTo(S.layers.kmlPreview);
      });
    };
    addPreviewLines(parsed.feederLines, '#38bdf8', 'Feeder');
    addPreviewLines(parsed.distLines, '#fb7185', 'Distribusi');
    addPreviewLines(parsed.dropLines, '#fde047', 'Drop Core');

    // Gambar preview titik ODC, ODP, Pelanggan
    const addPreviewPoints = (items, fillColor, radius, labelPrefix, nameKey) => {
      items.forEach(it => {
        if (isNaN(it.lat) || isNaN(it.lng)) return;
        allLatLngs.push([it.lat, it.lng]);
        L.circleMarker([it.lat, it.lng], {
          radius,
          color: '#ffffff',
          fillColor,
          fillOpacity: 0.95,
          weight: 2.5
        })
          .bindTooltip(`👁️ PREVIEW ${labelPrefix}: ${escapeHtml(it[nameKey] || '-')}`, { direction: 'top' })
          .addTo(S.layers.kmlPreview);
      });
    };
    addPreviewPoints(parsed.odcs, '#0284c7', 8, 'ODC', 'name');
    addPreviewPoints(parsed.odps, '#ea580c', 7, 'ODP', 'name');
    addPreviewPoints(parsed.pelanggans, '#a855f7', 5.5, 'Pelanggan', 'nama');

    if (allLatLngs.length > 0) {
      try {
        S.map.fitBounds(L.latLngBounds(allLatLngs), { padding: [50, 50], maxZoom: 17 });
      } catch (_) { }
    }

    // Tampilkan floating bar Preview di atas peta
    const container = document.getElementById('gisMapContainer') || document.body;
    const bar = document.createElement('div');
    bar.id = 'gisKmlPreviewBar';
    bar.style.cssText = 'position:absolute; bottom:18px; left:50%; transform:translateX(-50%); z-index:1200; background:rgba(15,23,42,0.96); color:#f8fafc; border:2px solid #38bdf8; border-radius:14px; padding:12px 16px; box-shadow:0 12px 32px rgba(0,0,0,0.45); display:flex; flex-wrap:wrap; align-items:center; justify-content:space-between; gap:12px; max-width:94%; min-width:300px; font-family:Inter,Segoe UI,sans-serif;';
    bar.innerHTML = `
      <div style="display:flex; flex-direction:column; gap:3px;">
        <div style="font-size:12.5px; font-weight:800; color:#38bdf8;">
          👁️ PREVIEW SEBELUM SIMPAN: <span style="color:#ffffff;">${escapeHtml(fileName)}</span>
        </div>
        <div style="font-size:11px; color:#cbd5e1;">
          Total <b>${totalItems}</b> item — ODC: <b>${parsed.odcs.length}</b> | ODP: <b>${parsed.odps.length}</b> | Pelanggan: <b>${parsed.pelanggans.length}</b> | Kabel: <b>${parsed.feederLines.length + parsed.distLines.length + parsed.dropLines.length}</b>
        </div>
      </div>
      <div style="display:flex; flex-wrap:wrap; gap:8px; align-items:center;">
        <button type="button" onclick="window.gisCommitKmlPreview('merge')"
          style="background:#10b981; color:#fff; border:none; border-radius:8px; padding:7px 12px; font-size:12px; font-weight:700; cursor:pointer;">
          ✅ Simpan & Gabungkan
        </button>
        <button type="button" onclick="window.gisCommitKmlPreview('replace')"
          style="background:#dc2626; color:#fff; border:none; border-radius:8px; padding:7px 12px; font-size:12px; font-weight:700; cursor:pointer;"
          title="Hapus semua data peta lama dan ganti hanya dengan file ini">
          🔄 Ganti Seluruh Peta
        </button>
        <button type="button" onclick="window.gisCancelKmlPreview()"
          style="background:#475569; color:#fff; border:none; border-radius:8px; padding:7px 12px; font-size:12px; font-weight:700; cursor:pointer;">
          ❌ Batal
        </button>
      </div>
    `;
    container.appendChild(bar);
  }

  window.gisClearKmlView = function () {
    S.activeKmlViewId = null;
    if (S.layers.cableHighlight) S.layers.cableHighlight.clearLayers();
    const bar = document.getElementById('gisKmlViewBar');
    if (bar) bar.remove();
  };

  window.gisViewUploadedKml = function (fileId) {
    if (!S.map || !S.layers.cableHighlight) return;
    Swal.close();

    const fileRec = (S.data.uploadedFiles || []).find(f => f.id === fileId);
    const fileName = fileRec ? fileRec.name : fileId;

    const matchItem = (it) => it && (it.sourceFileId === fileId || (fileRec && it.sourceFileName === fileRec.name));
    const feeders = (S.data.feederLines || []).filter(matchItem);
    const dists = (S.data.distLines || []).filter(matchItem);
    const drops = (S.data.dropLines || []).filter(matchItem);
    const odcs = (S.data.odcs || []).filter(matchItem);
    const odps = (S.data.odps || []).filter(matchItem);
    const pels = (S.data.pelanggans || []).filter(matchItem);

    const totalCables = feeders.length + dists.length + drops.length;
    const totalPoints = odcs.length + odps.length + pels.length;

    if (totalCables === 0 && totalPoints === 0) {
      Swal.fire('Data Tidak Ditemukan', `Tidak ada jalur kabel atau titik dari file "${fileName}" di peta.`, 'info');
      return;
    }

    S.activeKmlViewId = fileId;
    S.layers.cableHighlight.clearLayers();
    const oldBar = document.getElementById('gisKmlViewBar');
    if (oldBar) oldBar.remove();

    const allLatLngs = [];

    const drawGlowLine = (lines, glowColor, coreColor, labelPrefix) => {
      lines.forEach(l => {
        if (!Array.isArray(l.coords) || l.coords.length < 2) return;
        l.coords.forEach(pt => allLatLngs.push(pt));
        L.polyline(l.coords, { color: glowColor, weight: 16, opacity: 0.42, lineCap: 'round', lineJoin: 'round', interactive: false }).addTo(S.layers.cableHighlight);
        L.polyline(l.coords, { color: '#ffffff', weight: 9, opacity: 0.92, lineCap: 'round', lineJoin: 'round', interactive: false }).addTo(S.layers.cableHighlight);
        L.polyline(l.coords, { color: coreColor, weight: 4.8, opacity: 1, lineCap: 'round', lineJoin: 'round', interactive: false })
          .bindTooltip(`👁️ ${labelPrefix}: ${escapeHtml(l.name || '-')}`, { sticky: true })
          .addTo(S.layers.cableHighlight);
      });
    };

    drawGlowLine(feeders, '#38bdf8', '#00e5ff', 'Feeder');
    drawGlowLine(dists, '#fb7185', '#ff1744', 'Distribusi');
    drawGlowLine(drops, '#fde047', '#ffea00', 'Drop Core');

    const drawGlowPoint = (items, fillColor, radius) => {
      items.forEach(it => {
        if (isNaN(it.lat) || isNaN(it.lng)) return;
        allLatLngs.push([it.lat, it.lng]);
        L.circleMarker([it.lat, it.lng], {
          radius,
          color: '#ffffff',
          fillColor,
          fillOpacity: 0.95,
          weight: 2.5,
          interactive: false
        }).addTo(S.layers.cableHighlight);
      });
    };
    drawGlowPoint(odcs, '#0284c7', 8);
    drawGlowPoint(odps, '#ea580c', 7);
    drawGlowPoint(pels, '#a855f7', 5);

    if (allLatLngs.length > 0) {
      try {
        S.map.fitBounds(L.latLngBounds(allLatLngs), { padding: [55, 55], maxZoom: 17 });
      } catch (_) { }
    }

    const container = document.getElementById('gisMapContainer') || document.body;
    const bar = document.createElement('div');
    bar.id = 'gisKmlViewBar';
    bar.style.cssText = 'position:absolute; bottom:18px; left:50%; transform:translateX(-50%); z-index:1200; background:rgba(15,23,42,0.96); color:#f8fafc; border:2px solid #38bdf8; border-radius:14px; padding:11px 16px; box-shadow:0 12px 30px rgba(0,0,0,0.42); display:flex; flex-wrap:wrap; align-items:center; justify-content:space-between; gap:12px; max-width:94%; min-width:290px; font-family:Inter,Segoe UI,sans-serif;';
    bar.innerHTML = `
      <div>
        <div style="font-size:12px; font-weight:800; color:#38bdf8;">
          👁️ SOROTAN FILE KML/KMZ: <span style="color:#ffffff;">${escapeHtml(fileName)}</span>
        </div>
        <div style="font-size:11px; color:#cbd5e1; margin-top:2px;">
          Jalur Kabel: <b>${totalCables}</b> (Feeder: ${feeders.length}, Distribusi: ${dists.length}, Drop: ${drops.length}) · Titik: <b>${totalPoints}</b>
        </div>
      </div>
      <button type="button" onclick="window.gisClearKmlView()"
        style="background:#ef4444; color:#fff; border:none; border-radius:8px; padding:7px 12px; font-size:11.5px; font-weight:800; cursor:pointer;">
        ✕ Tutup Sorotan
      </button>
    `;
    container.appendChild(bar);
  };

  window.gisFilterKmlManagerList = function (query) {
    const q = String(query || '').trim().toLowerCase();
    const rows = document.querySelectorAll('#gisKmlManagerList .gis-kml-file-row');
    let visibleCount = 0;
    rows.forEach(row => {
      const nameAttr = (row.getAttribute('data-filename') || '').toLowerCase();
      const show = !q || nameAttr.includes(q);
      row.style.display = show ? 'flex' : 'none';
      if (show) visibleCount++;
    });
    const emptyEl = document.getElementById('gisKmlManagerNoMatch');
    if (emptyEl) emptyEl.style.display = visibleCount === 0 ? 'block' : 'none';
  };

  window.gisOpenKmlManagerModal = function (initialQuery = '') {
    const files = S.data.uploadedFiles || [];
    const admin = isAdmin();
    const safeInitial = escapeHtml(String(initialQuery || ''));
    let bodyHtml = '';

    if (files.length === 0) {
      bodyHtml = `
        <div style="padding:20px; text-align:center; color:#64748b; background:#f8fafc; border-radius:10px; border:1px dashed #cbd5e1; font-size:12.5px;">
          Belum ada file KML/KMZ yang diupload.<br>
          Gunakan tombol <b>Import KML/KMZ</b> untuk menambahkan file ke peta.
        </div>
      `;
    } else {
      bodyHtml = `
        <div style="margin-bottom:10px; text-align:left;">
          <input id="gisKmlSearchInput" type="text" value="${safeInitial}"
            oninput="window.gisFilterKmlManagerList(this.value)"
            placeholder="🔍 Cari nama file KML / KMZ..."
            style="width:100%; box-sizing:border-box; padding:9px 12px; border:1.5px solid #cbd5e1; border-radius:10px; font-size:12.5px; outline:none; color:#0f172a; background:#ffffff;">
        </div>
        <div id="gisKmlManagerList" style="display:flex; flex-direction:column; gap:8px; max-height:360px; overflow-y:auto; text-align:left;">
          ${files.slice().reverse().map(f => {
        const dt = f.uploadedAt ? new Date(f.uploadedAt).toLocaleString('id-ID') : '-';
        const c = f.counts || {};
        const kabelCount = (c.feederLines || 0) + (c.distLines || 0) + (c.dropLines || 0);
        const fname = f.name || f.id;
        return `
              <div class="gis-kml-file-row" data-filename="${escapeHtml(fname)}"
                style="display:flex; align-items:center; justify-content:space-between; gap:10px; background:#f8fafc; border:1px solid #e2e8f0; border-radius:10px; padding:10px 12px;">
                <div style="min-width:0;">
                  <div style="font-weight:800; font-size:13px; color:#0f172a; word-break:break-word;">📄 ${escapeHtml(fname)}</div>
                  <div style="font-size:11px; color:#64748b; margin-top:2px;">Upload: ${escapeHtml(dt)}</div>
                  <div style="font-size:11px; color:#334155; margin-top:3px;">
                    ODC: <b>${c.odcs || 0}</b> · ODP: <b>${c.odps || 0}</b> · Pelanggan: <b>${c.pelanggans || 0}</b> · Kabel: <b>${kabelCount}</b>
                  </div>
                </div>
                <div style="display:flex; align-items:center; gap:6px; flex-shrink:0;">
                  <button type="button" onclick="window.gisViewUploadedKml('${escapeHtml(f.id)}')"
                    style="background:#0284c7; color:#fff; border:none; border-radius:8px; padding:7px 11px; font-size:11.5px; font-weight:700; cursor:pointer; white-space:nowrap;"
                    title="Lihat & sorot jalur kabel file ini di peta">
                    👁️ View
                  </button>
                  ${admin ? `
                    <button type="button" onclick="window.gisDeleteUploadedKml('${escapeHtml(f.id)}')"
                      style="background:#ef4444; color:#fff; border:none; border-radius:8px; padding:7px 11px; font-size:11.5px; font-weight:700; cursor:pointer; white-space:nowrap;">
                      🗑️ Hapus
                    </button>
                  ` : ''}
                </div>
              </div>
            `;
      }).join('')}
        </div>
        <div id="gisKmlManagerNoMatch" style="display:none; padding:16px; text-align:center; color:#64748b; font-size:12px;">
          Tidak ada file KML/KMZ yang cocok dengan pencarian.
        </div>
      `;
    }

    Swal.fire({
      title: '📁 Daftar File KML / KMZ Terupload',
      html: bodyHtml,
      width: 600,
      showConfirmButton: true,
      confirmButtonText: 'Tutup',
      confirmButtonColor: '#334155',
      didOpen: () => {
        if (initialQuery) {
          window.gisFilterKmlManagerList(initialQuery);
        }
      }
    });
  };

  window.gisDeleteUploadedKml = function (fileId) {
    if (!isAdmin()) {
      Swal.fire('Akses Dibatasi', 'Hanya Admin yang dapat menghapus file KML/KMZ!', 'warning');
      return;
    }
    const targetFile = (S.data.uploadedFiles || []).find(f => f.id === fileId);
    const fileLabel = targetFile ? targetFile.name : fileId;

    Swal.fire({
      title: 'Hapus File & Data di Peta?',
      html: `File <b>${escapeHtml(fileLabel)}</b> beserta seluruh pin & jalur kabel dari file ini akan <b>dihapus permanen dari peta</b>.`,
      icon: 'warning',
      showCancelButton: true,
      confirmButtonText: '🗑️ Ya, Hapus Semua',
      cancelButtonText: 'Batal',
      confirmButtonColor: '#ef4444',
      cancelButtonColor: '#64748b'
    }).then((res) => {
      if (!res.isConfirmed) return;

      const keepNotFromFile = (arr) => (arr || []).filter(item => item.sourceFileId !== fileId);
      const beforeCount =
        (S.data.odcs || []).length +
        (S.data.odps || []).length +
        (S.data.pelanggans || []).length +
        (S.data.feederLines || []).length +
        (S.data.distLines || []).length +
        (S.data.dropLines || []).length;

      S.data.odcs = keepNotFromFile(S.data.odcs);
      S.data.odps = keepNotFromFile(S.data.odps);
      S.data.pelanggans = keepNotFromFile(S.data.pelanggans);
      S.data.feederLines = keepNotFromFile(S.data.feederLines);
      S.data.distLines = keepNotFromFile(S.data.distLines);
      S.data.dropLines = keepNotFromFile(S.data.dropLines);
      S.data.uploadedFiles = (S.data.uploadedFiles || []).filter(f => f.id !== fileId);
      if (S.activeKmlViewId === fileId) window.gisClearKmlView();

      const afterCount =
        S.data.odcs.length +
        S.data.odps.length +
        S.data.pelanggans.length +
        S.data.feederLines.length +
        S.data.distLines.length +
        S.data.dropLines.length;
      const removedCount = Math.max(0, beforeCount - afterCount);

      saveLocalData();
      populateDesaFilter();
      renderAllLayers();

      Swal.fire({
        icon: 'success',
        title: '🗑️ File & Data Peta Dihapus',
        text: `File "${fileLabel}" dan ${removedCount} objeknya berhasil dihapus dari peta.`,
        timer: 2500,
        showConfirmButton: false
      });
    });
  };

  window.gisHandleFileImport = async function (event) {
    const file = event.target.files && event.target.files[0];
    if (!file) return;

    Swal.fire({
      title: 'Membaca ' + escapeHtml(file.name) + '...',
      text: 'Sedang mengekstrak struktur KML untuk preview di peta...',
      allowOutsideClick: false,
      didOpen: () => Swal.showLoading()
    });

    try {
      let kmlText = '';
      if (file.name.toLowerCase().endsWith('.kmz')) {
        if (typeof JSZip === 'undefined') throw new Error('JSZip belum termuat!');
        const zip = await JSZip.loadAsync(file);
        const kmlFile = Object.values(zip.files).find(f => f.name.toLowerCase().endsWith('.kml'));
        if (!kmlFile) throw new Error('File KML tidak ditemukan di dalam arsip KMZ!');
        kmlText = await kmlFile.async('string');
      } else {
        kmlText = await file.text();
      }

      const parser = new DOMParser();
      const xmlDoc = parser.parseFromString(kmlText, 'text/xml');
      const placemarks = Array.from(xmlDoc.getElementsByTagName('Placemark'));

      const fileId = 'kml_' + Date.now() + '_' + Math.random().toString(36).slice(2, 7);
      const parsed = {
        odcs: [],
        odps: [],
        pelanggans: [],
        feederLines: [],
        distLines: [],
        dropLines: []
      };

      placemarks.forEach((pm, i) => {
        const nameEl = pm.getElementsByTagName('name')[0];
        const name = nameEl ? nameEl.textContent.trim() : '';
        const styleEl = pm.getElementsByTagName('styleUrl')[0];
        const style = (styleEl ? styleEl.textContent.trim() : '').toLowerCase();

        // Cari folder induk jika ada
        let folderName = '';
        let parent = pm.parentElement;
        while (parent && parent.nodeName !== 'kml') {
          if (parent.nodeName === 'Folder') {
            const fNameEl = parent.getElementsByTagName('name')[0];
            if (fNameEl) {
              folderName = fNameEl.textContent.trim().toLowerCase();
              break;
            }
          }
          parent = parent.parentElement;
        }

        const pointEl = pm.getElementsByTagName('Point')[0];
        const lineEl = pm.getElementsByTagName('LineString')[0];

        if (pointEl) {
          const coordEl = pointEl.getElementsByTagName('coordinates')[0];
          if (coordEl) {
            const parts = coordEl.textContent.trim().split(',').map(Number);
            const lng = parts[0];
            const lat = parts[1];
            if (!isNaN(lat) && !isNaN(lng)) {
              const detectedDesa = getCorrectKecamatan({ lat, lng }) || 'IMPORT';
              const u = name.toUpperCase();
              if (folderName.includes('odc') || style.includes('odc') || (u.includes('ODC') && !u.includes('ODP'))) {
                parsed.odcs.push({ id: 'odc_' + Date.now() + '_' + i, name, lat, lng, kec: detectedDesa, desa: detectedDesa, sourceFileId: fileId, sourceFileName: file.name });
              } else if (folderName.includes('odp') || style.includes('odp') || u.includes('ODP') || /^[A-Z]{2,4}[-/_][0-9]+/i.test(u)) {
                parsed.odps.push({ id: 'odp_' + Date.now() + '_' + i, name, lat, lng, kec: detectedDesa, desa: detectedDesa, sourceFileId: fileId, sourceFileName: file.name });
              } else {
                // Ekstrak ID Pelanggan resmi dari <description> atau <name> file KML/KMZ agar tidak hilang saat import!
                const descEl = pm.getElementsByTagName('description')[0];
                const rawDesc = descEl ? descEl.textContent : '';
                const plainDesc = rawDesc.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
                let extractedId = '';
                const idPatterns = [
                  /ID\s*Pelanggan\s*[:\-]?\s*([0-9a-zA-Z\-_]+\/[0-9a-zA-Z\-_\/]+)/i,
                  /\bID\s*[:\-]\s*([0-9a-zA-Z\-_]+\/[0-9a-zA-Z\-_\/]+)/i,
                  /\b([0-9]{1,6}\/RTL\/[0-9a-zA-Z\-_\/]+)\b/i,
                  /\b([0-9]{1,6}\/[A-Z]{2,6}[-_][0-9a-zA-Z\-_\/]+)\b/i,
                  /\b(cl\d{3,6})\b/i
                ];
                for (const rx of idPatterns) {
                  const m1 = plainDesc.match(rx) || name.match(rx);
                  if (m1 && m1[1] && !/^plg_/i.test(m1[1])) {
                    extractedId = m1[1].trim();
                    break;
                  }
                }
                const odpMatch = plainDesc.match(/ODP\s*(?:TERHUBUNG)?\s*[:\-]?\s*([A-Z0-9\-\/_]+)/i);
                const extractedOdp = (odpMatch && odpMatch[1] && odpMatch[1] !== '-') ? odpMatch[1].trim() : '-';

                parsed.pelanggans.push({
                  id: extractedId || ('plg_' + Date.now() + '_' + i),
                  nama: name || ('Pelanggan ' + (i + 1)),
                  lat,
                  lng,
                  odp: extractedOdp,
                  kec: detectedDesa,
                  desa: detectedDesa,
                  alamat: '-',
                  hasDropcore: false,
                  sourceFileId: fileId,
                  sourceFileName: file.name
                });
              }
            }
          }
        } else if (lineEl) {
          const coordEl = lineEl.getElementsByTagName('coordinates')[0];
          if (coordEl) {
            const pts = coordEl.textContent.trim().split(/\s+/).map(c => {
              const p = c.split(',').map(Number);
              return [p[1], p[0]];
            }).filter(p => !isNaN(p[0]) && !isNaN(p[1]));

            if (pts.length >= 2) {
              const lineObj = { id: 'line_' + Date.now() + '_' + i, name: name || 'Jalur Kabel', coords: pts, sourceFileId: fileId, sourceFileName: file.name };
              if (folderName.includes('feeder') || style.includes('feeder') || name.toUpperCase().includes('FEEDER')) {
                parsed.feederLines.push(lineObj);
              } else if (folderName.includes('distribusi') || style.includes('distribusi') || name.toUpperCase().includes('DISTRIBUSI')) {
                parsed.distLines.push(lineObj);
              } else {
                parsed.dropLines.push(lineObj);
              }
            }
          }
        }
      });

      const totalItems = parsed.odcs.length + parsed.odps.length + parsed.pelanggans.length +
        parsed.feederLines.length + parsed.distLines.length + parsed.dropLines.length;

      if (totalItems === 0) {
        Swal.fire('Data Kosong', 'Tidak ditemukan data titik atau jalur kabel yang valid dalam file KML.', 'warning');
        return;
      }

      Swal.close();
      S.pendingKmlPreview = { fileId, fileName: file.name, parsed, totalItems };
      showKmlPreviewOnMap(S.pendingKmlPreview);
    } catch (err) {
      Swal.fire('Gagal Import', err.message, 'error');
    } finally {
      event.target.value = '';
    }
  };

  // KML Generator
  function generateKmlString() {
    return `<?xml version="1.0" encoding="UTF-8"?>
<kml xmlns="http://www.opengis.net/kml/2.2">
  <Document>
    <name>JARINGAN FIBER OPTIK NOC MAHAWIRA</name>
    <open>1</open>
    <Style id="style-odc"><IconStyle><color>ff00ffff</color><scale>1.3</scale><Icon><href>http://maps.google.com/mapfiles/kml/shapes/triangle.png</href></Icon></IconStyle><LabelStyle><color>ffffffff</color><scale>0.85</scale></LabelStyle></Style>
    <Style id="style-odp"><IconStyle><color>ff0000ff</color><scale>1.1</scale><Icon><href>http://maps.google.com/mapfiles/kml/shapes/triangle.png</href></Icon></IconStyle><LabelStyle><color>ffffffff</color><scale>0.8</scale></LabelStyle></Style>
    <Style id="style-pelanggan"><IconStyle><color>ffffffff</color><scale>1.0</scale><Icon><href>http://maps.google.com/mapfiles/kml/pushpin/ylw-pushpin.png</href></Icon></IconStyle><LabelStyle><color>ffffffff</color><scale>0.75</scale></LabelStyle></Style>
    <Style id="style-feeder"><LineStyle><color>ffff0000</color><width>4</width></LineStyle><LabelStyle><scale>0</scale></LabelStyle></Style>
    <Style id="style-distribusi"><LineStyle><color>ff0000ff</color><width>3</width></LineStyle><LabelStyle><scale>0</scale></LabelStyle></Style>
    <Style id="style-dropcore"><LineStyle><color>ff00ffff</color><width>1.8</width></LineStyle><LabelStyle><scale>0</scale></LabelStyle></Style>
    <Style id="style-cutpoint"><IconStyle><color>ff0000ff</color><scale>1.2</scale><Icon><href>http://maps.google.com/mapfiles/kml/shapes/cross-hairs.png</href></Icon></IconStyle></Style>

    <Folder>
      <name>Jalur Feeder (${(S.data.feederLines || []).length})</name>
      ${(S.data.feederLines || []).map(l => `<Placemark><name>${escapeHtml(l.name)}</name><styleUrl>#style-feeder</styleUrl><LineString><tessellate>1</tessellate><coordinates>${l.coords.map(pt => `${pt[1]},${pt[0]},0`).join(' ')}</coordinates></LineString></Placemark>`).join('')}
    </Folder>
    <Folder>
      <name>Jalur Distribusi (${(S.data.distLines || []).length})</name>
      ${(S.data.distLines || []).map(l => `<Placemark><name>${escapeHtml(l.name)}</name><styleUrl>#style-distribusi</styleUrl><LineString><tessellate>1</tessellate><coordinates>${l.coords.map(pt => `${pt[1]},${pt[0]},0`).join(' ')}</coordinates></LineString></Placemark>`).join('')}
    </Folder>
    <Folder>
      <name>Jalur Drop Core (${(S.data.dropLines || []).length})</name>
      ${(S.data.dropLines || []).map(l => `<Placemark><name>${escapeHtml(l.name)}</name><styleUrl>#style-dropcore</styleUrl><LineString><tessellate>1</tessellate><coordinates>${l.coords.map(pt => `${pt[1]},${pt[0]},0`).join(' ')}</coordinates></LineString></Placemark>`).join('')}
    </Folder>
    <Folder>
      <name>Titik ODC (${(S.data.odcs || []).length})</name>
      ${(S.data.odcs || []).map(o => `<Placemark><name>${escapeHtml(o.name)}</name><styleUrl>#style-odc</styleUrl><Point><coordinates>${o.lng},${o.lat},0</coordinates></Point></Placemark>`).join('')}
    </Folder>
    <Folder>
      <name>Titik ODP (${(S.data.odps || []).length})</name>
      ${(S.data.odps || []).map(o => `<Placemark><name>${escapeHtml(o.name)}</name><styleUrl>#style-odp</styleUrl><Point><coordinates>${o.lng},${o.lat},0</coordinates></Point></Placemark>`).join('')}
    </Folder>
    <Folder>
      <name>Titik Pelanggan (${(S.data.pelanggans || []).length})</name>
      ${(S.data.pelanggans || []).map(c => {
      const isDead = !!c.isModemDead;
      const isOnline = !!(c.modemData && c.modemData.is_active);
      const statusStr = isDead ? '🔴 MODEM MATI' : (isOnline ? '🟢 ONLINE' : '⚪ OFFLINE');
      return `<Placemark><name>${escapeHtml(c.nama)}</name><styleUrl>#style-pelanggan</styleUrl><description><![CDATA[ID: ${escapeHtml(c.id || '-')}<br>ODP: ${escapeHtml(c.odp || '-')}<br>Status: ${statusStr}<br>IP: ${escapeHtml(c.modemData?.ip_address || '-')}<br>Redaman: ${escapeHtml(c.modemData?.optical?.rx_power || '-')}]]></description><Point><coordinates>${c.lng},${c.lat},0</coordinates></Point></Placemark>`;
    }).join('')}
    </Folder>
    ${(S.data.cutPoints && S.data.cutPoints.length > 0) ? `
    <Folder>
      <name>Titik Ujung Kabel / Cut (${S.data.cutPoints.length})</name>
      ${S.data.cutPoints.map(cp => `<Placemark><name>✂️ Ujung Kabel: ${escapeHtml(cp.originalName || 'Kabel')}</name><styleUrl>#style-cutpoint</styleUrl><Point><coordinates>${cp.lng},${cp.lat},0</coordinates></Point></Placemark>`).join('')}
    </Folder>
    ` : ''}
  </Document>
</kml>`;
  }

  window.gisExportKml = function () {
    const kml = generateKmlString();
    const blob = new Blob([kml], { type: 'application/vnd.google-earth.kml+xml' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `JARINGAN_MAHAWIRA_${new Date().toISOString().slice(0, 10)}.kml`;
    a.click();
    URL.revokeObjectURL(url);
  };

  window.gisExportKmz = async function () {
    if (typeof JSZip === 'undefined') {
      window.gisExportKml();
      return;
    }
    const zip = new JSZip();
    zip.file('doc.kml', generateKmlString());
    const content = await zip.generateAsync({ type: 'blob' });
    const url = URL.createObjectURL(content);
    const a = document.createElement('a');
    a.href = url;
    a.download = `JARINGAN_MAHAWIRA_${new Date().toISOString().slice(0, 10)}.kmz`;
    a.click();
    URL.revokeObjectURL(url);
  };

  // GPS Live Tracking
  window.gisLocateUser = function () {
    if (!navigator.geolocation) {
      Swal.fire('GPS', 'Geolocation tidak didukung.', 'error');
      return;
    }

    navigator.geolocation.getCurrentPosition(
      pos => {
        const lat = pos.coords.latitude;
        const lng = pos.coords.longitude;
        const accuracy = Math.round(pos.coords.accuracy || 10);

        S.layers.userGps.clearLayers();

        L.circle([lat, lng], { radius: accuracy, color: '#2563eb', fillOpacity: 0.15 }).addTo(S.layers.userGps);

        const marker = L.circleMarker([lat, lng], {
          radius: 9,
          fillColor: '#2563eb',
          color: '#ffffff',
          weight: 3,
          fillOpacity: 1
        }).addTo(S.layers.userGps);

        const nearby = S.data.odps.map(o => ({
          name: o.name,
          dist: Math.round(calcDistM(lat, lng, o.lat, o.lng))
        })).sort((a, b) => a.dist - b.dist).slice(0, 3);

        const nearbyText = nearby.map(o => `<li><b>${escapeHtml(o.name)}</b>: ${o.dist} meter</li>`).join('');

        marker.bindPopup(`
          <div style="font-family:'Segoe UI',sans-serif; padding:10px; font-size:12px; color:#1e293b;">
            <div style="font-weight:800; color:#2563eb; margin-bottom:4px;">📍 POSISI ANDA</div>
            <div>Akurasi GPS: &plusmn;${accuracy} m</div>
            <hr style="margin:6px 0; border:none; border-top:1px solid #e2e8f0;">
            <div style="font-weight:700;">ODP Terdekat:</div>
            <ul style="margin:4px 0 0 16px; padding:0;">${nearbyText}</ul>
          </div>
        `).openPopup();

        S.map.flyTo([lat, lng], 18);
        setTimeout(() => {
          window.gisRenderPelangganMarkers();
        }, 400);
      },
      err => {
        Swal.fire('GPS', err.message, 'warning');
      },
      { enableHighAccuracy: true, timeout: 8000 }
    );
  };

  // Layer Toggle
  window.gisToggleLayer = function (layerKey) {
    const layer = S.layers[layerKey];
    if (!layer || !S.map) return;
    const btn = document.querySelector(`.gis-pill[data-layer="${layerKey}"]`);
    if (S.map.hasLayer(layer)) {
      S.map.removeLayer(layer);
      if (btn) btn.classList.remove('active');
    } else {
      S.map.addLayer(layer);
      if (btn) btn.classList.add('active');
    }
  };

  // Switch Base Layer
  window.gisSwitchBaseLayer = function (type) {
    Object.values(S.baseLayers).forEach(l => {
      if (S.map.hasLayer(l)) S.map.removeLayer(l);
    });
    if (S.baseLayers[type]) {
      S.baseLayers[type].addTo(S.map);
      S.activeBaseLayer = type;
    }
  };

  // Filter Kecamatan
  window.gisFilterKecamatan = function (kec) {
    S.filterKecamatan = kec;
    renderAllLayers();
  };

  // Filter Khusus: Pelanggan Tanpa ID (Hanya pada menu Filter Layer paling bawah)
  window.gisToggleFilterTanpaId = function () {
    S.filterTanpaId = !S.filterTanpaId;
    const pill = document.getElementById('gisPillTanpaId');
    if (pill) {
      if (S.filterTanpaId) {
        pill.classList.add('active');
        pill.style.background = '#f59e0b';
        pill.style.borderColor = '#d97706';
        pill.style.color = '#ffffff';
        pill.style.fontWeight = '800';
      } else {
        pill.classList.remove('active');
        pill.style.background = '#fef3c7';
        pill.style.borderColor = '#f59e0b';
        pill.style.color = '#92400e';
        pill.style.fontWeight = '800';
      }
    }

    if (typeof window.gisRenderPelangganMarkers === 'function') {
      window.gisRenderPelangganMarkers();
    }
  };

  // Fullscreen
  window.gisToggleFullscreen = function () {
    const container = document.getElementById('gisMapContainer');
    if (!container) return;
    if (!document.fullscreenElement) container.requestFullscreen().catch(() => { });
    else document.exitFullscreen().catch(() => { });
    setTimeout(() => { S.map.invalidateSize(); }, 300);
  };

  // Pasang Baru (PSB) Registration Hook
  window.gisRegisterPsbCustomer = function (nama, id, odpName, lat, lng, alamat, kec) {
    if (!lat || !lng || isNaN(lat) || isNaN(lng)) return;
    const resolvedDesa = getCorrectKecamatan({ lat: parseFloat(lat), lng: parseFloat(lng), odp: odpName, alamat, kec }) || 'DESA SUKODONO';
    const newCust = {
      id: id || ('plg_' + Date.now()),
      nama: String(nama || 'PELANGGAN BARU').toUpperCase(),
      lat: parseFloat(lat),
      lng: parseFloat(lng),
      odp: odpName || '-',
      desa: resolvedDesa,
      kec: resolvedDesa,
      alamat: alamat || '-',
      hasDropcore: true
    };
    S.data.pelanggans.push(newCust);

    let targetOdp = null;
    if (odpName && odpName !== '-') {
      targetOdp = S.data.odps.find(o => o.name.toUpperCase().includes(odpName.toUpperCase()) || odpName.toUpperCase().includes(o.name.toUpperCase()));
    }
    if (!targetOdp) {
      let minD = Infinity;
      S.data.odps.forEach(o => {
        const d = calcDistM(lat, lng, o.lat, o.lng);
        if (d < minD) { minD = d; targetOdp = o; }
      });
    }

    if (targetOdp) {
      const newDropLine = {
        id: 'drop_psb_' + Date.now(),
        name: `${newCust.nama} -> ${targetOdp.name}`,
        coords: [[parseFloat(lat), parseFloat(lng)], [targetOdp.lat, targetOdp.lng]]
      };
      S.data.dropLines.push(newDropLine);
      newCust.odp = targetOdp.name;
      S.lastAddedCableId = newDropLine.id;
      S.lastAddedCableType = 'dropcore';
    }
    saveLocalData();
    renderAllLayers();
  };

  window.initNetworkMap = initNetworkMap;

})();
