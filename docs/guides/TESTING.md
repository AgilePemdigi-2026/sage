# Testing

Gunakan Node.js 24 dan dependency yang sesuai lockfile. Dari root checkout:

```sh
npm ci
npm run db:generate
npm run check
```

`check` menjalankan lint, typecheck, unit test, dan pemeriksaan data. Ini bukan pengganti browser/worker/OAuth end-to-end. PHP diperlukan untuk pengujian adapter PHP pada host. Untuk browser suite, pasang Chromium dengan `npx playwright install chromium` dan ikuti prasyarat runner terkait.

| Kebutuhan | Panduan / command |
| --- | --- |
| BDD Sprint 1 (`tests/bdd/sprint-1/`) | `npm run test:bdd:dry` dan [BDD Sprint 1](BDD_SPRINT1.md) |
| BDD Sprint 2 (`tests/bdd/sprint-2/`) | `npx cucumber-js --config cucumber-sprint2.mjs --dry-run` dan [BDD Sprint 2](BDD_SPRINT2.md) |
| BDD Sprint 3 / Semantik (`tests/bdd/sprint-3/`) | `npm run test:semantic` dan `npm run test:bdd:semantic` |
| Replay demo | [Final demo](FINAL_DEMO.md) |
| Requirement dan cakupan | [Test plan](../planning/TEST_PLAN.md) |

Suite integrasi yang melakukan seed/cleanup hanya boleh memakai database serta storage disposable yang disebut runner. Jangan menggunakan database produksi atau mengganti guard nama database agar tes bisa berjalan. OAuth provider nyata terpisah dari sesi fixture sintetis.

Laporan run disimpan pada `artifacts/` lokal; evidence terpilih berada pada [arsip QA](../archive/qa/) dan [evidence terstruktur](../evidence/). Baca tanggal, commit, scope, kegagalan, dan retest bersama. Seluruh skenario BDD Gherkin memakai struktur User Story dan gaya Behat/Mink berbahasa Inggris dengan parameter berpetik dua (`"..."`), tanpa hardcode label antarmuka berbahasa Indonesia.
