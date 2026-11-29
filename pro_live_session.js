// Live-location sessions (MIG-0037) for the Pro app. Founder decisions
// 2026-11-12 (t675u) and the 30-minute cutoff (4:51 PM ET); directive
// 2026-11-28. Contract: Customer repo
// supabase/contracts/LIVE_LOCATION_SESSION_CONTRACT.md at PR #99 b02ad290
// (sha256 e31b08ae…).
//
// What this file owns
// - Where the session id lives: the iOS Keychain (this device only, after first
//   unlock, never synced) or Android Keystore-encrypted storage, through the
//   SecureStorage native plugin (@aparajita/capacitor-secure-storage 8.0.1),
//   keyed by user and job. The web (PWA) build keeps it in memory only. Never
//   localStorage, never logged, never on a URL.
// - When start / resume / stop are called (contract §2), and what each answer
//   means (§3). The update loop itself stays in pro_live_location.js.
//
// The rules this enforces on the client (contract §4, client duties)
// - start only after THIS device's successful Driving to Job (claim).
// - resume only from the "Resume location sharing" tap.
// - Never start or resume because the app opened, the Pro signed in, the token
//   refreshed, permission came back or a call failed.
// - After a restart, continue with a stored session for this user and job; the
//   server decides whether it is still valid.
// - Stop, revoke, sign-out, account switch, job end, not_found,
//   tracking_not_active and session_stopped delete the stored id.
// - Sign-out: stop({}) (about 3 s, one retry) before signOut(). If both fail,
//   stop({}) keeps retrying until the sign-out completes (or a Resume tap).
// - A failed sign-out never restarts sharing: the ids are already deleted, so
//   the still-signed-in Pro sees Resume, and only that tap opens a session.

const HAVEN_LIVE_SESSION_KEY_PREFIX = "haven.live.v1.";
const HAVEN_LIVE_SESSION_IOS_ACCESS = 3; // kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
const HAVEN_LIVE_START_RETRY_MS = [2000, 5000, 10000, 30000]; // then stays at 30 s
const HAVEN_LIVE_STOP_RETRY_MS = [2000, 5000, 10000, 30000, 60000]; // then stays at 60 s
const HAVEN_LIVE_CALL_TIMEOUT_MS = 15000; // one start / resume / stop call, then it counts as a brief outage
const HAVEN_LIVE_SIGNOUT_STOP_TIMEOUT_MS = 3000;
const HAVEN_LIVE_SESSION_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// Notice copy (the locked "Sharing your location…" line is HAVEN_LIVE_NOTICE).
const HAVEN_LIVE_STARTING = "Turning on location sharing…";
const HAVEN_LIVE_OFF = "Location sharing is off. The customer can't see where you are.";
const HAVEN_LIVE_EXPIRED = "Location sharing stopped because no location was sent for 30 minutes.";
const HAVEN_LIVE_RESUME_FAILED = "Couldn't turn location sharing back on. Check your connection and try again.";
const HAVEN_LIVE_RESUME_LABEL = "Resume location sharing";
const HAVEN_LIVE_STOP_LABEL = "Stop sharing";

function havenLiveSessionId(v) {
  const s = typeof v === "string" ? v.trim().toLowerCase() : "";
  return HAVEN_LIVE_SESSION_UUID.test(s) ? s : null;
}
function havenLiveSessionKey(userId, jobId) {
  const u = havenLiveSessionId(userId), j = havenLiveSessionId(jobId);
  return u && j ? HAVEN_LIVE_SESSION_KEY_PREFIX + u + "." + j : null;
}
function havenLiveSessionUserPrefix(userId) {
  const u = havenLiveSessionId(userId);
  return u ? HAVEN_LIVE_SESSION_KEY_PREFIX + u + "." : null;
}

// ── Where the session id is kept ────────────────────────────────────────────
// plugin: the SecureStorage native plugin, or null (web build, tests): memory.
// Every method resolves, never rejects; a native error falls back to memory for
// this run only (sharing goes on; it just can't be recovered after a restart).
function havenCreateLiveSessionStore(plugin) {
  const mem = new Map(); // key -> session id (memory build, and native fallback)
  const native = plugin && typeof plugin.internalSetItem === "function" ? plugin : null;
  async function nGet(key) {
    const out = await native.internalGetItem({ prefixedKey: key, sync: false });
    return out && typeof out.data === "string" ? out.data : null;
  }
  async function nKeys(prefix) {
    const out = await native.internalGetPrefixedKeys({ prefix, sync: false });
    return out && Array.isArray(out.keys) ? out.keys.filter(k => typeof k === "string") : [];
  }
  async function nRemove(key) { await native.internalRemoveItem({ prefixedKey: key, sync: false }); }
  async function allKeys(prefix) {
    let keys = [];
    if (native) { try { keys = await nKeys(prefix); } catch (e) { keys = []; } }
    mem.forEach((v, k) => { if (k.startsWith(prefix) && !keys.includes(k)) keys.push(k); });
    return keys;
  }
  async function removeKey(key) {
    mem.delete(key);
    if (native) { try { await nRemove(key); } catch (e) {} }
  }
  return {
    kind: native ? "secure" : "memory",
    async get(userId, jobId) {
      const key = havenLiveSessionKey(userId, jobId);
      if (!key) return null;
      if (mem.has(key)) return mem.get(key);
      if (!native) return null;
      try { return havenLiveSessionId(await nGet(key)); } catch (e) { return null; }
    },
    async set(userId, jobId, sessionId) {
      const key = havenLiveSessionKey(userId, jobId), sid = havenLiveSessionId(sessionId);
      if (!key || !sid) return false;
      if (native) {
        try {
          await native.internalSetItem({ prefixedKey: key, data: sid, sync: false, access: HAVEN_LIVE_SESSION_IOS_ACCESS });
          mem.delete(key);
          return true;
        } catch (e) { /* fall back to memory for this run */ }
      }
      mem.set(key, sid);
      return true;
    },
    async remove(userId, jobId) {
      const key = havenLiveSessionKey(userId, jobId);
      if (key) await removeKey(key);
    },
    // Job ids with a stored session for this user.
    async jobsForUser(userId) {
      const prefix = havenLiveSessionUserPrefix(userId);
      if (!prefix) return [];
      return (await allKeys(prefix)).map(k => k.slice(prefix.length)).filter(j => !!havenLiveSessionId(j));
    },
    async removeAllForUser(userId) {
      const prefix = havenLiveSessionUserPrefix(userId);
      if (!prefix) return;
      for (const k of await allKeys(prefix)) await removeKey(k);
    },
    // Account switch / a new sign-in: entries of any other user are deleted unread.
    async removeAllExcept(userId) {
      const keep = havenLiveSessionUserPrefix(userId);
      for (const k of await allKeys(HAVEN_LIVE_SESSION_KEY_PREFIX)) if (!keep || !k.startsWith(keep)) await removeKey(k);
    },
  };
}

// ── The session controller ──────────────────────────────────────────────────
// One en-route job at a time (the app allows one active job). deps:
//   start(jobId) / resume(jobId) -> Promise<result>, stop(jobIdOrNull) -> Promise<result>
//     result: { state: "ok", sessionId? } | { state: "refused", error, reason? } | { state: "retry" }
//   store (havenCreateLiveSessionStore), onChange(snapshot), onNotFound(jobId),
//   setTimer(fn, ms), clearTimer(id) (tests).
// Phases: idle (no en-route job of mine) · checking (reading the stored id) ·
//   starting (Driving to Job → start) · sharing (a session id is in hand) ·
//   resuming (the Resume tap) · off (no session; Resume offered) ·
//   ended (no session and no Resume: the job is not mine / not en_route / signed-out token).
function havenCreateLiveSessionController(deps) {
  const d = deps || {};
  const setTimer = d.setTimer || ((fn, ms) => setTimeout(fn, ms));
  const clearTimer = d.clearTimer || (id => clearTimeout(id));
  const store = d.store || havenCreateLiveSessionStore(null);
  let gen = 0;            // bumps on user change, job change and sign-out: late answers are ignored
  let userId = null, jobId = null, phase = "idle", reason = null, sessionId = null;
  let claimedJobId = null; // this device's successful Driving to Job, waiting for its en_route job
  let startTimer = null, startFails = 0;
  let stopTimer = null, stopFails = 0, stopToken = 0;
  let queue = Promise.resolve(); // start / resume / stop run one at a time, in order

  function emit() { if (typeof d.onChange === "function") { try { d.onChange({ jobId, phase, reason }); } catch (e) {} } }
  function set(p, r) { phase = p; reason = r || null; emit(); }
  function serial(fn) {
    const run = queue.then(fn, fn);
    queue = run.then(() => {}, () => {});
    return run;
  }
  function clearStart() { if (startTimer != null) { clearTimer(startTimer); startTimer = null; } startFails = 0; }
  function clearStop() { if (stopTimer != null) { clearTimer(stopTimer); stopTimer = null; } stopFails = 0; stopToken++; }
  function forget() { sessionId = null; }
  // Every start / resume / stop answer within 15 s, or it counts as a brief
  // outage: one call that never answers must not hold up the queue (a Resume
  // tap waits behind a pending stop).
  const safe = (p) => new Promise(resolve => {
    let done = false, timer = null;
    const finish = r => { if (done) return; done = true; if (timer != null) clearTimer(timer); resolve(r || { state: "retry" }); };
    timer = setTimer(() => { timer = null; finish({ state: "retry" }); }, HAVEN_LIVE_CALL_TIMEOUT_MS);
    Promise.resolve(p).then(finish, () => finish({ state: "retry" }));
  });

  // A refusal that ends this job's sharing for good (no Resume).
  function endedBy(error) { return error === "not_found" || error === "tracking_not_active"; }

  async function runStart(myGen, job) {
    const res = await serial(() => safe(d.start(job)));
    if (myGen !== gen || phase !== "starting" || jobId !== job) {
      // Stopped, signed out or moved on while start was on its way: if it opened
      // a session, the stop queued behind it (or sign-out's stop({})) ends it.
      return;
    }
    if (res.state === "ok" && havenLiveSessionId(res.sessionId)) {
      clearStart();
      sessionId = havenLiveSessionId(res.sessionId);
      await store.set(userId, job, sessionId);
      if (myGen !== gen) return;
      set("sharing", "started");
      return;
    }
    if (res.state === "refused") {
      clearStart();
      if (endedBy(res.error)) { set("ended", res.error); if (res.error === "not_found" && typeof d.onNotFound === "function") d.onNotFound(job); return; }
      if (res.error === "session_stopped") { set("off", "stopped"); return; }
      set(res.error === "not_authenticated" ? "ended" : "off", res.error || "refused");
      return;
    }
    // Brief outage: the same start call again (contract §3), while still starting.
    const wait = HAVEN_LIVE_START_RETRY_MS[Math.min(startFails, HAVEN_LIVE_START_RETRY_MS.length - 1)];
    startFails++;
    startTimer = setTimer(() => { startTimer = null; if (myGen === gen && phase === "starting" && jobId === job) runStart(myGen, job); }, wait);
  }

  // stop({p_job_id}) after an explicit stop or a revoke: idempotent, retried with
  // backoff while this user is signed in and nothing newer happened (a Resume).
  function runStop(job, user, token) {
    serial(() => safe(d.stop(job))).then(res => {
      if (token !== stopToken || user !== userId) return; // a Resume or sign-out took over
      if (res.state === "ok" || (res.state === "refused" && res.error !== "not_authenticated")) { stopFails = 0; return; }
      const wait = HAVEN_LIVE_STOP_RETRY_MS[Math.min(stopFails, HAVEN_LIVE_STOP_RETRY_MS.length - 1)];
      stopFails++;
      stopTimer = setTimer(() => { stopTimer = null; if (token === stopToken && user === userId) runStop(job, user, token); }, wait);
    });
  }

  function leaveJob() {
    // The job left en_route / was taken away / the list changed: the server has
    // already ended its session (contract §2: Arrived, cancel, release, reassign).
    const job = jobId, user = userId;
    gen++;
    clearStart();
    forget();
    if (claimedJobId === job) claimedJobId = null;
    if (user && job) store.remove(user, job);
  }

  return {
    // The signed-in user (null when signed out). Another user: everything of the
    // old one is dropped, and entries of other users are deleted unread.
    setUser(next) {
      const u = havenLiveSessionId(next);
      if (u === userId) return;
      gen++; clearStart(); clearStop(); forget();
      userId = u; jobId = null; claimedJobId = null;
      set("idle");
      if (u) store.removeAllExcept(u);
    },
    // This device's claim succeeded (Driving to Job). Call before the job shows as en_route.
    claimSucceeded(job) {
      const j = havenLiveSessionId(job);
      if (!j || !userId) return;
      claimedJobId = j;
      if (jobId === j && (phase === "checking" || phase === "off" || phase === "idle")) {
        const myGen = ++gen; clearStart(); set("starting"); runStart(myGen, j);
      }
    },
    // The en-route, backend-claimed job of this Pro (or null).
    setJob(next) {
      const j = havenLiveSessionId(next);
      if (j === jobId) return;
      if (jobId) leaveJob();
      jobId = j;
      if (!j || !userId) { set("idle"); return; }
      const myGen = ++gen;
      if (claimedJobId === j) { claimedJobId = null; set("starting"); runStart(myGen, j); return; }
      // Relaunch, sign-in, reload: never start. Continue a stored session, or offer Resume.
      set("checking");
      const user = userId;
      store.get(user, j).then(sid => {
        if (myGen !== gen || jobId !== j || user !== userId || phase !== "checking") return;
        if (sid) { sessionId = sid; set("sharing", "restored"); }
        else set("off", "no_session");
      });
    },
    // The update loop ended with a refusal (pro_live_location.js onStop).
    senderStopped(code, res) {
      if (!jobId || phase !== "sharing") return;
      const job = jobId;
      forget();
      if (code === "not_authenticated") { set("ended", "not_authenticated"); return; } // the sign-in is gone; sign-out cleanup deletes it
      store.remove(userId, job);
      if (endedBy(code)) { set("ended", code); if (code === "not_found" && typeof d.onNotFound === "function") d.onNotFound(job); return; }
      const expired = code === "session_stopped" && res && res.reason === "expired";
      set("off", expired ? "expired" : code === "session_stopped" ? "stopped" : (code || "stopped"));
    },
    // "Stop sharing" tap (kind "explicit") or permission revoked (kind "permission").
    stopSharing(kind) {
      if (!jobId || !userId) return;
      if (phase === "ended" || phase === "idle") return;
      const job = jobId, user = userId;
      gen++; clearStart(); clearStop();
      if (claimedJobId === job) claimedJobId = null;
      forget();
      store.remove(user, job); // at once, even if the call below fails
      set("off", kind === "permission" ? "permission" : "explicit");
      runStop(job, user, stopToken);
    },
    // The explicit "Resume location sharing" tap. Nothing else calls this.
    resumeTap() {
      if (!jobId || !userId || phase !== "off") return false;
      const job = jobId, user = userId, myGen = ++gen;
      clearStart(); clearStop(); // a pending stop retry must not end the new session
      set("resuming");
      serial(() => safe(d.resume(job))).then(async res => {
        if (myGen !== gen || jobId !== job || user !== userId || phase !== "resuming") return;
        if (res.state === "ok" && havenLiveSessionId(res.sessionId)) {
          sessionId = havenLiveSessionId(res.sessionId);
          await store.set(user, job, sessionId);
          if (myGen !== gen) return;
          set("sharing", "resumed");
          return;
        }
        if (res.state === "refused" && endedBy(res.error)) { set("ended", res.error); if (res.error === "not_found" && typeof d.onNotFound === "function") d.onNotFound(job); return; }
        if (res.state === "refused" && res.error === "not_authenticated") { set("ended", "not_authenticated"); return; }
        set("off", "resume_failed"); // brief outage or anything else: the Pro may tap again
      });
      return true;
    },
    // Sign-out (contract §2): forget and delete this user's ids, then stop({})
    // (about 3 s, one retry on a brief outage). Resolves either way: a failed stop
    // never blocks sign-out.
    async signOut() {
      const user = userId;
      gen++; clearStart(); clearStop(); forget();
      jobId = null; claimedJobId = null;
      set("idle");
      if (!user) return;
      await store.removeAllForUser(user);
      const once = () => Promise.race([
        safe(d.stop(null)),
        new Promise(r => setTimer(() => r({ state: "retry" }), HAVEN_LIVE_SIGNOUT_STOP_TIMEOUT_MS)),
      ]);
      const first = await serial(once);
      if (first.state !== "retry") return;
      const second = await serial(once);
      // Neither stop({}) was confirmed. If signOut() then fails too, this Pro is
      // still signed in: keep retrying stop({}) with the usual backoff, so an
      // explicit "Stop sharing" (whose own retries were cancelled above) still
      // ends on the server. A successful sign-out (setUser(null)), another user
      // or a Resume tap cancels it. Never starts anything.
      if (second.state === "retry") runStop(null, user, stopToken);
    },
    // The id to send with, only while sharing this job.
    sessionFor(job) {
      const j = havenLiveSessionId(job);
      return phase === "sharing" && j && j === jobId ? sessionId : null;
    },
    snapshot() { return { jobId, phase, reason }; },
    storeKind() { return store.kind; },
  };
}
