// Ask Land checks, with no Claude key needed: the search function against the data files,
// the server loop against a stand-in for Claude's API, and the panel in a real browser.
//   CHROMIUM_PATH=... node tests/chat.verify.mjs
import http from "node:http";
import fs from "node:fs";
import { createRequire } from "node:module";
import { chromium } from "playwright-core";

const require = createRequire(import.meta.url);
let failures = 0;
const assert = (c, l) => { console.log((c ? "ok - " : "FAIL - ") + l); if (!c) failures++; };
const json = (f) => JSON.parse(fs.readFileSync(new URL(`../data/${f}.json`, import.meta.url), "utf8"));
const shot = (page, name) => process.env.SHOT && page.screenshot({ path: `${process.env.SHOT}-${name}.png` });

// Stand-in for Claude: asks for a bad search, then a good one, then answers from the result.
const asked = [];
const fake = http.createServer(async (req, res) => {
  let b = "";
  for await (const c of req) b += c;
  const body = JSON.parse(b);
  asked.push(body);
  const last = body.messages.at(-1);
  const result = Array.isArray(last.content) && last.content.find((x) => x.type === "tool_result");
  const tool = (id, field) => ({ type: "tool_use", id, name: "search_data", input: { dataset: "sb1123_cases",
    filters: [{ field, op: "equals", value: "RA" }, { field: "status", op: "not_equals", value: "closed" }] } });
  let block;
  if (!result) block = tool("toolu_1", "zone");
  else if (result.is_error) block = tool("toolu_2", "zone_class");
  else {
    const r = JSON.parse(result.content);
    block = { type: "text", text: `**${r.total_matches} sites** are zoned RA.\n\n| Site | Homes | Zone |\n|---|---|---|\n${
      r.rows.map((x) => `| [${x.address}](#${x.ref}) | ${x.homes} | ${x.zoning} |`).join("\n")}\n\n<img src=x onerror=window.hacked=1>` };
  }
  res.writeHead(200, { "Content-Type": "text/event-stream" });
  const ev = (o) => res.write(`event: ${o.type}\ndata: ${JSON.stringify(o)}\n\n`);
  ev({ type: "message_start", message: { id: "msg_1", type: "message", role: "assistant", model: body.model, content: [],
    stop_reason: null, stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 } } });
  if (block.type === "text") {
    ev({ type: "content_block_start", index: 0, content_block: { type: "text", text: "" } });
    for (const t of block.text.match(/[\s\S]{1,9}/g)) ev({ type: "content_block_delta", index: 0, delta: { type: "text_delta", text: t } });
  } else {
    ev({ type: "content_block_start", index: 0, content_block: { ...block, input: {} } });
    ev({ type: "content_block_delta", index: 0, delta: { type: "input_json_delta", partial_json: JSON.stringify(block.input) } });
  }
  ev({ type: "content_block_stop", index: 0 });
  ev({ type: "message_delta", delta: { stop_reason: block.type === "text" ? "end_turn" : "tool_use", stop_sequence: null }, usage: { output_tokens: 5 } });
  ev({ type: "message_stop" });
  res.end();
});
const listen = (s) => new Promise((r) => s.listen(0, "127.0.0.1", () => r(`http://127.0.0.1:${s.address().port}`)));
process.env.ANTHROPIC_BASE_URL = await listen(fake);
delete process.env.ANTHROPIC_API_KEY;
const { server } = await import("./chat.server.mjs");
const BASE = await listen(server);

// ---- search function
const { search, DATASETS, fieldsOf } = require("../api/_lib/data.js");
const eq = (field, value) => ({ field, op: "equals", value });
const ra = Object.values(json("projects")).filter((p) => p.status !== "closed" && /^RA-/.test(p.zoning)).length;
assert(search({ dataset: "sb1123_cases", filters: [eq("zone_class", "RA"), { field: "status", op: "not_equals", value: "closed" }] }).total_matches === ra,
  `RA count matches the file (${ra})`);
const sales = json("comps_small_lot").filter((c) => c.z === "90026" && c.d >= "2025-01-01").map((c) => c.ppsf).sort((a, b) => a - b);
const st = search({ dataset: "small_lot_home_sales", filters: [eq("zip", "90026"), { field: "sold", op: "at_least", value: "2025-01-01" }], stats_field: "price_per_sf", limit: 0 });
const mid = sales.length >> 1, med = sales.length % 2 ? sales[mid] : (sales[mid - 1] + sales[mid]) / 2;
assert(st.total_matches === sales.length && st.stats.median === med && st.rows.length === 0, `median $/SF in 90026 matches the file (${med} over ${sales.length})`);
const cheap = search({ dataset: "on_market", filters: [eq("type", "Land"), { field: "lot_sf", op: "at_least", value: "7500" }], sort_by: "price_per_lot_sf", limit: 100 });
assert(cheap.rows.length > 0 && cheap.rows.length <= 60 && cheap.rows.every((r, i, a) => r.type === "Land" && r.lot_sf >= 7500
  && (!i || a[i - 1].price_per_lot_sf <= r.price_per_lot_sf)), "listings filter, sort and row cap hold");
const throws = (q) => { try { search(q); return false; } catch { return true; } };
assert(throws({ dataset: "on_market", filters: [eq("zoning", "RA")] }), "an unknown field is an error, not a skipped filter");
assert(throws({ dataset: "on_market", filters: [{ field: "price", op: "at_most", value: "$2M" }] }), "a price that is not a number is an error");
assert(DATASETS.every((d) => fieldsOf(d).includes("ref")), "every dataset carries a map link");

// ---- construction stages, on made-up permits
const { construction } = require("../api/_lib/construction.js");
const [a, b, c, d] = Object.entries(json("projects")).filter(([, p]) => p.status !== "closed").map(([ain]) => ain);
const P = (apn, n, permit_type, work_desc = "") => ({ apn, permit_nbr: n, permit_type, work_desc, issue_date: "2026-09-01T00:00:00.000" });
const V = (permit, inspection_result) => ({ permit, inspection_result, inspection: "Initial Grading", inspection_date: "2026-10-01T00:00:00.000" });
const stub = async (u) => ({ ok: true, json: async () => (u.includes("pi9x-tg5x")
  ? [P(a, "1-1-1", "Grading"), P(b, "2-2-2", "Grading"), P(c, "3-3-3", "Bldg-Demolition"), P(d, "4-4-4", "Grading", "BACK FILL THE (E) POOL")]
  : [V("1 1 1", "Corrections Issued"), V("2 2 2", "Insp Scheduled")]) });
const stage = Object.fromEntries((await construction(stub)).sites.map((s) => [s.ref.slice(8), s.stage]));
assert(stage[a] === "under_construction" && stage[b] === "permitted" && stage[c] === "demolition_only" && stage[d] === "no_permits",
  "stages: inspected work, permit only, demolition only, pool fill ignored");

// ---- server and panel
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
page.on("pageerror", (e) => { console.log("PAGE ERROR:", e.message); failures++; });
const ready = () => page.waitForFunction(() => window.LandMap?.map?.isStyleLoaded(), null, { timeout: 30000 });
await page.goto(BASE, { waitUntil: "load" });
await ready();
assert(!(await page.isVisible("#chat-btn")), "no key: the Ask button stays hidden");
const post = (body, type = "application/json") => fetch(BASE + "/api/chat", { method: "POST", headers: { "Content-Type": type }, body: JSON.stringify(body) });
assert((await post({})).status === 501, "no key: the server says it is not set up");

process.env.ANTHROPIC_API_KEY = "test";
assert((await post({ messages: [{ role: "user", content: "hi" }] }, "text/plain")).status === 415, "non-JSON posts are refused");
assert((await post({ messages: [{ role: "system", content: "x" }] })).status === 400, "only user and assistant text is accepted");
assert((await post({ messages: [{ role: "user", content: "x".repeat(4001) }] })).status === 400, "over-long questions are refused");
await page.reload({ waitUntil: "load" });
await ready();
await page.click("#chat-btn");
await shot(page, "welcome");
await page.click(".chat-example >> nth=1");
const idle = (n) => page.waitForFunction((k) => document.querySelectorAll(".chat-bot").length === k
  && document.querySelector("#chat-send").textContent === "Ask", n, { timeout: 15000 });
await idle(1);
const bot = await page.innerText(".chat-bot");
assert(bot.includes(`${ra} sites are zoned RA`), "the answer carries the searched count");
assert(asked.length === 3 && asked[1].messages.at(-1).content[0].is_error === true, "a failed search goes back to the model, which retries");
assert(!(await page.evaluate(() => window.hacked)) && (await page.$(".chat-bot img")) === null, "HTML in an answer is shown as text");
await page.click(".chat-ref");
await page.waitForSelector("#detail-panel:not(.hidden)");
assert((await page.innerText("#detail-panel")).toUpperCase().includes("SB 684 / 1123 PROJECT"), "clicking a site opens its case");
await page.waitForFunction(() => !window.LandMap.map.isMoving());
await shot(page, "answer");
await page.fill("#chat-input", "And the rest?");
await page.press("#chat-input", "Enter");
await idle(2);
assert(asked[3].messages.length === 3, "a follow-up carries the earlier question and answer");
const first = (f) => Object.keys(json(f))[0];
const links = { listing: first("listings"), sold: Object.entries(json("sold_land")).find(([, v]) => v.ok)[0], slo: first("slo"), ed1: first("ed1"), comp: "0" };
for (const [kind, id] of Object.entries(links)) {
  await page.evaluate(() => document.querySelector("#detail-panel").classList.add("hidden"));
  const ok = await page.evaluate((r) => window.LandMap.openRecord(r), `${kind}:${id}`);
  assert(ok && (await page.isVisible("#detail-panel")), `${kind} links open their panel`);
}
await page.setViewportSize({ width: 390, height: 800 });
assert((await page.evaluate(() => document.querySelector("#chat-panel").getBoundingClientRect().right)) <= 390, "the panel fits a phone");
await shot(page, "phone");
await browser.close();
server.close();
fake.close();
console.log(failures ? `${failures} FAILED` : "all passed");
process.exit(failures ? 1 : 0);
