#!/usr/bin/env node
'use strict';
// Copie de siguranță a conținutului paginii într-o arhivă ZIP, la fel cu cea din panou („Publicare și copii”):
// folderele content/ (textele) și uploads/ (fotografiile și documentele).
//   node scripts/backup-storage.js [--data storage] [--out copie-storage.zip]
// Înainte de arhivare verifică dacă fișierele de conținut sunt JSON valide. Arhiva se scrie oricum (o copie stricată
// este mai bună decât niciuna), dar dacă a fost găsit un fișier stricat, codul de ieșire este 1, ca rularea să apară
// ca eșuată în GitHub și să vină un e-mail de avertizare.
// Restaurare: dezarhivați copia în folderul storage/ (peste cel existent) și faceți Commit + Push.
const fs = require('fs');
const path = require('path');
const cfg = require('../lib/config');

// Fișierele JSON care nu se pot citi: [{ file, error }].
function invalidContent(dataDir) {
  const dir = path.join(dataDir, 'content');
  const bad = [];
  if (!fs.existsSync(dir)) return [{ file: 'content', error: 'folderul lipsește' }];
  for (const name of fs.readdirSync(dir).filter(n => n.endsWith('.json')).sort()) {
    try {
      JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8'));
    } catch (e) {
      bad.push({ file: `content/${name}`, error: e.message });
    }
  }
  return bad;
}

// Numără fișierele dintr-un folder, recursiv: { files, bytes }.
function tally(dir) {
  let files = 0;
  let bytes = 0;
  if (!fs.existsSync(dir)) return { files, bytes };
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) {
      const t = tally(p);
      files += t.files;
      bytes += t.bytes;
    } else if (e.isFile()) {
      files++;
      bytes += fs.statSync(p).size;
    }
  }
  return { files, bytes };
}

async function backup({ data, out }) {
  const dataDir = path.resolve(data || cfg.DATA_DIR);
  const target = path.resolve(out || 'copie-storage.zip');
  const bad = invalidContent(dataDir);
  const content = tally(path.join(dataDir, 'content'));
  const uploads = tally(path.join(dataDir, 'uploads'));
  if (!content.files) bad.push({ file: 'content', error: 'nu conține niciun fișier' });
  fs.mkdirSync(path.dirname(target), { recursive: true });
  const { ZipArchive } = await import('archiver');
  const zip = new ZipArchive({ zlib: { level: 6 } });
  const output = fs.createWriteStream(target);
  const done = new Promise((resolve, reject) => {
    output.on('close', resolve);
    output.on('error', reject);
    zip.on('error', reject);
  });
  zip.pipe(output);
  if (fs.existsSync(path.join(dataDir, 'content'))) zip.directory(path.join(dataDir, 'content'), 'content');
  if (fs.existsSync(path.join(dataDir, 'uploads'))) zip.directory(path.join(dataDir, 'uploads'), 'uploads');
  await zip.finalize();
  await done;
  return { target, size: fs.statSync(target).size, content, uploads, bad };
}

function args(argv) {
  const o = {};
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--data') o.data = argv[++i];
    else if (argv[i] === '--out') o.out = argv[++i];
    else throw new Error(`Opțiune necunoscută: ${argv[i]}`);
  }
  return o;
}

const mb = n => `${(n / 1048576).toFixed(1)} MB`;

if (require.main === module) {
  backup(args(process.argv.slice(2)))
    .then(r => {
      const lines = [
        `Copie salvată: ${r.target} (${mb(r.size)})`,
        `Texte (content): ${r.content.files} fișiere; fotografii și documente (uploads): ${r.uploads.files} fișiere, ${mb(r.uploads.bytes)}`,
      ];
      for (const b of r.bad) lines.push(`PROBLEMĂ: ${b.file}: ${b.error}`);
      console.log(lines.join('\n'));
      if (process.env.GITHUB_STEP_SUMMARY) {
        const md = ['## Copie de siguranță a conținutului', '', ...lines.map(l => `- ${l}`), ''];
        fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, md.join('\n'));
      }
      for (const b of r.bad) console.log(`::error title=Conținut stricat::${b.file}: ${b.error}`);
      if (r.bad.length) process.exitCode = 1;
    })
    .catch(e => {
      console.error(e.message);
      process.exitCode = 1;
    });
}

module.exports = { backup, invalidContent, tally };
