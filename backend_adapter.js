// ── CHUNK 2: Supabase-backed available jobs (read-only)
// Phase 1B A1: the Pro build ships the public Supabase client config below, so a fresh
// browser connects to the Haven project with no setup. There is no localStorage override
// and no user-facing connection control.
// Slice 1 stores the Supabase Auth session. Slice 2 binds claim and later Pro job writes to that
// session (auth uid + user access token). Slice 4: no session stops those writes and does not
// send a demo pro id. Signed-out does not read jobs (account required). Signed-in board uses jobs with the user token. See docs/AUTH_SLICE2.md.
//
// HAVEN_SUPABASE_PUBLIC_CONFIG — public client config for the Haven Supabase project.
// `anon` is the project's anon (public) API key: a JWT whose role claim is "anon". It is
// designed to ship in browser code; Row Level Security is what protects data.
// NEVER put a service_role key or any other secret key here.
const HAVEN_SUPABASE_PUBLIC_CONFIG = Object.freeze({
  url: "https://tfykhsowsjffrrziefco.supabase.co",
  anon: "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InRmeWtoc293c2pmZnJyemllZmNvIiwicm9sZSI6ImFub24iLCJpYXQiOjE3ODk4NjQyODIsImV4cCI6MjEwNTQ0MDI4Mn0.xQYM82gkz4zLychAQydwibPWKg4QZrL-o5XXOwr4YsI",
});
// Supabase Auth → URL configuration for the published Pro app. Email links must be allowed to land here.
const HAVEN_PRO_AUTH_REDIRECT_URL = "https://bluspots.github.io/haven-pro/";
// Local cache of the signed-in Pro workspace. The profiles row is the source
// of truth once those columns exist. The cache must not win over a saved row.
const HAVEN_PRO_WORKSPACE_KEY = "haven_pro_workspace_v1";
// full: 0021 columns exist. legacy: only display_name/email can be written.
let havenProProfileSchema = "unknown";
// Last operating point geocoded in this page. Not a second radius model.
let havenOperatingFix = { city: "", lat: null, lng: null, failed: "" };
let havenOperatingInflight = null;
let havenOperatingInflightCity = "";
function looksLikeUuid(id) {
  return typeof id === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id);
}

// Project ref from a https://<ref>.supabase.co URL ("" if the host is not a Supabase project host).
function havenSupabaseProjectRef(url) {
  const m = /^https:\/\/([a-z0-9]+)\.supabase\.co\/?$/i.exec(String(url || "").trim());
  return m ? m[1].toLowerCase() : "";
}

// Runtime key guard (mirrors Customer #43, plus a project-ref check).
// Accepts only an sb_publishable_ key, or a JWT whose role claim is "anon" and,
// when expectedRef is given, whose ref claim is that project. service_role,
// sb_secret_, malformed keys, and other projects' keys are refused.
function havenSupabaseKeyIsPublic(key, expectedRef) {
  const k = String(key || "").trim();
  if (!k) return false;
  if (k.startsWith("sb_publishable_")) return true;
  if (k.startsWith("sb_secret_")) return false;
  try {
    const parts = k.split(".");
    if (parts.length !== 3 || !parts[0] || !parts[1] || !parts[2]) return false;
    let b64 = parts[1].replace(/-/g, "+").replace(/_/g, "/");
    while (b64.length % 4) b64 += "=";
    const raw = typeof atob === "function"
      ? atob(b64)
      : (typeof Buffer !== "undefined" ? Buffer.from(b64, "base64").toString("utf8") : "");
    const claims = JSON.parse(raw || "null");
    if (!claims || typeof claims !== "object") return false;
    if (claims.role !== "anon") return false;
    if (expectedRef && String(claims.ref || "").toLowerCase() !== String(expectedRef).toLowerCase()) return false;
    return true;
  } catch (e) {
    return false;
  }
}

// Returns the built-in public config, or null when it fails the guard
// (treated as not connectable: the app shows the error screen, never demo mode).
function getSupabaseConfig() {
  try {
    const cfg = HAVEN_SUPABASE_PUBLIC_CONFIG;
    let url = cfg && typeof cfg.url === "string" ? cfg.url.trim() : "";
    const anon = cfg && typeof cfg.anon === "string" ? cfg.anon.trim() : "";
    while (url.endsWith("/")) url = url.slice(0, -1); // strip trailing slash
    if (!url || !anon) return null;
    const ref = havenSupabaseProjectRef(url);
    if (!ref) return null;
    if (!havenSupabaseKeyIsPublic(anon, ref)) return null;
    return { url, anon };
  } catch (e) {
    return null;
  }
}

function mapSupabaseRowToJob(row) {
  // Canonical mapping — see Customer Chunk 1 schema
  const inspectionFeeCents = row.inspection_fee_cents ?? 0;
  return {
    id: String(row.id), // MUST be the backend UUID
    customerName: "Haven customer", // no PII yet
    category: row.category,
    title: row.title,
    // Absent on signed-out public view — do not invent a payout number.
    payout: row.fixed_pro_labor_payout_cents != null ? Math.round(row.fixed_pro_labor_payout_cents / 100) : undefined,
    inspectionFee: inspectionFeeCents > 0 ? Math.round(inspectionFeeCents / 100) : undefined,
    requiresDiagnosis: !!row.requires_diagnosis,
    // Server radius query supplies distance_mi. Missing distance is not inside the radius.
    distanceMi: row.distance_mi != null && row.distance_mi !== "" ? Number(row.distance_mi) : null,
    radiusCheckedOnServer: true,
    durationMin: undefined,
    city: row.city_label || "",
    // MAP-05 / contract mapbox-assigned-destination-0030: no table or board row
    // supplies coordinates. The only exact point is get_assigned_job_destination
    // (fetchAssignedJobDestination), held in memory by the app per job.
    lat: null,
    lng: null,
    requested: "ASAP",
    emergency: !!row.emergency,
    postedAt: row.posted_at ? Date.parse(row.posted_at) : Date.now(),
  };
}

// PRO-B30 (contract FE-08, planned 0030 / HB-22): an unassigned board row is
// shown by city + server-provided distance only. Exact lat/lng are never kept
// for jobs this Pro isn't assigned to, even while the RPC still returns them,
// so nothing can compute a distance, pin or route from them. The exact point
// comes only from get_assigned_job_destination after acceptance (see
// fetchAssignedJobDestination). After 0030 the board RPC returns null lat/lng
// and distance_mi rounded to 0.5 mi from a grid-cell centre; that rounding is
// intended and is not corrected here.
function mapBoardRowToJob(row) {
  const job = mapSupabaseRowToJob(row);
  job.lat = null;
  job.lng = null;
  return job;
}

// Returns the board rows, [] when no board may be read (no backend, signed
// out), or null when the read FAILED (HTTP error, network, malformed body).
// Callers keep the board they have on null, so a failed refresh never empties it.
async function fetchPostedJobsFromSupabase() {
  const cfg = getSupabaseConfig();
  if (!cfg) return []; // no backend config — fail closed (no SIM fallback)
  // Account required. Signed-out never browses jobs — no anon SELECT, no public view.
  // Signed in: posted jobs inside this Pro's saved radius, from the database.
  // Do not GET every posted row and filter here. Do not geocode on this read.
  // Never query as DEMO_PRO. apikey stays the anon key.
  const actor = await resolveHavenJobWriteAuth(cfg);
  if (!(actor.ok && actor.mode === "session")) {
    return [];
  }
  const headers = {
    "apikey": actor.headers.apikey,
    "Authorization": actor.headers.Authorization,
    "Accept": "application/json",
    "Content-Type": "application/json",
  };
  const url = `${cfg.url}/rest/v1/rpc/jobs_posted_within_radius`;
  try {
    const res = await fetch(url, {
      method: "POST",
      headers,
      body: "{}",
    });
    if (!res.ok) {
      console.warn("Supabase jobs fetch failed", res.status, await res.text());
      return null;
    }
    const rows = await res.json();
    if (!Array.isArray(rows)) return null;
    const clean = rows.filter((row) => {
      const isPosted = row && row.status === "posted";
      const hasPro = !(row == null) && row.pro_id != null;
      // Server-checked distance is all the board needs (no lat/lng required).
      const hasDistance = row.distance_mi != null && row.distance_mi !== "" && Number.isFinite(Number(row.distance_mi));
      return isPosted && !hasPro && hasDistance;
    });
    return clean.map(mapBoardRowToJob);
  } catch (e) {
    console.warn("Supabase jobs fetch error", e);
    return null;
  }
}

// Fetch currently active jobs for the acting pro from Supabase (server is source of truth).
// Signed in: auth uid + user bearer. No session: skip. Do not query as a demo pro.
// No backend config fails closed to [] (no SIM fallback). On error, soft-fails to [].
async function fetchActiveJobsFromSupabase() {
  const r = await fetchActiveJobsResult();
  return r.ok ? r.rows : [];
}
// Same read, but says whether it happened: { ok: true, rows } or { ok: false }.
// Live job updates use this so a failed read never looks like "no active jobs"
// (which would take the Pro's job off the screen).
async function fetchActiveJobsResult() {
  const cfg = getSupabaseConfig();
  if (!cfg) return { ok: false, rows: [] }; // no backend config — fail closed
  const actor = await resolveHavenJobWriteAuth(cfg);
  if (!actor.ok) {
    console.warn("Supabase active jobs fetch skipped", actor.reason);
    return { ok: false, rows: [] };
  }
  // Align exactly with the local one-active gate
  const activeStatuses = Array.from(ACTIVE_BLOCK_STATUSES);
  const statusList = activeStatuses.join(",");
  const url =
    `${cfg.url}/rest/v1/jobs?` +
    `pro_id=eq.${encodeURIComponent(actor.proId)}` +
    `&status=in.(${statusList})` +
    `&order=accepted_at.desc`;
  try {
    const res = await fetch(url, {
      method: "GET",
      headers: {
        apikey: actor.headers.apikey,
        Authorization: actor.headers.Authorization,
        Accept: "application/json",
        Prefer: "count=exact",
      },
    });
    if (!res.ok) {
      console.warn("Supabase active jobs fetch failed", res.status, await res.text());
      return { ok: false, rows: [] };
    }
    const rows = await res.json();
    if (!Array.isArray(rows)) return { ok: false, rows: [] };
    // Defensive: filter to statuses we consider active locally, even if backend returns extra
    const clean = rows.filter(r => r && activeStatuses.includes(r.status));
    return { ok: true, rows: clean.map(row => {
      const base = mapSupabaseRowToJob(row);
      const acceptedAt =
        row.accepted_at ? Date.parse(row.accepted_at) : Date.now();
      // Backend status is source of truth on rehydrate.
      // arrived, diagnosing, and in_progress are copied as stored —
      // never rewritten to en_route or an earlier step.
      const backendStatus = row.status;
      const materialsCents = row.materials_reimbursed_cents;
      return {
        ...base,
        status: backendStatus,
        acceptedAt,
        backendClaimed: true,
        jobNotes: "",
        beforePhoto: null,
        afterPhoto: null,
        // Existing jobs.materials_reimbursed_cents column (0001). Dollars, same as local receipts.
        materialsReimbursed: typeof materialsCents === "number" && materialsCents > 0 ? Math.round(materialsCents / 100) : 0,
      };
    }) };
  } catch (e) {
    console.warn("Supabase active jobs fetch error", e);
    return { ok: false, rows: [] };
  }
}

// Terminal status sync after a decline (only if this job was backend-claimed).
// Slice 5: empty / 0-row representation is not a landed write.
// PRO-S29 (contract FE-01, planned 0029): fees are server-owned after posting,
// so this never sends inspection_fee_cents / convenience_fee_cents.
// opts.backendStatus: the status just read from the server. If it already is
// finalStatus, nothing is PATCHed. Otherwise only { status } is sent, and if the
// write isn't confirmed the assigned row is re-read: the job counts as finished
// only when the server shows finalStatus. Returns { ok, row? } so the caller
// can use the server's fee values.
const TERMINAL_SYNC_STATUSES = new Set(["inspection_completed", "materials_declined"]);
async function bestEffortPatchTerminalStatus(job, finalStatus, opts) {
  // Only the two decline terminals are synced here ("complete" has its own write).
  if (!TERMINAL_SYNC_STATUSES.has(finalStatus)) return { ok: false, reason: "unsupported_status" };
  const known = opts || {};
  if (known.backendStatus === finalStatus) {
    return { ok: true, skipped: true, row: known.backendRow || null };
  }
  try {
    const cfg = getSupabaseConfig();
    if (!cfg) return { ok: false, reason: "not_configured" };
    if (!looksLikeUuid(job.id)) return { ok: false, reason: "not_backend" };
    if (!job.backendClaimed) return { ok: false, reason: "not_backend" };
    const actor = await resolveHavenJobWriteAuth(cfg);
    if (!actor.ok) {
      console.warn("Supabase terminal status sync skipped", actor.reason);
      return { ok: false, reason: actor.reason };
    }
    const url = `${cfg.url}/rest/v1/jobs?id=eq.${encodeURIComponent(job.id)}&pro_id=eq.${encodeURIComponent(actor.proId)}`;
    const body = { status: finalStatus };
    const res = await fetch(url, {
      method: "PATCH",
      headers: {
        apikey: actor.headers.apikey,
        Authorization: actor.headers.Authorization,
        "Content-Type": "application/json",
        Accept: "application/json",
        Prefer: "return=representation",
      },
      body: JSON.stringify(body),
    });
    if (res.ok) {
      let rows = [];
      try { rows = await res.json(); } catch { rows = []; }
      const landed = Array.isArray(rows)
        ? rows.find(r => r && String(r.id).toLowerCase() === String(job.id).toLowerCase() && r.status === finalStatus)
        : null;
      if (landed) return { ok: true, row: landed };
      console.warn("Supabase terminal status sync returned no matching row");
    } else {
      console.warn("Supabase terminal status sync failed", res.status, await res.text());
    }
    // Not confirmed: the server is authoritative. Done only if it already shows finalStatus.
    const current = await fetchAssignedJobStatus(job.id);
    if (current === finalStatus) return { ok: true, reloaded: true };
    return { ok: false, reason: res.ok ? "not_updated" : "update_failed", serverStatus: current };
  } catch (e) {
    console.warn("Supabase terminal status sync error", e);
    return { ok: false, reason: "network_error" };
  }
}

// Slice 2 job-write identity.
// A real Supabase session binds the write to auth.uid() and that session's access token.
// apikey stays the anon key; Authorization Bearer does not.
// No session: stop. Do not send a demo pro id or the anon key as the user identity.
// A session missing uid or access token fails closed and does not write.
async function resolveHavenJobWriteAuth(cfg) {
  const client = getHavenSupabaseClient();
  if (client && client.auth && typeof client.auth.getSession === "function") {
    try {
      const { data, error } = await client.auth.getSession();
      if (!error) {
        const session = data && data.session ? data.session : null;
        if (session) {
          const uid = session.user && typeof session.user.id === "string" ? session.user.id.trim() : "";
          const bearer = typeof session.access_token === "string" ? session.access_token.trim() : "";
          if (!uid || !bearer) {
            return { ok: false, reason: "session_identity_missing" };
          }
          rememberHavenSession(session);
        } else if (!getHavenAuthUser() && !getHavenAccessToken()) {
          rememberHavenSession(null);
        }
      } else if (!getHavenAuthUser() && !getHavenAccessToken()) {
        return { ok: false, reason: "session_identity_missing" };
      }
    } catch (e) {
      if (!getHavenAuthUser() && !getHavenAccessToken()) {
        console.warn("Haven job auth session read failed", e);
        return { ok: false, reason: "session_identity_missing" };
      }
    }
  }
  const user = getHavenAuthUser();
  const token = getHavenAccessToken();
  const hasSession = !!(user || (typeof token === "string" && token !== ""));
  if (hasSession) {
    const proId = user && typeof user.id === "string" ? user.id.trim() : "";
    const bearer = typeof token === "string" ? token.trim() : "";
    if (!proId || !bearer) {
      return { ok: false, reason: "session_identity_missing" };
    }
    return {
      ok: true,
      mode: "session",
      proId: proId,
      headers: {
        apikey: cfg.anon,
        Authorization: `Bearer ${bearer}`,
      },
    };
  }
  return { ok: false, reason: "no_session" };
}

// Attempt to claim a job in Supabase when configured.
// Success returns { ok: true }. On 409 conflict (one-active or already taken), returns { ok: false, conflict: true, reason }.
// On other failures, returns { ok: false, reason }.
// Signed in: pro_id is the auth uid and Bearer is the user access token.
// Signed out: the claim stops and does not send a demo pro id.
async function claimJobOnSupabase(job) {
  const cfg = getSupabaseConfig();
  if (!cfg) return { ok: false, reason: "not_configured" }; // never a silent local claim
  const actor = await resolveHavenJobWriteAuth(cfg);
  if (!actor.ok) return { ok: false, reason: actor.reason };
  // Try RPC first if available (preferred: lets the backend attach the authenticated pro id and enforce RLS/uniques)
  try {
    const rpcUrl = `${cfg.url}/rest/v1/rpc/pro_claim_job`;
    let res = await fetch(rpcUrl, {
      method: "POST",
      headers: {
        apikey: actor.headers.apikey,
        Authorization: actor.headers.Authorization,
        "Content-Type": "application/json",
        "Accept": "application/json",
        "Prefer": "return=representation",
      },
      body: JSON.stringify({ job_id: job.id }),
    });
    if (res.status === 409) {
      return { ok: false, conflict: true, reason: "conflict" };
    }
    if (res.ok) {
      // Slice 5: Prefer return=representation. A 2xx with no claimed row is not success.
      let rows = [];
      try {
        rows = await res.json();
      } catch {
        rows = [];
      }
      const list = Array.isArray(rows) ? rows : (rows && typeof rows === "object" ? [rows] : []);
      const landed = list.some(
        (r) =>
          r &&
          String(r.id).toLowerCase() === String(job.id).toLowerCase() &&
          r.status === "en_route" &&
          String(r.pro_id || "").toLowerCase() === String(actor.proId).toLowerCase()
      );
      if (landed) {
        const row = list.find(r => r && String(r.id).toLowerCase() === String(job.id).toLowerCase());
        return { ok: true, mode: "rpc", row: row || null };
      }
      return { ok: false, reason: "already_claimed" };
    }
    // If the RPC isn't present (404/400) or unauthorized, fall back to direct update path
  } catch (e) {
    // Network error — fall through to direct update attempt
  }
  // Fallback: direct optimistic UPDATE on posted+unclaimed rows
  try {
    const updUrl = `${cfg.url}/rest/v1/jobs?id=eq.${encodeURIComponent(job.id)}&status=eq.posted&pro_id=is.null`;
    const res = await fetch(updUrl, {
      method: "PATCH",
      headers: {
        apikey: actor.headers.apikey,
        Authorization: actor.headers.Authorization,
        "Content-Type": "application/json",
        // Return the updated row so we can distinguish 0-row updates deterministically.
        "Accept": "application/json",
        "Prefer": "return=representation",
      },
      body: JSON.stringify({ status: "en_route", pro_id: actor.proId, accepted_at: new Date().toISOString() }),
    });
    if (res.status === 409) {
      return { ok: false, conflict: true, reason: "conflict" };
    }
    if (!res.ok) {
      const text = await res.text().catch(() => "");
      return { ok: false, reason: `update_failed:${res.status}:${text}` };
    }
    // With return=representation, a successful update yields the updated row array.
    // An empty array (or 204/empty) means no rows matched -> already claimed/not claimable.
    let rows = [];
    try {
      rows = await res.json();
    } catch {
      rows = [];
    }
    if (Array.isArray(rows) && rows.length > 0) {
      return { ok: true, mode: "update", row: rows[0] || null };
    }
    return { ok: false, reason: "already_claimed" };
  } catch (e) {
    return { ok: false, reason: "network_error" };
  }
}

// Statuses at or after arrival. en_route does not qualify.
// diagnosing / in_progress are allowed only once the backend shows arrived (or a later active status).
const WORK_AFTER_ARRIVAL_STATUSES = new Set([
  "arrived",
  "diagnosing",
  "materials_requested",
  "materials_approved",
  "in_progress",
]);

function isBackendClaimedJob(job) {
  return !!job && !!getSupabaseConfig() && looksLikeUuid(job.id) && !!job.backendClaimed;
}

// MAP-05 (contract backend/contracts/mapbox-assigned-destination-0030.md, live
// 2026-11-05): the ONLY source of a job's exact destination for navigation is
//   POST /rest/v1/rpc/get_assigned_job_destination { p_job_id }
// with the signed-in user's JWT. The server checks the caller is the assigned
// Pro and the job is active, and returns the stored point unrounded.
// No session -> no call. Results are normalised to:
//   { state: "ok", point: { lat, lng }, address: { line, unit, access_notes }, city }
//   { state: "error", error: "not_authenticated" | "not_found" | "status_not_active" | "no_coordinates" | "network", city? }
// Never cached to storage; the app keeps it in memory per job id.
const HAVEN_DESTINATION_ERRORS = ["not_authenticated", "not_found", "status_not_active", "no_coordinates"];
function normaliseAssignedDestination(body) {
  if (!body || typeof body !== "object" || Array.isArray(body)) return { state: "error", error: "network" };
  if (body.ok === true) {
    const d = body.destination || {};
    const lat = typeof d.lat === "number" ? d.lat : (d.lat != null && d.lat !== "" ? Number(d.lat) : NaN);
    const lng = typeof d.lng === "number" ? d.lng : (d.lng != null && d.lng !== "" ? Number(d.lng) : NaN);
    if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) {
      return { state: "error", error: "no_coordinates", city: body.city_label || "" };
    }
    const a = body.address && typeof body.address === "object" ? body.address : {};
    const text = v => (typeof v === "string" && v.trim() ? v.trim() : null);
    return {
      state: "ok",
      point: { lat: lat, lng: lng },
      address: { line: text(a.line), unit: text(a.unit), access_notes: text(a.access_notes) },
      city: body.city_label || "",
    };
  }
  const code = HAVEN_DESTINATION_ERRORS.includes(body.error) ? body.error : "network";
  const out = { state: "error", error: code };
  if (body.city_label) out.city = body.city_label;
  return out;
}
async function fetchAssignedJobDestination(jobId) {
  const cfg = getSupabaseConfig();
  if (!cfg || !looksLikeUuid(jobId)) return { state: "error", error: "not_found" };
  const actor = await resolveHavenJobWriteAuth(cfg);
  if (!actor.ok || actor.mode !== "session") return { state: "error", error: "not_authenticated" };
  try {
    const res = await fetch(`${cfg.url}/rest/v1/rpc/get_assigned_job_destination`, {
      method: "POST",
      headers: {
        apikey: actor.headers.apikey,
        Authorization: actor.headers.Authorization,
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify({ p_job_id: jobId }),
    });
    if (res.status === 401 || res.status === 403) return { state: "error", error: "not_authenticated" };
    if (!res.ok) return { state: "error", error: "network" };
    let body = null;
    try { body = await res.json(); } catch (e) { body = null; }
    return normaliseAssignedDestination(body);
  } catch (e) {
    return { state: "error", error: "network" };
  }
}

// Live location while Driving to Job: 0037 sessions (contract at Customer PR #99
// b02ad290). pro_update_live_location(p_job_id, p_session_id, p_lat, p_lng,
// p_captured_at): the session id from start / resume goes with every point. The
// old 4-argument shape is never sent. The point travels only in the POST JSON
// body, never on a URL. Never logged, never stored. No session -> no call.
// Result for havenCreateLiveSender:
//   { state: "ok" } | { state: "rate_limited", retryAfterS } |
//   { state: "skip" } (invalid_point: drop that fix, keep the session) |
//   { state: "stop", error, reason? } (a real refusal: stop sending) |
//   { state: "retry" } (brief outage: thrown fetch, 5xx, 408 or a malformed
//   success body; the sender backs off 10 s / 20 s / 30 s and keeps sharing).
async function sendProLiveLocation(jobId, sessionId, fix) {
  const cfg = getSupabaseConfig();
  if (!cfg || !looksLikeUuid(jobId)) return { state: "stop", error: "not_found" };
  if (!looksLikeUuid(sessionId)) return { state: "stop", error: "session_required" }; // never sent without one
  const actor = await resolveHavenJobWriteAuth(cfg);
  if (!actor.ok || actor.mode !== "session") return { state: "stop", error: "not_authenticated" };
  const body = { p_job_id: jobId, p_session_id: sessionId, p_lat: fix.lat, p_lng: fix.lng };
  if (typeof fix.capturedAt === "number" && Number.isFinite(fix.capturedAt)) body.p_captured_at = new Date(fix.capturedAt).toISOString();
  const res = await havenLiveRpcPost(cfg, actor, "pro_update_live_location", body);
  if (res.thrown) return { state: "retry" };
  return havenMapLiveSendResponse(res.response, res.body);
}

// One POST to a live-location RPC. Native app: Capacitor's native HTTP (keeps
// working in the background); browser: fetch. A 401, or a 200 with
// not_authenticated, refreshes the sign-in once (10 s) and resends the same body
// (contract §3: same session, never start/resume because of it).
// -> { thrown: true } | { response, body } (body: the parsed JSON, or undefined).
async function havenLiveRpcPost(cfg, actor, name, body) {
  const url = `${cfg.url}/rest/v1/rpc/${name}`;
  const post = async (authorization) => {
    const headers = {
      apikey: actor.headers.apikey,
      Authorization: authorization,
      "Content-Type": "application/json",
      Accept: "application/json",
    };
    return typeof havenUseNativeHttp === "function" && havenUseNativeHttp()
      ? await havenNativeHttpPost(url, headers, body)
      : await fetch(url, { method: "POST", headers: headers, body: JSON.stringify(body) });
  };
  const readBody = async (r) => { try { return await r.json(); } catch (e) { return undefined; } };
  let res, parsed;
  try { res = await post(actor.headers.Authorization); } catch (e) { return { thrown: true }; }
  parsed = await readBody(res);
  const lostSignIn = res.status === 401 || (res.status === 200 && parsed && parsed.ok === false && parsed.error === "not_authenticated");
  if (lostSignIn) {
    // Founder decision 2026-11-11: an expired sign-in mid-drive refreshes the
    // session once (10 s limit) and retries once before sharing stops. A refresh
    // that only timed out or had no network (e.g. a throttled background WebView)
    // is a brief outage (retry), never a silent stop.
    const refreshed = await havenRefreshSessionForLive(HAVEN_LIVE_REFRESH_TIMEOUT_MS);
    if (!refreshed.ok) return refreshed.definitive ? { response: { status: 401, ok: false }, body: undefined } : { thrown: true };
    try { res = await post(`Bearer ${refreshed.token}`); } catch (e) { return { thrown: true }; }
    parsed = await readBody(res);
  }
  return { response: res, body: parsed };
}

// start / resume / stop (0037). jobId null on stop = every job of mine (sign-out).
// -> { state: "ok", sessionId?, stopped? } | { state: "refused", error, reason? } | { state: "retry" }
async function havenLiveSessionCall(name, jobId) {
  const cfg = getSupabaseConfig();
  if (!cfg) return { state: "refused", error: "not_configured" };
  if (jobId != null && !looksLikeUuid(jobId)) return { state: "refused", error: "not_found" };
  const actor = await resolveHavenJobWriteAuth(cfg);
  if (!actor.ok || actor.mode !== "session") return { state: "refused", error: "not_authenticated" };
  const res = await havenLiveRpcPost(cfg, actor, name, jobId == null ? {} : { p_job_id: jobId });
  if (res.thrown) return { state: "retry" };
  const r = res.response, out = res.body;
  if (r.status === 401 || r.status === 403) return { state: "refused", error: "not_authenticated" };
  if (r.status >= 500 || r.status === 408) return { state: "retry" };
  if (!r.ok) {
    // Deadlock / serialization failure is worth one more try (contract §2, sign-out).
    const code = out && typeof out === "object" ? out.code : null;
    if (code === "40P01" || code === "40001") return { state: "retry" };
    return { state: "refused", error: "http_" + r.status };
  }
  if (!out || typeof out !== "object" || Array.isArray(out)) return { state: "retry" };
  if (out.ok === true) {
    const sid = typeof out.session_id === "string" && looksLikeUuid(out.session_id) ? out.session_id.toLowerCase() : null;
    if ((name === "pro_start_live_location" || name === "pro_resume_live_location") && !sid) return { state: "retry" };
    return { state: "ok", sessionId: sid, stopped: out.stopped === true };
  }
  if (out.ok === false && typeof out.error === "string" && out.error) return { state: "refused", error: out.error, reason: typeof out.reason === "string" ? out.reason : null };
  return { state: "retry" };
}
const proStartLiveLocation = jobId => havenLiveSessionCall("pro_start_live_location", jobId);
const proResumeLiveLocation = jobId => havenLiveSessionCall("pro_resume_live_location", jobId);
const proStopLiveLocation = jobId => havenLiveSessionCall("pro_stop_live_location", jobId == null ? null : jobId);
const HAVEN_LIVE_REFRESH_TIMEOUT_MS = 10000;
// { ok: true, token } | { ok: false, definitive } — definitive means the
// session really can't be renewed (signed out, refresh token rejected).
async function havenRefreshSessionForLive(timeoutMs) {
  const client = getHavenSupabaseClient();
  if (!client || !client.auth || typeof client.auth.refreshSession !== "function") return { ok: false, definitive: true };
  let timer = null;
  const timeout = new Promise(resolve => { timer = setTimeout(() => resolve({ timedOut: true }), timeoutMs); });
  try {
    const out = await Promise.race([client.auth.refreshSession(), timeout]);
    if (out && out.timedOut) return { ok: false, definitive: false };
    const err = out && out.error;
    if (err) {
      const st = Number(err.status);
      const definitive = st === 400 || st === 401 || st === 403 || err.name === "AuthSessionMissingError";
      return { ok: false, definitive };
    }
    const session = out && out.data ? out.data.session : null;
    if (session && typeof session.access_token === "string" && session.access_token) {
      rememberHavenSession(session);
      return { ok: true, token: session.access_token.trim() };
    }
    return { ok: false, definitive: true };
  } catch (e) {
    return { ok: false, definitive: false }; // network / thrown: brief outage
  } finally {
    if (timer) clearTimeout(timer);
  }
}
async function havenMapLiveSendResponse(res, parsed) {
  if (res.status === 401 || res.status === 403) return { state: "stop", error: "not_authenticated" };
  if (res.status === 429) return { state: "rate_limited", retryAfterS: null };
  if (res.status >= 500 || res.status === 408) return { state: "retry" };
  if (!res.ok) {
    const code = parsed && typeof parsed === "object" ? parsed.message : null;
    return { state: "stop", error: code === "session_required" ? "session_required" : "http_" + res.status };
  }
  let out = parsed;
  if (out === undefined && typeof res.json === "function") { try { out = await res.json(); } catch (e) { out = null; } }
  if (!out || typeof out !== "object" || Array.isArray(out)) return { state: "retry" };
  if (out.ok === true) return { state: "ok" };
  if (out.ok !== false || typeof out.error !== "string" || !out.error) return { state: "retry" }; // malformed
  if (out.error === "rate_limited") return { state: "rate_limited", retryAfterS: out.retry_after_s };
  if (out.error === "invalid_point") return { state: "skip" };
  return { state: "stop", error: out.error, reason: typeof out.reason === "string" ? out.reason : null };
}

// Read the assigned job's current status. null on miss / error (caller fail-closes).
async function fetchAssignedJobStatus(jobId) {
  const cfg = getSupabaseConfig();
  if (!cfg || !looksLikeUuid(jobId)) return null;
  const actor = await resolveHavenJobWriteAuth(cfg);
  if (!actor.ok) return null;
  const url =
    `${cfg.url}/rest/v1/jobs?id=eq.${encodeURIComponent(jobId)}` +
    `&pro_id=eq.${encodeURIComponent(actor.proId)}&select=id,status`;
  try {
    const res = await fetch(url, {
      method: "GET",
      headers: {
        apikey: actor.headers.apikey,
        Authorization: actor.headers.Authorization,
        Accept: "application/json",
      },
    });
    if (!res.ok) {
      console.warn("Supabase assigned job status fetch failed", res.status, await res.text());
      return null;
    }
    const rows = await res.json();
    if (!Array.isArray(rows) || rows.length === 0 || !rows[0]) return null;
    return rows[0].status || null;
  } catch (e) {
    console.warn("Supabase assigned job status fetch error", e);
    return null;
  }
}

// True when this job may enter diagnosing / in_progress.
// SIM (no backend claim) is not gated here — callers still require local arrival.
// Backend jobs must currently show arrived or a later active status.
async function backendAllowsWorkAfterArrival(job) {
  if (!isBackendClaimedJob(job)) return { ok: true, mode: "sim" };
  const status = await fetchAssignedJobStatus(job.id);
  if (status && WORK_AFTER_ARRIVAL_STATUSES.has(status)) {
    return { ok: true, mode: "backend", status };
  }
  return { ok: false, mode: "backend", status: status || null };
}

// Pro arrival: PATCH status=arrived on an assigned en_route job.
// Success requires a returned row whose status is arrived (same bar as claim).
// A 0-row update re-reads status so a lost response after a successful write still counts.
// 0013 allows en_route → arrived. A blocked write returns ok: false — do not treat it as arrived.
async function patchJobArrivedOnSupabase(job) {
  const cfg = getSupabaseConfig();
  if (!cfg) return { ok: false, reason: "not_configured" };
  if (!looksLikeUuid(job.id) || !job.backendClaimed) return { ok: true, mode: "sim" };
  const actor = await resolveHavenJobWriteAuth(cfg);
  if (!actor.ok) return { ok: false, reason: actor.reason };
  const url =
    `${cfg.url}/rest/v1/jobs?id=eq.${encodeURIComponent(job.id)}` +
    `&pro_id=eq.${encodeURIComponent(actor.proId)}&status=eq.en_route`;
  try {
    const res = await fetch(url, {
      method: "PATCH",
      headers: {
        apikey: actor.headers.apikey,
        Authorization: actor.headers.Authorization,
        "Content-Type": "application/json",
        Accept: "application/json",
        Prefer: "return=representation",
      },
      body: JSON.stringify({ status: "arrived" }),
    });
    if (!res.ok) {
      const text = await res.text().catch(() => "");
      console.warn("Supabase arrived PATCH failed", res.status, text);
      return { ok: false, reason: `update_failed:${res.status}:${text}` };
    }
    let rows = [];
    try {
      rows = await res.json();
    } catch {
      rows = [];
    }
    if (Array.isArray(rows) && rows.some(r => r && r.status === "arrived")) {
      return { ok: true, mode: "update" };
    }
    // Empty representation: either no en_route row matched, or the write was filtered.
    // If the server already shows arrived, the transition landed.
    const current = await fetchAssignedJobStatus(job.id);
    if (current === "arrived") return { ok: true, mode: "already" };
    console.warn("Supabase arrived PATCH returned no arrived row", current);
    return { ok: false, reason: "not_updated" };
  } catch (e) {
    console.warn("Supabase arrived PATCH error", e);
    return { ok: false, reason: "network_error" };
  }
}

// Allowed predecessors for the post-arrival work writes.
// diagnosing only from arrived. in_progress from arrived (fixed service),
// diagnosing, or materials_approved (receipt submitted — SQL 0015).
// en_route is intentionally absent — that hop is refused.
const WORK_STATUS_FROM = {
  diagnosing: ["arrived"],
  in_progress: ["arrived", "diagnosing", "materials_approved"],
};

// Pro work start: PATCH status=diagnosing or status=in_progress on an assigned job.
// Filter is id + pro_id + the job's current allowed status.
// Success requires a returned row whose status is the target (same bar as arrived / claim).
// A 0-row update re-reads status so a lost response after a successful write still counts.
// 0014/0015 allow diagnosing and in_progress, including materials_approved → in_progress.
// materials_approved → diagnosing stays refused. A blocked write returns ok: false —
// do not advance the local status.
// extraFields is optional and only merged for the receipt → in_progress write
// (materials_reimbursed_cents). Diagnosing / Start Job do not pass it.
async function patchJobWorkStatusOnSupabase(job, toStatus, extraFields) {
  const cfg = getSupabaseConfig();
  if (!cfg) return { ok: false, reason: "not_configured" };
  if (!job || !looksLikeUuid(job.id) || !job.backendClaimed) return { ok: true, mode: "sim" };
  const allowedFrom = WORK_STATUS_FROM[toStatus];
  const fromStatus = job.status;
  if (!allowedFrom || !allowedFrom.includes(fromStatus)) {
    return { ok: false, reason: "bad_from_status" };
  }
  const actor = await resolveHavenJobWriteAuth(cfg);
  if (!actor.ok) return { ok: false, reason: actor.reason };
  const url =
    `${cfg.url}/rest/v1/jobs?id=eq.${encodeURIComponent(job.id)}` +
    `&pro_id=eq.${encodeURIComponent(actor.proId)}&status=eq.${fromStatus}`;
  const body = { status: toStatus };
  if (extraFields && typeof extraFields.materials_reimbursed_cents === "number" && Number.isFinite(extraFields.materials_reimbursed_cents) && extraFields.materials_reimbursed_cents >= 0) {
    body.materials_reimbursed_cents = Math.round(extraFields.materials_reimbursed_cents);
  }
  try {
    const res = await fetch(url, {
      method: "PATCH",
      headers: {
        apikey: actor.headers.apikey,
        Authorization: actor.headers.Authorization,
        "Content-Type": "application/json",
        Accept: "application/json",
        Prefer: "return=representation",
      },
      body: JSON.stringify(body),
    });
    if (!res.ok) {
      const text = await res.text().catch(() => "");
      console.warn(`Supabase ${toStatus} PATCH failed`, res.status, text);
      return { ok: false, reason: `update_failed:${res.status}:${text}` };
    }
    let rows = [];
    try {
      rows = await res.json();
    } catch {
      rows = [];
    }
    if (Array.isArray(rows) && rows.some(r => r && String(r.id).toLowerCase() === String(job.id).toLowerCase() && r.status === toStatus)) {
      return { ok: true, mode: "update" };
    }
    // Empty representation: either no matching row, or the write was filtered.
    // If the server already shows the target, the transition landed.
    const current = await fetchAssignedJobStatus(job.id);
    if (current === toStatus) return { ok: true, mode: "already" };
    console.warn(`Supabase ${toStatus} PATCH returned no ${toStatus} row`, current);
    return { ok: false, reason: "not_updated" };
  } catch (e) {
    console.warn(`Supabase ${toStatus} PATCH error`, e);
    return { ok: false, reason: "network_error" };
  }
}

// Awaited complete write for a backend-claimed in_progress job.
// Success requires a returned row whose status is complete (same bar as arrived / work).
// A 0-row update re-reads status so a lost response after a successful write still counts.
// 0012 allows assigned → complete. Decline terminals stay on the best-effort path.
// jobs.completed_at already exists on the shared schema (0001) as the terminal timestamp,
// so this write stamps it. Decline paths do not.
async function patchJobCompleteOnSupabase(job) {
  const cfg = getSupabaseConfig();
  if (!cfg) return { ok: false, reason: "not_configured" };
  if (!job || !looksLikeUuid(job.id) || !job.backendClaimed) return { ok: true, mode: "sim" };
  if (job.status !== "in_progress") return { ok: false, reason: "bad_from_status" };
  const actor = await resolveHavenJobWriteAuth(cfg);
  if (!actor.ok) return { ok: false, reason: actor.reason };
  const url =
    `${cfg.url}/rest/v1/jobs?id=eq.${encodeURIComponent(job.id)}` +
    `&pro_id=eq.${encodeURIComponent(actor.proId)}&status=eq.in_progress`;
  try {
    const res = await fetch(url, {
      method: "PATCH",
      headers: {
        apikey: actor.headers.apikey,
        Authorization: actor.headers.Authorization,
        "Content-Type": "application/json",
        Accept: "application/json",
        Prefer: "return=representation",
      },
      body: JSON.stringify({ status: "complete", completed_at: new Date().toISOString() }),
    });
    if (!res.ok) {
      const text = await res.text().catch(() => "");
      console.warn("Supabase complete PATCH failed", res.status, text);
      return { ok: false, reason: `update_failed:${res.status}:${text}` };
    }
    let rows = [];
    try {
      rows = await res.json();
    } catch {
      rows = [];
    }
    if (Array.isArray(rows) && rows.some(r => r && String(r.id).toLowerCase() === String(job.id).toLowerCase() && r.status === "complete")) {
      return { ok: true, mode: "update" };
    }
    const current = await fetchAssignedJobStatus(job.id);
    if (current === "complete") return { ok: true, mode: "already" };
    console.warn("Supabase complete PATCH returned no complete row", current);
    return { ok: false, reason: "not_updated" };
  } catch (e) {
    console.warn("Supabase complete PATCH error", e);
    return { ok: false, reason: "network_error" };
  }
}

// Write a backend-claimed job's materials request to Supabase (status + estimate/items).
// Slice 5: empty / 0-row representation is not a landed write.
async function bestEffortPatchMaterialsRequested(job, cleanItems, totalCost) {
  try {
    const cfg = getSupabaseConfig();
    if (!cfg) return { ok: false, reason: "not_configured" };
    if (!looksLikeUuid(job.id)) return { ok: false, reason: "not_backend" };
    if (!job.backendClaimed) return { ok: false, reason: "not_backend" };
    const actor = await resolveHavenJobWriteAuth(cfg);
    if (!actor.ok) {
      console.warn("Supabase materials request PATCH skipped", actor.reason);
      return { ok: false, reason: actor.reason };
    }
    const url = `${cfg.url}/rest/v1/jobs?id=eq.${encodeURIComponent(job.id)}&pro_id=eq.${encodeURIComponent(actor.proId)}`;
    const normalizedItems = cleanItems.map(it => ({
      name: String(it.name),
      cost_cents: Math.round(Number(it.cost) * 100),
    }));
    const body = {
      status: "materials_requested",
      materials_items: normalizedItems,
      materials_estimate_cents: Math.round(totalCost * 100),
      materials_requested_at: new Date().toISOString(),
    };
    const res = await fetch(url, {
      method: "PATCH",
      headers: {
        apikey: actor.headers.apikey,
        Authorization: actor.headers.Authorization,
        "Content-Type": "application/json",
        Accept: "application/json",
        Prefer: "return=representation",
      },
      body: JSON.stringify(body),
    });
    if (!res.ok) {
      console.warn("Supabase materials request PATCH failed", res.status, await res.text());
      return { ok: false, reason: "update_failed" };
    }
    let rows = [];
    try { rows = await res.json(); } catch { rows = []; }
    if (Array.isArray(rows) && rows.some(r => r && String(r.id).toLowerCase() === String(job.id).toLowerCase() && r.status === "materials_requested")) {
      return { ok: true };
    }
    console.warn("Supabase materials request PATCH returned no materials_requested row");
    return { ok: false, reason: "not_updated" };
  } catch (e) {
    console.warn("Supabase materials request PATCH error", e);
    return { ok: false, reason: "network_error" };
  }
}

// ── Slice 1: Pro Auth session. Slice 2 sends it on pro job writes. ───────
// A missing session stops claim and later writes. It does not fall back to a demo pro.
// (The old prototype anon-mode localStorage flag decided nothing; removed in A1.)

function loadHavenProWorkspace(userId) {
  if (!userId) return null;
  try {
    const raw = window.localStorage.getItem(HAVEN_PRO_WORKSPACE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    const byUser = parsed && typeof parsed === "object" ? (parsed.byUserId || parsed.data || null) : null;
    if (!byUser || typeof byUser !== "object") return null;
    const row = byUser[userId];
    if (!row || typeof row !== "object") return null;
    return row;
  } catch (e) {
    return null;
  }
}

function saveHavenProWorkspace(userId, snapshot) {
  if (!userId || !snapshot || typeof snapshot !== "object") return false;
  try {
    let root = { __v: 1, byUserId: {} };
    const raw = window.localStorage.getItem(HAVEN_PRO_WORKSPACE_KEY);
    if (raw) {
      try {
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === "object") {
          root = {
            __v: 1,
            byUserId: (parsed.byUserId && typeof parsed.byUserId === "object")
              ? Object.assign({}, parsed.byUserId)
              : {},
          };
        }
      } catch (e) { /* reset */ }
    }
    root.byUserId[userId] = snapshot;
    window.localStorage.setItem(HAVEN_PRO_WORKSPACE_KEY, JSON.stringify(root));
    return true;
  } catch (e) {
    return false;
  }
}

function havenAuthLib() {
  try {
    if (typeof window !== "undefined" && window.supabase && typeof window.supabase.createClient === "function") {
      return window.supabase;
    }
  } catch (e) { /* ignore */ }
  return null;
}

let havenSupabaseClient = null;
let havenSupabaseClientKey = "";
// In-memory copy of the Auth session. Job writes read it (and getSession) in resolveHavenJobWriteAuth.
let havenAccessToken = null;
let havenAuthUser = null;

function rememberHavenSession(session) {
  if (session && session.access_token && session.user) {
    havenAccessToken = session.access_token;
    const meta = session.user.user_metadata || {};
    havenAuthUser = {
      id: session.user.id || null,
      email: session.user.email || "",
      role: meta.role || null,
    };
    return;
  }
  havenAccessToken = null;
  havenAuthUser = null;
}

function getHavenAccessToken() {
  return havenAccessToken;
}

function getHavenAuthUser() {
  return havenAuthUser;
}

function getHavenSupabaseClient() {
  const cfg = getSupabaseConfig();
  if (!cfg) return null;
  const lib = havenAuthLib();
  if (!lib) return null;
  const key = cfg.url + "|" + cfg.anon;
  if (havenSupabaseClient && havenSupabaseClientKey === key) return havenSupabaseClient;
  havenSupabaseClient = lib.createClient(cfg.url, cfg.anon, {
    auth: {
      persistSession: true,
      autoRefreshToken: true,
      detectSessionInUrl: true,
      storage: window.localStorage,
    },
  });
  havenSupabaseClientKey = key;
  return havenSupabaseClient;
}

// True when an Auth error means the service could not be reached (network / gateway),
// not a bad password or similar. supabase-js reports these as AuthRetryableFetchError.
function havenAuthErrorIsNetwork(e) {
  if (!e) return false;
  const name = String(e.name || "");
  if (name === "AuthRetryableFetchError" || name === "TypeError" || name === "AbortError") return true;
  if (e.status === 0) return true;
  return /failed to fetch|networkerror|network request failed|load failed/i.test(String(e.message || ""));
}

// True when Auth says the stored session is not valid (forged, revoked, expired user):
// 401/403 or a missing/invalid-JWT error. Network failures are never "invalid".
function havenAuthErrorIsInvalidSession(e) {
  if (!e || havenAuthErrorIsNetwork(e)) return false;
  const name = String(e.name || "");
  if (name === "AuthSessionMissingError" || name === "AuthInvalidJwtError") return true;
  return e.status === 401 || e.status === 403;
}

// Remove the cached Pro workspace (profile cache) for one user, or all of it when
// the user id is unknown. Used when a stored session fails the server check.
function clearHavenProWorkspace(userId) {
  try {
    if (!userId) {
      window.localStorage.removeItem(HAVEN_PRO_WORKSPACE_KEY);
      return true;
    }
    const raw = window.localStorage.getItem(HAVEN_PRO_WORKSPACE_KEY);
    if (!raw) return true;
    let parsed = null;
    try { parsed = JSON.parse(raw); } catch (e) { parsed = null; }
    const byUser = parsed && typeof parsed === "object" ? (parsed.byUserId || parsed.data || null) : null;
    if (!byUser || typeof byUser !== "object") {
      window.localStorage.removeItem(HAVEN_PRO_WORKSPACE_KEY);
      return true;
    }
    const next = {};
    Object.keys(byUser).forEach(function (k) { if (k !== userId) next[k] = byUser[k]; });
    if (Object.keys(next).length === 0) window.localStorage.removeItem(HAVEN_PRO_WORKSPACE_KEY);
    else window.localStorage.setItem(HAVEN_PRO_WORKSPACE_KEY, JSON.stringify({ __v: 1, byUserId: next }));
    return true;
  } catch (e) {
    return false;
  }
}

// Phase 1B A1: user-facing connection copy (plain language; no technical detail).
const HAVEN_CONNECTING_COPY = "Connecting to Haven…";
const HAVEN_CONNECT_ERROR_TITLE = "Can't connect to Haven";
const HAVEN_CONNECT_ERROR_DETAIL = "We couldn't reach Haven. Check your internet connection, then tap Retry.";

// Phase 1B A1: connect to the Haven backend on boot (and on Retry).
// ok only when the config exists, the Auth client loaded, and Supabase Auth answers.
// Never falls back to a local/demo mode — callers show an error with Retry instead.
const HAVEN_CONNECT_TIMEOUT_MS = 10000;
async function havenConnectBackend() {
  const cfg = getSupabaseConfig();
  if (!cfg) return { ok: false, reason: "not_configured" };
  if (!havenAuthLib()) return { ok: false, reason: "auth_client_unavailable" };
  let client = null;
  try {
    client = getHavenSupabaseClient();
  } catch (e) {
    client = null;
  }
  if (!client || !client.auth) return { ok: false, reason: "auth_client_unavailable" };
  let timer = null;
  try {
    const controller = typeof AbortController === "function" ? new AbortController() : null;
    if (controller && typeof setTimeout === "function") {
      timer = setTimeout(function () { controller.abort(); }, HAVEN_CONNECT_TIMEOUT_MS);
    }
    const res = await fetch(`${cfg.url}/auth/v1/health`, {
      method: "GET",
      headers: { apikey: cfg.anon, Accept: "application/json" },
      signal: controller ? controller.signal : undefined,
    });
    if (!res || !res.ok) {
      return { ok: false, reason: "backend_unavailable", status: res ? res.status : 0 };
    }
    return { ok: true };
  } catch (e) {
    return { ok: false, reason: "network_error" };
  } finally {
    if (timer && typeof clearTimeout === "function") clearTimeout(timer);
  }
}

function havenProAuthRedirectUrl() {
  return HAVEN_PRO_AUTH_REDIRECT_URL;
}

// Signup metadata role "pro" is what the Customer 0016 profile trigger reads.
async function havenAuthSignUp(creds) {
  const client = getHavenSupabaseClient();
  if (!client) return { ok: false, reason: "not_configured" };
  const email = creds && creds.email ? String(creds.email).trim() : "";
  const password = creds && creds.password ? String(creds.password) : "";
  const { data, error } = await client.auth.signUp({
    email: email,
    password: password,
    options: {
      data: { role: "pro" },
      emailRedirectTo: havenProAuthRedirectUrl(),
    },
  });
  if (error) return { ok: false, reason: error.message || "signup_failed", retryable: havenAuthErrorIsNetwork(error) };
  const session = data && data.session ? data.session : null;
  if (session) rememberHavenSession(session);
  return {
    ok: true,
    session: session,
    user: data && data.user ? data.user : null,
    needsEmailConfirm: !session,
  };
}

async function havenAuthSignIn(creds) {
  const client = getHavenSupabaseClient();
  if (!client) return { ok: false, reason: "not_configured" };
  const email = creds && creds.email ? String(creds.email).trim() : "";
  const password = creds && creds.password ? String(creds.password) : "";
  const { data, error } = await client.auth.signInWithPassword({
    email: email,
    password: password,
  });
  if (error) return { ok: false, reason: error.message || "signin_failed", retryable: havenAuthErrorIsNetwork(error) };
  const session = data && data.session ? data.session : null;
  if (!session) return { ok: false, reason: "signin_failed" };
  rememberHavenSession(session);
  return { ok: true, session: session, user: data.user || null };
}

async function havenAuthSignOut() {
  const client = getHavenSupabaseClient();
  if (!client) {
    // Auth client unavailable: drop the in-memory session; there is no local account to keep.
    rememberHavenSession(null);
    return { ok: true, mode: "no_client" };
  }
  const { error } = await client.auth.signOut();
  if (error) return { ok: false, reason: error.message || "signout_failed" };
  rememberHavenSession(null);
  return { ok: true };
}

// Restore the stored session and CONFIRM it with the server (auth.getUser) before
// anything trusts it. Mirrors Customer #43 auth_session.js havenConnectBackend.
// - No stored session: { ok: true, session: null }.
// - getUser ok: { ok: true, session } with the server's user.
// - getUser 401/403 / invalid: local sign-out (session + cached profile cleared),
//   { ok: true, session: null, invalidated: true } → signed-out gate.
// - Network failure / getUser unavailable: { ok: false, retryable: true } → error + Retry.
async function havenAuthRestoreSession() {
  const client = getHavenSupabaseClient();
  if (!client) return { ok: false, reason: "not_configured" };
  let got;
  try {
    got = await client.auth.getSession();
  } catch (e) {
    rememberHavenSession(null);
    return { ok: false, reason: (e && e.message) || "session_failed", retryable: true };
  }
  const data = got && got.data;
  const error = got && got.error;
  if (error) {
    rememberHavenSession(null);
    return { ok: false, reason: error.message || "session_failed", retryable: havenAuthErrorIsNetwork(error) };
  }
  const session = data && data.session ? data.session : null;
  if (!session) {
    rememberHavenSession(null);
    return { ok: true, session: null };
  }
  // Nothing trusts the stored session until the server confirms it.
  rememberHavenSession(null);
  if (typeof client.auth.getUser !== "function") {
    return { ok: false, reason: "user_check_unavailable", retryable: true };
  }
  let checked;
  try {
    checked = await client.auth.getUser();
  } catch (e) {
    if (!havenAuthErrorIsInvalidSession(e)) {
      return { ok: false, reason: "user_check_failed", retryable: true };
    }
    checked = { data: { user: null }, error: e };
  }
  const userErr = checked && checked.error;
  const user = checked && checked.data && checked.data.user ? checked.data.user : null;
  const storedId = session.user && typeof session.user.id === "string" ? session.user.id : "";
  const userOk = !!(user && typeof user.id === "string" && user.id && (!storedId || user.id === storedId));
  if (userErr || !userOk) {
    if (userErr && !havenAuthErrorIsInvalidSession(userErr)) {
      return { ok: false, reason: "user_check_failed", retryable: true };
    }
    // Forged / revoked / mismatched session: sign out locally and clear the cached profile.
    try { await client.auth.signOut({ scope: "local" }); } catch (e) { /* ignore */ }
    clearHavenProWorkspace(storedId || (user && user.id) || "");
    rememberHavenSession(null);
    return { ok: true, session: null, invalidated: true };
  }
  const confirmed = Object.assign({}, session, { user: user });
  rememberHavenSession(confirmed);
  return { ok: true, session: confirmed };
}


function havenSnapshotHasSavedProfile(snapshot) {
  if (!snapshot || typeof snapshot !== "object") return false;
  if (snapshot.firstName && String(snapshot.firstName).trim()) return true;
  if (snapshot.lastName && String(snapshot.lastName).trim()) return true;
  if (snapshot.homeCity && String(snapshot.homeCity).trim()) return true;
  if (Array.isArray(snapshot.workCategories) && snapshot.workCategories.length > 0) return true;
  const idv = snapshot.identityVerification;
  if (idv && typeof idv === "object" && idv.status && idv.status !== "not_started") return true;
  const bg = snapshot.backgroundCheck;
  if (bg && typeof bg === "object" && bg.status && bg.status !== "not_started") return true;
  return false;
}

function havenProfileRowSaved(row) {
  if (!row || typeof row !== "object") return false;
  if (row.first_name && String(row.first_name).trim()) return true;
  if (row.last_name && String(row.last_name).trim()) return true;
  if (row.home_city && String(row.home_city).trim()) return true;
  if (Array.isArray(row.work_categories) && row.work_categories.length > 0) return true;
  const ws = row.pro_workspace;
  if (ws && typeof ws === "object" && havenSnapshotHasSavedProfile(ws)) return true;
  return false;
}

function havenSnapshotFromProfileRow(row) {
  const ws = row && row.pro_workspace && typeof row.pro_workspace === "object" ? Object.assign({}, row.pro_workspace) : {};
  if (row.first_name != null) ws.firstName = String(row.first_name);
  if (row.last_name != null) ws.lastName = String(row.last_name);
  if (row.home_city != null) ws.homeCity = String(row.home_city);
  if (Array.isArray(row.work_categories)) ws.workCategories = row.work_categories.slice();
  if (!ws.workCategories) ws.workCategories = [];
  // Columns are the authority. A null column must not be overwritten by a cached point.
  if (Object.prototype.hasOwnProperty.call(row, "operating_lat")) {
    ws.operatingLat = row.operating_lat == null || row.operating_lat === "" ? null : Number(row.operating_lat);
    ws.operatingLng = row.operating_lng == null || row.operating_lng === "" ? null : Number(row.operating_lng);
  }
  return ws;
}

function havenOperatingNumbers(snapshot) {
  const lat = snapshot && snapshot.operatingLat != null ? Number(snapshot.operatingLat) : NaN;
  const lng = snapshot && snapshot.operatingLng != null ? Number(snapshot.operatingLng) : NaN;
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return { lat: null, lng: null };
  return { lat: lat, lng: lng };
}

// Phase 1B profile fix: resolve the operating city to a point. Returns
// { ok: true, lat, lng } or { ok: false }. A failed lookup (Mapbox 403, no
// result, network) is never turned into null coordinates for a save; the
// caller keeps the previous city and point instead. The last good point is
// reused for the same city so a repeat save does not call Mapbox again.
// skipKnownFailure: background callers (load backfill) do not retry a city
// that already failed in this tab; an explicit user edit always retries.
async function havenResolveOperatingCity(city, opts) {
  const c = city ? String(city).trim() : "";
  if (!c) return { ok: false };
  const o = opts || {};
  const hintLat = o.hint && o.hint.lat != null ? Number(o.hint.lat) : NaN;
  const hintLng = o.hint && o.hint.lng != null ? Number(o.hint.lng) : NaN;
  if (Number.isFinite(hintLat) && Number.isFinite(hintLng)) {
    havenOperatingFix = { city: c, lat: hintLat, lng: hintLng, failed: "" };
    return { ok: true, lat: hintLat, lng: hintLng };
  }
  if (havenOperatingFix.city === c && havenOperatingFix.lat != null && havenOperatingFix.lng != null) {
    return { ok: true, lat: havenOperatingFix.lat, lng: havenOperatingFix.lng };
  }
  if (o.skipKnownFailure && havenOperatingFix.failed === c) return { ok: false };
  let point = null;
  if (typeof havenGeocodeAddress === "function") {
    try {
      if (havenOperatingInflight && havenOperatingInflightCity === c) {
        point = await havenOperatingInflight;
      } else {
        havenOperatingInflightCity = c;
        havenOperatingInflight = havenGeocodeAddress(c);
        point = await havenOperatingInflight;
      }
    } catch (e) {
      point = null;
    } finally {
      if (havenOperatingInflightCity === c) havenOperatingInflight = null;
    }
  }
  const lat = point && point.lat != null ? Number(point.lat) : NaN;
  const lng = point && point.lng != null ? Number(point.lng) : NaN;
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) {
    havenOperatingFix = Object.assign({}, havenOperatingFix, { failed: c });
    return { ok: false };
  }
  havenOperatingFix = { city: c, lat: lat, lng: lng, failed: "" };
  return { ok: true, lat: lat, lng: lng };
}

// True when this city can be saved: it resolves to a point, or this schema
// does not store a city (legacy). Used to check a city before it is accepted.
async function havenCheckOperatingCity(city) {
  if (havenProProfileSchema === "legacy") return true;
  const res = await havenResolveOperatingCity(city);
  return !!(res && res.ok);
}

// Phase 1B profile fix: the PATCH body holds only the changed fields.
// `changes` is a partial workspace (only keys the user edited). Columns are
// written only for keys present in `changes`. pro_workspace is the server's
// current workspace (`baseWorkspace`) with the changed keys merged on top, so
// server keys this save did not touch are kept. Never a full local replace.
function havenProProfileWriteBody(changes, mode, baseWorkspace) {
  const c = changes && typeof changes === "object" ? changes : {};
  const base = baseWorkspace && typeof baseWorkspace === "object" && !Array.isArray(baseWorkspace) ? baseWorkspace : {};
  const has = function (k) { return Object.prototype.hasOwnProperty.call(c, k); };
  const text = function (v) { return v == null ? "" : String(v).trim(); };
  const body = {};
  const nameChanged = has("firstName") || has("lastName");
  const first = has("firstName") ? text(c.firstName) : text(base.firstName);
  const last = has("lastName") ? text(c.lastName) : text(base.lastName);
  if (nameChanged) body.display_name = [first, last].filter(Boolean).join(" ") || null;
  if (has("accountEmail") && text(c.accountEmail)) body.email = text(c.accountEmail);
  if (mode === "legacy") return body;
  if (has("firstName")) body.first_name = first || null;
  if (has("lastName")) body.last_name = last || null;
  if (has("homeCity")) body.home_city = text(c.homeCity) || null;
  if (has("workCategories")) body.work_categories = Array.isArray(c.workCategories) ? c.workCategories.slice() : [];
  if (mode === "located" && has("operatingLat") && has("operatingLng")) {
    const nums = havenOperatingNumbers(c);
    body.operating_lat = nums.lat;
    body.operating_lng = nums.lng;
  }
  if (Object.keys(c).length) body.pro_workspace = Object.assign({}, base, c);
  return body;
}

// Read the signed-in Pro's own profiles row. Does not create a row.
// Missing 0021 columns fall back to display_name/email (0016).
async function fetchHavenProProfile(userId) {
  if (!userId) return { ok: false, reason: "no_user" };
  const locatedSelect = "id,role,display_name,email,first_name,last_name,home_city,work_categories,pro_workspace,operating_lat,operating_lng";
  const fullSelect = "id,role,display_name,email,first_name,last_name,home_city,work_categories,pro_workspace";
  const legacySelect = "id,role,display_name,email";
  const select = havenProProfileSchema === "legacy"
    ? legacySelect
    : havenProProfileSchema === "full"
      ? fullSelect
      : locatedSelect;
  const cfg = getSupabaseConfig();
  if (!cfg) return { ok: false, reason: "not_configured" };
  const actor = await resolveHavenJobWriteAuth(cfg);
  if (!actor.ok) return { ok: false, reason: actor.reason };
  if (actor.proId !== userId) return { ok: false, reason: "session_identity_missing" };
  const headers = {
    apikey: actor.headers.apikey,
    Authorization: actor.headers.Authorization,
    Accept: "application/json",
  };
  async function getSelect(sel) {
    const url = `${cfg.url}/rest/v1/profiles?id=eq.${encodeURIComponent(userId)}&select=${sel}`;
    const res = await fetch(url, { method: "GET", headers: headers });
    const text = await res.text();
    let body = null;
    try { body = text ? JSON.parse(text) : null; } catch (e) { body = null; }
    return { ok: res.ok, status: res.status, body: body, text: text };
  }
  let got;
  try {
    got = await getSelect(select);
  } catch (e) {
    return { ok: false, reason: "network_error" };
  }
  if (!got.ok && havenProProfileSchema !== "legacy" && havenProProfileSchema !== "full" && (got.status === 400 || got.status === 406)) {
    havenProProfileSchema = "full";
    try { got = await getSelect(fullSelect); } catch (e) { return { ok: false, reason: "network_error" }; }
  }
  if (!got.ok && havenProProfileSchema !== "legacy" && (got.status === 400 || got.status === 406)) {
    havenProProfileSchema = "legacy";
    try { got = await getSelect(legacySelect); } catch (e) { return { ok: false, reason: "network_error" }; }
  }
  if (!got.ok) return { ok: false, reason: "read_failed", status: got.status };
  const rows = Array.isArray(got.body) ? got.body : [];
  if (!rows.length) return { ok: true, mode: havenProProfileSchema === "legacy" ? "legacy" : "full", rowExists: false, saved: false, snapshot: null, nameOnly: null, writable: false };
  const row = rows[0];
  if (Object.prototype.hasOwnProperty.call(row, "operating_lat")) {
    havenProProfileSchema = "located";
  } else if (havenProProfileSchema !== "legacy" && Object.prototype.hasOwnProperty.call(row, "pro_workspace")) {
    havenProProfileSchema = "full";
  }
  const mode = havenProProfileSchema === "legacy" ? "legacy" : "full";
  const saved = mode === "full" && havenProfileRowSaved(row);
  return {
    ok: true,
    mode: mode,
    rowExists: true,
    saved: saved,
    snapshot: saved ? havenSnapshotFromProfileRow(row) : null,
    nameOnly: row.display_name ? String(row.display_name) : null,
    writable: true,
  };
}

// Update the signed-in Pro's own profiles row. No insert. No other users.
// Phase 1B A2: founder-set QA tester flag (profiles.is_qa_tester, Customer
// migration 0024). True only when the RPC returns the JSON boolean true for
// the signed-in session. Signed out, error, missing RPC, or any other answer
// is false. Never reads localStorage or the email.
async function fetchHavenIsQaTester() {
  const cfg = getSupabaseConfig();
  if (!cfg) return false;
  let actor;
  try {
    actor = await resolveHavenJobWriteAuth(cfg);
  } catch (e) {
    return false;
  }
  if (!actor || !actor.ok || actor.mode !== "session" || !actor.headers) return false;
  try {
    const res = await fetch(`${cfg.url}/rest/v1/rpc/is_qa_tester`, {
      method: "POST",
      headers: {
        apikey: actor.headers.apikey,
        Authorization: actor.headers.Authorization,
        Accept: "application/json",
        "Content-Type": "application/json",
      },
      body: "{}",
    });
    if (!res || !res.ok) return false;
    let body = null;
    try { body = await res.json(); } catch (e) { body = null; }
    return body === true;
  } catch (e) {
    return false;
  }
}

// Phase 1B A2: true only for the 0024 profiles_guard_qa_fields rejection
// (PostgREST 403, errcode 42501, message "QA tester only: ..."). A plain
// permission error (also 42501) or any other failure is not a guard rejection.
function havenIsQaGuardRejection(status, body) {
  if (status !== 403 || !body || typeof body !== "object") return false;
  if (String(body.code || "") !== "42501") return false;
  return /^QA tester only\b/.test(String(body.message || ""));
}

// Phase 1B A2: the server's pro_workspace for the signed-in Pro's own row,
// used only to recover from a guard rejection. { ok, workspace } where
// workspace is {} when the row has none.
async function fetchHavenProServerWorkspace(userId) {
  if (!userId) return { ok: false, reason: "no_user" };
  const cfg = getSupabaseConfig();
  if (!cfg) return { ok: false, reason: "not_configured" };
  const actor = await resolveHavenJobWriteAuth(cfg);
  if (!actor.ok || actor.proId !== userId) return { ok: false, reason: "no_session" };
  try {
    const url = `${cfg.url}/rest/v1/profiles?id=eq.${encodeURIComponent(userId)}&select=id,pro_workspace`;
    const res = await fetch(url, {
      method: "GET",
      headers: { apikey: actor.headers.apikey, Authorization: actor.headers.Authorization, Accept: "application/json" },
    });
    if (!res.ok) return { ok: false, reason: "read_failed", status: res.status };
    const text = await res.text();
    let rows = null;
    try { rows = text ? JSON.parse(text) : null; } catch (e) { rows = null; }
    if (!Array.isArray(rows) || !rows.length) return { ok: false, reason: "row_missing" };
    const ws = rows[0] && rows[0].pro_workspace && typeof rows[0].pro_workspace === "object" && !Array.isArray(rows[0].pro_workspace)
      ? rows[0].pro_workspace
      : {};
    return { ok: true, workspace: ws };
  } catch (e) {
    return { ok: false, reason: "network_error" };
  }
}

// Phase 1B profile fix: the server's current pro_workspace, read right before
// a save so the merge keeps every key this save does not change.
async function havenReadProWorkspaceForWrite(cfg, headers, userId) {
  try {
    const url = `${cfg.url}/rest/v1/profiles?id=eq.${encodeURIComponent(userId)}&select=pro_workspace`;
    const res = await fetch(url, { method: "GET", headers: { apikey: headers.apikey, Authorization: headers.Authorization, Accept: "application/json" } });
    if (!res || !res.ok) return { ok: false, reason: "read_failed", status: res && res.status };
    const text = await res.text();
    let rows = null;
    try { rows = text ? JSON.parse(text) : null; } catch (e) { rows = null; }
    if (!Array.isArray(rows) || !rows.length) return { ok: false, reason: "row_missing" };
    const ws = rows[0] && rows[0].pro_workspace && typeof rows[0].pro_workspace === "object" && !Array.isArray(rows[0].pro_workspace)
      ? rows[0].pro_workspace
      : {};
    return { ok: true, workspace: ws };
  } catch (e) {
    return { ok: false, reason: "network_error" };
  }
}

// Update the signed-in Pro's own profiles row with only the changed fields.
// `changes` is a partial workspace. Coordinates are never taken from local
// state: they are written only together with a city that resolved to a point.
// A city that does not resolve is not saved (the server keeps the previous
// city and point) and the result says geocodeFailed.
// opts.serverWorkspace: a workspace just read from the server (guard retry),
//   used as the merge base instead of reading again.
async function saveHavenProProfile(userId, changes, opts) {
  if (!userId || !changes || typeof changes !== "object") return { ok: false, reason: "no_user" };
  const o = opts || {};
  const cfg = getSupabaseConfig();
  if (!cfg) return { ok: false, reason: "not_configured" };
  const actor = await resolveHavenJobWriteAuth(cfg);
  if (!actor.ok || actor.proId !== userId) return { ok: false, reason: "no_session" };
  const headers = {
    apikey: actor.headers.apikey,
    Authorization: actor.headers.Authorization,
    Accept: "application/json",
    "Content-Type": "application/json",
    Prefer: "return=representation",
  };
  let used = havenProProfileSchema === "legacy" ? "legacy" : havenProProfileSchema === "full" ? "full" : "located";
  let baseWs = null;
  if (used !== "legacy") {
    if (o.serverWorkspace && typeof o.serverWorkspace === "object" && !Array.isArray(o.serverWorkspace)) {
      baseWs = o.serverWorkspace;
    } else {
      const read = await havenReadProWorkspaceForWrite(cfg, headers, userId);
      // Without the server's current workspace a merge could drop keys: do not write.
      if (!read.ok) return { ok: false, reason: read.reason || "read_failed", readFailed: true };
      baseWs = read.workspace;
    }
  }
  const hint = { lat: changes.operatingLat, lng: changes.operatingLng };
  const toWrite = Object.assign({}, changes);
  delete toWrite.operatingLat;
  delete toWrite.operatingLng;
  let geocodeFailed = false;
  if (used !== "legacy" && Object.prototype.hasOwnProperty.call(toWrite, "homeCity")) {
    const city = toWrite.homeCity == null ? "" : String(toWrite.homeCity).trim();
    if (!city) {
      // The user cleared the city: no point goes with no city.
      toWrite.operatingLat = null;
      toWrite.operatingLng = null;
    } else {
      const fix = await havenResolveOperatingCity(city, { hint: hint });
      if (fix && fix.ok) {
        toWrite.operatingLat = fix.lat;
        toWrite.operatingLng = fix.lng;
      } else {
        geocodeFailed = true;
        delete toWrite.homeCity;
      }
    }
  }
  if (!Object.keys(toWrite).length) {
    return geocodeFailed
      ? { ok: false, reason: "geocode_failed", geocodeFailed: true, written: {} }
      : { ok: true, reason: "no_changes", written: {} };
  }
  async function patch(mode) {
    const url = `${cfg.url}/rest/v1/profiles?id=eq.${encodeURIComponent(userId)}`;
    const body = havenProProfileWriteBody(toWrite, mode, baseWs);
    if (!Object.keys(body).length) return { ok: true, status: 204, body: [], empty: true };
    const res = await fetch(url, {
      method: "PATCH",
      headers: headers,
      body: JSON.stringify(body),
    });
    const text = await res.text();
    let parsed = null;
    try { parsed = text ? JSON.parse(text) : null; } catch (e) { parsed = null; }
    return { ok: res.ok, status: res.status, body: parsed };
  }
  try {
    let got = await patch(used);
    if (!got.ok && used === "located" && (got.status === 400 || got.status === 406)) {
      havenProProfileSchema = "full";
      used = "full";
      got = await patch("full");
    }
    if (!got.ok && used === "full" && (got.status === 400 || got.status === 406)) {
      havenProProfileSchema = "legacy";
      used = "legacy";
      got = await patch("legacy");
    }
    if (!got.ok) {
      // Phase 1B A2: the 0024 profiles guard rejected a QA-only provider
      // result (stale cache). The caller may refetch and retry once.
      if (havenIsQaGuardRejection(got.status, got.body)) {
        return { ok: false, reason: "guard_rejected", guard: true, status: got.status, geocodeFailed: geocodeFailed };
      }
      return { ok: false, reason: "write_failed", status: got.status, geocodeFailed: geocodeFailed };
    }
    if (got.empty) return { ok: true, mode: used, written: {}, geocodeFailed: geocodeFailed };
    if (used === "located") havenProProfileSchema = "located";
    else if (used === "full") havenProProfileSchema = "full";
    const rows = Array.isArray(got.body) ? got.body : [];
    if (!rows.length) return { ok: false, reason: "row_missing", geocodeFailed: geocodeFailed };
    const modeOut = havenProProfileSchema === "legacy" ? "legacy" : havenProProfileSchema === "located" ? "located" : "full";
    return { ok: true, mode: modeOut, written: toWrite, geocodeFailed: geocodeFailed };
  } catch (e) {
    return { ok: false, reason: "network_error", geocodeFailed: geocodeFailed };
  }
}

// Phase 1B profile fix: a saved server row with a city but no point gets the
// point filled in on load. Only operating_lat/operating_lng are written, and
// only while the server row still has that same city and no point, so this
// can never replace a point (or a city) saved elsewhere. A failed lookup
// writes nothing. Located schema only.
async function havenBackfillOperatingCoordinates(userId, city) {
  const c = city ? String(city).trim() : "";
  if (!userId || !c || havenProProfileSchema !== "located") return { ok: false, reason: "skipped" };
  const cfg = getSupabaseConfig();
  if (!cfg) return { ok: false, reason: "not_configured" };
  const actor = await resolveHavenJobWriteAuth(cfg);
  if (!actor.ok || actor.proId !== userId) return { ok: false, reason: "no_session" };
  const fix = await havenResolveOperatingCity(c, { skipKnownFailure: true });
  if (!fix || !fix.ok) return { ok: false, reason: "geocode_failed" };
  try {
    const url = `${cfg.url}/rest/v1/profiles?id=eq.${encodeURIComponent(userId)}&home_city=eq.${encodeURIComponent(c)}&operating_lat=is.null`;
    const res = await fetch(url, {
      method: "PATCH",
      headers: {
        apikey: actor.headers.apikey,
        Authorization: actor.headers.Authorization,
        Accept: "application/json",
        "Content-Type": "application/json",
        Prefer: "return=representation",
      },
      body: JSON.stringify({ operating_lat: fix.lat, operating_lng: fix.lng }),
    });
    if (!res || !res.ok) return { ok: false, reason: "write_failed", status: res && res.status };
    const text = await res.text();
    let rows = null;
    try { rows = text ? JSON.parse(text) : null; } catch (e) { rows = null; }
    if (!Array.isArray(rows) || !rows.length) return { ok: false, reason: "not_applied" };
    return { ok: true, lat: fix.lat, lng: fix.lng };
  } catch (e) {
    return { ok: false, reason: "network_error" };
  }
}

function subscribeHavenAuth(onChange) {
  const client = getHavenSupabaseClient();
  if (!client) return function () {};
  const { data } = client.auth.onAuthStateChange(function (event, session) {
    rememberHavenSession(session);
    if (typeof onChange === "function") onChange(session || null, event);
  });
  const sub = data && data.subscription;
  return function () {
    try {
      if (sub && typeof sub.unsubscribe === "function") sub.unsubscribe();
    } catch (e) { /* ignore */ }
  };
}

