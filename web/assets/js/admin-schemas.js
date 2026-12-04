/* Validarea și curățarea datelor din panoul de administrare.
   Același cod rulează pe server (Node) și în browser (administrarea direct pe GitHub), ca regulile să fie identice.
   Nimic din ce vine de la client nu este salvat fără să treacă pe aici. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.AdminSchemas = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const SECTIONS = ['rapoarte', 'acord-ro', 'program', 'auditori', 'plan-crestere', 'general'];
  const GROUPS = ['', 'buletin', 'oficial', 'stiri'];
  const LEVELS = ['cross', 'trans', 'inter'];
  const LEGAL_TYPES = ['Lege', 'HG', 'Ordin', 'Altele'];
  // Proiectele investiționale din Planul de creștere: moneda și precizarea valorii (proiectele se grupează după ministerul responsabil).
  const CURRENCIES = ['EUR', 'USD', 'MDL'];
  const AMOUNT_QUAL = ['', 'max.', 'circa'];

  const IMG_EXT = ['jpg', 'jpeg', 'png', 'webp', 'gif'];
  const DOC_EXT = ['pdf', 'doc', 'docx', 'xls', 'xlsx', 'ppt', 'pptx', 'odt', 'ods', 'odp', 'rtf', 'txt', 'csv', 'zip'];

  // Calea unui fișier încărcat, așa cum apare în datele salvate.
  const UPLOAD_RE = /\/uploads\/(?:img|docs)\/[\w.-]+/g;
  const UP_RE = { img: /^\/uploads\/img\/[\w.-]+$/, docs: /^\/uploads\/docs\/[\w.-]+$/ };

  // Toate fișierele încărcate la care se referă o structură de date.
  const filesIn = obj => new Set(JSON.stringify(obj === undefined ? null : obj).match(UPLOAD_RE) || []);

  /* ---------- verificarea conținutului fișierelor (nu doar a extensiei) ---------- */
  const OLE = [0xd0, 0xcf, 0x11, 0xe0];
  const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

  function ascii(b, from, to) {
    let s = '';
    for (let i = from; i < Math.min(to, b.length); i++) s += String.fromCharCode(b[i]);
    return s;
  }
  const startsWith = (b, sig) => sig.every((x, i) => b[i] === x);
  const isZip = b => b[0] === 0x50 && b[1] === 0x4b;

  // `b` este un Uint8Array (sau un Buffer din Node).
  function sniff(ext, b) {
    if (!b || !b.length) return false;
    switch (ext) {
      case 'jpg':
      case 'jpeg':
        return b[0] === 0xff && b[1] === 0xd8;
      case 'png':
        return startsWith(b, PNG);
      case 'gif':
        return ascii(b, 0, 3) === 'GIF';
      case 'webp':
        return ascii(b, 0, 4) === 'RIFF' && ascii(b, 8, 12) === 'WEBP';
      case 'pdf':
        return ascii(b, 0, 1024).includes('%PDF-');
      case 'docx':
      case 'xlsx':
      case 'pptx':
      case 'odt':
      case 'ods':
      case 'odp':
      case 'zip':
        return isZip(b);
      case 'doc':
      case 'xls':
      case 'ppt':
        return startsWith(b, OLE) || isZip(b) || ascii(b, 0, 5) === '{\\rtf';
      case 'rtf':
        return ascii(b, 0, 5) === '{\\rtf';
      case 'txt':
      case 'csv': {
        const n = Math.min(b.length, 4096);
        for (let i = 0; i < n; i++) if (b[i] === 0) return false;
        return true;
      }
      default:
        return false;
    }
  }

  function slug(name) {
    const base = name.replace(/\.[^.]*$/, '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60);
    return base || 'fisier';
  }

  /* ---------- reguli de validare ----------
     env.bad(mesaj)       creează eroarea de validare (implicit: Error cu status 400)
     env.fileExists(cale) spune dacă fișierul încărcat există
     env.programs()       lista programelor (pentru documentele unui program) */
  // Câmpurile care se pot traduce (RU / EN) în fiecare colecție; folosită de validare și de formularele din administrare.
  const TR = {
    news: { title: { label: 'Titlu', max: 200 }, tag: { label: 'Etichetă', max: 60 }, summary: { label: 'Rezumat', max: 500 }, body: { label: 'Textul știrii', max: 20000 }, imageAlt: { label: 'Descrierea imaginii', max: 100 }, linkLabel: { label: 'Textul legăturii', max: 80 } },
    documents: { title: { label: 'Titlu', max: 300 }, kind: { label: 'Tipul documentului', max: 80 }, description: { label: 'Descriere', max: 600 } },
    events: { title: { label: 'Titlu', max: 300 }, prog: { label: 'Programul', max: 80 }, time: { label: 'Ora', max: 30 }, place: { label: 'Locul', max: 200 }, summary: { label: 'Descriere', max: 800 }, details: { label: 'Detalii', list: { max: 20, item: 800 } } },
    legal: { title: { label: 'Denumirea', max: 700 }, topic: { label: 'Domeniul', max: 100 } },
    gallery: { title: { label: 'Titlu', max: 200 }, album: { label: 'Albumul', max: 80 }, alt: { label: 'Descrierea imaginii', max: 100 } },
    programs: { name: { label: 'Denumirea', max: 200 }, short: { label: 'Denumirea scurtă', max: 40 }, strand: { label: 'Componenta', max: 40 }, desc: { label: 'Descrierea', max: 1500 } },
    investments: {
      name: { label: 'Denumirea proiectului', max: 300 }, implementer: { label: 'Instituția de implementare', max: 300 }, financier: { label: 'Partenerul de finanțare', max: 300 },
      financing: { label: 'Structura finanțării', max: 1500 }, period: { label: 'Perioada de implementare', max: 200 }, location: { label: 'Localizarea', max: 500 },
      text: { label: 'Obiectivul și descrierea proiectului', max: 5000 }, beneficiaries: { label: 'Beneficiarii', max: 800 }, results: { label: 'Rezultate preconizate', list: { max: 12, item: 500 } }
    },
    settings: {
      orgName: { label: 'Denumirea direcției', max: 200 }, parentName: { label: 'Instituția-părinte', max: 200 }, heroTitle: { label: 'Titlul din prima pagină', max: 160 },
      heroLead: { label: 'Text de prezentare', max: 800 }, aboutP1: { label: 'Despre direcție, primul paragraf', max: 1200 }, aboutP2: { label: 'Despre direcție, al doilea paragraf', max: 1200 },
      'projects.title': { label: 'Proiecte investiționale, titlul secțiunii', max: 120 }, 'projects.label': { label: 'Proiecte investiționale, textul de pe panou', max: 60 },
      'coop.title': { label: 'Cooperare externă, titlul secțiunii', max: 120 }, 'coop.acordTitle': { label: 'Acordul cu România, titlul cardului', max: 160 },
      'coop.acordAmount': { label: 'Acordul cu România, suma', max: 60 }, 'coop.acordIntro': { label: 'Acordul cu România, descrierea', max: 800 },
      'coop.ampTitle': { label: 'Platforma AMP, titlul cardului', max: 200 }, 'coop.ampText': { label: 'Platforma AMP, descrierea', max: 1200 },
      'coop.ampChips': { label: 'Platforma AMP, etichetele', list: { max: 10, item: 60 } },
      'contact.address': { label: 'Adresa', max: 300 }, footerNote: { label: 'Nota din subsol', max: 400 }
    }
  };

  function create(env) {
    const bad =
      env.bad ||
      (message => {
        const e = new Error(message);
        e.status = 400;
        return e;
      });

    /* --- elemente de bază --- */
    function str(v, label, { max = 200, req = false } = {}) {
      if (v === undefined || v === null) v = '';
      if (typeof v === 'object') throw bad(`Câmpul „${label}” este invalid.`);
      v = String(v).replace(/\r\n?/g, '\n').trim();
      if (req && !v) throw bad(`Câmpul „${label}” este obligatoriu.`);
      if (v.length > max) throw bad(`Câmpul „${label}” este prea lung (maximum ${max} de caractere).`);
      return v;
    }

    function date(v, label, { req = false } = {}) {
      v = str(v, label, { max: 10, req });
      if (!v) return '';
      const d = new Date(`${v}T00:00:00Z`);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(v) || Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== v) throw bad(`Data din câmpul „${label}” este invalidă.`);
      return v;
    }

    function url(v, label, { req = false, anchor = false } = {}) {
      v = str(v, label, { max: 1000, req });
      if (!v) return '';
      if (/^https?:\/\/[^\s<>"']+$/i.test(v)) return v;
      if (/^\/uploads\/(?:img|docs)\/[\w.-]+$/.test(v)) return v;
      if (anchor && /^#[\w-]+$/.test(v)) return v;
      throw bad(`Câmpul „${label}” trebuie să fie o adresă web care începe cu http:// sau https://.`);
    }

    function int(v, label, { min = -1e9, max = 1e9 } = {}) {
      if (v === null || v === undefined || v === '') return null;
      const n = Number(v);
      if (!Number.isInteger(n) || n < min || n > max) throw bad(`Câmpul „${label}” trebuie să fie un număr întreg între ${min} și ${max}.`);
      return n;
    }

    // Număr cu zecimale; acceptă și virgula („151,5”). Gol înseamnă „necompletat”.
    function num(v, label, { min = -1e12, max = 1e12, dec = 2 } = {}) {
      if (v === null || v === undefined) return null;
      if (typeof v === 'object') throw bad(`Câmpul „${label}” este invalid.`);
      if (typeof v === 'string') {
        v = v.trim().replace(/\s+/g, '').replace(',', '.');
        if (v === '') return null;
      }
      const n = Number(v);
      if (!Number.isFinite(n) || n < min || n > max) throw bad(`Câmpul „${label}” trebuie să fie un număr între ${min} și ${max}.`);
      const f = 10 ** dec;
      return Math.round(n * f) / f;
    }

    const bool = v => v === true || v === 'true' || v === 1 || v === '1';

    function oneOf(v, label, list, def) {
      v = str(v, label, { max: 60 });
      if (!v) return def === undefined ? list[0] : def;
      if (!list.includes(v)) throw bad(`Valoare invalidă pentru „${label}”.`);
      return v;
    }

    function strList(v, label, { max = 20, item = 300 } = {}) {
      const arr = Array.isArray(v) ? v : String(v || '').split('\n');
      if (arr.length > max * 4) throw bad(`Câmpul „${label}” are prea multe rânduri.`);
      const out = arr.map(x => String(x === null || x === undefined ? '' : x).trim()).filter(Boolean);
      if (out.length > max) throw bad(`Câmpul „${label}” poate avea cel mult ${max} de rânduri.`);
      for (const x of out) if (x.length > item) throw bad(`Un rând din „${label}” este prea lung (maximum ${item} de caractere).`);
      return out;
    }

    function objList(v, label, max, mapper) {
      if (v === undefined || v === null || v === '') return [];
      if (!Array.isArray(v)) throw bad(`Câmpul „${label}” este invalid.`);
      if (v.length > max * 2) throw bad(`Câmpul „${label}” are prea multe elemente.`);
      const out = v.map(mapper).filter(Boolean);
      if (out.length > max) throw bad(`Câmpul „${label}” poate avea cel mult ${max} de elemente.`);
      return out;
    }

    // Persoane de contact: adresa de e-mail (obligatorie) și, dacă se dorește, numele și funcția. Rândurile goale dispar.
    function contactList(v, label) {
      return objList(v, label, 6, c => {
        const e = str(c && c.e, 'Adresa de e-mail', { max: 120 });
        const n = str(c && c.n, 'Numele și funcția', { max: 120 });
        if (!e && !n) return null;
        if (!/^[^\s@<>"']+@[^\s@<>"']+\.[^\s@<>"']{2,}$/.test(e)) throw bad(`Adresa de e-mail din „${label}” trebuie să fie de forma nume@exemplu.md.`);
        return n ? { e, n } : { e };
      });
    }

    function uploadPath(p, kind, label) {
      p = String(p || '');
      if (!UP_RE[kind].test(p) || p.includes('..')) throw bad(`Fișierul din „${label}” este invalid.`);
      if (!env.fileExists(p)) throw bad(`Fișierul din „${label}” nu mai există. Încărcați-l din nou.`);
      return p;
    }

    function file(v, label, kind) {
      if (v === null || v === undefined || v === '') return null;
      if (typeof v !== 'object' || Array.isArray(v)) throw bad(`Câmpul „${label}” este invalid.`);
      const p = uploadPath(v.path, kind, label);
      const out = { path: p, name: str(v.name, label, { max: 200 }) || p.slice(p.lastIndexOf('/') + 1), size: int(v.size, label, { min: 0, max: 2e9 }) || 0 };
      if (kind === 'img' && v.thumb) out.thumb = uploadPath(v.thumb, 'img', label);
      return out;
    }

    function pairLink(l, tLabel, uLabel, opts) {
      const t = str(l && l.t, tLabel, { max: 160 });
      const u = url(l && l.u, uLabel, opts);
      if (!t && !u) return null;
      if (!t || !u) throw bad(`Fiecare legătură are nevoie atât de text, cât și de adresă (${tLabel} / ${uLabel}).`);
      return { t, u };
    }

    /* --- traduceri opționale (RU / EN): ce nu este tradus se afișează în română --- */
    const TR_LANGS = ['ru', 'en'];
    // spec: { câmp: { label, max } | { label, list: { max, item } } }; câmpurile imbricate se scriu „grup.câmp” (ex.: projects.title)
    function trans(b, spec, ex) {
      const src = b && b.tr && typeof b.tr === 'object' && !Array.isArray(b.tr) ? b.tr : {};
      const out = {};
      for (const lang of TR_LANGS) {
        const s = src[lang] && typeof src[lang] === 'object' && !Array.isArray(src[lang]) ? src[lang] : null;
        if (!s) continue;
        const o = {};
        for (const key of Object.keys(spec)) {
          const def = spec[key];
          const path = key.split('.');
          let v = s;
          for (const part of path) v = v && typeof v === 'object' ? v[part] : undefined;
          const label = `${def.label} (${lang.toUpperCase()})`;
          const val = def.list ? strList(v, label, def.list) : str(v, label, { max: def.max });
          if (def.list ? !val.length : !val) continue;
          let at = o;
          path.slice(0, -1).forEach(part => { at = at[part] = at[part] || {}; });
          at[path[path.length - 1]] = val;
        }
        if (Object.keys(o).length) out[lang] = o;
      }
      return Object.keys(out).length ? out : null;
    }
    // adaugă `tr` rezultatului; dacă traducerile au fost șterse, câmpul vechi este suprascris (store-ul îmbină cu `{...vechi, ...nou}`)
    function withTr(out, tr, ex) {
      if (tr) out.tr = tr;
      else if (ex && ex.tr) out.tr = undefined;
      return out;
    }
    /* --- colecții --- */
    const news = {
      label: i => i.title,
      clean(b, ex) {
        return withTr({
          title: str(b.title, 'Titlu', { max: 200, req: true }),
          date: date(b.date, 'Data', { req: true }),
          dateLabel: str(b.dateLabel, 'Etichetă pentru dată', { max: 60 }),
          tag: str(b.tag, 'Etichetă', { max: 60 }),
          summary: str(b.summary, 'Rezumat', { max: 500 }),
          body: str(b.body, 'Textul știrii', { max: 20000 }),
          image: file(b.image, 'Imagine', 'img'),
          imageAlt: str(b.imageAlt, 'Descrierea imaginii', { max: 100 }),
          attachment: file(b.attachment, 'Document atașat', 'docs'),
          linkUrl: url(b.linkUrl, 'Legătură externă'),
          linkLabel: str(b.linkLabel, 'Textul legăturii', { max: 80 }),
          published: b.published === undefined ? true : bool(b.published)
        }, trans(b, TR.news), ex);
      }
    };

    const documents = {
      label: i => i.title,
      clean(b, ex) {
        const section = oneOf(b.section, 'Secțiunea', SECTIONS, 'general');
        let program = str(b.program, 'Programul', { max: 40 });
        if (section === 'program') {
          if (!env.programs().some(p => p.id === program)) throw bad('Alegeți programul căruia îi aparține documentul.');
        } else program = '';
        const out = {
          title: str(b.title, 'Titlu', { max: 300, req: true }),
          section,
          program,
          group: section === 'program' ? oneOf(b.group, 'Grupa', GROUPS, '') : '',
          kind: str(b.kind, 'Tipul documentului', { max: 80 }),
          date: date(b.date, 'Data'),
          dateLabel: str(b.dateLabel, 'Etichetă pentru dată', { max: 60 }),
          year: int(b.year, 'Anul', { min: 1990, max: 2100 }),
          en: bool(b.en),
          order: int(b.order, 'Ordinea', { min: -9999, max: 9999 }) || 0,
          file: file(b.file, 'Fișier', 'docs'),
          url: url(b.url, 'Adresa documentului'),
          description: str(b.description, 'Descriere', { max: 600 })
        };
        if (!out.file && !out.url) throw bad('Încărcați un fișier sau introduceți o adresă web (link) pentru document.');
        if (out.url && !/^https?:\/\//i.test(out.url) && !out.url.startsWith('/uploads/')) throw bad('Adresa documentului este invalidă.');
        if (section === 'rapoarte' && !out.year) {
          if (out.date) out.year = Number(out.date.slice(0, 4));
          else throw bad('Pentru un raport anual indicați anul.');
        }
        return withTr(out, trans(b, TR.documents), ex);
      }
    };

    const events = {
      label: i => i.title,
      clean(b, ex) {
        const out = {
          title: str(b.title, 'Titlu', { max: 300, req: true }),
          prog: str(b.prog, 'Programul', { max: 80 }),
          start: date(b.start, 'Data de început'),
          end: date(b.end, 'Data de sfârșit'),
          pub: date(b.pub, 'Data publicării'),
          time: str(b.time, 'Ora', { max: 30 }),
          place: str(b.place, 'Locul', { max: 200 }),
          summary: str(b.summary, 'Descriere', { max: 800, req: true }),
          details: strList(b.details, 'Detalii', { max: 20, item: 800 }),
          links: objList(b.links, 'Legături', 10, l => pairLink(l, 'Text legătură', 'Adresa legăturii'))
        };
        if (!out.start && !out.pub) throw bad('Indicați data evenimentului sau data publicării.');
        if (out.start && out.end && out.end < out.start) throw bad('Data de sfârșit nu poate fi înaintea celei de început.');
        return withTr(out, trans(b, TR.events), ex);
      }
    };

    const legal = {
      label: i => `${i.type} ${i.nr}/${i.year}`,
      clean(b, ex) {
        const out = {
          type: oneOf(b.type, 'Tipul actului', LEGAL_TYPES, 'HG'),
          nr: str(b.nr, 'Numărul', { max: 20, req: true }),
          year: int(b.year, 'Anul', { min: 1900, max: 2100 }),
          title: str(b.title, 'Denumirea', { max: 700, req: true }),
          topic: str(b.topic, 'Domeniul', { max: 100 }),
          url: url(b.url, 'Adresa actului'),
          file: file(b.file, 'Fișier', 'docs')
        };
        if (out.year === null) throw bad('Câmpul „Anul” este obligatoriu.');
        return withTr(out, trans(b, TR.legal), ex);
      }
    };

    const gallery = {
      label: i => i.title || 'Fotografie',
      clean(b, ex) {
        const f = file(b.file, 'Fotografia', 'img');
        if (!f) throw bad('Alegeți o fotografie.');
        return withTr({
          title: str(b.title, 'Titlu', { max: 200 }),
          album: str(b.album, 'Albumul', { max: 80 }),
          date: date(b.date, 'Data'),
          alt: str(b.alt, 'Descrierea imaginii', { max: 100 }),
          sample: !!(ex && ex.sample && ex.file && ex.file.path === f.path),
          file: f
        }, trans(b, TR.gallery), ex);
      }
    };

    const programs = {
      label: i => i.name,
      clean(b, ex) {
        return withTr({
          order: ex.order,
          level: oneOf(b.level, 'Nivelul', LEVELS, ex.level),
          strand: str(b.strand, 'Componenta', { max: 40 }),
          name: str(b.name, 'Denumirea', { max: 200, req: true }),
          short: str(b.short, 'Denumirea scurtă', { max: 40 }),
          site: url(b.site, 'Site-ul programului'),
          desc: str(b.desc, 'Descrierea', { max: 1500 }),
          facts: objList(b.facts, 'Cifre-cheie', 6, f => {
            const bb = str(f && f.b, 'Cifră', { max: 40 });
            const t = str(f && f.t, 'Explicație', { max: 200 });
            return bb || t ? { b: bb, t } : null;
          }),
          // Persoanele de contact ale programului: adresa de e-mail (obligatorie) și, dacă se dorește, numele și funcția.
          contacts: contactList(b.contacts, 'Contactele programului')
        }, trans(b, TR.programs), ex);
      }
    };

    // Proiectele investiționale: numai date generale (cine, cu cine, cât, când, unde, ce se face). Starea, progresul și
    // întârzierile nu se păstrează aici; câmpurile vechi pe care le mai trimite un client sunt ignorate.
    const investments = {
      label: i => i.name,
      clean(b, ex) {
        const amount = num(b.amount, 'Valoarea indicativă (milioane)', { min: 0, max: 1e6, dec: 2 });
        return withTr({
          order: int(b.order, 'Numărul de ordine', { min: 0, max: 9999 }) || 0,
          name: str(b.name, 'Denumirea proiectului', { max: 300, req: true }),
          ministry: str(b.ministry, 'Ministerul responsabil', { max: 100 }),
          implementer: str(b.implementer, 'Instituția de implementare', { max: 300 }),
          financier: str(b.financier, 'Partenerul de finanțare', { max: 300 }),
          amount,
          currency: oneOf(b.currency, 'Moneda', CURRENCIES, 'EUR'),
          amountQual: amount === null ? '' : oneOf(b.amountQual, 'Precizarea valorii', AMOUNT_QUAL, ''),
          financing: str(b.financing, 'Structura finanțării', { max: 1500 }),
          period: str(b.period, 'Perioada de implementare', { max: 200 }),
          location: str(b.location, 'Localizarea', { max: 500 }),
          text: str(b.text, 'Obiectivul și descrierea proiectului', { max: 5000 }),
          results: strList(b.results, 'Rezultate preconizate', { max: 12, item: 500 }),
          beneficiaries: str(b.beneficiaries, 'Beneficiarii', { max: 800 }),
          links: objList(b.links, 'Legături utile', 6, l => pairLink(l, 'Text legătură', 'Adresa legăturii')),
          published: b.published === undefined ? true : bool(b.published)
        }, trans(b, TR.investments), ex);
      }
    };

    function cleanSettings(b) {
      b = b && typeof b === 'object' ? b : {};
      const c = b.contact && typeof b.contact === 'object' ? b.contact : {};
      const g = b.growth && typeof b.growth === 'object' ? b.growth : {};
      const co = b.coop && typeof b.coop === 'object' ? b.coop : {};
      const pr = b.projects && typeof b.projects === 'object' ? b.projects : {};
      const mapEmbed = str(c.mapEmbed, 'Harta (adresa de încorporare)', { max: 1500 });
      if (mapEmbed && !/^https:\/\/www\.google\.com\/maps\/embed\?[^\s"'<>]+$/.test(mapEmbed)) {
        throw bad('Adresa hărții trebuie să înceapă cu https://www.google.com/maps/embed?');
      }
      const mailTo = str(c.mailTo, 'E-mail pentru formularul de contact', { max: 120 });
      if (mailTo && !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(mailTo)) throw bad('Adresa de e-mail pentru formularul de contact este invalidă.');
      const settingsOut = {
        orgName: str(b.orgName, 'Denumirea direcției', { max: 200, req: true }),
        parentName: str(b.parentName, 'Instituția-părinte', { max: 200 }),
        heroTitle: str(b.heroTitle, 'Titlul din prima pagină', { max: 160 }),
        heroLead: str(b.heroLead, 'Text de prezentare', { max: 800 }),
        quickLinks: objList(b.quickLinks, 'Acces rapid', 8, l => pairLink(l, 'Text', 'Adresa', { anchor: true })),
        aboutP1: str(b.aboutP1, 'Despre direcție, primul paragraf', { max: 1200 }),
        aboutP2: str(b.aboutP2, 'Despre direcție, al doilea paragraf', { max: 1200 }),
        principles: strList(b.principles, 'Principiile de activitate', { max: 10, item: 160 }),
        duties: objList(b.duties, 'Funcțiile de bază', 12, d => {
          const title = str(d && d.title, 'Titlul funcției', { max: 140 });
          const text = str(d && d.text, 'Descrierea funcției', { max: 800 });
          const items = strList(d && d.items, 'Atribuțiile funcției', { max: 20, item: 700 });
          return title || text || items.length ? { title, text, items } : null;
        }),
        structure: objList(b.structure, 'Structura direcției', 12, r => {
          const title = str(r && r.title, 'Funcția din structură', { max: 100 });
          if (!title) return null;
          const count = int(r && r.count, 'Numărul de unități', { min: 0, max: 999 });
          return { title, count: count === null ? 1 : count };
        }),
        rights: strList(b.rights, 'Drepturile direcției', { max: 20, item: 700 }),
        responsibilities: strList(b.responsibilities, 'Responsabilitățile direcției', { max: 25, item: 700 }),
        // secțiunea „Proiecte investiționale”: panorama, cu titlul în colț, care duce la site-ul cu proiectele
        // (panoul video a fost scos; o cheie „video” rămasă în textele salvate nu se mai păstrează)
        projects: {
          title: str(pr.title, 'Proiecte investiționale, titlul secțiunii', { max: 120 }),
          label: str(pr.label, 'Proiecte investiționale, textul de pe panou', { max: 60 }),
          url: url(pr.url, 'Proiecte investiționale, adresa site-ului cu proiectele'),
          pano: pr.pano === undefined ? true : bool(pr.pano)
        },
        // textele vechi ale listei de proiecte (nu se mai afișează și nu se mai editează); se păstrează neatinse,
        // ca regulile de actualizare a conținutului (seed/upgrades.json) să le recunoască în continuare
        growth: {
          asOf: date(g.asOf, 'Datele proiectelor sunt actualizate la data de'),
          intro: str(g.intro, 'Proiecte investiționale, introducere', { max: 1200 }),
          note: str(g.note, 'Proiecte investiționale, notă explicativă', { max: 1500 }),
          sources: objList(g.sources, 'Proiecte investiționale, surse de date', 6, l => pairLink(l, 'Text', 'Adresa'))
        },
        coop: {
          title: str(co.title, 'Cooperare externă, titlul secțiunii', { max: 120 }),
          acordTitle: str(co.acordTitle, 'Acordul cu România, titlul cardului', { max: 160 }),
          acordAmount: str(co.acordAmount, 'Acordul cu România, suma', { max: 60 }),
          acordIntro: str(co.acordIntro, 'Acordul cu România, descrierea', { max: 800 }),
          ampTitle: str(co.ampTitle, 'Platforma AMP, titlul cardului', { max: 200 }),
          ampText: str(co.ampText, 'Platforma AMP, descrierea', { max: 1200 }),
          ampUrl: url(co.ampUrl, 'Platforma AMP, adresa'),
          ampChips: strList(co.ampChips, 'Platforma AMP, etichetele', { max: 10, item: 60 }),
          ampContacts: contactList(co.ampContacts, 'Platforma AMP, contactele'),
          acordContacts: contactList(co.acordContacts, 'Acordul cu România, contactele'),
          // anunțuri cu termen-limită, afișate în secțiunea „Programe”; după data-limită dispar singure din pagină
          notices: objList(co.notices, 'Anunțuri la programe', 8, n => {
            const k = str(n && n.k, 'Anunțuri, tipul', { max: 80 });
            const t = str(n && n.t, 'Anunțuri, titlul', { max: 220 });
            const d = date(n && n.d, 'Anunțuri, termenul-limită');
            const u = url(n && n.u, 'Anunțuri, adresa');
            if (!k && !t && !d && !u) return null;
            if (!t) throw bad('Fiecare anunț trebuie să aibă un titlu.');
            const out = { t };
            if (k) out.k = k;
            if (d) out.d = d;
            if (u) out.u = u;
            return out;
          })
        },
        contact: {
          address: str(c.address, 'Adresa', { max: 300 }),
          phones: strList(c.phones, 'Telefoane', { max: 12, item: 40 }),
          emails: objList(c.emails, 'Adrese de e-mail', 6, e => {
            const addr = str(e && e.addr, 'Adresa de e-mail', { max: 120 });
            if (!addr) return null;
            if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(addr)) throw bad(`Adresa de e-mail „${addr}” este invalidă.`);
            return { addr, note: str(e && e.note, 'Nota la e-mail', { max: 120 }) };
          }),
          hotlinePhone: str(c.hotlinePhone, 'Linia anticorupție, telefon', { max: 40 }),
          hotlineHours: str(c.hotlineHours, 'Linia anticorupție, program', { max: 100 }),
          mailTo,
          mapEmbed,
          mapLink: url(c.mapLink, 'Legătura către hartă')
        },
        footerNote: str(b.footerNote, 'Nota din subsol', { max: 400 })
      };
      const tr = trans(b, TR.settings);
      if (tr) settingsOut.tr = tr;
      return settingsOut;
    }

    return { news, documents, events, legal, gallery, programs, investments, cleanSettings };
  }

  return { create, TR, sniff, slug, filesIn, SECTIONS, GROUPS, LEVELS, LEGAL_TYPES, CURRENCIES, AMOUNT_QUAL, IMG_EXT, DOC_EXT, UPLOAD_RE };
});
