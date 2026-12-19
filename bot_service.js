// bot_service.js - Telegram Bot Service untuk NOC Mahawira
const { createClient } = require('@supabase/supabase-js');

const fs = require('fs');
const path = require('path');
try {
  const envPath = path.join(__dirname, '.env');
  if (fs.existsSync(envPath)) {
    fs.readFileSync(envPath, 'utf8').split(/\r?\n/).forEach(line => {
      const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
      if (m && !process.env[m[1]]) process.env[m[1]] = m[2].replace(/^['"]|['"]$/g, '');
    });
  }
} catch (_) { }

let BOT_TOKEN = process.env.WORK_ORDER_BOT_TOKEN || '';
const SUPABASE_URL = 'https://hmshfssjxudjllfgohal.supabase.co';
const SUPABASE_ANON_KEY = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6Imhtc2hmc3NqeHVkamxsZmdvaGFsIiwicm9sZSI6ImFub24iLCJpYXQiOjE3ODQ0Njc3NjEsImV4cCI6MjEwMDA0Mzc2MX0.4lt3iRVD9ktBUiatDk6DCJlSV1FAwQ1p5qPCwex31PM';
const WEB_BASE_URL = 'https://dovand.github.io/management-ggn/form-psb.html';

const sb = createClient(SUPABASE_URL, SUPABASE_ANON_KEY);

let offset = 0;
let isPolling = false;

async function sendTelegramMessage(chatId, text, replyMarkup = null, replyToMessageId = null) {
  try {
    const payload = {
      chat_id: chatId,
      text: text,
      parse_mode: 'Markdown'
    };
    if (replyMarkup) payload.reply_markup = replyMarkup;
    if (replyToMessageId) payload.reply_to_message_id = replyToMessageId;

    const res = await fetch(`https://api.telegram.org/bot${BOT_TOKEN}/sendMessage`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
    return await res.json();
  } catch (err) {
    console.error('sendTelegramMessage Error:', err.message);
  }
}

async function handleMessage(msg) {
  if (!msg || !msg.chat) return;

  const chatId = msg.chat.id;
  const fromId = msg.from ? String(msg.from.id) : '';
  const fromName = msg.from ? [msg.from.first_name, msg.from.last_name].filter(Boolean).join(' ') || msg.from.username || 'User' : 'User';
  const text = (msg.text || '').trim();

  console.log(`[MSG] From: ${fromName} (${fromId}) in Chat: ${chatId} -> "${text}"`);

  // 0. Perbaiki tombol pesan PSB lama di grup via Reply "/fixpsb"
  const cleanText = text.toLowerCase();
  if (cleanText.startsWith('/fixpsb') && msg.reply_to_message) {
    const targetMsg = msg.reply_to_message;
    const oldKeyboard = targetMsg.reply_markup && targetMsg.reply_markup.inline_keyboard;
    if (Array.isArray(oldKeyboard)) {
      const newKeyboard = oldKeyboard.map(row => row.map(btn => {
        if (btn && typeof btn.url === 'string' && (btn.url.includes('t.me/Work_Order_Teknisi_bot?start=') || btn.url.includes('form-psb.html'))) {
          const mStart = btn.url.match(/[?&]start=([^&]+)/);
          const mId = btn.url.match(/[?&]id=([^&]+)/);
          const rawParam = mStart ? decodeURIComponent(mStart[1]) : (mId ? decodeURIComponent(mId[1]).replace(/[^a-zA-Z0-9_]/g, '_') : '');
          return { ...btn, url: rawParam ? `https://t.me/Work_Order_Teknisi_bot?startapp=${rawParam}` : `https://t.me/Work_Order_Teknisi_bot?startapp=` };
        }
        return btn;
      }));
      await fetch(`https://api.telegram.org/bot${BOT_TOKEN}/editMessageReplyMarkup`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          chat_id: chatId,
          message_id: targetMsg.message_id,
          reply_markup: { inline_keyboard: newKeyboard }
        })
      });
      await fetch(`https://api.telegram.org/bot${BOT_TOKEN}/deleteMessage`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ chat_id: chatId, message_id: msg.message_id })
      }).catch(() => {});
    }
    return;
  }

  // 1. Respon pesan "tes", "test", "/ping", "ping"
  if (cleanText === 'tes' || cleanText === 'test' || cleanText === '/ping' || cleanText === 'ping') {
    await sendTelegramMessage(
      chatId,
      `🤖 *Halo ${fromName}! Bot Work Order Aktif.*\n\nKoneksi sistem NOC Mahawira berfungsi dengan baik.\n\n_Waktu: ${new Date().toLocaleString('id-ID')}_`,
      null,
      msg.message_id
    );
    return;
  }

  // 2. Respon perintah /start atau tombol tiket
  if (cleanText.startsWith('/start')) {
    const parts = text.split(/\s+/);
    const param = parts[1] || '';

    if (!param) {
      await sendTelegramMessage(
        chatId,
        `🤖 *Selamat datang di Bot Work Order NOC Mahawira!*\n\nKlik tombol di bawah untuk membuka Formulir PSB:`,
        {
          inline_keyboard: [[{
            text: `📝 Buka Formulir PSB`,
            web_app: { url: WEB_BASE_URL }
          }]]
        }
      );
      return;
    }

    // Param format: PSB_2611_019 atau TCK_8198_20261119 atau ID tiket
    const ticketIdNorm = param.replace(/_/g, '-');
    const ticketIdSlash = param.replace(/_/g, '/');
    console.log(`User ${fromName} (${fromId}) requesting ticket: ${param}`);

    // Ambil data tiket dari Supabase (prioritaskan exact match berdasarkan ID unik terlebih dahulu)
    let ticket = null;
    const isUUID = /^[0-9a-f]{8}[-_][0-9a-f]{4}[-_][0-9a-f]{4}[-_][0-9a-f]{4}[-_][0-9a-f]{12}$/i.test(param);
    let exactFilter = `ticketid.eq.${param},ticketid.eq.${ticketIdNorm},ticketid.eq.${ticketIdSlash}`;
    if (isUUID) {
      exactFilter += `,id.eq.${param.replace(/_/g, '-')}`;
    }

    const { data: ticketsData } = await sb
      .from('tickets')
      .select('*')
      .or(exactFilter)
      .limit(1);

    if (ticketsData && ticketsData.length > 0) {
      ticket = ticketsData[0];
    }

    if (!ticket && !isUUID) {
      const { data: patternData } = await sb
        .from('tickets')
        .select('*')
        .ilike('ticketid', param)
        .limit(1);
      if (patternData && patternData.length > 0) {
        ticket = patternData[0];
      }
    }

    if (!ticket) {
      await sendTelegramMessage(
        chatId,
        `⚠️ *Tiket Tidak Ditemukan!*\n\nTiket dengan kode \`${ticketIdNorm}\` tidak ditemukan di sistem database.`
      );
      return;
    }

    // 🔥 ATURAN KETAT: SEMENTARA INI BOT HANYA MEMPROSES TIKET PSB
    const jenisTiket = (ticket.jenistiket || '').toUpperCase();
    if (jenisTiket !== 'PSB') {
      await sendTelegramMessage(
        chatId,
        `ℹ️ *Informasi Bot*\n\nSaat ini bot hanya memproses tiket *PSB*. Tiket *${ticket.ticketid}* (${jenisTiket}) tidak diproses di bot.`
      );
      return;
    }

    // Ambil daftar teknisi yang ditugaskan
    let assignedTechs = ticket.technicians || [];
    if (typeof assignedTechs === 'string') {
      try { assignedTechs = JSON.parse(assignedTechs); } catch (e) { assignedTechs = [assignedTechs]; }
    }
    if (!Array.isArray(assignedTechs)) assignedTechs = [];

    // Ambil mapping chat ID teknisi
    let techChatMap = {};
    const { data: setRow } = await sb
      .from('app_settings')
      .select('setting_value')
      .eq('setting_key', 'tech_chat_ids')
      .maybeSingle();

    if (setRow && setRow.setting_value) {
      techChatMap = typeof setRow.setting_value === 'string' ? JSON.parse(setRow.setting_value) : setRow.setting_value;
    }

    // Verifikasi apakah fromId adalah salah satu teknisi tiket ini (case-insensitive)
    const techChatMapLower = {};
    for (const [k, v] of Object.entries(techChatMap || {})) {
      const cleanKey = String(k || '').trim().toLowerCase();
      if (cleanKey && v !== undefined && v !== null && String(v).trim()) {
        techChatMapLower[cleanKey] = String(v).trim();
      }
    }
    let matchedTech = null;
    for (const tName of assignedTechs) {
      const cleanTech = String(tName || '').trim();
      const regId = String(techChatMap[tName] || techChatMap[cleanTech] || techChatMapLower[cleanTech.toLowerCase()] || '').trim();
      if (regId && regId === fromId) {
        matchedTech = tName;
        break;
      }
    }

    const custName = ticket.customer || 'Pelanggan';
    const formUrl = `${WEB_BASE_URL}?id=${encodeURIComponent(ticket.ticketid || ticket.id)}&tg_id=${fromId}&_v=${Date.now()}`;

    // Kirim tombol WebApp yang membuka form secara native di dalam Telegram
    await sendTelegramMessage(
      chatId,
      `📋 *TIKET PSB: ${ticket.ticketid}*\n` +
      `━━━━━━━━━━━━━━━━━━━━\n` +
      `👤 *a.n Pelanggan:* ${custName}\n` +
      `📍 *Wilayah/Alamat:* ${ticket.wilayahpelanggan || ticket.address || '-'}\n` +
      `📦 *Paket:* ${ticket.paket || '-'}\n` +
      `👷 *Teknisi:* ${assignedTechs.join(', ') || '-'}\n` +
      `━━━━━━━━━━━━━━━━━━━━`,
      {
        inline_keyboard: [[{
          text: `📝 Buka Formulir PSB a.n ${custName}`,
          web_app: { url: formUrl }
        }]]
      }
    );
    return;
  }
}

async function pollUpdates() {
  if (isPolling) return;
  isPolling = true;

  try {
    const allowed = encodeURIComponent(JSON.stringify(["message", "edited_message", "channel_post", "my_chat_member", "chat_member"]));
    const res = await fetch(`https://api.telegram.org/bot${BOT_TOKEN}/getUpdates?offset=${offset}&timeout=20&allowed_updates=${allowed}`);
    const data = await res.json();

    if (data.ok && Array.isArray(data.result)) {
      for (const update of data.result) {
        offset = update.update_id + 1;
        console.log('[RAW UPDATE]', JSON.stringify(update));
        if (update.message) {
          await handleMessage(update.message);
        } else if (update.my_chat_member) {
          console.log('[MY_CHAT_MEMBER]', JSON.stringify(update.my_chat_member));
        }
      }
    }
  } catch (err) {
    console.error('Polling error:', err.message);
  } finally {
    isPolling = false;
    setTimeout(pollUpdates, 1000);
  }
}

async function startBot() {
  if (!BOT_TOKEN) {
    try {
      const { data } = await sb
        .from('app_settings')
        .select('setting_value')
        .eq('setting_key', 'telegram_bot_token')
        .maybeSingle();
      if (data && data.setting_value) {
        BOT_TOKEN = String(data.setting_value).trim();
      }
    } catch (err) {
      console.error('Gagal mengambil telegram_bot_token dari Supabase:', err.message);
    }
  }
  if (!BOT_TOKEN) {
    BOT_TOKEN = process.env.BOT_TOKEN || '';
  }
  if (!BOT_TOKEN) {
    console.error('❌ Token bot Work Order tidak ditemukan.');
    process.exit(1);
  }
  console.log('🚀 Service Bot Telegram NOC Mahawira Berjalan...');
  pollUpdates();
}

startBot();
