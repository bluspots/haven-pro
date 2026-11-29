#!/usr/bin/env node
"use strict";

/**
 * Pro app × backend security migrations (0039 status guard + no self-claim;
 * 0026 / 0028 / 0029 materials and fee rules). Directive 2026-11-28, priority 2.
 *
 *  K. Claim (MIG-0039 client duty): pro_claim_job's own answer stands.
 *     P0002 "job not claimable" (HTTP 500) and a 403 → "no longer available",
 *     never a direct PATCH behind the RPC (that would skip its busy and radius
 *     checks). A network error is not retried as a PATCH. A missing RPC (404)
 *     is a failure too: claims use the authoritative RPC only (directive
 *     2026-11-29). Every case also checks no request touches /rest/v1/jobs.
 *  R. A refused job write (42501 → HTTP 403 from the new triggers) is reported
 *     as { reason: "refused", message } for start work / diagnosis, receipt,
 *     complete and materials request; other failures are unchanged.
 *  A. App: a P0002 claim says "This job is no longer available." with no PATCH;
 *     a receipt over the approved amount says so in plain words (not "Try
 *     again") and re-reads the job.
 *
 * fetch is mocked; this is not certification (Quagon tests the SQL; Codey's
 * matrices cover the triggers). No coordinates, no real job.
 */

const fs = require("fs");
const path = require("path");
const vm = require("vm");
const assert = require("assert");

const root = path.resolve(__dirname, "..");
const read = rel => fs.readFileSync(path.join(root, rel), "utf8");
let pass = 0;
function ok(cond, msg) { assert.ok(cond, msg); pass++; console.log("  ✓ " + msg); }
const sleep = ms => new Promise(r => setTimeout(r, ms));
const json = (status, body) => ({ ok: status >= 200 && status < 300, status, json: async () => body, text: async () => JSON.stringify(body) });

const PRO_ID = "cccccccc-dddd-4eee-8fff-0000000000e1";
const JOB = "aaaaaaaa-aaaa-4aaa-8aaa-0000000000e1";

function loadAdapter(fetchImpl) {
  const session = { access_token: "tok", user: { id: PRO_ID, email: "pro@example.com", user_metadata: { role: "pro" } } };
  const ls = {};
  const sandbox = {
    console: { log() {}, warn() {}, error() {} }, atob, setTimeout, clearTimeout,
    window: { localStorage: { getItem: k => (k in ls ? ls[k] : null), setItem: (k, v) => { ls[k] = String(v); }, removeItem: k => { delete ls[k]; } },
      supabase: { createClient() { return { auth: { async getSession() { return { data: { session }, error: null }; }, async getUser() { return { data: { user: session.user }, error: null }; }, onAuthStateChange() { return { data: { subscription: { unsubscribe() {} } } }; } } }; } } },
    fetch: fetchImpl, URL, encodeURIComponent, Date, JSON, Math, Array, Object, String, Number, Error, Promise, Set, Map,
    INSPECTION_VISIT_FEE: 45, CONVENIENCE_FEE: 30, ACTIVE_BLOCK_STATUSES: new Set(["en_route", "arrived", "diagnosing", "materials_requested", "materials_approved", "in_progress"]),
  };
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(read("backend_adapter.js") + "\n;globalThis.__api = { claimJobOnSupabase, patchJobWorkStatusOnSupabase, patchJobCompleteOnSupabase, bestEffortPatchMaterialsRequested, havenJobWriteRefusal };", sandbox);
  return sandbox.__api;
}
function recorder(rpcAnswer, patchAnswer) {
  const hits = [];
  const f = async (url, init) => {
    url = String(url); init = init || {};
    hits.push({ url, method: init.method || "GET", body: init.body || null });
    if (url.includes("/rpc/pro_claim_job")) { if (rpcAnswer === "throw") throw new TypeError("Failed to fetch"); return rpcAnswer; }
    if ((init.method || "GET") === "PATCH") return patchAnswer || json(200, [{ id: JOB, status: "en_route", pro_id: PRO_ID }]);
    return json(200, [{ id: JOB, status: "en_route" }]);
  };
  return { hits, f };
}

async function claimChecks() {
  console.log("K. Claim (pro_claim_job decides):");
  const patches = hits => hits.filter(h => h.method === "PATCH");
  {
    const r = recorder(json(500, { code: "P0002", message: "job not claimable" }));
    const out = await loadAdapter(r.f).claimJobOnSupabase({ id: JOB });
    ok(out.ok === false && out.reason === "already_claimed" && patches(r.hits).length === 0, "K1. P0002 (taken, gone or posted by this account) → no longer available, no direct PATCH");
  }
  {
    const r = recorder(json(403, { code: "42501", message: "A job cannot be claimed by or assigned to the account that posted it" }));
    const out = await loadAdapter(r.f).claimJobOnSupabase({ id: JOB });
    ok(out.ok === false && out.reason === "already_claimed" && patches(r.hits).length === 0, "K2. 403 refusal → no longer available, no direct PATCH");
  }
  {
    const r = recorder("throw");
    const out = await loadAdapter(r.f).claimJobOnSupabase({ id: JOB });
    ok(out.ok === false && out.reason === "network" && patches(r.hits).length === 0, "K3. network error → not claimed, never retried as a direct PATCH");
  }
  {
    const r = recorder(json(503, {}));
    const out = await loadAdapter(r.f).claimJobOnSupabase({ id: JOB });
    ok(out.ok === false && /^claim_failed:503$/.test(out.reason) && patches(r.hits).length === 0, "K4. other server error → not claimed, no direct PATCH");
  }
  {
    const r = recorder(json(409, {}));
    const out = await loadAdapter(r.f).claimJobOnSupabase({ id: JOB });
    ok(out.ok === false && out.conflict === true && patches(r.hits).length === 0, "K5. 409 (one active job per Pro) unchanged");
  }
  {
    const r = recorder(json(200, [{ id: JOB, status: "en_route", pro_id: PRO_ID }]));
    const out = await loadAdapter(r.f).claimJobOnSupabase({ id: JOB });
    ok(out.ok === true && out.mode === "rpc" && patches(r.hits).length === 0, "K6. a successful RPC claim unchanged");
  }
  {
    const r = recorder({ ok: false, status: 404, json: async () => ({}), text: async () => "missing" });
    const out = await loadAdapter(r.f).claimJobOnSupabase({ id: JOB });
    ok(out.ok === false && out.reason === "claim_unavailable" && patches(r.hits).length === 0 && r.hits.length === 1, "K7. a missing RPC (404) is a failure: no direct PATCH, one request only");
  }
  {
    const r = recorder(json(200, [{ id: JOB, status: "en_route", pro_id: "cccccccc-dddd-4eee-8fff-0000000000ff" }]));
    const out = await loadAdapter(r.f).claimJobOnSupabase({ id: JOB });
    ok(out.ok === false && out.reason === "already_claimed" && patches(r.hits).length === 0, "K8. a 2xx whose row belongs to another Pro is not success");
  }
  {
    const r = recorder(json(200, []));
    const out = await loadAdapter(r.f).claimJobOnSupabase({ id: JOB });
    ok(out.ok === false && out.reason === "already_claimed" && patches(r.hits).length === 0, "K9. a 2xx with no claimed row is not success");
  }
  {
    const r = recorder(json(200, { id: JOB, status: "en_route", pro_id: PRO_ID }));
    const out = await loadAdapter(r.f).claimJobOnSupabase({ id: JOB });
    ok(out.ok === true && out.mode === "rpc" && r.hits.length === 1, "K10. a successful RPC claim returning a single object");
  }
  {
    const src = read("backend_adapter.js");
    const fn = src.slice(src.indexOf("async function claimJobOnSupabase"), src.indexOf("// Statuses at or after arrival."));
    ok(!/rest\/v1\/jobs/.test(fn) && !/method:\s*"PATCH"/.test(fn), "K11. claimJobOnSupabase has no direct jobs write left in its source");
    for (const built of ["prototype-pro.html", "index.html"]) {
      const html = read(built);
      const at = html.indexOf("async function claimJobOnSupabase");
      const next = html.slice(at + 10).search(/\n(?:const|let|var|function|async function) /);
      const b = html.slice(at, next < 0 ? html.length : at + 10 + next);
      ok(b.length > 100 && !/rest\/v1\/jobs/.test(b) && !/method:\s*"PATCH"/.test(b), "K12. built " + built + ": claim has no direct jobs write");
    }
  }
}

async function refusalChecks() {
  console.log("R. Refused writes are final (42501 → 403):");
  const refused = json(403, { code: "42501", message: "Materials reimbursement cannot exceed the customer-approved materials amount" });
  const api = loadAdapter(async () => refused);
  const job = s => ({ id: JOB, status: s, backendClaimed: true });
  {
    const r = await api.patchJobWorkStatusOnSupabase(job("materials_approved"), "in_progress", { materials_reimbursed_cents: 99999 });
    ok(r.ok === false && r.reason === "refused" && /cannot exceed/.test(r.message), "R1. receipt over the approved amount → refused with the server's reason");
  }
  {
    const r = await loadAdapter(async () => json(403, { code: "42501", message: "Only the assigned Pro can start diagnosing, from arrived, on a diagnosis job" })).patchJobWorkStatusOnSupabase(job("arrived"), "diagnosing");
    ok(r.reason === "refused" && /start diagnosing/.test(r.message), "R2. start diagnosis refused → refused");
  }
  {
    const r = await loadAdapter(async () => json(403, { code: "42501", message: "A job can only be completed from in_progress" })).patchJobCompleteOnSupabase(job("in_progress"));
    ok(r.reason === "refused" && /in_progress/.test(r.message), "R3. complete refused → refused");
  }
  {
    const r = await loadAdapter(async () => json(403, { code: "42501", message: "Only the Pro can request materials on this job" })).bestEffortPatchMaterialsRequested(job("in_progress"), [{ name: "Part", cost: 10 }], 10);
    ok(r.reason === "refused", "R4. materials request refused → refused");
  }
  {
    const r = await loadAdapter(async () => json(500, {})).patchJobWorkStatusOnSupabase(job("arrived"), "in_progress");
    ok(r.ok === false && r.reason !== "refused", "R5. a server error is not a refusal (the Pro may try again)");
  }
  ok(api.havenJobWriteRefusal(403, "not json").refused === true && api.havenJobWriteRefusal(403, "not json").message === null && api.havenJobWriteRefusal(400, "{}") === null, "R6. only 403 counts as a refusal; a body without a message still is one");
}

// ── App (jsdom, built prototype-pro.html) ────────────────────────────────────
function profileRow() {
  return { id: PRO_ID, role: "pro", display_name: "Test Pro", email: "pro@example.com", first_name: "Test", last_name: "Pro", home_city: "Orlando, FL", work_categories: ["Plumbing"], operating_lat: 28.5, operating_lng: -81.3,
    pro_workspace: { onboardingStatus: "completed", onboardingStep: "done", firstName: "Test", lastName: "Pro", homeCity: "Orlando, FL", travelRadius: 25, workCategories: ["Plumbing"],
      identityVerification: { provider: "persona", status: "verified" }, backgroundCheck: { provider: "checkr", status: "clear" },
      payoutAccount: { provider: "stripe_connect", status: "enabled", payoutsEnabled: true }, taxProfile: { status: "verified" } } };
}
const boardRow = () => ({ id: JOB, status: "posted", pro_id: null, category: "Plumbing", title: "Fix leaking faucet (fixture)", fixed_pro_labor_payout_cents: 6500, requires_diagnosis: false, emergency: false, posted_at: new Date().toISOString(), inspection_fee_cents: 0, city_label: "Orlando", distance_mi: 2.5 });
const activeRow = o => Object.assign({ id: JOB, status: "materials_approved", pro_id: PRO_ID, category: "Plumbing", title: "Fix leaking faucet (fixture)", requires_diagnosis: false,
  inspection_fee_cents: 0, fixed_pro_labor_payout_cents: 6500, city_label: "Orlando, FL", accepted_at: new Date().toISOString(), posted_at: new Date().toISOString(), materials_estimate_cents: 2000, materials_approved_cents: 2000 }, o);

async function renderApp(opts) {
  const { JSDOM, VirtualConsole } = require("jsdom");
  const babel = require("@babel/core");
  const React = require("react");
  const ReactDOMClient = require("react-dom/client");
  let ReactDOMLegacy = {};
  try { ReactDOMLegacy = require("react-dom"); } catch (e) { ReactDOMLegacy = {}; }
  const dom = new JSDOM(read("prototype-pro.html"), { url: "https://localhost/", runScripts: "outside-only", pretendToBeVisual: true, virtualConsole: new VirtualConsole() });
  const { window } = dom;
  window.requestAnimationFrame = window.requestAnimationFrame || (cb => setTimeout(cb, 0));
  window.cancelAnimationFrame = window.cancelAnimationFrame || (id => clearTimeout(id));
  window.localStorage.clear();
  Object.defineProperty(window.navigator, "geolocation", { configurable: true, value: { watchPosition() { return 1; }, clearWatch() {}, getCurrentPosition() {} } });
  const calls = [];
  const state = { rows: opts.rows || [] };
  window.fetch = async (url, init) => {
    url = String(url); init = init || {};
    const call = { url, method: init.method || "GET", body: init.body || null };
    calls.push(call);
    if (url.endsWith("/auth/v1/health")) return json(200, {});
    if (url.includes("/rpc/is_qa_tester")) return json(200, false);
    if (url.includes("/rest/v1/profiles")) return json(200, [profileRow()]);
    if (url.includes("/rpc/jobs_posted_within_radius")) return json(200, opts.board ? [boardRow()] : []);
    if (url.includes("/rpc/pro_claim_job")) return opts.claim();
    if (url.includes("/rpc/")) return json(200, { ok: false, error: "not_found" });
    if (/\/rest\/v1\/jobs\?pro_id=eq\..*status=in\./.test(url)) return json(200, state.rows);
    if (/select=id,status/.test(url)) return json(200, state.rows.length ? [{ id: JOB, status: state.rows[0].status }] : []);
    if (call.method === "PATCH" && /\/rest\/v1\/jobs/.test(url)) return opts.patch ? opts.patch(call) : json(200, []);
    return json(200, []);
  };
  const session = { access_token: "tok", user: { id: PRO_ID, email: "pro@example.com", user_metadata: { role: "pro" } } };
  window.supabase = { createClient() { return { auth: { async getSession() { return { data: { session }, error: null }; }, async getUser() { return { data: { user: session.user }, error: null }; }, onAuthStateChange() { return { data: { subscription: { unsubscribe() {} } } }; }, async signOut() { return { error: null }; } } }; } };
  const ReactDOM = Object.assign({}, ReactDOMLegacy, ReactDOMClient);
  window.React = React; window.ReactDOM = ReactDOM;
  global.window = window; global.document = window.document; global.React = React; global.ReactDOM = ReactDOM;
  const src = window.document.querySelector('script[type="text/babel"]').textContent || "";
  window.eval(babel.transformSync(src, { filename: "p.jsx", babelrc: false, configFile: false,
    presets: [[require.resolve("@babel/preset-env"), { targets: { node: "current" } }], [require.resolve("@babel/preset-react"), { runtime: "classic" }]] }).code);
  return { window, calls, state };
}
const leaf = w => Array.from(w.document.querySelectorAll("#root *")).filter(e => e.children.length === 0 && e.tagName !== "STYLE").map(e => e.textContent).join(" ");
async function waitFor(w, pred, label, tries) { for (let i = 0; i < (tries || 200); i++) { await sleep(25); if (pred(w)) return; } throw new Error("timed out: " + label + "\n" + leaf(w).slice(0, 500)); }
const button = (w, label) => Array.from(w.document.querySelectorAll("button")).find(b => b.textContent.trim() === label);
function clickText(w, re) {
  const el = Array.from(w.document.querySelectorAll("#root *")).filter(e => e.children.length === 0 && re.test((e.textContent || "").trim())).pop();
  if (!el) throw new Error("no element " + re);
  el.dispatchEvent(new w.MouseEvent("click", { bubbles: true }));
}

async function appChecks() {
  console.log("A. App:");
  {
    const app = await renderApp({ board: true, claim: () => json(500, { code: "P0002", message: "job not claimable" }) });
    const w = app.window;
    await waitFor(w, x => !!button(x, "Accept Job"), "board job");
    button(w, "Accept Job").dispatchEvent(new w.MouseEvent("click", { bubbles: true }));
    await waitFor(w, x => leaf(x).includes("This job is no longer available."), "toast");
    ok(!app.calls.some(c => c.method === "PATCH"), "A1. a P0002 claim: “This job is no longer available.”, and no direct PATCH");
    w.close();
  }
  {
    const app = await renderApp({ board: true, claim: () => ({ ok: false, status: 404, json: async () => ({}), text: async () => "missing" }) });
    const w = app.window;
    await waitFor(w, x => !!button(x, "Accept Job"), "board job");
    button(w, "Accept Job").dispatchEvent(new w.MouseEvent("click", { bubbles: true }));
    await waitFor(w, x => leaf(x).includes("Unable to claim this job right now."), "toast");
    ok(!app.calls.some(c => c.method === "PATCH") && !app.calls.some(c => /rpc\/pro_start_live_location/.test(c.url)),
      "A1b. a missing claim RPC (404): “Unable to claim this job right now.”, no direct PATCH, nothing started");
    w.close();
  }
  {
    // The server refuses the step (a 0029 / 0039 rule): plain words + a re-read, never "Try again".
    const app = await renderApp({ rows: [activeRow({ status: "arrived" })], claim: () => json(200, []), patch: () => json(403, { code: "42501", message: "This status move goes backward and is not allowed" }) });
    const w = app.window;
    await waitFor(w, x => leaf(x).includes("My Jobs"), "signed in");
    clickText(w, /My Jobs$/); await sleep(150);
    clickText(w, /Fix leaking faucet/); await sleep(200);
    await waitFor(w, x => !!button(x, "Start Job"), "Start Job");
    const reads0 = app.calls.filter(c => /\/rest\/v1\/jobs\?pro_id=eq\..*status=in\./.test(c.url)).length;
    button(w, "Start Job").dispatchEvent(new w.MouseEvent("click", { bubbles: true }));
    await waitFor(w, x => leaf(x).includes("This step isn't allowed from the job's current stage."), "refusal toast");
    ok(app.calls.some(c => c.method === "PATCH" && /status=eq\.arrived/.test(c.url)), "A2. Start Job sent its PATCH (from arrived)");
    ok(!/Try again/.test(leaf(w)), "A3. a refused step says why in plain words, not “Try again”");
    await waitFor(w, () => app.calls.filter(c => /\/rest\/v1\/jobs\?pro_id=eq\..*status=in\./.test(c.url)).length > reads0, "re-read");
    ok(true, "A4. …and the job is re-read from the server");
    w.close();
  }
}

function sourceChecks() {
  console.log("S. Shipped source:");
  const app = read("home_services_pro_app.jsx");
  ok(!/This job was just taken by another pro\./.test(app) && /This job is no longer available\./.test(app), "S1. one neutral line for a job that is no longer claimable (0039 reveals nothing new)");
  ok((app.match(/showJobWriteRefusal\(/g) || []).length === 5, "S2. start / diagnosis, receipt, complete and materials request show refusals (plus the helper)");
}

(async () => {
  await claimChecks();
  await refusalChecks();
  await appChecks();
  sourceChecks();
  console.log(`OK: backend security compatibility checks passed (${pass} assertions).`);
  process.exit(0);
})().catch(e => { console.error("FAIL:", e && e.message || e); process.exit(1); });
