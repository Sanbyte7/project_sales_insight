# Sales Insight: Aplikasi Web Analisis Penjualan UMKM dengan Asisten Berbasis Aturan

**IBM SkillsBuild University Education × Hacktiv8 | Jalur: AI Agent for Data Analysis**

Toko fiktif: **Kedai Rasa Kita** | Status: **Data Simulasi** (bukan transaksi usaha nyata)

> **Catatan pengembangan:** Aplikasi ini dibangun dengan bantuan **IBM Bob** (AI coding assistant). Pemanfaatan AI ada pada proses pengembangan, bukan pada runtime aplikasi — fitur "Tanya Data" menggunakan asisten berbasis aturan yang tidak memerlukan model LLM saat digunakan.

---

## Cara Menjalankan (Website Statis)

Aplikasi ini sekarang **100% static client-side** (HTML + CSS + JavaScript murni) dan **tidak lagi memerlukan `server.py`**. Seluruh parsing CSV, validasi data, perhitungan KPI, grafik, filter, pencarian, paginasi, ekspor file, dan asisten "Tanya Data" berbasis aturan berjalan langsung di browser.

### Opsi 1 — GitHub Pages
1. Pastikan `index.html`, `app.js`, dan folder `data/` (termasuk `data/sales_insight_simulasi.csv` dan `data/sales_insight_simulasi.js`) ikut ter-deploy ke GitHub Pages.
2. Buka: **https://sanbyte7.github.io/project_sales_insight/**
3. Tidak diperlukan backend, server Python, maupun proses build.

### Opsi 2 — Live Server / server statis lokal
1. Jalankan ekstensi **Live Server** di VS Code pada `index.html`, atau server statis lain dari root folder proyek.
2. Buka URL yang ditampilkan oleh Live Server.

### Opsi 3 — Membuka `index.html` langsung
- `index.html` juga dapat dibuka langsung dari file manager.
- Jika browser memblokir `fetch` untuk file lokal (`file://`), tombol **Gunakan Data Contoh** otomatis memakai salinan data contoh tertanam di `data/sales_insight_simulasi.js`.

> **Catatan:** `server.py` masih disimpan di folder proyek sebagai arsip/referensi logika lama dan **tidak dipakai** oleh aplikasi frontend.

---

## Struktur File

```
project_sales_insight/
├── index.html                   # UI + CSS inline, memuat app.js
├── app.js                       # Seluruh logika static client-side (CSV, analitik, asisten, ekspor)
├── server.py                    # Arsip/referensi lama — tidak digunakan saat runtime
├── README.md                    # Dokumentasi ini
└── data/
    ├── sales_insight_simulasi.csv   # Dataset simulasi (sumber data contoh)
    └── sales_insight_simulasi.js    # Fallback data contoh tertanam untuk mode file://
```

---

## Fitur Utama

| Halaman | Fitur |
|---------|-------|
| **Dashboard** | Kartu metrik (total penjualan, transaksi unik, unit, rata-rata nilai transaksi), grafik tren harian/bulanan, grafik produk terlaris, grafik kontribusi kategori, perbandingan periode |
| **Data** | Preview tabel, pencarian, paginasi, unduh CSV terfilter, unduh ringkasan TXT |
| **Tanya Data** | Asisten berbasis aturan: kenali jenis pertanyaan → hitung dari dataset aktif → tampilkan jawaban dengan angka nyata → saran dua pertanyaan lanjutan |

---

## Asisten Berbasis Aturan — Cara Kerja

Fitur **Tanya Data** menggunakan pengenalan pertanyaan berbasis aturan, tanpa model LLM eksternal. Alurnya:

```
Pertanyaan pengguna (teks bebas)
    → Normalisasi huruf kecil dan spasi
    → Pengenalan periode (nama bulan + tahun, YYYY-MM, MM/YYYY)
    → Klasifikasi intent berdasarkan kata kunci
    → Pemanggilan fungsi analisis lokal di browser (get_sales_summary, get_top_products, dll.)
    → Pengisian template kalimat dengan angka dari dataset
    → Jawaban + dua saran pertanyaan lanjutan
```

### Jenis Pertanyaan yang Didukung

| Jenis | Kata Kunci Pemicu | Contoh Pertanyaan |
|-------|-------------------|-------------------|
| **Total penjualan** | omzet, omset, total penjualan, pendapatan, pemasukan, revenue, penjualan | "Berapa total penjualan Agustus 2026?" |
| **Jumlah transaksi** | transaksi, berapa kali, frekuensi, jumlah order, jumlah pembelian | "Berapa transaksi bulan Juli 2026?" |
| **Jumlah unit terjual** | unit, jumlah terjual, banyak terjual, item terjual | "Berapa unit terjual September 2026?" |
| **Produk terlaris** | produk, terlaris, best seller, paling laku, paling banyak | "Apa 5 produk terlaris berdasarkan unit?" |
| **Tren penjualan** | tren, trend, grafik, perkembangan, bulanan, harian, per bulan | "Bagaimana tren penjualan bulanan?" |
| **Kontribusi kategori** | kategori, kontribusi, segmen, jenis produk, kelompok | "Kategori mana yang kontribusi penjualannya terbesar?" |
| **Perbandingan periode** | banding, bandingkan, versus, vs (+ dua bulan tersebut) | "Bandingkan penjualan Agustus dan September 2026." |

### Format Periode yang Dikenali

- **Nama bulan Indonesia + tahun:** `Agustus 2026`, `agustus 2026`
- **Format ISO bulan:** `2026-08`
- **Format MM/YYYY:** `08/2026`

Jika tidak ada periode dalam pertanyaan, filter tanggal yang aktif di dashboard digunakan.

### Aturan Pengenalan

1. Urutan prioritas: perbandingan_periode → tren → produk → kategori → unit → transaksi → penjualan.
2. Perbandingan periode hanya dipicu jika pertanyaan mengandung kata perbandingan **dan** dua periode yang dapat dikenali.
3. Produk terlaris by "unit" secara default; berubah ke "penjualan" jika kata kunci "omzet", "pendapatan", atau "total penjualan" ditemukan.
4. Tren "bulanan" secara default; berubah ke "harian" jika kata "harian", "per hari", dll. ditemukan.
5. Top-N dibaca dari angka dalam pertanyaan (digit atau kata bilangan Indonesia); default 5.

### Jawaban Tidak Didukung

Jika pertanyaan tidak cocok dengan jenis di atas, asisten menampilkan penjelasan singkat dan tujuh contoh pertanyaan yang dapat dijawab.

---

## Penjelasan Kolom CSV

| Kolom               | Tipe    | Keterangan |
|---------------------|---------|------------|
| `id_transaksi`      | string  | ID unik transaksi; boleh muncul beberapa kali jika pelanggan membeli >1 produk |
| `tanggal`           | string  | Format `YYYY-MM-DD` |
| `id_produk`         | string  | ID produk |
| `nama_produk`       | string  | Nama produk |
| `kategori`          | string  | Kategori produk (Kopi, Non-Kopi, Makanan, dll.) |
| `jumlah`            | integer | Jumlah unit dalam baris ini; harus > 0 |
| `harga_satuan`      | integer | Harga per unit (Rp); harus > 0 |
| `diskon`            | integer | Potongan harga total untuk baris ini (Rp); ≥ 0 |
| `total_penjualan`   | integer | = `jumlah × harga_satuan − diskon` |
| `kanal_penjualan`   | string  | Contoh: Toko, Pesan Online |
| `metode_pembayaran` | string  | Contoh: QRIS, Tunai, Transfer |
| `sumber_data`       | string  | Selalu `simulasi` pada dataset ini |

> **Catatan:** Pasangan `id_transaksi` + `id_produk` harus unik dalam satu dataset.

---

## Rumus Metrik

| Metrik | Rumus |
|--------|-------|
| Total Penjualan | `SUM(total_penjualan)` pada baris yang lolos filter |
| Jumlah Transaksi Unik | `COUNT(DISTINCT id_transaksi)` |
| Jumlah Unit Terjual | `SUM(jumlah)` |
| Rata-rata Nilai Transaksi | `Total Penjualan ÷ Jumlah Transaksi Unik` |
| Persentase Perubahan | `(Periode 2 − Periode 1) / Periode 1 × 100%` |

> Total penjualan adalah **pendapatan kotor setelah diskon**, **bukan laba**, karena dataset tidak memiliki data biaya produksi.

---

## Alur Aplikasi

### Frontend Statis (`index.html` + `app.js`)
```
Pengguna → Navigasi (Dashboard / Data / Tanya Data)
         → Filter (tanggal, kategori, kanal)
         → Fungsi JavaScript lokal di app.js (tanpa API/backend)
         → Render: kartu metrik, grafik SVG, tabel, chat asisten
```

### Sumber Data
- **Gunakan Data Contoh / auto-load:** `fetch("./data/sales_insight_simulasi.csv")` — jalur relatif agar aman di sub-path GitHub Pages.
- **Fallback:** `data/sales_insight_simulasi.js` berisi salinan data contoh tertanam, dipakai hanya jika `fetch` gagal (misalnya `index.html` dibuka via `file://`).
- **Unggah CSV:** file dibaca langsung di browser menggunakan `FileReader`, mendukung pemisah koma/titik koma dan tanda kutip.
- **Ekspor CSV / TXT:** dibuat langsung di browser menggunakan `Blob` dan diunduh sebagai file.

### Fungsi Analisis di `app.js`
| Fungsi | Deskripsi |
|--------|-----------|
| `getSalesSummary` | Ringkasan: total, transaksi, unit, rata-rata |
| `getTopProducts` | Produk terlaris (by unit atau penjualan) |
| `getSalesTrend` | Tren harian atau bulanan |
| `getCategoryContribution` | Kontribusi tiap kategori |
| `comparePeriods` | Perbandingan dua rentang tanggal |
| `parseCsvBytes` / `processCsvBytes` | Parsing dan validasi CSV di browser |
| `runRuleAgent` | Asisten "Tanya Data" berbasis aturan |

### Alur Asisten Berbasis Aturan
```
Pertanyaan pengguna
    → classifyQuestion()        — tentukan intent dari kata kunci
    → parseMonthYear()          — ekstrak periode jika ada
    → fungsi analisis           — hitung dari dataset aktif di memori browser
    → template kalimat          — isi dengan angka hasil perhitungan
    → buildFollowup()           — buat dua saran pertanyaan lanjutan
    → tampilkan jawaban di chat
```

> Semua angka dalam jawaban berasal dari fungsi analisis yang dijalankan di browser. Tidak ada angka yang di-hardcode atau dikarang.

---

## Validasi CSV

Aplikasi (`app.js`) memeriksa:
- Kelengkapan 12 kolom wajib
- Format tanggal `YYYY-MM-DD`
- Nilai kosong pada setiap kolom
- `jumlah` dan `harga_satuan` harus bilangan bulat positif
- `diskon` ≥ 0 dan ≤ `jumlah × harga_satuan`
- `total_penjualan == jumlah × harga_satuan − diskon`
- Tidak ada duplikasi pasangan `id_transaksi` + `id_produk`
- Konsistensi `tanggal`, `kanal_penjualan`, `metode_pembayaran` dalam satu `id_transaksi`

Jika ada kesalahan: **dataset baru ditolak**, dataset sebelumnya tetap aktif, dan semua masalah ditampilkan beserta nomor baris CSV.

---

## Angka Kontrol Pengujian (CSV Default, Tanpa Filter)

| Metrik | Nilai |
|--------|-------|
| Baris item penjualan | 1.200 |
| Transaksi unik | 800 |
| Produk unik | 12 |
| Rentang tanggal | 1 Juli 2026 – 30 September 2026 |
| Total penjualan | Rp 33.404.750 |
| Total penjualan Juli | Rp 11.318.650 |
| Total penjualan Agustus | Rp 13.715.450 |
| Total penjualan September | Rp 8.370.650 |

Angka kontrol digunakan untuk memverifikasi perhitungan, bukan ditanam sebagai jawaban di aplikasi.

---

## Keterbatasan Asisten Berbasis Aturan

- Pengenalan pertanyaan bergantung pada kata kunci; pertanyaan dengan frasa yang tidak terdaftar akan menghasilkan respons "tidak didukung".
- Perbandingan periode hanya mendukung dua bulan yang disebutkan eksplisit dalam pertanyaan; perbandingan dua tanggal spesifik (YYYY-MM-DD) tidak dikenali otomatis melalui teks.
- Asisten tidak mengenali nama produk atau kategori secara langsung dari teks pertanyaan untuk filtering otomatis; filter kategori/kanal hanya diambil dari filter aktif di dashboard.
- Tidak ada pemahaman konteks percakapan — setiap pertanyaan diproses secara independen.

---

## Keterbatasan Data Simulasi

- Data dibuat secara acak untuk tujuan pembelajaran, **bukan** data transaksi bisnis nyata.
- Label "Data Simulasi" ditampilkan di seluruh halaman aplikasi dan dalam setiap unduhan.
- Tren, pola, dan angka **tidak mencerminkan kondisi pasar nyata**.
- Dataset tidak memiliki data biaya produksi; angka yang disebut "penjualan" adalah **pendapatan kotor setelah diskon**, bukan laba.

---

## Keamanan & Batasan

- Tidak ada API key atau kredensial eksternal yang digunakan.
- Seluruh file CSV diproses langsung di browser; tidak ada data yang dikirim ke backend/server.
- `eval()` dan eksekusi kode bebas **tidak digunakan**.
- Ukuran unggahan CSV dibatasi **5 MB**.
- Tidak ada backend Python yang perlu dijalankan; aplikasi dapat di-host sepenuhnya sebagai situs statis (GitHub Pages, Live Server, atau hosting statis lain).
