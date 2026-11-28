// Live location while Driving to Job (Pro). Founder approved 2026-11-06 (draft).
//
// What it does: while the assigned Pro's job is en_route and a 0037 sharing
// session is open (pro_live_session.js), the Haven Pro app sends the Pro's
// latest location to that job's Customer through
// public.pro_update_live_location(p_job_id, p_session_id, …) (migrations 0032 +
// 0037), using the app's existing location watch. Nothing else: no history, no
// geocoding, no ETA or route.
//
// Rules (Hub prompt CLAUDE_PROMPT_PRO_LIVE_TRACKING):
// - Only a backend-claimed job, status en_route, signed in. SIM/demo, board,
//   unassigned and every other status never send.
// - The point goes only in the POST JSON body (sendProLiveLocation in
//   backend_adapter.js). Never on a URL, never to localStorage, never to the
//   job destination or the operating area. Never logged.
// - First good fix is sent at once. Then at most every 10 s while the Pro has
//   moved >= ~25 m since the last successful send, else a 30 s heartbeat.
// - rate_limited: wait retry_after_s (4 s if missing) and carry on.
// - invalid_point (0037 §3): drop that fix, keep the session.
// - Any other refusal (session_stopped, not_found, tracking_not_active,
//   not_authenticated, 401/403, other 4xx) stops this sender; the session
//   controller (pro_live_session.js) decides what the Pro sees next.
// - Brief outages are not a refusal (founder-locked 2026-11-06): a thrown
//   fetch, HTTP 5xx, HTTP 408 or a malformed success body keep the session and
//   retry after 10 s, then 20 s, then 30 s (staying at 30 s) until an ok, which
//   resets to the normal cadence. A retry sends only the latest good fix; missed
//   points are never queued or uploaded later.

const HAVEN_LIVE_MIN_INTERVAL_MS = 10000;   // moving
const HAVEN_LIVE_HEARTBEAT_MS = 30000;      // not moving
const HAVEN_LIVE_MOVE_M = 25;
const HAVEN_LIVE_MAX_ACCURACY_M = 100;
const HAVEN_LIVE_RATE_LIMIT_DEFAULT_S = 4;
const HAVEN_LIVE_RETRY_WAITS_MS = [10000, 20000, 30000]; // then stays at 30 s
// A heartbeat never repeats a fix older than this: if the device has stopped
// reporting, sending stops too, and the Customer side shows "paused" honestly.
const HAVEN_LIVE_MAX_FIX_AGE_MS = 120000;
const HAVEN_LIVE_NOTICE = "Sharing your location with this customer until you arrive.";
const HAVEN_LIVE_NO_PERMISSION = "Your location isn't being shared with this customer because Haven Pro doesn't have location permission.";
const HAVEN_LIVE_STOPPED = "Your location isn't being shared with this customer right now.";

// Only an assigned, backend-claimed, real job that is Driving to Job.
function havenLiveShareEligible(job, backendConfigured) {
  return !!backendConfigured && !!job && !!job.backendClaimed && job.status === "en_route"
    && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(String(job.id || ""));
}

// A device fix -> { lat, lng, capturedAt } or null when it must not be sent.
// pos is a GeolocationPosition-like object. Accuracy is checked, never kept.
// nowMs (optional): a fix the device itself recorded more than
// HAVEN_LIVE_MAX_FIX_AGE_MS ago is dropped (founder decision 2026-11-11), so an
// old position is never shown to the Customer as current.
function havenLiveFix(pos, nowMs) {
  const c = pos && pos.coords;
  if (!c) return null;
  const lat = c.latitude, lng = c.longitude;
  if (typeof lat !== "number" || typeof lng !== "number" || !Number.isFinite(lat) || !Number.isFinite(lng)) return null;
  if (lat < -90 || lat > 90 || lng < -180 || lng > 180) return null;
  if (lat === 0 && lng === 0) return null; // junk fix
  if (typeof c.accuracy === "number" && (!Number.isFinite(c.accuracy) || c.accuracy > HAVEN_LIVE_MAX_ACCURACY_M)) return null;
  const t = typeof pos.timestamp === "number" && Number.isFinite(pos.timestamp) ? pos.timestamp : null;
  if (t != null && typeof nowMs === "number" && nowMs - t > HAVEN_LIVE_MAX_FIX_AGE_MS) return null;
  return { lat: lat, lng: lng, capturedAt: t };
}

function havenMetersBetween(a, b) {
  const R = 6371000, toRad = d => d * Math.PI / 180;
  const dLat = toRad(b.lat - a.lat), dLng = toRad(b.lng - a.lng);
  const s = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(s)));
}

// One sending session for one job. deps: { send(jobId, fix) -> Promise<result>,
// now(), setTimer(fn, ms) -> id, clearTimer(id), onStop(code, result) }.
// result: { state: "ok" } | { state: "rate_limited", retryAfterS } |
//         { state: "skip" } | { state: "stop", error, reason? } | { state: "retry" }.
function havenCreateLiveSender(jobId, deps) {
  const now = deps.now || (() => Date.now());
  const setTimer = deps.setTimer || ((fn, ms) => setTimeout(fn, ms));
  const clearTimer = deps.clearTimer || (id => clearTimeout(id));
  let latest = null, lastSent = null, lastSentAt = 0, lastAttemptAt = 0, holdUntil = 0;
  let inFlight = false, stopped = false, timer = null, sentCount = 0, failStreak = 0;
  let inFlightDone = null; // the send in progress (for idle())

  function schedule(ms) {
    if (timer != null) clearTimer(timer);
    timer = setTimer(() => { timer = null; pump(); }, Math.max(0, ms));
  }
  function stop(code, res) {
    if (stopped) return;
    stopped = true; latest = null; lastSent = null;
    if (timer != null) { clearTimer(timer); timer = null; }
    if (code && typeof deps.onStop === "function") deps.onStop(code, res || null);
  }
  function pump() {
    if (stopped || inFlight || !latest) return;
    const t = now();
    if (t < holdUntil) { schedule(holdUntil - t); return; }
    let due;
    // After a retryable failure or rate_limited, holdUntil IS the deadline (set only
    // by those, cleared by an ok): the latest good fix goes at that moment, whether
    // or not it has moved since the last success. The 10 s / 30 s movement cadence
    // applies again only after an ok.
    if (holdUntil) due = holdUntil;
    else if (!lastSent) due = lastAttemptAt ? lastAttemptAt + HAVEN_LIVE_MIN_INTERVAL_MS : t;
    else {
      const moved = havenMetersBetween(lastSent, latest) >= HAVEN_LIVE_MOVE_M;
      due = lastSentAt + (moved ? HAVEN_LIVE_MIN_INTERVAL_MS : HAVEN_LIVE_HEARTBEAT_MS);
      if (lastAttemptAt) due = Math.max(due, lastAttemptAt + HAVEN_LIVE_MIN_INTERVAL_MS);
    }
    if (t < due) { schedule(due - t); return; }
    // Heartbeat only with a recent fix; a silent device is not reported as current.
    // Judged by when the app got it and by when the device recorded it.
    if (latest.receivedAt != null && t - latest.receivedAt > HAVEN_LIVE_MAX_FIX_AGE_MS) return;
    if (latest.capturedAt != null && t - latest.capturedAt > HAVEN_LIVE_MAX_FIX_AGE_MS) return;
    const fix = latest;
    inFlight = true; lastAttemptAt = t;
    inFlightDone = Promise.resolve().then(() => deps.send(jobId, fix)).then(res => res, () => ({ state: "retry" })).then(res => {
      inFlight = false;
      if (stopped) return;
      const r = res || { state: "retry" };
      if (r.state === "ok") { lastSent = fix; lastSentAt = lastAttemptAt; sentCount++; failStreak = 0; holdUntil = 0; }
      else if (r.state === "rate_limited") {
        const s = Number(r.retryAfterS);
        holdUntil = now() + 1000 * (Number.isFinite(s) && s > 0 ? s : HAVEN_LIVE_RATE_LIMIT_DEFAULT_S);
        lastAttemptAt = 0; // the server's wait replaces the 10 s spacing
      } else if (r.state === "skip") {
        // The server refused this point (invalid_point): drop it, keep the session.
        if (latest === fix) latest = null;
      } else if (r.state === "stop") { stop(r.error || "stopped", r); return; }
      else { // retry: brief outage, back off 10 s, 20 s, 30 s, 30 s...
        holdUntil = now() + HAVEN_LIVE_RETRY_WAITS_MS[Math.min(failStreak, HAVEN_LIVE_RETRY_WAITS_MS.length - 1)];
        failStreak++;
        lastAttemptAt = 0;
      }
      pump();
    });
  }
  return {
    jobId: jobId,
    // A raw device position (GeolocationPosition-like). Bad fixes are ignored.
    onPosition(pos) {
      if (stopped) return;
      const f = havenLiveFix(pos, now());
      if (!f) return;
      latest = { lat: f.lat, lng: f.lng, capturedAt: f.capturedAt, receivedAt: now() };
      pump();
    },
    stop() { stop(null); },
    // Resolves once the send in progress (if any) has finished, or after
    // timeoutMs, whichever is first. Never rejects. Used at sign-out.
    idle(timeoutMs) {
      if (!inFlight || !inFlightDone) return Promise.resolve();
      const wait = typeof timeoutMs === "number" ? timeoutMs : 3000;
      return Promise.race([inFlightDone.then(() => {}, () => {}), new Promise(r => setTimer(r, wait))]);
    },
    isStopped() { return stopped; },
    sentCount() { return sentCount; },
  };
}

