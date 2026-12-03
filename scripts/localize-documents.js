#!/usr/bin/env node
'use strict';
// Salvează pe site-ul nostru documentele care sunt încă simple legături către gov.md, ca să rămână disponibile
// și dacă fișierele dispar de pe site-ul sursă.
//   node scripts/localize-documents.js [--data <folder>] [--seed <folder>] [--host gov.md] [--local <folder>]
//                                      [--dry-run] [--max-mb 50] [--retries 3]
// Ce face:
//   1. Citește conținutul (storage/ completat din seed/, la fel ca serverul și ca versiunea statică).
//   2. Caută legăturile directe către fișiere (PDF, Word, Excel etc.) de pe gov.md: din documente, noutăți, evenimente și „Acces rapid”.
//   3. Descarcă fiecare fișier o singură dată, îl verifică după conținut (un PDF trebuie să fie PDF, nu o pagină de eroare)
//      și îl salvează în storage/uploads/docs/.
//   4. La documente, pune fișierul salvat în locul legăturii (câmpul „file”, iar „url” rămâne gol); în rest, înlocuiește legătura
//      cu adresa fișierului de pe site-ul nostru. Un fișier care nu poate fi descărcat rămâne neschimbat, cu legătura veche.
// Cu --local <folder>, un fișier cu același nume ca în adresă (de exemplu Raport_2025.pdf) se ia din acel folder, fără descărcare:
// pentru cazul în care gov.md nu răspunde serverelor GitHub și fișierele se descarcă manual.
// Se poate rula de oricâte ori: ce a fost deja salvat nu se mai atinge.
// Cod de ieșire: 1 dacă erau fișiere de salvat și niciunul nu a putut fi salvat; altfel 0.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const cfg = require('../lib/config');
const overlay = require('../web/assets/js/content-overlay.js');
const { sniff, slug, DOC_EXT } = require('../web/assets/js/admin-schemas.js');

const UA = 'Mozilla/5.0 (compatible; DGAEFE-site/1.0; +https://github.com/igornistor2013-wq/DGCAEFE)';

// Dacă adresa este o legătură directă către un fișier de pe una dintre gazdele indicate: { url, ext, original }, altfel null.
function directFile(value, hosts) {
  if (typeof value !== 'string' || !/^https?:\/\//i.test(value)) return null;
  let u;
  try {
    u = new URL(value);
  } catch (e) {
    return null;
  }
  const host = u.hostname.toLowerCase();
  if (!hosts.some(h => host === h || host.endsWith('.' + h))) return null;
  let last = u.pathname.split('/').pop() || '';
  try {
    last = decodeURIComponent(last);
  } catch (e) {
    /* rămâne numele așa cum este */
  }
  const ext = path.extname(last).slice(1).toLowerCase();
  if (!DOC_EXT.includes(ext)) return null;
  return { url: value, ext, original: last.trim() || `fisier.${ext}` };
}

// Toate legăturile directe din conținut (oriunde apar ca text întreg), fiecare o singură dată.
function collect(content, hosts) {
  const found = new Map();
  const walk = v => {
    if (typeof v === 'string') {
      const f = directFile(v, hosts);
      if (f && !found.has(f.url)) found.set(f.url, f);
    } else if (Array.isArray(v)) v.forEach(walk);
    else if (v && typeof v === 'object') Object.values(v).forEach(walk);
  };
  for (const name of overlay.NAMES) walk(content[name]);
  return found;
}

// Numele fișierului salvat: stabil (același pentru aceeași adresă), doar caractere permise în adresele din /uploads/.
function storedName(f) {
  return `${crypto.createHash('sha1').update(f.url).digest('hex').slice(0, 8)}-${slug(f.original)}.${f.ext}`;
}

const sleep = ms => new Promise(r => setTimeout(r, ms));

// Descarcă o adresă: { buf } sau { error }. Reîncearcă la erori de rețea și de server, nu și la „nu există” / „interzis”.
async function download(url, { maxBytes, retries = 3, timeoutMs = 90000, wait = 1500, fetchFn = fetch } = {}) {
  let last = 'eroare necunoscută';
  for (let attempt = 1; attempt <= retries; attempt++) {
    try {
      const res = await fetchFn(url, { redirect: 'follow', signal: AbortSignal.timeout(timeoutMs), headers: { 'user-agent': UA, accept: 'application/pdf,application/octet-stream,*/*;q=0.8', 'accept-language': 'ro,en;q=0.7' } });
      if (!res.ok) {
        last = `răspuns ${res.status}`;
        if (res.status !== 429 && res.status < 500) return { error: last };
      } else {
        const declared = Number(res.headers.get('content-length'));
        if (declared > maxBytes) return { error: `fișierul este prea mare (${(declared / 1048576).toFixed(1)} MB)` };
        const chunks = [];
        let size = 0;
        for await (const c of res.body) {
          size += c.length;
          if (size > maxBytes) return { error: 'fișierul este prea mare' };
          chunks.push(Buffer.from(c));
        }
        return { buf: Buffer.concat(chunks) };
      }
    } catch (e) {
      last = (e && e.cause && e.cause.code) || (e && e.name === 'TimeoutError' ? 'timp depășit' : e && e.message) || last;
    }
    if (attempt < retries) await sleep(wait * attempt);
  }
  return { error: last };
}

// Fișierul din folderul --local cu același nume ca în adresă (fără deosebire între litere mari și mici).
function localFile(dir, f) {
  if (!dir || !fs.existsSync(dir)) return null;
  const want = f.original.toLowerCase();
  const hit = fs.readdirSync(dir).find(n => n.toLowerCase() === want);
  return hit ? path.join(dir, hit) : null;
}

// Înlocuiește legăturile salvate: la documente `url` devine `file`, în rest textul întreg al legăturii devine adresa locală.
function rewrite(content, saved, now) {
  const touched = new Set();
  const swap = v => {
    if (typeof v === 'string') return saved.has(v) ? saved.get(v).path : v;
    if (Array.isArray(v)) return v.map(swap);
    if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, swap(x)]));
    return v;
  };
  for (const name of overlay.NAMES) {
    const before = JSON.stringify(content[name]);
    if (name === 'documents' && Array.isArray(content.documents)) {
      content.documents = content.documents.map(d => {
        const s = !d.file && saved.get(d.url);
        if (!s) return swap(d);
        return { ...swap({ ...d, url: '' }), file: { path: s.path, name: s.original, size: s.size }, updatedAt: now };
      });
    } else if (content[name] !== undefined) content[name] = swap(content[name]);
    if (JSON.stringify(content[name]) !== before) touched.add(name);
  }
  return touched;
}

async function run(opts) {
  const dataDir = path.resolve(opts.data || cfg.DATA_DIR);
  const seedDir = path.resolve(opts.seed || cfg.SEED_DIR);
  const hosts = (opts.hosts && opts.hosts.length ? opts.hosts : ['gov.md']).map(h => h.toLowerCase());
  const maxBytes = (opts.maxMb || cfg.MAX_DOC_MB) * 1024 * 1024;
  const log = opts.log || (() => {});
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
  const { content, changed } = overlay.apply(stored, seed, upgrades);

  const files = collect(content, hosts);
  const upDir = path.join(dataDir, 'uploads', 'docs');
  const saved = new Map();
  const failed = [];
  const queue = [...files.values()];
  const work = async () => {
    for (let f = queue.shift(); f; f = queue.shift()) {
      const name = storedName(f);
      const target = path.join(upDir, name);
      let buf;
      const local = localFile(opts.local, f);
      if (local) buf = fs.readFileSync(local);
      else if (fs.existsSync(target)) buf = fs.readFileSync(target); // salvat la o rulare anterioară, dar legătura nu fusese încă înlocuită
      else {
        const r = await (opts.download || download)(f.url, { maxBytes, retries: opts.retries || 3, wait: opts.wait });
        if (r.error) {
          failed.push({ url: f.url, reason: r.error });
          log(`✗ ${f.original}: ${r.error}`);
          continue;
        }
        buf = r.buf;
      }
      if (buf.length > maxBytes) failed.push({ url: f.url, reason: 'fișierul este prea mare' });
      else if (!sniff(f.ext, buf)) {
        failed.push({ url: f.url, reason: `nu este un fișier .${f.ext} valid (poate gov.md a răspuns cu o pagină, nu cu fișierul)` });
        log(`✗ ${f.original}: conținut neașteptat`);
      } else {
        if (!opts.dryRun) {
          fs.mkdirSync(upDir, { recursive: true });
          if (!fs.existsSync(target)) fs.writeFileSync(target, buf);
        }
        saved.set(f.url, { path: `/uploads/docs/${name}`, original: f.original, size: buf.length });
        log(`✓ ${f.original} (${(buf.length / 1024).toFixed(0)} KB)`);
      }
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(opts.concurrency || 3, files.size)) }, work));

  const touched = rewrite(content, saved, new Date().toISOString());
  const toWrite = new Set([...changed, ...touched]);
  if (!opts.dryRun && toWrite.size) {
    fs.mkdirSync(path.join(dataDir, 'content'), { recursive: true });
    for (const name of toWrite) {
      const file = path.join(dataDir, 'content', `${name}.json`);
      const tmp = `${file}.${process.pid}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(content[name], null, 2) + '\n');
      fs.renameSync(tmp, file);
    }
  }
  return { total: files.size, saved: [...saved.entries()].map(([url, s]) => ({ url, ...s })), failed, written: [...toWrite] };
}

function arg(name, all) {
  const out = [];
  process.argv.forEach((a, i) => { if (a === `--${name}` && process.argv[i + 1] !== undefined) out.push(process.argv[i + 1]); });
  return all ? out : out[0];
}

async function main() {
  const r = await run({
    data: arg('data'),
    seed: arg('seed'),
    hosts: arg('host', true),
    local: arg('local') && path.resolve(arg('local')),
    dryRun: process.argv.includes('--dry-run'),
    maxMb: arg('max-mb') ? Number(arg('max-mb')) : undefined,
    retries: arg('retries') ? Number(arg('retries')) : undefined,
    log: m => console.log(m)
  });
  const lines = [
    `Fișiere găsite pe gov.md: ${r.total}`,
    `Salvate pe site-ul nostru: ${r.saved.length}`,
    `Nu au putut fi salvate: ${r.failed.length}`
  ];
  if (r.failed.length) lines.push('', 'Rămase cu legătura veche:', ...r.failed.map(f => `- ${f.url} (${f.reason})`));
  console.log('\n' + lines.join('\n'));
  if (process.env.GITHUB_STEP_SUMMARY) {
    fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, `### Documente de pe gov.md\n\n${lines.map(l => (l ? l : '')).join('\n\n')}\n`);
  }
  for (const f of r.failed) if (process.env.GITHUB_ACTIONS) console.log(`::warning::Nu am putut salva ${f.url}: ${f.reason}`);
  process.exit(r.total && !r.saved.length ? 1 : 0);
}

module.exports = { directFile, collect, storedName, download, rewrite, run };

if (require.main === module) {
  main().catch(e => {
    console.error(e && e.stack ? e.stack : e);
    process.exit(1);
  });
}
