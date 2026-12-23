#!/usr/bin/env node
/* =====================================================================
   خدمة جلب رادار المنافسات والترسيات
   - تجلب جميع منافسات اعتماد (بلا أي حصر بالنوع أو النشاط) ونتائج الترسية.
   - تجلب إعلانات الترسيات والعقود من صفحات إعلانات تداول.
   - تكتب data/data.json بالشكل {generatedAt, tenders, announcements} الذي تقرؤه المنصة.
   التشغيل:
     node radar-feed.mjs            جلب مرة واحدة ثم الخروج
     node radar-feed.mjs --serve    جلب الآن ثم يوميًا، مع خادم محلي على http://localhost:8787/data.json
   يتطلب Node.js 18 أو أحدث، بلا أي حزم إضافية.
   ===================================================================== */
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { fileURLToPath } from 'node:url';

const DIR = path.dirname(fileURLToPath(import.meta.url));
const T0 = Date.now();
const elapsedMin = () => (Date.now() - T0) / 60000;

/* ---------- الإعدادات (يمكن تغييرها في config.json بجانب الملف) ---------- */
const DEFAULTS = {
  etimadBase: 'https://tenders.etimad.sa',
  etimadPageSize: 24,
  etimadMaxPages: 400,           // 400 × 24 = 9600 منافسة كحد أقصى في الدورة
  awardLookupsPerRun: 1500,      // حد أعلى لصفحات نتائج الترسية في الدورة (يُستكمل الباقي في الدورات التالية)
  requestDelayMs: 800,           // مهلة بين الطلبات احترامًا للخادم
  maxRunMinutes: 60,
  awardLookups: false,           // اعتماد لا يعرض اسم الفائز للزوار (صفحة النتائج تتطلب تسجيل دخول)؛ فعّلها إن توفر وصول رسمي             // ميزانية وقت الدورة: يتوقف ويحفظ قبلها مهما كان
  /* موقع تداول يحجب الطلبات الآلية (Access Denied)، فنقرأ إعلانات الشركات من خلاصات أخبار Google التي تنقلها عن تداول ومباشر وأرقام */
  announcementSources: [
    'https://news.google.com/rss/search?q=%D8%AA%D8%B9%D9%84%D9%86+%D8%AA%D8%B1%D8%B3%D9%8A%D8%A9&hl=ar&gl=SA&ceid=SA:ar',
    'https://news.google.com/rss/search?q=%D8%AA%D8%B9%D9%84%D9%86+%D8%B9%D9%86+%D8%AA%D8%B1%D8%B3%D9%8A%D8%A9&hl=ar&gl=SA&ceid=SA:ar',
    'https://news.google.com/rss/search?q=%D8%AA%D8%B9%D9%84%D9%86+%D8%AA%D9%88%D9%82%D9%8A%D8%B9+%D8%B9%D9%82%D8%AF&hl=ar&gl=SA&ceid=SA:ar',
    'https://news.google.com/rss/search?q=%D8%AA%D8%B9%D9%84%D9%86+%D8%B9%D9%86+%D8%AA%D9%88%D9%82%D9%8A%D8%B9+%D8%B9%D9%82%D8%AF&hl=ar&gl=SA&ceid=SA:ar',
    'https://news.google.com/rss/search?q=%D8%AA%D9%88%D9%82%D9%8A%D8%B9+%D8%A7%D8%AA%D9%81%D8%A7%D9%82%D9%8A%D8%A9+%D8%AA%D8%B9%D9%84%D9%86+%D8%B4%D8%B1%D9%83%D8%A9&hl=ar&gl=SA&ceid=SA:ar',
    'https://news.google.com/rss/search?q=%D8%AA%D8%B1%D8%B3%D9%8A%D8%A9+%D9%85%D8%B4%D8%B1%D9%88%D8%B9+%D8%B9%D9%84%D9%89+%D8%B4%D8%B1%D9%83%D8%A9&hl=ar&gl=SA&ceid=SA:ar'
  ],
  /* قوائم اعتماد: كل المنافسات المنشورة خلال 3 أشهر، ثم المنافسات التي أُعلنت ترسيتها */
  etimadLists: [
    { name: 'تم إعلان الترسية', params: 'TenderCategory=6&PublishDateId=5', awarded: true },
    { name: 'كل المنافسات', params: 'PublishDateId=5' }
  ],
  announcementKeywords: ['ترسية', 'توقيع عقد', 'توقيع اتفاقية', 'عقد', 'أمر شراء', 'تعميد', 'مشروع'],
  outFile: 'data/data.json',
  keepDays: 400,                 // الاحتفاظ بالسجلات القديمة هذه المدة بعد آخر ظهور
  port: 8787,
  dailyAtRiyadh: '06:00'
};
function loadConfig() {
  const f = path.join(DIR, 'config.json');
  let user = {};
  if (fs.existsSync(f)) {
    try { user = JSON.parse(fs.readFileSync(f, 'utf8')); } catch (e) { log('تحذير: config.json غير صالح، تُستخدم القيم الافتراضية.'); }
  }
  const c = Object.assign({}, DEFAULTS, user);
  if (process.env.RADAR_ETIMAD_BASE) c.etimadBase = process.env.RADAR_ETIMAD_BASE;
  if (process.env.RADAR_ANN_SOURCES) c.announcementSources = process.env.RADAR_ANN_SOURCES.split(',').map(s => s.trim()).filter(Boolean);
  if (process.env.RADAR_MAX_PAGES) c.etimadMaxPages = +process.env.RADAR_MAX_PAGES;
  if (process.env.RADAR_DELAY_MS) c.requestDelayMs = +process.env.RADAR_DELAY_MS;
  if (process.env.RADAR_PORT) c.port = +process.env.RADAR_PORT;
  if (process.env.RADAR_MAX_MINUTES) c.maxRunMinutes = +process.env.RADAR_MAX_MINUTES;
  return c;
}

/* ---------- أدوات ---------- */
function log(...a) { console.log(new Date().toISOString(), '|', ...a); }
const sleep = ms => new Promise(r => setTimeout(r, ms));
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';

async function get(url, { json = false, referer, tries = 4, timeoutMs = 25000 } = {}) {
  let lastErr;
  for (let attempt = 1; attempt <= tries; attempt++) {
    const ctl = new AbortController();
    const t = setTimeout(() => ctl.abort(), timeoutMs);
    try {
      const res = await fetch(url, {
        signal: ctl.signal,
        headers: {
          'User-Agent': UA,
          'Accept': json ? 'application/json, text/javascript, */*; q=0.01' : 'text/html,application/xhtml+xml,*/*;q=0.8',
          'Accept-Language': 'ar,en;q=0.8',
          'X-Requested-With': 'XMLHttpRequest',
          ...(referer ? { Referer: referer } : {})
        }
      });
      if (res.status === 429 || res.status >= 500) throw new Error('HTTP ' + res.status);
      if (!res.ok) { const e = new Error('HTTP ' + res.status); e.fatal = true; throw e; }
      const text = await res.text();
      if (!json) return text;
      try { return JSON.parse(text); } catch (e) { const er = new Error('الاستجابة ليست JSON (قد تكون صفحة حجب أو تحقق)'); er.fatal = true; throw er; }
    } catch (e) {
      lastErr = e;
      if (e.fatal) break;
      await sleep(Math.min(30000, 5000 * attempt));
    } finally { clearTimeout(t); }
  }
  throw lastErr;
}
function pick(o, keys) {
  for (const k of keys) {
    if (o[k] != null && o[k] !== '') return o[k];
    const lk = Object.keys(o).find(x => x.toLowerCase() === k.toLowerCase());
    if (lk && o[lk] != null && o[lk] !== '') return o[lk];
  }
  return '';
}
function isoDate(v) {
  if (!v) return '';
  const s = String(v);
  const m = s.match(/(\d{4})-(\d{2})-(\d{2})/);
  if (m) return m[0];
  const ms = s.match(/\/Date\((\d+)/);
  if (ms) return new Date(+ms[1]).toISOString().slice(0, 10);
  return s.trim();
}
function toLatinDigits(s) {
  return String(s).replace(/[\u0660-\u0669]/g, d => d.charCodeAt(0) - 0x0660).replace(/[\u06F0-\u06F9]/g, d => d.charCodeAt(0) - 0x06F0);
}
function parseAmount(v) {
  if (v == null || v === '') return null;
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  const s = toLatinDigits(v).replace(/\u066B/g, '.').replace(/[\u066C,،']/g, '');
  const m = s.match(/-?\d+(?:\.\d+)?/);
  if (!m) return null;
  let n = parseFloat(m[0]);
  if (/مليار|billion/i.test(s)) n *= 1e9; else if (/مليون|ملايين|million/i.test(s)) n *= 1e6;
  return Math.round(n * 100) / 100;
}
function decodeEntities(s) {
  return s.replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(+n)).replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)));
}
function htmlText(h) {
  return decodeEntities(String(h).replace(/<script[\s\S]*?<\/script>/gi, ' ').replace(/<style[\s\S]*?<\/style>/gi, ' ').replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim();
}
function hash(s) {
  let h1 = 0x811c9dc5, h2 = 0x5bd1e995 ^ 0x01000193;
  for (let i = 0; i < s.length; i++) { const c = s.charCodeAt(i); h1 = Math.imul(h1 ^ c, 0x01000193); h2 = Math.imul(h2 ^ c, 0x5bd1e995); h2 ^= h2 >>> 13; }
  return (h1 >>> 0).toString(36) + (h2 >>> 0).toString(36);
}

/* ---------- اعتماد: كل المنافسات بلا حصر ---------- */
function extractList(resp) {
  if (Array.isArray(resp)) return { items: resp, total: null };
  for (const k of ['data', 'Data', 'items', 'Items', 'result', 'Result', 'tenders']) {
    if (Array.isArray(resp?.[k])) return { items: resp[k], total: resp.totalCount ?? resp.TotalCount ?? resp.recordsTotal ?? null };
    if (resp?.[k] && Array.isArray(resp[k].data)) return { items: resp[k].data, total: resp[k].totalCount ?? null };
  }
  return { items: [], total: null };
}
function mapEtimadTender(o) {
  const statusName = String(pick(o, ['tenderStatusName', 'statusName', 'tenderStatus']));
  let status = 'open';
  if (/ملغ|إلغاء|الغاء|cancel/i.test(statusName)) status = 'cancelled';
  else if (/ترسي|مرس|award/i.test(statusName)) status = 'awarded';
  const clean = v => String(v || '').replace(/\s+/g, ' ').trim();
  const activity = clean(pick(o, ['tenderActivityName', 'activityName', 'tenderActivity']) || pick(o, ['tenderTypeName', 'typeName']));
  const tenderType = clean(pick(o, ['tenderTypeName', 'typeName']));
  return {
    tenderNo: String(pick(o, ['referenceNumber', 'tenderNumber', 'refNumber']) || ''),
    title: clean(pick(o, ['tenderName', 'name', 'tenderTitle'])),
    agency: clean(pick(o, ['agencyName', 'agency', 'governmentAgencyName', 'branchName'])),
    activity,
    tenderType,
    pubDate: isoDate(pick(o, ['submitionDate', 'submissionDate', 'publishDate', 'createdDate', 'tenderPublishDate'])),
    closeDate: isoDate(pick(o, ['lastOfferPresentationDate', 'lastOffersDate', 'closingDate'])),
    awardDate: '',
    status,
    statusName,
    winner: '',
    awardValue: null,
    _num: String(pick(o, ['tenderId']) || ''),
    _sid: String(pick(o, ['tenderIdString', 'tenderIdStr', 'sTenderId', 'tenderId', 'id']) || '').trim().replace(/ /g, '+'),
    _opening: isoDate(pick(o, ['offersOpeningDate', 'openingDate']))
  };
}
async function fetchEtimad(cfg, log2, list, budgetMin) {
  const out = [];
  let total = null;
  for (let page = 1; page <= cfg.etimadMaxPages; page++) {
    const url = `${cfg.etimadBase}/Tender/AllSupplierTendersForVisitorAsync?${list.params}&PageSize=${cfg.etimadPageSize}&pageNumber=${page}`;
    const resp = await get(url, { json: true, referer: cfg.etimadBase + '/Tender/AllTendersForVisitor' });
    const { items, total: t } = extractList(resp);
    if (t != null) total = t;
    if (!items.length) break;
    for (const o of items) { const m = mapEtimadTender(o); if (!m.title) continue; if (list.awarded) { m.status = 'awarded'; m._awardListed = true; } out.push(m); }
    if (page % 25 === 0) log2(`اعتماد [${list.name}]: صفحة ${page}، ${out.length} منافسة${total ? ' من ' + total : ''}`);
    if (total && out.length >= total) break;
    if (items.length < cfg.etimadPageSize) break;
    if (elapsedMin() > budgetMin) { log2(`اعتماد [${list.name}]: توقف عند الصفحة ${page} لميزانية الوقت.`); break; }
    await sleep(cfg.requestDelayMs);
  }
  return { tenders: out, total };
}

/* نتائج الترسية: صفحة HTML لكل منافسة؛ نقرأ الجداول ونبحث عن تسمية المورد والقيمة */
function parseTables(html) {
  const tables = [];
  for (const tm of String(html).matchAll(/<table[\s\S]*?<\/table>/gi)) {
    const rows = [];
    for (const rm of tm[0].matchAll(/<tr[\s\S]*?<\/tr>/gi)) {
      const cells = [...rm[0].matchAll(/<t[hd][^>]*>([\s\S]*?)<\/t[hd]>/gi)].map(c => htmlText(c[1]));
      if (cells.length) rows.push(cells);
    }
    if (rows.length) tables.push(rows);
  }
  return tables;
}
const RX_SUPPLIER = /اسم\s*(المورد|المتنافس|الشركة|المؤسسة)|المورد\s*المرسى|supplier\s*name|vendor/i;
const RX_VALUE = /قيمة\s*(الترسية|العرض\s*المرسى|التعاقد|العقد)|المبلغ\s*المرسى|القيمة\s*المرسى|awarded?\s*(value|amount)/i;
const RX_AWDATE = /تاريخ\s*(الترسية|اعتماد\s*الترسية)|award\s*date/i;
function parseAward(html) {
  const res = { winners: [], value: null, date: '' };
  for (const rows of parseTables(html)) {
    for (let r = 0; r < rows.length; r++) {
      const row = rows[r];
      row.forEach((cell, i) => {
        const next = rows[r + 1];
        const below = next && next[i] != null ? next[i] : '';
        const right = row[i + 1] != null ? row[i + 1] : '';
        if (RX_SUPPLIER.test(cell)) {
          for (let k = r + 1; k < rows.length; k++) if (rows[k][i] && !RX_SUPPLIER.test(rows[k][i])) res.winners.push(rows[k][i]);
          if (!next && right) res.winners.push(right);
        }
        if (RX_VALUE.test(cell) && res.value == null) {
          const v = parseAmount(below) ?? parseAmount(right);
          if (v != null) res.value = v;
        }
        if (RX_AWDATE.test(cell) && !res.date) res.date = isoDate(below || right);
      });
    }
  }
  if (!res.winners.length) {
    const txt = htmlText(html);
    const m = txt.match(/(?:اسم\s*(?:المورد|المتنافس|الشركة)|المورد\s*المرسى)\s*[:：]?\s*(.+?)(?=\s+(?:قيمة|المبلغ|تاريخ|السجل|$))/);
    if (m) res.winners.push(m[1].trim());
    if (res.value == null) {
      const v = txt.match(/(?:قيمة\s*(?:الترسية|العرض\s*المرسى|التعاقد|العقد)|المبلغ\s*المرسى)\s*[:：]?\s*([\d٠-٩.,٬]+\s*(?:مليون|مليار)?)/);
      if (v) res.value = parseAmount(v[1]);
    }
  }
  res.winners = [...new Set(res.winners.map(w => w.trim()).filter(w => w && w.length > 1 && !/^[-—\d.,\s]+$/.test(w)))];
  return res;
}
/* جلسة زائر: نفتح صفحة التفاصيل كما يفعل المتصفح ونحتفظ بالكوكيز ورمز التحقق */
async function visitorSession(cfg, t) {
  const url = `${cfg.etimadBase}/Tender/DetailsForVisitor?STenderId=${encodeURIComponent(t._sid)}`;
  const res = await fetch(url, { headers: { 'User-Agent': UA, 'Accept': 'text/html', 'Accept-Language': 'ar,en;q=0.8' }, redirect: 'follow' });
  const html = await res.text();
  const raw = typeof res.headers.getSetCookie === 'function' ? res.headers.getSetCookie() : [res.headers.get('set-cookie') || ''];
  const cookie = raw.filter(Boolean).map(c => c.split(';')[0]).join('; ');
  const token = (html.match(/name="__RequestVerificationToken"[^>]*value="([^"]+)"/) || html.match(/value="([^"]+)"[^>]*name="__RequestVerificationToken"/) || [])[1] || '';
  return { url, html, cookie, token };
}
async function getInSession(url, sess) {
  const res = await fetch(url, { headers: { 'User-Agent': UA, 'Accept': '*/*', 'Accept-Language': 'ar,en;q=0.8', 'X-Requested-With': 'XMLHttpRequest',
    Referer: sess.url, ...(sess.cookie ? { Cookie: sess.cookie } : {}), ...(sess.token ? { RequestVerificationToken: sess.token } : {}) } });
  if (!res.ok) throw new Error('HTTP ' + res.status);
  return res.text();
}
const ERROR_PAGE = /حدث خطأ غير متوقع|Error\s+clear\s+معلومات المورد/;
function awardUrls(cfg, t) {
  const B = cfg.etimadBase, sid = encodeURIComponent(t._sid), num = encodeURIComponent(t._num || '');
  return [
    { key: 'vc-tenderIdStr', url: `${B}/Tender/GetAwardingResultsForVisitorViewComponenet?tenderIdStr=${sid}` },
    { key: 'vc-STenderId', url: `${B}/Tender/GetAwardingResultsForVisitorViewComponenet?STenderId=${sid}` },
    { key: 'vc-tenderId', url: `${B}/Tender/GetAwardingResultsForVisitorViewComponenet?tenderId=${num}` },
    { key: 'vc2-tenderIdStr', url: `${B}/Tender/GetAwardingResultsViewComponenet?tenderIdStr=${sid}` },
    { key: 'announcement', url: `${B}/Tender/DetailsTenderAnnouncement?STenderId=${sid}` },
    { key: 'details', url: `${B}/Tender/DetailsForVisitor?STenderId=${sid}` }
  ];
}
async function discoverAwardEndpoints(cfg, t) {
  const found = new Set();
  try {
    const html = await get(`${cfg.etimadBase}/Tender/DetailsForVisitor?STenderId=${encodeURIComponent(t._sid)}`, { tries: 2 });
    const grab = txt => {
      for (const m of txt.matchAll(/["'`](\/?[A-Za-z]+\/[A-Za-z]*(?:Award|ViewComponen|Async)[A-Za-z]*[^"'`\s]*)["'`]/g)) found.add(m[1]);
      for (const m of txt.matchAll(/[^\n;]{0,120}(?:tenderIdStr|Awarding|ViewComponenet)[^\n;]{0,120}/g)) found.add('snippet: ' + m[0].trim());
    };
    grab(html);
    for (const src of [...html.matchAll(/<script[^>]*src="([^"]+)"/g)].map(m => m[1]).filter(x => !/jquery|bootstrap|cdn|googleapis/i.test(x)).slice(0, 10)) {
      try { grab(await get(new URL(src, cfg.etimadBase).toString(), { tries: 1 })); } catch (e) { /* تجاهل */ }
    }
  } catch (e) { found.add('خطأ: ' + (e.message || e)); }
  return [...found].slice(0, 40);
}
async function probeAwardEndpoint(cfg, tenders, report) {
  const sample = tenders.filter(t => t._awardListed && t._sid).slice(0, 3);
  report.awardProbe = [];
  if (!sample.length) return null;
  report.awardDiscovery = await discoverAwardEndpoints(cfg, sample[0]);
  for (const t of sample) {
    let sess = null;
    try { sess = await visitorSession(cfg, t); report.awardProbe.push({ tenderNo: t.tenderNo, key: 'session', cookies: sess.cookie.split('; ').map(c => c.split('=')[0]), token: !!sess.token }); } catch (e) { report.awardProbe.push({ tenderNo: t.tenderNo, key: 'session', fail: String(e.message || e) }); }
    for (const c of awardUrls(cfg, t).filter(x => x.key !== 'details')) {
      try {
        const html = sess ? await getInSession(c.url, sess) : await get(c.url, { tries: 2 });
        const err = ERROR_PAGE.test(html);
        const a = err ? { winners: [] } : parseAward(html);
        report.awardProbe.push({ tenderNo: t.tenderNo, key: c.key, error: err, winners: a.winners, value: a.value ?? null, text: htmlText(html).slice(0, 500) });
        if (!err && a.winners.length) return c.key + (sess ? '+session' : '');
      } catch (e) {
        report.awardProbe.push({ tenderNo: t.tenderNo, key: c.key, fail: String(e.message || e) });
      }
      await sleep(cfg.requestDelayMs);
    }
  }
  return null;
}
async function fetchAwards(cfg, tenders, cache, log2, report) {
  const key = await probeAwardEndpoint(cfg, tenders, report);
  report.awardEndpoint = key;
  if (!key) {
    log2('نتائج الترسية: لم يُعثر على صفحة نتائج تعمل؛ تفاصيل المحاولات في report.awardProbe.');
    return { checked: 0, found: 0, pending: tenders.filter(t => t._awardListed).length, samples: [] };
  }
  log2('نتائج الترسية: الصيغة العاملة ' + key);
  const today = new Date().toISOString().slice(0, 10);
  const recheck = c => !c || c.error || (!c.winner && Date.now() - Date.parse(c.checkedAt || 0) > 3 * 86400000) || c.v !== 2;
  const due = tenders.filter(t => t._sid && t._awardListed && recheck(cache[t._sid]));
  due.sort((a, b) => (b._awardListed ? 1 : 0) - (a._awardListed ? 1 : 0) || (b.closeDate || '').localeCompare(a.closeDate || ''));
  const samples = [];
  let done = 0, found = 0;
  for (const t of due.slice(0, cfg.awardLookupsPerRun)) {
    if (elapsedMin() > cfg.maxRunMinutes * 0.9) { log2('نتائج الترسية: توقف لميزانية الوقت، يُستكمل الباقي في الدورة القادمة.'); break; }
    try {
      const baseKey = key.replace('+session', '');
      const u = awardUrls(cfg, t).find(c => c.key === baseKey).url;
      const html = key.endsWith('+session') ? await getInSession(u, await visitorSession(cfg, t)) : await get(u, { tries: 3 });
      if (ERROR_PAGE.test(html)) throw new Error('صفحة خطأ من اعتماد');
      const a = parseAward(html);
      if (samples.length < 2 && (t._awardListed || a.winners.length)) samples.push({ tenderNo: t.tenderNo, winners: a.winners, value: a.value, html: htmlText(html).slice(0, 1200) });
      cache[t._sid] = { v: 2, checkedAt: new Date().toISOString(), winner: a.winners.join(' / '), value: a.value, date: a.date };
      if (a.winners.length) found++;
    } catch (e) {
      cache[t._sid] = { v: 2, checkedAt: new Date().toISOString(), error: String(e.message || e) };
      if (/429/.test(String(e.message))) await sleep(30000);
    }
    done++;
    if (done % 100 === 0) log2(`نتائج الترسية: ${done}/${Math.min(due.length, cfg.awardLookupsPerRun)}، وُجد فائز في ${found}`);
    await sleep(cfg.requestDelayMs);
  }
  return { checked: done, found, pending: Math.max(0, due.length - done), samples };
}

/* ---------- تداول: إعلانات الترسيات والعقود ---------- */
const GREG = { يناير: 1, فبراير: 2, مارس: 3, ابريل: 4, أبريل: 4, إبريل: 4, مايو: 5, يونيو: 6, يوليو: 7, اغسطس: 8, أغسطس: 8, سبتمبر: 9, اكتوبر: 10, أكتوبر: 10, نوفمبر: 11, ديسمبر: 12 };
function findDate(s) {
  s = toLatinDigits(s);
  let m = s.match(/(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (m) return `${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}`;
  m = s.match(/(\d{1,2})\/(\d{1,2})\/(\d{4})/);
  if (m && +m[3] > 1900) return `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`;
  m = s.match(new RegExp('(\\d{1,2})\\s+(' + Object.keys(GREG).join('|') + ')\\s+(\\d{4})'));
  if (m) return `${m[3]}-${String(GREG[m[2]]).padStart(2, '0')}-${m[1].padStart(2, '0')}`;
  return '';
}
function durationWords(s) {
  const out = [];
  for (const w of s.trim().split(/\s+/)) { if (out.length >= 4 || /\d{4}|\d+[\/-]\d+/.test(w)) break; out.push(w); }
  return out.join(' ');
}
const NEGATIVE = /عدم\s+ترسية|دون\s+ترسية|إلغاء|الغاء|انتهاء\s+مزاد|آخر\s+التطورات|تحديث|الأثر\s+المالي/;
function parseAnnouncementText(block) {
  let b = toLatinDigits(block).replace(/\s+/g, ' ').trim();
  for (let k = 0; k < 2; k++) b = b.replace(/\s+[-–|]\s+(مباشر|Argaam|أرقام|صحيفة مال|مال|وكالة الأنباء السعودية|الاقتصادية|العربية|CNBC عربية|سبق|عكاظ|الرياض)\s*$/i, '').replace(/^(اقتصادي|عاجل)\s*\/\s*/, '').trim();
  if (NEGATIVE.test(b)) return null;
  const cm = b.match(/تعلن\s+(شركة\s+.+?)\s+عن(?=\s|$)/) || b.match(/^(?:إعلان|اعلان)\s+(شركة\s+.+?)\s+عن(?=\s|$)/) ||
    b.match(/^(.{2,60}?)\s+(?:تُعلن|تعلن|توقع|توقّع)(?=\s)/) || b.match(/تعلن\s+(.+?)\s+عن(?=\s|$)/);
  if (!cm) return null;
  const company = cm[1].trim().replace(/^["“”«»']+|["“”«»']+$/g, '').replace(/[،,.:;]+$/, '').trim();
  if (!company || company.length < 2 || /^(تعلن|إعلان)$/.test(company)) return null;
  const after = b.slice(cm.index + cm[0].length);
  const cp = (' ' + after).match(/\s(?:مع|لصالح|من\s+قبل|من)\s+(.+?)(?=\s*[،,.؛;:<|\n]|\s+بقيمة|\s+بـ|\s+لمدة|$)/);
  let value = null;
  const NUM = '(\\d[\\d,\\u066C]*(?:\\.\\d+)?)\\s*(مليار|مليون|ملايين|ألف|الف)?';
  const vm = b.match(new RegExp('(?:بقيمة|بمبلغ|بـ|ب)\\s*(?:تقديرية|إجمالية|اجمالية)?\\s*' + NUM + '(?!\\s*(?:طن|متر|م2|وحدة|برميل|سهم))')) ||
    b.match(new RegExp(NUM + '\\s*(?:ريال|ر\\.س)'));
  if (vm) value = parseAmount(vm[1] + ' ' + (vm[2] || ''));
  const dm = b.match(/لمدة\s+([^<>.,،؛;:!?()\[\]"\n]+)/);
  const sm = b.match(/(?:رمز(?:ها)?|الرمز)\s*[:：]?\s*\(?(\d{4})\)?/) || b.match(/\((\d{4})\)/);
  return {
    company, symbol: sm ? sm[1] : '', annDate: findDate(b), title: b.length > 400 ? b.slice(0, 400) + '…' : b,
    counterparty: cp ? cp[1].trim().replace(/["“”«»']/g, '').trim() : '', value, duration: dm ? durationWords(dm[1]) : '', impact: '', url: ''
  };
}
function extractAnnouncementBlocks(html, baseUrl) {
  const blocks = [];
  /* عناصر القوائم والروابط والفقرات تحمل عادة عنوان الإعلان وتاريخه */
  for (const m of String(html).matchAll(/<(li|tr|article|div|p)\b[^>]*>([\s\S]{20,3000}?)<\/\1>/gi)) {
    const inner = m[2];
    if (/<(li|tr|article)\b/i.test(inner)) continue;
    const text = htmlText(inner);
    if (!/تعلن/.test(text)) continue;
    const href = (inner.match(/href="([^"]+)"/i) || [])[1] || '';
    let url = '';
    try { url = href ? new URL(decodeEntities(href), baseUrl).toString() : ''; } catch (e) { url = ''; }
    blocks.push({ text, url: url.startsWith('https://') ? url : '' });
  }
  /* خلاصات RSS/Atom */
  for (const m of String(html).matchAll(/<item\b[\s\S]*?<\/item>|<entry\b[\s\S]*?<\/entry>/gi)) {
    const title = htmlText((m[0].match(/<title[^>]*>([\s\S]*?)<\/title>/i) || [])[1] || '').replace(/^<!\[CDATA\[|\]\]>$/g, '');
    const desc = htmlText((m[0].match(/<(description|summary|content)[^>]*>([\s\S]*?)<\/\1>/i) || [])[2] || '');
    const link = ((m[0].match(/<link[^>]*>([^<]+)<\/link>/i) || [])[1] || (m[0].match(/<link[^>]*href="([^"]+)"/i) || [])[1] || '').trim();
    const date = htmlText((m[0].match(/<(pubDate|updated|published)[^>]*>([\s\S]*?)<\/\1>/i) || [])[2] || '');
    blocks.push({ text: title || desc, url: link.startsWith('https://') ? link : '', date: date && !isNaN(Date.parse(date)) ? new Date(date).toISOString().slice(0, 10) : '' });
  }
  return blocks;
}
async function fetchAnnouncements(cfg, log2) {
  const out = [];
  const errors = [];
  const kw = cfg.announcementKeywords;
  for (const src of cfg.announcementSources) {
    try {
      const html = await get(src, { tries: 3 });
      const blocks = extractAnnouncementBlocks(html, src);
      let n = 0;
      for (const b of blocks) {
        if (!kw.some(k => b.text.includes(k))) continue;
        const a = parseAnnouncementText(b.text);
        if (!a) continue;
        if (!a.annDate && b.date) a.annDate = b.date;
        a.url = b.url;
        out.push(a); n++;
      }
      log2(`تداول: ${src.slice(0, 70)}… → ${blocks.length} عنصر، ${n} إعلان ترسية/عقد`);
      if (!blocks.length) errors.push(`المصدر ${src} لم يُرجع إعلانات مقروءة (قد تُحمَّل القائمة بجافاسكربت). أضف رابط خلاصة RSS أو صفحة نصية في announcementSources.`);
      await sleep(cfg.requestDelayMs);
    } catch (e) {
      errors.push(`تعذر جلب ${src}: ${e.message || e}`);
    }
  }
  return { announcements: out, errors };
}

/* ---------- الدمج والكتابة ---------- */
function readPrev(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { return null; }
}
async function runOnce(cfg) {
  const file = path.join(DIR, cfg.outFile);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const prev = readPrev(file) || {};
  const awardCache = prev._awardCache || {};
  const report = { startedAt: new Date().toISOString(), errors: [] };
  const today = new Date().toISOString().slice(0, 10);

  const tMap = new Map();
  for (const t of prev.tenders || []) tMap.set(t.tenderNo || 'h' + hash(t.title + '|' + t.agency + '|' + t.pubDate), t);
  try {
    const byNo = new Map();
    report.etimadLists = [];
    const lists = cfg.etimadLists;
    for (let i = 0; i < lists.length; i++) {
      const budget = cfg.maxRunMinutes * (cfg.awardLookups === false ? 0.85 : 0.45) * (i + 1) / lists.length;
      try {
        const { tenders: part, total } = await fetchEtimad(cfg, log, lists[i], budget);
        report.etimadLists.push({ name: lists[i].name, fetched: part.length, total });
        log(`اعتماد [${lists[i].name}]: جُلبت ${part.length}${total ? ' من أصل ' + total : ''}.`);
        for (const t of part) {
          const k = t.tenderNo || t._sid || t.title;
          const prevT = byNo.get(k);
          byNo.set(k, prevT ? Object.assign(prevT, t._awardListed ? { status: 'awarded', _awardListed: true } : {}) : t);
        }
      } catch (e) {
        report.errors.push(`اعتماد [${lists[i].name}]: ${e.message || e}`);
      }
    }
    const tenders = [...byNo.values()];
    if (!tenders.length) throw new Error('لم تُجلب أي منافسة');
    const tot = report.etimadLists.map(x => x.total);
    if (tot.length > 1 && tot[0] != null && tot[0] === tot[1]) report.errors.push('تنبيه: قائمة «تم إعلان الترسية» أعادت نفس عدد كل المنافسات؛ قد يكون اسم فلتر TenderCategory تغيّر.');
    report.etimadListed = tenders.length;
    const aw = cfg.awardLookups === false ? { checked: 0, found: 0, pending: 0, disabled: 'اعتماد لا يعرض اسم الفائز للزوار' } : await fetchAwards(cfg, tenders, awardCache, log, report);
    report.awards = aw;
    for (const t of tenders) {
      const c = t._sid ? awardCache[t._sid] : null;
      if (c && c.winner) { t.winner = c.winner; t.awardValue = c.value; t.awardDate = c.date || t._opening || ''; t.status = 'awarded'; }
      if (t._awardListed) t.status = 'awarded';
      const key = t.tenderNo || 'h' + hash(t.title + '|' + t.agency + '|' + t.pubDate);
      const old = tMap.get(key) || {};
      const merged = Object.assign({}, old);
      for (const [k, v] of Object.entries(t)) {
        if (k.startsWith('_')) continue;
        if ((v === '' || v == null) && old[k] != null && old[k] !== '') continue;
        merged[k] = v;
      }
      merged.lastSeen = today;
      merged.etimadId = t._sid || old.etimadId || '';
      tMap.set(key, merged);
    }
  } catch (e) {
    report.errors.push('اعتماد: ' + (e.message || e) + ' — احتُفظ ببيانات آخر جلب ناجح.');
    log('خطأ اعتماد:', e.message || e);
  }

  const aMap = new Map();
  for (const a of prev.announcements || []) aMap.set(hash(a.company + '|' + a.annDate + '|' + a.title), a);
  const ann = await fetchAnnouncements(cfg, log);
  report.errors.push(...ann.errors);
  const normCo = x => String(x || '').replace(/[\u200e\u200f\u064B-\u065F"“”«»']/g, '').replace(/ی/g, 'ي').replace(/ک/g, 'ك').replace(/[أإآ]/g, 'ا').replace(/ة/g, 'ه').replace(/^شركة\s+/, '').replace(/\s+/g, ' ').trim();
  const dupKey = a => normCo(a.company) + '|' + (a.value != null ? Math.round(a.value / 1e5) : normCo(a.title).slice(0, 50));
  const seenDup = new Map();
  for (const a of aMap.values()) seenDup.set(dupKey(a), a);
  for (const a of ann.announcements) {
    a.lastSeen = today;
    const k = dupKey(a), ex = seenDup.get(k);
    if (ex && (!ex.annDate || !a.annDate || Math.abs(Date.parse(ex.annDate) - Date.parse(a.annDate)) <= 5 * 86400000)) {
      if (a.annDate && (!ex.annDate || a.annDate < ex.annDate)) ex.annDate = a.annDate;
      if (!ex.counterparty && a.counterparty) ex.counterparty = a.counterparty;
      ex.lastSeen = today;
      continue;
    }
    seenDup.set(k, a);
    aMap.set(hash(a.company + '|' + a.annDate + '|' + a.title), a);
  }
  report.announcementsFound = ann.announcements.length;

  const cutoff = new Date(Date.now() - cfg.keepDays * 86400000).toISOString().slice(0, 10);
  const tenders = [...tMap.values()].filter(t => !t.lastSeen || t.lastSeen >= cutoff);
  const uniq = new Map();
  for (const a of [...aMap.values()].sort((x, y) => String(x.annDate).localeCompare(String(y.annDate)))) {
    const k = dupKey(a);
    if (!uniq.has(k)) uniq.set(k, a);
  }
  const announcements = [...uniq.values()].filter(a => !a.lastSeen || a.lastSeen >= cutoff);
  for (const id of Object.keys(awardCache)) if ((awardCache[id].checkedAt || '') < cutoff) delete awardCache[id];
  report.finishedAt = new Date().toISOString();
  const data = { generatedAt: report.finishedAt, report, tenders, announcements, _awardCache: awardCache };
  fs.writeFileSync(file + '.tmp', JSON.stringify(data));
  fs.renameSync(file + '.tmp', file);
  log(`تمت الكتابة: ${tenders.length} منافسة، ${announcements.length} إعلان → ${file}`);
  if (report.errors.length) log('ملاحظات:\n - ' + report.errors.join('\n - '));
  return data;
}

/* ---------- وضع الخادم المحلي مع التحديث اليومي ---------- */
function msUntilNextRiyadh(hhmm) {
  const [h, m] = hhmm.split(':').map(Number);
  const now = new Date();
  const riyadhNow = new Date(now.getTime() + 3 * 3600000);
  const target = new Date(Date.UTC(riyadhNow.getUTCFullYear(), riyadhNow.getUTCMonth(), riyadhNow.getUTCDate(), h, m) - 3 * 3600000);
  if (target <= now) target.setUTCDate(target.getUTCDate() + 1);
  return target - now;
}
function serve(cfg) {
  const file = path.join(DIR, cfg.outFile);
  let running = false;
  const run = async () => {
    if (running) return;
    running = true;
    try { await runOnce(cfg); } catch (e) { log('فشل الجلب:', e.message || e); } finally { running = false; }
  };
  const schedule = () => setTimeout(async () => { await run(); schedule(); }, msUntilNextRiyadh(cfg.dailyAtRiyadh));
  http.createServer((req, res) => {
    const headers = { 'Access-Control-Allow-Origin': '*', 'Cache-Control': 'no-store' };
    const u = new URL(req.url, 'http://localhost');
    if (req.method !== 'GET') { res.writeHead(405, headers); return res.end(); }
    if (u.pathname === '/data.json') {
      if (!fs.existsSync(file)) { res.writeHead(503, { ...headers, 'Content-Type': 'application/json' }); return res.end('{"error":"لم يكتمل أول جلب بعد، أعد المحاولة بعد دقائق"}'); }
      const d = JSON.parse(fs.readFileSync(file, 'utf8'));
      delete d._awardCache;
      res.writeHead(200, { ...headers, 'Content-Type': 'application/json; charset=utf-8' });
      return res.end(JSON.stringify(d));
    }
    if (u.pathname === '/status') {
      const d = readPrev(file);
      res.writeHead(200, { ...headers, 'Content-Type': 'application/json; charset=utf-8' });
      return res.end(JSON.stringify({ running, generatedAt: d?.generatedAt || null, report: d?.report || null }));
    }
    res.writeHead(404, headers); res.end();
  }).listen(cfg.port, '127.0.0.1', () => {
    log(`الخادم يعمل: http://localhost:${cfg.port}/data.json — ضع هذا الرابط في إعدادات المنصة.`);
    log(`التحديث اليومي الساعة ${cfg.dailyAtRiyadh} بتوقيت الرياض.`);
  });
  const prev = readPrev(file);
  const fresh = prev && Date.now() - Date.parse(prev.generatedAt) < 20 * 3600000;
  if (!fresh) run();
  schedule();
}

const cfg = loadConfig();
if (process.argv.includes('--serve')) serve(cfg);
else runOnce(cfg).then(d => process.exit(d.report.errors.length && !d.tenders.length ? 1 : 0)).catch(e => { log('فشل:', e); process.exit(1); });
