// LIVE multi-phone edge-case tests (stampede joins, full table, duplicate names, sleep/wake and
// offline taps, reload storm, simultaneous taps, takeover / table screen, Rascal + expansions).
// One isolated browser context per phone, driven over CDP (helpers copied from play.mjs).
//
//   ~/.local/node/bin/node tests/live/edge.mjs              everything
//   ONLY=D,F ~/.local/node/bin/node tests/live/edge.mjs     some scenarios (A B C K D E F G H)
//   REPEAT=3 …                                               times scenario A runs (default 3)
// Creates test games on the live database; every code is listed at the end and in out/edge/codes.txt.
import { spawn } from 'node:child_process';
import { mkdirSync, writeFileSync, rmSync, appendFileSync } from 'node:fs';
import { join } from 'node:path';

const BASE = process.env.BASE || 'https://wunwunzero.github.io/skullking/';
const FB = 'https://www.gstatic.com/firebasejs/10.12.2/';
const ONLY = (process.env.ONLY || '').split(',').map(s => s.trim()).filter(Boolean);
const REPEAT = +(process.env.REPEAT || 3);
const SUF = process.env.SUF || '';
const OUT = join(import.meta.dirname, 'out', 'edge' + SUF); mkdirSync(OUT, { recursive: true });
const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const PORT = +(process.env.PORT || 9351);
const sleep = ms => new Promise(r => setTimeout(r, ms));
const T0 = Date.now(), stamp = () => `${((Date.now() - T0) / 1000).toFixed(1).padStart(6)}s`;
const LOG = [], BUGS = [], NOTES = [], RULES = [], HARNESS = [], codes = [], REMATCH = { n: 0, bad: 0 };
let CUR = '-';
const log = (...a) => { const s = a.join(' '); console.log(s); LOG.push(`${stamp()} ${s}`); };
const bug = (...a) => { const s = `[${CUR}] ` + a.join(' '); BUGS.push(s); log('  !! BUG:', s); };
const note = (...a) => { const s = `[${CUR}] ` + a.join(' '); NOTES.push(s); log('  ~ note:', s); };
const rules = (...a) => { const s = `[${CUR}] ` + a.join(' '); RULES.push(s); log('  § rules:', s); };
const harness = (...a) => { const s = `[${CUR}] ` + a.join(' '); HARNESS.push(s); log('  ?? harness:', s); };
const pass = (...a) => log('  ✓', ...a);

const profile = join(import.meta.dirname, 'profile', 'edge' + SUF); rmSync(profile, { recursive: true, force: true });
const chrome = spawn(CHROME, ['--headless=new', `--remote-debugging-port=${PORT}`, `--user-data-dir=${profile}`, '--no-first-run', '--hide-scrollbars',
  '--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows', 'about:blank'], { stdio: 'ignore' });
let ver; for (let i = 0; i < 50 && !ver; i++) { await sleep(200); try { ver = await (await fetch(`http://localhost:${PORT}/json/version`)).json(); } catch {} }
const ws = new WebSocket(ver.webSocketDebuggerUrl);
await new Promise(r => ws.addEventListener('open', r, { once: true }));
let id = 0; const pending = new Map(), listeners = new Map();
ws.addEventListener('message', e => {
  const m = JSON.parse(e.data);
  if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); return; }
  if (m.sessionId && listeners.has(m.sessionId)) listeners.get(m.sessionId)(m);
});
const send = (method, params = {}, sessionId) => new Promise((res, rej) => {
  const i = ++id; pending.set(i, m => m.error ? rej(new Error(method + ': ' + m.error.message)) : res(m.result));
  ws.send(JSON.stringify({ id: i, method, params, ...(sessionId ? { sessionId } : {}) }));
});

// ---------- phones ----------
const open = new Set();
const TOAST_HOOK = `new MutationObserver(() => { const t = document.getElementById('toast'); if (t && t.classList.contains('on')) { const s = t.innerText; if (s !== window.__lastToast) { window.__lastToast = s; console.log('[[toast]] ' + s); } } else window.__lastToast = null; }).observe(document, { subtree: true, childList: true, attributes: true, attributeFilter: ['class'] });`;
async function phone(name, { wide = false } = {}) {
  const { browserContextId } = await send('Target.createBrowserContext', { disposeOnDetach: true });
  const { targetId } = await send('Target.createTarget', { url: 'about:blank', browserContextId });
  const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
  const s = (m, p) => send(m, p, sessionId);
  const p = { name, nm: name.split(':').pop(), s, errors: [], net: [], toasts: [], targetId, browserContextId, offline: false, reloading: 0, urls: new Map() };
  listeners.set(sessionId, m => {
    const ctx = { t: Date.now(), offline: p.offline || Date.now() - p.onlineAt < 4000, scen: CUR };
    if (m.method === 'Runtime.exceptionThrown') p.errors.push({ ...ctx, text: 'EXCEPTION ' + (m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text) });
    if (m.method === 'Runtime.consoleAPICalled') {
      const text = m.params.args.map(a => a.value ?? a.description).join(' ');
      if (m.params.type === 'log' && text.startsWith('[[toast]] ')) p.toasts.push({ t: Date.now(), text: text.slice(10).replace(/\n/g, ' | ') });
      else if (m.params.type === 'error') p.errors.push({ ...ctx, text });
      else if (m.params.type === 'warning' && /FIREBASE/.test(text)) p.errors.push({ ...ctx, text: 'WARN ' + text });
    }
    if (m.method === 'Network.requestWillBeSent') p.urls.set(m.params.requestId, m.params.request.url);
    if (m.method === 'Network.loadingFailed' && !m.params.canceled) p.net.push({ ...ctx, reloading: Date.now() - p.reloading < 3000, text: `${m.params.errorText} ${p.urls.get(m.params.requestId) || ''}` });
    if (m.method === 'Network.responseReceived' && m.params.response.status >= 400) p.net.push({ ...ctx, text: `HTTP ${m.params.response.status} ${m.params.response.url}` });
  });
  await s('Page.enable'); await s('Runtime.enable'); await s('Network.enable');
  await s('Page.addScriptToEvaluateOnNewDocument', { source: TOAST_HOOK });
  await s('Emulation.setDeviceMetricsOverride', wide ? { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false } : { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
  await s('Emulation.setFocusEmulationEnabled', { enabled: true });
  p.eval = async expr => {
    const r = await s('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) throw new Error(`${name} eval: ${r.exceptionDetails.exception?.description || r.exceptionDetails.text}`);
    return r.result.value;
  };
  p.go = async url => { await s('Page.navigate', { url }); await sleep(400); await waitFor(p, `document.readyState === 'complete'`); };
  p.click = async (sel, { optional = false } = {}) => {
    const r = await p.eval(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); if (!e) return 'missing'; if (e.disabled) return 'disabled'; e.click(); return 'ok'; })()`);
    if (r !== 'ok' && !optional) throw new Error(`${name}: click ${sel} → ${r}`);
    return r;
  };
  // Tap at an absolute wall-clock time (all contexts share this machine's clock): true same-instant taps.
  p.clickAt = (sel, T) => p.eval(`new Promise(r => setTimeout(() => { const e = document.querySelector(${JSON.stringify(sel)}); if (!e) return r({ r: 'missing', t: Date.now() }); if (e.disabled) return r({ r: 'disabled', t: Date.now() }); e.click(); r({ r: 'ok', t: Date.now() }); }, Math.max(0, ${T} - Date.now())))`);
  p.has = sel => p.eval(`!!document.querySelector(${JSON.stringify(sel)})`);
  p.text = sel => p.eval(`document.querySelector(${JSON.stringify(sel)})?.innerText ?? null`);
  p.shot = async file => { try { const { data } = await s('Page.captureScreenshot', { format: 'png' }); writeFileSync(join(OUT, file), Buffer.from(data, 'base64')); } catch {} };
  p.insert = text => s('Input.insertText', { text });
  p.reload = async () => { p.reloading = Date.now(); await s('Page.reload'); };
  p.toastsSince = t => p.toasts.filter(x => x.t >= t).map(x => x.text);
  p.close = async () => { try { await send('Target.disposeBrowserContext', { browserContextId }); } catch {} p.closed = true; open.delete(p); };
  open.add(p);
  return p;
}
async function waitFor(p, expr, ms = 20000) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    try { if (await p.eval(`!!(${expr})`)) return Date.now() - t0; } catch {}
    await sleep(120);
  }
  throw new Error(`${p.name}: timed out after ${ms} ms waiting for ${expr}`);
}
const SCR = `(() => { const q = s => document.querySelector(s); const h2 = q('#app .card h2')?.textContent || '';
  const ph = /^No game/.test(h2) ? 'nogame' : q('.winner h1') ? 'done' : q('.tv-grid, .tv-reveal') ? 'tv' : q('.dock [data-act=score]') ? 'results' : q('.bids-strip') ? 'playing'
    : (q('[data-act=bid]') || q('.locked-card') || q('.joins')) ? 'bidding' : q('[data-act=start]') ? 'lobby' : q('[data-act=pick-crew]') ? 'crew' : (q('[data-form=join-name]') || q('[data-act=seat]')) ? 'seat' : q('.loading') ? 'loading' : q('[data-act=new]') ? 'home' : 'other';
  const code = location.hash.slice(1);
  return { ph, round: (q('#top .round b')?.textContent || '').replace(/\\s+/g, ' '), me: q('#app .prow.me .nm')?.textContent || null, code, seat: sessionStorage.getItem('sk.seat.' + code), offline: !!q('.code-chip.offline'),
    sheet: document.getElementById('sheet').hidden ? null : document.getElementById('sheet').innerText.replace(/\\s+/g, ' ').slice(0, 140), toast: q('#toast.on')?.innerText || null }; })()`;
const scr = p => p.eval(SCR);
const brief = s => `${s.ph}${s.round ? ' "' + s.round + '"' : ''} me=${s.me} seat=${s.seat} #${s.code}${s.offline ? ' OFFLINE' : ''}${s.sheet ? ' sheet[' + s.sheet + ']' : ''}${s.toast ? ' toast[' + s.toast.replace(/\n/g, ' | ') + ']' : ''}`;
const appText = (p, n = 260) => p.eval(`(document.querySelector('#app')?.innerText || '').replace(/\\s+/g, ' ').slice(0, ${n})`);
const roundIs = r => `(document.querySelector('#top .round b')?.textContent || '').startsWith('Round ${r} ')`;
const phaseExpr = {
  lobby: `document.querySelector('[data-act=start]')`,
  bidding: `(document.querySelector('[data-act=bid]') || document.querySelector('.locked-card') || document.querySelector('.joins'))`,
  playing: `(document.querySelector('.bids-strip') && !document.querySelector('.bids-strip.drum') && !document.querySelector('.plus.drumming'))`,
  results: `document.querySelector('.dock [data-act=score]')`,
  done: `document.querySelector('.winner h1')`,
};
const at = (p, phase, r, ms = 20000) => waitFor(p, `${r ? roundIs(r) + ' && ' : ''}${phaseExpr[phase]}`, ms);
const allAt = async (ps, phase, r, ms = 20000) => { const t0 = Date.now(); await Promise.all(ps.map(p => at(p, phase, r, ms))); return Date.now() - t0; };

// ---------- the oracle: a page that reads the raw game from the database ----------
let orc;
async function startOracle() {
  orc = await phone('oracle');
  await orc.go(BASE);
  await orc.eval(`(async () => { const { openStore } = await import('./store.js'); window.__sc = await import('./scoring.js'); window.__st = await openStore(); window.__g = {}; window.__h = {};
    window.__watch = code => { if (window.__h[code]) return; window.__h[code] = []; window.__st.subscribe(code, g => { window.__g[code] = g; const k = g ? g.phase + ':' + g.round : 'null'; const h = window.__h[code]; if (!h.length || h[h.length - 1][1] !== k) h.push([Date.now(), k]); }); }; })()`);
}
const watch = async code => { await orc.eval(`window.__watch('${code}')`); await waitFor(orc, `window.__g['${code}']`, 10000).catch(() => {}); };
const G = code => orc.eval(`window.__g['${code}'] || null`);
const hist = async (code, since = 0) => (await orc.eval(`window.__h['${code}']`)).filter(x => x[0] >= since).map(x => x[1]);
const fbUpdate = (code, patch) => orc.eval(`window.__st.update('${code}', ${JSON.stringify(patch)}).then(() => 'ok', e => 'ERR ' + e.message)`);
const dealers = code => orc.eval(`[1,2,3,4,5,6,7,8,9,10].map(r => window.__sc.dealerFor(window.__g['${code}'], r))`);
const serverTotals = code => orc.eval(`(() => { const g = window.__g['${code}'], t = window.__sc.totals(g); return Object.fromEntries(Object.entries(t).map(([pid, x]) => [g.players[pid].name, x.total])); })()`);

// ---------- people ----------
const CH = ['captain', 'ghost', 'coralia', 'kraken', 'tigress', 'parrot', 'witch', 'crab'];
async function mkHost(tag, nm, { scoring = 'classic', exp = [] } = {}) {
  const p = await phone(`${tag}:${nm}`);
  await p.go(BASE);
  await waitFor(p, `document.querySelector('[data-act=new]')`);
  await p.click('[data-act=new]');
  await waitFor(p, `document.querySelector('[data-idx="0"]')`);
  await p.eval(`document.querySelector('[data-idx="0"]').focus()`);
  await p.insert(nm);
  if (scoring === 'rascal') await p.click('[data-act=set-scoring][data-v=rascal]');
  for (const k of exp) await p.click(`[data-act=toggle-exp][data-k=${k}]`);
  const v = await p.eval(`document.querySelector('[data-idx="0"]').value`);
  if (v !== nm) bug(`setup: typed name "${nm}" became "${v}" after choosing scoring/expansions`);
  await p.click('[data-form=setup] button.primary');
  await waitFor(p, `/^#[A-Z]{4}$/.test(location.hash)`);
  const code = (await p.eval('location.hash')).slice(1);
  codes.push(code); appendFileSync(join(OUT, 'codes.txt'), `${CUR} ${code}\n`);
  log(`  · game ${code} (${tag})`);
  await watch(code);
  await waitFor(p, `document.querySelector('[data-act=pick-crew]')`, 15000);
  p.pid = 'p0'; p.code = code;
  return p;
}
async function openJoin(p, code) { await p.go(`${BASE}#${code}`); await waitFor(p, `document.querySelector('[data-form=join-name] input')`); }
async function typeName(p, nm) { await p.eval(`(() => { const i = document.querySelector('[data-form=join-name] input'); i.focus(); i.select(); })()`); await p.insert(nm); }
const submitJoin = p => p.eval(`document.querySelector('[data-form=join-name]').requestSubmit()`);
async function seated(p, code, ms = 20000) {
  await waitFor(p, `sessionStorage.getItem('sk.seat.${code}') && (document.querySelector('[data-act=pick-crew]') || document.querySelector('[data-act=start]') || ${phaseExpr.bidding})`, ms);
  p.pid = await p.eval(`sessionStorage.getItem('sk.seat.${code}')`); p.code = code;
  return p.pid;
}
async function crew(p, c) {
  if (!(await p.has('[data-act=pick-crew]'))) return;
  if (c) { await waitFor(p, `document.querySelector('[data-act=pick-crew][data-c=${c}]:not([disabled])')`); await p.click(`[data-act=pick-crew][data-c=${c}]`); }
  else await p.click('[data-act=crew-skip]');
  await waitFor(p, `!document.querySelector('[data-act=pick-crew]')`, 8000);
}
// A table: host + friends joining one after another (so seats are in the listed order).
async function table(tag, names, { avatars = true, ...opts } = {}) {
  const host = await mkHost(tag, names[0], opts), code = host.code;
  await crew(host, avatars ? CH[0] : null);
  const rest = await Promise.all(names.slice(1).map(n => phone(`${tag}:${n}`)));
  await Promise.all(rest.map(p => openJoin(p, code)));
  for (const [i, p] of rest.entries()) { await typeName(p, p.nm); await submitJoin(p); await seated(p, code); await crew(p, avatars ? CH[i + 1] : null); }
  const ps = [host, ...rest];
  await allAt(ps, 'lobby');
  await waitFor(host, `(document.querySelector('.dock .status-line')?.innerText || '').startsWith('${ps.length} of ${ps.length}')`, 15000).catch(async () => bug(`lobby never showed ${ps.length} of ${ps.length}: "${await host.text('.dock .status-line')}"`));
  const T = { code, ps, host, by: Object.fromEntries(ps.map(p => [p.nm, p])) };
  return T;
}
const start = async T => { await T.host.click('[data-act=start]'); await allAt(T.ps, 'bidding', 1); };
async function bid(p, n, { cannon = null } = {}) {
  await waitFor(p, `document.querySelector('[data-act=bid][data-n="${n}"]')`);
  if (cannon != null) {
    await p.click(`[data-act=cannon][data-v="${cannon ? 1 : 0}"]`);
    await waitFor(p, `document.querySelector('[data-act=cannon][data-v="${cannon ? 1 : 0}"]')?.getAttribute('aria-checked') === 'true'`, 8000);
  }
  await p.click(`[data-act=bid][data-n="${n}"]`);
}
async function bidAll(T, r, bids, who = T.ps) {
  for (const p of who) if (bids[p.nm] != null) await bid(p, bids[p.nm]);
  await allAt(who, 'playing', r);
}
const myCount = `+(document.querySelector('.mine-line b')?.firstChild?.textContent || 0)`;
async function tap(p, n) {
  for (let i = 0; i < n; i++) {
    const before = await p.eval(myCount);
    await p.click('[data-act=live][data-d="1"]');
    await waitFor(p, `${myCount} === ${before + 1} || document.querySelector('.dock [data-act=score]')`, 8000);
  }
}
async function tapAll(T, r, tricks, who = T.ps) { for (const p of who) if (tricks[p.nm]) await tap(p, tricks[p.nm]); }
async function totalsOn(p) {
  await p.click('[data-act=scores]');
  await waitFor(p, `document.querySelector('#sheet table.scores tfoot')`);
  const res = await p.eval(`(() => { const th = [...document.querySelectorAll('#sheet table.scores thead th')].slice(1).map(e => e.textContent.trim());
    const td = [...document.querySelectorAll('#sheet table.scores tfoot td')].slice(1).map(e => e.textContent.trim().replace('−', '-'));
    return Object.fromEntries(th.map((n, i) => [n, +td[i]])); })()`);
  await p.click('#sheet [data-act=close]');
  return res;
}
const BON = { std14: 10, black14: 20, mermaids: 20, pirates: 30, skullKing: 40, loot: 20 };
function hand(mode, r, bid, tricks, b = {}, cannon = false) {
  const bonus = Object.entries(b).reduce((s, [k, v]) => s + (tricks === 0 && k !== 'loot' ? 0 : BON[k] * v), 0), diff = Math.abs(tricks - bid);
  if (mode === 'rascal') { const pot = (cannon ? 15 : 10) * r; return diff === 0 ? pot + bonus : diff === 1 && !cannon ? (pot + bonus) / 2 : 0; }
  if (bid === 0) return tricks === 0 ? 10 * r + bonus : -10 * r;
  return diff === 0 ? 20 * bid + bonus : -10 * diff;
}
const same = (a, b) => JSON.stringify(Object.entries(a).sort()) === JSON.stringify(Object.entries(b).sort());
async function checkTotals(p, exp, label) {
  let got; for (let i = 0; i < 15; i++) { got = await totalsOn(p); if (same(got, exp)) break; await sleep(300); }
  if (same(got, exp)) pass(`totals ${label} match the hand calculation on ${p.nm}: ${JSON.stringify(exp)}`);
  else bug(`totals ${label} on ${p.nm}: app ${JSON.stringify(got)} vs hand ${JSON.stringify(exp)}`);
  return same(got, exp);
}
// A plain classic round: bids, tricks, results, score. Adds the hand-calculated scores to `tot`.
async function playRound(T, r, bids, tricks, tot, { scorer = T.host, who = T.ps } = {}) {
  await allAt(who, 'bidding', r);
  await bidAll(T, r, bids, who);
  await tapAll(T, r, tricks, who);
  await allAt(who, 'results', r, 12000).catch(async () => { note(`round ${r}: results did not open by itself within 12 s; tapping "Not moving? Tap here"`); await scorer.click('[data-act=to-results]'); await allAt(who, 'results', r); });
  await waitFor(scorer, `document.querySelector('.dock [data-act=score].primary')`, 20000).catch(() => {});
  await scorer.click('[data-act=score]');
  await sleep(150);
  if (await scorer.has('#sheet [data-act=ask-yes]')) { note(`round ${r}: Score asked "${await scorer.text('#sheet h2')}"`); await scorer.click('#sheet [data-act=ask-yes]'); }
  for (const p of who) tot[p.nm] = (tot[p.nm] || 0) + hand('classic', r, bids[p.nm], tricks[p.nm] || 0);
}
// Jump a test game to a later round (rounds in between stay empty and score 0).
async function jump(T, r) {
  const res = await fbUpdate(T.code, { round: r, phase: 'bidding' });
  if (res !== 'ok') harness(`could not jump the game to round ${r}: ${res}`);
  await allAt(T.ps, 'bidding', r);
}
const FBDB = `(await import('${FB}firebase-database.js'))`;
async function offline(p) {
  p.offline = true;
  await p.s('Network.emulateNetworkConditions', { offline: true, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
  const ok = await waitFor(p, `document.querySelector('.code-chip.offline')`, 5000).then(() => true, () => false);
  if (!ok) {
    // Chrome's offline switch does not always cut an open WebSocket: drop the database link itself.
    p.sdkOff = true;
    await p.eval(`(async () => { const db = ${FBDB}; db.goOffline(db.getDatabase()); })()`);
    await waitFor(p, `document.querySelector('.code-chip.offline')`, 5000).catch(() => harness(`${p.nm}: never showed Offline`));
  }
  return ok ? 'network emulation' : 'database link dropped (goOffline)';
}
async function online(p) {
  await p.s('Network.emulateNetworkConditions', { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
  if (p.sdkOff) { await p.eval(`(async () => { const db = ${FBDB}; db.goOnline(db.getDatabase()); })()`); p.sdkOff = false; }
  p.offline = false; p.onlineAt = Date.now();
}
const lobbyRows = p => p.eval(`[...document.querySelectorAll('#app .board .prow')].map(e => [e.querySelector('.nm')?.textContent, e.querySelector('.chip')?.innerText.trim() || ''])`);
async function dumpAll(tag) {
  for (const p of open) if (p !== orc) try { log(`    [${p.name}] ${brief(await scr(p))} :: ${await appText(p, 160)}`); } catch (e) { log(`    [${p.name}] dump failed: ${e.message}`); }
}
function drainErrors(tag, { expectDenied = false } = {}) {
  for (const p of open) {
    const errs = p.errors.filter(e => !e.offline), offErrs = p.errors.filter(e => e.offline);
    const denied = errs.filter(e => /PERMISSION_DENIED|permission_denied/i.test(e.text)), other = errs.filter(e => !/PERMISSION_DENIED|permission_denied/i.test(e.text));
    if (other.length) bug(`${tag}: console errors on ${p.name}: ${[...new Set(other.map(e => e.text.slice(0, 200)))].slice(0, 3).join(' | ')}`);
    if (denied.length) (expectDenied ? rules : bug)(`${tag}: ${denied.length} "permission denied" console message(s) on ${p.name}: ${[...new Set(denied.map(e => e.text.slice(0, 160)))].slice(0, 2).join(' | ')}`);
    if (offErrs.length) log(`    (${p.name}: ${offErrs.length} console message(s) while offline/reconnecting, e.g. ${offErrs[0].text.slice(0, 120)})`);
    const net = p.net.filter(e => !e.offline && !e.reloading);
    if (net.length) bug(`${tag}: failed network requests on ${p.name}: ${[...new Set(net.map(e => e.text.slice(0, 160)))].slice(0, 3).join(' | ')}`);
    p.errors = []; p.net = [];
  }
}
async function closeAll() { for (const p of [...open]) if (p !== orc) await p.close(); }

// =====================================================================================
// A. Stampede join
async function scenA(run) {
  const tag = `A${run}`, names = ['Ben', 'Cat', 'Dan', 'Eve', 'Fay', 'Gus', 'Hal'];
  const host = await mkHost(tag, 'Ana'), code = host.code;
  await crew(host, null);
  const js = await Promise.all(names.map(n => phone(`${tag}:${n}`)));
  await Promise.all(js.map(async p => { await openJoin(p, code); await typeName(p, p.nm); }));
  const T = Date.now() + 500;
  const ts = await Promise.all(js.map(p => p.eval(`new Promise(r => setTimeout(() => { document.querySelector('[data-form=join-name]').requestSubmit(); r(Date.now()); }, Math.max(0, ${T} - Date.now())))`)));
  log(`  · run ${run}: 7 phones pressed Join within ${Math.max(...ts) - Math.min(...ts)} ms of each other`);
  const t0 = Date.now();
  const got = await Promise.all(js.map(p => seated(p, code, 25000).then(() => true, () => false)));
  log(`  · all outcomes in after ${Date.now() - t0} ms`);
  for (const [i, p] of js.entries()) if (!got[i]) bug(`run ${run}: ${p.nm} was not seated after the stampede: ${brief(await scr(p))}; toasts: ${p.toastsSince(T).join(' / ') || 'none'}`);
  const ps = [host, ...js.filter((p, i) => got[i])];
  await Promise.all(ps.map(p => crew(p, null)));
  await sleep(2500);    // let any seat-order fix-ups land
  const g = await G(code), players = g.players || {};
  const pids = ps.map(p => p.pid);
  if (new Set(pids).size === ps.length && ps.length === 8) pass(`run ${run}: 8 distinct seats: ${ps.map(p => `${p.nm}=${p.pid}`).join(' ')}`);
  else bug(`run ${run}: seats not distinct / not 8: ${ps.map(p => `${p.nm}=${p.pid}`).join(' ')}`);
  if (Object.keys(players).length !== 8) bug(`run ${run}: the database holds ${Object.keys(players).length} players, expected 8: ${JSON.stringify(players)}`);
  const wrong = ps.filter(p => players[p.pid]?.name !== p.nm);
  if (wrong.length) bug(`run ${run}: phone sits on someone else's seat: ${wrong.map(p => `${p.nm} holds ${p.pid} = "${players[p.pid]?.name}"`).join(', ')}`);
  else pass(`run ${run}: every phone's seat carries its own name`);
  const orders = Object.entries(players).map(([pid, p]) => `${pid}:${p.order}`).sort();
  const dup = Object.values(players).map(p => p.order).filter((o, i, a) => a.indexOf(o) !== i);
  if (dup.length) bug(`run ${run}: duplicate seat order values after the stampede: ${orders.join(' ')} (duplicates: ${[...new Set(dup)].join(',')})`);
  else pass(`run ${run}: 8 distinct order values: ${orders.join(' ')}`);
  const lists = await Promise.all(ps.map(p => lobbyRows(p)));
  const l0 = lists[0].map(x => x[0]).join(',');
  const differ = ps.filter((p, i) => lists[i].map(x => x[0]).join(',') !== l0);
  if (differ.length) bug(`run ${run}: lobby order differs between phones: host sees ${l0}; ${differ.map(p => `${p.nm} sees ${lists[ps.indexOf(p)].map(x => x[0]).join(',')}`).join('; ')}`);
  else pass(`run ${run}: all ${ps.length} phones list the table in the same order: ${l0}`);
  const mes = await Promise.all(ps.map(p => scr(p)));
  const notMe = ps.filter((p, i) => mes[i].me !== p.nm);
  if (notMe.length) bug(`run ${run}: "you" row wrong on ${notMe.map(p => `${p.nm} (shows ${mes[ps.indexOf(p)].me})`).join(', ')}`);
  await waitFor(host, `(document.querySelector('.dock .status-line')?.innerText || '').startsWith('8 of 8')`, 10000)
    .then(() => pass(`run ${run}: lobby shows "8 of 8 phones joined"`), async () => bug(`run ${run}: lobby status is "${await host.text('.dock .status-line')}", expected 8 of 8 phones joined`));
  const ds = await dealers(code), names8 = ds.slice(0, 8).map(d => players[d]?.name);
  if (new Set(ds.slice(0, 8)).size === 8) pass(`run ${run}: dealer rotation over rounds 1–8 visits everyone once: ${names8.join(' → ')}`);
  else bug(`run ${run}: dealer rotation over rounds 1–8 skips or repeats someone: ${names8.join(' → ')}`);
  if (lists[0].map(x => x[0]).join(',') !== [...names8].join(',') && !dup.length) note(`run ${run}: dealer rotation order ${names8.join(',')} vs lobby order ${l0}`);
  const full = ps.flatMap(p => p.toastsSince(T).filter(t => /seats are used/.test(t)).map(t => `${p.nm}: ${t}`));
  if (full.length) bug(`run ${run}: "All 8 seats are used" shown although only 8 joined: ${full.join('; ')}`);
  if (run === 1) {
    await host.click('[data-act=start]');
    await allAt(ps, 'bidding', 1).then(() => pass('run 1: Start took all 8 phones to round 1 bidding'), e => bug('run 1: not every phone reached round 1 bidding: ' + e.message));
    const subs = await Promise.all(ps.map(p => p.text('#top .round small')));
    if (new Set(subs).size !== 1) bug(`run 1: phones disagree on the dealer: ${subs.join(' | ')}`);
  }
  drainErrors(`stampede run ${run}`);
}

// B. A 9th phone on a full table
async function scenB() {
  const T = await table('B', ['Ana', 'Ben', 'Cat', 'Dan', 'Eve', 'Fay', 'Gus'], { avatars: false }), code = T.code;
  const [ivy, jo] = await Promise.all(['Ivy', 'Jo'].map(n => phone(`B:${n}`)));
  await Promise.all([ivy, jo].map(async p => { await openJoin(p, code); await typeName(p, p.nm); }));
  const t = Date.now() + 400;
  await Promise.all([ivy, jo].map(p => p.eval(`new Promise(r => setTimeout(() => { document.querySelector('[data-form=join-name]').requestSubmit(); r(Date.now()); }, Math.max(0, ${t} - Date.now())))`)));
  const got = await Promise.all([ivy, jo].map(p => seated(p, code, 10000).then(() => true, () => false)));
  const win = [ivy, jo].filter((p, i) => got[i]), lose = [ivy, jo].filter((p, i) => !got[i]);
  if (win.length === 1 && lose.length === 1) {
    pass(`two phones raced for the last seat: ${win[0].nm} got ${win[0].pid}, ${lose[0].nm} did not`);
    const L = lose[0], ts = L.toastsSince(t);
    if (ts.some(x => /All 8 seats are used/.test(x))) pass(`${L.nm} was told: "${ts.find(x => /All 8 seats/.test(x))}"`);
    else bug(`${L.nm} lost the race for the last seat and got no message (toasts: ${ts.join(' / ') || 'none'})`);
    await sleep(1500);
    const s1 = await scr(L), form1 = await L.has('[data-form=join-name]');
    log(`  · loser's screen 1.5 s later: ${brief(s1)}; join form still shown: ${form1} (name box focused holds the redraw)`);
    await L.eval(`document.activeElement?.blur?.()`); await sleep(1300);
    const form2 = await L.has('[data-form=join-name]'), txt = await appText(L, 300);
    if (form2) bug(`${L.nm}'s screen still offers the Join form on a full table after the name box lost focus`);
    else pass(`after the name box lost focus ${L.nm}'s join form is gone; screen reads: "${txt}"`);
    if (!/full|8 seats|all 8/i.test(txt)) note(`a phone opening a FULL game sees no "table is full" line: just "Who are you? … Pick your name" with 8 names marked "On another phone" and the Table-screen button. Screen text: "${txt.slice(0, 200)}"`);
    if (s1.seat) bug(`${L.nm} has seat ${s1.seat} saved although it was not seated`);
  } else bug(`race for the last seat: ${win.length} phone(s) seated (${[ivy, jo].map(p => `${p.nm}=${p.pid || 'none'}`).join(', ')})`);
  const g = await G(code);
  if (Object.keys(g.players).length !== 8) bug(`database holds ${Object.keys(g.players).length} players after the race`);
  await crew(win[0] || ivy, null);
  await waitFor(T.host, `(document.querySelector('.dock .status-line')?.innerText || '').startsWith('8 of 8')`, 10000).then(() => pass('host lobby: 8 of 8 phones joined'), async () => bug(`host lobby: "${await T.host.text('.dock .status-line')}"`));
  // A fresh 9th phone opens the link.
  const kim = await phone('B:Kim');
  await kim.go(`${BASE}#${code}`);
  await waitFor(kim, `document.querySelector('[data-act=seat]')`, 15000);
  const k = await appText(kim, 400);
  if (await kim.has('[data-form=join-name]')) bug('fresh 9th phone is offered the Join form on a full table');
  else pass(`fresh 9th phone gets no Join form. It reads: "${k.slice(0, 230)}"`);
  const takenTags = await kim.eval(`[...document.querySelectorAll('[data-act=seat]:not([data-id=watch])')].filter(b => /another phone/i.test(b.innerText)).length`);
  log(`  · 9th phone: ${takenTags} of 8 names are marked "On another phone"`);
  await kim.click('[data-act=seat][data-id=p1]');
  await waitFor(kim, `document.querySelector('#sheet [data-act=ask-yes]')`, 4000).then(async () => { pass(`tapping a taken name asks first: "${(await kim.text('#sheet')).replace(/\s+/g, ' ').slice(0, 120)}"`); await kim.click('#sheet [data-act=close]'); },
    () => bug('9th phone tapped a taken seat and was not asked before taking it over'));
  await sleep(500);
  const ks = await scr(kim);
  if (ks.seat || ks.ph !== 'seat') bug(`after cancelling the takeover the 9th phone is not on the seat picker: ${brief(ks)}`); else pass('cancelling leaves the 9th phone on the picker with no seat; nobody was disturbed');
  await kim.click('[data-act=seat][data-id=watch]');
  await waitFor(kim, phaseExpr.lobby, 6000).then(() => pass('9th phone can still follow as the table screen (sees the lobby)'), async () => bug(`9th phone as table screen: ${brief(await scr(kim))}`));
  const g2 = await G(code);
  if (Object.keys(g2.presence || {}).length !== 8) bug(`presence after the 9th phone's visit: ${JSON.stringify(g2.presence)}`);
  // Needs-rules-publish: removing a player from a FULL lobby.
  const victim = win[0];
  if (victim) {
    const t1 = Date.now();
    await T.host.click('[data-act=roster]'); await T.host.click(`#sheet [data-act=rm-player][data-id=${victim.pid}]`);
    await waitFor(T.host, `document.querySelector('#sheet [data-act=ask-yes]')`); await T.host.click('#sheet [data-act=ask-yes]');
    await sleep(3000);
    await T.host.click('#sheet [data-act=close]', { optional: true });
    const g3 = await G(code), pl = g3.players[victim.pid];
    const rows = (await lobbyRows(T.host)).map(x => x[0]);
    log(`  · host removed ${victim.nm} (${victim.pid}) in a full lobby → database: ${pl ? JSON.stringify(pl) : 'player deleted'}; host toasts: ${T.host.toastsSince(t1).join(' / ') || 'none'}; host lobby lists ${rows.length}: ${rows.join(',')}`);
    const vs = await scr(victim);
    log(`  · removed phone now: ${brief(vs)}; toasts ${victim.toastsSince(t1).join(' / ') || 'none'}; join form offered: ${await victim.has('[data-form=join-name]')}`);
    if (pl) {
      rules(`lobby removal was rejected by the published rules and fell back to "left": ${victim.nm} vanished from the host's list (${rows.length} shown) — but the seat id ${victim.pid} stays used, so with 8 ids taken NOBODY can take the freed 8th place: removed phone and new phones get no Join form (join form on removed phone: ${await victim.has('[data-form=join-name]')}). Table is capped at 7 until the rules are published.`);
      const lee = await phone('B:Lee'); await lee.go(`${BASE}#${code}`); await waitFor(lee, `document.querySelector('[data-act=seat]')`, 15000);
      log(`  · a new phone after the removal: join form offered: ${await lee.has('[data-form=join-name]')}; reads "${(await appText(lee, 160))}"`);
    } else pass('lobby removal deleted the player (rules already published?)');
    if (rows.includes(victim.nm)) bug(`removed player ${victim.nm} is still listed in the host's lobby`);
    const st = await T.host.text('.dock .status-line');
    log(`  · host status after removal: "${st}"`);
    if (!/^7 of 7/.test(st || '')) bug(`host status after removing one of 8: "${st}" (expected 7 of 7 phones joined)`);
  }
  drainErrors('full table', { expectDenied: true });
}

// C. Same name twice
async function scenC() {
  const host = await mkHost('C', 'Ana'), code = host.code;
  await crew(host, null);
  const [b1, b2] = await Promise.all(['Ben', 'Ben'].map((n, i) => phone(`C:phone${i + 1}:${n}`)));
  await Promise.all([b1, b2].map(async p => { await openJoin(p, code); await typeName(p, 'Ben'); }));
  const t = Date.now() + 400;
  await Promise.all([b1, b2].map(p => p.eval(`new Promise(r => setTimeout(() => { document.querySelector('[data-form=join-name]').requestSubmit(); r(Date.now()); }, Math.max(0, ${t} - Date.now())))`)));
  await sleep(4000);
  const s = await Promise.all([b1, b2].map(scr)), g = await G(code);
  const bens = Object.entries(g.players).filter(([, p]) => p.name.toLowerCase() === 'ben');
  log(`  · two phones typed "Ben" at once → ${bens.length} player(s) named Ben in the game: ${bens.map(([pid, p]) => `${pid} order ${p.order}`).join(', ')}; phone 1: ${brief(s[0])}; phone 2: ${brief(s[1])}`);
  if (bens.length === 2) bug(`two phones that type the same name at the same moment both get a seat: the table has two players called "Ben" (${bens.map(x => x[0]).join(', ')}). Setup and "Add a player" refuse duplicate names ("Names must be different"), the simultaneous join does not (joinAs checks the name against this phone's copy of the game only).`);
  else if (bens.length === 1) pass(`only one "Ben" was created; the other phone: ${brief(s.find(x => !x.seat) || s[1])}`);
  await Promise.all([b1, b2].map(p => crew(p, null).catch(() => {})));
  // Both tap the same character at the same instant.
  // A third phone types "ben" (different case) after Ben exists.
  const b3 = await phone('C:phone3:ben');
  await openJoin(b3, code); await typeName(b3, 'ben'); const t3 = Date.now(); await submitJoin(b3);
  const asked = await waitFor(b3, `document.querySelector('#sheet [data-act=ask-yes]')`, 5000).then(() => true, () => false);
  const g2 = await G(code);
  if (asked) {
    const q = (await b3.text('#sheet')).replace(/\s+/g, ' ').slice(0, 150);
    pass(`typing "ben" when a Ben is seated creates no third player; it is treated as Ben rejoining and asks: "${q}"`);
    note(`a second person who really has the same name as someone at the table (any letter case) cannot join under it: they are asked "Take over this seat?" and "Take over" would throw the first Ben's phone out. They must type a different name (the screen doesn't say so).`);
    await b3.click('#sheet [data-act=close]'); await sleep(400);
    const s3 = await scr(b3);
    if (s3.seat) bug(`after cancelling, the third phone holds seat ${s3.seat}`); else pass(`cancelled: third phone stays on the picker (${brief(s3)}), name box still reads "${await b3.eval(`document.querySelector('[data-form=join-name] input')?.value`)}"`);
  } else {
    const s3 = await scr(b3);
    log(`  · third phone typed "ben": ${brief(s3)}; toasts ${b3.toastsSince(t3).join(' / ') || 'none'}; players named ben now: ${Object.values(g2.players).filter(p => p.name.toLowerCase() === 'ben').length}`);
    if (Object.values(g2.players).filter(p => p.name.toLowerCase() === 'ben').length > bens.length) bug('a case-different duplicate name ("ben") was added as another player');
  }
  // Host adds a phoneless "BEN" from the roster sheet.
  const t4 = Date.now();
  await host.click('[data-act=roster]'); await waitFor(host, `document.querySelector('#sheet [data-form=add-player] input')`);
  await host.eval(`document.querySelector('#sheet [data-form=add-player] input').focus()`); await host.insert('BEN');
  await host.eval(`document.querySelector('#sheet [data-form=add-player]').requestSubmit()`); await sleep(1200);
  const ts = host.toastsSince(t4);
  if (ts.some(x => /Names must be different/.test(x))) pass('roster sheet refuses a phoneless "BEN": "Names must be different"'); else bug(`roster sheet accepted a duplicate name "BEN" (toasts: ${ts.join(' / ') || 'none'})`);
  await host.click('#sheet [data-act=close]', { optional: true });
  // Two phones tap the same character at the same instant.
  const [x, y] = [b1, b2];
  if ((await scr(x)).seat && (await scr(y)).seat) {
    for (const p of [x, y]) { await p.click('[data-act=menu]'); await p.click('#sheet [data-act=change-crew]'); await waitFor(p, `document.querySelector('[data-act=pick-crew][data-c=parrot]:not([disabled])')`); }
    const tt = Date.now() + 300;
    await Promise.all([x, y].map(p => p.clickAt('[data-act=pick-crew][data-c=parrot]', tt)));
    await sleep(2000);
    const g3 = await G(code), parrots = Object.entries(g3.players).filter(([, p]) => p.avatar === 'parrot').map(x => x[0]);
    if (parrots.length > 1) note(`two phones tapping the same character at the same instant both keep it (${parrots.join(', ')} are both the Parrot): same colour and picture for two players. Harmless to scores; one of them can change it from the menu.`);
    else pass('same-instant pick of one character: only one phone kept it');
  }
  // Does a two-Ben table still play? One quick round.
  const ps = [host, b1, b2].filter(p => p.pid);
  if (bens.length === 2 && ps.length === 3) {
    await Promise.all(ps.map(p => p.click('[data-act=crew-done]', { optional: true })));
    await allAt(ps, 'lobby');
    await host.click('[data-act=start]'); await allAt(ps, 'bidding', 1);
    await bid(host, 1); await bid(b1, 0); await bid(b2, 0); await allAt(ps, 'playing', 1);
    await tap(host, 1); await allAt(ps, 'results', 1, 12000);
    await host.click('[data-act=score]'); await allAt(ps, 'bidding', 2);
    const st = await serverTotals(code); const tv = await G(code);
    const tot = Object.fromEntries(Object.entries(tv.players).map(([pid]) => [pid, 0]));
    log(`  · a table with two Bens plays and scores a round (server totals by name collapse: ${JSON.stringify(st)}); the bids strip and score table show two identical "Ben" columns`);
  }
  drainErrors('same name');
}

// K. Things the published (older) rules reject today
async function scenK() {
  const T = await table('K', ['Ana', 'Ben', 'Cat'], { avatars: false }), { code, host } = T, [ana, ben, cat] = T.ps;
  // K1 first dealer
  let t = Date.now();
  await host.click('[data-act=seating]'); await waitFor(host, `document.querySelector('#sheet .dealer-pick-row')`);
  await host.click(`#sheet .dealer-pick-row[data-id=${ben.pid}]`);
  await sleep(300);
  const optimistic = await host.eval(`document.querySelector('#sheet .dealer-pick-row.on')?.dataset.id`);
  await sleep(3000);
  let g = await G(code);
  const shown = await host.eval(`document.querySelector('#sheet .dealer-pick-row.on')?.dataset.id`);
  const ts = host.toastsSince(t), dealLine = await host.eval(`document.querySelector('.deal-line')?.innerText`);
  if (g.firstDealer === ben.pid) pass('changing the first dealer in the lobby was saved (rules already published?)');
  else rules(`first dealer change rejected (database still says ${g.firstDealer}). Host sees: seating sheet's dealer mark 300 ms after the tap: ${optimistic}, 3 s later: ${shown}; toast: "${ts.join(' / ') || 'NONE'}"; lobby line: "${dealLine}". ${ts.some(x => /Couldn.t save/.test(x)) ? 'The toast says "Couldn\'t save that. Check your connection." with Retry (misleading: it is not the connection, and Retry fails the same way).' : 'No toast was shown.'} App recovers: screen and database agree, nothing stuck.`);
  if (shown !== g.firstDealer) bug(`seating sheet shows ${shown} as first dealer but the database says ${g.firstDealer} after the rejected change`);
  const benLine = await ben.eval(`document.querySelector('.deal-line')?.innerText`);
  if (!benLine?.includes(g.players[g.firstDealer].name)) bug(`Ben's lobby deal line "${benLine}" disagrees with the database (${g.players[g.firstDealer].name})`);
  // K2 seat order
  t = Date.now();
  await host.click(`#sheet [data-act=seat-down][data-id=${ana.pid}]`); await sleep(2500);
  g = await G(code);
  const ord = Object.entries(g.players).map(([pid, p]) => `${p.name}:${p.order}`).join(' ');
  if (g.players[ana.pid].order === 1) pass(`moving a seat in the lobby works: ${ord}`); else rules(`moving a seat was rejected: ${ord}; toasts: ${host.toastsSince(t).join(' / ') || 'none'}`);
  const benList = (await lobbyRows(ben)).map(x => x[0]).join(',');
  log(`  · Ben's lobby order now: ${benList}; deal line: "${await ben.eval(`document.querySelector('.deal-line')?.innerText`)}"`);
  await host.click('#sheet [data-act=close]', { optional: true });
  // K3 remove Cat in the lobby
  t = Date.now();
  await host.click('[data-act=roster]'); await host.click(`#sheet [data-act=rm-player][data-id=${cat.pid}]`);
  await waitFor(host, `document.querySelector('#sheet [data-act=ask-yes]')`); await host.click('#sheet [data-act=ask-yes]');
  await sleep(3000);
  g = await G(code);
  const sheetNames = await host.eval(`[...document.querySelectorAll('#sheet .roster .nm')].map(e => e.textContent).join(',')`);
  await host.click('#sheet [data-act=close]', { optional: true });
  const rows = (await lobbyRows(host)).map(x => x.join(':')), cs = await scr(cat);
  const pl = g.players[cat.pid];
  (pl ? rules : pass)(`remove Cat in the lobby → database: ${pl ? 'kept as ' + JSON.stringify(pl) + ' (delete rejected, fallback "left")' : 'deleted'}; presence entry ${g.presence?.[cat.pid] ? 'still there' : 'gone'}; host toasts: "${host.toastsSince(t).join(' / ') || 'none'}"; roster sheet lists ${sheetNames}; host lobby: ${rows.join(', ')}; status "${await host.text('.dock .status-line')}". Cat's phone: ${brief(cs)}, toasts "${cat.toastsSince(t).join(' / ') || 'none'}"`);
  if (rows.some(x => x.startsWith('Cat:'))) bug('removed lobby player Cat is still listed on the host lobby');
  if (cs.ph !== 'seat') bug(`Cat's phone after being removed in the lobby is not on the "Who are you?" screen: ${brief(cs)} :: ${await appText(cat, 120)}`);
  else pass('removed player\'s phone drops to "Who are you?"');
  if (pl && g.presence?.[cat.pid]) note(`after the rejected delete, presence/${cat.pid} stays set for the removed player until that phone leaves (it is not shown anywhere: the player is filtered out)`);
  // Cat joins again by name
  if (await cat.has('[data-form=join-name]')) {
    await typeName(cat, 'Cat'); await submitJoin(cat);
    await seated(cat, code, 10000).then(async pid => { await crew(cat, null); pass(`Cat rejoined by typing her name: new seat ${pid} (old ${pl ? 'entry stays as a ghost' : 'deleted'})`); }, async () => bug(`Cat could not rejoin after removal: ${brief(await scr(cat))}`));
    await waitFor(host, `(document.querySelector('.dock .status-line')?.innerText || '').startsWith('3 of 3')`, 8000).then(() => pass('host lobby back to 3 of 3 phones joined'), async () => bug(`host lobby after Cat rejoined: "${await host.text('.dock .status-line')}" rows ${(await lobbyRows(host)).map(x => x.join(':')).join(', ')}`));
  } else bug('removed Cat is not offered the Join form');
  // K4 Ben removes the host, who is the first dealer; she rejoins
  t = Date.now();
  await ben.click('[data-act=roster]'); await ben.click(`#sheet [data-act=rm-player][data-id=${ana.pid}]`);
  await waitFor(ben, `document.querySelector('#sheet [data-act=ask-yes]')`); await ben.click('#sheet [data-act=ask-yes]');
  await sleep(3000); await ben.click('#sheet [data-act=close]', { optional: true });
  g = await G(code);
  const line = await ben.eval(`document.querySelector('.deal-line')?.innerText`);
  log(`  · Ben removed Ana (the first dealer): database firstDealer ${g.firstDealer}, Ana's entry ${g.players[ana.pid] ? JSON.stringify(g.players[ana.pid]) : 'deleted'}; Ben's deal line "${line}"; Ana's phone ${brief(await scr(ana))}`);
  if (/\?/.test(line || '') || !line) bug(`after removing the first dealer in the lobby the deal line reads "${line}"`);
  if (await ana.has('[data-form=join-name]')) { await typeName(ana, 'Ana'); await submitJoin(ana); await seated(ana, code, 10000).catch(() => {}); await crew(ana, null); }
  await allAt(T.ps, 'lobby').catch(async () => { bug('not every phone is back in the lobby after remove + rejoin'); await dumpAll(); });
  g = await G(code);
  const ds = (await dealers(code)).slice(0, 4).map(d => g.players[d]?.name + (g.players[d]?.left ? '(REMOVED)' : ''));
  log(`  · after remove+rejoin: players ${Object.entries(g.players).map(([pid, p]) => `${pid}=${p.name}/o${p.order}${p.left ? '/left' + p.left : ''}`).join(' ')}; dealers r1–4: ${ds.join(' → ')}`);
  if (ds.some(d => /REMOVED|undefined/.test(d))) bug(`a removed player is in the dealer rotation: ${ds.join(' → ')}`);
  // play one round with the survivors
  const tot = {};
  await ben.click('[data-act=start]'); await allAt(T.ps, 'bidding', 1);
  const n = await ben.eval(`document.querySelectorAll('#app .board .prow').length`);
  if (n !== 3) bug(`round 1 lists ${n} players, expected 3 (ghost of a removed lobby player?)`);
  await playRound(T, 1, { Ana: 1, Ben: 0, Cat: 0 }, { Ana: 1 }, tot, { scorer: ben });
  await allAt(T.ps, 'bidding', 2);
  await checkTotals(ben, tot, 'after round 1 (table that had lobby removals)');
  const cols = await ben.eval(`(() => { document.querySelector('[data-act=scores]').click(); const n = document.querySelectorAll('#sheet table.scores thead th').length - 1; document.querySelector('#sheet [data-act=close]').click(); return n; })()`);
  if (cols !== 3) bug(`score table has ${cols} player columns, expected 3`);
  drainErrors('rules-dependent lobby actions', { expectDenied: true });
}

// D. Sleep / wake and offline taps
async function scenD() {
  const T = await table('D', ['Ana', 'Ben', 'Cat', 'Dan']), { code, host } = T, [ana, ben, cat, dan] = T.ps, others = [ana, ben, dan];
  const tot = {};
  const presenceOf = async p => (await G(code)).presence?.[p.pid] || null;
  // D0: asleep in the lobby
  let mode = await offline(cat);
  log(`  · offline is simulated by: ${mode}`);
  const tGone = Date.now();
  const gone = await waitFor(host, `[...document.querySelectorAll('#app .board .prow')].some(e => e.innerText.includes('Cat') && /Not joined yet/.test(e.innerText))`, 25000).then(ms => ms, () => null);
  log(gone == null ? `  · lobby: 25 s after Cat's phone went dark the host still shows her "On a phone" (status "${await host.text('.dock .status-line')}")` : `  · lobby: host shows Cat "Not joined yet" ${gone} ms after her phone went dark (status "${await host.text('.dock .status-line')}")`);
  await sleep(Math.max(0, 20000 - (Date.now() - tGone)));
  await online(cat);
  await waitFor(host, `[...document.querySelectorAll('#app .board .prow')].some(e => e.innerText.includes('Cat') && /On a phone/.test(e.innerText)) && (document.querySelector('.dock .status-line')?.innerText || '').startsWith('4 of 4')`, 15000)
    .then(ms => pass(`lobby: Cat shows "On a phone" again and "4 of 4" ${ms} ms after her phone woke`), async () => bug(`lobby: 15 s after Cat's phone came back the host still shows: ${(await lobbyRows(host)).map(x => x.join(':')).join(', ')} / "${await host.text('.dock .status-line')}"`));
  await waitFor(cat, `!document.querySelector('.code-chip.offline')`, 10000).catch(() => bug('Cat\'s code chip still says Offline 10 s after reconnecting'));
  await start(T);
  // D1: asleep mid-bidding (her bid already in); the table reveals without her
  await bid(cat, 0); await waitFor(cat, `document.querySelector('.locked-card')`);
  await offline(cat); let t0 = Date.now();
  await bid(ana, 1); await bid(ben, 0); await bid(dan, 0);
  await allAt(others, 'playing', 1);
  const catWhile = await scr(cat);
  await sleep(Math.max(0, 20000 - (Date.now() - t0)));
  const presGone = await presenceOf(cat);
  await online(cat); t0 = Date.now();
  await at(cat, 'playing', 1, 15000).then(async ms => {
    const strip = await cat.eval(`[...document.querySelectorAll('.bid-cell')].map(e => e.querySelector('small')?.textContent + ' ' + e.querySelector('b')?.textContent).join(', ')`);
    (strip === 'Ana 1, Ben 0, Cat 0, Dan 0' ? pass : bug)(`D1 asleep through the reveal: while dark Cat's phone showed ${catWhile.ph}; ${ms} ms after waking it shows round 1 playing with bids "${strip}"`);
  }, async () => { bug(`D1: Cat's phone did not reach round 1 playing within 15 s of waking: ${brief(await scr(cat))}`); });
  await waitFor(orc, `window.__g['${code}'].presence?.['${cat.pid}']`, 10000).then(ms => pass(`D1: Cat's seat is held again in presence ${ms} ms later (was ${presGone ? 'still held' : 'cleared'} while dark)`), () => bug('D1: Cat\'s presence never came back after waking'));
  // D2: asleep mid-play; table finishes the round and scores
  await offline(cat); t0 = Date.now();
  await tap(ana, 1);
  await allAt(others, 'results', 1, 12000).catch(async () => { note('D2: results did not open by itself'); await ana.click('[data-act=to-results]'); await allAt(others, 'results', 1); });
  await waitFor(ben, `document.querySelector('.dock [data-act=score].primary')`, 20000).catch(() => {});
  await ben.click('[data-act=score]'); await sleep(200); if (await ben.has('#sheet [data-act=ask-yes]')) await ben.click('#sheet [data-act=ask-yes]');
  await allAt(others, 'bidding', 2);
  Object.assign(tot, { Ana: 20, Ben: 10, Cat: 10, Dan: 10 });
  await sleep(Math.max(0, 20000 - (Date.now() - t0)));
  await online(cat);
  await at(cat, 'bidding', 2, 15000).then(ms => pass(`D2 asleep through tricks → results → scored: ${ms} ms after waking Cat's phone is on round 2 bidding`), async () => bug(`D2: Cat's phone did not reach round 2 bidding within 15 s: ${brief(await scr(cat))}`));
  await checkTotals(cat, tot, 'on Cat\'s phone after waking (round 1)');
  if ((await scr(cat)).me !== 'Cat') bug('D2: Cat\'s phone no longer marks her own row');

  // D3: OFFLINE TAP, bidding. Round 2: the others have bid; Cat's phone is offline and she taps a bid.
  await bid(ana, 1); await bid(ben, 0); await bid(dan, 0);
  await waitFor(cat, `/3 of 4 in/.test(document.querySelector('.section-h')?.innerText || '')`, 8000).catch(() => {});
  await offline(cat); t0 = Date.now();
  await cat.click('[data-act=bid][data-n="2"]'); await sleep(1600);
  const catLocal = await scr(cat);
  log(`  · D3: Cat (offline) taps bid 2 as the last bidder. Her own phone now shows: ${brief(catLocal)}`);
  // The table gets on without her: Ana enters Cat's bid (0) for her, they play, score, and start round 3.
  await ana.click('[data-act=menu]'); await ana.click('#sheet [data-act=open-actfor]'); await ana.click(`#sheet [data-act=act-as][data-id=${cat.pid}]`);
  await waitFor(ana, `document.querySelector('.acting')`); await bid(ana, 0);
  await allAt(others, 'playing', 2); await ana.click('[data-act=stop-acting]', { optional: true });
  await tap(ana, 1); await tap(ben, 1);
  await allAt(others, 'results', 2, 12000).catch(async () => { note('D3: results did not open by itself (the dealer\'s phone decides; see D timing notes)'); await ana.click('[data-act=to-results]'); await allAt(others, 'results', 2); });
  await waitFor(dan, `document.querySelector('.dock [data-act=score].primary')`, 20000).catch(() => {});
  await dan.click('[data-act=score]'); await sleep(200); if (await dan.has('#sheet [data-act=ask-yes]')) await dan.click('#sheet [data-act=ask-yes]');
  await allAt(others, 'bidding', 3);
  // hand: Ana bid1 won1 +20; Ben bid0 won1 −20; Cat bid0 won0 +20; Dan bid0 won0 +20
  Object.assign(tot, { Ana: tot.Ana + 20, Ben: tot.Ben - 20, Cat: tot.Cat + 20, Dan: tot.Dan + 20 });
  await checkTotals(ana, tot, 'after round 2, before Cat reconnects');
  await bid(ana, 1); await waitFor(ana, `document.querySelector('.locked-card')`);
  await sleep(Math.max(0, 20000 - (Date.now() - t0)));
  const before = await G(code), tRe = Date.now();
  await online(cat);
  await sleep(6000);
  const after = await G(code), h = await hist(code, tRe - 50);
  const screens = await Promise.all(T.ps.map(async p => `${p.nm}: ${brief(await scr(p))}`));
  log(`  · D3 reconnect: phase/round before ${before.phase}:${before.round} → after ${after.phase}:${after.round}; phase changes seen: ${h.join(' → ') || 'none'}; bids/2/Cat ${before.bids[2][cat.pid]} → ${after.bids[2][cat.pid]}; round-3 bids ${JSON.stringify(after.bids?.[3] || {})}`);
  log(`    screens: ${screens.join(' || ')}`);
  let broken3 = false;
  if (after.bids[2][cat.pid] !== before.bids[2][cat.pid]) {
    const st = await serverTotals(code);
    bug(`D3 stale bid: Cat's bid tapped offline in round 2 (2) landed AFTER round 2 was scored and overwrote the bid entered for her (0): bids/2/Cat ${before.bids[2][cat.pid]} → ${after.bids[2][cat.pid]}. Round 2 is silently re-scored: totals now ${JSON.stringify(st)} (were ${JSON.stringify(tot)}).`);
    broken3 = true;
  } else pass('D3: the stale offline bid did not change round 2');
  if (after.phase !== 'bidding' || after.round !== 3) {
    bug(`D3 stale reveal: Cat's phone had flipped itself to "playing" while offline (it was the last bid on her copy); on reconnect that write landed in ROUND 3: game went ${before.phase}:${before.round} → ${after.phase}:${after.round} with only ${Object.keys(after.bids?.[3] || {}).length} of 4 round-3 bids in. Every phone now shows: ${await appText(ana, 200)}`);
    await ana.shot('D3-after-stale-reveal.png');
    await ana.click('[data-act=menu]'); const undo = await ana.text('#sheet [data-act=undo]'); await ana.click('#sheet [data-act=close]');
    log(`    way back offered in the menu: "${undo}"`);
    broken3 = true;
  } else pass('D3: phase stayed at round 3 bidding');
  if (broken3) { const fix = await fbUpdate(code, { phase: 'bidding', round: 3, [`bids/2/${cat.pid}`]: 0 }); log(`    (harness repaired the test game to carry on: ${fix})`); }
  await allAt(T.ps, 'bidding', 3).catch(() => dumpAll());

  // D4: OFFLINE TAP, tricks. Round 3: Cat deals. She is offline and taps her tricks.
  const d3 = (await dealers(code))[2];
  const X = T.ps.find(p => p.pid === d3) || cat, rest = T.ps.filter(p => p !== X);
  log(`  · D4: round 3 dealer is ${X.nm}`);
  const bids3 = { Ana: 1, Ben: 0, Cat: 1, Dan: 0 };
  for (const p of T.ps) if (!(await p.has('.locked-card'))) await bid(p, bids3[p.nm]);
  await allAt(T.ps, 'playing', 3);
  await offline(X); t0 = Date.now();
  for (let i = 0; i < 3; i++) { await X.click('[data-act=live][data-d="1"]', { optional: true }); await sleep(350); }
  await sleep(800);
  log(`  · D4: ${X.nm} (offline, dealer) taps "I won a trick" 3 times. Own phone now shows: ${brief(await scr(X))}`);
  // Table: Ana 1, Ben 2 → all three tricks counted; results; score; round 4 starts.
  const tp = rest.filter(p => p.nm !== 'Dan');
  await tap(tp[0], 1); await tap(tp[1], 2);
  const auto = await allAt(rest, 'results', 3, 12000).then(ms => ms, () => null);
  if (auto == null) {
    const pr = await presenceOf(X);
    note(`D4: with the dealer's phone offline the table sat on "Every trick is in. Moving to results…" for 12 s (dealer's presence ${pr ? 'still held: the server had not noticed the dead phone yet, and only the dealer\'s phone moves the round on' : 'cleared'}); "Not moving? Tap here" worked`);
    await rest[0].click('[data-act=to-results]'); await allAt(rest, 'results', 3);
  } else log(`  · D4: results opened by itself after ${auto} ms (another phone drove it)`);
  await waitFor(rest[0], `document.querySelector('.dock [data-act=score].primary')`, 20000).catch(() => {});
  await rest[0].click('[data-act=score]'); await sleep(200); if (await rest[0].has('#sheet [data-act=ask-yes]')) await rest[0].click('#sheet [data-act=ask-yes]');
  await allAt(rest, 'bidding', 4);
  const tricks3 = { [tp[0].nm]: 1, [tp[1].nm]: 2 };
  for (const p of T.ps) tot[p.nm] += hand('classic', 3, bids3[p.nm], tricks3[p.nm] || 0);
  await checkTotals(rest[0], tot, 'after round 3, before the dealer reconnects');
  await bid(rest[0], 0); await waitFor(rest[0], `document.querySelector('.locked-card')`);
  await sleep(Math.max(0, 20000 - (Date.now() - t0)));
  const b4 = await G(code), tRe4 = Date.now();
  await online(X);
  await sleep(6000);
  const a4 = await G(code), h4 = await hist(code, tRe4 - 50);
  const screens4 = await Promise.all(T.ps.map(async p => `${p.nm}: ${brief(await scr(p))}`));
  log(`  · D4 reconnect: ${b4.phase}:${b4.round} → ${a4.phase}:${a4.round}; phase changes seen: ${h4.join(' → ') || 'none'}; live/3 ${JSON.stringify(b4.live?.[3])} → ${JSON.stringify(a4.live?.[3])}; results/3 ${JSON.stringify(a4.results?.[3])}; history entries ${Object.keys(b4.history || {}).length} → ${Object.keys(a4.history || {}).length}`);
  log(`    screens: ${screens4.join(' || ')}`);
  const st4 = await serverTotals(code);
  if (!same(st4, tot)) bug(`D4: totals changed when the offline taps landed: ${JSON.stringify(st4)} vs ${JSON.stringify(tot)}`); else pass('D4: stale trick taps did not change any score (round 3 results were already saved)');
  if (a4.phase !== 'bidding' || a4.round !== 4) {
    const newHist = Object.entries(a4.history || {}).filter(([k]) => !(b4.history || {})[k]).map(([, v]) => JSON.stringify(v));
    bug(`D4 stale "to results": the dealer's phone had moved itself to results while offline (its own 3 taps completed the round on its copy); on reconnect that write landed in ROUND 4: game went ${b4.phase}:${b4.round} → ${a4.phase}:${a4.round} (phase jumped out of bidding with ${Object.keys(a4.bids?.[4] || {}).length} of 4 bids in). New undo step written: ${newHist.join(', ')}. Phones show: ${await appText(rest[0], 220)}`);
    await rest[0].shot('D4-after-stale-results.png');
    await rest[0].click('[data-act=menu]'); const undo = await rest[0].text('#sheet [data-act=undo]');
    log(`    menu offers: "${undo}"`);
    // What does that Undo do?
    await rest[0].click('#sheet [data-act=undo]'); await sleep(300); if (await rest[0].has('#sheet [data-act=ask-yes]')) await rest[0].click('#sheet [data-act=ask-yes]');
    await sleep(2500);
    const a5 = await G(code);
    log(`    tapping that Undo takes the game to ${a5.phase}:${a5.round}; phones: ${brief(await scr(rest[0]))}`);
    if (a5.phase === 'playing' && a5.round === 3) note('D4 recovery: the only Undo offered ("← Back to playing") throws the table back into round 3 PLAYING (a round already scored). From there: "Round over" → Score round 3 again → round 4. Scores survive, but it is three confusing steps.');
    await fbUpdate(code, { phase: 'bidding', round: 4 });
  } else pass('D4: phase stayed at round 4 bidding');
  await allAt(T.ps, 'bidding', 4, 10000).catch(() => dumpAll());
  drainErrors('sleep/wake');
}

// E. Reload storm
async function scenE() {
  const T = await table('E', ['Ana', 'Ben', 'Cat', 'Dan']), { code, host } = T, [ana, ben, cat, dan] = T.ps, tot = {};
  const storm = async (label, phase, r, extra) => {
    const t0 = Date.now();
    await Promise.all(T.ps.map(p => p.reload()));
    await sleep(500);
    const ok = await allAt(T.ps, phase, r, 20000).then(ms => ms, async e => { bug(`reload at ${label}: ${e.message}`); await dumpAll(); return null; });
    const ss = await Promise.all(T.ps.map(scr));
    const badSeat = T.ps.filter((p, i) => ss[i].seat !== p.pid || (ss[i].me !== p.nm));
    if (badSeat.length) bug(`reload at ${label}: seat lost or wrong on ${badSeat.map(p => `${p.nm} (${brief(ss[T.ps.indexOf(p)])})`).join(', ')}`);
    else if (ok != null) pass(`reload at ${label}: all 4 phones back on ${phase}${r ? ' round ' + r : ''} in ${Date.now() - t0} ms, each on its own seat`);
    if (extra) await extra();
    await waitFor(orc, `Object.keys(window.__g['${code}'].presence || {}).length === 4`, 12000).catch(async () => bug(`reload at ${label}: presence not restored for all 4 seats within 12 s: ${JSON.stringify((await G(code)).presence)}`));
    drainErrors(`reload at ${label}`);
  };
  await storm('lobby', 'lobby', 0, async () => {
    await waitFor(host, `(document.querySelector('.dock .status-line')?.innerText || '').startsWith('4 of 4')`, 12000).then(() => pass('lobby after reload: 4 of 4 phones joined'), async () => bug(`lobby after reload: "${await host.text('.dock .status-line')}"`));
  });
  await start(T);
  // bidding with two bids in
  await bid(ana, 1); await bid(ben, 0);
  await Promise.all([ana, ben].map(p => waitFor(p, `document.querySelector('.locked-card')`)));
  await storm('bidding (2 of 4 bids in)', 'bidding', 1, async () => {
    const g = await G(code);
    if (g.bids?.[1]?.[ana.pid] !== 1 || g.bids?.[1]?.[ben.pid] !== 0) bug(`bids lost by reload: ${JSON.stringify(g.bids)}`);
    const locked = await Promise.all(T.ps.map(p => p.has('.locked-card')));
    if (locked.join() !== 'true,true,false,false') bug(`after reload "Bid is in" shows on ${T.ps.filter((p, i) => locked[i]).map(p => p.nm).join(',')}, expected Ana,Ben`); else pass('bids kept: Ana and Ben still show "Bid is in", Cat and Dan the bid keys');
  });
  // during the 1 s lock
  await bid(cat, 0); await sleep(250);
  const locking = await cat.has('.locking');
  await cat.reload(); await sleep(500); await at(cat, 'bidding', 1);
  await sleep(1500);
  const gl = await G(code), catLocked = await cat.has('.locked-card');
  if (gl.bids?.[1]?.[cat.pid] != null) pass('reload during the 1 s "Locking in…": the bid had already gone in');
  else { (catLocked ? bug : note)(`reload during the 1 s "Locking in…" (bar showing: ${locking}): the bid is dropped (never sent)${catLocked ? ' BUT the phone shows "Bid is in"' : '; after the reload the phone shows the bid keys again and the table still waits for Cat: nothing wrong on screen, she taps again'}`); await bid(cat, 0); }
  await waitFor(cat, `document.querySelector('.locked-card')`, 5000).catch(() => {});
  drainErrors('reload during lock');
  // during the drumroll
  await bid(dan, 0);
  await waitFor(ana, `document.querySelector('.bids-strip.drum')`, 6000).then(() => {}, () => note('drumroll not caught on Ana before reloading'));
  await storm('the drumroll', 'playing', 1, async () => {
    const strip = await ana.eval(`[...document.querySelectorAll('.bid-cell')].map(e => e.querySelector('small')?.textContent + ' ' + e.querySelector('b')?.textContent).join(', ')`);
    (strip === 'Ana 1, Ben 0, Cat 0, Dan 0' ? pass : bug)(`after reloading in the drumroll the bids show at once: "${strip}"`);
    const dis = await Promise.all(T.ps.map(p => p.eval(`document.querySelector('[data-act=live][data-d="1"]')?.disabled`)));
    if (dis.some(Boolean)) bug(`"I won a trick" is disabled after reload on ${T.ps.filter((p, i) => dis[i]).map(p => p.nm)}`);
  });
  // playing
  await tap(ana, 1).catch(() => {});
  // round 1 has one trick: results open at once; go on to round 2 for a mid-play reload
  await allAt(T.ps, 'results', 1, 12000).catch(async () => { await ana.click('[data-act=to-results]'); await allAt(T.ps, 'results', 1); });
  // results while editing: Ana opens bonuses and adds a coloured 14
  await ana.click('[data-act=open-bonus]'); await ana.click('[data-act=draft][data-k=std14][data-d="1"]');
  await waitFor(orc, `window.__g['${code}'].results?.[1]?.['${ana.pid}']?.std14 === 1`, 6000).catch(() => bug('bonus tap never reached the database'));
  const tEdit = Date.now();
  await storm('results while Ana edits a bonus', 'results', 1, async () => {
    const g = await G(code);
    if (g.results?.[1]?.[ana.pid]?.std14 !== 1) bug(`Ana's bonus lost by the reload: ${JSON.stringify(g.results?.[1])}`); else pass('Ana\'s bonus (coloured 14) survived the reload');
    const open14 = await ana.eval(`[...document.querySelectorAll('.stepper')].some(e => /Coloured 14/.test(e.innerText) && e.querySelector('output')?.textContent === '1')`);
    if (!open14) bug('after reload Ana\'s results card does not show her coloured 14'); 
    const done = await ana.has('[data-act=bonus-done]');
    const st = await ben.text('.dock .status-line');
    log(`  · after the reload: Ana has ${done ? 'a' : 'NO'} "Done, ready to score" button; Ben's status: "${st}"`);
    await waitFor(ben, `document.querySelector('.dock [data-act=score].primary')`, 20000).then(ms => { const total = Date.now() - tEdit; (total > 16500 ? bug : pass)(`Score turned primary on Ben ${Math.round(total / 1000)} s after Ana's last bonus tap (her "still editing" mark runs out by itself after 15 s; her reloaded phone has no Done button to end it sooner)`); },
      () => bug('Score never turned primary on Ben after Ana\'s reload mid-edit'));
  });
  await ben.click('[data-act=score]'); await sleep(200); if (await ben.has('#sheet [data-act=ask-yes]')) { note(`Score asked "${await ben.text('#sheet h2')}"`); await ben.click('#sheet [data-act=ask-yes]'); }
  Object.assign(tot, { Ana: 30, Ben: 10, Cat: 10, Dan: 10 });
  await allAt(T.ps, 'bidding', 2);
  await storm('next round\'s bidding (just scored)', 'bidding', 2, async () => { await checkTotals(cat, tot, 'after round 1 + reload'); });
  // mid-play in round 2
  const b2 = { Ana: 1, Ben: 1, Cat: 0, Dan: 0 };
  await bidAll(T, 2, b2); await tap(ana, 1);
  await storm('playing (1 of 2 tricks tapped)', 'playing', 2, async () => {
    const g = await G(code); if (g.live?.[2]?.[ana.pid] !== 1) bug(`trick tap lost by reload: ${JSON.stringify(g.live?.[2])}`);
    const c = await ana.eval(myCount); (c === 1 ? pass : bug)(`Ana's trick count after reload: ${c} (expected 1)`);
  });
  await tap(ben, 1);
  await allAt(T.ps, 'results', 2, 12000).catch(async () => { note('after the mid-play reload, the last trick did not open results by itself within 12 s'); await ana.click('[data-act=to-results]'); await allAt(T.ps, 'results', 2); });
  await waitFor(dan, `document.querySelector('.dock [data-act=score].primary')`, 20000).catch(() => {});
  await dan.click('[data-act=score]'); await sleep(200); if (await dan.has('#sheet [data-act=ask-yes]')) await dan.click('#sheet [data-act=ask-yes]');
  for (const p of T.ps) tot[p.nm] += hand('classic', 2, b2[p.nm], { Ana: 1, Ben: 1 }[p.nm] || 0);
  await allAt(T.ps, 'bidding', 3);
  // final screen
  await jump(T, 10);
  const b10 = { Ana: 1, Ben: 0, Cat: 0, Dan: 0 };
  await playRound(T, 10, b10, { Ana: 10 }, tot, { scorer: cat });
  await allAt(T.ps, 'done');
  await storm('the final screen', 'done', 0, async () => {
    const podium = await ana.eval(`Object.fromEntries([...document.querySelectorAll('.podium .prow')].map(e => [e.querySelector('.nm').textContent, +e.querySelector('.total').textContent.replace('−', '-')]))`);
    (same(podium, tot) ? pass : bug)(`final podium after reload ${JSON.stringify(podium)} vs hand ${JSON.stringify(tot)}`);
  });
  // a phone that skipped the character picker, then reloads mid-game
  const T2 = await table('E2', ['Ana', 'Ben'], { avatars: false });
  await start(T2); await T2.ps[1].reload(); await sleep(2500);
  const s2 = await scr(T2.ps[1]);
  if (s2.ph === 'crew') note(`a player who tapped "Skip for now (use a flag)" is sent back to the "Pick your character" screen by every reload mid-game (the skip is only remembered in memory: S.skipPick); one more tap on Skip returns to the round. Seat ${s2.seat} is kept.`);
  else pass(`a phone that skipped the character picker reloads straight to ${s2.ph}`);
  drainErrors('reload storm');
}

// F. Two phones tap the same thing at once
async function scenF() {
  const T = await table('F', ['Ana', 'Ben', 'Cat', 'Dan']), { code } = T, [ana, ben, cat, dan] = T.ps, tot = {};
  const both = async (a, b, sel, gap = 0) => { const t = Date.now() + 300; const r = await Promise.all([a.clickAt(sel, t), b.clickAt(sel, t + gap)]); return `${a.nm} ${r[0].r}, ${b.nm} ${r[1].r}, ${Math.abs(r[0].t - r[1].t)} ms apart`; };
  const histCount = async () => Object.keys((await G(code)).history || {}).length;
  let tH = Date.now();
  log(`  · Start: ${await both(ana, ben, '[data-act=start]')}`);
  await allAt(T.ps, 'bidding', 1).then(() => pass('double Start: every phone on round 1 bidding'), e => bug('double Start: ' + e.message));
  let h = await hist(code, tH); if (h.join() !== 'bidding:1') bug(`double Start: phase sequence ${h.join(' → ')}`);
  // round 1
  const b1 = { Ana: 1, Ben: 0, Cat: 0, Dan: 0 };
  await bidAll(T, 1, b1); await tap(ana, 1);
  await allAt(T.ps, 'results', 1, 12000).catch(async () => { await ana.click('[data-act=to-results]'); await allAt(T.ps, 'results', 1); });
  await Promise.all([cat, dan].map(p => waitFor(p, `document.querySelector('.dock [data-act=score].primary')`, 20000).catch(() => {})));
  tH = Date.now(); let hc = await histCount();
  log(`  · Score round 1: ${await both(cat, dan, '[data-act=score]')}`);
  await allAt(T.ps, 'bidding', 2).then(() => {}, e => bug('double Score round 1: ' + e.message));
  await sleep(1500);
  let g = await G(code); h = await hist(code, tH);
  for (const p of T.ps) tot[p.nm] = hand('classic', 1, b1[p.nm], p.nm === 'Ana' ? 1 : 0);
  (g.round === 2 && g.phase === 'bidding' && h.join() === 'bidding:2' ? pass : bug)(`double Score round 1 → ${g.phase}:${g.round} (phase sequence ${h.join(' → ')}); undo steps added: ${await histCount() - hc}`);
  await checkTotals(ana, tot, 'after double-scored round 1');
  const twoSteps = await histCount() - hc >= 2;
  // Undo scoring, both at once (menu → Undo)
  for (const p of [ana, ben]) await p.click('[data-act=menu]');
  tH = Date.now();
  log(`  · Undo scoring: ${await both(ana, ben, '#sheet [data-act=undo]')}`);
  await allAt(T.ps, 'results', 1, 10000).then(() => pass('double Undo: every phone back on round 1 results'), async e => { bug('double Undo scoring: ' + e.message); await dumpAll(); });
  await sleep(1200);
  g = await G(code); h = await hist(code, tH);
  if (g.phase !== 'results' || g.round !== 1 || h.join() !== 'results:1') bug(`double Undo → ${g.phase}:${g.round} (${h.join(' → ')})`);
  await ana.click('[data-act=menu]'); const left = await ana.text('#sheet [data-act=undo]'); await ana.click('#sheet [data-act=close]');
  log(`  · after the undo, the menu's Undo reads: "${left}"`);
  if (twoSteps && /Undo scoring round 1/.test(left || '')) note(`two phones scoring at the same instant write TWO "Undo scoring round 1" steps; after one undo the menu still offers "${left}" while already on round 1 results. Tapping it does nothing visible (same phase) and removes the stale step. Cosmetic.`);
  // Score again, both, with a 60 ms gap
  tH = Date.now();
  log(`  · Score round 1 again (60 ms apart): ${await both(ben, cat, '[data-act=score]', 60)}`);
  await allAt(T.ps, 'bidding', 2).then(() => {}, e => bug('second double Score: ' + e.message));
  await sleep(1000); g = await G(code); h = await hist(code, tH);
  (g.round === 2 && h.join() === 'bidding:2' ? pass : bug)(`second double Score → ${g.phase}:${g.round} (${h.join(' → ')})`);
  for (const p of T.ps) if (await p.has('#sheet [data-act=ask-yes]')) { bug(`${p.nm} is left with a question sheet open after the double Score: "${await p.text('#sheet h2')}"`); await p.click('#sheet [data-act=close]'); }
  // round 2: "Round over" early by two phones, and "Not moving? Tap here"
  const b2 = { Ana: 1, Ben: 1, Cat: 0, Dan: 0 };
  await bidAll(T, 2, b2); await tap(ana, 1);
  tH = Date.now(); hc = await histCount();
  log(`  · "Round over" (1 of 2 tricks in): ${await both(ben, dan, '[data-act=to-results]')}`);
  await Promise.all([ben, dan].map(p => waitFor(p, `document.querySelector('#sheet [data-act=ask-yes]')`, 4000).catch(() => bug(`${p.nm}: "Round over" with tricks missing did not ask first`))));
  const t = Date.now() + 300; await Promise.all([ben, dan].map(p => p.clickAt('#sheet [data-act=ask-yes]', t)));
  await allAt(T.ps, 'results', 2, 10000).then(() => {}, e => bug('double Round over: ' + e.message));
  await sleep(1000); g = await G(code); h = await hist(code, tH);
  (g.phase === 'results' && g.round === 2 && h.join() === 'results:2' ? pass : bug)(`double "Round over" → ${g.phase}:${g.round} (${h.join(' → ')}); undo steps added: ${await histCount() - hc}`);
  for (const p of [ben, dan]) if (await p.has('#sheet [data-act=ask-yes]')) bug(`${p.nm} still has the "Go to results early?" sheet open`);
  const warn = await ana.text('.warnbox');
  if (!warn) bug('results with 1 of 2 tricks counted shows no "tricks add up to" warning');
  // back to playing (undo, both), then finish properly
  for (const p of [ana, cat]) await p.click('[data-act=menu]');
  log(`  · Undo "Back to playing": ${await both(ana, cat, '#sheet [data-act=undo]')}`);
  await allAt(T.ps, 'playing', 2, 10000).then(() => pass('double "← Back to playing": every phone on round 2 playing'), async e => { bug('double Back to playing: ' + e.message); await dumpAll(); });
  await sleep(800);
  g = await G(code);
  if (Object.keys(g.history || {}).length && g.phase === 'playing') {
    const last = Object.entries(g.history).sort().pop()[1];
    if (last.label === '← Back to playing') note(`after two phones tapped "Round over" together and one Undo, the menu's Undo still reads "← Back to playing" although the table is already playing (second copy of the step). Tapping it changes nothing. Cosmetic.`);
  }
  // last trick; the stuck line: two phones tap "Not moving? Tap here" the moment it shows
  await tap(ben, 1);
  const stuck = await Promise.all([cat, dan].map(p => waitFor(p, `document.querySelector('.stuck [data-act=to-results]')`, 1500).then(() => true, () => false)));
  if (stuck.every(Boolean)) log(`  · "Not moving? Tap here": ${await both(cat, dan, '.stuck [data-act=to-results]')}`); else log('  · results opened before the "Not moving?" line could be tapped');
  await allAt(T.ps, 'results', 2, 12000).then(() => pass('round 2 results on every phone'), e => bug('results round 2: ' + e.message));
  await sleep(600); g = await G(code); if (g.phase !== 'results' || g.round !== 2) bug(`after "Not moving" taps: ${g.phase}:${g.round}`);
  await Promise.all([ana, ben].map(p => waitFor(p, `document.querySelector('.dock [data-act=score].primary')`, 20000).catch(() => {})));
  tH = Date.now();
  log(`  · Score round 2: ${await both(ana, ben, '[data-act=score]')}`);
  await allAt(T.ps, 'bidding', 3).then(() => {}, e => bug('double Score round 2: ' + e.message));
  await sleep(1000); g = await G(code); h = await hist(code, tH);
  for (const p of T.ps) tot[p.nm] += hand('classic', 2, b2[p.nm], { Ana: 1, Ben: 1 }[p.nm] || 0);
  (g.round === 3 && h.join() === 'bidding:3' ? pass : bug)(`double Score round 2 → ${g.phase}:${g.round} (${h.join(' → ')})`);
  await checkTotals(dan, tot, 'after double-scored round 2');
  // ---- to the end, then Rematch ----
  let cur = T, curTot = tot;
  const finish = async (TT, tt) => { await jump(TT, 10); await playRound(TT, 10, { Ana: 1, Ben: 0, Cat: 0, Dan: 0 }, { Ana: 10 }, tt, { scorer: TT.by.Dan }); await allAt(TT.ps, 'done'); };
  const variants = [['Ana and Ben at the same instant', [ana, ben], 0], ['all four at the same instant', T.ps, 0], ['Cat, then Dan 100 ms later', [cat, dan], 100], ['Dan, then Ana 300 ms later', [dan, ana], 300], ['Ben, then Cat 1 s later', [ben, cat], 1000], ['Cat and Dan at the same instant', [cat, dan], 0]].slice(0, +(process.env.REMATCHES || 6));
  for (const [i, [label, who, gap]] of variants.entries()) {
    await finish(cur, curTot);
    if (i === 0) await checkTotals(ana, curTot, 'at the end of game 1');
    const old = cur.code, gOld = await G(old);
    const before = Object.fromEntries(cur.ps.map(p => [p.nm, gOld.players[p.pid]?.avatar]));
    const champ = Object.entries(curTot).sort((a, b) => b[1] - a[1])[0][0];
    const t2 = Date.now() + 400;
    const r = await Promise.all(who.map((p, k) => p.clickAt('[data-act=rematch]', t2 + (k ? gap : 0))));
    log(`  · Rematch ${i + 1} (${label}): ${who.map((p, k) => `${p.nm} ${r[k].r}`).join(', ')}; taps ${Math.max(...r.map(x => x.t)) - Math.min(...r.map(x => x.t))} ms apart`);
    await Promise.all(cur.ps.map(p => waitFor(p, `location.hash.slice(1) !== '${old}' && (${phaseExpr.lobby} || document.querySelector('[data-act=pick-crew]'))`, 20000).catch(() => {})));
    await sleep(1500);
    const ss = await Promise.all(cur.ps.map(scr));
    const newCodes = [...new Set(ss.map(s => s.code))];
    for (const c of newCodes) if (c && c !== old && !codes.includes(c)) { codes.push(c); appendFileSync(join(OUT, 'codes.txt'), `${CUR} ${c} (rematch)\n`); }
    const oldNext = (await G(old)).next;
    const stranded = cur.ps.filter((p, k) => ss[k].ph === 'nogame' || ss[k].ph === 'loading' || ss[k].code === old || ss[k].ph === 'seat' || ss[k].code !== oldNext);
    REMATCH.n++;
    if (newCodes.length === 1 && newCodes[0] !== old && !stranded.length) pass(`rematch ${i + 1}: all four phones are in ONE new game ${newCodes[0]}`);
    else {
      REMATCH.bad++;
      bug(`rematch ${i + 1} (${label}): the table split. Old game's "next" = ${oldNext}; phones: ${cur.ps.map((p, k) => `${p.nm}: ${brief(ss[k])}`).join(' || ')}`);
      for (const p of stranded) {
        const k = cur.ps.indexOf(p);
        log(`    stranded ${p.nm} reads: "${await appText(p, 140)}"; game ${ss[k].code} exists in the database: ${await orc.eval(`window.__st.exists('${ss[k].code}')`)}`);
        await p.shot(`F-rematch${i + 1}-stranded-${p.nm}.png`);
        // What a person would try: Back, then open the old game's link/code again.
        await p.click('[data-act=home]', { optional: true }); await sleep(300);
        await p.go(`${BASE}#${old}`);
        await waitFor(p, `location.hash.slice(1) === '${oldNext}' && (${phaseExpr.lobby} || document.querySelector('[data-act=pick-crew]'))`, 10000)
          .then(() => log(`    recovery: ${p.nm} tapped Back and reopened the old code ${old} → carried into ${oldNext}`), async () => log(`    recovery by reopening the old code FAILED for ${p.nm}: ${brief(await scr(p))}`));
        ss[k] = await scr(p);
      }
    }
    const nc = oldNext; if (!nc) break;
    await watch(nc);
    const gn = await G(nc);
    const wrongSeat = cur.ps.filter((p, k) => gn.players?.[ss[k].seat]?.name !== p.nm);
    if (wrongSeat.length) bug(`rematch ${i + 1}: wrong seat in the new game: ${wrongSeat.map(p => `${p.nm} holds ${ss[cur.ps.indexOf(p)].seat} = ${gn.players?.[ss[cur.ps.indexOf(p)].seat]?.name}`).join(', ')}`);
    else pass(`rematch ${i + 1}: every phone holds its own seat (${cur.ps.map((p, k) => `${p.nm}=${ss[k].seat}`).join(' ')})`);
    const after = Object.fromEntries(cur.ps.map((p, k) => [p.nm, gn.players?.[ss[k].seat]?.avatar]));
    const lostAv = cur.ps.filter(p => before[p.nm] !== after[p.nm] && !(before[p.nm] === 'skullking' && champ !== p.nm));
    if (lostAv.length) bug(`rematch ${i + 1}: character not carried over for ${lostAv.map(p => `${p.nm} (${before[p.nm]} → ${after[p.nm]})`).join(', ')}`); else pass(`rematch ${i + 1}: characters carried over (${JSON.stringify(after)}); champion ${gn.players?.[gn.champion]?.name} (hand: ${champ})`);
    if (gn.players?.[gn.champion]?.name !== champ) bug(`rematch ${i + 1}: champion in the new game is ${gn.players?.[gn.champion]?.name}, hand says ${champ}`);
    for (const p of cur.ps) { p.pid = (await scr(p)).seat; p.code = nc; await p.click('[data-act=crew-done]', { optional: true }); }
    await allAt(cur.ps, 'lobby', 0, 10000).catch(async e => { bug(`rematch ${i + 1}: not every phone reached the new lobby: ${e.message}`); await dumpAll(); });
    const mes = await Promise.all(cur.ps.map(scr)); const nm = cur.ps.filter((p, k) => mes[k].me !== p.nm);
    if (nm.length) bug(`rematch ${i + 1}: "you" row wrong on ${nm.map(p => p.nm)}`);
    await waitFor(cur.ps[0], `(document.querySelector('.dock .status-line')?.innerText || '').startsWith('4 of 4')`, 12000).then(() => pass(`rematch ${i + 1}: new lobby shows 4 of 4 phones joined`), async () => bug(`rematch ${i + 1}: new lobby status "${await cur.ps[0].text('.dock .status-line')}"`));
    drainErrors(`rematch ${i + 1}`);
    if (i === variants.length - 1) break;
    // next game: same people, new seat ids
    const ordered = [...cur.ps].sort((a, b) => a.pid.localeCompare(b.pid));
    cur = { code: nc, ps: cur.ps, host: ordered[0], by: cur.by }; curTot = {};
    await cur.ps[1].click('[data-act=start]'); await allAt(cur.ps, 'bidding', 1);
  }
  log(`  · rematch races: ${REMATCH.bad} of ${REMATCH.n} split the table`);
  drainErrors('simultaneous taps');
}

// G. Seat takeover, switch player, table screen
async function scenG() {
  const T = await table('G', ['Ana', 'Ben', 'Cat']), { code } = T, [ana, ben, cat] = T.ps, tot = {};
  await start(T);
  const pres = async pid => (await G(code)).presence?.[pid] || null;
  // takeover
  const dev1 = await pres(ben.pid);
  const n = await phone('G:Ben-new-phone'); n.nm = 'Ben';
  await n.go(`${BASE}#${code}`); await waitFor(n, `document.querySelector('[data-act=seat][data-id=${ben.pid}]')`);
  const lbl = await n.text(`[data-act=seat][data-id=${ben.pid}]`);
  if (!/another phone/i.test(lbl)) bug(`Ben's seat on a new phone is not marked "On another phone": "${lbl}"`);
  let t = Date.now();
  await n.click(`[data-act=seat][data-id=${ben.pid}]`);
  await waitFor(n, `document.querySelector('#sheet [data-act=ask-yes]')`, 4000).then(() => n.click('#sheet [data-act=ask-yes]'), () => bug('takeover did not ask "Take over this seat?"'));
  await at(n, 'bidding', 1, 10000).then(() => pass('new phone took over Ben\'s seat and is on round 1 bidding (his character came along, no picker)'), async () => bug(`new phone after takeover: ${brief(await scr(n))}`));
  await waitFor(ben, `document.querySelector('[data-act=seat][data-id=${ben.pid}]')`, 10000).then(ms => pass(`old phone released to "Who are you?" after ${ms} ms; toast: "${ben.toastsSince(t).join(' / ')}"`), async () => bug(`old phone kept Ben's seat after the takeover: ${brief(await scr(ben))}`));
  await sleep(1000);
  const dev2 = await pres(ben.pid);
  if (!dev2 || dev2 === dev1) bug(`presence after takeover: ${dev2} (was ${dev1})`);
  // new phone bids as Ben; then the old phone takes the seat back mid-lock? (after the bid is in)
  await bid(n, 0); await waitFor(n, `document.querySelector('.locked-card')`);
  t = Date.now();
  await ben.click(`[data-act=seat][data-id=${ben.pid}]`);
  await waitFor(ben, `document.querySelector('#sheet [data-act=ask-yes]')`, 4000).then(() => ben.click('#sheet [data-act=ask-yes]'), () => bug('taking the seat back did not ask'));
  await waitFor(ben, `document.querySelector('.locked-card')`, 10000).then(() => pass('old phone took the seat back and sees "Bid is in" (the bid made on the other phone)'), async () => bug(`old phone after taking the seat back: ${brief(await scr(ben))}`));
  await waitFor(n, `document.querySelector('[data-act=seat]')`, 10000).then(() => pass('the other phone was released in turn'), async () => bug(`second phone kept the seat: ${brief(await scr(n))}`));
  await n.close();
  // switch player on this phone
  await cat.click('[data-act=menu]'); await cat.click('#sheet [data-act=change-seat]');
  await waitFor(cat, `document.querySelector('[data-act=seat][data-id=${cat.pid}]')`);
  await waitFor(orc, `!window.__g['${code}'].presence?.['${cat.pid}']`, 8000).then(() => pass('"Switch player on this phone": seat released (presence cleared), picker shown'), () => bug('"Switch player": presence not cleared'));
  const lbl2 = await cat.text(`[data-act=seat][data-id=${cat.pid}]`);
  if (/another phone/i.test(lbl2)) bug(`after "Switch player" Cat's own name is marked "On another phone" on her phone: "${lbl2}"`);
  // she picks Ana's (taken) name by mistake → asked → cancel; then her own
  await cat.click(`[data-act=seat][data-id=${ana.pid}]`);
  await waitFor(cat, `document.querySelector('#sheet [data-act=ask-yes]')`, 4000).then(() => cat.click('#sheet [data-act=close]'), () => bug('picking a taken name after "Switch player" did not ask'));
  await cat.click(`[data-act=seat][data-id=${cat.pid}]`); await sleep(300);
  if (await cat.has('#sheet [data-act=ask-yes]')) { bug('picking her own free seat asked "Take over?"'); await cat.click('#sheet [data-act=ask-yes]'); }
  await at(cat, 'bidding', 1, 8000).then(() => pass('Cat is back on her own seat in round 1 bidding'), async () => bug(`Cat after re-picking her seat: ${brief(await scr(cat))}`));
  await waitFor(orc, `window.__g['${code}'].presence?.['${cat.pid}']`, 8000).catch(() => bug('Cat\'s presence not restored after re-picking her seat'));
  // table screen
  const tv = await phone('G:Table', { wide: true });
  await tv.go(`${BASE}#${code}`); await waitFor(tv, `document.querySelector('[data-act=seat][data-id=watch]')`);
  await tv.click('[data-act=seat][data-id=watch]');
  await waitFor(tv, `document.querySelector('.tv-grid')`, 8000).then(() => pass('table screen (1280×800) shows the big board during bidding'), async () => bug(`table screen: ${brief(await scr(tv))} :: ${await appText(tv)}`));
  const tvRows = () => tv.eval(`[...document.querySelectorAll('.tv-grid tbody tr')].map(tr => [...tr.querySelectorAll('td')].map(td => td.innerText.replace(/\\s+/g, ' ').trim()))`);
  const head = () => tv.text('.tv-head');
  log(`  · TV bidding: "${(await head())?.replace(/\s+/g, ' ')}" rows ${JSON.stringify(await tvRows())}`);
  await tv.shot('G-tv-bidding.png');
  await bid(ana, 1); await bid(cat, 0);
  const sawReveal = await waitFor(tv, `document.querySelector('.tv-reveal')`, 6000).then(() => true, () => false);
  if (!sawReveal) note('table screen: the face-down reveal cards were not seen (may have been missed between polls)');
  await allAt(T.ps, 'playing', 1);
  await waitFor(tv, `document.querySelector('.tv-grid') && /Tricks played/.test(document.querySelector('.tv-head')?.innerText || '')`, 12000).then(() => pass('table screen settles to the playing board after the reveal'), async () => bug(`table screen after reveal: ${await appText(tv)}`));
  let rows = await tvRows();
  if (rows.map(r => r[1]).join() !== '1,0,0') bug(`table screen bids column: ${JSON.stringify(rows)}`);
  await tv.shot('G-tv-playing.png');
  await tap(ana, 1);
  await allAt(T.ps, 'results', 1, 12000);
  await waitFor(tv, `/Tricks add up|still editing/.test(document.querySelector('.tv-head')?.innerText || '')`, 8000).then(() => pass(`table screen shows results: "${''}"`), async () => bug(`table screen in results: ${await appText(tv)}`));
  rows = await tvRows(); log(`  · TV results rows ${JSON.stringify(rows)}`);
  const exp1 = { Ana: 20, Ben: 10, Cat: 10 };
  const tvTot = Object.fromEntries(rows.map(r => [r[0].split(' ')[0], +r[r.length - 1].replace('−', '-')]));
  (same(tvTot, exp1) ? pass : bug)(`table screen totals during results ${JSON.stringify(tvTot)} vs hand ${JSON.stringify(exp1)}`);
  if (await tv.has('[data-act=score]')) note('table screen offers a Score button');
  await waitFor(ben, `document.querySelector('.dock [data-act=score].primary')`, 20000).catch(() => {});
  await ben.click('[data-act=score]'); await sleep(200); if (await ben.has('#sheet [data-act=ask-yes]')) await ben.click('#sheet [data-act=ask-yes]');
  await allAt(T.ps, 'bidding', 2);
  await waitFor(tv, `${roundIs(2)} && document.querySelector('.tv-grid')`, 8000).then(() => pass('table screen followed to round 2 bidding'), async () => bug(`table screen after scoring: ${brief(await scr(tv))}`));
  rows = await tvRows();
  const tvTot2 = Object.fromEntries(rows.map(r => [r[0].split(' ')[0], +r[r.length - 1].replace('−', '-')]));
  (same(tvTot2, exp1) ? pass : bug)(`table screen totals in round 2 ${JSON.stringify(tvTot2)}`);
  await tv.shot('G-tv-round2.png');
  // the table screen reloads mid-game and stays the table screen
  await tv.reload(); await sleep(600);
  await waitFor(tv, `${roundIs(2)} && document.querySelector('.tv-grid')`, 12000).then(() => pass('table screen reloads back to the big board'), async () => bug(`table screen after reload: ${brief(await scr(tv))}`));
  const g = await G(code);
  if (Object.keys(g.presence || {}).length !== 3) bug(`presence with a table screen attached: ${JSON.stringify(g.presence)} (expected the 3 seats only)`);
  await checkTotals(ana, exp1, 'after round 1 (takeover + switch-player game)');
  drainErrors('takeover / table screen');
}

// H. Rascal + every expansion: Kraken-destroyed trick and Loot
async function scenH() {
  const T = await table('H', ['Ana', 'Ben', 'Cat', 'Dan'], { scoring: 'rascal', exp: ['kraken', 'whale', 'loot'] }), { code } = T, [ana, ben, cat, dan] = T.ps, tot = { Ana: 0, Ben: 0, Cat: 0, Dan: 0 };
  const g0 = await G(code);
  (g0.scoring === 'rascal' && g0.expansions?.kraken && g0.expansions?.whale && g0.expansions?.loot ? pass : bug)(`game created with ${g0.scoring} + ${Object.keys(g0.expansions || {}).join(', ')}; lobby line "${(await ana.text('.rules-line'))?.replace(/\s+/g, ' ')}"`);
  await start(T);
  const round = async (r, plan) => {
    // plan: name → { bid, cannon, tricks, bonus }
    await allAt(T.ps, 'bidding', r);
    for (const p of T.ps) await bid(p, plan[p.nm].bid, { cannon: !!plan[p.nm].cannon });
    await allAt(T.ps, 'playing', r);
    const cannons = await ana.eval(`document.querySelectorAll('.bids-strip .bid-cell .ico').length`), want = T.ps.filter(p => plan[p.nm].cannon).length;
    if (cannons !== want) bug(`round ${r}: bids strip shows ${cannons} Cannonball mark(s), ${want} called`);
    const dealerPid = (await dealers(code))[r - 1], dealer = T.ps.find(p => p.pid === dealerPid);
    const btn = await Promise.all(T.ps.map(p => p.has('[data-act=destroy]')));
    if (T.ps.filter((p, i) => btn[i]).map(p => p.nm).join() !== dealer.nm) bug(`round ${r}: "Trick destroyed" button shows on ${T.ps.filter((p, i) => btn[i]).map(p => p.nm).join(',') || 'nobody'}, dealer is ${dealer.nm}`);
    const destroyed = plan.destroyed || 0;
    for (const p of T.ps) if (plan[p.nm].tricks) await tap(p, plan[p.nm].tricks);
    for (let i = 0; i < destroyed; i++) { await dealer.click('[data-act=destroy][data-d="1"]'); await sleep(500); }
    await allAt(T.ps, 'results', r, 12000).then(ms => pass(`round ${r}: ${destroyed ? `the dealer's (${dealer.nm}) "Trick destroyed" completed the round and ` : ''}results opened by itself`), async () => { bug(`round ${r}: results did not open by itself after ${destroyed} destroyed + the taps (table line "${await ana.text('.table-line')}")`); await ana.click('[data-act=to-results]'); await allAt(T.ps, 'results', r); });
    if (destroyed) { const w = await ana.text('.warnbox'); if (w) bug(`round ${r}: results warns "${w}" although tricks + destroyed add up`); }
    for (const p of T.ps) {
      const b = plan[p.nm].bonus; if (!b) continue;
      await p.click('[data-act=open-bonus]', { optional: true });
      for (const [k, v] of Object.entries(b)) for (let i = 0; i < v; i++) await p.click(`[data-act=draft][data-k="${k}"][data-d="1"]`);
      await waitFor(p, `document.querySelector('[data-act=bonus-done]')`, 8000).then(() => p.click('[data-act=bonus-done]'), () => bug(`round ${r}: ${p.nm} got no "Done, ready to score" after a bonus`));
    }
    const want2 = Object.fromEntries(T.ps.map(p => [p.nm, hand('rascal', r, plan[p.nm].bid, plan[p.nm].tricks || 0, plan[p.nm].bonus, !!plan[p.nm].cannon)]));
    await waitFor(ben, `document.querySelector('.dock [data-act=score].primary')`, 20000).catch(async () => bug(`round ${r}: Score never primary: "${await ben.text('.status-line')}"`));
    const num = s => +String(s).replace('−', '-').replace('+', '').trim();
    let board; for (let i = 0; i < 20; i++) { board = await ben.eval(`Object.fromEntries([...document.querySelectorAll('#app .board .prow')].map(e => [e.querySelector('.nm')?.textContent, e.querySelector('.chip')?.textContent ?? null]))`); if (T.ps.every(p => num(board[p.nm]) === want2[p.nm])) break; await sleep(200); }
    const bad = T.ps.filter(p => num(board[p.nm]) !== want2[p.nm]);
    if (bad.length) bug(`round ${r}: results board ${bad.map(p => `${p.nm} shows ${board[p.nm]} vs hand ${want2[p.nm]}`).join(', ')}`); else pass(`round ${r}: results board matches the hand scores ${JSON.stringify(want2)}`);
    await ben.click('[data-act=score]'); await sleep(200);
    if (await ben.has('#sheet [data-act=ask-yes]')) { bug(`round ${r}: Score asked "${await ben.text('#sheet h2')}"`); await ben.click('#sheet [data-act=ask-yes]'); }
    for (const p of T.ps) tot[p.nm] += want2[p.nm];
  };
  // round 1: the only trick is destroyed by the Kraken; nobody wins it.
  await round(1, { destroyed: 1, Ana: { bid: 0 }, Ben: { bid: 1, cannon: true }, Cat: { bid: 0, bonus: { loot: 1 } }, Dan: { bid: 1 } });
  await allAt(T.ps, 'bidding', 2);
  await checkTotals(ana, tot, 'after round 1 (rascal, trick destroyed, loot)');
  await jump(T, 3);
  // round 3: 3 cards, one trick destroyed → 2 awarded.
  await round(3, { destroyed: 1, Ana: { bid: 1, cannon: true, tricks: 1, bonus: { loot: 1 } }, Ben: { bid: 1 }, Cat: { bid: 0, bonus: { loot: 2 } }, Dan: { bid: 2, tricks: 1, bonus: { std14: 1 } } });
  await allAt(T.ps, 'bidding', 4);
  await checkTotals(dan, tot, 'after round 3 (rascal, Cannonball, destroyed trick, Loot, off-by-one half)');
  const st = await serverTotals(code); if (!same(st, tot)) bug(`server totals ${JSON.stringify(st)} vs hand ${JSON.stringify(tot)}`);
  drainErrors('rascal + expansions');
}

// =====================================================================================
const SC = { A: async () => { for (let i = 1; i <= REPEAT; i++) { try { await scenA(i); } catch (e) { harness(`run ${i} stopped: ${e.message}`); await dumpAll(); } drainErrors(`stampede run ${i}`); await closeAll(); } }, B: scenB, C: scenC, K: scenK, D: scenD, E: scenE, F: scenF, G: scenG, H: scenH };
const TITLES = { A: 'Stampede join', B: '9th phone on a full table', C: 'Same name twice', K: 'Lobby actions the published rules reject', D: 'Sleep/wake + offline taps', E: 'Reload storm', F: 'Two phones tap at once', G: 'Takeover, switch player, table screen', H: 'Rascal + all expansions' };
try {
  await startOracle();
  log(`Edge tests on ${BASE} · ${await orc.text('#app .muted.small:last-child') || ''} · scenarios ${ONLY.length ? ONLY.join(',') : 'all'}`);
  for (const k of Object.keys(SC)) {
    if (ONLY.length && !ONLY.includes(k)) continue;
    CUR = k; const b0 = BUGS.length, h0 = HARNESS.length;
    log(`\n=== ${k}. ${TITLES[k]} ===`);
    try { await SC[k](); } catch (e) { harness(`scenario stopped: ${e.message}`); await dumpAll(); for (const p of open) if (p !== orc) await p.shot(`${k}-stopped-${p.nm}.png`); }
    drainErrors(`${TITLES[k]} (leftovers)`);
    await closeAll();
    log(`--- ${k}: ${BUGS.length - b0} bug line(s), ${HARNESS.length - h0} harness problem(s)`);
  }
} catch (e) { log('FATAL ' + e.stack); }
log('\n== Game codes created ==\n' + (codes.join(', ') || 'none'));
log('\n== BUG lines ==\n' + (BUGS.map(b => '- ' + b).join('\n') || 'none'));
log('\n== Needs rules publish ==\n' + (RULES.map(b => '- ' + b).join('\n') || 'none'));
log('\n== Notes ==\n' + (NOTES.map(b => '- ' + b).join('\n') || 'none'));
log('\n== Harness problems ==\n' + (HARNESS.map(b => '- ' + b).join('\n') || 'none'));
writeFileSync(join(OUT, `log-${ONLY.join('') || 'all'}-${Date.now()}.txt`), LOG.join('\n'));
ws.close(); chrome.kill();
process.exit(0);
