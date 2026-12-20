'use strict';

// ─── Reading a shop's customer list out of a spreadsheet ────────────────────
// A new shop arrives with its customers in Excel. Retyping 800 names is two
// days; this reads the sheet, shows what will happen to every row before
// anything is written, and never makes a second copy of a customer the shop
// already has.

const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

// ── a minimal .xlsx reader: it is a zip of xml files ────────────────────────
function readZipEntries(buf) {
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 66000); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error('الملف مش ملف Excel صالح');
  const count = buf.readUInt16LE(eocd + 10);
  const cdOffset = buf.readUInt32LE(eocd + 16);
  const entries = {};
  let p = cdOffset;
  for (let n = 0; n < count; n++) {
    if (p + 46 > buf.length || buf.readUInt32LE(p) !== 0x02014b50) break;
    const method = buf.readUInt16LE(p + 10);
    const compSize = buf.readUInt32LE(p + 20);
    const nameLen = buf.readUInt16LE(p + 28);
    const extraLen = buf.readUInt16LE(p + 30);
    const commentLen = buf.readUInt16LE(p + 32);
    const localOff = buf.readUInt32LE(p + 42);
    const name = buf.slice(p + 46, p + 46 + nameLen).toString('utf8');
    const lnameLen = buf.readUInt16LE(localOff + 26);
    const lextraLen = buf.readUInt16LE(localOff + 28);
    const dataStart = localOff + 30 + lnameLen + lextraLen;
    entries[name] = { method, raw: buf.slice(dataStart, dataStart + compSize) };
    p += 46 + nameLen + extraLen + commentLen;
  }
  return entries;
}

function entryText(entries, name) {
  const e = entries[name];
  if (!e) return null;
  try {
    return e.method === 0 ? e.raw.toString('utf8') : zlib.inflateRawSync(e.raw).toString('utf8');
  } catch (err) {
    return null;
  }
}

function unescapeXml(s) {
  return String(s)
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'").replace(/&#(\d+);/g, (m, d) => String.fromCharCode(Number(d)))
    .replace(/&amp;/g, '&');
}

function colIndex(ref) {
  const letters = String(ref || '').replace(/[^A-Z]/gi, '').toUpperCase();
  let n = 0;
  for (const ch of letters) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n - 1;
}

function parseXlsx(buf) {
  const entries = readZipEntries(buf);
  const sharedXml = entryText(entries, 'xl/sharedStrings.xml') || '';
  const shared = [];
  const siRe = /<si[^>]*>([\s\S]*?)<\/si>/g;
  let m;
  while ((m = siRe.exec(sharedXml))) {
    const parts = [];
    const tRe = /<t[^>]*>([\s\S]*?)<\/t>/g;
    let t;
    while ((t = tRe.exec(m[1]))) parts.push(t[1]);
    shared.push(unescapeXml(parts.join('')));
  }
  // first worksheet, whatever it is called
  const sheetName = Object.keys(entries).filter(n => /^xl\/worksheets\/sheet\d+\.xml$/.test(n)).sort()[0];
  if (!sheetName) throw new Error('الملف مفيهوش شيت بيانات');
  const sheetXml = entryText(entries, sheetName) || '';
  const rows = [];
  const rowRe = /<row[^>]*>([\s\S]*?)<\/row>/g;
  while ((m = rowRe.exec(sheetXml))) {
    const cells = [];
    const cRe = /<c([^>]*)>([\s\S]*?)<\/c>|<c([^>]*)\/>/g;
    let c;
    while ((c = cRe.exec(m[1]))) {
      const attrs = c[1] || c[3] || '';
      const body = c[2] || '';
      const refMatch = /r="([A-Z]+\d+)"/.exec(attrs);
      const idx = refMatch ? colIndex(refMatch[1]) : cells.length;
      const type = (/t="([^"]+)"/.exec(attrs) || [])[1];
      let value = '';
      if (type === 's') {
        const v = /<v>([\s\S]*?)<\/v>/.exec(body);
        value = v ? (shared[Number(v[1])] || '') : '';
      } else if (type === 'inlineStr') {
        const t = /<t[^>]*>([\s\S]*?)<\/t>/.exec(body);
        value = t ? unescapeXml(t[1]) : '';
      } else {
        const v = /<v>([\s\S]*?)<\/v>/.exec(body);
        value = v ? unescapeXml(v[1]) : '';
      }
      while (cells.length < idx) cells.push('');
      cells[idx] = String(value).trim();
    }
    if (cells.some(x => String(x).trim() !== '')) rows.push(cells);
  }
  return rows;
}

function parseCsv(text) {
  const out = [];
  let row = [], field = '', inQuotes = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"' && text[i + 1] === '"') { field += '"'; i++; }
      else if (ch === '"') inQuotes = false;
      else field += ch;
    } else if (ch === '"') inQuotes = true;
    else if (ch === ',') { row.push(field); field = ''; }
    else if (ch === '\n') { row.push(field); out.push(row); row = []; field = ''; }
    else if (ch === '\r') { /* skip */ }
    else field += ch;
  }
  if (field !== '' || row.length) { row.push(field); out.push(row); }
  return out.filter(r => r.some(x => String(x).trim() !== '')).map(r => r.map(x => String(x).trim()));
}

// ── which column is which ──────────────────────────────────────────────────
const FIELD_ALIASES = {
  name: ['name', 'اسم', 'الاسم', 'اسم العميل', 'العميل', 'customer', 'customer name'],
  phone: ['phone', 'mobile', 'tel', 'telephone', 'موبايل', 'هاتف', 'تليفون', 'رقم', 'رقم الموبايل', 'رقم الهاتف', 'رقم التليفون', 'phone number'],
  address: ['address', 'العنوان', 'عنوان'],
  balance: ['balance', 'رصيد', 'الرصيد', 'الرصيد الافتتاحي', 'مديونية', 'المديونية', 'opening balance'],
  notes: ['notes', 'note', 'ملاحظات', 'ملاحظة']
};

function mapHeaders(headerRow) {
  // Shops write «الموبايل», «موبايل», «رقم الموبايل» and «Phone» for the same
  // thing, so the comparison drops the definite article and the case, tries an
  // exact match first, and only then accepts a header that contains the word.
  const norm = (s) => String(s || '').trim().toLowerCase()
    .replace(/[أإآ]/g, 'ا').replace(/ة/g, 'ه').replace(/\s+/g, ' ');
  const strip = (s) => norm(s).replace(/^ال/, '');
  const cells = headerRow.map(c => ({ raw: norm(c), bare: strip(c) }));
  const map = {};
  // pass 1: exact
  cells.forEach((c, i) => {
    for (const [field, aliases] of Object.entries(FIELD_ALIASES)) {
      if (map[field] !== undefined) continue;
      if (aliases.some(a => strip(a) === c.bare)) { map[field] = i; break; }
    }
  });
  // pass 2: a header that contains the word, for the fields still missing
  cells.forEach((c, i) => {
    for (const [field, aliases] of Object.entries(FIELD_ALIASES)) {
      if (map[field] !== undefined) continue;
      if (aliases.some(a => c.bare.indexOf(strip(a)) >= 0)) { map[field] = i; break; }
    }
  });
  return map;
}

// A phone is the identity of a customer. Normalise the way the rest of the app
// does: digits only, one leading zero, +20/0020 folded in.
function normalizePhone(raw) {
  let d = String(raw == null ? '' : raw).replace(/[^\d]/g, '');
  if (!d) return '';
  if (d.startsWith('0020')) d = '0' + d.slice(4);
  else if (d.startsWith('20') && d.length >= 11) d = '0' + d.slice(2);
  else if (d.length === 9) d = '0' + d;
  return d;
}

function readSheet(filePath) {
  const ext = path.extname(String(filePath || '')).toLowerCase();
  const buf = fs.readFileSync(filePath);
  let rows;
  if (ext === '.csv' || ext === '.txt') rows = parseCsv(buf.toString('utf8'));
  else rows = parseXlsx(buf);
  if (!rows.length) throw new Error('الملف فاضي');
  const header = rows[0];
  let map = mapHeaders(header);
  let dataRows = rows.slice(1);
  // No recognisable header: assume the common order name, phone, address, balance.
  if (map.name === undefined && map.phone === undefined) {
    map = { name: 0, phone: 1, address: 2, balance: 3 };
    dataRows = rows;
  }
  return { map, header, dataRows };
}

module.exports = { readSheet, normalizePhone, parseXlsx, parseCsv, mapHeaders };
