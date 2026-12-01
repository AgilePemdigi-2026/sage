<div align="center">

<img src="docs/assets/readme-banner.svg" alt="SAGE — Source-code Architecture Graph Extraction" width="100%" />

# SAGE

**Source-code Architecture Graph Extraction**

*Automated Static Software Architecture Reconstruction into Evidence-Grounded TOGAF Phase C Architecture Definition Documents*

[![License: MIT](https://img.shields.io/badge/License-MIT-0B7A6C?style=flat-square)](LICENSE)
[![CI](https://img.shields.io/github/actions/workflow/status/AgilePemdigi-2026/sage/ci.yml?branch=main&style=flat-square&label=CI)](https://github.com/AgilePemdigi-2026/sage/actions/workflows/ci.yml)
[![Live Demo](https://img.shields.io/badge/Live%20Demo-sage.caiis.ai.id-2AC6AE?style=flat-square)](https://sage.caiis.ai.id/)
[![Next.js](https://img.shields.io/badge/Next.js-16-000000?style=flat-square&logo=nextdotjs&logoColor=white)](https://nextjs.org/)
[![Node.js](https://img.shields.io/badge/Node.js-24-5FA04E?style=flat-square&logo=nodedotjs&logoColor=white)](https://nodejs.org/)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.9-3178C6?style=flat-square&logo=typescript&logoColor=white)](https://www.typescriptlang.org/)
[![PostgreSQL](https://img.shields.io/badge/PostgreSQL-17-4169E1?style=flat-square&logo=postgresql&logoColor=white)](https://www.postgresql.org/)
[![Docker](https://img.shields.io/badge/Deploy-Docker%20Compose-2496ED?style=flat-square&logo=docker&logoColor=white)](https://www.docker.com/)

[Overview](#overview) •
[Fitur Utama](#fitur-utama) •
[Alur Pipeline](#alur-pipeline-arsitektur) •
[Quick Start](#quick-start-lokal) •
[Struktur Project](#struktur-project) •
[Appendix & Dokumentasi](#appendix--dokumentasi) •
[Lisensi](#lisensi)

</div>

---

<p align="center">
  <img src="docs/assets/screenshots/landing-hero.png" alt="Tampilan antarmuka SAGE: analisis 9 tahap, TOGAF Phase C ADD, dan Code Knowledge Graph berbasis bukti source code" width="100%" />
</p>

## Overview

**SAGE** mengubah repository GitHub (JavaScript/TypeScript, PHP, dan subset Python beserta kontrak SQL, Prisma, OpenAPI, serta Docker Compose) menjadi **Code Knowledge Graph (CKG)** dan baseline **TOGAF ADM Phase C Architecture Definition Document (ADD)** — mencakup **Data Architecture** dan **Application Architecture** — di mana setiap elemen, katalog, matriks, dan relasi ditautkan langsung ke **file, baris kode, dan commit SHA** sumbernya.

Pendekatan SAGE mengikuti taksonomi *Software Architecture Reconstruction (SAR)* yang memisahkan fase ekstraksi statis (*static data extraction*), fusi model kanonik (*canonical code model*), abstraksi semantik (*domain/framework abstraction*), dan verifikasi berbasis bukti (*evidence-grounded validation*) tanpa pernah mengeksekusi kode target.

---

## Fitur Utama

| Fitur | Ringkasan Kemampuan |
| :--- | :--- |
| **Akses GitHub Aman** | Login via GitHub App OAuth + PKCE; mendukung repository public maupun private terotorisasi dengan enkripsi token AES-256-GCM di server. |
| **Analisis Statis 9 Tahap** | Mengunci target ke satu full commit SHA immutable dan menjalankan ekstraksi deterministik tanpa mengeksekusi kode target. |
| **Code Knowledge Graph** | Telusuri module, class, function, interface, dan relasi dependency (pencarian, filter AST, fokus tetangga, dan source inspector berbukti). |
| **TOGAF Phase C ADD** | Menyusun Data Entity Catalog, Logical Data Model, CRUD Matrix, Application Portfolio, Functional Decomposition, Interface Catalog, dan Interaction Matrix. |
| **Review Overlay & Ekspor** | Koreksi nama/kelompok elemen dan status review secara terversi tanpa mengubah fakta sumber; ekspor ke **Markdown**, **LaTeX**, dan **PDF A4**. |
| **Riwayat & Isolasi Data** | Setiap pengguna hanya mengakses analisis miliknya sendiri, lengkap dengan pencarian riwayat, retry gagal, dan penghapusan artefak menyeluruh. |

---

## Alur Pipeline Arsitektur

```mermaid
flowchart LR
  A["1. Login GitHub"] --> B["2. Pilih Repo & Commit SHA"]
  B --> C["3. Ekstraksi Statis (9 Tahap)"]
  C --> D["4. Code Knowledge Graph"]
  D --> E["5. Baseline TOGAF Phase C ADD"]
  E --> F["6. Review & Ekspor (MD / TeX / PDF)"]
```

1. **Login GitHub** — Autentikasi lewat GitHub App; kredensial dienkripsi di server ([Panduan GitHub App](docs/guides/GITHUB_APP_SETUP.md)).
2. **Pilih Repo & Commit** — Validasi target repository, branch, dan full commit SHA immutable ([Panduan Penggunaan](docs/guides/USAGE.md)).
3. **Analisis Statis 9 Tahap** — Unduh snapshot terverifikasi, deteksi bahasa, parse AST, resolusi simbol, bangun CKG, dan ekstraksi semantik ([Spesifikasi Analisis](docs/reference/ANALYSIS_SPEC.md)).
4. **Code Knowledge Graph** — Eksplorasi struktur kode dan relasi antarsimbol hingga baris sumbernya.
5. **Baseline TOGAF Phase C ADD** — Proyeksi fakta sumber ke elemen & relasi ArchiMate 3.2 dengan opsi pengayaan narasi terikat fakta ([Referensi TOGAF ADD](docs/reference/TOGAF_ADD.md)).
6. **Review & Ekspor** — Simpan koreksi sebagai overlay berversi, lalu unduh dokumen siap cetak dalam format Markdown, LaTeX, atau PDF.

---

## Quick Start (Lokal)

### Prasyarat
* [Docker Engine / Docker Desktop](https://www.docker.com/) (atau [Colima](docs/guides/LOCAL_SETUP.md) di macOS) dengan Compose v2+
* [Node.js 24](https://nodejs.org/) (untuk script bootstrap konfigurasi)

### 1. Clone & Siapkan Konfigurasi
```sh
git clone https://github.com/AgilePemdigi-2026/sage.git
cd sage
node scripts/setup-local.mjs
node scripts/setup-github-app.mjs
```

### 2. Build & Jalankan Stack
```sh
docker compose build
docker compose up -d --wait --wait-timeout 180
```

Buka **[http://localhost:3000](http://localhost:3000)** setelah service `web`, `worker`, dan `db` berstatus `healthy`.

### Perintah Pengembangan Umum
```sh
npm run lint          # Pemeriksaan ESLint
npm run typecheck     # Validasi TypeScript (root & @sage/web)
npm test              # Unit & contract test suite
npm run test:semantic # Test semantic extractor & ADD projection
npm run build         # Generate Prisma Client & build Next.js
```

> Untuk rincian environment, konfigurasi `.env`, dan pemecahan masalah, lihat [Appendix A: Panduan Setup Lokal](docs/guides/LOCAL_SETUP.md) dan [Troubleshooting](docs/guides/TROUBLESHOOTING.md).

---

## Struktur Project

```text
sage/
├── apps/
│   ├── web/               # Next.js 16 App Router, React, UI ADD/CKG, REST API & OAuth GitHub
│   └── worker/            # Worker antrean 9 tahap, snapshot storage, Python adapter & ekspor
├── packages/
│   ├── analyzer-js/       # Parser & static resolver JavaScript/TypeScript
│   ├── analyzer-php/      # Parser & static resolver PHP (nikic/php-parser)
│   ├── contracts/         # Skema kanonik CCM, CKG, dan kontrak tahap pipeline
│   ├── database/          # PostgreSQL + Prisma 7, antrean job, enkripsi kredensial & isolasi data
│   ├── documents/         # Semantic extractors, proyeksi TOGAF Phase C ADD, Markdown/LaTeX/PDF
│   └── github/            # Client GitHub App & pengunduh snapshot arsip terbatas
├── tests/                 # Unit, contract, integrasi, fixture oracle, dan BDD Gherkin (Cucumber)
├── scripts/               # Utilitas setup lokal, smoke test, backup, dan replay benchmark
├── docs/                  # Appendix dokumentasi (guides, reference, operations, planning, archive)
├── compose.yaml           # Stack Docker Compose pengembangan lokal
├── compose.coolify.yaml   # Stack Docker Compose produksi (Coolify)
├── Dockerfile             # Multi-stage image (web + Tectonic LaTeX & worker + Playwright)
└── LICENSE                # Lisensi MIT
```

---

## Appendix & Dokumentasi

Seluruh dokumentasi rinci dipisahkan ke appendix agar `README.md` tetap ringkas dan mudah dipindai:

| Appendix | Dokumen | Ringkasan Isi |
| :--- | :--- | :--- |
| **A** | **[Setup Lokal & Penggunaan](docs/guides/LOCAL_SETUP.md)** · **[Usage](docs/guides/USAGE.md)** · **[GitHub App](docs/guides/GITHUB_APP_SETUP.md)** | Instalasi lokal, konfigurasi OAuth GitHub App, alur pemakaian end-to-end, dan [Troubleshooting](docs/guides/TROUBLESHOOTING.md). |
| **B** | **[Arsitektur Sistem](docs/reference/ARCHITECTURE.md)** · **[Model Data](docs/reference/DATA_MODEL.md)** · **[API Contract](docs/reference/API_CONTRACT.md)** | Diagram komponen, pipeline 9 tahap, skema database, keamanan snapshot, dan kontrak endpoint REST. |
| **C** | **[Spesifikasi Analyzer](docs/reference/ANALYSIS_SPEC.md)** · **[Analisis Semantik](docs/reference/SEMANTIC_ANALYSIS.md)** · **[TOGAF ADD](docs/reference/TOGAF_ADD.md)** | Cakupan bahasa (JS/TS, PHP, Python), aturan ekstraksi semantik, proyeksi ArchiMate 3.2, dan batas analisis. |
| **D** | **[Galeri Tampilan Aplikasi](docs/assets/screenshots/README.md)** · **[Panduan UI](docs/reference/DESIGN_GUIDELINES.md)** | Screenshot lengkap setiap halaman (Repository, Progres, Code Knowledge, TOGAF ADD, Review, Riwayat) dan spesifikasi desain. |
| **E** | **[Pengujian & BDD Gherkin](docs/guides/TESTING.md)** · **[BDD Sprint 1](docs/guides/BDD_SPRINT1.md)** · **[BDD Sprint 2](docs/guides/BDD_SPRINT2.md)** | Strategi pengujian unit, integrasi, oracle, dan skenario BDD Cucumber berformat Behat/Mink. |
| **F** | **[Operasional & Deployment](docs/operations/COOLIFY.md)** · **[Indeks Operations](docs/operations/README.md)** | Deployment produksi Coolify, batas resource container, verifikasi healthcheck, dan prosedur backup/restore. |
| **G** | **[Perencanaan & Arsip](docs/planning/README.md)** · **[Indeks Arsip](docs/archive/README.md)** | PRD, traceability matrix, catatan keputusan arsitektur, dan arsip bukti pengujian historis. |

Lihat peta dokumentasi lengkap di **[docs/README.md](docs/README.md)** atau panduan kontribusi di **[CONTRIBUTING.md](CONTRIBUTING.md)**.

---

## Kontribusi & Lisensi

Kontribusi sangat terbuka — silakan baca [CONTRIBUTING.md](CONTRIBUTING.md) untuk konvensi branch, pengujian, dan review.

Dirilis di bawah **[MIT License](LICENSE)**. Copyright © 2026 AgilePemdigi-2026 (SAGE).
