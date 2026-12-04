'use strict';
// Întreținerea: copia de siguranță a conținutului (scripts/backup-storage.js) și verificarea legăturilor (scripts/check-links.js).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { spawnSync } = require('child_process');
const B = require('../scripts/backup-storage.js');
const K = require('../scripts/check-links.js');

const ROOT = path.resolve(__dirname, '..');
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'dgaefe-mnt-'));

function dataDir(content, files = {}) {
  const dir = tmp();
  fs.mkdirSync(path.join(dir, 'content'), { recursive: true });
  const base = { settings: { seedRev: 99 }, news: [], documents: [], events: [], legal: [], programs: [], gallery: [], investments: [] };
  for (const [name, v] of Object.entries({ ...base, ...content })) fs.writeFileSync(path.join(dir, 'content', `${name}.json`), typeof v === 'string' ? v : JSON.stringify(v));
  for (const [rel, data] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), data);
  }
  return dir;
}
const emptySeed = () => dataDir({});

test('copia de siguranță: arhiva are content/ și uploads/, ca cea din panou, și se poate rula din linia de comandă', async () => {
  const dir = dataDir({ news: [{ id: 'n1', title: 'Știre' }] }, { 'uploads/img/a.jpg': 'JPEGDATA', 'uploads/docs/b.pdf': '%PDF-1.4' });
  const out = path.join(tmp(), 'sub', 'copie.zip');
  const r = await B.backup({ data: dir, out });
  assert.deepEqual(r.bad, []);
  assert.equal(r.content.files, 8);
  assert.equal(r.uploads.files, 2);
  const zip = fs.readFileSync(out);
  assert.equal(zip.subarray(0, 2).toString(), 'PK', 'este o arhivă ZIP');
  for (const n of ['content/news.json', 'content/settings.json', 'uploads/img/a.jpg', 'uploads/docs/b.pdf']) assert.ok(zip.includes(Buffer.from(n)), `${n} este în arhivă`);

  const cli = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'backup-storage.js'), '--data', dir, '--out', path.join(tmp(), 'c.zip')], { encoding: 'utf8' });
  assert.equal(cli.status, 0, cli.stdout + cli.stderr);
  assert.match(cli.stdout, /Copie salvată/);
});

test('copia de siguranță: un fișier de conținut stricat se arhivează oricum, dar rularea eșuează (ca să vină avertizarea)', async () => {
  const dir = dataDir({ news: '{ stricat' });
  const out = path.join(tmp(), 'copie.zip');
  const r = await B.backup({ data: dir, out });
  assert.equal(r.bad.length, 1);
  assert.equal(r.bad[0].file, 'content/news.json');
  assert.ok(fs.statSync(out).size > 0, 'arhiva s-a scris totuși');
  const cli = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'backup-storage.js'), '--data', dir, '--out', out], { encoding: 'utf8' });
  assert.equal(cli.status, 1);
  assert.match(cli.stdout, /::error title=Conținut stricat::content\/news\.json/);
  // un folder fără conținut nu trece drept copie bună
  const none = tmp();
  assert.ok((await B.backup({ data: none, out: path.join(tmp(), 'x.zip') })).bad.length > 0);
});

test('verificarea legăturilor: adresele externe se iau din conținut și din marcajul paginii; adresele locale se ignoră', () => {
  const content = {
    news: [{ title: 'x', linkUrl: 'https://exemplu.test/stire', body: 'text cu https://nu-este-intreg.test în mijloc' }],
    settings: { quickLinks: [{ url: 'https://gov.md/ro/node/1' }, { url: '/uploads/docs/a.pdf' }, { url: 'mailto:dpi@gov.md' }] },
    events: [{ links: [{ t: 'a', u: 'https://exemplu.test/stire' }, { t: 'b', u: 'http://localhost:3000/x' }] }],
  };
  const links = K.externalLinks(content, '<a href="https://www.google.com/maps?a=1&amp;b=2">h</a> <a href="#despre">i</a>');
  assert.deepEqual([...links.keys()].sort(), ['https://exemplu.test/stire', 'https://gov.md/ro/node/1', 'https://www.google.com/maps?a=1&b=2']);
  assert.deepEqual(links.get('https://exemplu.test/stire'), ['news[0].linkUrl', 'events[0].links[0].u'], 'se arată unde este folosită');
});

test('verificarea legăturilor: fișierele încărcate care lipsesc se găsesc (în storage sau în seed), oriunde apar în text', () => {
  const data = dataDir({}, { 'uploads/img/are.jpg': 'x' });
  const seed = dataDir({}, { 'uploads/docs/din-seed.pdf': '%PDF' });
  const content = {
    gallery: [{ src: '/uploads/img/are.jpg', thumb: '/uploads/img/lipsa-t.jpg' }],
    news: [{ body: 'Vezi <img src="/uploads/img/lipsa-2.png"> și /uploads/docs/din-seed.pdf' }],
  };
  const r = K.missingUploads(content, data, seed);
  assert.equal(r.total, 4);
  assert.deepEqual(r.missing.map(m => m.path).sort(), ['/uploads/img/lipsa-2.png', '/uploads/img/lipsa-t.jpg']);
  assert.deepEqual(r.missing.find(m => m.path === '/uploads/img/lipsa-t.jpg').where, ['gallery[0].thumb']);
});

async function withServer(handler, fn) {
  const srv = http.createServer(handler);
  await new Promise(r => srv.listen(0, '127.0.0.1', r));
  try {
    return await fn(`http://127.0.0.1:${srv.address().port}`);
  } finally {
    srv.closeAllConnections();
    srv.close();
  }
}

test('verificarea legăturilor: ok / stricată / de verificat manual', async () => {
  let flaky = 0;
  await withServer(
    (q, res) => {
      const u = q.url;
      if (u === '/ok') return res.writeHead(200, { 'content-type': 'text/html' }).end('<html>bun</html>'.repeat(50));
      if (u === '/gone') return res.writeHead(404).end('nu există');
      if (u === '/410') return res.writeHead(410).end();
      if (u === '/blocat') return res.writeHead(403).end('bot');
      if (u === '/limita') return res.writeHead(429).end();
      if (u === '/redirect') return res.writeHead(302, { location: '/ok' }).end();
      if (u === '/mereu-503') return res.writeHead(503).end();
      if (u === '/o-data-503') return ++flaky === 1 ? res.writeHead(503).end() : res.writeHead(200).end('ok');
      res.writeHead(500).end();
    },
    async base => {
      const o = { retries: 2, wait: 1, timeoutMs: 5000 };
      const st = async p => (await K.checkOne(base + p, o)).status;
      assert.equal(await st('/ok'), 'ok');
      assert.equal(await st('/redirect'), 'ok', 'redirecționarea se urmează');
      assert.equal(await st('/o-data-503'), 'ok', 'o problemă trecătoare se reîncearcă');
      assert.equal(await st('/gone'), 'broken');
      assert.equal(await st('/410'), 'broken');
      assert.equal(await st('/blocat'), 'unverifiable', '403: serverul nu răspunde programelor, nu înseamnă că legătura e stricată');
      assert.equal(await st('/limita'), 'unverifiable');
      assert.equal(await st('/mereu-503'), 'unverifiable');
      const gone = await K.checkOne(base + '/gone', o);
      assert.match(gone.detail, /404/);
    }
  );
  // un port pe care nu ascultă nimeni: conexiunea este refuzată
  const closed = http.createServer();
  await new Promise(r => closed.listen(0, '127.0.0.1', r));
  const port = closed.address().port;
  await new Promise(r => closed.close(r));
  assert.equal((await K.checkOne(`http://127.0.0.1:${port}/x`, { retries: 0, timeoutMs: 3000 })).status, 'broken');
});

test('verificarea legăturilor: raportul se oprește (cod 1) doar la fișiere lipsă sau legături stricate, nu la cele de verificat manual', async () => {
  const links = {
    'https://exemplu.test/bun': 'ok',
    'https://exemplu.test/blocat': 'unverifiable',
  };
  const mk = extra => dataDir({ news: [{ title: 'a', linkUrl: 'https://exemplu.test/bun' }, { title: 'b', linkUrl: 'https://exemplu.test/blocat' }, ...extra] });
  const check = async url => (url.includes('dispărut') ? { url, status: 'broken', detail: 'răspuns 404' } : { url, status: links[url] || 'ok', detail: links[url] || '200' }); // legăturile din marcajul paginii se consideră bune
  const common = { seed: emptySeed(), check, external: true, concurrency: 2 };

  const good = await K.run({ ...common, data: mk([]) });
  assert.equal(good.failed, false);
  assert.ok(good.external.ok.some(r => r.url === 'https://exemplu.test/bun'));
  assert.equal(good.external.broken.length, 0);
  assert.equal(good.external.unverifiable.length, 1);
  assert.match(K.summary(good), /⚠️ de verificat manual: 1/);

  const brokenLink = await K.run({ ...common, data: mk([{ title: 'c', linkUrl: 'https://exemplu.test/dispărut' }]) });
  assert.equal(brokenLink.failed, true);
  assert.equal(brokenLink.external.broken.length, 1);
  assert.match(K.summary(brokenLink), /❌ https:\/\/exemplu\.test\/dispărut — răspuns 404 \(folosită la: news\[2\]\.linkUrl\)/);

  const missingFile = await K.run({ ...common, data: mk([{ title: 'd', body: '/uploads/img/lipsa.jpg' }]), external: false });
  assert.equal(missingFile.failed, true);
  assert.match(K.summary(missingFile), /lipsește `\/uploads\/img\/lipsa\.jpg`/);
});

test('verificarea legăturilor: conținutul livrat nu trimite la fișiere care lipsesc', async () => {
  const r = await K.run({ external: false });
  assert.deepEqual(r.internal.missing, [], 'fișiere lipsă: ' + JSON.stringify(r.internal.missing));
  assert.ok(r.internal.total > 0);
});

test('fluxurile GitHub de întreținere: lunare + pornire manuală, cu drepturi minime', () => {
  const read = n => fs.readFileSync(path.join(ROOT, '.github', 'workflows', n), 'utf8');
  const backup = read('copie-de-siguranta.yml');
  const links = read('verificare-legaturi.yml');
  for (const [name, y] of [['copie', backup], ['legături', links]]) {
    assert.match(y, /schedule:\s*\n\s*- cron: '[^']+'/, `${name}: rulare programată`);
    assert.match(y, /workflow_dispatch:/, `${name}: pornire manuală`);
    assert.match(y, /permissions:\s*\n\s*contents: read/, `${name}: numai citire`);
    assert.doesNotMatch(y, /contents: write/, `${name}: nu scrie în depozit`);
  }
  assert.match(backup, /node scripts\/backup-storage\.js/);
  assert.match(backup, /actions\/upload-artifact@v\d+/);
  assert.match(backup, /retention-days: 90/);
  assert.match(links, /node scripts\/check-links\.js/);
});
