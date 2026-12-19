// How far construction has got on the SB 1123 / SB 684 sites, read live from the City's
// open data (LADBS permits issued and inspections) and held for an hour.
const { rowsOf } = require("./data.js");

const PERMITS = "https://data.lacity.org/resource/pi9x-tg5x.json";
const INSPECTIONS = "https://data.lacity.org/resource/9w5z-rg2h.json";
const TTL = 60 * 60 * 1000;
// A visit counts as work on site only when an inspector saw work. Booked, cancelled
// and no-access visits do not.
const NOT_A_VISIT = /scheduled|cancel|not ready|no access|completed/i;
const POOL = /pool/i;

async function get(url, where, fetchImpl) {
  const rows = [];
  for (let offset = 0; ; offset += 1000) {
    const qs = new URLSearchParams({ $where: where, $limit: "1000", $offset: String(offset), $order: ":id" });
    const r = await fetchImpl(`${url}?${qs}`, { signal: AbortSignal.timeout(20000) });
    if (!r.ok) throw new Error(`City open data answered ${r.status}`);
    const page = await r.json();
    rows.push(...page);
    if (page.length < 1000) return rows;
  }
}
const list = (a) => a.map((x) => `'${String(x).replace(/'/g, "''")}'`).join(",");
const day = (s) => (s || "").slice(0, 10) || null;

function kind(p) {
  const t = p.permit_type || "", d = p.work_desc || "";
  if (/demol/i.test(t)) return "demolition";
  if (/^grading/i.test(t)) return POOL.test(d) ? null : "grading"; // filling an old pool is clearing, not grading
  if (/^bldg-new/i.test(t)) return "new building";
  if (/^nonbldg-new/i.test(t) && /shoring|retaining/i.test(d)) return "shoring or retaining wall";
  return null;
}

const STAGES = {
  under_construction: "City inspectors have recorded grading, shoring or building work on site",
  permitted: "Grading, shoring or building permit issued, no inspected work yet",
  demolition_only: "Demolition permit issued for the old house, no grading or building permit yet",
  no_permits: "No demolition, grading or building permit issued",
};

async function build(fetchImpl) {
  const cases = rowsOf("sb1123_cases").filter((c) => c.status !== "closed");
  const permits = await get(PERMITS,
    `apn in (${list(cases.map((c) => c.apn))}) AND issue_date >= '2024-01-01T00:00:00'`, fetchImpl);
  const kept = permits.map((p) => ({ ...p, kind: kind(p) })).filter((p) => p.kind);
  const work = kept.filter((p) => p.kind !== "demolition");
  const visits = work.length
    ? await get(INSPECTIONS, `permit in (${list(work.map((p) => p.permit_nbr.replace(/-/g, " ")))})`, fetchImpl) : [];
  return cases.map((c) => {
    const mine = kept.filter((p) => p.apn === c.apn);
    const jobs = mine.filter((p) => p.kind !== "demolition");
    const nums = new Set(jobs.map((p) => p.permit_nbr.replace(/-/g, " ")));
    const seen = visits.filter((v) => nums.has(v.permit) && !NOT_A_VISIT.test(v.inspection_result || "Scheduled"))
      .sort((a, b) => (a.inspection_date < b.inspection_date ? 1 : -1));
    const stage = seen.length ? "under_construction" : jobs.length ? "permitted" : mine.length ? "demolition_only" : "no_permits";
    const first = {};
    for (const p of mine) {
      const g = (first[p.kind] ||= { permits: 0, first_issued: day(p.issue_date) });
      g.permits++;
      if (day(p.issue_date) < g.first_issued) g.first_issued = day(p.issue_date);
    }
    return { ref: c.ref, address: c.address, case: c.case, case_status: c.status, homes: c.homes, zoning: c.zoning, stage,
      permits_issued: first, ...(seen.length ? { last_inspection: { date: day(seen[0].inspection_date),
        type: seen[0].inspection, result: seen[0].inspection_result } } : {}) };
  });
}

let held = null;
async function construction(fetchImpl = fetch) {
  if (!held || Date.now() - held.at > TTL) held = { at: Date.now(), sites: await build(fetchImpl) };
  const counts = Object.fromEntries(Object.keys(STAGES).map((s) => [s, held.sites.filter((x) => x.stage === s).length]));
  return { checked_at: new Date(held.at).toISOString(), stage_meanings: STAGES, counts, sites: held.sites };
}

module.exports = { construction };
