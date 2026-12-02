// Obscura Browser — موقع بمتصفح حقيقي تتحكم فيه ويسحب اتصالات الموقع
// ============================================================================
// كيف يعمل؟ (تقنية Obscura نفسها، مو محاكاة)
//   1) يشغّل: obscura serve --port 9223
//   2) يتصل به عبر Chrome DevTools Protocol (CDP) بـ WebSocket
//   3) يفعّل Page + Network + Runtime
//   4) كل طلب يطلع من الصفحة يلتقطه Network.requestWillBeSent لحظة بلحظة
//   5) لقطة الشاشة الحية: Page.captureScreenshot كل ثانية
//   6) تحكمك من الموقع: الضغط على الصورة = Input.dispatchMouseEvent
//      + Runtime.evaluate (click على العنصر تحت المؤشر)، والكتابة =
//      Input.insertText، والبحث = تعبئة حقل البحث + Enter
//
// التشغيل (بدون أي مكتبات — Node 22+ فقط):
//   node server.js
//   افتح: http://localhost:3000
//   ضع ثنائي obscura بجانب server.js أو: OBSCURA_BIN=/path/to/obscura node server.js
//   المنفذ: PORT=3000  |  منفذ Obscura: OBSCURA_PORT=9223
const http = require('http');
const fs = require('fs');
const path = require('path');
const { spawn, execSync } = require('child_process');

const PORT = process.env.PORT || 3000;
const OBSCURA_PORT = process.env.OBSCURA_PORT || 9223;
const OBSCURA_BIN = process.env.OBSCURA_BIN || path.join(__dirname, 'obscura');
const VIEW_W = 1280, VIEW_H = 720;

const state = {
  url: '', title: '', requests: [], // {url,method,type,status,headers,postData,responseBody,time}
  seen: new Set(), domains: {}, screenshot: null, screenshotAt: null,
  startedAt: new Date().toISOString(),
};
const TRACKERS = ['google-analytics','googletagmanager','facebook.net','doubleclick','hotjar','mixpanel','segment.','sentry','clarity.ms','tiktok','analytics','tracking','beacon'];

function addRequest(r) {
  // Obscura قد يرسل نفس الطلب مرتين — امنع التكرار بنفس الرابط + النوع خلال ثانيتين
  const key = r.method + '|' + r.type + '|' + r.url;
  const now = Date.now();
  const dup = state.requests.find(x => x.__key === key && now - x.__ts < 2000);
  if (dup) return dup;
  const rec = { ...r, time: new Date().toLocaleTimeString('en-GB') };
  // مفتاح داخلي للمقارنة فقط — يُحذف عند العرض
  rec.__key = key; rec.__ts = now;
  state.requests.push(rec);
  if (state.requests.length > 500) state.requests.shift();
  const d = new URL(r.url).hostname;
  state.domains[d] = (state.domains[d] || 0) + 1;
  return rec;
}
function domainOf(u) { try { return new URL(u).hostname; } catch { return ''; } }

// ---------- CDP client ----------
let ws = null, mid = 0, sessionId = null, pending = new Map();
function cdpSend(method, params = {}, timeout = 15000) {
  return new Promise((resolve, reject) => {
    const id = ++mid;
    pending.set(id, { resolve, reject });
    ws.send(JSON.stringify({ sessionId, id, method, params }));
    setTimeout(() => { if (pending.has(id)) { pending.delete(id); reject(new Error('timeout ' + method)); } }, timeout);
  });
}
async function cdpEval(js) {
  const r = await cdpSend('Runtime.evaluate', { expression: js, returnByValue: true, awaitPromise: true });
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.text || 'eval error');
  return r.result ? r.result.value : undefined;
}
function onEvent(m) {
  const p = m.params || {};
  if (m.method === 'Network.requestWillBeSent') {
    const req = p.request || {};
    addRequest({ url: req.url, method: req.method || 'GET', type: p.type || '',
      status: null, headers: req.headers || {}, postData: req.postData || null, responseBody: null });
  } else if (m.method === 'Network.responseReceived') {
    const rec = state.requests.find(x => x.url === p.response.url && x.status === null);
    if (rec) rec.status = p.response.status;
  } else if (m.method === 'Network.loadingFinished') {
    // اسحب جسم الرد للـ XHR/Fetch فقط — هذا اللي يبني الأدوات (API responses)
    const rec = state.requests.find(x => x.url && (x.type === 'XHR' || x.type === 'Fetch'));
    if (rec && !rec.responseBody && p.requestId) {
      cdpSend('Network.getResponseBody', { requestId: p.requestId }, 5000)
        .then(b => { if (b && b.body) rec.responseBody = b.body.slice(0, 20000); })
        .catch(() => {});
    }
  } else if (m.method === 'Network.loadingFailed') {
    const rec = state.requests.find(x => x.status === null);
    if (rec) rec.status = 'FAILED';
  }
}

async function startObscura() {
  return new Promise((resolve, reject) => {
    const env = { ...process.env, OBSCURA_ALLOW_PRIVATE_NETWORK: '1' };
    const proc = spawn(OBSCURA_BIN, ['serve', '--port', String(OBSCURA_PORT), '--allow-private-network'], { env, stdio: 'ignore' });
    proc.on('error', reject);
    const t0 = Date.now();
    const tick = async () => {
      try {
        const res = await fetch(`http://127.0.0.1:${OBSCURA_PORT}/json/version`);
        const ver = await res.json();
        console.log('[obscura] ready:', ver.Browser, ver.webSocketDebuggerUrl);
        resolve(ver);
      } catch {
        if (Date.now() - t0 > 20000) return reject(new Error('Obscura لم يشتغل'));
        setTimeout(tick, 500);
      }
    };
    tick();
  });
}

async function connectCDP(ver) {
  ws = new WebSocket(ver.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
  ws.onmessage = (ev) => {
    const m = JSON.parse(ev.data);
    if (m.id && pending.has(m.id)) { pending.get(m.id).resolve(m.result || {}); pending.delete(m.id); }
    else if (m.method) onEvent(m);
  };
  // أنشئ تبويباً جديداً واربط به — التبويب الافتراضي page-1 لا يقبل attach في Obscura
  const created = await cdpSend('Target.createTarget', { url: 'about:blank' });
  if (!created.targetId) throw new Error('Target.createTarget failed: ' + JSON.stringify(created));
  const att = await cdpSend('Target.attachToTarget', { targetId: created.targetId, flatten: true });
  if (!att.sessionId) throw new Error('attach failed: ' + JSON.stringify(att));
  sessionId = att.sessionId;
  for (const m of ['Page.enable', 'Network.enable', 'Runtime.enable']) await cdpSend(m);
  try { await cdpSend('Emulation.setDeviceMetricsOverride', { width: VIEW_W, height: VIEW_H, deviceScaleFactor: 1, mobile: false }); } catch {}
  console.log('[cdp] attached, session', sessionId);

  // لقطة حية كل ثانية
  setInterval(async () => {
    try {
      const s = await cdpSend('Page.captureScreenshot', { format: 'png' }, 8000);
      if (s.data) { state.screenshot = s.data; state.screenshotAt = new Date().toISOString(); }
    } catch {}
  }, 1000);
}

async function goto(url) {
  if (!/^https?:\/\//i.test(url)) url = 'https://' + url;
  state.url = url; state.title = '';
  // لا تنتظر رد Page.navigate — Obscura قد يعلّق الرد حتى اكتمال تحميل
  // موارد بطيئة (إعلانات/تتبّع) مع أن الصفحة نفسها تحمّلت. أرسله وانتظر العنوان.
  try { await cdpSend('Page.navigate', { url }, 8000); } catch (e) { console.log('[goto] navigate reply slow, continuing:', e.message); }
  for (let i = 0; i < 15; i++) {
    await sleep(1000);
    try { const t = await cdpEval('document.title'); if (t) { state.title = t; break; } } catch {}
  }
  try { state.url = await cdpEval('location.href') || url; } catch {}
  return { ok: true, url: state.url };
}
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
// تسجيل الدخول من المتصفح نفسه — يعبّي البيانات، يضغط دخول، والجلسة (الكوكيز) تبقى في المتصفح
// فيصير كل طلب بعده مسجّل دخول، وتقدر تسحب الـ API المحمي
async function doLogin({ url, username, password, userSelector, passSelector, submitSelector }) {
  if (url) await goto(url);
  await sleep(2000);
  // كتابة حقيقية بمفاتيح (Input.insertText) — مواقع React مثل Tellwhoo
  // لا تقبل تعيين value بالجافاسكربت، زر البحث يبقى معطّلاً
  const typeReal = async (sel, val) => {
    const ok = await cdpEval(`(()=>{const el=document.querySelector(${JSON.stringify(sel)}); if(!el) return false; el.focus(); el.select(); return true})()`);
    if (!ok) return false;
    await cdpSend('Input.insertText', { text: val });
    await sleep(500);
    return true;
  };
  const uSel = userSelector || "input[type=email],input[type=text][name*=user],input[type=text][name*=email],input[type=text][name*=login],input[name*=user],input[name*=email],input[type=text]";
  const pSel = passSelector || "input[type=password]";
  // أعد المحاولة 3 مرات — التقييم قد يعلق أثناء تحميل الصفحة
  let uOk = false, pOk = false;
  for (let i = 0; i < 3 && (!uOk || !pOk); i++) {
    try { uOk = await typeReal(uSel, username); } catch {}
    try { pOk = await typeReal(pSel, password); } catch {}
    if (!uOk || !pOk) await sleep(2000);
  }
  if (!uOk || !pOk) throw new Error('ما لقيت حقول الدخول — جرّب تتحكم يدوياً من الصورة (اضغط الحقل واكتب)، أو أعطني الـ selectors');
  try {
    if (submitSelector) {
      await cdpEval(`(()=>{const b=document.querySelector(${JSON.stringify(submitSelector)}); if(b) b.click(); return !!b})()`);
    } else {
      await cdpEval(`(()=>{const b=[...document.querySelectorAll('button[type=submit],input[type=submit]')][0] || [...document.querySelectorAll('button')].find(x=>/دخول|تسجيل|login|sign in/i.test(x.innerText)); if(b) b.click(); return !!b})()`);
    }
  } catch (e) { console.log('[login] submit reply slow, continuing:', e.message); }
  // انتظر تغيّر الرابط/العنوان بدل نوم ثابت
  let currentUrl = url || '', title = '';
  for (let i = 0; i < 12; i++) {
    await sleep(1000);
    try { currentUrl = await cdpEval('location.href'); title = await cdpEval('document.title'); } catch {}
    if (currentUrl && !/\/login/i.test(currentUrl)) break;
  }
  state.url = currentUrl; state.title = title;
  let cookies = [];
  try { const c = await cdpSend('Network.getCookies', {}, 10000); cookies = c.cookies || []; } catch {}
  return { ok: true, url: currentUrl, title, loggedIn: !/login|sign.?in|تسجيل الدخول/i.test(currentUrl + ' ' + title) || cookies.length > 0, cookiesCount: cookies.length, cookies };
}

// ---------- HTTP server (الموقع) ----------
function sendJson(res, obj, code = 200) {
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(obj));
}
function readBody(req) {
  return new Promise((resolve) => {
    let b = ''; req.on('data', c => b += c); req.on('end', () => { try { resolve(JSON.parse(b || '{}')); } catch { resolve({}); } });
  });
}
function publicState() {
  const reqs = state.requests.map(({ __key, __ts, ...r }) => r);
  return {
    url: state.url, title: state.title, count: reqs.length,
    domains: state.domains, screenshotAt: state.screenshotAt,
    hasScreenshot: !!state.screenshot,
    trackers: [...new Set(reqs.map(r => domainOf(r.url)).filter(d => TRACKERS.some(t => d.includes(t))))],
    requests: reqs.slice(-200).reverse(),
  };
}
function exportPython() {
  const reqs = state.requests.map(({ __key, __ts, ...r }) => r);
  const lines = [];
  lines.push('# تقرير اتصالات موقع — من Obscura Browser');
  lines.push('# من: ' + state.url);
  lines.push('# استخدمه: from requests import REQUESTS, DOMAINS, SUMMARY');
  lines.push('');
  lines.push(`TARGET = ${JSON.stringify(state.url)}`);
  lines.push('');
  lines.push('REQUESTS = ' + JSON.stringify(reqs, null, 2));
  lines.push('');
  lines.push('DOMAINS = ' + JSON.stringify(state.domains, null, 2));
  lines.push('');
  lines.push('SUMMARY = ' + JSON.stringify({
    target: state.url, total_requests: reqs.length, unique_domains: Object.keys(state.domains).length,
  }, null, 2));
  lines.push('');
  lines.push('# مثال: انسخ طلب API كما هو');
  lines.push('# import requests');
  lines.push('# for r in REQUESTS:');
  lines.push('#     print(r["method"], r["status"], r["url"])');
  return lines.join('\n');
}

const server = http.createServer(async (req, res) => {
  const u = new URL(req.url, 'http://localhost');
  try {
    if (req.method === 'GET' && (u.pathname === '/' || u.pathname === '/index.html')) {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      return res.end(fs.readFileSync(path.join(__dirname, 'public', 'index.html')));
    }
    if (req.method === 'GET' && u.pathname === '/api/state') return sendJson(res, publicState());
    if (req.method === 'GET' && u.pathname === '/api/screenshot') {
      if (!state.screenshot) { res.writeHead(404); return res.end('no screenshot yet'); }
      res.writeHead(200, { 'Content-Type': 'image/png' });
      return res.end(Buffer.from(state.screenshot, 'base64'));
    }
    if (req.method === 'GET' && u.pathname === '/api/export-python') {
      res.writeHead(200, { 'Content-Type': 'text/x-python; charset=utf-8', 'Content-Disposition': 'attachment; filename="requests.py"' });
      return res.end(exportPython());
    }
    if (req.method === 'POST' && u.pathname === '/api/goto') {
      const b = await readBody(req); return sendJson(res, await goto(b.url || ''));
    }
    if (req.method === 'POST' && u.pathname === '/api/click') {
      const b = await readBody(req);
      const x = Math.round(b.x || 0), y = Math.round(b.y || 0);
      // ضغطة حقيقية + ضغطة على العنصر تحت المؤشر (الأقوى للمواقع)
      try { await cdpSend('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 }); await cdpSend('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 }); } catch {}
      let info = null;
      try { info = await cdpEval(`(()=>{const el=document.elementFromPoint(${x},${y}); if(!el) return null; const r=el.getBoundingClientRect(); el.click(); return {tag:el.tagName, text:(el.innerText||'').slice(0,80), href:el.href||null}})()`); } catch {}
      return sendJson(res, { ok: true, x, y, clicked: info });
    }
    if (req.method === 'POST' && u.pathname === '/api/type') {
      const b = await readBody(req);
      if (b.selector) await cdpEval(`(()=>{const el=document.querySelector(${JSON.stringify(b.selector)}); if(el){el.focus(); el.value='';} return !!el})()`);
      await cdpSend('Input.insertText', { text: b.text || '' });
      return sendJson(res, { ok: true });
    }
    if (req.method === 'POST' && u.pathname === '/api/key') {
      const b = await readBody(req);
      const key = b.key || 'Enter';
      await cdpSend('Input.dispatchKeyEvent', { type: 'keyDown', key, code: key === 'Enter' ? 'Enter' : key, text: key === 'Enter' ? '\r' : undefined });
      await cdpSend('Input.dispatchKeyEvent', { type: 'keyUp', key, code: key === 'Enter' ? 'Enter' : key });
      return sendJson(res, { ok: true });
    }
    if (req.method === 'POST' && u.pathname === '/api/search') {
      const b = await readBody(req); const q = (b.query || '').replace(/'/g, "\\'");
      const r = await cdpEval(`(()=>{const i=document.querySelector('input[type=search],input[name=q],input[name=search],input'); if(!i) return 'ما لقيت حقل بحث'; i.focus(); i.value='${q}'; i.dispatchEvent(new Event('input',{bubbles:true})); const f=i.closest('form'); if(f) f.submit(); return 'بحثت عن: ${q}'})()`);
      return sendJson(res, { ok: true, result: r });
    }
    if (req.method === 'POST' && u.pathname === '/api/eval') {
      const b = await readBody(req); return sendJson(res, { ok: true, result: await cdpEval(b.js || 'document.title') });
    }
    if (req.method === 'POST' && u.pathname === '/api/login') {
      const b = await readBody(req);
      if (!b.username || !b.password) return sendJson(res, { ok: false, error: 'أدخل اسم المستخدم وكلمة المرور' }, 400);
      return sendJson(res, await doLogin(b));
    }
    if (req.method === 'GET' && u.pathname === '/api/cookies') {
      let cookies = [];
      try { const c = await cdpSend('Network.getCookies', {}, 10000); cookies = c.cookies || []; } catch {}
      return sendJson(res, { ok: true, count: cookies.length, cookies });
    }
    if (req.method === 'POST' && u.pathname === '/api/cookies') {
      // استرجاع جلسة محفوظة: POST {cookies:[{name,value,domain,path}]}
      const b = await readBody(req);
      let n = 0;
      for (const c of (b.cookies || [])) {
        try { await cdpSend('Network.setCookie', { name: c.name, value: c.value, domain: c.domain, path: c.path || '/' }, 5000); n++; } catch {}
      }
      return sendJson(res, { ok: true, restored: n });
    }
    if (req.method === 'POST' && u.pathname === '/api/clear') {
      state.requests = []; state.domains = {}; return sendJson(res, { ok: true });
    }
    res.writeHead(404); res.end('not found');
  } catch (e) {
    sendJson(res, { ok: false, error: String(e.message || e) }, 500);
  }
});

(async () => {
  const ver = await startObscura();
  await connectCDP(ver);
  server.listen(PORT, () => console.log(`[site] افتح الموقع: http://localhost:${PORT}`));
})();
