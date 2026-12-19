// The chat's view of the site's data files: friendly field names, ISO dates, and one
// search function (filter, sort, count, group, total). The model never does the
// counting: every number it quotes comes from here.
const fs = require("fs");
const path = require("path");

const ROOT = process.cwd();
const read = (f) => JSON.parse(fs.readFileSync(path.join(ROOT, "data", f), "utf8"));
const iso = (s) => {
  const m = /^(\d\d)\/(\d\d)\/(\d{4})$/.exec(s || "");
  return m ? `${m[3]}-${m[1]}-${m[2]}` : s || null;
};
const per = (a, b) => (a > 0 && b > 0 ? Math.round(a / b) : null);
// RA-1-RIO, (T)(Q)RD1.5-1 -> RA, RD1.5: the zone class without height district and overlays.
const zoneClass = (z) => (z || "").replace(/\([^)]*\)|\[[^\]]*\]/g, "").split("-")[0] || null;
const MARKET_TIER = { A: "A Westside", B: "B South Valley", C: "C Central & North Valley" };

const LOADERS = {
  sb1123_cases: () => Object.entries(read("projects.json")).map(([ain, r]) => ({
    ref: `project:${ain}`, apn: ain, case: r.case, address: r.address, status: r.status,
    city_status: r.rawStatus, on_hold: /hold/i.test(r.rawStatus || ""), bill: r.bill,
    filed: r.filed, decided: r.decided, zoning: r.zoning, zone_class: zoneClass(r.zoning),
    homes: r.units ?? null, lot_sf: r.lotSqft ?? null, lot_width_ft: r.w ?? null,
    vacant: r.vacant == null ? null : r.vacant === 1, tier: MARKET_TIER[r.tier] || null,
    owner: r.owner, entity: r.entity, rep: r.rep, rep_company: r.repCompany, rep_phone: r.phone,
    description: r.desc,
  })),
  on_market: () => Object.entries(read("listings.json")).map(([ain, r]) => ({
    ref: `listing:${ain}`, apn: ain, address: r.address, type: r.type, price: r.price,
    lot_sf: r.lotSqft, price_per_lot_sf: per(r.price, r.lotSqft), lot_width_ft: r.w ?? null,
    listed: r.listDate, mls: r.mls, tier: MARKET_TIER[r.tier] || null,
  })),
  sold_land: () => Object.entries(read("sold_land.json")).filter(([, r]) => r.ok).map(([ain, r]) => ({
    ref: `sold:${ain}`, apn: ain, address: r.a || null, sold: r.d, price: r.p, lot_sf: r.lsf ?? null,
    price_per_lot_sf: per(r.p, r.lsf), lot_width_ft: r.w ?? null, vacant: r.v == null ? null : r.v === 1,
    tier: MARKET_TIER[r.t] || null,
  })),
  small_lot_cases: () => Object.values(read("slo.json")).map((r) => ({
    ref: `slo:${r.case}`, case: r.case, address: r.address, community: r.community, zip: r.zip,
    kind: r.kind, filed_year: r.filed, status: r.status, lots: r.lots, homes_built: r.homes,
    avg_home_sf: r.avgSf, completed_year: r.completed ? Number(String(r.completed).slice(0, 4)) : null,
  })),
  ed1_cases: () => Object.values(read("ed1.json")).map((r) => ({
    ref: `ed1:${r.case}`, case: r.case, address: r.address, community: r.community, zip: r.zip, apn: r.apn,
    status: r.status, units: r.units, affordable_units: r.affordableUnits,
    filed: iso(r.filed), approved: iso(r.approved), certificate_of_occupancy: iso(r.cofo?.d),
    land_bought: iso(r.purchased?.d), land_bought_price: r.purchased?.p ?? null,
    entitled_land_sold: iso(r.landSold?.d), entitled_land_sold_price: r.landSold?.p ?? null,
    building_sold: iso(r.sold?.d), building_sold_price: r.sold?.p ?? null,
    applicant: r.applicant, applicant_company: r.applicantCompany, rep: r.rep, rep_company: r.repCompany,
  })),
  small_lot_home_sales: () => read("comps_small_lot.json").map((r, i) => ({
    ref: `comp:${i}`, apn: r.ain, address: r.a, zip: r.z, sold: r.d, price: r.p, home_sf: r.sf,
    price_per_sf: r.ppsf, beds: r.bd, baths: r.ba, year_built: r.yb, first_sale_new_home: r.n === 1, case: r.c,
  })),
};

const cache = {};
const rowsOf = (name) => (cache[name] ||= LOADERS[name]());
const DATASETS = Object.keys(LOADERS);
const fieldsOf = (name) => Object.keys(rowsOf(name)[0]);

// Newest record in a dataset, so the model can say how current an answer is.
const NEWEST = { sb1123_cases: ["filed", "decided"], on_market: ["listed"], sold_land: ["sold"],
  small_lot_cases: ["filed_year"], ed1_cases: ["filed", "approved"], small_lot_home_sales: ["sold"] };
const newest = (name) => rowsOf(name).flatMap((r) => NEWEST[name].map((f) => r[f])).filter(Boolean)
  .reduce((a, b) => (b > a ? b : a), "");

const OPS = ["equals", "not_equals", "contains", "starts_with", "at_least", "at_most", "is_empty", "not_empty"];
const norm = (v) => String(v).trim().toLowerCase();

function test(v, op, raw) {
  const empty = v === null || v === undefined || v === "";
  if (op === "is_empty") return empty;
  if (op === "not_empty") return !empty;
  if (empty) return op === "not_equals";
  if (op === "contains") return norm(v).includes(norm(raw));
  if (op === "starts_with") return norm(v).startsWith(norm(raw));
  if (op === "at_least") return typeof v === "number" ? v >= Number(raw) : String(v) >= raw;
  // "at most 2025-06" on a date covers the whole of that month.
  if (op === "at_most") return typeof v === "number" ? v <= Number(raw) : String(v).slice(0, raw.length) <= raw;
  const same = typeof v === "number" ? v === Number(raw) : norm(v) === norm(raw);
  return op === "equals" ? same : !same;
}

const median = (a) => {
  const s = [...a].sort((x, y) => x - y), m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};
function stats(rows, field) {
  const v = rows.map((r) => r[field]).filter((x) => typeof x === "number");
  if (!v.length) return { rows_with_value: 0 };
  const sum = v.reduce((a, b) => a + b, 0);
  return { rows_with_value: v.length, sum, average: Math.round((sum / v.length) * 100) / 100, median: median(v),
    min: v.reduce((a, b) => Math.min(a, b)), max: v.reduce((a, b) => Math.max(a, b)) };
}

const MAX_ROWS = 60;

// Throws on a bad field, operator or number: a filter that cannot run must never be
// skipped, or the answer looks right and is not. The model gets the message and retries.
function search(q) {
  if (!DATASETS.includes(q.dataset)) throw new Error(`Unknown dataset. Use one of: ${DATASETS.join(", ")}`);
  const fields = fieldsOf(q.dataset), all = rowsOf(q.dataset);
  const check = (f) => {
    if (!fields.includes(f)) throw new Error(`No field "${f}" in ${q.dataset}. Fields: ${fields.join(", ")}`);
  };
  const isNum = (f) => all.some((r) => typeof r[f] === "number");
  const filters = q.filters || [];
  for (const f of filters) {
    check(f.field);
    if (!OPS.includes(f.op)) throw new Error(`Unknown op "${f.op}"`);
    if (["is_empty", "not_empty"].includes(f.op)) continue;
    if (f.value === undefined || f.value === "") throw new Error(`Filter on ${f.field} needs a value`);
    if (isNum(f.field) && !["contains", "starts_with"].includes(f.op) && !Number.isFinite(Number(f.value))) {
      throw new Error(`${f.field} is a number; "${f.value}" is not`);
    }
  }
  let rows = all.filter((r) => filters.every((f) => test(r[f.field], f.op, String(f.value ?? ""))));
  const out = { dataset: q.dataset, total_matches: rows.length, dataset_size: all.length, newest_record: newest(q.dataset) };
  if (q.stats_field) {
    check(q.stats_field);
    if (!isNum(q.stats_field)) throw new Error(`${q.stats_field} is not a number field`);
    out.stats = { field: q.stats_field, ...stats(rows, q.stats_field) };
  }
  if (q.group_by) {
    check(q.group_by);
    const g = new Map();
    for (const r of rows) {
      const k = String(r[q.group_by] ?? "(blank)");
      if (!g.has(k)) g.set(k, []);
      g.get(k).push(r);
    }
    const sorted = [...g].sort((a, b) => b[1].length - a[1].length);
    out.group_count = sorted.length;
    out.groups = sorted.slice(0, MAX_ROWS).map(([value, rs]) => ({ value, count: rs.length,
      ...(q.stats_field ? { stats: stats(rs, q.stats_field) } : {}) }));
  }
  if (q.sort_by) {
    check(q.sort_by);
    const d = q.descending ? -1 : 1, f = q.sort_by, blank = (v) => v === null || v === undefined || v === "";
    rows = [...rows].sort((a, b) => (blank(a[f]) ? (blank(b[f]) ? 0 : 1) : blank(b[f]) ? -1
      : a[f] < b[f] ? -d : a[f] > b[f] ? d : 0));
  }
  const limit = Math.min(Math.max(0, Math.floor(q.limit ?? 25)), MAX_ROWS);
  for (const f of q.fields || []) check(f);
  const pick = q.fields?.length ? [...new Set(["ref", "address", ...q.fields])] : fields;
  out.rows = rows.slice(0, limit).map((r) => Object.fromEntries(pick.filter((f) => r[f] !== null && r[f] !== "" && r[f] !== undefined).map((f) => [f, r[f]])));
  out.rows_returned = out.rows.length;
  return out;
}

module.exports = { search, rowsOf, fieldsOf, newest, DATASETS, OPS, MAX_ROWS };
