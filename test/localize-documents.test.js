'use strict';
// Salvarea documentelor de pe gov.md pe site-ul nostru (scripts/localize-documents.js). Rulează cu: npm test
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { execFileSync } = require('child_process');
const L = require('../scripts/localize-documents.js');

const ROOT = path.resolve(__dirname, '..');
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'dgaefe-loc-'));
const PDF = Buffer.from('%PDF-1.4\n1 0 obj\n<<>>\nendobj\ntrailer\n<<>>\n%%EOF\n');
const readJson = f => JSON.parse(fs.readFileSync(f, 'utf8'));

function doc(id, title, url, extra = {}) {
  return { id, title, section: 'program', program: 'romd', group: '', kind: 'Raport', date: '', dateLabel: '', year: null, en: false, order: 1, file: null, url, description: '', createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z', ...extra };
}

// Un conținut minim: fiecare colecție goală, în afară de cele date.
function dataDir(content) {
  const dir = tmp();
  fs.mkdirSync(path.join(dir, 'content'), { recursive: true });
  const base = { settings: { seedRev: 1 }, news: [], documents: [], events: [], legal: [], programs: [], gallery: [], investments: [] };
  for (const [name, v] of Object.entries({ ...base, ...content })) fs.writeFileSync(path.join(dir, 'content', `${name}.json`), JSON.stringify(v));
  return dir;
}
const emptySeed = () => dataDir({});

test('directFile: doar legături directe către fișiere de pe gazdele indicate', () => {
  const h = ['gov.md'];
  const f = L.directFile('https://gov.md/sites/default/files/Filepdf/Informa%C8%9Bii%20Peer%20review%20RO.pdf', h);
  assert.equal(f.ext, 'pdf');
  assert.equal(f.original, 'Informații Peer review RO.pdf');
  assert.ok(L.directFile('https://www.gov.md/sites/default/files/a.DOCX', h), 'subdomeniile și literele mari se acceptă');
  assert.equal(L.directFile('https://cs.cloud.gov.md/s/s9DApsDL7naK6SG', h), null, 'o pagină de partajare nu este un fișier');
  assert.equal(L.directFile('https://gov.md/ro/node/10695', h), null);
  assert.equal(L.directFile('https://example.org/files/a.pdf', h), null, 'alte gazde nu se ating');
  assert.equal(L.directFile('https://notgov.md/a.pdf', h), null, 'numai gazda indicată sau subdomeniile ei');
  assert.equal(L.directFile('/uploads/docs/a.pdf', h), null);
  assert.equal(L.directFile(42, h), null);
});

test('storedName: stabil, fără caractere în afara celor permise în /uploads/', () => {
  const f = L.directFile('https://gov.md/sites/default/files/Newsletter%20martie%20-%20Nout%C4%83%C8%9Bi%20(002).pdf', ['gov.md']);
  const n = L.storedName(f);
  assert.match(n, /^[0-9a-f]{8}-[\w.-]+\.pdf$/);
  assert.equal(n, L.storedName({ ...f }), 'aceeași adresă dă același nume');
  assert.match(`/uploads/docs/${n}`, /^\/uploads\/docs\/[\w.-]+$/);
});

function server() {
  let flaky = 0;
  const srv = http.createServer((req, res) => {
    const p = req.url;
    if (p === '/ok.pdf' || p === '/ok2.pdf') return res.writeHead(200, { 'content-type': 'application/pdf' }).end(PDF);
    if (p === '/html.pdf') return res.writeHead(200, { 'content-type': 'text/html' }).end('<html><body>Pagina nu a fost găsită</body></html>');
    if (p === '/flaky.pdf') return flaky++ < 2 ? res.writeHead(503).end('ocupat') : res.writeHead(200).end(PDF);
    if (p === '/big.pdf') return res.writeHead(200).end(Buffer.concat([PDF, Buffer.alloc(2 * 1024 * 1024)]));
    res.writeHead(404).end('nu există');
  });
  return new Promise(r => srv.listen(0, '127.0.0.1', () => r({ srv, base: `http://127.0.0.1:${srv.address().port}`, hits: () => flaky })));
}

test('descarcă, verifică după conținut și înlocuiește legăturile; ce nu merge rămâne neschimbat', async () => {
  const { srv, base } = await server();
  try {
    const data = dataDir({
      documents: [
        doc('a1', 'Bun', `${base}/ok.pdf`),
        doc('a2', 'Același fișier, alt document', `${base}/ok.pdf`),
        doc('a3', 'Pagină în loc de PDF', `${base}/html.pdf`),
        doc('a4', 'Lipsește', `${base}/missing.pdf`),
        doc('a5', 'Răspunde la a treia încercare', `${base}/flaky.pdf`),
        doc('a6', 'Prea mare', `${base}/big.pdf`),
        doc('a7', 'Are deja fișier', `${base}/ok2.pdf`, { file: { path: '/uploads/docs/vechi.pdf', name: 'vechi.pdf', size: 1 }, url: '' }),
        doc('a8', 'Pagină externă', 'https://example.org/doc.pdf')
      ],
      news: [{ id: 'n1', title: 'Știre', linkUrl: `${base}/ok.pdf`, linkLabel: 'PDF' }],
      events: [{ id: 'e1', title: 'Eveniment', links: [{ t: 'Prezentare', u: `${base}/ok2.pdf` }, { t: 'Alta', u: 'https://example.org/x.pdf' }] }],
      settings: { seedRev: 1, quickLinks: [{ t: 'Raport', u: `${base}/ok.pdf` }, { t: 'AMP', u: 'https://amp.gov.md/portal/' }] }
    });
    const r = await L.run({ data, seed: emptySeed(), hosts: ['127.0.0.1'], maxMb: 1, retries: 3, wait: 1 });
    assert.equal(r.total, 6, 'ok, ok2, html, missing, flaky, big');
    assert.deepEqual(r.saved.map(s => s.original).sort(), ['flaky.pdf', 'ok.pdf', 'ok2.pdf']);
    assert.deepEqual(r.failed.map(f => f.url.split('/').pop()).sort(), ['big.pdf', 'html.pdf', 'missing.pdf']);

    const docs = readJson(path.join(data, 'content', 'documents.json'));
    const by = id => docs.find(d => d.id === id);
    for (const id of ['a1', 'a2', 'a5']) {
      assert.equal(by(id).url, '', `${id}: legătura se golește`);
      assert.match(by(id).file.path, /^\/uploads\/docs\/[\w.-]+\.pdf$/);
      assert.equal(by(id).file.size, PDF.length);
      assert.ok(fs.existsSync(path.join(data, by(id).file.path)), `${id}: fișierul există pe disc`);
      assert.notEqual(by(id).updatedAt, '2026-01-01T00:00:00.000Z');
    }
    assert.equal(by('a1').file.path, by('a2').file.path, 'aceeași adresă se salvează o singură dată');
    assert.equal(by('a1').file.name, 'ok.pdf');
    assert.equal(by('a3').url, `${base}/html.pdf`);
    assert.equal(by('a3').file, null);
    assert.equal(by('a4').url, `${base}/missing.pdf`);
    assert.equal(by('a6').file, null, 'peste limita de dimensiune');
    assert.deepEqual(by('a7').file, { path: '/uploads/docs/vechi.pdf', name: 'vechi.pdf', size: 1 }, 'un document cu fișier nu se atinge');
    assert.equal(by('a8').url, 'https://example.org/doc.pdf', 'alte gazde nu se ating');

    const news = readJson(path.join(data, 'content', 'news.json'));
    assert.equal(news[0].linkUrl, by('a1').file.path, 'legătura din noutate duce la fișierul nostru');
    const events = readJson(path.join(data, 'content', 'events.json'));
    assert.match(events[0].links[0].u, /^\/uploads\/docs\//);
    assert.equal(events[0].links[1].u, 'https://example.org/x.pdf');
    const settings = readJson(path.join(data, 'content', 'settings.json'));
    assert.equal(settings.quickLinks[0].u, by('a1').file.path);
    assert.equal(settings.quickLinks[1].u, 'https://amp.gov.md/portal/');
    assert.ok(r.written.includes('documents') && r.written.includes('news') && r.written.includes('events') && r.written.includes('settings'));

    // a doua rulare: ce a fost salvat nu se mai descarcă și nu se mai schimbă
    const before = fs.readdirSync(path.join(data, 'uploads', 'docs')).sort();
    const again = await L.run({ data, seed: emptySeed(), hosts: ['127.0.0.1'], maxMb: 1, retries: 1, wait: 1 });
    assert.equal(again.total, 3, 'rămân doar cele trei care nu au mers');
    assert.equal(again.saved.length, 0);
    assert.deepEqual(fs.readdirSync(path.join(data, 'uploads', 'docs')).sort(), before);
  } finally {
    srv.close();
  }
});

test('--dry-run nu scrie nimic', async () => {
  const { srv, base } = await server();
  try {
    const data = dataDir({ documents: [doc('a1', 'Bun', `${base}/ok.pdf`)] });
    const r = await L.run({ data, seed: emptySeed(), hosts: ['127.0.0.1'], dryRun: true, wait: 1 });
    assert.equal(r.saved.length, 1);
    assert.equal(readJson(path.join(data, 'content', 'documents.json'))[0].url, `${base}/ok.pdf`);
    assert.ok(!fs.existsSync(path.join(data, 'uploads')));
  } finally {
    srv.close();
  }
});

test('--local: fișierul descărcat manual (același nume) se ia din folder, fără rețea', async () => {
  const local = tmp();
  fs.writeFileSync(path.join(local, 'RAPORT_2025.PDF'), PDF);
  const data = dataDir({ documents: [doc('a1', 'Raport', 'https://gov.md/sites/default/files/users-media/media-35/Raport_2025.pdf'), doc('a2', 'Altul', 'https://gov.md/sites/default/files/Filepdf/altul.pdf')] });
  const r = await L.run({ data, seed: emptySeed(), local, wait: 1, retries: 1, download: async () => ({ error: 'răspuns 403' }) });
  assert.equal(r.saved.length, 1);
  assert.deepEqual(r.failed.map(f => f.reason), ['răspuns 403']);
  const docs = readJson(path.join(data, 'content', 'documents.json'));
  assert.equal(docs[0].url, '');
  assert.equal(docs[0].file.name, 'Raport_2025.pdf');
  assert.equal(docs[1].url, 'https://gov.md/sites/default/files/Filepdf/altul.pdf');
});

test('download: refuză fișierele peste limită și nu reîncearcă la „nu există”', async () => {
  const { srv, base } = await server();
  try {
    assert.match((await L.download(`${base}/big.pdf`, { maxBytes: 1024 * 1024, retries: 1 })).error, /prea mare/);
    const t0 = Date.now();
    assert.equal((await L.download(`${base}/missing.pdf`, { maxBytes: 1e6, retries: 3, wait: 2000 })).error, 'răspuns 404');
    assert.ok(Date.now() - t0 < 1500, 'fără pauze între încercări la 404');
    assert.ok((await L.download(`${base}/ok.pdf`, { maxBytes: 1e6 })).buf.equals(PDF));
    assert.ok((await L.download('http://127.0.0.1:1/x.pdf', { maxBytes: 1e6, retries: 1 })).error, 'serverul nu răspunde');
  } finally {
    srv.close();
  }
});

// Conținutul livrat cu site-ul: după salvare, nicio legătură directă către gov.md nu mai rămâne și pagina se construiește cu fișierele.
test('conținutul livrat: toate fișierele de pe gov.md devin fișiere ale site-ului (și pagina statică le include)', async () => {
  const data = tmp();
  const seen = [];
  const r = await L.run({ data, hosts: ['gov.md'], wait: 1, download: async url => { seen.push(url); return { buf: PDF }; } });
  assert.equal(r.failed.length, 0);
  assert.ok(r.total >= 40, `găsite ${r.total} fișiere`);
  assert.equal(new Set(seen).size, seen.length, 'fiecare adresă se descarcă o singură dată');

  const docs = readJson(path.join(data, 'content', 'documents.json'));
  const left = docs.filter(d => /gov\.md\/sites\/default\/files/.test(d.url));
  assert.deepEqual(left, [], 'niciun document nu mai trimite la gov.md/sites/default/files');
  for (const d of docs.filter(x => x.file)) assert.ok(fs.existsSync(path.join(data, d.file.path)), d.title);
  assert.ok(docs.every(d => d.file || d.url), 'fiecare document are fișier sau legătură');
  assert.ok(docs.some(d => /cs\.cloud\.gov\.md/.test(d.url)), 'pagina de partajare (nu un fișier direct) rămâne legătură');
  for (const f of ['news', 'events', 'settings']) assert.ok(!/gov\.md\/sites\/default\/files/.test(fs.readFileSync(path.join(data, 'content', `${f}.json`), 'utf8')), f);

  const out = tmp();
  execFileSync(process.execPath, [path.join(ROOT, 'scripts', 'build-static.js'), '--data', data, '--out', path.join(out, 'dist'), '--no-optimize'], { stdio: 'pipe' });
  const html = fs.readFileSync(path.join(out, 'dist', 'index.html'), 'utf8');
  assert.ok(!/gov\.md\/sites\/default\/files/.test(html), 'pagina nu trimite la fișiere de pe gov.md');
  const sample = docs.find(d => d.file);
  assert.ok(html.includes(sample.file.path.slice(1)), 'documentul trimite la fișierul de pe site');
  assert.ok(fs.existsSync(path.join(out, 'dist', sample.file.path.slice(1))), 'fișierul este în pagina construită');
  assert.ok(html.includes('uploads/docs/'), 'adresele sunt relative');
});

test('conținutul livrat: programul ESPON și buletinele noi apar și fără salvarea fișierelor', () => {
  const overlay = require('../web/assets/js/content-overlay.js');
  const seed = Object.fromEntries(overlay.NAMES.map(n => [n, readJson(path.join(ROOT, 'seed', 'content', `${n}.json`))]));
  const upgrades = readJson(path.join(ROOT, 'seed', 'upgrades.json'));
  // un site publicat înainte de această versiune (conținut salvat din versiunea 8): primește programul și buletinele, fără să piardă nimic
  const stored = JSON.parse(JSON.stringify(seed));
  stored.settings.seedRev = 8;
  stored.programs = stored.programs.filter(p => p.id !== 'espon');
  const newDocs = upgrades.find(u => u.rev === 10).add.documents;
  stored.documents = stored.documents.filter(d => !newDocs.includes(d.id));
  stored.documents[0].title = 'Titlu schimbat de administrator';
  const r = overlay.apply(stored, seed, upgrades);
  assert.ok(r.content.programs.some(p => p.id === 'espon' && p.site === 'https://www.espon.eu/'));
  assert.equal(newDocs.length, 5);
  for (const id of newDocs) assert.ok(r.content.documents.some(d => d.id === id), id);
  assert.equal(r.content.documents[0].title, 'Titlu schimbat de administrator');
  assert.equal(r.content.settings.seedRev, seed.settings.seedRev);
  const added = r.content.documents.filter(d => newDocs.includes(d.id));
  assert.ok(added.every(d => d.section === 'program' && d.group === 'buletin' && d.url.startsWith('https://gov.md/sites/default/files/') && !d.file));
  assert.deepEqual(added.map(d => d.program).sort(), ['romd', 'romd', 'romd', 'urbact', 'urbact']);
});

test('contactele programelor: se completează la cei care au deja programe salvate, fără să se piardă ce a scris omul', () => {
  const overlay = require('../web/assets/js/content-overlay.js');
  const seed = Object.fromEntries(overlay.NAMES.map(n => [n, readJson(path.join(ROOT, 'seed', 'content', `${n}.json`))]));
  const upgrades = readJson(path.join(ROOT, 'seed', 'upgrades.json'));
  for (const p of seed.programs) assert.ok(p.contacts.length >= 2 && p.contacts.every(c => /^[^\s@]+@gov\.md$/.test(c.e)), p.id);
  assert.deepEqual(seed.programs.find(p => p.id === 'espon').contacts.map(c => c.e), ['dfe@gov.md', 'alina.ciobanu@gov.md', 'alexandru.corceac@gov.md']);
  const stored = JSON.parse(JSON.stringify(seed));
  stored.settings.seedRev = 10;
  for (const p of stored.programs) delete p.contacts;
  stored.programs[1].contacts = [{ e: 'altcineva@exemplu.md', n: 'Persoana mea' }];
  stored.programs[2].contacts = []; // salvat din administrare, fără contacte: se completează o singură dată
  const r = overlay.apply(stored, seed, upgrades);
  assert.deepEqual(r.content.programs[0].contacts, seed.programs[0].contacts);
  assert.deepEqual(r.content.programs[1].contacts, [{ e: 'altcineva@exemplu.md', n: 'Persoana mea' }], 'ce a scris omul rămâne');
  assert.deepEqual(r.content.programs[2].contacts, seed.programs[2].contacts);
  assert.ok(r.changed.has('programs'));
  // aceeași versiune: nu se mai atinge nimic
  const again = overlay.apply(r.content, seed, upgrades);
  assert.equal(again.changed.size, 0);
});

test('contactele din „Cooperare externă” (AMP, Acordul cu România): se completează la cei cu setări salvate, fără să se piardă ce a scris omul', () => {
  const overlay = require('../web/assets/js/content-overlay.js');
  const seed = Object.fromEntries(overlay.NAMES.map(n => [n, readJson(path.join(ROOT, 'seed', 'content', `${n}.json`))]));
  const upgrades = readJson(path.join(ROOT, 'seed', 'upgrades.json'));
  assert.deepEqual(seed.settings.coop.ampContacts.map(c => c.e), ['dpi@gov.md', 'igor.nistor@gov.md']);
  assert.deepEqual(seed.settings.coop.acordContacts.map(c => c.e), ['dpi@gov.md', 'irina.coialnic@gov.md']);
  assert.ok(upgrades.some(u => u.rev === 12 && u.fillEmpty && u.fillEmpty.settings.includes('coop.ampContacts')));

  const base = JSON.parse(JSON.stringify(seed));
  base.settings.seedRev = 11;
  delete base.settings.coop.ampContacts;
  delete base.settings.coop.acordContacts;
  base.settings.coop.ampTitle = 'Titlu scris de administrator';
  const r = overlay.apply(base, seed, upgrades);
  assert.deepEqual(r.content.settings.coop.ampContacts, seed.settings.coop.ampContacts);
  assert.deepEqual(r.content.settings.coop.acordContacts, seed.settings.coop.acordContacts);
  assert.equal(r.content.settings.coop.ampTitle, 'Titlu scris de administrator');
  assert.equal(r.content.settings.seedRev, seed.settings.seedRev);

  // contactele scrise de om (sau golite) nu se mai schimbă la actualizarea următoare
  const mine = JSON.parse(JSON.stringify(r.content));
  mine.settings.coop.ampContacts = [{ e: 'altcineva@exemplu.md' }];
  mine.settings.seedRev = 11;
  const again = overlay.apply(mine, seed, upgrades);
  assert.deepEqual(again.content.settings.coop.ampContacts, [{ e: 'altcineva@exemplu.md' }]);
});

test('anunțurile din „Programe”: se completează la cei cu setări salvate, iar adresele duc la site-urile programelor, nu la gov.md', () => {
  const overlay = require('../web/assets/js/content-overlay.js');
  const seed = Object.fromEntries(overlay.NAMES.map(n => [n, readJson(path.join(ROOT, 'seed', 'content', `${n}.json`))]));
  const upgrades = readJson(path.join(ROOT, 'seed', 'upgrades.json'));
  assert.equal(seed.settings.coop.notices.length, 3);
  for (const n of seed.settings.coop.notices) assert.ok(n.k && n.t && n.d && !/gov\.md/.test(n.u), n.t);
  assert.deepEqual(seed.settings.coop.notices.map(n => n.d), ['2026-12-07', '2026-12-10', '2027-01-15']);
  const base = JSON.parse(JSON.stringify(seed));
  base.settings.seedRev = 12;
  delete base.settings.coop.notices;
  assert.deepEqual(overlay.apply(base, seed, upgrades).content.settings.coop.notices, seed.settings.coop.notices);
  base.settings.coop.notices = [{ t: 'Al meu' }];
  assert.deepEqual(overlay.apply(base, seed, upgrades).content.settings.coop.notices, [{ t: 'Al meu' }], 'ce a scris omul rămâne');
});

// gov.md trimite doar certificatul propriu, fără cel intermediar: aici se reproduce cu o autoritate de test (rădăcină → intermediar → server).
function certs() {
  const d = tmp();
  const ossl = (...a) => execFileSync('openssl', a, { cwd: d, stdio: 'pipe' });
  try {
    ossl('version');
  } catch (e) {
    return null;
  }
  const mk = (name, subj, signer, ext) => {
    ossl('req', '-newkey', 'rsa:2048', '-nodes', '-keyout', `${name}.key`, '-out', `${name}.csr`, '-subj', `/CN=${subj}`);
    fs.writeFileSync(path.join(d, `${name}.ext`), ext);
    ossl('x509', '-req', '-in', `${name}.csr`, '-CA', `${signer}.pem`, '-CAkey', `${signer}.key`, '-CAcreateserial', '-out', `${name}.pem`, '-days', '2', '-extfile', `${name}.ext`);
  };
  const root = (name) => ossl('req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', `${name}.key`, '-out', `${name}.pem`, '-subj', `/CN=${name}`, '-days', '2', '-addext', 'basicConstraints=critical,CA:TRUE', '-addext', 'keyUsage=keyCertSign');
  root('root');
  root('other-root');
  mk('inter', 'Test-Intermediar', 'root', 'basicConstraints=critical,CA:TRUE\nkeyUsage=keyCertSign\n');
  mk('rogue', 'Intermediar-fals', 'other-root', 'basicConstraints=critical,CA:TRUE\nkeyUsage=keyCertSign\n');
  const leaf = (name, signer, aia) => mk(name, 'localhost', signer, `subjectAltName=DNS:localhost,IP:127.0.0.1\nauthorityInfoAccess=caIssuers;URI:${aia}\n`);
  return { d, ossl, leaf, read: n => fs.readFileSync(path.join(d, n)), der: n => ossl('x509', '-in', n, '-outform', 'DER') };
}

test('certificat intermediar lipsă (ca la gov.md): se completează din „CA Issuers” și se acceptă numai dacă se verifică până la o autoritate de încredere', async t => {
  const c = certs();
  if (!c) return t.skip('openssl nu este disponibil');
  // serverul de certificate: unul bun și unul care dă un intermediar care nu a semnat certificatul serverului
  const aia = http.createServer((q, r) => r.writeHead(200).end(q.url === '/inter.der' ? c.der('inter.pem') : c.der('rogue.pem')));
  await new Promise(r => aia.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${aia.address().port}`;
  c.leaf('leaf-good', 'inter', `${base}/inter.der`);
  c.leaf('leaf-rogue', 'inter', `${base}/rogue.der`);
  c.leaf('leaf-noaia', 'inter', `${base}/nu-exista.der`);
  const serve = name => new Promise(r => {
    const s = require('https').createServer({ key: c.read(`${name}.key`), cert: c.read(`${name}.pem`) }, (q, res) => res.writeHead(200, { 'content-type': 'application/pdf' }).end(PDF));
    s.listen(0, '127.0.0.1', () => r(s));
  });
  const roots = [c.read('root.pem').toString()];
  const servers = [await serve('leaf-good'), await serve('leaf-rogue'), await serve('leaf-noaia')];
  const bad = await serve('leaf-good'); // același certificat, dar autoritatea de rădăcină nu este în lista de încredere
  try {
    const url = s => `https://localhost:${s.address().port}/ok.pdf`;
    const opts = { maxBytes: 1e6, retries: 1, wait: 1 };
    const ok = await L.download(url(servers[0]), { ...opts, roots });
    assert.ok(ok.buf && ok.buf.equals(PDF), JSON.stringify(ok.error));
    assert.match((await L.download(url(servers[1]), { ...opts, roots })).error, /UNABLE_TO_VERIFY_LEAF_SIGNATURE/, 'un intermediar care nu a semnat certificatul serverului nu se acceptă');
    assert.match((await L.download(url(servers[2]), { ...opts, roots })).error, /UNABLE_TO_VERIFY_LEAF_SIGNATURE/, 'fără adresa intermediarului, certificatul rămâne neverificat');
    // același server, fără autoritatea de rădăcină în lista de încredere: nu se acceptă nimic
    assert.match((await L.download(`https://127.0.0.1:${bad.address().port}/ok.pdf`, opts)).error, /UNABLE_TO_VERIFY|CERT|SELF_SIGNED/, 'rădăcina necunoscută nu devine de încredere');
  } finally {
    aia.close();
    [...servers, bad].forEach(s => s.close());
  }
});
