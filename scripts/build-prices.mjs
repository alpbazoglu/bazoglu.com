// Merges Bazoğlu's September 2026 Michelin price list into the catalog the site reads.
//   in : ../../_sources/michelin/pricelist-2026-09.csv   (code, desc, list_kdv, price)  price = rightmost "KDV Dahil" column
//        ../../bazoglu-site/src/data/michelin-catalog.json (families + sizes from July list and michelin.com.tr)
//   out: ../assets/michelin-catalog.json  with sizes[].price (lowest KDV-inclusive price) and sizes[].skus [{spec, price, desc}]
// Sizes present in the September list but not in the catalog are added (source "pricelist-2026-09").
// Run-flat SKUs are split out of their base family into one sibling family per marking:
//   ZP  -> "<id>-zp"  named "<Name> ZP"
//   EMT -> "<id>-emt" named "<Name> EMT"
// ZP and EMT are separate codes at separate prices (in the same size they can be thousands of TL apart),
// so they are never merged: the customer must see which one a price belongs to. Each SKU also keeps
// its marking in `rf`. Siblings reuse the base family's render via `img`.
import { readFileSync, writeFileSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { parseRow, keyOf } from "../../bazoglu-site/scripts/parse-row.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const CSV = resolve(here, "../../_sources/michelin/pricelist-2026-09.csv");
const CATALOG = resolve(here, "../../bazoglu-site/src/data/michelin-catalog.json");
const CRAWL = resolve(here, "../../research/catalog_all_families.json");
const BILGI = resolve(here, "../../_sources/michelin/desen-bilgi.json");
const OUT = resolve(here, "../assets/michelin-catalog.json");

function parseCsvLine(line) {
  const out = [];
  let cur = "", q = false;
  for (const ch of line) {
    if (ch === '"') q = !q;
    else if (ch === "," && !q) { out.push(cur); cur = ""; }
    else cur += ch;
  }
  out.push(cur);
  return out;
}

const catalog = JSON.parse(readFileSync(CATALOG, "utf8"));
const byId = new Map(catalog.families.map((f) => [f.id, f]));

// ZP = Zero Pressure, EMT = Extended Mobility Technology. Both are Michelin run-flats, but different
// codes at different prices, so each marking gets its own family. `runflat` holds the marking.
const RUNFLAT = /\b(ZP|EMT)\b/;
// Insert each run-flat family right after its base family (EMT after ZP) so the catalog stays grouped.
function rfFamilyOf(base, mark) {
  const id = base.id + "-" + mark.toLowerCase();
  if (byId.has(id)) return byId.get(id);
  const fam = {
    id,
    name: base.name + " " + mark,
    season: base.season,
    segment: base.segment,
    runflat: mark,
    img: base.id,            // no separate ZP render exists; the tread pattern is identical
    image: base.image,
    sources: ["pricelist-2026-09"],
    sizes: [],
  };
  byId.set(id, fam);
  const zp = mark === "EMT" ? byId.get(base.id + "-zp") : null;
  const after = zp && catalog.families.includes(zp) ? zp : base;
  catalog.families.splice(catalog.families.indexOf(after) + 1, 0, fam);
  return fam;
}
const lines = readFileSync(CSV, "utf8").replace(/^﻿/, "").split(/\r?\n/).filter(Boolean).slice(1);

let priced = 0, added = 0, runflat = 0;
const unparsed = [];
const displayOf = (s) => `${s.width}/${s.aspect} R${s.rim}${s.commercial ? "C" : ""}`;

for (const line of lines) {
  const [code, desc, , priceRaw] = parseCsvLine(line);
  const price = Math.round(Number(priceRaw));
  if (!desc || !price) continue;
  const p = parseRow(desc);
  if (p.error) { unparsed.push(p); continue; }
  let fam = byId.get(p.family.id);
  if (!fam) { unparsed.push({ error: "family-not-in-catalog", desc }); continue; }
  const rf = (desc.toUpperCase().match(RUNFLAT) || [])[1];
  if (rf) { fam = rfFamilyOf(fam, rf); runflat++; }
  const k = keyOf(p.size);
  let size = fam.sizes.find((s) => s.key === k);
  if (!size) {
    size = { key: k, display: displayOf(p.size), width: p.size.width, aspect: p.size.aspect, rim: p.size.rim, commercial: p.size.commercial, specs: [] };
    fam.sizes.push(size);
    added++;
  }
  const spec = `${p.size.loadIndex}${p.size.loadIndex2 ? "/" + p.size.loadIndex2 : ""}${p.size.speed}`;
  if (!size.specs.includes(spec)) size.specs.push(spec);
  size.skus = size.skus || [];
  size.skus.push({ code: String(code), spec, price, desc: desc.replace(/\s+/g, " ").trim(), ...(rf ? { rf } : {}) });
  priced++;
}

catalog.families = catalog.families.filter((f) => f.sizes.length);

// --- EU tyre label, from the michelin.com.tr crawl ---------------------------------------
// Every size Michelin sells carries a label: fuel class A-E, wet-grip class A-E, pass-by
// noise in dB with its class. The values differ size to size within one pattern, so the
// detail panel shows the exact letters when a size is chosen and the range otherwise.
// Also carried over: the 3PMSF snowflake and M+S marks, which say whether a tyre is legal
// as a winter tyre. Nothing here is written by us — it is Michelin's own declared data.
const crawl = JSON.parse(readFileSync(CRAWL, "utf8"));
const normName = (s) => s.toUpperCase().replace(/[^A-Z0-9]/g, "");
const crawlByName = new Map(crawl.map((f) => [normName(f.name), f]));
const rimOf = (z) => Number(String(z.rim).replace(/[^0-9.]/g, ""));

let labelled = 0, unlabelled = 0;
for (const f of catalog.families) {
  // a ZP/EMT family carries the base pattern's name on michelin.com.tr
  const baseId = f.img || f.id;
  const baseName = (byId.get(baseId) || f).name;
  const c = crawlByName.get(normName(baseName));
  if (!c) { unlabelled += f.sizes.length; continue; }
  for (const s of f.sizes) {
    const hits = (c.sizes || []).filter((z) => +z.width === s.width && +z.ratio === s.aspect && rimOf(z) === s.rim);
    // a run-flat family only wants the run-flat entries for that size, and vice versa
    const want = hits.filter((z) => !!z.runflat === !!f.runflat);
    const z = (want.length ? want : hits).find((x) => x.label && x.label.energyEfficiency);
    if (!z) { unlabelled++; continue; }
    s.label = {
      fuel: z.label.energyEfficiency,
      wet: z.label.wetGrip,
      noise: Number(z.label.externalRollingNoise) || undefined,
      noiseClass: z.label.echoClass21 || undefined,
    };
    if (z["3pmsf"]) s.snow = true;
    if (z.mpluss) s.ms = true;
    labelled++;
  }
}

// --- desen tanıtımı ---------------------------------------------------------------------
// Her desenin ne işe yaradığı, dükkân dilinde. Michelin'in reklam metni değil; kaynağı
// _sources/michelin/desen-bilgi.json. ZP/EMT ailesi taban desenin metnini devralır, üstüne
// run-flat maddesi biner — çünkü müşteriye asıl anlatılması gereken fark odur.
const bilgi = JSON.parse(readFileSync(BILGI, "utf8")).desenler;
const RF_NOKTA = (m) => `Run-flat (${m}): patlasa da sönmeden, düşük hızda yola devam edebilirsin`;
let anlatilan = 0;
const anlatilmayan = [];
for (const f of catalog.families) {
  const b = bilgi[f.img || f.id];
  if (!b) { anlatilmayan.push(f.id); continue; }
  f.tek = b.tek;
  f.nokta = f.runflat ? [RF_NOKTA(f.runflat), ...b.nokta.filter((n) => !/run-flat/i.test(n))] : b.nokta.slice();
  anlatilan++;
}

let sizesWithPrice = 0, sizesTotal = 0;
for (const f of catalog.families) {
  f.sizes.sort((a, b) => a.width - b.width || a.aspect - b.aspect || a.rim - b.rim || (a.commercial ? 1 : 0) - (b.commercial ? 1 : 0));
  for (const s of f.sizes) {
    sizesTotal++;
    if (s.skus) {
      s.skus.sort((a, b) => a.price - b.price);
      s.price = s.skus[0].price;
      sizesWithPrice++;
    }
  }
}

catalog.priceList = { label: "Eylül 2026", validFrom: "2026-09-01", currency: "TRY", note: "KDV dahil liste fiyatı, lastik başına." };
catalog._note = (catalog._note || "") + " Prices: Bazoğlu Michelin price list September 2026, rightmost KDV-inclusive column, per tire.";
writeFileSync(OUT, JSON.stringify(catalog));
console.log(`etiketli ebat=${labelled} etiketsiz=${unlabelled}`);
console.log(`anlatimi olan desen=${anlatilan}/${catalog.families.length}` + (anlatilmayan.length ? `  metni yok: ${anlatilmayan.join(", ")}` : ""));
console.log(`priced SKUs=${priced} run-flat=${runflat} families=${catalog.families.length} sizes added=${added} sizes with price=${sizesWithPrice}/${sizesTotal} unparsed=${unparsed.length}`);
for (const u of unparsed) console.log("  ", u.error, "|", u.desc);
