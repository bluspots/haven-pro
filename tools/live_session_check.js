#!/usr/bin/env node
"use strict";

/**
 * 0037 live-location sessions (Pro): pro_live_session.js + the adapter calls.
 * Contract: Customer PR #99 b02ad290, LIVE_LOCATION_SESSION_CONTRACT.md
 * (sha256 e31b08ae…). Founder decisions 2026-11-12; directive 2026-11-28.
 *
 *  S. Where the id lives: keyed by user + job; the native plugin gets sync:false
 *     and the iOS this-device-only access; a native error falls back to memory;
 *     other users' entries are deleted unread; nothing touches localStorage.
 *  C. Controller (contract §2): start only after this device's claim; a restart
 *     continues a stored id with no start; no stored id → Resume offered, no call;
 *     Resume tap → resume only; stop / revoke delete at once and retry stop with
 *     backoff; a Resume cancels a pending stop retry; a job that leaves en_route
 *     deletes its id; sign-out deletes then stop({}) (3 s, one retry); refusals
 *     map as §3 (session_stopped / expired → Resume, not_found /
 *     tracking_not_active → no Resume, not_authenticated → no Resume, id kept).
 *  A. Adapter: update sends exactly { p_job_id, p_session_id, p_lat, p_lng,
 *     p_captured_at? } (never the 4-argument shape, never without a session);
 *     invalid_point → skip; session_stopped + reason; start/resume/stop bodies;
 *     a lost sign-in refreshes once and resends the same body; 40P01 → retry.
 *
 * Mocks only: not certification (Quagon reviews the exact pair; the device test
 * is separate). No coordinates printed; no real job point.
 */

const fs = require("fs");
const path = require("path");
const vm = require("vm");
const assert = require("assert");

const root = path.resolve(__dirname, "..");
const read = rel => fs.readFileSync(path.join(root, rel), "utf8");
let pass = 0;
function ok(cond, msg) { assert.ok(cond, msg); pass++; console.log("  ✓ " + msg); }
const json = (status, body) => ({ ok: status >= 200 && status < 300, status, json: async () => body, text: async () => JSON.stringify(body) });
const flush = async (n = 8) => { for (let i = 0; i < n; i++) await Promise.resolve(); };

const PRO_A = "cccccccc-dddd-4eee-8fff-0000000000a1";
const PRO_B = "cccccccc-dddd-4eee-8fff-0000000000b2";
const JOB = "aaaaaaaa-aaaa-4aaa-8aaa-0000000000c3";
const JOB2 = "aaaaaaaa-aaaa-4aaa-8aaa-0000000000d4";
const S1 = "11111111-2222-4333-8444-000000000001";
const S2 = "11111111-2222-4333-8444-000000000002";
const S3 = "11111111-2222-4333-8444-000000000003";
const FIX = { lat: 28.538836, lng: -81.379234 }; // public landmark fixture

function loadSession() {
  const sandbox = { Math, Number, String, Promise, Map, Set, Array, Object, JSON, Date, setTimeout, clearTimeout };
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(read("pro_live_session.js") + "\n;globalThis.__L = { havenCreateLiveSessionStore, havenCreateLiveSessionController, havenLiveSessionKey, HAVEN_LIVE_SESSION_IOS_ACCESS };", sandbox);
  return sandbox.__L;
}
function fakeClock() {
  let t = 0, seq = 0; const timers = new Map();
  return {
    setTimer(fn, ms) { const id = ++seq; timers.set(id, { at: t + ms, fn }); return id; },
    clearTimer(id) { timers.delete(id); },
    pending() { return [...timers.values()].map(x => x.at - t); },
    async advance(ms) {
      const end = t + ms;
      for (;;) {
        let next = null;
        for (const [id, x] of timers) if (x.at <= end && (!next || x.at < next[1].at)) next = [id, x];
        if (!next) break;
        timers.delete(next[0]); t = next[1].at; next[1].fn(); await flush();
      }
      t = end; await flush();
    },
  };
}
function fakePlugin() {
  const items = new Map(); const calls = [];
  return {
    items, calls,
    async internalSetItem(o) { calls.push(["set", o]); items.set(o.prefixedKey, o.data); },
    async internalGetItem(o) { calls.push(["get", o]); return { data: items.has(o.prefixedKey) ? items.get(o.prefixedKey) : null }; },
    async internalRemoveItem(o) { calls.push(["remove", o]); return { success: items.delete(o.prefixedKey) }; },
    async internalGetPrefixedKeys(o) { calls.push(["keys", o]); return { keys: [...items.keys()].filter(k => k.startsWith(o.prefix)) }; },
  };
}
// Controller with scripted RPC answers. answers[name] = array of results or (n)=>result.
function makeCtl(L, answers, store) {
  const clock = fakeClock();
  const calls = []; const changes = []; const notFound = [];
  const pick = (name, arg) => {
    calls.push({ name, arg });
    const a = answers[name];
    const n = calls.filter(c => c.name === name).length;
    const r = typeof a === "function" ? a(n, arg) : Array.isArray(a) ? a[Math.min(n - 1, a.length - 1)] : a;
    return r instanceof Promise ? r : Promise.resolve(r || { state: "retry" });
  };
  const st = store || L.havenCreateLiveSessionStore(null);
  const ctl = L.havenCreateLiveSessionController({
    store: st, setTimer: clock.setTimer, clearTimer: clock.clearTimer,
    start: j => pick("start", j), resume: j => pick("resume", j), stop: j => pick("stop", j),
    onChange: s => changes.push(s), onNotFound: j => notFound.push(j),
  });
  return { ctl, clock, calls, changes, notFound, store: st, names: () => calls.map(c => c.name) };
}

async function storeChecks(L) {
  console.log("S. Where the session id lives:");
  {
    const plug = fakePlugin();
    const st = L.havenCreateLiveSessionStore(plug);
    ok(st.kind === "secure", "S1. native build: the SecureStorage plugin (Keychain / Keystore)");
    await st.set(PRO_A, JOB, S1);
    const setCall = plug.calls.find(c => c[0] === "set")[1];
    ok(setCall.prefixedKey === L.havenLiveSessionKey(PRO_A, JOB) && setCall.prefixedKey.includes(PRO_A) && setCall.prefixedKey.includes(JOB), "S2. keyed by user and job");
    ok(setCall.sync === false && setCall.access === 3 && L.HAVEN_LIVE_SESSION_IOS_ACCESS === 3, "S3. never iCloud-synced; iOS access = after first unlock, this device only");
    ok(setCall.data === S1, "S4. the value is the session id only (no coordinates, no token)");
    ok((await st.get(PRO_A, JOB)) === S1 && (await st.get(PRO_B, JOB)) === null && (await st.get(PRO_A, JOB2)) === null, "S5. another user or job never reads it");
    await st.set(PRO_A, JOB2, S2); await st.set(PRO_B, JOB, S3);
    ok(JSON.stringify((await st.jobsForUser(PRO_A)).sort()) === JSON.stringify([JOB, JOB2].sort()), "S6. this user's jobs are listed");
    await st.removeAllExcept(PRO_A);
    ok((await st.get(PRO_B, JOB)) === null && (await st.get(PRO_A, JOB)) === S1, "S7. a new sign-in deletes other users' entries unread");
    await st.remove(PRO_A, JOB);
    ok((await st.get(PRO_A, JOB)) === null && (await st.get(PRO_A, JOB2)) === S2, "S8. remove deletes one job's id");
    await st.removeAllForUser(PRO_A);
    ok(plug.items.size === 0, "S9. sign-out deletes every id of that user");
    ok(!(await st.set(PRO_A, JOB, "not-a-uuid")) && !(await st.set("x", JOB, S1)) && plug.items.size === 0, "S10. only UUIDs are stored");
  }
  {
    const plug = fakePlugin();
    plug.internalSetItem = async () => { throw new Error("keychain error"); };
    const st = L.havenCreateLiveSessionStore(plug);
    ok((await st.set(PRO_A, JOB, S1)) && (await st.get(PRO_A, JOB)) === S1, "S11. a native error falls back to memory for this run (sharing goes on)");
    await st.removeAllForUser(PRO_A);
    ok((await st.get(PRO_A, JOB)) === null, "S12. …and is deleted the same way");
  }
  {
    const st = L.havenCreateLiveSessionStore(null);
    ok(st.kind === "memory", "S13. browser build: memory only");
    ok(!/localStorage|sessionStorage|indexedDB|console\.|document\.cookie/.test(read("pro_live_session.js").replace(/^\s*\/\/.*$/gm, "")), "S14. the session file never touches web storage, cookies or the console");
  }
}

async function controllerChecks(L) {
  console.log("C. Session controller (contract §2, §3):");
  const okStart = sid => ({ state: "ok", sessionId: sid });
  {
    const t = makeCtl(L, { start: [okStart(S1)] });
    t.ctl.setUser(PRO_A); t.ctl.claimSucceeded(JOB); t.ctl.setJob(JOB); await flush();
    ok(t.names().join() === "start" && t.ctl.sessionFor(JOB) === S1 && t.ctl.snapshot().phase === "sharing", "C1. Driving to Job on this device → one start → sharing");
    ok((await t.store.get(PRO_A, JOB)) === S1, "C2. the new id is stored");
    t.ctl.setJob(JOB); t.ctl.setUser(PRO_A); await flush();
    ok(t.names().join() === "start", "C3. re-rendering, same user and job: no second start");
  }
  {
    const st = L.havenCreateLiveSessionStore(null); await st.set(PRO_A, JOB, S1);
    const t = makeCtl(L, {}, st);
    t.ctl.setUser(PRO_A); t.ctl.setJob(JOB); await flush();
    ok(t.calls.length === 0 && t.ctl.sessionFor(JOB) === S1 && t.ctl.snapshot().reason === "restored", "C4. restart / sign-in with a stored id: no start, no resume; the update loop continues with it");
  }
  {
    const t = makeCtl(L, { resume: [okStart(S2)] });
    t.ctl.setUser(PRO_A); t.ctl.setJob(JOB); await flush();
    ok(t.calls.length === 0 && t.ctl.snapshot().phase === "off" && t.ctl.sessionFor(JOB) === null, "C5. restart with no stored id: no call, Resume offered");
    ok(t.ctl.resumeTap() === true, "C6. the Resume tap is accepted");
    await flush();
    ok(t.names().join() === "resume" && t.ctl.sessionFor(JOB) === S2 && (await t.store.get(PRO_A, JOB)) === S2, "C7. Resume → resume only (never start) → the new id is used and stored");
  }
  {
    // Sign-in, token refresh, permission returning: nothing ever calls start or resume.
    const t = makeCtl(L, {});
    t.ctl.setUser(PRO_A); t.ctl.setJob(JOB); await flush();
    t.ctl.setUser(PRO_A); t.ctl.setJob(JOB); t.ctl.claimSucceeded("not-a-uuid"); await flush();
    await t.clock.advance(600000);
    ok(t.calls.length === 0, "C8. app open, sign-in, re-render and time passing never start or resume");
  }
  {
    // A claim with no signed-in user is ignored.
    const t = makeCtl(L, { start: [okStart(S1)] });
    t.ctl.claimSucceeded(JOB); t.ctl.setUser(PRO_A); t.ctl.setJob(JOB); await flush();
    ok(t.calls.length === 0 && t.ctl.snapshot().phase === "off", "C9. a claim recorded before sign-in never starts");
  }
  {
    const t = makeCtl(L, { start: [okStart(S1)] });
    t.ctl.setUser(PRO_A); t.ctl.claimSucceeded(JOB); t.ctl.setJob(JOB); await flush();
    t.ctl.senderStopped("session_stopped", { state: "stop", error: "session_stopped" });
    ok(t.ctl.snapshot().phase === "off" && t.ctl.snapshot().reason === "stopped" && (await t.store.get(PRO_A, JOB)) === null, "C10. session_stopped → stop sending, delete the id, Resume");
    ok(!t.names().includes("start") || t.names().filter(n => n === "start").length === 1, "C11. …and never start again by itself");
  }
  {
    const t = makeCtl(L, { start: [okStart(S1)] });
    t.ctl.setUser(PRO_A); t.ctl.claimSucceeded(JOB); t.ctl.setJob(JOB); await flush();
    t.ctl.senderStopped("session_stopped", { state: "stop", error: "session_stopped", reason: "expired" });
    ok(t.ctl.snapshot().phase === "off" && t.ctl.snapshot().reason === "expired", "C12. session_stopped + reason expired (30 min) → Resume, with the expiry copy");
  }
  for (const code of ["not_found", "tracking_not_active"]) {
    const t = makeCtl(L, { start: [okStart(S1)] });
    t.ctl.setUser(PRO_A); t.ctl.claimSucceeded(JOB); t.ctl.setJob(JOB); await flush();
    t.ctl.senderStopped(code, { state: "stop", error: code });
    ok(t.ctl.snapshot().phase === "ended" && t.ctl.resumeTap() === false && (await t.store.get(PRO_A, JOB)) === null, `C13. ${code} → stop, delete the id, no Resume`);
    ok(code !== "not_found" || t.notFound.length === 1, `C14. ${code}${code === "not_found" ? " → refetch the job" : ""}`);
  }
  {
    const t = makeCtl(L, { start: [okStart(S1)] });
    t.ctl.setUser(PRO_A); t.ctl.claimSucceeded(JOB); t.ctl.setJob(JOB); await flush();
    t.ctl.senderStopped("not_authenticated", { state: "stop", error: "not_authenticated" });
    ok(t.ctl.snapshot().phase === "ended" && t.ctl.resumeTap() === false && t.names().join() === "start", "C15. not_authenticated after the one refresh → stop, no Resume, no start/resume");
  }
  {
    // Explicit stop: id deleted at once; stop(job) retried with backoff while signed in.
    const t = makeCtl(L, { start: [okStart(S1)], stop: n => (n < 3 ? { state: "retry" } : { state: "ok", stopped: true }) });
    t.ctl.setUser(PRO_A); t.ctl.claimSucceeded(JOB); t.ctl.setJob(JOB); await flush();
    t.ctl.stopSharing("explicit"); await flush();
    ok((await t.store.get(PRO_A, JOB)) === null && t.ctl.sessionFor(JOB) === null && t.ctl.snapshot().phase === "off" && t.ctl.snapshot().reason === "explicit", "C16. Stop sharing → id deleted at once, Resume offered");
    ok(t.calls.filter(c => c.name === "stop").length === 1 && t.calls.find(c => c.name === "stop").arg === JOB, "C17. stop({p_job_id}) is called");
    await t.clock.advance(2000);
    ok(t.calls.filter(c => c.name === "stop").length === 2, "C18. a failed stop is retried (2 s)…");
    await t.clock.advance(5000);
    ok(t.calls.filter(c => c.name === "stop").length === 3, "C19. …(5 s) until it succeeds");
    await t.clock.advance(600000);
    ok(t.calls.filter(c => c.name === "stop").length === 3, "C20. no more stops after success");
  }
  {
    // A Resume cancels a pending stop retry, so the new session isn't ended by it.
    const t = makeCtl(L, { start: [okStart(S1)], stop: { state: "retry" }, resume: [okStart(S2)] });
    t.ctl.setUser(PRO_A); t.ctl.claimSucceeded(JOB); t.ctl.setJob(JOB); await flush();
    t.ctl.stopSharing("explicit"); await flush();
    t.ctl.resumeTap(); await flush();
    await t.clock.advance(600000);
    ok(t.calls.filter(c => c.name === "stop").length === 1 && t.ctl.sessionFor(JOB) === S2, "C21. Resume after a failed stop: the stop retry is cancelled, the new session stays");
    const order = t.names();
    ok(order.indexOf("stop") < order.indexOf("resume"), "C22. calls run in order (stop before resume)");
  }
  {
    // Revoke = stop, reason permission; permission returning never resumes.
    const t = makeCtl(L, { start: [okStart(S1)], stop: { state: "ok" } });
    t.ctl.setUser(PRO_A); t.ctl.claimSucceeded(JOB); t.ctl.setJob(JOB); await flush();
    t.ctl.stopSharing("permission"); await flush();
    ok(t.ctl.snapshot().reason === "permission" && t.calls.filter(c => c.name === "stop").length === 1 && (await t.store.get(PRO_A, JOB)) === null, "C23. permission revoked → stop({p_job_id}), id deleted");
    t.ctl.setJob(JOB); t.ctl.setUser(PRO_A); await t.clock.advance(60000);
    ok(!t.names().includes("resume") && t.names().filter(n => n === "start").length === 1, "C24. permission returning → no call (the Pro sees Resume)");
  }
  {
    // start: a brief outage retries the same start; stop while starting ends what it opens.
    const t = makeCtl(L, { start: n => (n < 3 ? { state: "retry" } : okStart(S1)) });
    t.ctl.setUser(PRO_A); t.ctl.claimSucceeded(JOB); t.ctl.setJob(JOB); await flush();
    ok(t.ctl.snapshot().phase === "starting", "C25. start failed on the network: still turning on");
    await t.clock.advance(2000); await t.clock.advance(5000);
    ok(t.names().join() === "start,start,start" && t.ctl.sessionFor(JOB) === S1, "C26. the same start call is retried (2 s, 5 s) and the last id is used");
  }
  {
    let release; const slow = new Promise(r => { release = r; });
    const t = makeCtl(L, { start: () => slow, stop: { state: "ok" } });
    t.ctl.setUser(PRO_A); t.ctl.claimSucceeded(JOB); t.ctl.setJob(JOB); await flush();
    t.ctl.stopSharing("explicit"); await flush();
    release(okStart(S1)); await flush(20);
    ok(t.ctl.sessionFor(JOB) === null && t.names().join() === "start,stop" && (await t.store.get(PRO_A, JOB)) === null, "C27. Stop while start is on its way: its id is never used or stored, and the queued stop ends it on the server");
  }
  {
    const t = makeCtl(L, { start: [{ state: "refused", error: "session_stopped" }] });
    t.ctl.setUser(PRO_A); t.ctl.claimSucceeded(JOB); t.ctl.setJob(JOB); await flush();
    ok(t.ctl.snapshot().phase === "off", "C28. start refused session_stopped → Resume");
  }
  {
    const t = makeCtl(L, { start: [{ state: "refused", error: "tracking_not_active" }] });
    t.ctl.setUser(PRO_A); t.ctl.claimSucceeded(JOB); t.ctl.setJob(JOB); await flush();
    ok(t.ctl.snapshot().phase === "ended" && t.ctl.resumeTap() === false, "C29. start refused tracking_not_active → no Resume");
  }
  {
    const t = makeCtl(L, { resume: [{ state: "retry" }] });
    t.ctl.setUser(PRO_A); t.ctl.setJob(JOB); await flush();
    t.ctl.resumeTap(); await flush();
    await t.clock.advance(600000);
    ok(t.ctl.snapshot().phase === "off" && t.ctl.snapshot().reason === "resume_failed" && t.names().join() === "resume", "C30. Resume on a bad network: says so, never retries by itself");
  }
  {
    const t = makeCtl(L, { resume: [{ state: "refused", error: "tracking_not_active" }] });
    t.ctl.setUser(PRO_A); t.ctl.setJob(JOB); await flush();
    t.ctl.resumeTap(); await flush();
    ok(t.ctl.snapshot().phase === "ended", "C31. resume after the drive ended (tracking_not_active) → no Resume");
  }
  {
    // Arrived / cancel / release / reassign: the job leaves → id deleted, no stop call.
    const t = makeCtl(L, { start: [okStart(S1)] });
    t.ctl.setUser(PRO_A); t.ctl.claimSucceeded(JOB); t.ctl.setJob(JOB); await flush();
    t.ctl.setJob(null); await flush();
    ok((await t.store.get(PRO_A, JOB)) === null && t.ctl.sessionFor(JOB) === null && t.names().join() === "start" && t.ctl.snapshot().phase === "idle", "C32. job leaves en_route → id deleted, sending stops, no Resume (server ended it)");
  }
  {
    // Sign-out: ids deleted, then stop({}); one retry on a brief outage; resolves even if stop hangs.
    const st = L.havenCreateLiveSessionStore(null); await st.set(PRO_A, JOB2, S3);
    const t = makeCtl(L, { start: [okStart(S1)], stop: [{ state: "retry" }, { state: "ok" }] }, st);
    t.ctl.setUser(PRO_A); t.ctl.claimSucceeded(JOB); t.ctl.setJob(JOB); await flush();
    await t.ctl.signOut();
    ok((await st.get(PRO_A, JOB)) === null && (await st.get(PRO_A, JOB2)) === null, "C33. sign-out deletes every stored id of this Pro");
    const stops = t.calls.filter(c => c.name === "stop");
    ok(stops.length === 2 && stops.every(c => c.arg === null), "C34. sign-out calls stop({}) and retries once on a brief outage");
    ok(t.ctl.sessionFor(JOB) === null && t.ctl.snapshot().phase === "idle", "C35. nothing is sent after sign-out");
  }
  {
    const t = makeCtl(L, { start: [okStart(S1)], stop: () => new Promise(() => {}) });
    t.ctl.setUser(PRO_A); t.ctl.claimSucceeded(JOB); t.ctl.setJob(JOB); await flush();
    let done = false;
    t.ctl.signOut().then(() => { done = true; });
    await flush(); await t.clock.advance(3000); await t.clock.advance(3000); await flush(20);
    ok(done, "C36. a stop that never answers can't block sign-out (3 s, then one retry)");
  }
  {
    // Account switch: B never uses A's id.
    const st = L.havenCreateLiveSessionStore(null); await st.set(PRO_A, JOB, S1);
    const t = makeCtl(L, {}, st);
    t.ctl.setUser(PRO_B); t.ctl.setJob(JOB); await flush(20);
    ok(t.ctl.sessionFor(JOB) === null && (await st.get(PRO_A, JOB)) === null && t.calls.length === 0, "C37. account switch: Pro B never reads or uses Pro A's id (deleted unread)");
  }
}

function loadAdapter(fetchImpl, opts = {}) {
  const session = { access_token: "tok", user: { id: PRO_A, email: "pro@example.com", user_metadata: { role: "pro" } } };
  const ls = {};
  let refreshes = 0;
  const sandbox = {
    console: { log() {}, warn() {}, error() {} }, atob,
    window: { localStorage: { getItem: k => (k in ls ? ls[k] : null), setItem: (k, v) => { ls[k] = String(v); }, removeItem: k => { delete ls[k]; } },
      supabase: { createClient() { return { auth: {
        async getSession() { return { data: { session }, error: null }; },
        async getUser() { return { data: { user: session.user }, error: null }; },
        async refreshSession() { refreshes++; return opts.refreshFails ? { data: { session: null }, error: { status: 400 } } : { data: { session: { ...session, access_token: "tok2" } }, error: null }; },
        onAuthStateChange() { return { data: { subscription: { unsubscribe() {} } } }; } } }; } } },
    fetch: fetchImpl, URL, encodeURIComponent, Date, JSON, Math, Array, Object, String, Number, Error, Promise, Set, Map, setTimeout, clearTimeout,
    INSPECTION_VISIT_FEE: 45, CONVENIENCE_FEE: 30, ACTIVE_BLOCK_STATUSES: new Set(["en_route"]),
  };
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(read("backend_adapter.js") + "\n;globalThis.__api = { sendProLiveLocation, proStartLiveLocation, proResumeLiveLocation, proStopLiveLocation };", sandbox);
  return { api: sandbox.__api, ls, refreshes: () => refreshes };
}

// Directive 2026-11-29: a failed sign-out (the Pro is still signed in) never
// restarts sharing, before or after an explicit "Stop sharing".
async function failedSignOutChecks(L) {
  console.log("F. Failed sign-out after an intentional stop:");
  const okStart = sid => ({ state: "ok", sessionId: sid });
  // Only the claim's own start, ever; no resume without the tap.
  const neverStarts = t => t.calls.filter(c => c.name === "start").length === 1 && !t.calls.some(c => c.name === "resume");
  {
    // Stop sharing; its stop is lost; sign-out's two stop({}) are lost; signOut() fails.
    const t = makeCtl(L, { start: [okStart(S1)], stop: (n) => (n <= 4 ? { state: "retry" } : { state: "ok" }) });
    t.ctl.setUser(PRO_A); t.ctl.claimSucceeded(JOB); t.ctl.setJob(JOB); await flush();
    t.ctl.stopSharing("explicit"); await flush();
    const p = t.ctl.signOut(); await flush(); await t.clock.advance(3000); await flush(); await p;
    // The app: signOut() failed → same user, liveRestartTick re-runs setUser + setJob.
    t.ctl.setUser(PRO_A); t.ctl.setJob(JOB); await flush(20);
    const snap = t.ctl.snapshot();
    ok(snap.phase === "off" && t.ctl.sessionFor(JOB) === null, "F1. still signed in after a failed sign-out: off, nothing to send with");
    ok((await t.store.get(PRO_A, JOB)) === null, "F2. the stored id stays deleted");
    await t.clock.advance(600000); await flush(20);
    ok(neverStarts(t) && t.ctl.snapshot().phase === "off", "F3. ten minutes later: still off, no start and no resume (relaunch, refresh and permission don't either)");
    const stopsAll = t.calls.filter(c => c.name === "stop" && c.arg === null);
    ok(stopsAll.length >= 3, "F4. stop({}) keeps retrying after both sign-out attempts failed, so the explicit stop still ends on the server");
    const after = t.calls.length; await t.clock.advance(600000); await flush(20);
    ok(t.calls.length === after, "F5. once a stop({}) is confirmed, the retries end");
  }
  {
    // Sharing was on (no explicit stop) and sign-out fails: sharing does not come back by itself.
    const t = makeCtl(L, { start: [okStart(S1)], stop: { state: "retry" } });
    t.ctl.setUser(PRO_A); t.ctl.claimSucceeded(JOB); t.ctl.setJob(JOB); await flush();
    const p = t.ctl.signOut(); await flush(); await t.clock.advance(3000); await flush(); await p;
    t.ctl.setUser(PRO_A); t.ctl.setJob(JOB); await flush(20);
    await t.clock.advance(120000); await flush(20);
    ok(t.ctl.snapshot().phase === "off" && t.ctl.sessionFor(JOB) === null && t.calls.filter(c => c.name === "start").length === 1 && !t.calls.some(c => c.name === "resume"),
      "F6. sharing before a failed sign-out: off with Resume afterwards, never restarted on its own");
  }
  {
    const t = makeCtl(L, { start: [okStart(S1)], stop: { state: "retry" }, resume: [okStart(S2)] });
    t.ctl.setUser(PRO_A); t.ctl.claimSucceeded(JOB); t.ctl.setJob(JOB); await flush();
    t.ctl.stopSharing("explicit"); await flush();
    const p = t.ctl.signOut(); await flush(); await t.clock.advance(3000); await flush(); await p;
    t.ctl.setUser(PRO_A); t.ctl.setJob(JOB); await flush(20);
    ok(t.ctl.resumeTap() === true, "F7. after a failed sign-out, the Resume tap is accepted");
    await flush(20);
    const stopsBefore = t.calls.filter(c => c.name === "stop").length;
    await t.clock.advance(600000); await flush(20);
    ok(t.ctl.snapshot().phase === "sharing" && t.ctl.sessionFor(JOB) === S2 && t.calls.filter(c => c.name === "stop").length === stopsBefore,
      "F8. Resume opens a new session and no pending stop({}) retry ends it");
  }
  {
    // A successful sign-out (setUser(null)) ends the stop retries: nothing runs signed out.
    const t = makeCtl(L, { start: [okStart(S1)], stop: { state: "retry" } });
    t.ctl.setUser(PRO_A); t.ctl.claimSucceeded(JOB); t.ctl.setJob(JOB); await flush();
    t.ctl.stopSharing("explicit"); await flush();
    const p = t.ctl.signOut(); await flush(); await t.clock.advance(3000); await flush(); await p;
    t.ctl.setUser(null); t.ctl.setJob(null); await flush();
    const n = t.calls.length; await t.clock.advance(600000); await flush(20);
    ok(t.calls.length === n, "F9. a sign-out that went through cancels the stop retries");
  }
  {
    // A call that never answers can't hold up the Resume tap (15 s cap per call).
    const t = makeCtl(L, { start: [okStart(S1)], stop: (n) => (n === 1 ? new Promise(() => {}) : { state: "ok" }), resume: [okStart(S2)] });
    t.ctl.setUser(PRO_A); t.ctl.claimSucceeded(JOB); t.ctl.setJob(JOB); await flush();
    t.ctl.stopSharing("explicit"); await flush();
    t.ctl.resumeTap(); await flush(20);
    ok(t.ctl.snapshot().phase === "resuming", "F10. Resume waits behind a stop still on its way");
    await t.clock.advance(15000); await flush(20);
    ok(t.ctl.snapshot().phase === "sharing" && t.ctl.sessionFor(JOB) === S2, "F11. after 15 s the hung stop counts as an outage and Resume goes through");
  }
  {
    // Relaunch after a failed sign-out (same user, same store): no id, so Resume, never a start.
    const st = L.havenCreateLiveSessionStore(null);
    const t1 = makeCtl(L, { start: [okStart(S1)], stop: { state: "retry" } }, st);
    t1.ctl.setUser(PRO_A); t1.ctl.claimSucceeded(JOB); t1.ctl.setJob(JOB); await flush();
    t1.ctl.stopSharing("explicit"); await flush();
    const p = t1.ctl.signOut(); await flush(); await t1.clock.advance(3000); await flush(); await p;
    const t2 = makeCtl(L, {}, st);
    t2.ctl.setUser(PRO_A); t2.ctl.setJob(JOB); await flush(20);
    ok(t2.ctl.snapshot().phase === "off" && t2.calls.length === 0, "F12. relaunch after a failed sign-out: off with Resume, no call");
  }
}

async function adapterChecks() {
  console.log("A. Adapter (exact RPC shapes, §1 / §3):");
  const fix = { lat: FIX.lat, lng: FIX.lng, capturedAt: Date.UTC(2026, 10, 28, 12, 0, 0) };
  {
    const hits = [];
    const { api, ls } = loadAdapter(async (url, init) => { hits.push({ url: String(url), init }); return json(200, { ok: true, received_at: "2026-11-28T12:00:01Z" }); });
    const r = await api.sendProLiveLocation(JOB, S1, fix);
    const body = JSON.parse(hits[0].init.body);
    ok(r.state === "ok" && new URL(hits[0].url).pathname === "/rest/v1/rpc/pro_update_live_location" && !new URL(hits[0].url).search, "A1. update: POST pro_update_live_location, nothing on the URL");
    ok(Object.keys(body).sort().join() === "p_captured_at,p_job_id,p_lat,p_lng,p_session_id" && body.p_session_id === S1 && body.p_job_id === JOB, "A2. update body is exactly { p_job_id, p_session_id, p_lat, p_lng, p_captured_at } (0037)");
    ok(Object.keys(ls).length === 0, "A3. nothing is written to localStorage");
    const n = hits.length;
    const r2 = await api.sendProLiveLocation(JOB, null, fix);
    ok(hits.length === n && r2.state === "stop" && r2.error === "session_required", "A4. no session id → no call at all (the 4-argument shape is never sent)");
  }
  const one = async (answer) => { const { api } = loadAdapter(async () => answer); return api.sendProLiveLocation(JOB, S1, fix); };
  ok((await one(json(200, { ok: false, error: "invalid_point" }))).state === "skip", "A5. invalid_point → drop that fix, keep the session");
  {
    const r = await one(json(200, { ok: false, error: "session_stopped", reason: "expired" }));
    ok(r.state === "stop" && r.error === "session_stopped" && r.reason === "expired", "A6. session_stopped + reason expired is passed on");
  }
  ok((await one(json(200, { ok: false, error: "rate_limited", retry_after_s: 3 }))).state === "rate_limited", "A7. rate_limited → wait and continue");
  ok((await one(json(503, {}))).state === "retry", "A8. 5xx → retry with the same session");
  {
    const r = await one(json(400, { code: "P0001", message: "session_required" }));
    ok(r.state === "stop" && r.error === "session_required", "A9. the pre-0037 refusal (400 P0001 session_required) stops; never loops");
  }
  {
    const hits = [];
    const { api } = loadAdapter(async (url, init) => { hits.push({ url: String(url), body: init.body }); return json(200, { ok: true, session_id: S2.toUpperCase(), started_at: "2026-11-28T12:00:00Z" }); });
    const s = await api.proStartLiveLocation(JOB);
    const rr = await api.proResumeLiveLocation(JOB);
    ok(s.state === "ok" && s.sessionId === S2 && rr.state === "ok", "A10. start / resume → the new session id");
    ok(new URL(hits[0].url).pathname.endsWith("/rpc/pro_start_live_location") && hits[0].body === JSON.stringify({ p_job_id: JOB }), "A11. start body { p_job_id }");
    ok(new URL(hits[1].url).pathname.endsWith("/rpc/pro_resume_live_location") && hits[1].body === JSON.stringify({ p_job_id: JOB }), "A12. resume is its own RPC, body { p_job_id }");
  }
  {
    const hits = [];
    const { api } = loadAdapter(async (url, init) => { hits.push({ url: String(url), body: init.body }); return json(200, { ok: true, stopped: true }); });
    const a = await api.proStopLiveLocation(JOB); const b = await api.proStopLiveLocation(null);
    ok(a.state === "ok" && b.state === "ok" && hits[0].body === JSON.stringify({ p_job_id: JOB }) && hits[1].body === "{}", "A13. stop body { p_job_id }, or {} for every job (sign-out)");
  }
  {
    const { api } = loadAdapter(async () => json(200, { ok: true }));
    ok((await api.proStartLiveLocation(JOB)).state === "retry", "A14. a start success with no session id is not trusted (retry)");
  }
  {
    const { api } = loadAdapter(async () => json(409, { code: "40P01", message: "deadlock detected" }));
    ok((await api.proStopLiveLocation(null)).state === "retry", "A15. 40P01 / 40001 → retry");
  }
  {
    const hits = [];
    const ad = loadAdapter(async (url, init) => { hits.push(init); return hits.length === 1 ? json(200, { ok: false, error: "not_authenticated" }) : json(200, { ok: true }); });
    const r = await ad.api.sendProLiveLocation(JOB, S1, fix);
    ok(r.state === "ok" && ad.refreshes() === 1 && hits.length === 2 && hits[0].body === hits[1].body && /tok2$/.test(hits[1].headers.Authorization), "A16. not_authenticated → refresh once, resend the same body (same session)");
  }
  {
    const hits = [];
    const ad = loadAdapter(async (url, init) => { hits.push(init); return json(401, {}); }, { refreshFails: true });
    const r = await ad.api.proStartLiveLocation(JOB);
    ok(r.state === "refused" && r.error === "not_authenticated" && hits.length === 1, "A17. a sign-in that can't be refreshed → refused, never a second start");
  }
  {
    const src = read("backend_adapter.js");
    const bodies = src.match(/p_job_id: jobId, p_lat/g);
    ok(!bodies, "A18. the shipped adapter has no 4-argument update body");
  }
}

function appWiringChecks() {
  console.log("W. App wiring (shipped source):");
  const app = read("home_services_pro_app.jsx");
  const calls = name => (app.match(new RegExp(name + "\\(", "g")) || []).length;
  ok(calls("claimSucceeded") === 1 && /backendClaimed = true;\s*\/\/[^\n]*\n\s*liveSessionRef\.current\.claimSucceeded\(job\.id\)/.test(app), "W1. start is reachable only from a successful claim (Driving to Job)");
  ok(calls("resumeTap") === 1 && /data-testid="live-share-resume" onClick=\{\(\) => liveSessionRef\.current\.resumeTap\(\)\}/.test(app), "W2. resume is reachable only from the Resume button");
  ok(!/proStartLiveLocation\(|proResumeLiveLocation\(/.test(app), "W3. the app never calls start / resume RPCs directly");
  ok(/liveSessionRef\.current\.stopSharing\("permission"\)/.test(app) && /liveSessionRef\.current\.stopSharing\("explicit"\)/.test(app), "W4. revoke and Stop sharing end the session");
  const so = app.indexOf("await liveSessionRef.current.signOut()"), sa = app.indexOf("result = await havenAuthSignOut()");
  ok(so > 0 && sa > so, "W5. sign-out: stop({}) and id deletion happen before signOut()");
  ok(/sendProLiveLocation\(jobId, sid, fix\)/.test(app), "W6. every update carries the current session id");
  const build = read("build-pro.sh");
  ok(/"pro_live_location\.js" "pro_live_session\.js" "pro_native_location\.js" "\$SRC"/.test(build), "W7. pro_live_session.js is part of the build");
  const pkg = JSON.parse(read("native/package.json"));
  ok(pkg.dependencies["@aparajita/capacitor-secure-storage"] === "8.0.1", "W8. native: Keychain / Keystore plugin pinned at an exact version");
}

(async () => {
  const L = loadSession();
  await storeChecks(L);
  await controllerChecks(L);
  await failedSignOutChecks(L);
  await adapterChecks();
  appWiringChecks();
  console.log(`OK: 0037 live-session checks passed (${pass} assertions).`);
})().catch(e => { console.error("FAIL:", e && e.message || e); process.exit(1); });
