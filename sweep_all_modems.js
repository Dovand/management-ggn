const fs = require('fs');
const net = require('net');
const http = require('http');
const querystring = require('querystring');
const path = require('path');

// Router configuration map
const ROUTERS = [
  { id: 'wonorejo', host: '103.76.108.2', socksPort: 2080, direct: true },
  { id: 'kota', host: '103.76.108.10', socksPort: 2080, direct: true },
  { id: 'sukodono', host: '103.76.108.11', socksPort: 2080, direct: false },
  { id: 'server banjarwaru', host: '151.242.173.250', socksPort: 2080, direct: false },
  { id: 'randuagung', host: '103.76.109.145', socksPort: 2080, direct: false },
  { id: 'tekung', host: '103.76.108.12', socksPort: 2080, direct: false },
  { id: 'kebonan', host: '103.76.108.13', socksPort: 2080, direct: false }
];

function getRouterConfig(routerId, ip) {
  if (routerId) {
    const match = ROUTERS.find(r => r.id === routerId);
    if (match) return match;
  }
  if (ip) {
    if (ip.startsWith('10.10.') || ip.startsWith('10.12.')) return ROUTERS.find(r => r.id === 'wonorejo');
    if (ip.startsWith('172.16.5.')) return ROUTERS.find(r => r.id === 'kota');
    if (ip.startsWith('192.168.12') || ip.startsWith('192.168.121.')) return ROUTERS.find(r => r.id === 'sukodono');
    if (ip.startsWith('192.168.20.')) return ROUTERS.find(r => r.id === 'server banjarwaru');
    if (ip.startsWith('172.16.145.')) return ROUTERS.find(r => r.id === 'randuagung');
    if (ip.startsWith('172.16.12.')) return ROUTERS.find(r => r.id === 'tekung');
    if (ip.startsWith('10.10.100.')) return ROUTERS.find(r => r.id === 'kebonan');
  }
  return ROUTERS[0];
}

// Tunnel socket: Direct socket first (for Wonorejo / Kota VPN), or SOCKS4 on port 2080
function createTunnelSocket(targetIp, targetPort, routerCfg, timeout = 2500) {
  return new Promise((resolve, reject) => {
    // If router is marked direct, try direct socket
    if (routerCfg && routerCfg.direct) {
      const s = new net.Socket();
      s.setTimeout(timeout);
      s.connect(targetPort, targetIp, () => resolve(s));
      s.on('error', () => {
        // Fallback to SOCKS if direct fails
        trySocks();
      });
      s.on('timeout', () => {
        s.destroy();
        trySocks();
      });
      return;
    }

    trySocks();

    function trySocks() {
      const rHost = routerCfg ? routerCfg.host : '103.76.108.2';
      const sPort = routerCfg ? (routerCfg.socksPort || 2080) : 2080;
      const sock = new net.Socket();
      sock.setTimeout(timeout);
      sock.connect(sPort, rHost, () => {
        const ipParts = targetIp.split('.').map(Number);
        const portHigh = (targetPort >> 8) & 0xff;
        const portLow = targetPort & 0xff;
        sock.write(Buffer.from([0x04, 0x01, portHigh, portLow, ...ipParts, 0x00]));
      });
      sock.once('data', d => {
        if (d[0] === 0x00 && d[1] === 0x5a) {
          resolve(sock);
        } else {
          sock.destroy();
          reject(new Error('SOCKS4 rejected'));
        }
      });
      sock.on('error', (err) => reject(err));
      sock.on('timeout', () => { sock.destroy(); reject(new Error('SOCKS4 timeout')); });
    }
  });
}

function decodeEntities(str) {
  if (!str) return '';
  return str.replace(/&#(\d+);/g, (match, dec) => String.fromCharCode(dec))
            .replace(/&#x([0-9a-f]+);/gi, (match, hex) => String.fromCharCode(parseInt(hex, 16)))
            .replace(/&nbsp;/g, ' ')
            .replace(/&quot;/g, '"')
            .replace(/&amp;/g, '&')
            .trim();
}

async function httpTunnelRequest(targetIp, targetPort, routerCfg, path = '/', method = 'GET', headers = {}, postData = null, timeout = 2500) {
  const sock = await createTunnelSocket(targetIp, targetPort, routerCfg, timeout);
  return new Promise((resolve, reject) => {
    const reqHeaders = {
      'Host': targetIp,
      'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
      'Connection': 'close',
      ...headers
    };
    if (postData) {
      reqHeaders['Content-Type'] = 'application/x-www-form-urlencoded';
      reqHeaders['Content-Length'] = Buffer.byteLength(postData);
    }
    const req = http.request({
      createConnection: () => sock,
      method,
      path,
      headers: reqHeaders,
      timeout
    }, res => {
      let body = '';
      res.on('data', c => body += c);
      res.on('end', () => {
        resolve({
          statusCode: res.statusCode,
          headers: res.headers,
          body
        });
      });
    });
    req.on('error', reject);
    req.on('timeout', () => { req.destroy(); reject(new Error('Request timeout')); });
    if (postData) req.write(postData);
    req.end();
  });
}

// Probe a single modem via Web GUI
async function probeModemWeb(ip, routerCfg) {
  try {
    const init = await httpTunnelRequest(ip, 80, routerCfg, '/', 'GET', {}, null, 2500);
    if (!init || !init.body) return null;

    const html = init.body;
    const cookie = (init.headers['set-cookie'] || []).map(c => c.split(';')[0]).join('; ');
    const titleMatch = html.match(/<title>([^<]*)<\/title>/i);
    const title = titleMatch ? titleMatch[1].trim() : '';
    const tUpper = title.toUpperCase();

    let detectedBrand = 'ZTE';
    let detectedModel = '-';

    if (tUpper.includes('OPTINET') || html.includes('OptiNet')) {
      detectedBrand = 'OptiNet';
      detectedModel = title.replace(/^OptiNet-?/i, '').trim() || 'JS-680L';
    } else if (/ZXHN[\s-_]*F670L/i.test(html) || /F670L/i.test(tUpper)) {
      detectedBrand = 'ZTE'; detectedModel = 'F670L';
    } else if (/ZXHN[\s-_]*F670\b/i.test(html) || /F670\b/i.test(tUpper)) {
      detectedBrand = 'ZTE'; detectedModel = 'F670';
    } else if (/ZXHN[\s-_]*F677/i.test(html) || /F677/i.test(tUpper)) {
      detectedBrand = 'ZTE'; detectedModel = 'F677';
    } else if (/ZXHN[\s-_]*F663/i.test(html) || /F663/i.test(tUpper)) {
      detectedBrand = 'ZTE'; detectedModel = 'F663NV3a';
    } else if (/XP663/i.test(html) || tUpper.includes('XP663')) {
      detectedBrand = 'ZTE'; detectedModel = 'XP663N';
    } else if (/F609/i.test(html) || tUpper.includes('F609')) {
      detectedBrand = 'ZTE'; detectedModel = 'F609';
    } else if (/F660/i.test(html) || tUpper.includes('F660')) {
      detectedBrand = 'ZTE'; detectedModel = 'F660';
    } else if (/F451/i.test(html) || tUpper.includes('F451')) {
      detectedBrand = 'ZTE'; detectedModel = 'F451';
    } else if (/F452/i.test(html) || tUpper.includes('F452')) {
      detectedBrand = 'ZTE'; detectedModel = 'F452';
    } else if (/F477/i.test(html) || tUpper.includes('F477')) {
      detectedBrand = 'ZTE'; detectedModel = 'F477V2';
    } else if (/GM220/i.test(html) || tUpper.includes('GM220')) {
      detectedBrand = 'Fiberhome'; detectedModel = 'GM220-S';
    } else if (/HG8245/i.test(html) || tUpper.includes('HG8245') || tUpper.includes('HUAWEI')) {
      detectedBrand = 'Huawei'; detectedModel = 'HG8245H';
    } else if (title && title !== 'ZTE ONT' && title !== 'Login' && title !== 'Document') {
      detectedModel = title;
    }

    const tokenMatch = html.match(/getObj\("Frm_Logintoken"\)\.value\s*=\s*"(\d+)"/) || html.match(/Frm_Logintoken[^>]*value="([^"]+)"/i);
    const token = tokenMatch ? tokenMatch[1] : '1';

    const creds = [
      ['admin', 'admin'],
      ['user', 'user'],
      ['useradmin', 'isthebest'],
      ['superadmin', 'suportadmin'],
      ['telecomadmin', 'admintelecom'],
      ['superadmin', 'sigma123'],
      ['admin', 'telkomdso123']
    ];

    let sessionCookie = '';
    let loggedInUser = '';

    for (const [u, p] of creds) {
      const postData = querystring.stringify({
        action: 'login',
        Username: u,
        username: u,
        Password: p,
        password: p,
        Frm_Logintoken: token
      });

      try {
        const loginRes = await httpTunnelRequest(ip, 80, routerCfg, '/', 'POST', { 'Cookie': cookie }, postData, 2000);
        if (loginRes.statusCode === 302 || Boolean(loginRes.headers.location) || loginRes.headers['set-cookie']?.some(c => c.includes('SID='))) {
          sessionCookie = (loginRes.headers['set-cookie'] || []).map(c => c.split(';')[0]).join('; ');
          loggedInUser = u;
          break;
        }
      } catch (_) {}
    }

    if (!loggedInUser) {
      return {
        brand: detectedBrand,
        model: detectedModel !== '-' ? detectedModel : (title || '-'),
        serial: '-',
        rx_power: '-',
        rx_val: null,
        status: 'Web Auth Failed'
      };
    }

    const allCookies = [cookie, sessionCookie].filter(Boolean).join('; ');

    // Register session
    await httpTunnelRequest(ip, 80, routerCfg, '/start.ghtml', 'GET', { 'Cookie': allCookies }, null, 2000).catch(() => {});

    // Fetch Dev Info
    let devHtml = '';
    try {
      const devRes = await httpTunnelRequest(ip, 80, routerCfg, '/getpage.gch?pid=1002&nextpage=status_dev_info_t.gch', 'GET', { 'Cookie': allCookies }, null, 2500);
      devHtml = devRes.body || '';
    } catch (_) {}

    const inforMap = {};
    if (devHtml) {
      const inforMatch = devHtml.match(/<table[^>]*class=["']infor["'][^>]*>([\s\S]*?)<\/table>/i);
      if (inforMatch) {
        const rows = inforMatch[1].match(/<tr[^>]*>([\s\S]*?)<\/tr>/gi) || [];
        for (const r of rows) {
          const cols = (r.match(/<td[^>]*>([\s\S]*?)<\/td>/gi) || []).map(c => decodeEntities(c.replace(/<[^>]+>/g, '').trim()));
          if (cols.length >= 2) {
            inforMap[cols[0].toLowerCase()] = cols[1];
          }
        }
      }
    }

    let model = (detectedModel && detectedModel !== '-') ? detectedModel : (inforMap['model'] || inforMap['model name'] || title);
    let rawSerial = inforMap['pon serial number'] || inforMap['gpon sn'] || inforMap['serial number'] || inforMap['epon sn'] || inforMap['pon mac'] || inforMap['mac address'] || '-';

    // Extract clean ONT Serial Number
    let serial = rawSerial;
    const snMatch = String(rawSerial).match(/\b(ZTGE[0-9A-Fa-f]{8}|ZTEG[0-9A-Fa-f]{8}|RTEG[0-9A-Fa-f]{8}|RTEE[0-9A-Fa-f]{8}|ZXIC[0-9A-Fa-f]{8}|HWTC[0-9A-Fa-f]{8}|485754[0-9A-Fa-f]{10}|ALCL[0-9A-Fa-f]{8}|FHTT[0-9A-Fa-f]{8})\b/i);
    if (snMatch) {
      serial = snMatch[1].toUpperCase();
    }

    let rxVal = null;
    let rxDbm = '-';
    let txDbm = '-';
    let voltV = '-';
    let tempC = '-';

    const candidatePages = ['epon_status_link_info_t.gch', 'gpon_status_link_t.gch', 'pon_status_link_info_t.gch', 'status_pon_status_t.gch'];
    for (const pg of candidatePages) {
      if (rxVal !== null) break;
      try {
        const optRes = await httpTunnelRequest(ip, 80, routerCfg, `/getpage.gch?pid=1002&nextpage=${pg}`, 'GET', { 'Cookie': allCookies }, null, 2500);
        const pContent = optRes.body || '';
        if (pContent) {
          const rxMatch = pContent.match(/var\s+RxPower\s*=\s*"(-?[0-9]+(?:\.[0-9]+)?)"/i) ||
            pContent.match(/(?:RxPower|RxOpticalPower|Rx_Power|optical_rx_power)\s*[:=]\s*["']?(-?[0-9]+(?:\.[0-9]+)?)/i) ||
            pContent.match(/(?:Rx\s*Power|Rx\s*Optical\s*Power|Receive\s*Power)[^<]*<\/td>\s*<td[^>]*>[\s]*(-?[0-9]+(?:\.[0-9]+)?)/i) ||
            pContent.match(/id=["']Frm_RxPower["'][^>]*>([ -]?[0-9]+(?:\.[0-9]+)?)</i);

          const txMatch = pContent.match(/var\s+TxPower\s*=\s*"(-?[0-9]+(?:\.[0-9]+)?)"/i) ||
            pContent.match(/(?:TxPower|TxOpticalPower|Tx_Power)\s*[:=]\s*["']?(-?[0-9]+(?:\.[0-9]+)?)/i);

          const voltMatch = pContent.match(/id=["']Frm_Volt["'][^>]*>([0-9]+(?:\.[0-9]+)?)</i) || pContent.match(/var\s+Volt\s*=\s*"([0-9]+)"/i);
          const tempMatch = pContent.match(/id=["']Frm_Temp["'][^>]*>([0-9]+(?:\.[0-9]+)?)</i) || pContent.match(/var\s+Temp\s*=\s*"([0-9]+)"/i);

          if (rxMatch) {
            const raw = parseFloat(rxMatch[1]);
            rxVal = parseFloat((Math.abs(raw) > 1000 ? raw / 10000 : raw).toFixed(2));
            rxDbm = `${rxVal.toFixed(2)} dBm`;
          }
          if (txMatch) {
            const raw = parseFloat(txMatch[1]);
            txDbm = `${(Math.abs(raw) > 1000 ? raw / 10000 : raw).toFixed(2)} dBm`;
          }
          if (voltMatch) {
            const raw = parseFloat(voltMatch[1]);
            voltV = `${(raw > 100 ? raw / 1000000 : raw).toFixed(2)} V`;
          }
          if (tempMatch && tempMatch[1] !== '0') {
            const raw = parseFloat(tempMatch[1]);
            tempC = `${(raw > 200 ? raw / 1000 : raw).toFixed(1)} Â°C`;
          }
        }
      } catch (_) {}
    }

    return {
      brand: detectedBrand,
      model: model,
      serial: serial,
      rx_power: rxDbm,
      rx_val: rxVal,
      tx_power: txDbm,
      voltage: voltV,
      temperature: tempC,
      status: rxVal !== null ? 'OK' : 'Port Web WAN Terbuka',
      link_state: 'WORKING',
      auth: `Web GUI (${loggedInUser})`
    };
  } catch (err) {
    return null;
  }
}

// Probe a single modem via Telnet (port 23)
async function probeModemTelnet(ip, routerCfg) {
  try {
    const sock = await createTunnelSocket(ip, 23, routerCfg, 2000);
    return new Promise((resolve) => {
      let isDone = false;
      const cleanup = (val) => {
        if (!isDone) {
          isDone = true;
          clearTimeout(timer);
          try { sock.destroy(); } catch (_) {}
          resolve(val);
        }
      };

      const timer = setTimeout(() => cleanup(null), 3000);
      let stage = 0;
      let output = '';

      sock.on('data', d => {
        const s = d.toString('latin1');
        output += s;

        if (stage === 0 && (s.includes('Login:') || s.includes('login:'))) {
          sock.write('root\r\n');
          stage = 1;
        } else if (stage === 1 && (s.includes('Password:') || s.includes('password:'))) {
          sock.write('Zte521\r\n');
          stage = 2;
        } else if (stage === 2 && (s.includes('#') || s.includes('>') || s.includes('PRODUCTION MODE') || s.includes('Built-in shell'))) {
          stage = 3;
          sock.write('opticaltst -getpara\r\n');
          setTimeout(() => sock.write('sendcmd 1 DB p DevInfo\r\n'), 200);
          setTimeout(() => {
            sock.write('exit\r\n');
            sock.destroy();
          }, 600);
        }
      });

      sock.on('error', () => cleanup(null));
      sock.on('timeout', () => cleanup(null));
      sock.on('close', () => {
        if (!output.includes('optical temp=') && !output.includes('RxPower')) return cleanup(null);

        let rxVal = null;
        let rxDbm = '-';
        let txDbm = '-';
        let tempC = '-';
        let voltV = '-';

        const rxM = output.match(/optical rx power\s*=\s*(-?[0-9]+)/i);
        const txM = output.match(/optical tx power\s*=\s*(-?[0-9]+)/i);
        const tempM = output.match(/optical temp\s*=\s*([0-9]+)/i);
        const voltM = output.match(/optical volt\s*=\s*([0-9]+)/i);

        if (rxM) {
          const raw = parseFloat(rxM[1]);
          rxVal = parseFloat((raw / 10000).toFixed(2));
          rxDbm = `${rxVal.toFixed(2)} dBm`;
        }
        if (txM) {
          const raw = parseFloat(txM[1]);
          txDbm = `${(raw / 10000).toFixed(2)} dBm`;
        }
        if (tempM) {
          const raw = parseFloat(tempM[1]);
          tempC = `${(raw / 1000).toFixed(1)} Â°C`;
        }
        if (voltM) {
          const raw = parseFloat(voltM[1]);
          voltV = `${(raw / 1000000).toFixed(2)} V`;
        }

        let model = 'F452';
        const modelM = output.match(/ModelName["'\s=]+([A-Za-z0-9_-]+)/i);
        if (modelM) model = modelM[1];

        let serial = '-';
        const snM = output.match(/SerialNumber["'\s=]+([A-Za-z0-9_-]+)/i) || output.match(/\b(4C85[0-9A-Fa-f]{13}|ZTEG[0-9A-Fa-f]{8}|ZTGE[0-9A-Fa-f]{8})\b/i);
        if (snM) serial = snM[1];

        cleanup({
          brand: 'ZTE',
          model: model,
          serial: serial,
          rx_power: rxDbm,
          rx_val: rxVal,
          tx_power: txDbm,
          temperature: tempC,
          voltage: voltV,
          status: 'OK',
          link_state: 'WORKING',
          auth: 'Telnet (root / Zte521)'
        });
      });
    });
  } catch (_) {
    return null;
  }
}

// Master Sweep Function
async function sweepAll() {
  console.log('ðŸš€ MEMULAI SWEEP MENYELURUH SELURUH MODEM PELANGGAN AKTIF...');
  const cachePath = path.join(__dirname, 'data', 'modem_clients_cache.json');
  const historyPath = path.join(__dirname, 'data', 'modem_optical_history.json');

  if (!fs.existsSync(cachePath)) {
    console.error('File data/modem_clients_cache.json tidak ditemukan!');
    return;
  }

  const clients = JSON.parse(fs.readFileSync(cachePath, 'utf8'));
  let opticalHistory = {};
  if (fs.existsSync(historyPath)) {
    try { opticalHistory = JSON.parse(fs.readFileSync(historyPath, 'utf8')); } catch (_) {}
  }

  // Filter only active clients with valid IP addresses
  const activeClients = clients.filter(c => c.is_active && c.ip_address && c.ip_address !== '-' && c.ip_address !== '0.0.0.0');
  console.log(`ðŸ“Š Ditemukan ${activeClients.length} klien aktif online dari total ${clients.length} pelanggan.`);

  let probedCount = 0;
  let successCount = 0;
  let webCount = 0;
  let telnetCount = 0;

  // Process with concurrency pool of 12 workers
  const CONCURRENCY = 12;
  const queue = [...activeClients];

  async function worker(id) {
    while (queue.length > 0) {
      const client = queue.shift();
      if (!client) break;

      const ip = client.ip_address;
      const routerCfg = getRouterConfig(client.router_id || client.router, ip);

      // Check if this client is HTB / non-OLT
      const isHtb = (client.customer_name && client.customer_name.toUpperCase().includes('HTB')) ||
                    (client.pppoe_user && client.pppoe_user.toUpperCase().includes('HTB')) ||
                    (client.raw_comment && client.raw_comment.toUpperCase().includes('HTB'));

      if (isHtb) {
        client.brand = 'Converter FO to LAN (HTB)';
        client.model = 'Router AP (HTB)';
        client.serial = '-';
        client.optical = {
          brand: 'Converter FO to LAN (HTB)',
          model: 'Router AP (HTB)',
          serial: '-',
          rx_power: 'Tidak Ada (Non-OLT)',
          rx_val: null,
          status: 'Non-OLT (Converter HTB)',
          link_state: 'WORKING',
          auth: 'Converter FO to LAN (HTB)'
        };
        continue;
      }

      probedCount++;
      let probedData = null;

      // 1. Coba Web GUI
      probedData = await probeModemWeb(ip, routerCfg);
      if (probedData && probedData.rx_val !== null) {
        webCount++;
      } else {
        // 2. Coba Telnet
        const telnetData = await probeModemTelnet(ip, routerCfg);
        if (telnetData && telnetData.rx_val !== null) {
          probedData = telnetData;
          telnetCount++;
        }
      }

      if (probedData) {
        successCount++;
        // Update client data
        if (probedData.brand && probedData.brand !== '-') client.brand = probedData.brand;
        if (probedData.model && probedData.model !== '-') client.model = probedData.model;
        if (probedData.serial && probedData.serial !== '-') client.serial = probedData.serial;
        client.optical = {
          brand: client.brand,
          model: client.model,
          serial: client.serial,
          rx_power: probedData.rx_power,
          rx_val: probedData.rx_val,
          tx_power: probedData.tx_power || '-',
          temperature: probedData.temperature || '-',
          voltage: probedData.voltage || '-',
          status: probedData.status,
          link_state: probedData.link_state || 'WORKING',
          auth: probedData.auth || 'Terverifikasi Fisik'
        };

        // Record history
        if (probedData.rx_val !== null) {
          const histRecord = {
            timestamp: new Date().toISOString(),
            rx_power: probedData.rx_power,
            rx_val: probedData.rx_val,
            tx_power: probedData.tx_power || '-',
            temperature: probedData.temperature || '-',
            voltage: probedData.voltage || '-',
            status: probedData.status,
            brand: client.brand,
            model: client.model,
            serial: client.serial,
            user: client.pppoe_user,
            auth: probedData.auth
          };
          if (!opticalHistory[client.pppoe_user]) opticalHistory[client.pppoe_user] = [];
          opticalHistory[client.pppoe_user].unshift(histRecord);
          if (opticalHistory[client.pppoe_user].length > 20) opticalHistory[client.pppoe_user].pop();

          if (!opticalHistory[ip]) opticalHistory[ip] = [];
          opticalHistory[ip].unshift(histRecord);
          if (opticalHistory[ip].length > 20) opticalHistory[ip].pop();
        }

        if (successCount % 10 === 0 || queue.length === 0) {
          console.log(`[Worker ${id}] Selesai ${probedCount}/${activeClients.length} | Berhasil: ${successCount} (Web: ${webCount}, Telnet: ${telnetCount}) | Terakhir: ${client.customer_name} (${client.model}, ${client.serial}, ${client.optical.rx_power})`);
        }
      }
    }
  }

  console.log(`âš¡ Menjalankan ${CONCURRENCY} worker paralel...`);
  const workers = Array.from({ length: CONCURRENCY }, (_, i) => worker(i + 1));
  await Promise.all(workers);

  console.log(`\n=======================================================`);
  console.log(`ðŸŽ‰ SWEEP SELESAI MENYELURUH!`);
  console.log(`Total Pelanggan Aktif Diperiksa: ${activeClients.length}`);
  console.log(`Berhasil Dibaca Fisik: ${successCount} (Web: ${webCount}, Telnet: ${telnetCount})`);
  console.log(`Menyimpan ke ${cachePath} dan ${historyPath}...`);

  fs.writeFileSync(cachePath, JSON.stringify(clients, null, 2));
  fs.writeFileSync(historyPath, JSON.stringify(opticalHistory, null, 2));
  console.log(`âœ… DATA DISIMPAN BERHASIL!`);
}

sweepAll().catch(console.error);
