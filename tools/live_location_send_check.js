#!/usr/bin/env node
"use strict";

/**
 * Live location while Driving to Job (Pro): pro_update_live_location (0032 + 0037 sessions).
 * Founder approved 2026-11-06 (draft); 0037 decisions 2026-11-12, directive 2026-11-28.
 * Covers the brief's list:
 *  1. After a claim to en_route: start, then one POST to /rest/v1/rpc/pro_update_live_location
 *     with { p_job_id, p_session_id, p_lat, p_lng } (+ optional p_captured_at) in the JSON
 *     body. Never GET, never coordinates on any URL, never the 4-argument shape.
 *     A restored en_route job (relaunch) never starts: the Pro taps Resume.
 *  2. No session → no call.
 *  3. Board / unassigned / SIM jobs → no call.
 *  4. Any status other than en_route → no call; a running session stops.
 *  5. rate_limited → continues after the wait; invalid_point → that fix is dropped, the
 *     session continues; session_stopped (and the 30-min expiry) → stops, Resume offered;
 *     tracking_not_active / not_found / not_authenticated / 401 / 403 / other 4xx → stops at once.
 *     Founder-locked retry rule (2026-11-06): thrown fetch, 5xx, 408 and a malformed
 *     success body keep the session and retry after 10 s, 20 s, then 30 s (staying at
 *     30 s); an ok resets to the normal cadence; a retry sends only the latest fix.
 *  Fix 1: location permission denied (from the start, or revoked after sharing) stops
 *     the sender at once, cached fix included; the no-permission notice follows.
 *  Fix 2: sign-out ends the location watch (clearWatch) as well as sending.
 *  C1: a retry / rate_limited wait is a deadline: the latest good fix is sent when it
 *     ends even if it is back near the last success (no 10/30 cadence until an ok).
 *  6. A (0, 0) fix and a fix worse than ~100 m are not sent.
 *  7. Never the operating-area save, never jobs.lat / jobs.lng, never localStorage.
 *  8. The locked notice text on an en_route job screen.
 *  9. Sign-out stops sending and calls pro_stop_live_location({}) first.
 * 11. Stop sharing → pro_stop_live_location({p_job_id}); Resume → pro_resume_live_location.
 * 10. Destination RPC, map flag, arrival gate and board privacy stay green (their own
 *     suites run in `npm run verify`; the shipped-file checks here re-assert the basics).
 *
 * Coordinates are never printed: assertions report booleans only. Fixtures use a
 * public landmark (Orlando City Hall), never a real job's point. fetch and the
 * device location are mocked: this is not certification (Quagon tests the live backend).
 */

const fs = require("fs");
const path = require("path");
const vm = require("vm");
const assert = require("assert");

const root = path.resolve(__dirname, "..");
const PRO_ID = "cccccccc-dddd-4eee-8fff-0000000000b6";
const JOB = "aaaaaaaa-aaaa-4aaa-8aaa-0000000000b6";
const DEST = { lat: 28.538336, lng: -81.379234 };            // destination fixture (public landmark)
const NEAR = { lat: 28.538836, lng: -81.379234 };            // ~55 m north of it
const FAR = { lat: 28.548336, lng: -81.379234 };             // ~1.1 km north of it
const LIVE_PATH = "/rest/v1/rpc/pro_update_live_location";
const START_PATH = "/rest/v1/rpc/pro_start_live_location";
const RESUME_PATH = "/rest/v1/rpc/pro_resume_live_location";
const STOP_PATH = "/rest/v1/rpc/pro_stop_live_location";
const SID = "51515151-2222-4333-8444-0000000000b6";
const SID2 = "52525252-2222-4333-8444-0000000000b6";
const NOTICE = "Sharing your location with this customer until you arrive.";

let pass = 0;
function ok(cond, msg) { assert.ok(cond, msg); pass++; console.log("  ✓ " + msg); }
function read(rel) { return fs.readFileSync(path.join(root, rel), "utf8"); }
function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }
function json(status, body) { return { ok: status >= 200 && status < 300, status, json: async () => body, text: async () => JSON.stringify(body) }; }
const pos = (p, o) => Object.assign({ coords: { latitude: p.lat, longitude: p.lng, accuracy: 10 }, timestamp: Date.now() }, o || {});
// Does a string contain any fixture coordinate (as typed in a URL or stored value)?
const hasCoord = s => [DEST, NEAR, FAR].some(p => String(s).includes(String(p.lat)) || String(s).includes(String(p.lng)));

// ── Sender (pure, fake clock) ────────────────────────────────────────────────
function loadLive() {
  const sandbox = { Math, Number, String, Promise, setTimeout, clearTimeout, Date };
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(read("pro_live_location.js") + "\n;globalThis.__l = { havenLiveShareEligible, havenLiveFix, havenMetersBetween, havenCreateLiveSender, HAVEN_LIVE_NOTICE, HAVEN_LIVE_NO_PERMISSION, HAVEN_LIVE_STOPPED };", sandbox);
  return sandbox.__l;
}
function fakeClock() {
  let t = 1000000, seq = 0;
  const timers = new Map();
  return {
    now: () => t,
    setTimer: (fn, ms) => { const id = ++seq; timers.set(id, { at: t + ms, fn }); return id; },
    clearTimer: id => { timers.delete(id); },
    async advance(ms) {
      const end = t + ms;
      for (;;) {
        let next = null;
        for (const [id, x] of timers) if (x.at <= end && (!next || x.at < next[1].at)) next = [id, x];
        if (!next) break;
        timers.delete(next[0]); t = next[1].at; next[1].fn();
        await flush();
      }
      t = end; await flush();
    },
  };
}
async function flush() { for (let i = 0; i < 10; i++) await Promise.resolve(); }
function makeSender(L, results) {
  const clock = fakeClock();
  const sends = [];
  const stops = [];
  const s = L.havenCreateLiveSender(JOB, {
    now: clock.now, setTimer: clock.setTimer, clearTimer: clock.clearTimer,
    send: async (jobId, fix) => { sends.push({ jobId, fix, at: clock.now() }); const r = typeof results === "function" ? results(sends.length) : results; return r; },
    onStop: code => stops.push(code),
  });
  return { s, clock, sends, stops };
}

async function senderChecks() {
  const L = loadLive();
  console.log("Fix filter:");
  ok(!!L.havenLiveFix(pos(NEAR)), "a good fix is accepted");
  ok(L.havenLiveFix(pos({ lat: 0, lng: 0 })) === null, "6. an exact (0, 0) fix is never sent");
  ok(L.havenLiveFix(pos(NEAR, { coords: { latitude: NEAR.lat, longitude: NEAR.lng, accuracy: 150 } })) === null, "6. a fix worse than 100 m is never sent");
  ok(!!L.havenLiveFix(pos(NEAR, { coords: { latitude: NEAR.lat, longitude: NEAR.lng, accuracy: 100 } })), "a 100 m fix is still sent");
  ok([[NaN, 1], [1, Infinity], [91, 1], [1, -181], ["28", 1]].every(([a, b]) => L.havenLiveFix({ coords: { latitude: a, longitude: b, accuracy: 5 } }) === null), "non-finite or out-of-range values are never sent");
  const f = L.havenLiveFix(pos(NEAR));
  ok(!("accuracy" in f) && Object.keys(f).sort().join() === "capturedAt,lat,lng", "accuracy is checked, never kept or sent");

  console.log("Eligibility:");
  const base = { id: JOB, backendClaimed: true };
  ok(L.havenLiveShareEligible({ ...base, status: "en_route" }, true), "an assigned backend job that is en_route shares");
  ok(["posted", "arrived", "diagnosing", "materials_requested", "materials_approved", "in_progress", "complete", "cancelled", "inspection_completed", "materials_declined"]
    .every(st => !L.havenLiveShareEligible({ ...base, status: st }, true)), "4. every status other than en_route never shares");
  ok(!L.havenLiveShareEligible({ id: JOB, status: "en_route" }, true), "3. an unassigned / board job (not backend-claimed) never shares");
  ok(!L.havenLiveShareEligible({ id: "sim-job-1", status: "en_route", backendClaimed: true }, true), "3. a SIM/demo job never shares");
  ok(!L.havenLiveShareEligible({ ...base, status: "en_route" }, false), "no backend configured → never shares");

  console.log("Cadence:");
  {
    const { s, clock, sends } = makeSender(L, { state: "ok" });
    s.onPosition(pos(NEAR)); await flush();
    ok(sends.length === 1 && sends[0].jobId === JOB, "the first good fix is sent at once");
    await clock.advance(3000); s.onPosition(pos(FAR)); await flush();
    ok(sends.length === 1, "moving: nothing sooner than 10 s after the last send");
    await clock.advance(7000);
    ok(sends.length === 2 && sends[1].at - sends[0].at === 10000 && sends[1].fix.lat === FAR.lat, "moving ≥25 m: the latest fix is sent 10 s after the last");
    await clock.advance(29000);
    ok(sends.length === 2, "not moving: no send before the 30 s heartbeat");
    await clock.advance(1000);
    ok(sends.length === 3 && sends[2].at - sends[1].at === 30000, "not moving: 30 s heartbeat");
    s.onPosition(pos({ lat: FAR.lat + 0.0001, lng: FAR.lng })); await flush(); // ~11 m
    await clock.advance(10000);
    ok(sends.length === 3, "under 25 m of movement stays on the 30 s heartbeat");
    const fixAt = clock.now() - 10000;
    await clock.advance(200000);
    const afterStale = sends.length;
    await clock.advance(300000);
    ok(sends.length === afterStale && sends.every(x => x.fix.receivedAt === undefined || x.at - x.fix.receivedAt <= 120000) && sends[sends.length - 1].at - fixAt <= 120000,
      "a fix older than 2 minutes is not repeated as a heartbeat (a silent device stops the sends)");
    const count = sends.length;
    s.stop(); s.onPosition(pos(NEAR)); await clock.advance(60000);
    ok(sends.length === count && s.isStopped(), "stop() ends the session: no more sends");
  }
  {
    const { s, clock, sends } = makeSender(L, n => (n === 1 ? { state: "rate_limited", retryAfterS: 3 } : { state: "ok" }));
    s.onPosition(pos(NEAR)); await flush();
    await clock.advance(2999);
    ok(sends.length === 1 && !s.isStopped(), "5. rate_limited is not a failure: the session continues");
    await clock.advance(1);
    ok(sends.length === 2, "5. rate_limited: retried after retry_after_s");
  }
  {
    const { s, clock, sends } = makeSender(L, n => (n === 1 ? { state: "rate_limited" } : { state: "ok" }));
    s.onPosition(pos(NEAR)); await flush();
    await clock.advance(3999);
    ok(sends.length === 1, "rate_limited without retry_after_s: waits 4 s");
    await clock.advance(1);
    ok(sends.length === 2, "rate_limited without retry_after_s: retried at 4 s");
  }
  for (const code of ["tracking_not_active", "not_found", "not_authenticated", "invalid_point", "http_400"]) {
    const { s, clock, sends, stops } = makeSender(L, { state: "stop", error: code });
    s.onPosition(pos(NEAR)); await flush();
    s.onPosition(pos(FAR)); await clock.advance(120000);
    ok(sends.length === 1 && s.isStopped() && stops[0] === code, "5. " + code + " stops the session");
  }
  {
    const { s, clock, sends } = makeSender(L, n => (n === 1 ? { state: "retry" } : { state: "ok" }));
    s.onPosition(pos(NEAR)); await flush();
    await clock.advance(9999);
    ok(sends.length === 1 && !s.isStopped(), "no connection: the session is kept (not a refusal)");
    await clock.advance(1);
    ok(sends.length === 2, "no connection: tried again 10 s later");
  }
  {
    // Founder-locked backoff: 10 s, 20 s, 30 s, 30 s ... then an ok resets the cadence.
    const results = ["retry", "retry", "retry", "retry", "retry", "ok", "ok", "retry", "retry", "ok", "ok"];
    const { s, clock, sends } = makeSender(L, n => ({ state: results[n - 1] || "ok" }));
    // A fresh fix arrives every 5 s, each one ~110 m further on (always "moving").
    // Fixes land between send times (offset 2.5 s) so "latest at send time" is unambiguous.
    let k = 0;
    const fed = [];
    const feed = () => { const lat = NEAR.lat + 0.001 * (++k); fed.push({ lat, at: clock.now() }); s.onPosition(pos({ lat, lng: NEAR.lng })); };
    feed(); await flush();
    await clock.advance(2500);
    for (let i = 0; i < 40; i++) { feed(); await flush(); await clock.advance(5000); }
    const gaps = sends.slice(1).map((x, i) => x.at - sends[i].at);
    ok(JSON.stringify(gaps.slice(0, 5)) === JSON.stringify([10000, 20000, 30000, 30000, 30000]), "4. retryable failures back off 10 s, 20 s, 30 s, then stay at 30 s");
    ok(!s.isStopped(), "4. the session stays alive through repeated outages");
    ok(gaps[5] === 10000 && gaps[6] === 10000, "4. an ok resets the backoff to the normal 10 s moving cadence");
    ok(gaps[7] === 10000 && gaps[8] === 20000 && gaps[9] === 10000, "4. a later outage starts the backoff again at 10 s, then 20 s (the ok reset it)");
    const latestAt = t => fed.filter(f => f.at <= t).pop();
    ok(sends.every(x => x.fix.lat === latestAt(x.at).lat), "5. every attempt (retries included) sends only the latest good fix");
    ok(new Set(sends.map(x => x.fix.lat)).size === sends.length && sends.length === 1 + gaps.length, "5. no queued trail: one point per attempt, missed fixes are never uploaded later");
  }
  {
    // C1 (paper QA of a96f366): the retry wait is a deadline, not a floor. ok at A,
    // retryable failure at a far point B, then a good point C back near A during the
    // first 10 s wait: C goes at the locked 10 s retry (then 20 s), not at a 30 s heartbeat.
    const results = ["ok", "retry", "retry", "ok", "ok"];
    const { s, clock, sends } = makeSender(L, n => ({ state: results[n - 1] || "ok" }));
    const A = NEAR, B = FAR, C = { lat: NEAR.lat + 0.0001, lng: NEAR.lng }; // C ≈ 11 m from A
    s.onPosition(pos(A)); await flush();                       // t=0   A sent, ok
    await clock.advance(10000); s.onPosition(pos(B)); await flush(); // t=10 B sent, retryable failure
    await clock.advance(5000); s.onPosition(pos(C)); await flush();  // t=15 C arrives near A
    await clock.advance(5000);                                  // t=20 the 10 s retry deadline
    const at = i => sends[i] && (sends[i].at - sends[0].at) / 1000;
    ok(sends.length === 3 && at(2) === 20, "C1. near the last success: the first retry still goes at the locked 10 s (t=20 s, not 30 s)");
    ok(sends[2].fix.lat === C.lat, "C1. the retry sends the latest fix (C), not the failed point B");
    await clock.advance(20000);                                 // t=40 second retry (20 s wait)
    ok(sends.length === 4 && at(3) === 40 && sends[3].fix.lat === C.lat, "C1. the next retry follows the locked 20 s wait, still not moved");
    ok(sends.filter(x => x.fix.lat === B.lat).length === 1, "C1. the failed point B is never re-sent or queued");
    await clock.advance(29999);
    ok(sends.length === 4, "C1. after the ok, not moving: back to the 30 s heartbeat");
    await clock.advance(1);
    ok(sends.length === 5 && at(4) === 70, "C1. heartbeat 30 s after the ok");
  }
  {
    // rate_limited deadline: ok at A, rate_limited (3 s) at far B, then C near A.
    const results = ["ok", "rate_limited", "ok"];
    const { s, clock, sends } = makeSender(L, n => (results[n - 1] === "rate_limited" ? { state: "rate_limited", retryAfterS: 3 } : { state: "ok" }));
    const C = { lat: NEAR.lat + 0.0001, lng: NEAR.lng };
    s.onPosition(pos(NEAR)); await flush();
    await clock.advance(10000); s.onPosition(pos(FAR)); await flush();  // t=10 rate_limited, retry_after_s 3
    await clock.advance(1000); s.onPosition(pos(C)); await flush();     // t=11 C near the last success
    await clock.advance(1999);
    ok(sends.length === 2, "rate_limited: nothing before retry_after_s");
    await clock.advance(1);
    ok(sends.length === 3 && sends[2].at - sends[1].at === 3000 && sends[2].fix.lat === C.lat, "rate_limited near the last success: the latest fix goes when retry_after_s elapses (no extra heartbeat wait)");
  }
  {
    // A deadline never sends a fix older than 2 minutes.
    const { s, clock, sends } = makeSender(L, n => ({ state: n === 1 ? "ok" : "retry" }));
    s.onPosition(pos(NEAR)); await flush();
    await clock.advance(10000); s.onPosition(pos(FAR)); await flush();  // retry → deadlines 10, 20, 30, 30…
    await clock.advance(600000);
    ok(sends.every(x => x.at - x.fix.receivedAt <= 120000), "a retry deadline never sends a fix older than 2 minutes");
  }
  {
    // After an ok the stationary heartbeat is back at 30 s.
    const { s, clock, sends } = makeSender(L, n => ({ state: n === 1 ? "retry" : "ok" }));
    s.onPosition(pos(NEAR)); await flush();
    await clock.advance(10000);
    ok(sends.length === 2, "retry then ok");
    s.onPosition(pos(NEAR)); await flush();
    await clock.advance(29999);
    ok(sends.length === 2, "after the reset, not moving: no send before 30 s");
    await clock.advance(1);
    ok(sends.length === 3, "after the reset, not moving: 30 s heartbeat");
  }
  {
    // Retries never resend a fix older than 2 minutes.
    const { s, clock, sends } = makeSender(L, { state: "retry" });
    s.onPosition(pos(NEAR)); await flush();
    await clock.advance(600000);
    ok(sends.every(x => x.at - x.fix.receivedAt <= 120000) && JSON.stringify(sends.map(x => (x.at - sends[0].at) / 1000)) === "[0,10,30,60,90,120]", "5. a retry never sends a fix older than 2 minutes");
  }
  {
    const { s, clock, sends } = makeSender(L, { state: "ok" });
    s.onPosition(pos({ lat: 0, lng: 0 })); s.onPosition(pos(NEAR, { coords: { latitude: NEAR.lat, longitude: NEAR.lng, accuracy: 500 } }));
    await clock.advance(60000);
    ok(sends.length === 0, "6. junk and inaccurate fixes never start a send");
  }
}

// ── Adapter ──────────────────────────────────────────────────────────────────
function loadAdapter(fetchImpl, withSession) {
  const session = withSession ? { access_token: "tok", user: { id: PRO_ID, email: "pro@example.com", user_metadata: { role: "pro" } } } : null;
  const store = {};
  const sandbox = {
    console: { log() {}, warn() {}, error() {} }, atob,
    window: { localStorage: { getItem: k => (k in store ? store[k] : null), setItem: (k, v) => { store[k] = String(v); }, removeItem: k => { delete store[k]; } },
      supabase: { createClient() { return { auth: { async getSession() { return { data: { session }, error: null }; }, async getUser() { return { data: { user: session && session.user }, error: null }; }, onAuthStateChange() { return { data: { subscription: { unsubscribe() {} } } }; } } }; } } },
    fetch: fetchImpl, URL, encodeURIComponent, Date, JSON, Math, Array, Object, String, Number, Error, Promise, Set, Map,
    INSPECTION_VISIT_FEE: 45, CONVENIENCE_FEE: 30, ACTIVE_BLOCK_STATUSES: new Set(["en_route", "arrived", "diagnosing", "materials_requested", "materials_approved", "in_progress"]),
  };
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(read("backend_adapter.js") + "\n;globalThis.__api = { sendProLiveLocation };", sandbox);
  return { api: sandbox.__api, store };
}
async function adapterChecks() {
  console.log("Write path (adapter):");
  const fix = { lat: NEAR.lat, lng: NEAR.lng, capturedAt: Date.UTC(2026, 10, 6, 18, 0, 0) };
  {
    const hits = [];
    const { api, store } = loadAdapter(async (url, init) => { hits.push({ url: String(url), init }); return json(200, { ok: true, received_at: "2026-11-06T18:00:01Z" }); }, true);
    const r = await api.sendProLiveLocation(JOB, SID, fix);
    const h = hits[0];
    const body = JSON.parse(h.init.body);
    ok(r.state === "ok" && hits.length === 1, "1. ok:true → one call, ok");
    ok(h.init.method === "POST" && new URL(h.url).pathname === LIVE_PATH && !new URL(h.url).search, "1. POST to /rest/v1/rpc/pro_update_live_location with no query string");
    ok(Object.keys(body).sort().join() === "p_captured_at,p_job_id,p_lat,p_lng,p_session_id" && body.p_job_id === JOB && body.p_session_id === SID && body.p_lat === NEAR.lat && body.p_lng === NEAR.lng, "1. the point travels only in the JSON body { p_job_id, p_session_id, p_lat, p_lng, p_captured_at }");
    ok(body.p_captured_at === "2026-11-06T18:00:00.000Z", "1. p_captured_at is the device fix time as UTC ISO");
    ok(!hasCoord(h.url), "1. no coordinates on the URL");
    ok(h.init.headers.apikey && /^Bearer tok$/.test(h.init.headers.Authorization) && h.init.headers["Content-Type"] === "application/json" && h.init.headers.Accept === "application/json", "anon apikey + session JWT, JSON headers");
    ok(!Object.values(store).some(hasCoord), "7. nothing is written to localStorage");
    const r2 = await api.sendProLiveLocation(JOB, SID, { lat: NEAR.lat, lng: NEAR.lng, capturedAt: null });
    ok(r2.state === "ok" && !("p_captured_at" in JSON.parse(hits[1].init.body)), "p_captured_at is left out when the device gave no time");
  }
  {
    let called = 0;
    const { api } = loadAdapter(async () => { called++; return json(200, { ok: true }); }, false);
    const r = await api.sendProLiveLocation(JOB, SID, fix);
    ok(called === 0 && r.state === "stop" && r.error === "not_authenticated", "2. no session → no call, session stops");
  }
  for (const [label, resp, want] of [
    ["rate_limited", () => json(200, { ok: false, error: "rate_limited", retry_after_s: 3 }), r => r.state === "rate_limited" && r.retryAfterS === 3],
    ["tracking_not_active", () => json(200, { ok: false, error: "tracking_not_active" }), r => r.state === "stop" && r.error === "tracking_not_active"],
    ["not_found", () => json(200, { ok: false, error: "not_found" }), r => r.state === "stop" && r.error === "not_found"],
    ["not_authenticated", () => json(200, { ok: false, error: "not_authenticated" }), r => r.state === "stop" && r.error === "not_authenticated"],
    ["invalid_point", () => json(200, { ok: false, error: "invalid_point" }), r => r.state === "skip"],
    ["session_stopped", () => json(200, { ok: false, error: "session_stopped" }), r => r.state === "stop" && r.error === "session_stopped"],
    ["session_stopped expired", () => json(200, { ok: false, error: "session_stopped", reason: "expired" }), r => r.state === "stop" && r.error === "session_stopped" && r.reason === "expired"],
    ["401", () => json(401, {}), r => r.state === "stop" && r.error === "not_authenticated"],
    ["403", () => json(403, {}), r => r.state === "stop" && r.error === "not_authenticated"],
    ["400", () => json(400, {}), r => r.state === "stop"],
    ["404", () => json(404, {}), r => r.state === "stop"],
    ["429", () => json(429, {}), r => r.state === "rate_limited"],
    ["500", () => json(500, {}), r => r.state === "retry"],
    ["503", () => json(503, {}), r => r.state === "retry"],
    ["408", () => json(408, {}), r => r.state === "retry"],
    ["network", () => { throw new Error("offline"); }, r => r.state === "retry"],
    ["malformed: not JSON", () => ({ ok: true, status: 200, json: async () => { throw new SyntaxError("bad"); } }), r => r.state === "retry"],
    ["malformed: null", () => json(200, null), r => r.state === "retry"],
    ["malformed: array", () => json(200, []), r => r.state === "retry"],
    ["malformed: {}", () => json(200, {}), r => r.state === "retry"],
    ["malformed: ok not boolean", () => json(200, { ok: "yes" }), r => r.state === "retry"],
    ["malformed: ok false without error", () => json(200, { ok: false }), r => r.state === "retry"],
  ]) {
    const { api } = loadAdapter(async () => resp(), true);
    const retry = /^(5\d\d|408|network|malformed)/.test(label);
    ok(want(await api.sendProLiveLocation(JOB, SID, fix)), "5. " + label + " → " + (label === "rate_limited" || label === "429" ? "wait and continue" : label === "invalid_point" ? "drop that fix, keep the session" : retry ? "keep the session, retry with backoff" : "stop"));
  }
}

// ── App (jsdom, built prototype-pro.html) ────────────────────────────────────
function profileRow() {
  return {
    id: PRO_ID, role: "pro", display_name: "Test Pro", email: "pro@example.com", first_name: "Test", last_name: "Pro",
    home_city: "Orlando, FL", work_categories: ["Plumbing"], operating_lat: 28.5, operating_lng: -81.3,
    pro_workspace: {
      onboardingStatus: "completed", onboardingStep: "done", firstName: "Test", lastName: "Pro", homeCity: "Orlando, FL",
      travelRadius: 25, workCategories: ["Plumbing"],
      identityVerification: { provider: "persona", status: "verified" }, backgroundCheck: { provider: "checkr", status: "clear" },
      payoutAccount: { provider: "stripe_connect", status: "enabled", payoutsEnabled: true }, taxProfile: { status: "verified" },
    },
  };
}
const activeRow = o => Object.assign({ id: JOB, status: "en_route", pro_id: PRO_ID, category: "Plumbing", title: "Fix leaking faucet (fixture)", requires_diagnosis: false,
  inspection_fee_cents: 0, fixed_pro_labor_payout_cents: 6500, city_label: "Orlando, FL", accepted_at: new Date().toISOString(), posted_at: new Date().toISOString() }, o);
const boardRow = o => Object.assign({ id: JOB, status: "posted", pro_id: null, category: "Plumbing", title: "Fix leaking faucet (fixture)",
  fixed_pro_labor_payout_cents: 6500, requires_diagnosis: false, emergency: false, posted_at: new Date().toISOString(), inspection_fee_cents: 0, city_label: "Orlando", distance_mi: 2.5 }, o);
const DEST_OK = { ok: true, job_id: JOB, status: "en_route", destination: { lat: DEST.lat, lng: DEST.lng, source: "stored_job_point" }, address: { line: null, unit: null, access_notes: null }, city_label: "Orlando, FL" };

async function renderApp(opts) {
  const { JSDOM, VirtualConsole } = require("jsdom");
  const babel = require("@babel/core");
  const React = require("react");
  const ReactDOMClient = require("react-dom/client");
  let ReactDOMLegacy = {};
  try { ReactDOMLegacy = require("react-dom"); } catch (e) { ReactDOMLegacy = {}; }
  const vc = new VirtualConsole();
  const logged = [];
  for (const k of ["log", "warn", "error", "info"]) vc.on(k, (...a) => logged.push(a.map(String).join(" ")));
  const dom = new JSDOM(read("prototype-pro.html"), { url: "https://localhost/", runScripts: "outside-only", pretendToBeVisual: true, virtualConsole: vc });
  const { window } = dom;
  window.requestAnimationFrame = window.requestAnimationFrame || (cb => setTimeout(cb, 0));
  window.cancelAnimationFrame = window.cancelAnimationFrame || (id => clearTimeout(id));
  window.localStorage.clear();
  const geo = { watchers: new Map(), all: [], seq: 0, cleared: 0, delivered: { after: 0 } };
  geo.emit = p => { for (const w of geo.watchers.values()) w.ok(p); };
  // Like a platform that still fires a cleared watch once: the app must ignore it.
  geo.emitAll = p => { for (const w of geo.all) { if (geo.watchers.has(w.id)) geo.delivered.after++; w.ok(p); } };
  geo.fail = code => { for (const w of geo.watchers.values()) if (w.err) w.err({ code }); };
  Object.defineProperty(window.navigator, "geolocation", { configurable: true, value: {
    watchPosition(okCb, errCb) {
      const id = ++geo.seq; geo.watchers.set(id, { ok: okCb, err: errCb }); geo.all.push({ id, ok: okCb });
      setTimeout(() => { if (!geo.watchers.has(id)) return; if (opts.denied) errCb && errCb({ code: 1 }); else okCb(pos(opts.at || NEAR)); }, 5);
      return id;
    },
    clearWatch(id) { if (geo.watchers.delete(id)) geo.cleared++; },
    getCurrentPosition(okCb) { okCb(pos(opts.at || NEAR)); },
  } });
  const calls = [];
  const state = { rows: opts.rows || [], session: { access_token: "tok", user: { id: PRO_ID, email: "pro@example.com", user_metadata: { role: "pro" } } } };
  window.fetch = async (url, init) => {
    url = String(url); init = init || {};
    const call = { url, method: init.method || "GET", body: init.body || null };
    calls.push(call);
    if (url.endsWith("/auth/v1/health")) return json(200, {});
    if (url.includes("/rpc/is_qa_tester")) return json(200, false);
    if (url.includes("/rest/v1/profiles")) return json(200, [profileRow()]);
    if (url.includes(LIVE_PATH)) return opts.live(calls.filter(c => c.url.includes(LIVE_PATH)).length);
    if (url.includes(START_PATH)) return opts.start ? opts.start(calls.filter(c => c.url.includes(START_PATH)).length) : json(200, { ok: true, session_id: SID, started_at: new Date().toISOString() });
    if (url.includes(RESUME_PATH)) return opts.resume ? opts.resume(calls.filter(c => c.url.includes(RESUME_PATH)).length) : json(200, { ok: true, session_id: SID2, started_at: new Date().toISOString() });
    if (url.includes(STOP_PATH) && opts.stopThrows) throw new TypeError("Failed to fetch");
    if (url.includes(STOP_PATH)) { state.stopsBeforeSignOut = state.session ? (state.stopsBeforeSignOut || 0) + 1 : state.stopsBeforeSignOut; return json(200, { ok: true, stopped: true }); }
    if (url.includes("/rpc/get_assigned_job_destination")) return json(200, DEST_OK);
    if (url.includes("/rpc/jobs_posted_within_radius")) return json(200, opts.board ? [boardRow()] : []);
    if (url.includes("/rpc/pro_claim_job")) { state.rows = [activeRow()]; return json(200, [{ id: JOB, status: "en_route", pro_id: PRO_ID, city_label: "Orlando" }]); }
    if (/\/rest\/v1\/jobs\?pro_id=eq\..*status=in\./.test(url)) return json(200, state.rows);
    if (/select=id,status$/.test(url)) return json(200, [{ id: JOB, status: (state.rows[0] && state.rows[0].status) || "en_route" }]);
    if (call.method === "PATCH" && /\/rest\/v1\/jobs/.test(url)) {
      const body = JSON.parse(init.body || "{}");
      if (body.status) state.rows = state.rows.map(r => ({ ...r, status: body.status }));
      return json(200, [{ id: JOB, status: body.status || "arrived", pro_id: PRO_ID }]);
    }
    return json(200, []);
  };
  window.supabase = { createClient() { return { auth: {
    async getSession() { return { data: { session: state.session }, error: null }; },
    async getUser() { return { data: { user: state.session && state.session.user }, error: null }; },
    onAuthStateChange() { return { data: { subscription: { unsubscribe() {} } } }; },
    async signOut() { state.stopCallsAtSignOut = calls.filter(c => c.url.includes(STOP_PATH)).length; if (opts.signOutFails) return { error: { message: "network" } }; state.session = null; return { error: null }; },
  } }; } };
  const ReactDOM = Object.assign({}, ReactDOMLegacy, ReactDOMClient);
  window.React = React; window.ReactDOM = ReactDOM;
  global.window = window; global.document = window.document; global.React = React; global.ReactDOM = ReactDOM;
  const src = window.document.querySelector('script[type="text/babel"]').textContent || "";
  window.eval(babel.transformSync(src, { filename: "p.jsx", babelrc: false, configFile: false,
    presets: [[require.resolve("@babel/preset-env"), { targets: { node: "current" } }], [require.resolve("@babel/preset-react"), { runtime: "classic" }]] }).code);
  return { window, calls, state, geo, logged };
}
const leaf = w => Array.from(w.document.querySelectorAll("#root *")).filter(e => e.children.length === 0 && e.tagName !== "STYLE").map(e => e.textContent).join(" ");
async function waitFor(w, pred, label, tries) { for (let i = 0; i < (tries || 200); i++) { await sleep(25); if (pred(w)) return; } throw new Error("timed out: " + label); }
function clickText(w, re) {
  const el = Array.from(w.document.querySelectorAll("#root *")).filter(e => e.children.length === 0 && re.test((e.textContent || "").trim())).pop();
  if (!el) throw new Error("no element " + re);
  el.dispatchEvent(new w.MouseEvent("click", { bubbles: true }));
}
const button = (w, label, inDialog) => Array.from(w.document.querySelectorAll("button")).find(b => b.textContent.trim() === label && (inDialog === undefined || !!b.closest('[role="dialog"]') === inDialog));
const liveCalls = calls => calls.filter(c => c.url.includes(LIVE_PATH));
const rpcCalls = (calls, p) => calls.filter(c => c.url.includes(p));
// A restored en_route job (relaunch / sign-in) has no session: open it and tap Resume.
async function openJobAndResume(app) {
  const w = app.window;
  await waitFor(w, x => leaf(x).includes("My Jobs"), "signed in");
  clickText(w, /My Jobs$/); await sleep(150);
  clickText(w, /Fix leaking faucet/); await sleep(200);
  await waitFor(w, x => !!x.document.querySelector('[data-testid="live-share-resume"]'), "Resume button");
  w.document.querySelector('[data-testid="live-share-resume"]').dispatchEvent(new w.MouseEvent("click", { bubbles: true }));
}
const notice = w => w.document.querySelector('[data-testid="live-share-notice"]');
const noticeText = w => Array.from(notice(w).querySelectorAll('span:not([aria-hidden="true"])')).map(x => x.textContent).join("").trim();
// rate_limited with a 0.2 s wait makes the app retry quickly, so "still sending"
// and "stopped sending" can be observed in real time.
const fastRateLimited = () => json(200, { ok: false, error: "rate_limited", retry_after_s: 0.2 });

function noLeaks(app, label) {
  const w = app.window;
  const ls = Object.keys(w.localStorage).map(k => w.localStorage.getItem(k)).join("\n");
  ok(!app.calls.some(c => hasCoord(c.url)), "1. " + label + ": no coordinates on any request URL");
  ok(!liveCalls(app.calls).some(c => c.method !== "POST"), "1. " + label + ": the live-location RPC is only ever POSTed");
  ok(!app.calls.some(c => /\/rest\/v1\/profiles/.test(c.url) && c.method !== "GET") && !app.calls.some(c => c.body && /operating_lat|operating_lng/.test(c.body)), "7. " + label + ": the operating area is never written");
  ok(!app.calls.some(c => /\/rest\/v1\/jobs/.test(c.url) && c.method !== "GET" && c.body && /"lat"|"lng"/.test(c.body)), "7. " + label + ": jobs.lat / jobs.lng are never written");
  ok(!hasCoord(ls), "7. " + label + ": the live point is never in localStorage");
  ok(!app.logged.some(hasCoord), "no coordinates in console output");
}

async function appChecks() {
  console.log("App: claim from the board → start → sending:");
  {
    const app = await renderApp({ board: true, live: () => json(200, { ok: true, received_at: new Date().toISOString() }) });
    const w = app.window;
    await waitFor(w, x => leaf(x).includes("Fix leaking faucet"), "board job");
    ok(liveCalls(app.calls).length === 0 && rpcCalls(app.calls, START_PATH).length === 0, "3. a board (unassigned) job never starts or sends");
    button(w, "Accept Job").dispatchEvent(new w.MouseEvent("click", { bubbles: true }));
    await waitFor(w, () => liveCalls(app.calls).length >= 1, "first live send after the claim");
    await sleep(150);
    const st = rpcCalls(app.calls, START_PATH);
    ok(st.length === 1 && st[0].method === "POST" && JSON.parse(st[0].body).p_job_id === JOB && rpcCalls(app.calls, RESUME_PATH).length === 0, "1. Driving to Job on this device: one pro_start_live_location({p_job_id}), no resume");
    const c = liveCalls(app.calls)[0];
    const body = JSON.parse(c.body);
    ok(liveCalls(app.calls).length === 1 && c.method === "POST" && new URL(c.url).pathname === LIVE_PATH && !new URL(c.url).search, "1. after the start: one POST to pro_update_live_location, no query string");
    ok(body.p_job_id === JOB && body.p_session_id === SID && body.p_lat === NEAR.lat && body.p_lng === NEAR.lng && typeof body.p_captured_at === "string", "1. the device point is in the JSON body with the job id, the session id and fix time");
    ok(app.calls.indexOf(st[0]) < app.calls.indexOf(c), "1. start comes before the first update");
    ok(app.geo.watchers.size === 1, "one location watch (the existing one), not a second");
    noLeaks(app, "claim");
    w.close();
  }

  console.log("App: what the Pro sees when Accept Job starts sharing (directive 2026-11-29):");
  {
    const app = await renderApp({ board: true, live: () => json(200, { ok: true, received_at: new Date().toISOString() }) });
    const w = app.window;
    await waitFor(w, x => leaf(x).includes("Fix leaking faucet"), "board job");
    ok(app.geo.watchers.size === 0, "U1. before Accept Job: no location watch, so no OS location prompt yet");
    ok(!/location/i.test(button(w, "Accept Job").closest("div").textContent), "U2. the board card itself says nothing about location (no in-app notice before the tap)");
    button(w, "Accept Job").dispatchEvent(new w.MouseEvent("click", { bubbles: true }));
    await waitFor(w, () => liveCalls(app.calls).length >= 1, "first live send after the claim");
    const claim = app.calls.find(c => c.url.includes("/rpc/pro_claim_job"));
    const start = rpcCalls(app.calls, START_PATH)[0];
    ok(claim && start && app.calls.indexOf(claim) < app.calls.indexOf(start), "U3. the tap is the only consent step: claim, then pro_start_live_location, no extra dialog");
    ok(!w.document.querySelector('[role="dialog"]'), "U4. no confirmation dialog appears");
    ok(app.geo.watchers.size === 1, "U5. the watch (and the first-time OS prompt) begins only after the claim");
    await waitFor(w, x => !!notice(x) && notice(x).getAttribute("data-live-state") === "sharing", "sharing notice");
    ok(noticeText(w).startsWith(NOTICE) && !!w.document.querySelector('[data-testid="live-share-stop"]'), "U6. the job screen says “" + NOTICE + "” with Stop sharing");
    w.close();
  }

  console.log("App: restored en_route job (relaunch): no automatic start; Resume; notice; arrival stops sending:");
  {
    const app = await renderApp({ rows: [activeRow()], at: NEAR, live: fastRateLimited });
    const w = app.window;
    await waitFor(w, x => leaf(x).includes("My Jobs"), "signed in");
    await sleep(800);
    ok(liveCalls(app.calls).length === 0 && rpcCalls(app.calls, START_PATH).length === 0 && rpcCalls(app.calls, RESUME_PATH).length === 0, "0037: a restored en_route job with no stored session never starts, resumes or sends by itself");
    clickText(w, /My Jobs$/); await sleep(150);
    clickText(w, /Fix leaking faucet/); await sleep(200);
    await waitFor(w, x => !!notice(x) && notice(x).getAttribute("data-live-state") === "off", "off notice");
    ok(!!w.document.querySelector('[data-testid="live-share-resume"]') && w.document.querySelector('[data-testid="live-share-resume"]').textContent.trim() === "Resume location sharing", "0037: the Pro sees “Resume location sharing”");
    w.document.querySelector('[data-testid="live-share-resume"]').dispatchEvent(new w.MouseEvent("click", { bubbles: true }));
    await waitFor(w, () => liveCalls(app.calls).length >= 3, "sending after Resume");
    ok(rpcCalls(app.calls, RESUME_PATH).length === 1 && rpcCalls(app.calls, START_PATH).length === 0 && liveCalls(app.calls).every(c => JSON.parse(c.body).p_session_id === SID2), "0037: Resume → pro_resume_live_location only; every update uses the new session id");
    ok(true, "5. rate_limited keeps the session going in the app (several attempts after waits)");
    await waitFor(w, x => !!notice(x) && notice(x).getAttribute("data-live-state") === "sharing", "sharing notice");
    ok(noticeText(w).startsWith(NOTICE) && notice(w).getAttribute("data-live-state") === "sharing", "8. the en_route job screen shows exactly: " + NOTICE);
    const ctrls = Array.from(notice(w).querySelectorAll("button,input,[role=switch]"));
    ok(ctrls.length === 1 && ctrls[0].getAttribute("data-testid") === "live-share-stop" && ctrls[0].textContent.trim() === "Stop sharing", "8. a notice with one control: Stop sharing (not a switch)");
    await waitFor(w, x => !!button(x, "I've Arrived"), "arrival unlocked");
    ok(true, "10. the arrival gate still opens near the RPC destination");
    button(w, "I've Arrived").dispatchEvent(new w.MouseEvent("click", { bubbles: true }));
    await waitFor(w, () => app.state.rows[0].status === "arrived" && !notice(w), "arrived");
    await sleep(300);
    const n = liveCalls(app.calls).length;
    app.geo.emit(pos(FAR)); await sleep(800);
    ok(liveCalls(app.calls).length === n, "4. after Arrived nothing more is sent");
    ok(app.geo.watchers.size === 0, "4. the location watch ends when no job is en_route");
    ok(!w.document.querySelector('[data-testid="live-share-resume"]'), "0037: no Resume after Arrived");
    noLeaks(app, "arrival");
    w.close();
  }

  console.log("App: non-en_route statuses never send:");
  for (const st of ["arrived", "in_progress", "diagnosing"]) {
    const app = await renderApp({ rows: [activeRow({ status: st })], live: () => json(200, { ok: true }) });
    const w = app.window;
    await waitFor(w, x => leaf(x).includes("My Jobs"), "signed in");
    await sleep(500);
    ok(liveCalls(app.calls).length === 0 && rpcCalls(app.calls, START_PATH).length === 0, "4. a restored " + st + " job never starts or sends");
    w.close();
  }

  console.log("App: stopping responses:");
  for (const [code, wantState, resume] of [["tracking_not_active", "stopped", false], ["not_found", "stopped", false], ["not_authenticated", "stopped", false], ["session_stopped", "off", true]]) {
    const app = await renderApp({ rows: [activeRow()], live: () => json(200, { ok: false, error: code }) });
    const w = app.window;
    await openJobAndResume(app);
    await waitFor(w, () => liveCalls(app.calls).length >= 1, "first send");
    app.geo.emit(pos(FAR)); await sleep(600); app.geo.emit(pos(NEAR)); await sleep(400);
    ok(liveCalls(app.calls).length === 1, "5. " + code + ": sending stops after the first refusal");
    await waitFor(w, x => !!notice(x) && notice(x).getAttribute("data-live-state") === wantState, code + " notice");
    ok(noticeText(w) !== NOTICE && !!w.document.querySelector('[data-testid="live-share-resume"]') === resume, "5. " + code + ": the screen says the location isn't being shared" + (resume ? "; Resume is offered" : "; no Resume"));
    ok(rpcCalls(app.calls, START_PATH).length === 0 && rpcCalls(app.calls, RESUME_PATH).length === 1, "5. " + code + ": never starts or resumes by itself");
    w.close();
  }
  {
    const app = await renderApp({ rows: [activeRow()], live: () => json(200, { ok: false, error: "session_stopped", reason: "expired" }) });
    const w = app.window;
    await openJobAndResume(app);
    await waitFor(w, x => !!notice(x) && notice(x).getAttribute("data-live-state") === "off" && /30 minutes/.test(noticeText(x)), "expired notice");
    ok(/no location was sent for 30 minutes/.test(noticeText(w)) && !!w.document.querySelector('[data-testid="live-share-resume"]'), "0037 §6: the 30-minute expiry says so and offers Resume");
    w.close();
  }
  {
    const app = await renderApp({ rows: [activeRow()], live: n => (n === 1 ? json(200, { ok: false, error: "invalid_point" }) : json(200, { ok: false, error: "rate_limited", retry_after_s: 0.2 })) });
    const w = app.window;
    await openJobAndResume(app);
    await waitFor(w, () => liveCalls(app.calls).length >= 1, "first send");
    app.geo.emit(pos(FAR));
    await waitFor(w, () => liveCalls(app.calls).length >= 2, "next fix sent (normal 10 s spacing)", 600);
    ok(notice(w).getAttribute("data-live-state") === "sharing", "5. invalid_point: that fix is dropped and the session goes on");
    w.close();
  }
  for (const [label, status] of [["401", 401], ["403", 403]]) {
    const app = await renderApp({ rows: [activeRow()], live: () => json(status, {}) });
    const w = app.window;
    await openJobAndResume(app);
    await waitFor(w, () => liveCalls(app.calls).length >= 1, "first send");
    app.geo.emit(pos(FAR)); await sleep(600);
    ok(liveCalls(app.calls).length === 1, "5. " + label + ": sending stops");
    w.close();
  }

  console.log("App: Stop sharing and Resume:");
  {
    const app = await renderApp({ rows: [activeRow()], live: fastRateLimited });
    const w = app.window;
    await openJobAndResume(app);
    await waitFor(w, () => liveCalls(app.calls).length >= 2, "sending");
    await waitFor(w, x => !!x.document.querySelector('[data-testid="live-share-stop"]'), "Stop sharing");
    w.document.querySelector('[data-testid="live-share-stop"]').dispatchEvent(new w.MouseEvent("click", { bubbles: true }));
    await waitFor(w, () => rpcCalls(app.calls, STOP_PATH).length >= 1, "stop RPC");
    const stop = rpcCalls(app.calls, STOP_PATH)[0];
    ok(stop.method === "POST" && JSON.parse(stop.body).p_job_id === JOB, "11. Stop sharing → pro_stop_live_location({p_job_id})");
    await sleep(100);
    const n = liveCalls(app.calls).length;
    app.geo.emit(pos(FAR)); await sleep(900);
    ok(liveCalls(app.calls).length === n, "11. after Stop sharing nothing more is sent");
    ok(notice(w).getAttribute("data-live-state") === "off" && !!w.document.querySelector('[data-testid="live-share-resume"]'), "11. the Pro sees Resume");
    ok(app.geo.watchers.size === 1, "11. the foreground watch stays for the I've Arrived check");
    w.document.querySelector('[data-testid="live-share-resume"]').dispatchEvent(new w.MouseEvent("click", { bubbles: true }));
    app.geo.emit(pos(NEAR));
    await waitFor(w, () => liveCalls(app.calls).length > n, "sending again after Resume");
    ok(rpcCalls(app.calls, RESUME_PATH).length === 2 && rpcCalls(app.calls, START_PATH).length === 0, "11. Resume → pro_resume_live_location (never start)");
    w.close();
  }

  console.log("App: permission denied:");
  {
    const app = await renderApp({ rows: [activeRow()], denied: true, live: () => json(200, { ok: true }) });
    const w = app.window;
    await waitFor(w, x => leaf(x).includes("My Jobs"), "signed in");
    clickText(w, /My Jobs$/); await sleep(150);
    clickText(w, /Fix leaking faucet/); await sleep(300);
    await waitFor(w, x => !!notice(x) && notice(x).getAttribute("data-live-state") === "no-permission", "no-permission notice");
    ok(liveCalls(app.calls).length === 0 && rpcCalls(app.calls, START_PATH).length === 0 && rpcCalls(app.calls, RESUME_PATH).length === 0, "no location permission → no call, no invented point");
    ok(/doesn't have location permission/.test(noticeText(w)) && noticeText(w) !== NOTICE && !w.document.querySelector('[data-testid="live-share-resume"]'), "an honest line that the location isn't being shared without permission (no Resume yet)");
    w.close();
  }

  console.log("App: permission revoked after sharing started:");
  {
    const app = await renderApp({ rows: [activeRow()], live: fastRateLimited });
    const w = app.window;
    await openJobAndResume(app);
    await waitFor(w, () => liveCalls(app.calls).length >= 3, "sending a cached fix repeatedly");
    await waitFor(w, x => !!notice(x) && notice(x).getAttribute("data-live-state") === "sharing", "sharing notice");
    app.geo.fail(1); // PERMISSION_DENIED from the running watch
    await sleep(60);
    const n = liveCalls(app.calls).length;
    await sleep(1000);
    ok(liveCalls(app.calls).length === n, "Fix 1: after a revoke, the cached fix is not sent again (sender stopped at once)");
    ok(rpcCalls(app.calls, STOP_PATH).length === 1 && JSON.parse(rpcCalls(app.calls, STOP_PATH)[0].body).p_job_id === JOB, "0037: a revoke ends the session: pro_stop_live_location({p_job_id})");
    ok(notice(w).getAttribute("data-live-state") === "no-permission" && /doesn't have location permission/.test(noticeText(w)), "Fix 1: the no-permission notice shows once sending has stopped");
    ok(app.geo.watchers.size === 0, "V5: a permission denial ends the watch itself (no lingering native watcher / notification)");
    // Permission granted again in Settings; the Pro comes back to the app → the watch re-arms.
    w.document.dispatchEvent(new w.Event("visibilitychange"));
    await waitFor(w, () => app.geo.watchers.size === 1, "watch re-armed on return");
    app.geo.emit(pos(NEAR)); await sleep(900);
    ok(liveCalls(app.calls).length === n && rpcCalls(app.calls, RESUME_PATH).length === 1 && rpcCalls(app.calls, START_PATH).length === 0, "0037: permission returning never restarts sharing by itself");
    await waitFor(w, x => !!x.document.querySelector('[data-testid="live-share-resume"]'), "Resume after permission returns");
    w.document.querySelector('[data-testid="live-share-resume"]').dispatchEvent(new w.MouseEvent("click", { bubbles: true }));
    app.geo.emit(pos(NEAR));
    await waitFor(w, () => liveCalls(app.calls).length > n, "sharing resumes after the tap");
    ok(notice(w).getAttribute("data-live-state") === "sharing" && rpcCalls(app.calls, RESUME_PATH).length === 2, "with permission back, only the Resume tap turns sharing back on");
    noLeaks(app, "revoke");
    w.close();
  }

  console.log("App: sign-out stops sending:");
  {
    const app = await renderApp({ rows: [activeRow()], live: fastRateLimited });
    const w = app.window;
    await openJobAndResume(app);
    await waitFor(w, () => liveCalls(app.calls).length >= 2, "sending");
    clickText(w, /^Profile$/); await sleep(80);
    await waitFor(w, x => !!button(x, "Sign Out", false), "Sign Out");
    button(w, "Sign Out", false).click();
    await waitFor(w, x => !!button(x, "Sign out", true), "confirm");
    button(w, "Sign out", true).click();
    await waitFor(w, () => !app.state.session, "signed out");
    await sleep(400);
    const n = liveCalls(app.calls).length;
    const stops = rpcCalls(app.calls, STOP_PATH);
    ok(stops.length === 1 && stops[0].body === "{}" && app.state.stopCallsAtSignOut === 1, "9. sign-out calls pro_stop_live_location({}) before signOut()");
    ok(app.geo.watchers.size === 0 && app.geo.cleared >= 1, "Fix 2: sign-out ends the location watch (clearWatch)");
    app.geo.emitAll(pos(FAR)); await sleep(800);
    ok(liveCalls(app.calls).length === n, "9. after sign-out nothing more is sent");
    ok(app.geo.delivered.after === 0, "Fix 2: after sign-out no position reaches the app");
    noLeaks(app, "sign-out");
    w.close();
  }
  console.log("App: a failed sign-out never restarts sharing (directive 2026-11-29):");
  for (const explicit of [true, false]) {
    const label = explicit ? "after Stop sharing" : "while sharing";
    const app = await renderApp({ rows: [activeRow()], live: fastRateLimited, signOutFails: true, stopThrows: true });
    const w = app.window;
    await openJobAndResume(app);
    await waitFor(w, () => liveCalls(app.calls).length >= 2, "sending");
    if (explicit) {
      await waitFor(w, x => !!x.document.querySelector('[data-testid="live-share-stop"]'), "Stop sharing");
      w.document.querySelector('[data-testid="live-share-stop"]').dispatchEvent(new w.MouseEvent("click", { bubbles: true }));
      await waitFor(w, x => !!x.document.querySelector('[data-testid="live-share-resume"]'), "Resume after stop");
    }
    const resumesBefore = rpcCalls(app.calls, RESUME_PATH).length;
    clickText(w, /^Profile$/); await sleep(80);
    await waitFor(w, x => !!button(x, "Sign Out", false), "Sign Out");
    button(w, "Sign Out", false).click();
    await waitFor(w, x => !!button(x, "Sign out", true), "confirm");
    button(w, "Sign out", true).click();
    await waitFor(w, x => leaf(x).includes("Couldn't sign out. Please try again."), "sign-out failed", 400);
    ok(!!app.state.session, "S-" + label + ": the sign-out failed and the Pro is still signed in");
    clickText(w, /My Jobs$/); await sleep(150);
    clickText(w, /Fix leaking faucet/); await sleep(300);
    const n = liveCalls(app.calls).length;
    app.geo.emitAll(pos(FAR)); await sleep(600); app.geo.emitAll(pos(NEAR)); await sleep(900);
    ok(liveCalls(app.calls).length === n, "S-" + label + ": nothing is sent after the failed sign-out");
    ok(rpcCalls(app.calls, START_PATH).length === 0 && rpcCalls(app.calls, RESUME_PATH).length === resumesBefore, "S-" + label + ": no start and no resume without the tap");
    await waitFor(w, x => !!notice(x) && notice(x).getAttribute("data-live-state") === "off" && !!x.document.querySelector('[data-testid="live-share-resume"]'), "off + Resume");
    ok(true, "S-" + label + ": the notice shows sharing is off, with Resume location sharing");
    noLeaks(app, "failed sign-out " + label);
    w.close();
  }
}

function shippedChecks() {
  console.log("Shipped files:");
  const app = read("home_services_pro_app.jsx");
  for (const f of ["index.html", "prototype-pro.html"]) {
    const html = read(f);
    ok(html.includes("rest/v1/rpc/${name}") && ["pro_update_live_location", "pro_start_live_location", "pro_resume_live_location", "pro_stop_live_location"].every(n => html.includes('"' + n + '"')) && html.includes(NOTICE), f + ": includes the 0037 live-location calls and the notice");
    ok(/const HAVEN_ASSIGNED_JOB_MAP_ENABLED = true;/.test(html) && /rpc\/get_assigned_job_destination/.test(html), "10. " + f + ": map flag still on, destination still via its RPC");
    ok(!/sb_secret_[A-Za-z0-9]|"role"\s*:\s*"service_role"|sk\.eyJ/.test(html), f + ": no secret key value");
  }
  ok((app.match(/watchPosition\(/g) || []).length === 1, "one watchPosition in the app (sending hooks onto the existing watch)");
  ok(!/onblur|"blur"|pagehide/.test(app) && (app.match(/visibilitychange/g) || []).length === 2
    && /if \(!locationDenied \|\| typeof document === "undefined"\) return undefined;\n    const onVisible = \(\) => \{ if \(document\.visibilityState !== "hidden"\) setLocationDenied\(false\); \};/.test(app),
    "the watch is not stopped on visibilitychange / blur / app hide (visibility is only used to re-arm after a denial)");
  // The watch's location API is havenLocationApi() (browser: navigator.geolocation; native app: the
  // background-capable plugin shim). It ends only in its effect cleanup and on sign-out.
  ok((app.match(/clearWatch\(/g) || []).length === 3 && /function endLocationWatch\(\) \{\n    const geo = locationGeoRef\.current;\n    if \(locationWatchRef\.current != null && geo\) geo\.clearWatch/.test(app) && /geo\.clearWatch\(watchId\); locationWatchRef\.current = null;/.test(app), "the watch ends only in its effect cleanup, on sign-out, and on a permission denial");
  ok(!/navigator\.geolocation/.test(app), "the app reaches location only through havenLocationApi()");
  ok(/try \{ endLocationWatch\(\); \} catch \(e\) \{\}/.test(app) && /const hasEnRouteJob = activeJobs\.some\(j => j\.status === "en_route"\);/.test(app) && /if \(!signedInId \|\| locationDenied \|\| !hasEnRouteJob \|\| !geo\) return;/.test(app), "Fix 2: no watch while signed out; sign-out ends it directly");
  ok(/enableHighAccuracy: true/.test(app), "high accuracy stays on");
  ok(/try \{ stopLiveSharing\(\); \} catch \(e\) \{\}\n    try \{ endLocationWatch\(\); \} catch \(e\) \{\}\n    try \{ if \(sender && typeof sender\.idle === "function"\) await sender\.idle\(3000\); \} catch \(e\) \{\}\n    try \{ await liveSessionRef\.current\.signOut\(\); \} catch \(e\) \{\}\n    let result;\n    try \{\n      result = await havenAuthSignOut\(\);/.test(app), "9. sign-out: stop sending, end the watch, settle the in-flight send (≤3 s), stop({}) + delete the ids, then sign out");
  const stripComments = t => t.replace(/\/\/[^\n]*/g, "");
  const live = stripComments(read("pro_live_location.js")) + read("backend_adapter.js").slice(read("backend_adapter.js").indexOf("async function sendProLiveLocation"), read("backend_adapter.js").indexOf("// Read the assigned job's current status.")).replace(/\/\/[^\n]*/g, "");
  ok(!/console\.|localStorage/.test(live), "the sender never logs and never touches localStorage");
  ok(!/operating|setOperating|jobs\?|"lat"|"lng"/.test(live), "7. the sender never names the operating area or the jobs table");
  ok(/"pro_maps\.js" "pro_live_location\.js" "pro_live_session\.js" "pro_native_location\.js" "\$SRC"/.test(read("build-pro.sh")), "pro_live_location.js, pro_live_session.js (and the native location source) are part of the build");
}

(async () => {
  await senderChecks();
  await adapterChecks();
  await appChecks();
  shippedChecks();
  console.log(`OK: live location send checks passed (${pass} assertions).`);
  process.exit(0);
})().catch(e => { console.error("FAIL:", e && e.message || e); process.exit(1); });
