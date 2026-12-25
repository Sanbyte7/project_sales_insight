'use strict';

/* ═══════════════════════════════════════════════════════════════════════════
   SALES INSIGHT — 100% STATIC CLIENT-SIDE LOGIC
   Parsing CSV, validasi, analitik, asisten berbasis aturan, dan ekspor
   seluruhnya berjalan di browser tanpa backend.
   ═══════════════════════════════════════════════════════════════════════════ */

const DEFAULT_CSV_PATH = 'data/sales_insight_simulasi.csv';
const DEFAULT_CSV_URL  = './data/sales_insight_simulasi.csv';
const MAX_UPLOAD_BYTES = 5 * 1024 * 1024; // 5 MB

const REQUIRED_COLS = [
  'id_transaksi', 'tanggal', 'id_produk', 'nama_produk', 'kategori',
  'jumlah', 'harga_satuan', 'diskon', 'total_penjualan',
  'kanal_penjualan', 'metode_pembayaran', 'sumber_data',
];

/* ── In-memory dataset aktif ──────────────────────────────────────────────── */
let _active_rows = [];
let _dataset_meta = {};

function setActiveDataset(rows, meta) {
  _active_rows = rows || [];
  _dataset_meta = meta || {};
}

/* ── CSV helpers ──────────────────────────────────────────────────────────── */

function decodeUtf8(raw) {
  let bytes = raw;
  if (typeof ArrayBuffer !== 'undefined' && raw instanceof ArrayBuffer) {
    bytes = new Uint8Array(raw);
  }
  let text = new TextDecoder('utf-8').decode(bytes);
  if (text.charCodeAt(0) === 0xFEFF) text = text.slice(1);
  return text;
}

function detectDelimiter(text) {
  let inQuotes = false;
  let fieldStart = true;
  let comma = 0, semi = 0;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') i += 1;
        else inQuotes = false;
      }
      continue;
    }
    if (ch === '"' && fieldStart) { inQuotes = true; fieldStart = false; continue; }
    if (ch === ',') { comma++; fieldStart = true; continue; }
    if (ch === ';') { semi++; fieldStart = true; continue; }
    if (ch === '\r' || ch === '\n') break;
    fieldStart = false;
  }
  return semi > comma ? ';' : ',';
}

function parseCsvRecords(text, delimiter) {
  const records = [];
  let record = [];
  let field = '';
  let inQuotes = false;
  let fieldStart = true;
  let recordActive = false;
  let i = 0;
  const n = text.length;

  while (i < n) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (i + 1 < n && text[i + 1] === '"') {
          field += '"';
          i += 2;
        } else {
          inQuotes = false;
          i += 1;
        }
      } else {
        field += ch;
        i += 1;
      }
      continue;
    }
    if (ch === '"' && field === '' && fieldStart) {
      inQuotes = true;
      fieldStart = false;
      recordActive = true;
      i += 1;
      continue;
    }
    if (ch === delimiter) {
      record.push(field);
      field = '';
      fieldStart = true;
      recordActive = true;
      i += 1;
      continue;
    }
    if (ch === '\r' || ch === '\n') {
      if (ch === '\r' && i + 1 < n && text[i + 1] === '\n') i += 2;
      else i += 1;
      if (recordActive) {
        record.push(field);
        records.push(record);
      } else {
        records.push([]);
      }
      record = [];
      field = '';
      fieldStart = true;
      recordActive = false;
      continue;
    }
    field += ch;
    fieldStart = false;
    recordActive = true;
    i += 1;
  }

  if (recordActive || record.length > 0 || field !== '' || inQuotes) {
    record.push(field);
    records.push(record);
  }
  return records;
}

function daysInMonth(year, month) {
  const leap = (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
  const md = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  return month === 2 && leap ? 29 : md[month - 1];
}

function padNum(n, width) {
  return String(n).padStart(width, '0');
}

function isValidIsoDate(s) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (!m) return false;
  const y = parseInt(m[1], 10), mo = parseInt(m[2], 10), d = parseInt(m[3], 10);
  if (y < 1 || y > 9999) return false;
  if (mo < 1 || mo > 12) return false;
  if (d < 1 || d > daysInMonth(y, mo)) return false;
  return true;
}

function parseCsvBytes(raw) {
  const text = decodeUtf8(raw);
  const delimiter = detectDelimiter(text);
  const records = parseCsvRecords(text, delimiter);

  if (records.length === 0) {
    return { rows: [], errors: ['File CSV kosong atau tidak dapat dibaca.'] };
  }

  const fieldnames = records[0];
  const missing = REQUIRED_COLS.filter(c => !fieldnames.includes(c));
  if (missing.length) {
    return { rows: [], errors: [`Kolom wajib tidak ditemukan: ${missing.join(', ')}`] };
  }

  const errors = [];
  const rows = [];
  const seenPairs = new Map();
  const trxMeta = new Map();
  const dataRecords = records.slice(1).filter(rec => rec.length > 0);

  for (let i = 0; i < dataRecords.length; i++) {
    const rawRecord = dataRecords[i];
    const lineNo = i + 2; // 1-based, header adalah baris 1
    const err = msg => errors.push(`Baris ${lineNo}: ${msg}`);

    const row = {};
    for (let j = 0; j < fieldnames.length; j++) {
      const key = fieldnames[j];
      const v = j < rawRecord.length ? rawRecord[j] : null;
      row[key] = v ? String(v).trim() : '';
    }

    // --- required non-empty ---
    for (const col of REQUIRED_COLS) {
      if ((row[col] ?? '') === '') {
        err(`Kolom '${col}' kosong.`);
      }
    }
    if (errors.length) continue;

    // --- tanggal ---
    const tanggalStr = row['tanggal'];
    if (!isValidIsoDate(tanggalStr)) {
      err(`Format tanggal tidak valid: '${tanggalStr}' (diharapkan YYYY-MM-DD).`);
      continue;
    }

    // --- numerik ---
    const parseInteger = col => {
      const val = row[col];
      if (!/^-?\d+$/.test(val)) {
        err(`Kolom '${col}' harus bilangan bulat, ditemukan: '${val}'.`);
        return null;
      }
      return parseInt(val, 10);
    };

    const jumlah = parseInteger('jumlah');
    const hargaSatuan = parseInteger('harga_satuan');
    const diskon = parseInteger('diskon');
    const totalPenjualan = parseInteger('total_penjualan');

    if ([jumlah, hargaSatuan, diskon, totalPenjualan].some(v => v === null)) {
      continue;
    }

    if (jumlah <= 0) {
      err(`'jumlah' harus positif, ditemukan: ${jumlah}.`);
    }
    if (hargaSatuan <= 0) {
      err(`'harga_satuan' harus positif, ditemukan: ${hargaSatuan}.`);
    }
    if (diskon < 0) {
      err(`'diskon' tidak boleh negatif, ditemukan: ${diskon}.`);
    }

    const nilaiSebelumDiskon = jumlah * hargaSatuan;
    if (diskon > nilaiSebelumDiskon) {
      err(`'diskon' (${diskon}) melebihi nilai sebelum diskon (${nilaiSebelumDiskon}).`);
    }

    const expectedTotal = nilaiSebelumDiskon - diskon;
    if (totalPenjualan !== expectedTotal) {
      err(
        `'total_penjualan' tidak sesuai rumus: ` +
        `${jumlah}×${hargaSatuan}−${diskon}=${expectedTotal}, ` +
        `tercatat ${totalPenjualan}.`
      );
    }

    if (errors.length) continue;

    // --- duplikasi pasangan id_transaksi + id_produk ---
    const pairKey = JSON.stringify([row['id_transaksi'], row['id_produk']]);
    if (seenPairs.has(pairKey)) {
      err(
        `Duplikasi pasangan id_transaksi+id_produk ` +
        `'${row['id_transaksi']}' + '${row['id_produk']}' ` +
        `(duplikat dari baris ${seenPairs.get(pairKey)}).`
      );
      continue;
    }
    seenPairs.set(pairKey, lineNo);

    // --- konsistensi dalam satu transaksi ---
    const trxId = row['id_transaksi'];
    if (trxMeta.has(trxId)) {
      const meta = trxMeta.get(trxId);
      if (meta.tanggal !== tanggalStr) {
        err(
          `Tanggal tidak konsisten dalam transaksi '${trxId}': ` +
          `baris sebelumnya '${meta.tanggal}', baris ini '${tanggalStr}'.`
        );
      }
      if (meta.kanal !== row['kanal_penjualan']) {
        err(
          `Kanal penjualan tidak konsisten dalam transaksi '${trxId}': ` +
          `baris sebelumnya '${meta.kanal}', baris ini '${row['kanal_penjualan']}'.`
        );
      }
      if (meta.metode !== row['metode_pembayaran']) {
        err(
          `Metode pembayaran tidak konsisten dalam transaksi '${trxId}': ` +
          `baris sebelumnya '${meta.metode}', baris ini '${row['metode_pembayaran']}'.`
        );
      }
      if (errors.length) continue;
    } else {
      trxMeta.set(trxId, {
        tanggal: tanggalStr,
        kanal: row['kanal_penjualan'],
        metode: row['metode_pembayaran'],
      });
    }

    rows.push({
      id_transaksi: row['id_transaksi'],
      tanggal: tanggalStr,
      id_produk: row['id_produk'],
      nama_produk: row['nama_produk'],
      kategori: row['kategori'],
      jumlah: jumlah,
      harga_satuan: hargaSatuan,
      diskon: diskon,
      total_penjualan: totalPenjualan,
      kanal_penjualan: row['kanal_penjualan'],
      metode_pembayaran: row['metode_pembayaran'],
      sumber_data: row['sumber_data'],
    });
  }

  return errors.length ? { rows: [], errors } : { rows, errors };
}

function buildMeta(rows) {
  if (!rows || !rows.length) return {};
  const dates = rows.map(r => r['tanggal']);
  const categories = Array.from(new Set(rows.map(r => r['kategori']))).sort();
  const channels = Array.from(new Set(rows.map(r => r['kanal_penjualan']))).sort();
  const products = Array.from(new Set(rows.map(r => r['nama_produk']))).sort();
  return {
    total_rows: rows.length,
    date_min: dates.reduce((a, b) => (a < b ? a : b)),
    date_max: dates.reduce((a, b) => (a > b ? a : b)),
    categories: categories,
    channels: channels,
    products: products,
  };
}

function processCsvBytes(raw) {
  const length = raw.byteLength;
  if (length > MAX_UPLOAD_BYTES) {
    return {
      ok: false,
      errors: [`File terlalu besar (maks 5 MB, diterima ${(length / 1024 / 1024).toFixed(1)} MB).`],
    };
  }
  const { rows, errors } = parseCsvBytes(raw);
  if (errors.length) return { ok: false, errors };
  return { ok: true, rows, meta: buildMeta(rows) };
}

/* ── Filter helper ────────────────────────────────────────────────────────── */
function applyFilters(rows, dateFrom, dateTo, kategori, kanal) {
  let out = rows;
  if (dateFrom) out = out.filter(r => r['tanggal'] >= dateFrom);
  if (dateTo) out = out.filter(r => r['tanggal'] <= dateTo);
  if (kategori) out = out.filter(r => r['kategori'] === kategori);
  if (kanal) out = out.filter(r => r['kanal_penjualan'] === kanal);
  return out;
}

/* ── Rounding / formatting helpers ────────────────────────────────────────── */
function roundHalfEvenInt(v) {
  const floor = Math.floor(v);
  const diff = v - floor;
  if (diff > 0.5) return floor + 1;
  if (diff < 0.5) return floor;
  return floor % 2 === 0 ? floor : floor + 1;
}

function pyRound(x, ndigits = 0) {
  if (!Number.isFinite(x)) return x;
  if (ndigits === 0) return roundHalfEvenInt(x);
  const factor = Math.pow(10, ndigits);
  return roundHalfEvenInt(x * factor) / factor;
}

function groupThousands(intStr) {
  return intStr.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}

function fmtInt(n) {
  const num = Math.trunc(Number(n));
  const neg = num < 0;
  return (neg ? '-' : '') + groupThousands(String(Math.abs(num)));
}

function fmtCommaNumber(n) {
  const num = Math.trunc(Number(n));
  const neg = num < 0;
  return (neg ? '-' : '') + groupThousands(String(Math.abs(num)));
}

/* ── Analysis functions ───────────────────────────────────────────────────── */
function getSalesSummary(rows, dateFrom = null, dateTo = null, kategori = null, kanal = null) {
  const filtered = applyFilters(rows, dateFrom, dateTo, kategori, kanal);
  const filterObj = { date_from: dateFrom, date_to: dateTo, kategori: kategori, kanal: kanal };
  if (!filtered.length) {
    return {
      has_data: false,
      total_penjualan: 0,
      jumlah_transaksi: 0,
      jumlah_unit: 0,
      rata_rata_transaksi: 0,
      filter: filterObj,
    };
  }
  let total = 0;
  const trx = new Set();
  let units = 0;
  for (const r of filtered) {
    total += r['total_penjualan'];
    trx.add(r['id_transaksi']);
    units += r['jumlah'];
  }
  const avg = trx.size ? total / trx.size : 0;
  return {
    has_data: true,
    total_penjualan: total,
    jumlah_transaksi: trx.size,
    jumlah_unit: units,
    rata_rata_transaksi: pyRound(avg, 2),
    filter: filterObj,
  };
}

function getTopProducts(rows, topN = 5, dateFrom = null, dateTo = null,
                        kategori = null, kanal = null, by = 'unit') {
  const filtered = applyFilters(rows, dateFrom, dateTo, kategori, kanal);
  const agg = new Map();
  for (const r of filtered) {
    const nm = r['nama_produk'];
    if (!agg.has(nm)) {
      agg.set(nm, { nama_produk: nm, jumlah_unit: 0, total_penjualan: 0 });
    }
    const a = agg.get(nm);
    a.jumlah_unit += r['jumlah'];
    a.total_penjualan += r['total_penjualan'];
  }
  const sortKey = by === 'penjualan' ? 'total_penjualan' : 'jumlah_unit';
  const ranked = Array.from(agg.values())
    .sort((a, b) => b[sortKey] - a[sortKey])
    .slice(0, topN);
  return {
    products: ranked,
    top_n: topN,
    sorted_by: sortKey,
    filter: { date_from: dateFrom, date_to: dateTo, kategori: kategori, kanal: kanal },
  };
}

function getSalesTrend(rows, granularity = 'harian', dateFrom = null, dateTo = null,
                       kategori = null, kanal = null) {
  const filtered = applyFilters(rows, dateFrom, dateTo, kategori, kanal);
  const bucket = new Map();
  for (const r of filtered) {
    const key = granularity === 'bulanan' ? r['tanggal'].slice(0, 7) : r['tanggal'];
    if (!bucket.has(key)) {
      bucket.set(key, { periode: key, total_penjualan: 0, jumlah_unit: 0, transaksi: new Set() });
    }
    const b = bucket.get(key);
    b.total_penjualan += r['total_penjualan'];
    b.jumlah_unit += r['jumlah'];
    b.transaksi.add(r['id_transaksi']);
  }
  const result = Array.from(bucket.keys()).sort().map(k => {
    const b = bucket.get(k);
    return {
      periode: k,
      total_penjualan: b.total_penjualan,
      jumlah_unit: b.jumlah_unit,
      jumlah_transaksi: b.transaksi.size,
    };
  });
  return {
    trend: result,
    granularity: granularity,
    filter: { date_from: dateFrom, date_to: dateTo, kategori: kategori, kanal: kanal },
  };
}

function getCategoryContribution(rows, dateFrom = null, dateTo = null,
                                 kategori = null, kanal = null) {
  const filtered = applyFilters(rows, dateFrom, dateTo, kategori, kanal);
  const agg = new Map();
  for (const r of filtered) {
    const c = r['kategori'];
    agg.set(c, (agg.get(c) || 0) + r['total_penjualan']);
  }
  let grandTotal = 0;
  for (const v of agg.values()) grandTotal += v;
  const result = Array.from(agg.entries())
    .sort((a, b) => b[1] - a[1])
    .map(([cat, val]) => ({
      kategori: cat,
      total_penjualan: val,
      persen: grandTotal ? pyRound((val / grandTotal) * 100, 2) : 0,
    }));
  return {
    categories: result,
    grand_total: grandTotal,
    filter: { date_from: dateFrom, date_to: dateTo, kategori: kategori, kanal: kanal },
  };
}

function comparePeriods(rows, period1From, period1To, period2From, period2To,
                        kategori = null, kanal = null) {
  const periodData = (df, dt) => {
    const filtered = applyFilters(rows, df, dt, kategori, kanal);
    if (!filtered.length) return null;
    let total = 0;
    const trx = new Set();
    let units = 0;
    for (const r of filtered) {
      total += r['total_penjualan'];
      trx.add(r['id_transaksi']);
      units += r['jumlah'];
    }
    return { total_penjualan: total, jumlah_transaksi: trx.size, jumlah_unit: units };
  };

  const p1 = periodData(period1From, period1To);
  const p2 = periodData(period2From, period2To);

  const safePct = (v1, v2, key) => {
    if (v1 === null || v2 === null) {
      return 'Persentase perubahan tidak tersedia (salah satu periode tidak memiliki data)';
    }
    const a = v1[key] ?? 0;
    const b = v2[key] ?? 0;
    if (a === 0) {
      return 'Persentase perubahan tidak tersedia (nilai periode pertama nol)';
    }
    return pyRound(((b - a) / a) * 100, 2);
  };

  return {
    periode_1: { from: period1From, to: period1To, data: p1 },
    periode_2: { from: period2From, to: period2To, data: p2 },
    perubahan: {
      total_penjualan: safePct(p1, p2, 'total_penjualan'),
      jumlah_transaksi: safePct(p1, p2, 'jumlah_transaksi'),
      jumlah_unit: safePct(p1, p2, 'jumlah_unit'),
    },
    filter: { kategori: kategori, kanal: kanal },
  };
}

/* ── Rule-based assistant ─────────────────────────────────────────────────── */

const BULAN_ID_ENTRIES = [
  ['januari', 1], ['februari', 2], ['maret', 3], ['april', 4],
  ['mei', 5], ['juni', 6], ['juli', 7], ['agustus', 8],
  ['september', 9], ['oktober', 10], ['november', 11], ['desember', 12],
];

function fmtRpAgent(n) {
  return 'Rp' + fmtInt(n).replace(/,/g, '.');
}

function fmtNumAgent(n) {
  return fmtInt(n).replace(/,/g, '.');
}

function periodLabel(dateFrom, dateTo) {
  if (dateFrom === dateTo) return dateFrom;
  return `${dateFrom} s/d ${dateTo}`;
}

function filterLabel(contextFilter) {
  const cf = contextFilter || {};
  const parts = [];
  if (cf.date_from || cf.date_to) {
    parts.push(`periode ${periodLabel(cf.date_from || '', cf.date_to || '')}`);
  }
  if (cf.kategori) parts.push(`kategori ${cf.kategori}`);
  if (cf.kanal) parts.push(`kanal ${cf.kanal}`);
  return parts.length ? parts.join(', ') : 'seluruh dataset';
}

function parseMonthYear(text) {
  let t = String(text).toLowerCase().trim();
  for (const [name, num] of BULAN_ID_ENTRIES) {
    const m = new RegExp(`\\b${name}\\s+(\\d{4})\\b`).exec(t);
    if (m) {
      const year = parseInt(m[1], 10);
      const lastDay = daysInMonth(year, num);
      return [
        `${padNum(year, 4)}-${padNum(num, 2)}-01`,
        `${padNum(year, 4)}-${padNum(num, 2)}-${padNum(lastDay, 2)}`,
      ];
    }
  }
  let m = /\b(\d{4})-(\d{2})\b/.exec(t);
  if (m) {
    const year = parseInt(m[1], 10), month = parseInt(m[2], 10);
    if (month >= 1 && month <= 12) {
      const lastDay = daysInMonth(year, month);
      return [
        `${padNum(year, 4)}-${padNum(month, 2)}-01`,
        `${padNum(year, 4)}-${padNum(month, 2)}-${padNum(lastDay, 2)}`,
      ];
    }
  }
  m = /\b(\d{1,2})\/(\d{4})\b/.exec(t);
  if (m) {
    const month = parseInt(m[1], 10), year = parseInt(m[2], 10);
    if (month >= 1 && month <= 12) {
      const lastDay = daysInMonth(year, month);
      return [
        `${padNum(year, 4)}-${padNum(month, 2)}-01`,
        `${padNum(year, 4)}-${padNum(month, 2)}-${padNum(lastDay, 2)}`,
      ];
    }
  }
  return null;
}

function parseTwoMonths(text) {
  const textLow = String(text).toLowerCase();
  const found = [];
  const capturedMonthPositions = new Set();

  // Pass 1: exact "month_name year" pairs
  for (const [name, num] of BULAN_ID_ENTRIES) {
    const re = new RegExp(`\\b${name}\\s+(\\d{4})\\b`, 'g');
    let m;
    while ((m = re.exec(textLow)) !== null) {
      const year = parseInt(m[1], 10);
      const lastDay = daysInMonth(year, num);
      found.push({
        pos: m.index,
        df: `${padNum(year, 4)}-${padNum(num, 2)}-01`,
        dt: `${padNum(year, 4)}-${padNum(num, 2)}-${padNum(lastDay, 2)}`,
      });
      capturedMonthPositions.add(m.index);
    }
  }

  // Pass 2: ISO YYYY-MM pairs
  const isoRe = /\b(\d{4})-(\d{2})\b/g;
  let m;
  while ((m = isoRe.exec(textLow)) !== null) {
    const year = parseInt(m[1], 10), month = parseInt(m[2], 10);
    if (month >= 1 && month <= 12) {
      const lastDay = daysInMonth(year, month);
      found.push({
        pos: m.index,
        df: `${padNum(year, 4)}-${padNum(month, 2)}-01`,
        dt: `${padNum(year, 4)}-${padNum(month, 2)}-${padNum(lastDay, 2)}`,
      });
    }
  }

  // Pass 3: standalone month names — borrow nearest year
  const yearTokens = [];
  const yRe = /\b(\d{4})\b/g;
  while ((m = yRe.exec(textLow)) !== null) {
    const y = parseInt(m[1], 10);
    if (y >= 2020 && y <= 2099) yearTokens.push({ pos: m.index, year: y });
  }

  for (const [name, num] of BULAN_ID_ENTRIES) {
    const re = new RegExp(`\\b${name}\\b`, 'g');
    while ((m = re.exec(textLow)) !== null) {
      const pos = m.index;
      if (capturedMonthPositions.has(pos)) continue;
      if (yearTokens.length) {
        let nearest = yearTokens[0];
        for (const t of yearTokens) {
          if (Math.abs(t.pos - pos) < Math.abs(nearest.pos - pos)) nearest = t;
        }
        const year = nearest.year;
        const lastDay = daysInMonth(year, num);
        found.push({
          pos: pos,
          df: `${padNum(year, 4)}-${padNum(num, 2)}-01`,
          dt: `${padNum(year, 4)}-${padNum(num, 2)}-${padNum(lastDay, 2)}`,
        });
      }
    }
  }

  found.sort((a, b) => a.pos - b.pos);
  const unique = [];
  const seen = new Set();
  for (const f of found) {
    const key = `${f.df}|${f.dt}`;
    if (!seen.has(key)) {
      seen.add(key);
      unique.push([f.df, f.dt]);
    }
  }
  if (unique.length >= 2) return [unique[0], unique[1]];
  return null;
}

function extractTopN(text, defaultVal = 5) {
  const textLow = String(text).toLowerCase();
  const m = /\b(\d+)\b/.exec(textLow);
  if (m) {
    const n = parseInt(m[1], 10);
    if (n >= 1 && n <= 50) return n;
  }
  const wordMap = {
    satu: 1, dua: 2, tiga: 3, empat: 4, lima: 5,
    enam: 6, tujuh: 7, delapan: 8, sembilan: 9, sepuluh: 10,
  };
  for (const [word, val] of Object.entries(wordMap)) {
    if (new RegExp(`\\b${word}\\b`).test(textLow)) return val;
  }
  return defaultVal;
}

function classifyQuestion(text) {
  const t = String(text).toLowerCase().trim();

  const compareKw = ['banding', 'kompar', 'dibanding', 'versus', ' vs ',
    'periode 1', 'periode 2', 'antara bulan', 'bandingkan'];
  if (compareKw.some(kw => t.includes(kw)) && parseTwoMonths(t)) {
    return 'perbandingan_periode';
  }

  const trendKw = ['tren', 'trend', 'grafik', 'perkembangan', 'evolusi',
    'naik turun', 'dari waktu ke waktu', 'per bulan', 'per hari',
    'tiap bulan', 'setiap bulan', 'tiap hari', 'setiap hari',
    'bulanan', 'harian', 'time series'];
  if (trendKw.some(kw => t.includes(kw))) return 'tren_penjualan';

  const productKw = ['produk', 'terlaris', 'best seller', 'paling laku',
    'paling banyak', 'ranking produk', 'urutan produk'];
  if (productKw.some(kw => t.includes(kw))) return 'top_products';

  const categoryKw = ['kategori', 'kontribusi', 'segmen', 'jenis produk', 'kelompok'];
  if (categoryKw.some(kw => t.includes(kw))) return 'kontribusi_kategori';

  const unitKw = ['unit', 'jumlah terjual', 'banyak terjual', 'item terjual',
    'berapa item', 'berapa unit'];
  if (unitKw.some(kw => t.includes(kw))) return 'jumlah_unit';

  const trxKw = ['transaksi', 'berapa kali', 'frekuensi', 'jumlah order',
    'jumlah pembelian', 'berapa order'];
  if (trxKw.some(kw => t.includes(kw))) return 'jumlah_transaksi';

  const revenueKw = ['omzet', 'omset', 'total penjualan', 'pendapatan', 'pemasukan',
    'revenue', 'berapa penjualan', 'penjualan', 'hasil penjualan'];
  if (revenueKw.some(kw => t.includes(kw))) return 'total_penjualan';

  return 'unsupported';
}

const FOLLOWUP_BASE = {
  total_penjualan: [
    'Produk apa yang paling banyak terjual?',
    'Apa kontribusi penjualan setiap kategori?',
  ],
  jumlah_transaksi: [
    'Berapa total penjualan pada periode yang sama?',
    'Produk apa yang paling banyak terjual berdasarkan unit?',
  ],
  jumlah_unit: [
    'Berapa total penjualan (omzet) pada periode yang sama?',
    'Apa 5 produk terlaris berdasarkan total penjualan?',
  ],
  top_products: [
    'Apa kontribusi penjualan setiap kategori?',
    'Bagaimana tren penjualan bulanan?',
  ],
  tren_penjualan: [
    'Berapa total penjualan secara keseluruhan?',
    'Produk apa yang paling banyak terjual?',
  ],
  kontribusi_kategori: [
    'Apa 5 produk terlaris berdasarkan unit terjual?',
    'Bagaimana tren penjualan bulanan?',
  ],
  perbandingan_periode: [
    'Berapa total penjualan secara keseluruhan?',
    'Produk apa yang paling banyak terjual?',
  ],
  unsupported: [
    'Berapa total penjualan (omzet)?',
    'Apa 5 produk terlaris berdasarkan unit terjual?',
  ],
};

function buildFollowup(intent, result, period) {
  const suggestions = {};
  for (const [k, v] of Object.entries(FOLLOWUP_BASE)) suggestions[k] = v.slice();
  if (period && ['total_penjualan', 'jumlah_transaksi', 'jumlah_unit'].includes(intent)) {
    const monthStr = period[0].slice(0, 7);
    suggestions[intent][1] = `Apa 5 produk terlaris pada ${monthStr}?`;
  }
  return suggestions[intent] || suggestions.unsupported;
}

function runRuleAgent(question, contextFilter) {
  if (!_active_rows || _active_rows.length === 0) {
    return {
      answer: 'Belum ada dataset yang dimuat. Silakan muat dataset terlebih dahulu.',
      steps: [],
      followup: [],
      data_ready: false,
    };
  }

  const meta = _dataset_meta || {};
  const cf = contextFilter || {};
  const qOriginal = String(question).trim();
  const qLow = qOriginal.toLowerCase();

  const period = parseMonthYear(qLow);

  let df, dt;
  if (period) {
    df = period[0];
    dt = period[1];
  } else {
    df = cf.date_from || null;
    dt = cf.date_to || null;
  }

  const kategori = cf.kategori || null;
  const kanal = cf.kanal || null;

  const periodDesc = periodLabel(df || meta.date_min || '', dt || meta.date_max || '');
  const filterDesc = [];
  if (period) filterDesc.push(`periode ${periodDesc}`);
  else filterDesc.push(`filter aktif (${periodDesc})`);
  if (kategori) filterDesc.push(`kategori ${kategori}`);
  if (kanal) filterDesc.push(`kanal ${kanal}`);
  const filterStr = filterDesc.join(', ');

  const intent = classifyQuestion(qLow);
  let steps = [{
    function: intent,
    params: { date_from: df, date_to: dt, kategori: kategori, kanal: kanal },
  }];

  let answer = '';
  let followup = [];

  if (intent === 'total_penjualan') {
    const r = getSalesSummary(_active_rows, df, dt, kategori, kanal);
    if (!r.has_data) {
      answer = `Tidak ada data penjualan untuk ${filterStr}.`;
    } else {
      answer =
        `Total penjualan (omzet setelah diskon) untuk ${filterStr} ` +
        `adalah **${fmtRpAgent(r.total_penjualan)}**. ` +
        `Diperoleh dari ${fmtNumAgent(r.jumlah_transaksi)} transaksi unik ` +
        `dengan ${fmtNumAgent(r.jumlah_unit)} unit terjual. ` +
        `Rata-rata nilai per transaksi: ${fmtRpAgent(pyRound(r.rata_rata_transaksi))}.`;
    }
    followup = buildFollowup(intent, r, period);

  } else if (intent === 'jumlah_transaksi') {
    const r = getSalesSummary(_active_rows, df, dt, kategori, kanal);
    if (!r.has_data) {
      answer = `Tidak ada data transaksi untuk ${filterStr}.`;
    } else {
      answer =
        `Jumlah transaksi unik untuk ${filterStr} ` +
        `adalah **${fmtNumAgent(r.jumlah_transaksi)}** transaksi. ` +
        `Total penjualan pada periode ini: ${fmtRpAgent(r.total_penjualan)}. ` +
        `Total unit terjual: ${fmtNumAgent(r.jumlah_unit)} unit.`;
    }
    followup = buildFollowup(intent, r, period);

  } else if (intent === 'jumlah_unit') {
    const r = getSalesSummary(_active_rows, df, dt, kategori, kanal);
    if (!r.has_data) {
      answer = `Tidak ada data unit terjual untuk ${filterStr}.`;
    } else {
      answer =
        `Jumlah unit terjual untuk ${filterStr} ` +
        `adalah **${fmtNumAgent(r.jumlah_unit)}** unit. ` +
        `Angka ini berasal dari ${fmtNumAgent(r.jumlah_transaksi)} transaksi unik ` +
        `dengan total penjualan ${fmtRpAgent(r.total_penjualan)}.`;
    }
    followup = buildFollowup(intent, r, period);

  } else if (intent === 'top_products') {
    const by = ['omzet', 'pendapatan', 'total penjualan', 'penjualan terbesar']
      .some(kw => qLow.includes(kw)) ? 'penjualan' : 'unit';
    const topN = extractTopN(qLow, 5);
    const r = getTopProducts(_active_rows, topN, df, dt, kategori, kanal, by);
    const products = r.products || [];
    const sortLabel = by === 'penjualan' ? 'total penjualan' : 'jumlah unit terjual';
    if (!products.length) {
      answer = `Tidak ada data produk untuk ${filterStr}.`;
    } else {
      const lines = [`**${topN} produk terlaris** berdasarkan ${sortLabel} (${filterStr}):`];
      products.forEach((p, idx) => {
        lines.push(
          `${idx + 1}. ${p.nama_produk} — ` +
          `${fmtNumAgent(p.jumlah_unit)} unit, ` +
          `${fmtRpAgent(p.total_penjualan)}`
        );
      });
      answer = lines.join('\n');
    }
    followup = buildFollowup(intent, r, period);

  } else if (intent === 'tren_penjualan') {
    const gran = ['harian', 'per hari', 'setiap hari', 'tiap hari']
      .some(kw => qLow.includes(kw)) ? 'harian' : 'bulanan';
    const r = getSalesTrend(_active_rows, gran, df, dt, kategori, kanal);
    const trend = r.trend || [];
    const granLabel = gran === 'harian' ? 'harian' : 'bulanan';
    if (!trend.length) {
      answer = `Tidak ada data tren ${granLabel} untuk ${filterStr}.`;
    } else {
      let topP = trend[0];
      let botP = trend[0];
      let totalAll = 0;
      for (const x of trend) {
        if (x.total_penjualan > topP.total_penjualan) topP = x;
        if (x.total_penjualan < botP.total_penjualan) botP = x;
        totalAll += x.total_penjualan;
      }
      answer =
        `Tren penjualan **${granLabel}** (${filterStr}):\n` +
        `- Total ${trend.length} periode data ditemukan.\n` +
        `- Penjualan tertinggi: **${fmtRpAgent(topP.total_penjualan)}** ` +
        `pada ${topP.periode} (${fmtNumAgent(topP.jumlah_transaksi)} transaksi).\n` +
        `- Penjualan terendah: **${fmtRpAgent(botP.total_penjualan)}** ` +
        `pada ${botP.periode}.\n` +
        `- Total keseluruhan periode: ${fmtRpAgent(totalAll)}.\n` +
        `Lihat grafik Tren Penjualan di halaman Dashboard untuk visualisasi lengkap.`;
    }
    followup = buildFollowup(intent, r, period);

  } else if (intent === 'kontribusi_kategori') {
    const r = getCategoryContribution(_active_rows, df, dt, kategori, kanal);
    const cats = r.categories || [];
    const grand = r.grand_total ?? 0;
    if (!cats.length) {
      answer = `Tidak ada data kategori untuk ${filterStr}.`;
    } else {
      const lines = [`**Kontribusi kategori** terhadap total penjualan (${filterStr}):`];
      for (const c of cats) {
        const pctStrVal = grand === 0
          ? '0'
          : (Number.isInteger(c.persen) ? c.persen.toFixed(1) : String(c.persen));
        lines.push(`- ${c.kategori}: ${fmtRpAgent(c.total_penjualan)} (${pctStrVal}%)`);
      }
      lines.push(`\nTotal keseluruhan: ${fmtRpAgent(grand)}.`);
      answer = lines.join('\n');
    }
    followup = buildFollowup(intent, r, period);

  } else if (intent === 'perbandingan_periode') {
    const two = parseTwoMonths(qLow);
    if (!two) {
      answer =
        'Untuk perbandingan periode, sebutkan dua bulan secara eksplisit. ' +
        'Contoh: "Bandingkan penjualan Agustus 2026 dan September 2026."';
      followup = buildFollowup('unsupported', {}, null);
    } else {
      const [[df1, dt1], [df2, dt2]] = two;
      const r = comparePeriods(_active_rows, df1, dt1, df2, dt2, kategori, kanal);
      const p1d = r.periode_1.data;
      const p2d = r.periode_2.data;
      const ch = r.perubahan;

      const pctStr = val => {
        if (val === null || val === undefined || typeof val === 'string') return 'tidak tersedia';
        const sign = val >= 0 ? '+' : '';
        return `${sign}${val.toFixed(2)}%`;
      };
      const valStr = (d, key, fmtFn) => (d ? fmtFn(d[key]) : 'tidak ada data');

      const p1Label = periodLabel(df1, dt1);
      const p2Label = periodLabel(df2, dt2);

      answer =
        `**Perbandingan penjualan**: ${p1Label} vs ${p2Label}` +
        (kategori ? ` (kategori: ${kategori})` : '') +
        (kanal ? ` (kanal: ${kanal})` : '') +
        '\n\n' +
        `**Total Penjualan:**\n` +
        `- Periode 1 (${p1Label}): ${valStr(p1d, 'total_penjualan', fmtRpAgent)}\n` +
        `- Periode 2 (${p2Label}): ${valStr(p2d, 'total_penjualan', fmtRpAgent)}\n` +
        `- Perubahan: ${pctStr(ch.total_penjualan)}\n\n` +
        `**Jumlah Transaksi Unik:**\n` +
        `- Periode 1: ${valStr(p1d, 'jumlah_transaksi', fmtNumAgent)}\n` +
        `- Periode 2: ${valStr(p2d, 'jumlah_transaksi', fmtNumAgent)}\n` +
        `- Perubahan: ${pctStr(ch.jumlah_transaksi)}\n\n` +
        `**Jumlah Unit Terjual:**\n` +
        `- Periode 1: ${valStr(p1d, 'jumlah_unit', fmtNumAgent)}\n` +
        `- Periode 2: ${valStr(p2d, 'jumlah_unit', fmtNumAgent)}\n` +
        `- Perubahan: ${pctStr(ch.jumlah_unit)}`;

      if (!p1d || !p2d) {
        answer += '\n\n⚠️ Salah satu periode tidak memiliki data dalam dataset.';
      }
      followup = buildFollowup(intent, r, null);
    }

  } else {
    answer =
      'Maaf, pertanyaan ini belum didukung oleh asisten berbasis aturan. ' +
      'Berikut jenis pertanyaan yang dapat dijawab:\n' +
      '- **Total penjualan / omzet**: "Berapa total penjualan Agustus 2026?"\n' +
      '- **Jumlah transaksi**: "Berapa transaksi bulan Juli 2026?"\n' +
      '- **Jumlah unit terjual**: "Berapa unit terjual bulan September 2026?"\n' +
      '- **Produk terlaris**: "Apa 5 produk terlaris berdasarkan unit?"\n' +
      '- **Tren penjualan**: "Bagaimana tren penjualan bulanan?"\n' +
      '- **Kontribusi kategori**: "Apa kontribusi setiap kategori?"\n' +
      '- **Perbandingan periode**: "Bandingkan penjualan Agustus dan September 2026."';
    followup = buildFollowup('unsupported', {}, null);
    steps = [];
  }

  return {
    answer: answer,
    steps: steps,
    followup: followup,
    data_ready: true,
  };
}

/* ── Export helpers ───────────────────────────────────────────────────────── */
function csvEscapeField(value) {
  const s = (value === null || value === undefined) ? '' : String(value);
  if (/[",\r\n]/.test(s)) {
    return '"' + s.replace(/"/g, '""') + '"';
  }
  return s;
}

function exportCsv(rows) {
  const lines = [REQUIRED_COLS.map(csvEscapeField).join(',')];
  for (const r of rows) {
    lines.push(REQUIRED_COLS.map(c => csvEscapeField(r[c])).join(','));
  }
  return '\ufeff' + lines.join('\r\n') + '\r\n';
}

function formatTimestamp(d) {
  const p = n => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ` +
         `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

function exportSummaryTxt(summary, filters) {
  const hasKey = k => Object.prototype.hasOwnProperty.call(filters, k);
  const pyVal = (k, dflt) => {
    if (!hasKey(k)) return dflt;
    const v = filters[k];
    return (v === null || v === undefined) ? 'None' : String(v);
  };
  const total = Number(summary.total_penjualan ?? 0);
  const trx = Number(summary.jumlah_transaksi ?? 0);
  const units = Number(summary.jumlah_unit ?? 0);
  const avg = Number(summary.rata_rata_transaksi ?? 0);

  const lines = [
    '=== Ringkasan Analisis Penjualan ===',
    'Toko        : Kedai Rasa Kita',
    'Status data : Data Simulasi (bukan transaksi usaha nyata)',
    `Periode     : ${pyVal('date_from', '—')} s/d ${pyVal('date_to', '—')}`,
    `Kategori    : ${filters.kategori || 'Semua'}`,
    `Kanal       : ${filters.kanal || 'Semua'}`,
    '',
    `Total Penjualan (setelah diskon) : Rp${fmtCommaNumber(total)}`,
    `Jumlah Transaksi Unik            : ${trx}`,
    `Jumlah Unit Terjual              : ${units}`,
    `Rata-rata Nilai Transaksi        : Rp${fmtCommaNumber(pyRound(avg, 0))}`,
    '',
    'Catatan: Total penjualan adalah pendapatan kotor setelah diskon.',
    '         Angka ini BUKAN laba karena biaya produksi tidak tersedia.',
    '',
    `Diekspor pada: ${formatTimestamp(new Date())}`,
  ];
  return lines.join('\n');
}

/* ── Ekspor modul untuk pengujian (tidak memengaruhi browser) ────────────── */
if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    REQUIRED_COLS, MAX_UPLOAD_BYTES, DEFAULT_CSV_PATH, DEFAULT_CSV_URL,
    parseCsvBytes, buildMeta, processCsvBytes, applyFilters,
    getSalesSummary, getTopProducts, getSalesTrend, getCategoryContribution,
    comparePeriods, runRuleAgent, setActiveDataset, exportCsv, exportSummaryTxt,
    parseMonthYear, parseTwoMonths, extractTopN, classifyQuestion, buildFollowup,
    pyRound, fmtRpAgent, fmtNumAgent,
  };
}

/* ═══════════════════════════════════════════════════════════════════════════
   FRONTEND / UI (hanya berjalan di browser)
   ═══════════════════════════════════════════════════════════════════════════ */
if (typeof document !== 'undefined') {

/* ─── State ───────────────────────────────────────────────────────────────── */
let state = {
  meta: null,
  rows: [],
  filter: { date_from: '', date_to: '', kategori: '', kanal: '' },
  dataPage: 1,
  dataPageSize: 50,
  dataSearch: '',
  chatHistory: [],
};

/* ─── Utility ─────────────────────────────────────────────────────────────── */
const $ = id => document.getElementById(id);
const fmt = n => new Intl.NumberFormat('id-ID').format(n);
const fmtRp = n => 'Rp' + fmt(n);
const fmtPct = v => typeof v === 'number' ? v.toFixed(2) + '%' : String(v);
const esc = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

function showToast(msg, type = 'info') {
  const d = document.createElement('div');
  d.style.cssText = `position:fixed;bottom:1.2rem;right:1.2rem;z-index:9999;
    padding:.55rem 1rem;border-radius:8px;font-size:.82rem;font-weight:600;
    background:${type === 'ok' ? '#16a34a' : type === 'err' ? '#dc2626' : '#3b82d4'};color:#fff;
    box-shadow:0 2px 8px #0003;max-width:320px;`;
  d.textContent = msg;
  document.body.appendChild(d);
  setTimeout(() => d.remove(), 4000);
}

/* ─── Navigation ──────────────────────────────────────────────────────────── */
document.querySelectorAll('nav button').forEach(btn => {
  btn.addEventListener('click', () => {
    document.querySelectorAll('nav button').forEach(b => b.classList.remove('active'));
    document.querySelectorAll('.page').forEach(p => p.classList.remove('active'));
    btn.classList.add('active');
    $(`page-${btn.dataset.page}`).classList.add('active');
    if (btn.dataset.page === 'data') refreshDataTable();
  });
});

/* ─── Load default CSV (relatif, aman untuk GitHub Pages) ─────────────────── */
function decodeBase64ToBytes(b64) {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes;
}

function getEmbeddedDefaultCsv() {
  const b64 = (typeof window !== 'undefined' && window.__SALES_INSIGHT_DEFAULT_CSV_B64) ||
    (typeof globalThis !== 'undefined' && globalThis.__SALES_INSIGHT_DEFAULT_CSV_B64);
  if (!b64) return null;
  try { return decodeBase64ToBytes(b64); } catch (_) { return null; }
}

async function fetchDefaultCsv() {
  try {
    const resp = await fetch(DEFAULT_CSV_URL);
    if (resp.ok) {
      const buf = await resp.arrayBuffer();
      return processCsvBytes(buf);
    }
  } catch (e) {
    // Misalnya saat index.html dibuka langsung via file:// (fetch diblokir browser)
  }
  // Fallback data contoh tertanam agar tetap berfungsi di file:// / hosting statis
  const fallback = getEmbeddedDefaultCsv();
  if (fallback) return processCsvBytes(fallback.buffer);
  return { ok: false, errors: [`File default tidak ditemukan: ${DEFAULT_CSV_PATH}`] };
}

$('btn-load-default').addEventListener('click', async () => {
  $('btn-load-default').textContent = 'Memuat...';
  $('btn-load-default').disabled = true;
  try {
    const r = await fetchDefaultCsv();
    if (r.ok) {
      onDataLoaded(r.meta, r.rows);
      showToast('Data contoh berhasil dimuat.', 'ok');
    } else {
      showValidationErrors(r.errors);
    }
  } catch (e) {
    showToast('Gagal: ' + e.message, 'err');
  } finally {
    $('btn-load-default').textContent = 'Gunakan Data Contoh';
    $('btn-load-default').disabled = false;
  }
});

/* ─── Upload CSV (FileReader, client-side) ────────────────────────────────── */
$('btn-upload-trigger').addEventListener('click', () => $('csv-file-input').click());
$('csv-file-input').addEventListener('change', e => {
  const input = e.target;
  const file = input.files[0];
  if (!file) return;
  if (file.size > MAX_UPLOAD_BYTES) {
    showToast('File terlalu besar (maks 5 MB).', 'err');
    input.value = '';
    return;
  }
  const reader = new FileReader();
  reader.onload = () => {
    try {
      const r = processCsvBytes(reader.result);
      if (r.ok) {
        onDataLoaded(r.meta, r.rows);
        showToast('Dataset berhasil diunggah dan divalidasi.', 'ok');
      } else {
        showValidationErrors(r.errors);
      }
    } catch (err) {
      showToast('Gagal unggah: ' + err.message, 'err');
    } finally {
      input.value = '';
    }
  };
  reader.onerror = () => {
    showToast('Gagal unggah: ' + (reader.error && reader.error.message ? reader.error.message : 'tidak dapat membaca file'), 'err');
    input.value = '';
  };
  reader.readAsArrayBuffer(file);
});

function showValidationErrors(errors) {
  const panel = $('validation-panel');
  const list = $('validation-list');
  panel.classList.remove('hide');
  list.innerHTML = errors.map(e => `<div>• ${esc(e)}</div>`).join('');
  // keep previous dataset
}

function onDataLoaded(meta, rows) {
  $('validation-panel').classList.add('hide');
  state.meta = meta;
  state.rows = rows || [];
  setActiveDataset(state.rows, meta);
  $('ds-status').textContent = 'Dimuat ✓';
  $('ds-status').className = 'ds-status loaded';
  $('ds-info').textContent =
    `${fmt(meta.total_rows)} baris · ${meta.date_min} s/d ${meta.date_max}`;

  // populate filter dropdowns
  const fKat = $('f-kategori');
  const fKan = $('f-kanal');
  fKat.innerHTML = '<option value="">Semua Kategori</option>' +
    meta.categories.map(c => `<option value="${esc(c)}">${esc(c)}</option>`).join('');
  fKan.innerHTML = '<option value="">Semua Kanal</option>' +
    meta.channels.map(c => `<option value="${esc(c)}">${esc(c)}</option>`).join('');

  // set default filter dates
  $('f-date-from').value = meta.date_min;
  $('f-date-to').value = meta.date_max;
  state.filter.date_from = meta.date_min;
  state.filter.date_to = meta.date_max;

  // update data readiness badge and assistant status
  updateDataBadge(true);

  refreshAll();
}

/* ─── Filter ──────────────────────────────────────────────────────────────── */
$('btn-apply-filter').addEventListener('click', applyFilter);
$('btn-reset-filter').addEventListener('click', () => {
  if (!state.meta) return;
  $('f-date-from').value = state.meta.date_min;
  $('f-date-to').value = state.meta.date_max;
  $('f-kategori').value = '';
  $('f-kanal').value = '';
  applyFilter();
});

function applyFilter() {
  state.filter = {
    date_from: $('f-date-from').value,
    date_to: $('f-date-to').value,
    kategori: $('f-kategori').value,
    kanal: $('f-kanal').value,
  };
  refreshAll();
}

function refreshAll() {
  if (!state.meta) return;
  loadMetrics();
  loadTrend();
  loadTopProducts();
  loadCategories();
}

/* ─── Metrics ─────────────────────────────────────────────────────────────── */
function loadMetrics() {
  ['m-total', 'm-trx', 'm-units', 'm-avg'].forEach(id => {
    const el = $(id); el.textContent = '…';
  });
  try {
    const r = getSalesSummary(
      state.rows,
      state.filter.date_from, state.filter.date_to,
      state.filter.kategori, state.filter.kanal
    );
    if (!r.has_data) {
      ['m-total', 'm-trx', 'm-units', 'm-avg'].forEach(id => $(id).textContent = '—');
      return;
    }
    $('m-total').textContent = fmtRp(r.total_penjualan);
    $('m-trx').textContent = fmt(r.jumlah_transaksi);
    $('m-units').textContent = fmt(r.jumlah_unit);
    $('m-avg').textContent = fmtRp(Math.round(r.rata_rata_transaksi));
  } catch (e) { console.error('loadMetrics', e); }
}

/* ─── Tooltip ─────────────────────────────────────────────────────────────── */
const tooltip = $('chart-tooltip');
function showTip(e, text) {
  tooltip.textContent = text;
  tooltip.style.opacity = '1';
  moveTip(e);
}
function moveTip(e) {
  tooltip.style.left = (e.clientX + 14) + 'px';
  tooltip.style.top = (e.clientY - 28) + 'px';
}
function hideTip() { tooltip.style.opacity = '0'; }

/* ─── Chart helpers ───────────────────────────────────────────────────────── */
const COLORS = ['#3b82d4', '#7c5cd8', '#16a34a', '#d97706', '#dc2626', '#0891b2', '#be185d'];

function svgEl(tag, attrs = {}) {
  const el = document.createElementNS('http://www.w3.org/2000/svg', tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
  return el;
}

/* ── LINE CHART (trend) ───────────────────────────────────────────────────── */
function drawLineChart(svgId, data, xKey, yKey, color = '#3b82d4') {
  const svg = $(svgId);
  svg.innerHTML = '';
  if (!data || !data.length) { svg.innerHTML = '<text x="50%" y="50%" text-anchor="middle" fill="#9ca3af" font-size="13">Tidak ada data</text>'; return; }

  const W = svg.parentElement.clientWidth || 600;
  const H = 200;
  const PAD = { t: 20, r: 20, b: 52, l: 72 };
  const cW = W - PAD.l - PAD.r;
  const cH = H - PAD.t - PAD.b;

  svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
  svg.setAttribute('height', H);

  const vals = data.map(d => d[yKey]);
  const maxV = Math.max(...vals) || 1;
  const minV = Math.min(0, Math.min(...vals));

  // grid
  const ticks = 4;
  for (let i = 0; i <= ticks; i++) {
    const y = PAD.t + cH - (i / ticks) * cH;
    const v = minV + (maxV - minV) * (i / ticks);
    const line = svgEl('line', { x1: PAD.l, x2: PAD.l + cW, y1: y, y2: y, stroke: '#e5e7eb', 'stroke-width': '1' });
    svg.appendChild(line);
    const txt = svgEl('text', { x: PAD.l - 6, y: y + 4, 'text-anchor': 'end', fill: '#9ca3af', 'font-size': '10' });
    txt.textContent = fmtRp(Math.round(v));
    svg.appendChild(txt);
  }

  // x-labels (sample every nth)
  const maxLabels = Math.floor(cW / 50);
  const step = Math.max(1, Math.ceil(data.length / maxLabels));

  // polyline points
  const pts = data.map((d, i) => {
    const x = PAD.l + (i / (data.length - 1 || 1)) * cW;
    const y = PAD.t + cH - ((d[yKey] - minV) / (maxV - minV || 1)) * cH;
    return [x, y];
  });

  // area fill
  const areaPath = `M${pts[0][0]},${PAD.t + cH} ` +
    pts.map(([x, y]) => `L${x},${y}`).join(' ') +
    ` L${pts[pts.length - 1][0]},${PAD.t + cH} Z`;
  const areaEl = svgEl('path', { d: areaPath, fill: color + '22', stroke: 'none' });
  svg.appendChild(areaEl);

  // line
  const lineEl = svgEl('polyline', {
    points: pts.map(([x, y]) => `${x},${y}`).join(' '),
    fill: 'none', stroke: color, 'stroke-width': '2', 'stroke-linejoin': 'round',
  });
  svg.appendChild(lineEl);

  // dots + tooltips
  data.forEach((d, i) => {
    const [x, y] = pts[i];
    // x-label
    if (i % step === 0 || i === data.length - 1) {
      const xt = svgEl('text', { x: x, y: H - PAD.b + 14, 'text-anchor': 'middle', fill: '#9ca3af', 'font-size': '9', transform: `rotate(-30,${x},${H - PAD.b + 14})` });
      xt.textContent = d[xKey];
      svg.appendChild(xt);
    }
    const dot = svgEl('circle', { cx: x, cy: y, r: '4', fill: color, stroke: '#fff', 'stroke-width': '1.5', cursor: 'pointer' });
    dot.addEventListener('mouseenter', e => showTip(e, `${d[xKey]}: ${fmtRp(d[yKey])}`));
    dot.addEventListener('mousemove', moveTip);
    dot.addEventListener('mouseleave', hideTip);
    svg.appendChild(dot);
  });
}

/* ── BAR CHART (products) ─────────────────────────────────────────────────── */
function drawBarChart(svgId, data, labelKey, valueKey, color = '#7c5cd8') {
  const svg = $(svgId);
  svg.innerHTML = '';
  if (!data || !data.length) { svg.innerHTML = '<text x="50%" y="50%" text-anchor="middle" fill="#9ca3af" font-size="13">Tidak ada data</text>'; return; }

  const W = svg.parentElement.clientWidth || 380;
  const H = 200;
  const PAD = { t: 10, r: 20, b: 20, l: 130 };
  const cW = W - PAD.l - PAD.r;
  const cH = H - PAD.t - PAD.b;

  svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
  svg.setAttribute('height', H);

  const maxV = Math.max(...data.map(d => d[valueKey])) || 1;
  const barH = Math.max(4, (cH / data.length) - 6);

  data.forEach((d, i) => {
    const y = PAD.t + i * (cH / data.length) + (cH / data.length - barH) / 2;
    const bW = (d[valueKey] / maxV) * cW;

    // label
    const lbl = svgEl('text', { x: PAD.l - 6, y: y + barH / 2 + 4, 'text-anchor': 'end', fill: '#57606a', 'font-size': '11' });
    lbl.textContent = String(d[labelKey]).length > 18 ? String(d[labelKey]).slice(0, 16) + '…' : d[labelKey];
    svg.appendChild(lbl);

    // bar
    const bar = svgEl('rect', { x: PAD.l, y, width: bW, height: barH, rx: '3', fill: color, cursor: 'pointer' });
    bar.addEventListener('mouseenter', e => showTip(e, `${d[labelKey]}: ${fmt(d[valueKey])}`));
    bar.addEventListener('mousemove', moveTip);
    bar.addEventListener('mouseleave', hideTip);
    svg.appendChild(bar);

    // value label
    const vl = svgEl('text', { x: PAD.l + bW + 4, y: y + barH / 2 + 4, fill: '#57606a', 'font-size': '10' });
    vl.textContent = fmt(d[valueKey]);
    svg.appendChild(vl);
  });
}

/* ── PIE / DONUT CHART (categories) ───────────────────────────────────────── */
function drawPieChart(svgId, data, labelKey, valueKey) {
  const svg = $(svgId);
  svg.innerHTML = '';
  if (!data || !data.length) { svg.innerHTML = '<text x="50%" y="50%" text-anchor="middle" fill="#9ca3af" font-size="13">Tidak ada data</text>'; return; }

  const W = svg.parentElement.clientWidth || 380;
  const H = 200;
  svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
  svg.setAttribute('height', H);

  const cx = W * 0.33, cy = H / 2, r = Math.min(cx, cy) - 16, ri = r * 0.52;
  const total = data.reduce((s, d) => s + d[valueKey], 0) || 1;
  let angle = -Math.PI / 2;

  data.forEach((d, i) => {
    const sweep = (d[valueKey] / total) * 2 * Math.PI;
    const x1 = cx + r * Math.cos(angle), y1 = cy + r * Math.sin(angle);
    angle += sweep;
    const x2 = cx + r * Math.cos(angle), y2 = cy + r * Math.sin(angle);
    const xi1 = cx + ri * Math.cos(angle - sweep), yi1 = cy + ri * Math.sin(angle - sweep);
    const xi2 = cx + ri * Math.cos(angle), yi2 = cy + ri * Math.sin(angle);
    const lg = sweep > Math.PI ? 1 : 0;
    const path = `M${x1},${y1} A${r},${r} 0 ${lg},1 ${x2},${y2} L${xi2},${yi2} A${ri},${ri} 0 ${lg},0 ${xi1},${yi1} Z`;
    const el = svgEl('path', { d: path, fill: COLORS[i % COLORS.length], stroke: '#fff', 'stroke-width': '2', cursor: 'pointer' });
    el.addEventListener('mouseenter', e => showTip(e, `${d[labelKey]}: ${fmtRp(d[valueKey])} (${d.persen}%)`));
    el.addEventListener('mousemove', moveTip);
    el.addEventListener('mouseleave', hideTip);
    svg.appendChild(el);
  });

  // centre text
  const ct = svgEl('text', { x: cx, y: cy + 4, 'text-anchor': 'middle', fill: '#57606a', 'font-size': '11', 'font-weight': '600' });
  ct.textContent = 'Total';
  svg.appendChild(ct);

  // legend
  const legX = W * 0.62, legYStart = H / 2 - (data.length * 18) / 2;
  data.forEach((d, i) => {
    const ly = legYStart + i * 18;
    const box = svgEl('rect', { x: legX, y: ly - 10, width: 12, height: 12, rx: '2', fill: COLORS[i % COLORS.length] });
    svg.appendChild(box);
    const lt = svgEl('text', { x: legX + 16, y: ly, 'font-size': '11', fill: '#57606a' });
    lt.textContent = `${d[labelKey]} (${d.persen}%)`;
    svg.appendChild(lt);
  });
}

/* ─── Trend chart ─────────────────────────────────────────────────────────── */
function loadTrend() {
  const gran = document.querySelector('input[name="granularity"]:checked')?.value || 'harian';
  $('trend-label').textContent = gran === 'harian' ? '(Harian)' : '(Bulanan)';
  try {
    const r = getSalesTrend(
      state.rows, gran,
      state.filter.date_from, state.filter.date_to,
      state.filter.kategori, state.filter.kanal
    );
    const data = r.trend || [];
    drawLineChart('chart-trend', data, 'periode', 'total_penjualan');
    // table
    const tbody = document.querySelector('#tbl-trend tbody');
    tbody.innerHTML = data.map(d =>
      `<tr><td>${esc(d.periode)}</td><td>${fmtRp(d.total_penjualan)}</td><td>${fmt(d.jumlah_transaksi)}</td><td>${fmt(d.jumlah_unit)}</td></tr>`
    ).join('') || '<tr><td colspan="4" style="color:var(--muted);padding:.5rem;">Tidak ada data</td></tr>';
  } catch (e) { console.error('loadTrend', e); }
}

document.querySelectorAll('input[name="granularity"]').forEach(r =>
  r.addEventListener('change', loadTrend));

/* ─── Top products ────────────────────────────────────────────────────────── */
function loadTopProducts() {
  try {
    const r = getTopProducts(
      state.rows, 8,
      state.filter.date_from, state.filter.date_to,
      state.filter.kategori, state.filter.kanal,
      'unit'
    );
    const data = r.products || [];
    drawBarChart('chart-products', data, 'nama_produk', 'jumlah_unit');
    const tbody = document.querySelector('#tbl-products tbody');
    tbody.innerHTML = data.map(d =>
      `<tr><td>${esc(d.nama_produk)}</td><td>${fmt(d.jumlah_unit)}</td><td>${fmtRp(d.total_penjualan)}</td></tr>`
    ).join('') || '<tr><td colspan="3" style="color:var(--muted);">Tidak ada data</td></tr>';
  } catch (e) { console.error('loadTopProducts', e); }
}

/* ─── Category contribution ───────────────────────────────────────────────── */
function loadCategories() {
  try {
    const r = getCategoryContribution(
      state.rows,
      state.filter.date_from, state.filter.date_to,
      state.filter.kategori, state.filter.kanal
    );
    const data = r.categories || [];
    drawPieChart('chart-categories', data, 'kategori', 'total_penjualan');
    const tbody = document.querySelector('#tbl-categories tbody');
    tbody.innerHTML = data.map(d =>
      `<tr><td>${esc(d.kategori)}</td><td>${fmtRp(d.total_penjualan)}</td><td>${d.persen}%</td></tr>`
    ).join('') || '<tr><td colspan="3" style="color:var(--muted);">Tidak ada data</td></tr>';
  } catch (e) { console.error('loadCategories', e); }
}

/* ─── Period comparison ───────────────────────────────────────────────────── */
$('btn-compare').addEventListener('click', () => {
  const body = {
    period1_from: $('p1-from').value,
    period1_to: $('p1-to').value,
    period2_from: $('p2-from').value,
    period2_to: $('p2-to').value,
    kategori: state.filter.kategori || null,
    kanal: state.filter.kanal || null,
  };
  if (!body.period1_from || !body.period1_to || !body.period2_from || !body.period2_to) {
    showToast('Isi semua tanggal periode.', 'err'); return;
  }
  try {
    const r = comparePeriods(
      state.rows,
      body.period1_from, body.period1_to,
      body.period2_from, body.period2_to,
      body.kategori, body.kanal
    );
    renderCompare(r);
  } catch (e) { showToast('Gagal: ' + e.message, 'err'); }
});

function renderCompare(r) {
  const p1 = r.periode_1, p2 = r.periode_2, ch = r.perubahan;
  const d1 = p1.data, d2 = p2.data;

  function cell(label, key, formatFn) {
    const v1 = d1 ? d1[key] : null;
    const v2 = d2 ? d2[key] : null;
    const pct = ch[key];
    const pctNum = typeof pct === 'number' ? pct : null;
    const pctClass = pctNum === null ? 'na' : pctNum >= 0 ? 'up' : 'dn';
    const arrow = pctNum === null ? '' : pctNum >= 0 ? '↑' : '↓';
    const p1Label = d1 ? formatFn(v1) : 'Tidak ada data';
    const p2Label = d2 ? formatFn(v2) : 'Tidak ada data';
    return `
      <div class="compare-cell">
        <div class="cc-label">${esc(label)}</div>
        <div class="cc-vals">
          <span class="cc-v1">${p1Label}</span>
          <span class="cc-arr">→</span>
          <span class="cc-v2">${p2Label}</span>
        </div>
        <div class="cc-pct ${pctClass}">${arrow} ${typeof pct === 'number' ? Math.abs(pct).toFixed(2) + '%' : esc(String(pct))}</div>
      </div>`;
  }

  $('compare-result').innerHTML = `
    <p style="font-size:.8rem;color:var(--muted);margin-bottom:.5rem;">
      Periode 1: <strong>${p1.from} s/d ${p1.to}</strong> &nbsp;|&nbsp;
      Periode 2: <strong>${p2.from} s/d ${p2.to}</strong>
      ${r.filter.kategori ? ' &nbsp;| Kategori: ' + esc(r.filter.kategori) : ''}
      ${r.filter.kanal ? ' &nbsp;| Kanal: ' + esc(r.filter.kanal) : ''}
    </p>
    <div class="compare-grid">
      ${cell('Total Penjualan (Rp)', 'total_penjualan', fmtRp)}
      ${cell('Jumlah Transaksi Unik', 'jumlah_transaksi', fmt)}
      ${cell('Jumlah Unit Terjual', 'jumlah_unit', fmt)}
    </div>`;
}

/* ─── Data table ──────────────────────────────────────────────────────────── */
let searchDebounce;
$('data-search').addEventListener('input', e => {
  clearTimeout(searchDebounce);
  searchDebounce = setTimeout(() => {
    state.dataSearch = e.target.value;
    state.dataPage = 1;
    refreshDataTable();
  }, 300);
});
$('data-page-size').addEventListener('change', e => {
  state.dataPageSize = parseInt(e.target.value);
  state.dataPage = 1;
  refreshDataTable();
});

function refreshDataTable() {
  if (!state.meta) return;
  try {
    const page = Math.max(1, parseInt(state.dataPage, 10) || 1);
    const pageSize = Math.min(100, Math.max(1, parseInt(state.dataPageSize, 10) || 50));
    let filtered = applyFilters(
      state.rows,
      state.filter.date_from, state.filter.date_to,
      state.filter.kategori, state.filter.kanal
    );
    const search = String(state.dataSearch || '').toLowerCase();
    if (search) {
      filtered = filtered.filter(r =>
        Object.values(r).some(v => String(v).toLowerCase().includes(search))
      );
    }
    const total = filtered.length;
    const start = (page - 1) * pageSize;
    const pageRows = filtered.slice(start, start + pageSize);
    const r = {
      rows: pageRows,
      total: total,
      page: page,
      page_size: pageSize,
      total_pages: total ? Math.ceil(total / pageSize) : 1,
    };

    const tbody = $('data-tbody');
    tbody.innerHTML = r.rows.map(row => `
      <tr>
        <td>${esc(row.id_transaksi)}</td>
        <td>${esc(row.tanggal)}</td>
        <td>${esc(row.id_produk)}</td>
        <td>${esc(row.nama_produk)}</td>
        <td>${esc(row.kategori)}</td>
        <td style="text-align:right">${fmt(row.jumlah)}</td>
        <td style="text-align:right">${fmtRp(row.harga_satuan)}</td>
        <td style="text-align:right">${fmtRp(row.diskon)}</td>
        <td style="text-align:right">${fmtRp(row.total_penjualan)}</td>
        <td>${esc(row.kanal_penjualan)}</td>
        <td>${esc(row.metode_pembayaran)}</td>
      </tr>`).join('') ||
      '<tr><td colspan="11" style="text-align:center;padding:1rem;color:var(--muted);">Tidak ada data</td></tr>';

    $('data-row-info').textContent = `${fmt(r.total)} baris ditemukan`;

    // pagination
    const pg = $('pagination');
    pg.innerHTML = '';
    $('pagination-info').textContent = '';
    if (r.total_pages > 1) {
      const addBtn = (label, pageNum, isCurrent = false, disabled = false) => {
        const b = document.createElement('button');
        b.textContent = label;
        if (isCurrent) b.classList.add('current');
        if (disabled) b.disabled = true;
        b.addEventListener('click', () => { state.dataPage = pageNum; refreshDataTable(); });
        pg.appendChild(b);
      };
      addBtn('‹', state.dataPage - 1, false, state.dataPage === 1);
      const totalPages = r.total_pages;
      const cur = state.dataPage;
      const pages = new Set([1, totalPages, cur - 1, cur, cur + 1].filter(p => p >= 1 && p <= totalPages));
      let prev = 0;
      [...pages].sort((a, b) => a - b).forEach(p => {
        if (prev && p - prev > 1) {
          const el = document.createElement('span');
          el.textContent = '…';
          el.style.padding = '.3rem .4rem';
          pg.appendChild(el);
        }
        addBtn(p, p, p === cur);
        prev = p;
      });
      addBtn('›', state.dataPage + 1, false, state.dataPage === r.total_pages);
      $('pagination-info').textContent = `Halaman ${cur} dari ${totalPages}`;
    }
  } catch (e) { console.error('refreshDataTable', e); }
}

/* ─── Export (Blob download langsung dari browser) ────────────────────────── */
function downloadBlob(content, filename, mimeType) {
  const blob = content instanceof Blob ? content : new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.style.display = 'none';
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

$('btn-export-csv').addEventListener('click', () => {
  if (!state.meta) { showToast('Belum ada dataset.', 'err'); return; }
  const filtered = applyFilters(
    state.rows,
    state.filter.date_from || null,
    state.filter.date_to || null,
    state.filter.kategori || null,
    state.filter.kanal || null
  );
  downloadBlob(exportCsv(filtered), 'data_filter.csv', 'text/csv;charset=utf-8');
});
$('btn-export-txt').addEventListener('click', () => {
  if (!state.meta) { showToast('Belum ada dataset.', 'err'); return; }
  const filters = {
    date_from: state.filter.date_from || null,
    date_to: state.filter.date_to || null,
    kategori: state.filter.kategori || null,
    kanal: state.filter.kanal || null,
  };
  const summary = getSalesSummary(
    state.rows,
    filters.date_from, filters.date_to, filters.kategori, filters.kanal
  );
  downloadBlob(exportSummaryTxt(summary, filters), 'ringkasan.txt', 'text/plain;charset=utf-8');
});

/* ─── Data readiness status ───────────────────────────────────────────────── */
function updateDataBadge(hasData) {
  const badge = $('data-badge');
  const card = $('data-status-card');
  if (hasData) {
    badge.textContent = '✓ Dataset siap';
    badge.className = 'ready';
    card.className = '';
    card.innerHTML = '✓ <strong>Dataset siap.</strong> Asisten berbasis aturan aktif dan siap menjawab pertanyaan analisis.';
  } else {
    badge.textContent = 'Dataset belum dimuat';
    badge.className = 'not-ready';
    card.className = 'not-ready';
    card.innerHTML = '⚠️ <strong>Dataset belum dimuat.</strong><br/>Klik "Gunakan Data Contoh" atau "Unggah CSV" di atas untuk memuat data sebelum bertanya.';
  }
}

/* ─── Simple markdown bold renderer ───────────────────────────────────────── */
function renderMarkdown(text) {
  return esc(text)
    .replace(/\*\*(.+?)\*\*/g, '<b>$1</b>')
    .replace(/\n/g, '<br/>');
}

/* ─── Chat helpers ────────────────────────────────────────────────────────── */
function addChatMsg(role, html, steps = []) {
  const div = document.createElement('div');
  div.className = 'chat-msg ' + role;
  div.innerHTML = html;
  if (steps && steps.length) {
    const det = document.createElement('details');
    det.className = 'msg-steps';
    const sum = document.createElement('summary');
    sum.textContent = `Fungsi digunakan: ${steps[0].function}`;
    det.appendChild(sum);
    steps.forEach(s => {
      const p = document.createElement('div');
      p.style.marginTop = '.3rem';
      const params = s.params || {};
      const pStr = [
        params.date_from ? `dari: ${params.date_from}` : '',
        params.date_to ? `s/d: ${params.date_to}` : '',
        params.kategori ? `kategori: ${params.kategori}` : '',
        params.kanal ? `kanal: ${params.kanal}` : '',
      ].filter(Boolean).join(', ');
      p.innerHTML = `<span style="color:#57606a">${pStr || 'seluruh dataset'}</span>`;
      det.appendChild(p);
    });
    div.appendChild(det);
  }
  $('chat-history').appendChild(div);
  $('chat-history').scrollTop = $('chat-history').scrollHeight;
  return div;
}

function renderFollowup(suggestions) {
  const area = $('followup-area');
  // remove old followup buttons but keep the <p> label
  area.querySelectorAll('.followup-btn').forEach(b => b.remove());
  if (!suggestions || !suggestions.length) { area.classList.add('hide'); return; }
  area.classList.remove('hide');
  suggestions.forEach(q => {
    const btn = document.createElement('button');
    btn.className = 'followup-btn';
    btn.textContent = q;
    btn.addEventListener('click', () => {
      $('chat-input').value = q;
      $('chat-input').focus();
    });
    area.appendChild(btn);
  });
}

function sendQuestion(q) {
  if (!q.trim()) return;
  if (!state.meta) {
    addChatMsg('system', '⚠️ Muat dataset terlebih dahulu sebelum bertanya.');
    return;
  }
  addChatMsg('user', esc(q));
  $('chat-input').value = '';
  $('chat-loading').style.display = 'block';
  $('btn-send').disabled = true;

  try {
    const data = runRuleAgent(q, state.filter);
    if (data.error) {
      addChatMsg('system', `❌ ${esc(data.error)}`);
    } else {
      addChatMsg('assistant', renderMarkdown(data.answer || ''), data.steps || []);
      renderFollowup(data.followup || []);
    }
  } catch (e) {
    addChatMsg('system', `❌ Terjadi kesalahan: ${esc(e.message)}`);
  } finally {
    $('chat-loading').style.display = 'none';
    $('btn-send').disabled = false;
    $('chat-input').focus();
  }
}

$('btn-send').addEventListener('click', () => sendQuestion($('chat-input').value));
$('chat-input').addEventListener('keydown', e => {
  if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); sendQuestion($('chat-input').value); }
});
document.querySelectorAll('.sample-q').forEach(btn =>
  btn.addEventListener('click', () => sendQuestion(btn.textContent)));

/* ─── Init ────────────────────────────────────────────────────────────────── */
async function init() {
  updateDataBadge(false);
  // coba muat data contoh otomatis saat startup
  try {
    const r = await fetchDefaultCsv();
    if (r.ok) onDataLoaded(r.meta, r.rows);
  } catch (_) {}
}

window.addEventListener('resize', () => {
  if (state.meta) {
    loadTrend();
    loadTopProducts();
    loadCategories();
  }
});

init();

} /* end browser UI */
