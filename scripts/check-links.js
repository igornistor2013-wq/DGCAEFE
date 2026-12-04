#!/usr/bin/env node
'use strict';
// Verifică legăturile paginii: (1) fișierele de pe site (fotografii, documente) la care trimite conținutul există,
// (2) legăturile către alte site-uri mai răspund.
//   node scripts/check-links.js [--data storage] [--seed seed] [--no-external] [--no-internal]
//                               [--concurrency 6] [--timeout 20000] [--retries 2] [--json raport.json]
// Rezultatul fiecărei legături externe:
//   ok            — răspunde (2xx);
//   stricată      — „nu există” (404, 410), domeniul nu mai există, serverul refuză conexiunea sau certificatul este nevalid;
//   neverificabilă — serverul nu a vrut să răspundă unui program (401, 403, 429...), a avut o problemă trecătoare (5xx, timp depășit)
//                    sau a redirecționat prea mult. Acestea NU strică rularea: se verifică manual, din browser.
// Cod de ieșire: 1 dacă există fișiere lipsă pe site sau legături stricate; altfel 0 (neverificabilele nu contează).
const fs = require('fs');
const path = require('path');
const cfg = require('../lib/config');
const overlay = require('../web/assets/js/content-overlay.js');
const { request } = require('./localize-documents.js');

const UPLOAD_RE = /\/uploads\/(?:img|docs)\/[\w.-]+/g; // la fel ca în lib/static-site.js
const SKIP_HOSTS = ['localhost', '127.0.0.1', 'example.com', 'example.org', 'example.md', 'www.w3.org'];
const BROKEN_CODES = ['ENOTFOUND', 'ECONNREFUSED', 'CERT_HAS_EXPIRED', 'DEPTH_ZERO_SELF_SIGNED_CERT', 'SELF_SIGNED_CERT_IN_CHAIN', 'ERR_TLS_CERT_ALTNAME_INVALID', 'CERT_NOT_YET_VALID'];

function loadContent(dataDir, seedDir) {
  const read = (base, name) => {
    const f = path.join(base, 'content', `${name}.json`);
    return fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, 'utf8')) : undefined;
  };
  const stored = {};
  const seed = {};
  for (const name of overlay.NAMES) {
    stored[name] = read(dataDir, name);
    seed[name] = read(seedDir, name);
  }
  const upFile = path.join(seedDir, 'upgrades.json');
  const upgrades = fs.existsSync(upFile) ? JSON.parse(fs.readFileSync(upFile, 'utf8')) : [];
  return overlay.apply(stored, seed, upgrades).content;
}

// Toate textele din conținut, cu locul în care apar: [{ value, where }].
function strings(content) {
  const out = [];
  const walk = (v, where) => {
    if (typeof v === 'string') out.push({ value: v, where });
    else if (Array.isArray(v)) v.forEach((x, i) => walk(x, `${where}[${i}]`));
    else if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) walk(x, where ? `${where}.${k}` : k);
  };
  walk(content, '');
  return out;
}

// Legăturile externe (adresa este întregul text) din conținut și din marcajul paginii: Map adresă -> [locuri].
function externalLinks(content, indexHtml) {
  const found = new Map();
  const add = (url, where) => {
    let u;
    try {
      u = new URL(url);
    } catch (e) {
      return;
    }
    if (!/^https?:$/.test(u.protocol) || SKIP_HOSTS.includes(u.hostname.toLowerCase())) return;
    if (!found.has(url)) found.set(url, []);
    const w = found.get(url);
    if (w.length < 3 && !w.includes(where)) w.push(where);
  };
  for (const s of strings(content)) if (/^https?:\/\/\S+$/i.test(s.value)) add(s.value, s.where);
  if (indexHtml) for (const m of indexHtml.matchAll(/href="(https?:\/\/[^"\s]+)"/g)) add(m[1].replace(/&amp;/g, '&'), 'index.html');
  return found;
}

// Fișierele încărcate la care trimite conținutul: Map cale -> [locuri]; apoi cele care lipsesc.
function missingUploads(content, dataDir, seedDir) {
  const refs = new Map();
  for (const s of strings(content)) {
    for (const m of s.value.matchAll(UPLOAD_RE)) {
      if (!refs.has(m[0])) refs.set(m[0], []);
      const w = refs.get(m[0]);
      if (w.length < 3 && !w.includes(s.where)) w.push(s.where);
    }
  }
  const missing = [];
  for (const [p, where] of refs) {
    const rel = p.replace(/^\/uploads\//, '');
    const exists = [dataDir, seedDir].some(d => d && fs.existsSync(path.join(d, 'uploads', rel)));
    if (!exists) missing.push({ path: p, where });
  }
  return { total: refs.size, missing };
}

// Verifică o adresă: { url, status: 'ok'|'broken'|'unverifiable', detail }.
async function checkOne(url, { retries = 2, timeoutMs = 20000, wait = 1500, fetchFn = fetch, roots = [] } = {}) {
  let detail = '';
  for (let attempt = 1; attempt <= retries + 1; attempt++) {
    try {
      const r = await request(url, { maxBytes: 1, timeoutMs, fetchFn, roots });
      if (r.fatal) return { url, status: 'broken', detail: `certificat nevalid: ${r.error}` };
      const code = r.status;
      if (code >= 200 && code < 300) return { url, status: 'ok', detail: String(code) };
      if (code === 404 || code === 410) return { url, status: 'broken', detail: `răspuns ${code} (pagina nu mai există)` };
      if (code >= 300 && code < 400) return { url, status: 'unverifiable', detail: `prea multe redirecționări (${code})` };
      detail = `răspuns ${code}`;
      if (code < 500 && code !== 429) return { url, status: 'unverifiable', detail: `${detail} (serverul nu răspunde programelor; verificați din browser)` };
    } catch (e) {
      const code = (e && e.code) || (e && e.cause && e.cause.code) || '';
      if (BROKEN_CODES.includes(code)) return { url, status: 'broken', detail: code };
      detail = code || (e && e.name === 'TimeoutError' ? 'timp depășit' : (e && e.message) || 'eroare de rețea');
    }
    if (attempt <= retries) await new Promise(r => setTimeout(r, wait * attempt));
  }
  return { url, status: 'unverifiable', detail: `${detail} (problemă trecătoare sau blocare; verificați din browser)` };
}

async function pool(items, n, fn) {
  const out = new Array(items.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.max(1, Math.min(n, items.length)) }, async () => {
      for (let i = next++; i < items.length; i = next++) out[i] = await fn(items[i]);
    })
  );
  return out;
}

async function run(opts = {}) {
  const dataDir = path.resolve(opts.data || cfg.DATA_DIR);
  const seedDir = path.resolve(opts.seed || cfg.SEED_DIR);
  const content = loadContent(dataDir, seedDir);
  const report = { internal: null, external: null };
  if (opts.internal !== false) report.internal = missingUploads(content, dataDir, seedDir);
  if (opts.external !== false) {
    const indexFile = path.join(cfg.WEB_DIR, 'index.html');
    const links = externalLinks(content, fs.existsSync(indexFile) ? fs.readFileSync(indexFile, 'utf8') : '');
    const results = await pool([...links.keys()], opts.concurrency || 6, url =>
      (opts.check || checkOne)(url, { retries: opts.retries, timeoutMs: opts.timeoutMs, wait: opts.wait, fetchFn: opts.fetchFn, roots: opts.roots })
    );
    for (const r of results) r.where = links.get(r.url);
    report.external = { total: results.length, ok: results.filter(r => r.status === 'ok'), broken: results.filter(r => r.status === 'broken'), unverifiable: results.filter(r => r.status === 'unverifiable') };
  }
  report.failed = !!((report.internal && report.internal.missing.length) || (report.external && report.external.broken.length));
  return report;
}

function summary(r) {
  const md = ['## Verificarea legăturilor', ''];
  if (r.internal) {
    md.push(`### Fișiere de pe site (${r.internal.total} verificate)`, '');
    if (!r.internal.missing.length) md.push('Toate fișierele la care trimite conținutul există.', '');
    for (const m of r.internal.missing) md.push(`- ❌ lipsește \`${m.path}\` (folosit la: ${m.where.join(', ')})`);
    if (r.internal.missing.length) md.push('');
  }
  if (r.external) {
    const e = r.external;
    md.push(`### Legături către alte site-uri (${e.total} verificate)`, '', `✅ funcționează: ${e.ok.length} · ❌ stricate: ${e.broken.length} · ⚠️ de verificat manual: ${e.unverifiable.length}`, '');
    for (const b of e.broken) md.push(`- ❌ ${b.url} — ${b.detail} (folosită la: ${b.where.join(', ')})`);
    if (e.broken.length) md.push('');
    if (e.unverifiable.length) {
      md.push('Serverele de mai jos nu au răspuns unui program; deschideți-le din browser. Dacă se deschid, nu este nicio problemă.', '');
      for (const b of e.unverifiable) md.push(`- ⚠️ ${b.url} — ${b.detail}`);
      md.push('');
    }
  }
  return md.join('\n');
}

function args(argv) {
  const o = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--data') o.data = argv[++i];
    else if (a === '--seed') o.seed = argv[++i];
    else if (a === '--no-external') o.external = false;
    else if (a === '--no-internal') o.internal = false;
    else if (a === '--concurrency') o.concurrency = Number(argv[++i]);
    else if (a === '--timeout') o.timeoutMs = Number(argv[++i]);
    else if (a === '--retries') o.retries = Number(argv[++i]);
    else if (a === '--json') o.json = argv[++i];
    else throw new Error(`Opțiune necunoscută: ${a}`);
  }
  return o;
}

if (require.main === module) {
  const opts = args(process.argv.slice(2));
  run(opts)
    .then(r => {
      const text = summary(r);
      console.log(text);
      if (opts.json) fs.writeFileSync(opts.json, JSON.stringify(r, null, 1));
      if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, text + '\n');
      if (r.internal) for (const m of r.internal.missing) console.log(`::error title=Fișier lipsă::${m.path} (${m.where.join(', ')})`);
      if (r.external) for (const b of r.external.broken) console.log(`::error title=Legătură stricată::${b.url} — ${b.detail}`);
      if (r.failed) process.exitCode = 1;
    })
    .catch(e => {
      console.error(e.message);
      process.exitCode = 1;
    });
}

module.exports = { externalLinks, missingUploads, checkOne, run, summary, strings };
