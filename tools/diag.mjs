/* تشخيص لمرة واحدة: يسجل شكل استجابات اعتماد وصفحة الترسية ومصادر الإعلانات */
import fs from 'node:fs';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';
const out = [];
const w = (...a) => { const s = a.join(' '); out.push(s); console.log(s); };
async function g(url, extra = {}) {
  try {
    const r = await fetch(url, { headers: { 'User-Agent': UA, 'Accept-Language': 'ar,en;q=0.8', 'Accept': '*/*', ...extra } });
    const t = await r.text();
    return { status: r.status, ct: r.headers.get('content-type'), t };
  } catch (e) { return { status: 'ERR ' + e.message, t: '' }; }
}
const B = 'https://tenders.etimad.sa';
const XH = { 'X-Requested-With': 'XMLHttpRequest', Referer: B + '/Tender/AllTendersForVisitor' };
w('=== 1) listing item raw');
const l = await g(B + '/Tender/AllSupplierTendersForVisitorAsync?PublishDateId=5&PageSize=3&pageNumber=1', XH);
w('status', l.status, l.ct);
let j = null; try { j = JSON.parse(l.t); } catch (e) { w(l.t.slice(0, 500)); }
if (j) { w('top keys', Object.keys(j).join(',')); const it = (j.data || [])[0]; w(JSON.stringify(it, null, 1).slice(0, 4000)); }
w('=== 2) visitor page: form fields, selects, endpoints');
const p = await g(B + '/Tender/AllTendersForVisitor');
w('status', p.status, 'len', p.t.length);
w('names:', [...new Set([...p.t.matchAll(/name="([^"]+)"/g)].map(m => m[1]))].join(' | '));
for (const s of p.t.matchAll(/<select[^>]*(?:id|name)="([^"]+)"[^>]*>([\s\S]*?)<\/select>/g)) {
  w('select', s[1], ':', [...s[2].matchAll(/<option[^>]*value="([^"]*)"[^>]*>([^<]*)</g)].map(o => o[1] + '=' + o[2].trim()).slice(0, 25).join(' ; '));
}
const urls = new Set([...p.t.matchAll(/["'](\/?Tender\/[A-Za-z]+[^"'\s]*)["']/g)].map(m => m[1]));
w('tender urls:', [...urls].join(' | '));
for (const src of [...p.t.matchAll(/<script[^>]*src="([^"]+)"/g)].map(m => m[1]).filter(s => !/jquery|bootstrap|cdn/i.test(s)).slice(0, 8)) {
  const js = await g(new URL(src, B).toString());
  const found = [...new Set([...js.t.matchAll(/["'](\/?Tender\/[A-Za-z]+[^"'\s]*)["']/g)].map(m => m[1]))];
  if (found.length) w('js', src, '->', found.join(' | '));
}
w('=== 3) award html samples');
if (j) {
  const items = (await (async () => { const r = await g(B + '/Tender/AllSupplierTendersForVisitorAsync?PublishDateId=5&PageSize=24&pageNumber=200', XH); try { return JSON.parse(r.t).data || []; } catch (e) { return []; } })());
  for (const it of items.slice(0, 3)) {
    const raw = it.tenderIdString || it.tenderIdStr || '';
    for (const id of [raw, raw.replace(/ /g, '+')]) {
      const r = await g(B + '/Tender/GetAwardingResultsForVisitorViewComponenet?tenderIdStr=' + encodeURIComponent(id), { 'X-Requested-With': 'XMLHttpRequest', Referer: B + '/Tender/DetailsForVisitor?STenderId=' + encodeURIComponent(id) });
      w('id', JSON.stringify(id), 'status', r.status, 'len', r.t.length, '\n', r.t.replace(/\s+/g, ' ').slice(0, 2500));
    }
    w('-- item keys with "award"/"status":', Object.keys(it).filter(k => /award|status|winner|supplier/i.test(k)).map(k => k + '=' + JSON.stringify(it[k])).join(' , '));
  }
}
w('=== 4) announcement sources');
for (const u of [
  'https://www.saudiexchange.sa/wps/portal/saudiexchange/newsandreports/issuer-news/issuer-announcements?locale=ar',
  'https://www.saudiexchange.sa/wps/portal/saudiexchange/newsandreports/issuer-news/issuer-announcements?locale=en',
  'https://news.google.com/rss/search?q=%D8%AA%D8%B9%D9%84%D9%86+%D8%B4%D8%B1%D9%83%D8%A9+%D8%AA%D8%B1%D8%B3%D9%8A%D8%A9&hl=ar&gl=SA&ceid=SA:ar',
  'https://news.google.com/rss/search?q=%D8%AA%D8%B9%D9%84%D9%86+%D8%B4%D8%B1%D9%83%D8%A9+%D8%AA%D9%88%D9%82%D9%8A%D8%B9+%D8%B9%D9%82%D8%AF&hl=ar&gl=SA&ceid=SA:ar',
  'https://www.argaam.com/ar/company/companies-announcements',
  'https://www.argaam.com/ar/rss/ho-main-news?sectionid=1523'
]) {
  const r = await g(u);
  w(u, '->', r.status, r.ct, 'len', r.t.length);
  const titles = [...r.t.matchAll(/<title>([\s\S]*?)<\/title>/g)].map(m => m[1].replace(/<!\[CDATA\[|\]\]>/g, '').trim()).slice(0, 12);
  if (titles.length) w('  titles:\n   ' + titles.join('\n   '));
  else w('  sample:', r.t.replace(/\s+/g, ' ').slice(0, 600));
}
fs.mkdirSync('diag', { recursive: true });
fs.writeFileSync('diag/report.txt', out.join('\n'));
