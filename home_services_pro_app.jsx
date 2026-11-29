import React, { useState, useEffect, useRef } from "react";

const AVATAR_OPTIONS = ["👷", "👷‍♀️", "🧑‍🔧", "👨‍🔧", "👩‍🔧"];
const RADIUS_OPTIONS = [5, 10, 15, 25, 50];

 
function formatShortDate(ts) {
  return new Date(ts).toLocaleDateString(undefined, { month: "short", day: "numeric" });
}
 

/* ── Centralized job-age formatter — informational only, never used to
   rank or highlight a job ── */
function formatJobAge(postedAt, now) {
  const diffMs = Math.max(0, now - postedAt);
  const min = Math.floor(diffMs / 60000);
  if (min < 1) return "Posted just now";
  if (min < 60) return `Posted ${min} min ago`;
  const hr = Math.floor(min / 60);
  if (hr < 24) return `Posted ${hr} hr ago`;
  if (hr < 48) return "Posted yesterday";
  return `Posted ${Math.floor(hr / 24)} days ago`;
}

 

// Opening splash: the HTML shell draws it and defines window.havenHideSplash
// (named differently here so this global function never replaces it).
function hideOpeningSplash() {
  try { if (typeof window !== "undefined" && typeof window.havenHideSplash === "function") window.havenHideSplash(); } catch (_) {}
}
class ErrorBoundary extends React.Component {
  constructor(props) {
    super(props);
    this.state = { hasError: false };
  }
  static getDerivedStateFromError() {
    return { hasError: true };
  }
  componentDidCatch(error, info) {
    console.error("Haven Pro render error:", error, info);
    hideOpeningSplash();
  }
  render() {
    if (this.state.hasError) {
      return (
        <div style={{ minHeight: "100vh", display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", gap: 10, fontFamily: FONT, background: LIGHT.bg, padding: 24, textAlign: "center" }}>
          <div style={{ fontSize: 32 }}>⚠️</div>
          <div style={{ fontSize: 16, fontWeight: 800, color: LIGHT.tx }}>Something went wrong</div>
          <div style={{ fontSize: 13, color: LIGHT.ts, maxWidth: 280, lineHeight: 1.5 }}>Haven Pro hit an unexpected error. Reloading usually fixes it.</div>
        </div>
      );
    }
    return this.props.children;
  }
}

/* ══════════════════════════════════════════════════════════════════════
   APP
   ══════════════════════════════════════════════════════════════════════ */

// Phase 1B A2: provider-result defaults. Used for initial state, sign-out,
// and filling guarded sections a server row does not have.
function havenDefaultIdentityVerification() {
  return { provider: "persona", providerVerificationId: null, status: "not_started", verifiedAt: null, failureReasonCode: null, recheckAt: null };
}
function havenDefaultBackgroundCheck() {
  return { provider: "checkr", providerReportId: null, status: "not_started", clearedAt: null };
}
function havenDefaultPayoutAccount() {
  return { provider: "stripe", providerAccountId: null, payoutsEnabled: false, requirementsDue: [], status: "not_started", last4: null };
}
function havenDefaultTaxProfile() {
  return { provider: "stripe_connect", status: "not_started", providerReference: null, taxFormAvailability: "Future 1099/tax-document flow, subject to legal and tax review" };
}
// The four guarded sections exactly as the server holds them; anything the
// row lacks is the default (not_started / payouts off).
function havenGuardedSectionsFromServer(ws) {
  const src = ws && typeof ws === "object" ? ws : {};
  function section(key, makeDefault) {
    const v = src[key];
    const out = Object.assign(makeDefault(), v && typeof v === "object" && !Array.isArray(v) ? v : {});
    if (typeof out.status !== "string" || !out.status.trim()) out.status = "not_started";
    return out;
  }
  const payout = section("payoutAccount", havenDefaultPayoutAccount);
  payout.payoutsEnabled = payout.payoutsEnabled === true;
  return {
    identityVerification: section("identityVerification", havenDefaultIdentityVerification),
    backgroundCheck: section("backgroundCheck", havenDefaultBackgroundCheck),
    payoutAccount: payout,
    taxProfile: section("taxProfile", havenDefaultTaxProfile),
  };
}
function havenGuardedSignature(snapshot) {
  const g = havenGuardedSectionsFromServer(snapshot);
  return JSON.stringify([g.identityVerification.status, g.backgroundCheck.status, g.payoutAccount.status, g.payoutAccount.payoutsEnabled, g.taxProfile.status]);
}

// Phase 1B profile fix: shown when a city does not resolve to a point. The
// city is not saved; the previous city and point stay in the app and on the server.
const HAVEN_GEOCODE_FAILED_COPY = "We couldn't find that location. Check the city and try again.";
// The profile fields that changed between `base` (what the server holds, as
// last loaded or saved) and `next` (current local state). Only these are
// written. Coordinates are never diffed: they are derived from the city and
// only saved together with a city that resolved. A name change sends both
// name parts so display_name stays whole.
// Phase 1B follow-up: the pre-save read of the server profile failed, so
// nothing was saved. Shown with a Retry button; the form keeps the edits.
const HAVEN_PROFILE_READ_FAILED_COPY = "We couldn't reach Haven to save your profile. Your changes are still here. Check your connection and tap Retry.";
// Any other failed explicit save (also shown with Retry).
const HAVEN_PROFILE_SAVE_FAILED_COPY = "Your profile wasn't saved. Your changes are still here. Tap Retry to try again.";
function havenProfileChanges(base, next, opts) {
  const out = {};
  if (!next || typeof next !== "object") return out;
  const b = base && typeof base === "object" ? base : {};
  Object.keys(next).forEach(function (k) {
    if (k === "operatingLat" || k === "operatingLng") return;
    if (JSON.stringify(next[k]) !== JSON.stringify(b[k])) out[k] = next[k];
  });
  if (Object.prototype.hasOwnProperty.call(out, "firstName") || Object.prototype.hasOwnProperty.call(out, "lastName")) {
    out.firstName = next.firstName;
    out.lastName = next.lastName;
  }
  // Create Your Profile binds the city field to state on every keystroke.
  // The city is saved when the step is left (checked by Continue), not while typing.
  if (!(opts && opts.includeCity) && next.onboardingStep === "createProfile" && next.onboardingStatus !== "completed") delete out.homeCity;
  return out;
}
// HB-13: identity / background-check / payout / tax providers aren't connected yet.
const HAVEN_PROVIDER_CHECKS_CONNECTED = false;

export default function HavenProApp() {
  const [tab, setTab] = useState("home");
  const [theme, setTheme] = useState("light");
  const [notifPrefs, setNotifPrefs] = useState({ newJobs: true, emergency: true, materials: true, earnings: true });
  const [openFaq, setOpenFaq] = useState(null);
  const [online, setOnline] = useState(true);
  // Starts empty: the board shows only real posted jobs from the backend.
  const [availableJobs, setAvailableJobs] = useState([]);
  const [activeJobs, setActiveJobs] = useState([]); // jobs a pro has accepted, mid-lifecycle
  const [completedJobsHistory, setCompletedJobsHistory] = useState([]);
  const [toast, setToast] = useState(null);
  const [now, setNow] = useState(Date.now());
  const [clockTick, setClockTick] = useState(Date.now()); // 1s cadence, only runs while a job is in_progress
  const [proLiveLocation, setProLiveLocation] = useState(null); // {lat,lng} from the browser, or null if unavailable/denied

  // Permanent profile preferences — the eligibility pool. Starts blank
  // (true first-launch state); onboarding or the saved profile populates it.
  const [workCategories, setWorkCategories] = useState(new Set());
  const [travelRadius, setTravelRadius] = useState(15);
  const [homeCity, setHomeCity] = useState("");
  const [operatingLat, setOperatingLat] = useState(null);
  const [operatingLng, setOperatingLng] = useState(null);
  const [firstName, setFirstName] = useState("");
  const [lastName, setLastName] = useState("");
  const [about, setAbout] = useState("");
  const [avatarEmoji, setAvatarEmoji] = useState("🧑‍🔧");
  const [avatarPhoto, setAvatarPhoto] = useState(null); // data URL from a real uploaded file, takes precedence over avatarEmoji when set

  // Temporary Home browsing filter — separate from workCategories.
  // Trade Board groups by category natively, so the only cross-cutting
  // filter left is Emergency (it cuts across every category's section).
  const [emergencyOnly, setEmergencyOnly] = useState(false);
  const [collapsedSections, setCollapsedSections] = useState(new Set()); // category names currently collapsed
  const [sectionOrder, setSectionOrder] = useState(CATEGORIES.map(c => c.name)); // pro-customizable via tap-and-hold
  const [draggingSection, setDraggingSection] = useState(null);

  // Earnings sub-navigation + ledger filter
  // Earnings sub-navigation — a real stack so Main → Monthly → Calendar →
  // Day → Statement can all go back one level at a time (button or swipe).
  const [earningsStack, setEarningsStack] = useState([{ view: "main" }]);
  const [myJobsStack, setMyJobsStack] = useState([{ view: "list" }]);
  const [messagesStack, setMessagesStack] = useState([{ view: "list" }]);
  const [jobMessages, setJobMessages] = useState({}); // { [jobId]: [{from:'pro'|'customer', text, at}] }
  const [messageDraftText, setMessageDraftText] = useState("");
  const [supportMessages, setSupportMessages] = useState([
    { from: "support", text: "Hi! I'm here to help with anything Haven Pro related. What's up?", at: Date.now() },
  ]);
  const [supportInput, setSupportInput] = useState("");
  const [materialsDraft, setMaterialsDraft] = useState(null); // { jobId, items:[{name,cost}] } while filling out a request
  const [receiptDraft, setReceiptDraft] = useState(null); // { jobId, cost, photo } while submitting a post-purchase receipt
  const [earningsPeriod, setEarningsPeriod] = useState("week"); // week | month | year — picked with the toggle under the chart
  // Which week/month/year the chart shows: null = the current one (follows
  // the clock), otherwise any timestamp inside the period being viewed.
  // Swiping the chart moves it one period at a time.
  const [earningsAnchor, setEarningsAnchor] = useState(null);
  const [selectedBucket, setSelectedBucket] = useState(null); // { start, end, fullLabel } — inline swap on the main screen's chart, any period
  const [ledgerCategoryFilter, setLedgerCategoryFilter] = useState("all");
  const [ledgerFilterOpen, setLedgerFilterOpen] = useState(false);
  const [acceptingJobId, setAcceptingJobId] = useState(null);
  const [arrivingJobId, setArrivingJobId] = useState(null);
  const [advancingJobId, setAdvancingJobId] = useState(null);

  // Active-job rehydrate effect is declared after authSession so a refresh
  // can re-run once the restored session is known (see below).


  // Poll backend for status changes on active, backend-claimed jobs (e.g., materials approve/decline)
  useEffect(() => {
    const cfg = getSupabaseConfig();
    if (!cfg) return;
    // Poll while a backend-claimed job is waiting on, or can be ended by, the customer.
    // PRO-P29 (contract FE-01, planned 0029): diagnosing is included so the Pro sees a
    // customer ending the job at inspection_completed from diagnosing.
    const jobsToPoll = activeJobs.filter(j =>
      j.backendClaimed && looksLikeUuid(j.id) && (j.status === "diagnosing" || j.status === "materials_requested" || j.status === "materials_approved")
    );
    if (jobsToPoll.length === 0) return;
    let cancelled = false;
    const pollOne = async (job) => {
      try {
        const actor = await resolveHavenJobWriteAuth(cfg);
        if (!actor.ok) return;
        const url = `${cfg.url}/rest/v1/jobs?id=eq.${encodeURIComponent(job.id)}&pro_id=eq.${encodeURIComponent(actor.proId)}&select=id,status,inspection_fee_cents,convenience_fee_cents,materials_reimbursed_cents`;
        const res = await fetch(url, {
          method: "GET",
          headers: {
            apikey: actor.headers.apikey,
            Authorization: actor.headers.Authorization,
            "Accept": "application/json",
            "Prefer": "count=exact",
          },
        });
        if (!res.ok) {
          // Soft failure — keep local UI state; customer UI continues independently.
          return;
        }
        const rows = await res.json();
        if (!Array.isArray(rows) || rows.length === 0) return;
        const row = rows[0];
        if (cancelled) return;
        const currentJob = activeJobsRef.current.find(j => j.id === job.id);
        if (!currentJob) return;
        const backendStatus = row.status;
        if (backendStatus === "materials_approved" && currentJob.status === "materials_requested") {
          updateActiveJob(job.id, { status: "materials_approved" });
          showToast(`Materials approved for ${currentJob.title}. Buy them, then add your receipt to be reimbursed.`);
        } else if (backendStatus === "inspection_completed" && currentJob.status !== "inspection_completed") {
          const cents = typeof row.inspection_fee_cents === "number" ? row.inspection_fee_cents : Math.round(((currentJob.inspectionFee || INSPECTION_VISIT_FEE) || 0) * 100);
          const fee = Math.round(cents / 100);
          const record = await finalizeJob({ ...currentJob, inspectionFee: fee }, "inspection_completed", { backendStatus, backendRow: row });
          if (!record) return;
          setActiveJobs(prev => prev.filter(j => j.id !== job.id));
          showToast(`Inspection Completed — Inspection Visit $${fee}`);
          setMyJobsStack([{ view: "list" }]);
        } else if (backendStatus === "materials_declined" && currentJob.status !== "materials_declined") {
          const cents = typeof row.convenience_fee_cents === "number" ? row.convenience_fee_cents : CONVENIENCE_FEE * 100;
          const conv = Math.round(cents / 100);
          const record = await finalizeJob({ ...currentJob, convenienceFee: conv }, "materials_declined", { backendStatus, backendRow: row });
          if (!record) return;
          setActiveJobs(prev => prev.filter(j => j.id !== job.id));
          showToast(`Customer declined materials, so the job couldn't be finished. You're paid a $${conv} convenience fee.`);
          setMyJobsStack([{ view: "list" }]);
        } else if (
          (backendStatus === "in_progress" || backendStatus === "complete") &&
          (currentJob.status === "materials_requested" || currentJob.status === "materials_approved")
        ) {
          // Backend moved past the receipt wait. Follow it so a local
          // materials_approved row cannot snap back over in_progress / complete.
          if (backendStatus === "in_progress") {
            const materialsCents = row.materials_reimbursed_cents;
            const updates = {
              status: "in_progress",
              workStartedAt: currentJob.workStartedAt || Date.now(),
            };
            if (typeof materialsCents === "number" && materialsCents > 0) {
              updates.materialsReimbursed = Math.round(materialsCents / 100);
            }
            updates.pendingMaterialsRequest = null;
            updateActiveJob(job.id, updates);
          } else {
            setActiveJobs(prev => prev.filter(j => j.id !== job.id));
            setReceiptDraft(prev => (prev && prev.jobId === job.id ? null : prev));
            showToast(`${currentJob.title} is no longer active`);
            setMyJobsStack([{ view: "list" }]);
          }
        }
      } catch {
        // swallow — polling is best-effort
      }
    };
    const tick = () => {
      // Poll each (the one-active-job rule keeps this tiny)
      jobsToPoll.forEach(pollOne);
    };
    // Start now and then every ~5s
    let id = window.setInterval(tick, 5000);
    tick();
    return () => { cancelled = true; if (id) window.clearInterval(id); };
  }, [activeJobs]);

  // Profile sub-navigation + drafts (draft/commit pattern so typing never silently saves)
  const [profileView, setProfileView] = useState("main"); // main | edit | categories | settings
  const [editDraft, setEditDraft] = useState(null);
  // Phase 1B follow-up: an explicit profile save (Edit Profile / Create Your
  // Profile) that failed: { where: "edit" | "onboarding", message }.
  const [profileSaveError, setProfileSaveError] = useState(null);
  const [profileSaveBusy, setProfileSaveBusy] = useState(false);
  const [categoriesDraft, setCategoriesDraft] = useState(null);

  /* ── Verification / Payouts & Tax — production-shaped state model.
     Haven consumes PROVIDER results; it never verifies identity/background/
     credentials/banking by looking at what someone uploaded. Every status
     transition to a positive terminal state (verified/clear/enabled) is
     driven by a DEV-only control simulating a provider webhook — nothing
     auto-resolves from a timer or from the pro's own submission alone.
     Matches HAVEN_PRO_ACCOUNT_CONTRACT.md. Insurance removed per product
     decision (see contract) — not carried forward in any form. ── */
  const [identityVerification, setIdentityVerification] = useState(havenDefaultIdentityVerification); // status: not_started|session_created|pending|verified|needs_review|failed|expired
  const [identityProgress, setIdentityProgress] = useState({ idCaptured: false, selfieCaptured: false });

  const [backgroundCheck, setBackgroundCheck] = useState(havenDefaultBackgroundCheck); // status: not_started|consent_required|invited|pending|clear|consider|disputed|suspended|expired
  const [backgroundConsent, setBackgroundConsent] = useState(false);

  const [credentials, setCredentials] = useState([]);
  const [credentialDraft, setCredentialDraft] = useState(null);

  const [payoutAccount, setPayoutAccount] = useState(havenDefaultPayoutAccount); // status: not_started|pending|enabled|restricted

  const [taxProfile, setTaxProfile] = useState(havenDefaultTaxProfile); // status: not_started|pending|verified|needs_review
  const [taxLegalName, setTaxLegalName] = useState("");
  const [taxClassification, setTaxClassification] = useState("Individual");
  const [taxDraft, setTaxDraft] = useState(null); // {legalName, classification} while editing, pre-submission only

  const [earningsStatements, setEarningsStatements] = useState([]); // {id, jobId, proId, createdAt, financialSnapshot, pdfUrl, emailStatus, emailedAt}

  /* ── Account / Onboarding — production-shaped, not one giant boolean.
     accountStatus and onboardingStatus are independent: signed_in with
     onboarding not yet completed is a real, valid state (mid-onboarding).
     onboardingVersion exists so a future onboarding redesign can force
     existing incomplete accounts through the new flow rather than silently
     misinterpreting old step names. ── */
  const ONBOARDING_VERSION = 1;
  const [accountStatus, setAccountStatus] = useState("signed_out"); // signed_out | signed_in
  const [onboardingStatus, setOnboardingStatus] = useState("not_started"); // not_started | in_progress | completed
  const [onboardingStep, setOnboardingStep] = useState("welcome");
  const [accountEmail, setAccountEmail] = useState("");
  const [accountPhone, setAccountPhone] = useState("");
  const [accountPasswordDraft, setAccountPasswordDraft] = useState({ password: "", confirm: "" }); // never persisted past account creation
  const [emailVerifyStatus, setEmailVerifyStatus] = useState("not_sent"); // not_sent | pending | verified
  const [phoneVerifyStatus, setPhoneVerifyStatus] = useState("not_sent"); // not_sent | pending | verified
  // PRO-01: older builds could save onboarding at the removed tap-to-verify
  // step; continue from Create Your Profile instead.
  useEffect(() => { if (onboardingStep === "verifyContact") setOnboardingStep("createProfile"); }, [onboardingStep]);
  const [signUpDraft, setSignUpDraft] = useState({ firstName: "", lastName: "", email: "", phone: "", password: "", confirm: "" });
  const [accountCreatedAt, setAccountCreatedAt] = useState(null);
  // Real Supabase session. The app is not usable without one (no local/demo account).
  const [authSession, setAuthSession] = useState(null); // { id, email, role } | null
  // Phase 1B A2: server-confirmed QA tester (is_qa_tester RPC). False by
  // default, while the check runs, and on any error. Never localStorage/email.
  const [qaTester, setQaTester] = useState(false);
  const [qaBusy, setQaBusy] = useState(false);
  const qaSeqRef = useRef(0);
  const [authBusy, setAuthBusy] = useState(false);
  // Sign Out asks first (Settings and the signed-in onboarding card).
  const [showSignOutConfirm, setShowSignOutConfirm] = useState(false);
  const signOutInFlight = useRef(false);
  const [authNotice, setAuthNotice] = useState("");
  const [welcomeAuthView, setWelcomeAuthView] = useState("home"); // home | signIn | confirmEmail
  const [signInDraft, setSignInDraft] = useState({ email: "", password: "" });
  const [settingsAuthOpen, setSettingsAuthOpen] = useState(false);
  // Phase 1B A1: connection to the Haven backend (built-in public Supabase config).
  // connecting (first boot) | retrying | error | ready. Nothing but the
  // connection screen renders until this is ready — there is no demo fallback.
  const [backendState, setBackendState] = useState("connecting");
  // Opening splash = the loading screen. It stays up, however slow the
  // connection, until the first real screen is drawn (the app, onboarding /
  // sign-in, or the connection error with Retry), never the "Connecting"
  // screen in between, then hides on the next frame. No minimum time.
  useEffect(() => {
    if (backendState === "connecting") return;
    (typeof requestAnimationFrame === "function" ? requestAnimationFrame : setTimeout)(hideOpeningSplash);
  }, [backendState]);

  // Load posted jobs when viewing Home (Job Board) and refresh lightly while on that screen
  // Live job updates: the open board's reload, so a job_changed signal for
  // this Pro (e.g. after being released) refreshes the board too.
  const boardReloadRef = useRef(null);
  useEffect(() => {
    let cancelled = false;
    let timerId = null;
    async function load() {
      const jobs = await fetchPostedJobsFromSupabase();
      // null = the read failed: keep the board as it is (a real empty list is []).
      if (Array.isArray(jobs) && !cancelled) {
        // Replace SIM_JOBS entirely when backend is configured (even if empty)
        // Exclude any jobs that are currently active so they don't reappear on the board.
        const activeIds = new Set(activeJobsRef.current.map(j => j.id));
        const filtered = jobs.filter(j => !activeIds.has(j.id));
        setAvailableJobs(filtered);
      }
    }
    // Account required — fetchPostedJobsFromSupabase no-ops when signed out.
    if (tab === "home" && getSupabaseConfig()) {
      // Clear SIM seeds immediately so they don't linger/flash while backend loads.
      setAvailableJobs([]);
      // Phase 1B A1: only read once connected with a server-confirmed session (getUser).
      if (backendState === "ready" && authSession && authSession.id) {
        load();
        // ~30 s refresh while the board is visible (skipped while the app is in
        // the background). Coming back to the foreground or online, and the
        // Pro's own job_changed signal, refresh it through boardReloadRef.
        timerId = window.setInterval(() => { if (havenPageVisible(window)) load(); }, 30000);
        boardReloadRef.current = load;
      }
    }
    return () => {
      cancelled = true;
      if (timerId) window.clearInterval(timerId);
      if (boardReloadRef.current === load) boardReloadRef.current = null;
    };
  }, [tab, activeJobs, travelRadius, backendState, authSession && authSession.id]);

  /* ── Account Readiness — derived, never stored directly. Only the 5
     mandatory baseline items gate marketplaceReady; optional credentials
     strengthen the profile but never block it. ── */
  const profileComplete = !!(firstName.trim() && lastName.trim() && homeCity.trim());
  const identityVerified = identityVerification.status === "verified";
  const backgroundApproved = backgroundCheck.status === "clear";
  const payoutEnabled = payoutAccount.status === "enabled";
  const taxComplete = taxProfile.status === "verified";
  const mandatoryFlags = [profileComplete, identityVerified, backgroundApproved, payoutEnabled, taxComplete];
  const readinessPercent = Math.round((mandatoryFlags.filter(Boolean).length / mandatoryFlags.length) * 100);
  const marketplaceReady = mandatoryFlags.every(Boolean);
  const needsOnboarding = accountStatus === "signed_out" || onboardingStatus !== "completed";
  // Phase 1B A1: the app is not usable until Haven is connected, and a signed-in
  // state with no real session is an error (Retry), never a usable local account.
  const connectionBlocked = backendState !== "ready" || (accountStatus === "signed_in" && !authSession);

  /* ── Job-specific legal eligibility — architecture stub only, per
     HAVEN_PRO_ACCOUNT_CONTRACT.md §7. Not wired to anything: no
     jurisdiction/service rules matrix exists yet, and inventing one isn't
     this slice's job. Work-category/geo/radius eligibility (unrelated,
     already built) is what actually gates the Job Board today. ── */
  function isEligibleForJob(pro, job) {
    return true; // TODO: once a reviewed jurisdiction/service rules matrix exists, evaluate required credentials here
  }

  const toastTimer = useRef(null);
  const materialsTimers = useRef({});
  useEffect(() => () => { Object.values(materialsTimers.current).forEach(clearTimeout); }, []);
  // Timers fire well after the render that scheduled them, so they can't
  // rely on a closed-over `activeJobs` (it would be stale by then) — this
  // ref always holds the latest value for exactly that kind of read.
  const activeJobsRef = useRef(activeJobs);
  useEffect(() => { activeJobsRef.current = activeJobs; }, [activeJobs]);

  // MAP-05: exact destinations from get_assigned_job_destination only, kept in
  // memory per job id for this session (never localStorage). Entry:
  // { key: "<id>:<status>", state: "loading"|"ok"|"error", error?, point?, address?, city? }
  const [destinations, setDestinations] = useState({});
  const destinationsRef = useRef({});
  function writeDestination(jobId, entry) {
    const next = { ...destinationsRef.current };
    if (entry) next[jobId] = entry; else delete next[jobId];
    destinationsRef.current = next;
    setDestinations(next);
  }
  function clearAllDestinations() {
    destinationsRef.current = {};
    setDestinations({});
  }
  function destinationEligible(job) {
    return havenDestinationEligible(job, !!getSupabaseConfig());
  }
  function destinationKey(job) { return `${job.id}:${job.status}`; }
  // The point for this job's CURRENT status, or null. Nothing else is ever a destination.
  function assignedPoint(job) {
    if (!destinationEligible(job)) return null;
    const e = destinations[job.id];
    return e && e.state === "ok" && e.key === destinationKey(job) ? e.point : null;
  }
  function destinationEntry(job) {
    if (!destinationEligible(job)) return null;
    const e = destinations[job.id];
    return e && e.key === destinationKey(job) ? e : null;
  }
  async function requestDestination(job, force) {
    if (!destinationEligible(job)) return;
    const key = destinationKey(job);
    const cur = destinationsRef.current[job.id];
    if (!force && cur && cur.key === key) return; // cached for this status (or already loading)
    writeDestination(job.id, { key, state: "loading" });
    const result = await fetchAssignedJobDestination(job.id);
    const latest = destinationsRef.current[job.id];
    if (!latest || latest.key !== key) return; // job moved on, left the active set or signed out meanwhile
    writeDestination(job.id, { key, ...result });
    if (result.state === "error" && result.error === "not_found") reloadActiveJobs();
  }
  // Leaving the active set (or SIM jobs) clears any stored point; so does signing out.
  useEffect(() => {
    const next = havenPruneDestinations(destinationsRef.current, activeJobs, !!getSupabaseConfig());
    if (next !== destinationsRef.current) {
      destinationsRef.current = next;
      setDestinations(next);
    }
  }, [activeJobs]);
  useEffect(() => { if (!authSession || !authSession.id) clearAllDestinations(); }, [authSession && authSession.id]);
  const arrivingJobIdRef = useRef(null);
  const advancingJobIdRef = useRef(null);
  const submittingReceiptRef = useRef(false);
  const completingJobIdRef = useRef(null);
  const longPressTimer = useRef(null);
  // "auth" = signed_in came from Supabase Auth. "local" is only set by the Dev Testing
  // demo buttons (gated separately in A2); Create Account never sets it (Phase 1B A1).
  const accountSourceRef = useRef(null);
  /* HB-13: no identity, background-check, payout or tax provider is connected.
     For ordinary Pros these steps show "Not available yet" instead of
     provider-looking "Pending" states with made-up provider ids. QA testers
     (server-confirmed) keep the steps so the QA tools still work. Readiness
     gating itself is unchanged. */
  const qaSession = !!(qaTester && authSession && authSession.id && accountSourceRef.current === "auth");
  const providerStepsOpen = HAVEN_PROVIDER_CHECKS_CONNECTED || qaSession;
  const shownStatus = status => (providerStepsOpen ? status : "not_available");
  const shownCredentialStatus = status => (providerStepsOpen || !["pending", "verification_available"].includes(status) ? status : "self_reported");
  const accountStatusRef = useRef("signed_out");
  const authUnsubscribeRef = useRef(null);
  const connectSeqRef = useRef(0);
  // Tracks which auth uid already had local workspace applied this boot.
  const workspaceAppliedForRef = useRef(null);
  const profileHydratedForRef = useRef(null);
  const profileHydrateResultRef = useRef(false);
  const profileHydratePromiseRef = useRef(null);
  const profileHydrateUserRef = useRef(null);
  const operatingCityRef = useRef(null);
  // Phase 1B profile fix: profile writes send only what changed since the
  // server's values were applied (baseline). Writes run one at a time, and a
  // (re)hydrate waits for them and blocks new ones until it is done.
  const profileHydrateInflightRef = useRef(false);
  const profileBaselineRef = useRef(null);
  const latestProfileSnapshotRef = useRef(null);
  const profileWriteChainRef = useRef(Promise.resolve());
  const [profileSyncEpoch, setProfileSyncEpoch] = useState(0);
  const dragBaseY = useRef(0);
  const suppressNextClick = useRef(false);

  const T = theme === "dark" ? DARK : LIGHT;

  // Standalone/mobile detection — remove desktop phone-frame chrome on real phones
  const isStandalone = (typeof window !== "undefined" && (
    (window.matchMedia && window.matchMedia("(display-mode: standalone)").matches) ||
    (window.navigator && window.navigator.standalone === true) // iOS Safari legacy flag
  )) || false;
  const isNarrow = typeof window !== "undefined" ? window.innerWidth <= 480 : false;
  const showFrameChrome = !(isStandalone || isNarrow);

  // Tapping any bottom tab — including the one already active — pops
  // back to that tab's root, matching standard "tap active tab to go
  // home" behavior. Filter preferences (ledgerCategoryFilter) persist;
  // only navigation depth resets.
  function goTab(t) {
    setTab(t);
    setEarningsStack([{ view: "main" }]);
    scrollMemory.current = {};
    setTabResetTick(n => n + 1);
    setMyJobsStack([{ view: "list" }]);
    setMessagesStack([{ view: "list" }]);
    setMaterialsDraft(null);
    setReceiptDraft(null);
    setSelectedBucket(null);
    setEarningsPeriod("week");
    setEarningsAnchor(null);
    setProfileView("main");
    setEditDraft(null);
    setCategoriesDraft(null);
    setTaxDraft(null);
    setCredentialDraft(null);
  }

  /* ── Dev-only: swap the whole Pro identity/verification/history between
     a true blank slate and the seeded demo. Never touches availableJobs
     (the job market) — that's environmental, not pro-specific, and stays
     the full SIM_JOBS pool either way. Not called from anywhere in the
     normal user flow. ── */
  function applyProDefaults(d) {
    setWorkCategories(d.workCategories);
    setTravelRadius(d.travelRadius);
    setHomeCity(d.homeCity);
    setFirstName(d.firstName);
    setLastName(d.lastName);
    setAbout(d.about);
    setAvatarEmoji(d.avatarEmoji);
    setAvatarPhoto(d.avatarPhoto);
    setIdentityVerification(d.identityVerification);
    setIdentityProgress({ idCaptured: false, selfieCaptured: false });
    setBackgroundCheck(d.backgroundCheck);
    setBackgroundConsent(false);
    setCredentials(d.credentials);
    setCredentialDraft(null);
    setPayoutAccount(d.payoutAccount);
    setTaxProfile(d.taxProfile);
    setTaxLegalName(d.taxLegalName);
    setTaxClassification(d.taxClassification);
    setTaxDraft(null);
    setCompletedJobsHistory(d.completedJobsHistory);
    setEarningsStatements(d.earningsStatements);
    setActiveJobs([]);
    setJobMessages({});
    setAvailableJobs(SIM_JOBS);
    setTab("home");
    setEarningsStack([{ view: "main" }]);
    setMyJobsStack([{ view: "list" }]);
    setMessagesStack([{ view: "list" }]);
    setProfileView("main");
    setEditDraft(null);
    setCategoriesDraft(null);
    setSelectedBucket(null);
    setEarningsPeriod("week");
    setEarningsAnchor(null);
    setLedgerCategoryFilter("all");
    setMaterialsDraft(null);
    setReceiptDraft(null);
    setMessageDraftText("");
    setSupportMessages([{ from: "support", text: "Hi! I'm here to help with anything Haven Pro related. What's up?", at: Date.now() }]);
    setSupportInput("");
  }
  /* Phase 1B A2: "Reset to Fresh Pro" and "Load Demo Pro" are removed. They
     replaced the signed-in Pro with a local account / demo profile, which is
     local-only advancement. "Jump to Marketplace Ready" is kept as a real,
     server-side, tester-gated write (devJumpToMarketplaceReady below). */

  function sessionToAuthState(session) {
    if (!session || !session.user) return null;
    const user = session.user;
    const meta = user.user_metadata || {};
    return {
      id: user.id || null,
      email: user.email || "",
      role: meta.role || null,
      // PRO-01: email confirmation comes only from Supabase Auth.
      emailConfirmed: !!user.email_confirmed_at,
    };
  }
  function buildHavenProWorkspaceSnapshot() {
    return {
      onboardingStatus: onboardingStatus,
      onboardingStep: onboardingStep,
      firstName: firstName,
      lastName: lastName,
      homeCity: homeCity,
      operatingLat: operatingLat,
      operatingLng: operatingLng,
      about: about,
      avatarEmoji: avatarEmoji,
      travelRadius: travelRadius,
      workCategories: Array.from(workCategories),
      accountEmail: accountEmail,
      accountPhone: accountPhone,
      emailVerifyStatus: emailVerifyStatus,
      phoneVerifyStatus: phoneVerifyStatus,
      identityVerification: identityVerification,
      backgroundCheck: backgroundCheck,
      payoutAccount: payoutAccount,
      taxProfile: taxProfile,
      taxLegalName: taxLegalName,
      taxClassification: taxClassification,
      accountCreatedAt: accountCreatedAt,
    };
  }
  // Apply a previously saved local workspace for this auth uid.
  // Does not write to Supabase profiles. A completed snapshot skips Create Your Profile.
  function applyHavenProWorkspace(snapshot) {
    if (!snapshot || typeof snapshot !== "object") return false;
    if (typeof snapshot.firstName === "string") setFirstName(snapshot.firstName);
    if (typeof snapshot.lastName === "string") setLastName(snapshot.lastName);
    if (typeof snapshot.homeCity === "string") {
      operatingCityRef.current = String(snapshot.homeCity).trim();
      setHomeCity(snapshot.homeCity);
    }
    if (snapshot.operatingLat != null && snapshot.operatingLng != null && Number.isFinite(Number(snapshot.operatingLat)) && Number.isFinite(Number(snapshot.operatingLng))) {
      setOperatingLat(Number(snapshot.operatingLat));
      setOperatingLng(Number(snapshot.operatingLng));
    } else if (Object.prototype.hasOwnProperty.call(snapshot, "operatingLat")) {
      setOperatingLat(null);
      setOperatingLng(null);
    }
    if (typeof snapshot.about === "string") setAbout(snapshot.about);
    if (typeof snapshot.avatarEmoji === "string") setAvatarEmoji(snapshot.avatarEmoji);
    if (typeof snapshot.travelRadius === "number" && snapshot.travelRadius > 0) setTravelRadius(snapshot.travelRadius);
    if (Array.isArray(snapshot.workCategories)) setWorkCategories(new Set(snapshot.workCategories.filter(Boolean)));
    if (typeof snapshot.accountEmail === "string" && snapshot.accountEmail) setAccountEmail(snapshot.accountEmail);
    if (typeof snapshot.accountPhone === "string") setAccountPhone(snapshot.accountPhone);
    if (typeof snapshot.emailVerifyStatus === "string") setEmailVerifyStatus(snapshot.emailVerifyStatus);
    if (typeof snapshot.phoneVerifyStatus === "string") setPhoneVerifyStatus(snapshot.phoneVerifyStatus);
    if (snapshot.identityVerification && typeof snapshot.identityVerification === "object") setIdentityVerification(snapshot.identityVerification);
    if (snapshot.backgroundCheck && typeof snapshot.backgroundCheck === "object") setBackgroundCheck(snapshot.backgroundCheck);
    if (snapshot.payoutAccount && typeof snapshot.payoutAccount === "object") setPayoutAccount(snapshot.payoutAccount);
    if (snapshot.taxProfile && typeof snapshot.taxProfile === "object") setTaxProfile(snapshot.taxProfile);
    if (typeof snapshot.taxLegalName === "string") setTaxLegalName(snapshot.taxLegalName);
    if (typeof snapshot.taxClassification === "string") setTaxClassification(snapshot.taxClassification);
    if (typeof snapshot.accountCreatedAt === "number") setAccountCreatedAt(snapshot.accountCreatedAt);
    const cityOk = !!(snapshot.homeCity && String(snapshot.homeCity).trim());
    const catsOk = Array.isArray(snapshot.workCategories) && snapshot.workCategories.length > 0;
    const completed = snapshot.onboardingStatus === "completed" || (cityOk && catsOk);
    if (completed) {
      setOnboardingStatus("completed");
      setOnboardingStep("done");
      return true;
    }
    if (snapshot.onboardingStatus === "in_progress") {
      // An assigned active job may already have marked onboarding completed.
      // Do not walk that back to Create Your Profile.
      setOnboardingStatus(prev => (prev === "completed" ? prev : "in_progress"));
      setOnboardingStep(prev => (prev === "done" ? prev : (typeof snapshot.onboardingStep === "string" && snapshot.onboardingStep ? snapshot.onboardingStep : prev)));
      return true;
    }
    return false;
  }
  function splitHavenDisplayName(name) {
    const parts = String(name || "").trim().split(/\s+/).filter(Boolean);
    return { first: parts[0] || "", last: parts.slice(1).join(" ") };
  }
  // Profiles row wins when it has a saved profile. Local snapshot is only the cache.
  /* Phase 1B A2: stale-cache recovery. If the 0024 guard rejects a profile
     save (this device holds a provider result the server does not have),
     refetch the server's pro_workspace, replace the four guarded sections in
     local state and the device cache with the server values (missing ->
     not_started / payouts off), and retry the save once with the user's
     other edits (name, city, ...) intact. At most one retry per rejection;
     no retry when the server already matches what was sent (not stale), so
     this can never loop. Any other failure keeps the existing handling. */
  const guardRecoveryRef = useRef(false);
  async function saveProProfileWithGuardRecovery(userId, snapshot, opts) {
    let first;
    try { first = await saveHavenProProfile(userId, snapshot, opts); } catch (e) { first = { ok: false, reason: "exception" }; }
    if (!first || first.ok || !first.guard) return first;
    if (guardRecoveryRef.current || typeof fetchHavenProServerWorkspace !== "function") return first;
    guardRecoveryRef.current = true;
    try {
      let server = null;
      try { server = await fetchHavenProServerWorkspace(userId); } catch (e) { server = null; }
      if (!server || !server.ok) return first;
      const guarded = havenGuardedSectionsFromServer(server.workspace);
      // `snapshot` holds only the changed keys; compare what the row would hold.
      if (havenGuardedSignature(guarded) === havenGuardedSignature(Object.assign({}, server.workspace, snapshot))) return first;
      // Signed out or switched user while refetching: do nothing.
      if (profileHydrateUserRef.current !== userId) return first;
      setIdentityVerification(guarded.identityVerification);
      setBackgroundCheck(guarded.backgroundCheck);
      setPayoutAccount(guarded.payoutAccount);
      setTaxProfile(guarded.taxProfile);
      const retrySnapshot = Object.assign({}, snapshot, guarded);
      if (typeof saveHavenProWorkspace === "function") {
        const cached = typeof loadHavenProWorkspace === "function" ? loadHavenProWorkspace(userId) : null;
        saveHavenProWorkspace(userId, Object.assign({}, cached || {}, retrySnapshot));
      }
      let retry;
      try { retry = await saveHavenProProfile(userId, retrySnapshot, Object.assign({}, opts || {}, { serverWorkspace: server.workspace })); } catch (e) { retry = { ok: false, reason: "exception" }; }
      return retry;
    } finally {
      guardRecoveryRef.current = false;
    }
  }
  // Phase 1B profile fix: read the signed-in Pro's row and apply it before any
  // profile write can run. Server values win over local ones. Runs on sign-in,
  // on session restore, and again (force) whenever Supabase reports the
  // session, so a long-open tab picks up a profile saved elsewhere.
  function hydrateSignedInProProfile(userId, opts) {
    if (!userId) return Promise.resolve(false);
    const force = !!(opts && opts.force);
    if (profileHydrateInflightRef.current && profileHydratePromiseRef.current && profileHydrateUserRef.current === userId) {
      return profileHydratePromiseRef.current;
    }
    if (!force && profileHydratedForRef.current === userId) return Promise.resolve(!!profileHydrateResultRef.current);
    // Block profile writes until the server's values are applied.
    profileHydratedForRef.current = null;
    profileBaselineRef.current = null;
    profileHydrateUserRef.current = userId;
    profileHydrateInflightRef.current = true;
    let promise = null;
    promise = (async function () {
      try {
        // A save already in flight finishes first, so the read below includes it.
        try { await profileWriteChainRef.current; } catch (e) { /* ignore */ }
        let remote = null;
        if (typeof fetchHavenProProfile === "function") {
          try { remote = await fetchHavenProProfile(userId); } catch (e) { remote = null; }
        }
        if (profileHydrateUserRef.current !== userId) return false;
        if (accountSourceRef.current === "local") return false;
        let applied = false;
        if (remote && remote.saved && remote.snapshot) {
          const snap = Object.assign({}, remote.snapshot);
          // Saved city with no point: fill in the point only (never the city,
          // never over a point saved elsewhere; a failed lookup writes nothing).
          const city = snap.homeCity ? String(snap.homeCity).trim() : "";
          if (city && (snap.operatingLat == null || snap.operatingLng == null) && Object.prototype.hasOwnProperty.call(snap, "operatingLat") && typeof havenBackfillOperatingCoordinates === "function") {
            let fix = null;
            try { fix = await havenBackfillOperatingCoordinates(userId, city); } catch (e) { fix = null; }
            if (profileHydrateUserRef.current !== userId) return false;
            if (fix && fix.ok) {
              snap.operatingLat = fix.lat;
              snap.operatingLng = fix.lng;
            }
          }
          applied = applyHavenProWorkspace(snap);
          if (typeof saveHavenProWorkspace === "function") saveHavenProWorkspace(userId, snap);
        } else {
          // Phase 1B L5: a row with no saved profile shows the server state
          // (Create Your Profile). The device cache is never applied over it
          // and never uploaded; nothing is written until the Pro taps Save.
          // Only when the server could not be read is the cache shown (no write).
          const serverEmpty = !!(remote && remote.ok);
          const snap = !serverEmpty && typeof loadHavenProWorkspace === "function" ? loadHavenProWorkspace(userId) : null;
          if (remote && remote.nameOnly) {
            const parsed = splitHavenDisplayName(remote.nameOnly);
            if (parsed.first) {
              setFirstName(parsed.first);
              if (parsed.last) setLastName(parsed.last);
              applied = true;
            }
          }
          if (snap) applied = applyHavenProWorkspace(snap) || applied;
        }
        if (profileHydrateUserRef.current === userId) {
          profileHydratedForRef.current = userId;
          profileHydrateResultRef.current = !!applied;
          profileBaselineRef.current = null;
          // Re-render so the persist effect records the applied state as the baseline.
          setProfileSyncEpoch(n => n + 1);
        }
        return applied;
      } finally {
        if (profileHydratePromiseRef.current === promise) profileHydrateInflightRef.current = false;
      }
    })();
    profileHydratePromiseRef.current = promise;
    return promise;
  }
  // Mirror a real session into the local account flag. Never overwrites a loaded demo profile.
  // Restores the local workspace for this uid so a refresh does not drop into Create Your Profile.
  function applyAuthSession(session, event) {
    const next = sessionToAuthState(session);
    setAuthSession(next);
    if (!next) return;
    setWelcomeAuthView("home");
    setSettingsAuthOpen(false);
    if (accountSourceRef.current === "local") return;
    accountSourceRef.current = "auth";
    if (next.email) setAccountEmail(next.email);
    setAccountStatus("signed_in");
    setAccountCreatedAt(function (prev) { return prev || Date.now(); });
    if (next.id && workspaceAppliedForRef.current !== next.id) {
      workspaceAppliedForRef.current = next.id;
      hydrateSignedInProProfile(next.id);
    } else if (next.id && event !== "TOKEN_REFRESHED") {
      // Phase 1B profile fix: SIGNED_IN (e.g. a long-open tab regaining focus)
      // or any other session load re-reads the server profile before any write.
      hydrateSignedInProProfile(next.id, { force: true });
    }
  }
  function clearAuthLinkedAccount() {
    setAuthSession(null);
    // Phase 1B A2: a previous user's provider results must not carry over to
    // the next sign-in in this tab.
    setIdentityVerification(havenDefaultIdentityVerification());
    setBackgroundCheck(havenDefaultBackgroundCheck());
    setPayoutAccount(havenDefaultPayoutAccount());
    setTaxProfile(havenDefaultTaxProfile());
    workspaceAppliedForRef.current = null;
    profileHydratedForRef.current = null;
    profileHydrateResultRef.current = false;
    profileHydratePromiseRef.current = null;
    profileHydrateUserRef.current = null;
    profileHydrateInflightRef.current = false;
    profileBaselineRef.current = null;
    latestProfileSnapshotRef.current = null;
    if (accountSourceRef.current !== "auth") return;
    accountSourceRef.current = null;
    setAccountStatus("signed_out");
    setOnboardingStatus("not_started");
    setOnboardingStep("welcome");
    setWelcomeAuthView("home");
  }
  // Both Sign Out buttons call this. It only opens the confirmation;
  // performProSignOut runs the existing sign-out flow.
  async function signOutHavenAccount() {
    if (authBusy || !authSession) return;
    setShowSignOutConfirm(true);
  }
  function cancelProSignOut() {
    if (signOutInFlight.current) return;
    setShowSignOutConfirm(false);
  }
  async function performProSignOut() {
    if (signOutInFlight.current || authBusy || !authSession) return;
    signOutInFlight.current = true;
    setAuthBusy(true);
    // Sign-out order (Quagon review + 0037 contract §2): (1) stop the live
    // sender, (2) end the location watch (native session included), (3) let a
    // send already on its way finish (3 s at most), (4) delete this Pro's stored
    // session ids and call pro_stop_live_location({}) (about 3 s, one retry), so
    // the Customer's point goes at once, (5) sign out. Steps 1–4 never block
    // sign-out.
    const sender = liveSenderRef.current;
    try { stopLiveSharing(); } catch (e) {}
    try { endLocationWatch(); } catch (e) {}
    try { if (sender && typeof sender.idle === "function") await sender.idle(3000); } catch (e) {}
    try { await liveSessionRef.current.signOut(); } catch (e) {}
    let result;
    try {
      result = await havenAuthSignOut();
    } catch (e) {
      result = { ok: false, reason: (e && e.message) || "signout_failed" };
    }
    setAuthBusy(false);
    setShowSignOutConfirm(false);
    signOutInFlight.current = false;
    if (!result.ok) {
      console.warn("Haven Pro sign-out failed:", result.reason);
      const msg = "Couldn't sign out. Please try again.";
      setAuthNotice(msg);
      showToast(msg);
      setLiveRestartTick(t => t + 1); // still signed in: the foreground watch returns; sharing does not (ids were deleted, so only the Resume tap opens a session)
      return;
    }
    setAuthNotice("");
    setSettingsAuthOpen(false);
    clearAllDestinations(); // MAP-05: no exact destination survives sign-out
    stopLiveSharing(); // (already stopped above; harmless)
    endLocationWatch();
    setLocationDenied(false);
    clearAuthLinkedAccount();
    // Signing out never leaves a sessionless (local) account behind.
    if (accountSourceRef.current === "local") dropSessionlessAccount();
    showToast("Signed out");
  }
  async function continueSignedInSetup() {
    if (!authSession) return;
    accountSourceRef.current = "auth";
    setAccountStatus("signed_in");
    if (authSession.email) setAccountEmail(authSession.email);
    setAccountCreatedAt(function (prev) { return prev || Date.now(); });
    setWelcomeAuthView("home");
    let restored = false;
    if (authSession.id) {
      workspaceAppliedForRef.current = authSession.id;
      restored = await hydrateSignedInProProfile(authSession.id);
    }
    if (restored) return;
    if (homeCity.trim() && workCategories.size > 0) {
      setOnboardingStatus(prev => (prev === "completed" ? prev : "completed"));
      setOnboardingStep(prev => (prev === "done" ? prev : "done"));
      return;
    }
    setOnboardingStatus(prev => (prev === "completed" ? prev : (prev === "not_started" ? "in_progress" : prev)));
    setOnboardingStep(prev => (prev === "done" ? prev : (prev === "welcome" ? "createProfile" : prev)));
  }
  function openEmailSignIn() {
    setAuthNotice("");
    setSignInDraft({ email: accountEmail || "", password: "" });
    setWelcomeAuthView("signIn");
    setSettingsAuthOpen(true);
  }
  async function submitEmailSignIn() {
    const email = (signInDraft.email || "").trim();
    const password = signInDraft.password || "";
    if (!email || !password) {
      showToast("Enter your email and password");
      return;
    }
    setAuthBusy(true);
    setAuthNotice("");
    let result;
    try {
      result = await havenAuthSignIn({ email: email, password: password });
    } catch (e) {
      result = { ok: false, reason: (e && e.message) || "signin_failed", retryable: havenAuthErrorIsNetwork(e) };
    }
    setAuthBusy(false);
    if (!result.ok) {
      console.warn("Haven Pro sign-in failed:", result.reason);
      if (result.reason === "not_configured" || result.retryable) {
        // Haven itself can't be reached — show the connection error with Retry.
        setAuthNotice("");
        setBackendState("error");
        return;
      }
      const msg = "Couldn't sign in. Check your email and password, or try again in a moment.";
      setAuthNotice(msg);
      showToast("Couldn't sign in. Please try again.");
      return;
    }
    accountSourceRef.current = accountSourceRef.current === "local" ? "local" : "auth";
    const next = sessionToAuthState(result.session);
    setAuthSession(next);
    setSettingsAuthOpen(false);
    setWelcomeAuthView("home");
    if (accountSourceRef.current !== "local") {
      if (next && next.email) setAccountEmail(next.email);
      setAccountStatus("signed_in");
      setAccountCreatedAt(function (prev) { return prev || Date.now(); });
      setEmailVerifyStatus(next && next.emailConfirmed ? "verified" : "pending");
      let restored = false;
      if (next && next.id) {
        workspaceAppliedForRef.current = next.id;
        restored = await hydrateSignedInProProfile(next.id);
      }
      if (!restored) {
        setOnboardingStatus(prev => (prev === "completed" ? prev : (prev === "not_started" ? "in_progress" : prev)));
        setOnboardingStep(prev => (prev === "done" ? prev : ((prev === "welcome") ? "createProfile" : prev)));
      }
    }
    showToast("Signed in");
  }

  useEffect(() => {
    const city = String(homeCity || "").trim();
    if (operatingCityRef.current === null) {
      operatingCityRef.current = city;
      return;
    }
    if (operatingCityRef.current === city) return;
    operatingCityRef.current = city;
    setOperatingLat(null);
    setOperatingLng(null);
  }, [homeCity]);

  useEffect(() => { accountStatusRef.current = accountStatus; }, [accountStatus]);

  // No real session means no account. Never keep a local or replacement account:
  // reset to the signed-out Welcome (Sign in / Create Account only).
  function dropSessionlessAccount() {
    applyProDefaults(freshProDefaults());
    accountSourceRef.current = null;
    setAuthSession(null);
    setAccountStatus("signed_out");
    setOnboardingStatus("not_started");
    setOnboardingStep("welcome");
    setWelcomeAuthView("home");
    setSettingsAuthOpen(false);
    setAccountEmail("");
    setAccountPhone("");
    setAccountCreatedAt(null);
  }

  // Phase 1B A1: connect on boot and on Retry. Uses the built-in public config.
  // Failure (network, Supabase down, Auth client failed to load) shows the
  // error screen with Retry. It never falls back to a local/demo mode.
  async function connectHavenBackend() {
    const seq = ++connectSeqRef.current;
    setBackendState(prev => (prev === "error" || prev === "retrying" ? "retrying" : "connecting"));
    let result;
    try {
      result = await havenConnectBackend();
    } catch (e) {
      result = { ok: false, reason: "network_error" };
    }
    if (seq !== connectSeqRef.current) return false;
    if (!result || !result.ok) {
      console.warn("Haven Pro could not connect:", result && result.reason);
      setBackendState("error");
      return false;
    }
    let restored;
    try {
      restored = await havenAuthRestoreSession();
    } catch (e) {
      restored = { ok: false, reason: (e && e.message) || "session_failed", retryable: true };
    }
    if (seq !== connectSeqRef.current) return false;
    if (!restored || (!restored.ok && (restored.retryable || restored.reason === "not_configured"))) {
      console.warn("Haven Pro could not restore the session:", restored && restored.reason);
      setBackendState("error");
      return false;
    }
    // havenAuthRestoreSession only returns a session the server confirmed (getUser).
    const session = restored.ok ? restored.session : null;
    if (session) {
      applyAuthSession(session);
    } else if (accountStatusRef.current === "signed_in" || restored.invalidated) {
      dropSessionlessAccount();
    }
    if (!session && restored.invalidated) {
      // Stored session was rejected by the server: signed out locally, cached profile cleared.
      clearAuthLinkedAccount();
      setSignInDraft({ email: "", password: "" });
      setAuthNotice("You've been signed out. Please sign in again.");
      setWelcomeAuthView("signIn");
    }
    if (!authUnsubscribeRef.current) {
      authUnsubscribeRef.current = subscribeHavenAuth(function (next, event) {
        if (next) applyAuthSession(next, event);
        else clearAuthLinkedAccount();
      });
    }
    setBackendState("ready");
    return true;
  }

  // Retry button. If the Auth client script itself never loaded (CDN blocked or
  // offline at page load), reconnecting can't fix it — reload the page to
  // fetch it again. Otherwise re-run the connect.
  function retryHavenConnect() {
    if (!havenAuthLib() && typeof window !== "undefined" && window.location && typeof window.location.reload === "function") {
      window.location.reload();
      return;
    }
    connectHavenBackend();
  }

  useEffect(() => {
    connectHavenBackend();
    return () => {
      connectSeqRef.current += 1;
      if (authUnsubscribeRef.current) {
        authUnsubscribeRef.current();
        authUnsubscribeRef.current = null;
      }
    };
  }, []);

  // Phase 1B A2: ask the server whether this signed-in Pro is a QA tester.
  // Hidden while the check runs; a late answer for an older session is dropped.
  useEffect(() => {
    const seq = ++qaSeqRef.current;
    setQaTester(false);
    const uid = authSession && authSession.id;
    if (!uid || typeof fetchHavenIsQaTester !== "function") return;
    (async function () {
      let flag = false;
      try { flag = (await fetchHavenIsQaTester()) === true; } catch (e) { flag = false; }
      if (seq === qaSeqRef.current) setQaTester(flag);
    })();
  }, [authSession && authSession.id]);

  // Phase 1B profile fix: one profile save. Sends only the fields that differ
  // from the baseline (the server's values as last loaded or saved), merged
  // into the server's current pro_workspace. A city that does not resolve to
  // a point is not saved: the previous city and point come back and the user
  // sees HAVEN_GEOCODE_FAILED_COPY.
  async function runProfileSync(userId) {
    if (!userId || profileHydratedForRef.current !== userId || profileHydrateUserRef.current !== userId) return;
    if (accountSourceRef.current === "local") return;
    const base = profileBaselineRef.current;
    const next = latestProfileSnapshotRef.current;
    if (!base || !next) return;
    const changes = havenProfileChanges(base, next);
    if (!Object.keys(changes).length) return;
    if (typeof saveHavenProProfile !== "function") return;
    if (typeof havenSnapshotHasSavedProfile === "function" && !havenSnapshotHasSavedProfile(next)) return;
    let res = null;
    try { res = await saveProProfileWithGuardRecovery(userId, changes); } catch (e) { res = null; }
    if (profileHydrateUserRef.current !== userId) return;
    if (res && res.ok && res.written && profileBaselineRef.current) {
      profileBaselineRef.current = Object.assign({}, profileBaselineRef.current, res.written);
      const w = res.written;
      if (Object.prototype.hasOwnProperty.call(w, "operatingLat") && latestProfileSnapshotRef.current && String(latestProfileSnapshotRef.current.homeCity || "").trim() === String(w.homeCity || "").trim()) {
        setOperatingLat(w.operatingLat);
        setOperatingLng(w.operatingLng);
      }
    }
    if (res && !res.ok && res.readFailed) showToast(HAVEN_PROFILE_READ_FAILED_COPY);
    if (res && res.geocodeFailed) {
      const latest = latestProfileSnapshotRef.current;
      // Put the previous city and point back, unless the user already typed another city.
      if (latest && latest.homeCity === changes.homeCity && profileBaselineRef.current) {
        const prev = profileBaselineRef.current;
        const prevCity = typeof prev.homeCity === "string" ? prev.homeCity : "";
        operatingCityRef.current = prevCity.trim();
        setHomeCity(prevCity);
        setOperatingLat(prev.operatingLat == null ? null : prev.operatingLat);
        setOperatingLng(prev.operatingLng == null ? null : prev.operatingLng);
      }
      showToast(HAVEN_GEOCODE_FAILED_COPY);
    }
  }
  // Phase 1B follow-up: save the given profile values now, through the same
  // read-then-merge path, and report the result so the caller can keep its
  // form open on failure. Signed-out / local accounts: nothing to save here.
  async function saveProfileNow(overrides, opts) {
    const userId = authSession && authSession.id;
    if (!userId || accountSourceRef.current === "local" || profileHydratedForRef.current !== userId || !profileBaselineRef.current) {
      return { ok: true, skipped: true };
    }
    let out = null;
    const run = async function () {
      if (profileHydrateUserRef.current !== userId || !profileBaselineRef.current) { out = { ok: false, reason: "not_ready" }; return; }
      const next = Object.assign({}, latestProfileSnapshotRef.current || buildHavenProWorkspaceSnapshot(), overrides || {});
      const changes = havenProfileChanges(profileBaselineRef.current, next, opts);
      if (!Object.keys(changes).length) { out = { ok: true, written: {} }; return; }
      let res = null;
      try { res = await saveProProfileWithGuardRecovery(userId, changes); } catch (e) { res = null; }
      out = res || { ok: false, reason: "exception" };
      if (out.ok && out.written && profileBaselineRef.current) {
        profileBaselineRef.current = Object.assign({}, profileBaselineRef.current, out.written);
      }
    };
    const chain = profileWriteChainRef.current.then(run).catch(() => {});
    profileWriteChainRef.current = chain;
    await chain;
    return out || { ok: false, reason: "exception" };
  }
  function profileSaveErrorFor(res) {
    return res && res.readFailed ? HAVEN_PROFILE_READ_FAILED_COPY : HAVEN_PROFILE_SAVE_FAILED_COPY;
  }
  function profileSaveErrorBanner(where, onRetry) {
    if (!profileSaveError || profileSaveError.where !== where) return null;
    return (
      <div role="alert" style={{ margin: "0 0 14px", padding: "12px 14px", borderRadius: 12, border: `1px solid ${T.bd}`, background: T.w, color: T.tx, fontSize: 13.5, fontWeight: 600, fontFamily: FONT }}>
        <div style={{ marginBottom: 10 }}>{profileSaveError.message}</div>
        <button onClick={onRetry} disabled={profileSaveBusy} style={{ border: `1px solid ${T.pg}`, background: "none", color: T.pg, fontWeight: 800, fontSize: 14, fontFamily: FONT, cursor: "pointer", padding: "10px 16px", borderRadius: 10, minHeight: 44 }}>{profileSaveBusy ? "Retrying…" : "Retry"}</button>
      </div>
    );
  }
  function requestProfileSync(userId) {
    const chain = profileWriteChainRef.current.then(() => runProfileSync(userId)).catch(() => {});
    profileWriteChainRef.current = chain;
    return chain;
  }

  // Cache locally and save the user's profile edits to their own profiles row.
  // Nothing is written until hydrate has applied the server's values, and the
  // first run after a hydrate only records the baseline (no write on load).
  useEffect(() => {
    if (!authSession || !authSession.id) return;
    if (accountSourceRef.current === "local") return;
    if (profileHydratedForRef.current !== authSession.id) return;
    const snapshot = buildHavenProWorkspaceSnapshot();
    latestProfileSnapshotRef.current = snapshot;
    if (typeof saveHavenProWorkspace === "function") saveHavenProWorkspace(authSession.id, snapshot);
    if (!profileBaselineRef.current) {
      profileBaselineRef.current = snapshot;
      return;
    }
    requestProfileSync(authSession.id);
  }, [
    profileSyncEpoch,
    authSession,
    onboardingStatus,
    onboardingStep,
    firstName,
    lastName,
    homeCity,
    operatingLat,
    operatingLng,
    about,
    avatarEmoji,
    travelRadius,
    workCategories,
    accountEmail,
    accountPhone,
    emailVerifyStatus,
    phoneVerifyStatus,
    identityVerification,
    backgroundCheck,
    payoutAccount,
    taxProfile,
    taxLegalName,
    taxClassification,
    accountCreatedAt,
  ]);

  // Active jobs for this pro. Re-run after the session is restored so a
  // refresh with a real profile also restores the active job.
  // An assigned active job means this Pro already passed onboarding — never
  // drop them back on Create Your Profile just because local state was blank.
  const activeLoadSeq = useRef(0);
  // Live job updates: the server decides which jobs are this Pro's active jobs
  // and their status (pro_live_updates.js). A failed read keeps what is on
  // screen. A job the server no longer lists leaves My Jobs with plain copy;
  // live location for it stops with it (the watch only runs for en_route jobs).
  // signals: Map jobId -> { status, reason } from job_changed (may be empty).
  async function reloadActiveJobs(signals) {
    const seq = ++activeLoadSeq.current;
    const startedAt = Date.now();
    const result = await fetchActiveJobsResult();
    if (seq !== activeLoadSeq.current) return;
    if (!result || !result.ok) return;
    const busyIds = new Set([arrivingJobIdRef.current, advancingJobIdRef.current, completingJobIdRef.current].filter(x => x != null).map(String));
    const merged = havenReconcileProActiveJobs(activeJobsRef.current, result.rows, {
      startedAt, lastLocalChange: localJobChangeRef.current, busyIds, signals: signals instanceof Map ? signals : new Map(),
    });
    if (!merged) return;
    const sig = list => list.map(j => `${j.id}:${j.status}:${j.materialsReimbursed || 0}:${j.backendClaimed ? 1 : 0}`).join("|");
    if (sig(merged.jobs) !== sig(activeJobsRef.current)) {
      activeJobsRef.current = merged.jobs;
      setActiveJobs(merged.jobs);
    }
    const activeIds = new Set(merged.jobs.map(j => j.id));
    setAvailableJobs(prev => prev.filter(j => !activeIds.has(j.id)));
    if (merged.removed.length) {
      const goneIds = new Set(merged.removed.map(r => String(r.job.id)));
      setReceiptDraft(prev => (prev && goneIds.has(String(prev.jobId)) ? null : prev));
      setMyJobsStack(prev => (prev.some(v => goneIds.has(String(v.jobId))) ? [{ view: "list" }] : prev));
      merged.removed.forEach(r => showToast(r.job.title ? `${r.message} (${r.job.title})` : r.message));
    }
    if (result.rows.length > 0) {
      setOnboardingStatus(prev => (prev === "completed" ? prev : "completed"));
      setOnboardingStep("done");
      setAccountStatus("signed_in");
    }
  }
  const reloadActiveJobsRef = useRef(null);
  reloadActiveJobsRef.current = reloadActiveJobs; // 0037 not_found: refetch the job
  useEffect(() => {
    if (getSupabaseConfig() && authSession && authSession.id) {
      reloadActiveJobs();
    }
    return () => { activeLoadSeq.current++; };
  }, [authSession && authSession.id]);

  // ── Live job updates (realtime job signal, MIG-0036 contract v1) ──────────
  // After sign-in the app joins its private topic jobs:user:<my id>. A
  // job_changed message is only a "refetch" signal: after a 400 ms debounce
  // the app re-reads its active jobs (and the board, if it is open) through
  // the existing reads; the payload only picks the copy for a removed job.
  // The same re-read runs on SUBSCRIBED (also after a reconnect), on coming
  // back to the foreground or online, and every 60 s while a job screen is
  // open. Before 0036 is live the channel never delivers and these re-reads
  // keep the app current. Sign-out or another account removes the channel.
  const jobSignalRefetchRef = useRef(null);
  jobSignalRefetchRef.current = async (batch) => {
    const signals = new Map();
    ((batch && batch.signals) || []).forEach(sg => signals.set(sg.jobId, sg));
    await reloadActiveJobs(signals);
    if (boardReloadRef.current && havenPageVisible(window)) await boardReloadRef.current();
  };
  const jobSignalRef = useRef(null);
  if (!jobSignalRef.current) {
    jobSignalRef.current = havenCreateJobSignal({
      getClient: () => getHavenSupabaseClient(),
      onRefetch: (batch) => (jobSignalRefetchRef.current ? jobSignalRefetchRef.current(batch) : null),
      // In the background, signals and the safety poll wait; one re-read on foreground.
      isHidden: () => !havenPageVisible(window),
    });
  }
  useEffect(() => {
    if (!getSupabaseConfig()) return undefined;
    if (backendState === "ready" && authSession && authSession.id) jobSignalRef.current.start(authSession.id);
    else jobSignalRef.current.stop();
    return undefined;
  }, [backendState, authSession && authSession.id]);
  useEffect(() => {
    const detach = havenAttachJobSignalWake(window, tag => jobSignalRef.current.kick(tag));
    return () => { detach(); jobSignalRef.current.stop(); };
  }, []);

  function pushEarnings(view) { setEarningsStack(prev => [...prev, view]); }
  function popEarnings() { setEarningsStack(prev => (prev.length > 1 ? prev.slice(0, -1) : prev)); }
  const currentEarningsView = earningsStack[earningsStack.length - 1];

  function pushMyJobs(view) { setMyJobsStack(prev => [...prev, view]); }
  function popMyJobs() { setMyJobsStack(prev => (prev.length > 1 ? prev.slice(0, -1) : prev)); }
  const currentMyJobsView = myJobsStack[myJobsStack.length - 1];

  // MAP-05: fetch the exact destination lazily, only while that active job's
  // screen is open (never at startup). The key includes the status, so a
  // status change while the screen is open fetches again.
  const openDetailJob = tab === "jobs" && currentMyJobsView && currentMyJobsView.view === "detail"
    ? activeJobs.find(j => j.id === currentMyJobsView.jobId) : null;
  const openDetailKey = openDetailJob ? `${openDetailJob.id}:${openDetailJob.status}:${openDetailJob.backendClaimed ? 1 : 0}` : "";
  useEffect(() => {
    if (openDetailJob) requestDestination(openDetailJob);
  }, [openDetailKey]);
  // Live job updates: a slow safety re-read while a server job's screen is open,
  // in case a broadcast was missed.
  const openDetailServerJobId = openDetailJob && openDetailJob.backendClaimed ? String(openDetailJob.id) : "";
  useEffect(() => {
    if (!openDetailServerJobId) return undefined;
    const id = window.setInterval(() => jobSignalRef.current.kick("poll"), HAVEN_JOB_SIGNAL_SAFETY_POLL_MS);
    return () => window.clearInterval(id);
  }, [openDetailServerJobId]);

  function pushMessages(view) { setMessagesStack(prev => [...prev, view]); }
  function popMessages() { setMessagesStack(prev => (prev.length > 1 ? prev.slice(0, -1) : prev)); }
  const currentMessagesView = messagesStack[messagesStack.length - 1];


  /* ── Scroll memory — every screen remembers where it was scrolled.
     Opening a screen starts at the top; Back (button or swipe) returns to
     the same spot. Tapping a tab starts that tab fresh. ── */
  const PROFILE_PARENT = {
    settings: "main", notifications: "settings", helpSupport: "settings", supportChat: "helpSupport",
    verificationCenter: "main", identity: "verificationCenter", backgroundCheck: "verificationCenter",
    credentials: "verificationCenter", payout: "main", taxInfo: "main", edit: "main", categories: "main",
  };
  function profileDepth(v) { let d = 0; for (let p = v; PROFILE_PARENT[p]; p = PROFILE_PARENT[p]) d++; return d; }
  function stackFor(t) { return t === "earnings" ? earningsStack : t === "jobs" ? myJobsStack : t === "messages" ? messagesStack : null; }
  const screenDepth = tab === "profile" ? profileDepth(profileView) : (stackFor(tab) ? stackFor(tab).length - 1 : 0);
  const screenKey = tab === "profile" ? "profile:" + profileView : tab + ":" + screenDepth;
  const scrollMemory = useRef({});
  const [tabResetTick, setTabResetTick] = useState(0);
  const screenRef = useRef({ key: screenKey, tab, depth: screenDepth });
  const swipeLayerRef = useRef(null);
  const underlayRef = useRef(null);
  // The scrolling area of a screen: its .hp-scroll, or the first element
  // that scrolls vertically (the message thread).
  function scrollerIn(root) {
    if (!root) return null;
    const el = root.querySelector(".hp-scroll");
    if (el) return el;
    if (typeof window === "undefined" || !window.getComputedStyle) return null;
    for (const c of root.querySelectorAll("div")) {
      const oy = window.getComputedStyle(c).overflowY;
      if (oy === "auto" || oy === "scroll") return c;
    }
    return null;
  }
  function rememberScroll() {
    const el = scrollerIn(swipeLayerRef.current);
    if (el) scrollMemory.current[screenRef.current.key] = el.scrollTop;
  }
  // Every navigation starts from a tap, key press or swipe, so recording on
  // those (capture phase, before the app's own handlers run) always saves
  // the position of the screen being left.
  useEffect(() => {
    if (typeof document === "undefined") return;
    const evs = ["pointerdown", "touchstart", "mousedown", "click", "keydown"];
    evs.forEach(ev => document.addEventListener(ev, rememberScroll, true));
    document.addEventListener("scroll", rememberScroll, true);
    return () => {
      evs.forEach(ev => document.removeEventListener(ev, rememberScroll, true));
      document.removeEventListener("scroll", rememberScroll, true);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  // Before paint, so nothing visibly jumps. Screens share scroll container
  // elements, so React can reuse one between screens; a new screen has to
  // be reset to the top explicitly.
  React.useLayoutEffect(() => {
    const prev = screenRef.current;
    screenRef.current = { key: screenKey, tab, depth: screenDepth };
    const isBack = prev.tab === tab && screenDepth < prev.depth;
    const el = scrollerIn(swipeLayerRef.current);
    if (!el) return;
    el.scrollTop = isBack ? (scrollMemory.current[screenKey] || 0) : 0;
  }, [screenKey, tabResetTick]);

  /* ── Interactive swipe-back — the same gesture as the Customer app.
     Drag right from the left edge: the screen follows the finger and the
     previous screen shows underneath (slight parallax and dim, like iOS).
     Pause to peek, drag back to cover it again. Release past ~35% of the
     width (or with a quick flick) to finish; otherwise it slides back.
     Finishing calls the screen's own Back action, the same one its ‹ button
     uses, exactly once. ── */
  const EDGE_ZONE_PX = 24;
  const EDGE_COMMIT_PROGRESS = 0.35;  // past ~35% of the width
  const EDGE_COMMIT_VELOCITY = 0.55;  // px/ms: a quick flick finishes even if short
  const EDGE_SETTLE_MS = 280;
  const IDLE_EDGE = { phase: "idle", dragX: 0, width: 390, settleTo: 0, dest: null, destKey: null };
  const [edgeBack, setEdgeBack] = useState(IDLE_EDGE);
  const edgeRef = useRef({ phase: "idle" });
  const edgeTimer = useRef(null);
  // The visible screen registers its Back action while it renders (see
  // swipeBackHandlers); the previous screen drawn underneath does not.
  const backActionRef = useRef(null);
  const renderingUnderlay = useRef(false);
  const backDestRef = useRef(null);
  function backDestination() {
    if (tab === "profile") {
      const p = PROFILE_PARENT[profileView];
      return p ? { view: p, key: "profile:" + p } : null;
    }
    const s = stackFor(tab);
    return s && s.length > 1 ? { view: s[s.length - 2], key: tab + ":" + (s.length - 2) } : null;
  }
  function renderTabView(view) {
    if (tab === "earnings") return earningsScreen(view);
    if (tab === "jobs") return jobsScreen(view);
    if (tab === "messages") return messagesScreen(view);
    if (tab === "profile") return profileScreen(view);
    return null;
  }
  function prefersReducedMotion() {
    try { return typeof window !== "undefined" && window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches; } catch (e) { return false; }
  }
  function edgeNow() { return typeof performance !== "undefined" ? performance.now() : Date.now(); }
  function settleEdgeBack(to) {
    const g = edgeRef.current;
    if (g.phase !== "tracking" && g.phase !== "dragging") return;
    if (g.phase === "tracking") { edgeRef.current = { phase: "idle" }; setEdgeBack(IDLE_EDGE); return; }
    edgeRef.current = { ...g, phase: "settling" };
    setEdgeBack(e => ({ ...e, phase: "settling", settleTo: to }));
    clearTimeout(edgeTimer.current);
    edgeTimer.current = setTimeout(() => {
      const onBack = to === 1 ? g.onBack : null;
      edgeRef.current = { phase: "idle" };
      setEdgeBack(IDLE_EDGE);
      if (onBack) onBack();
    }, prefersReducedMotion() ? 0 : EDGE_SETTLE_MS);
  }
  useEffect(() => () => clearTimeout(edgeTimer.current), []);
  useEffect(() => {
    if (typeof document === "undefined") return;
    const onDown = e => {
      const g = edgeRef.current;
      // A second finger (pinch) cancels a swipe in progress.
      if (!e.isPrimary || (g.phase !== "idle" && e.pointerId !== g.pointerId)) { settleEdgeBack(0); return; }
      if (g.phase !== "idle") return; // still finishing the last swipe
      if (e.pointerType === "mouse" && e.button !== 0) return;
      const layer = swipeLayerRef.current;
      const onBack = backActionRef.current, dest = backDestRef.current;
      if (!layer || !onBack || !dest || !layer.contains(e.target)) return;
      const r = layer.getBoundingClientRect();
      if (e.clientX - r.left > EDGE_ZONE_PX || e.clientX < r.left) return;
      if (swipeBackBlocked(e.target)) return;
      edgeRef.current = { phase: "tracking", pointerId: e.pointerId, startX: e.clientX, startY: e.clientY, lastX: e.clientX, lastT: edgeNow(), vx: 0, dragX: 0, width: r.width || 390, onBack };
      setEdgeBack({ phase: "tracking", dragX: 0, width: r.width || 390, settleTo: 0, dest: dest.view, destKey: dest.key });
    };
    const onMove = e => {
      const g = edgeRef.current;
      if ((g.phase !== "tracking" && g.phase !== "dragging") || e.pointerId !== g.pointerId) return;
      const dx = e.clientX - g.startX, dy = e.clientY - g.startY, t = edgeNow();
      if (g.phase === "tracking") {
        if (Math.abs(dx) > 10 && Math.abs(dx) > Math.abs(dy)) {
          // Direction locked on this move: measure speed from here, not from
          // the touch-down point, or the first reading is inflated.
          const dragX = Math.max(0, Math.min(g.width, dx));
          edgeRef.current = { ...g, phase: "dragging", lastX: e.clientX, lastT: t, dragX };
          setEdgeBack(s => ({ ...s, phase: "dragging", dragX }));
        } else if (Math.abs(dy) > 10) {
          // Mostly vertical: it's a scroll. Hand it to the page.
          edgeRef.current = { phase: "idle" };
          setEdgeBack(IDLE_EDGE);
        }
        return;
      }
      if (e.cancelable) e.preventDefault();
      const vx = (e.clientX - g.lastX) / Math.max(1, t - g.lastT);
      const dragX = Math.max(0, Math.min(g.width, dx));
      edgeRef.current = { ...g, lastX: e.clientX, lastT: t, vx, dragX };
      setEdgeBack(s => ({ ...s, dragX }));
    };
    const onUp = e => {
      const g = edgeRef.current;
      if ((g.phase !== "tracking" && g.phase !== "dragging") || e.pointerId !== g.pointerId) return;
      if (g.phase === "tracking") { settleEdgeBack(0); return; }
      const progress = g.dragX / g.width;
      // Moving back toward the edge on release means "never mind".
      const commit = (progress >= EDGE_COMMIT_PROGRESS && g.vx > -0.3) || g.vx >= EDGE_COMMIT_VELOCITY;
      settleEdgeBack(commit ? 1 : 0);
    };
    // The browser took the touch over (scroll or pinch): slide back, never go back.
    const onCancel = e => { const g = edgeRef.current; if (e.pointerId === g.pointerId) settleEdgeBack(0); };
    document.addEventListener("pointerdown", onDown);
    document.addEventListener("pointermove", onMove, { passive: false });
    document.addEventListener("pointerup", onUp);
    document.addEventListener("pointercancel", onCancel);
    return () => {
      document.removeEventListener("pointerdown", onDown);
      document.removeEventListener("pointermove", onMove);
      document.removeEventListener("pointerup", onUp);
      document.removeEventListener("pointercancel", onCancel);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  // The previous screen underneath shows where it was scrolled.
  React.useLayoutEffect(() => {
    if (!edgeBack.destKey) return;
    const el = scrollerIn(underlayRef.current);
    if (el) el.scrollTop = scrollMemory.current[edgeBack.destKey] || 0;
  }, [edgeBack.destKey]);

  // A swipe never starts in a text field, in anything that scrolls
  // sideways, in the Earnings chart (it has its own swipe), in an element
  // that handles its own touches (touch-action: none), or in an element
  // marked data-no-swipe-back.
  function swipeBackBlocked(target) {
    for (let el = target; el && el.nodeType === 1; el = el.parentElement) {
      const tag = el.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return true;
      if (el.hasAttribute && (el.hasAttribute("data-no-swipe-back") || el.hasAttribute("data-earnings-chart"))) return true;
      if ((el.style && el.style.touchAction === "none") || /touch-action:\s*none/.test(el.getAttribute("style") || "")) return true;
      if (el.scrollWidth > el.clientWidth + 1 && typeof window !== "undefined" && window.getComputedStyle) {
        // Only rows that scroll sideways (not the vertical page scroller,
        // whose overflow-x also computes to "auto").
        const cs = window.getComputedStyle(el);
        const scrollsX = cs.overflowX === "auto" || cs.overflowX === "scroll";
        const scrollsY = cs.overflowY === "auto" || cs.overflowY === "scroll";
        if (scrollsX && !scrollsY) return true;
      }
    }
    return false;
  }
  // A screen with a Back action calls this while rendering, passing the same
  // function its ‹ button uses; the edge swipe above calls it on release.
  function swipeBackHandlers(onBack) {
    if (!renderingUnderlay.current) backActionRef.current = onBack;
    return { "data-swipe-back": "" };
  }

  function showToast(msg) {
    setToast(msg);
    if (toastTimer.current) clearTimeout(toastTimer.current);
    toastTimer.current = setTimeout(() => setToast(null), 2400);
  }
  useEffect(() => () => { if (toastTimer.current) clearTimeout(toastTimer.current); }, []);
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 30000);
    return () => clearInterval(id);
  }, []);
  // Live on-the-job timer — only ticks every second while a job is actually
  // in_progress, so idle browsing doesn't force a re-render every second.
  useEffect(() => {
    if (!activeJobs.some(j => j.status === "in_progress")) return;
    const id = setInterval(() => setClockTick(Date.now()), 1000);
    return () => clearInterval(id);
  }, [activeJobs]);

  // Live location while Driving to Job (pro_live_location.js, founder 2026-11-06).
  // One sending session for the assigned, backend-claimed en_route job; it is
  // fed by the existing watch below (no second watch). The point is sent only
  // through pro_update_live_location and kept nowhere else.
  const liveSenderRef = useRef(null);
  const lastPositionRef = useRef(null); // latest device fix, memory only; dropped on deny / watch end / sign-out
  const [liveRestartTick, setLiveRestartTick] = useState(0); // bumped when a sign-out failed
  // 0037 sharing sessions (pro_live_session.js): start only after this device's
  // Driving to Job, resume only from the Resume tap, a restart continues a stored
  // session (Keychain / Keystore in the native app, memory in the browser).
  const [liveSession, setLiveSession] = useState({ jobId: null, phase: "idle", reason: null });
  const liveSessionRef = useRef(null);
  if (liveSessionRef.current == null) {
    liveSessionRef.current = havenCreateLiveSessionController({
      store: havenCreateLiveSessionStore(havenIsNativeApp() ? havenNativePlugin("SecureStorage") : null),
      start: proStartLiveLocation,
      resume: proResumeLiveLocation,
      stop: proStopLiveLocation,
      onChange: snap => setLiveSession(snap),
      onNotFound: () => { if (reloadActiveJobsRef.current) reloadActiveJobsRef.current(); },
    });
  }
  const [nativeNotificationsOff, setNativeNotificationsOff] = useState(havenNativeNotificationsAreOff());
  useEffect(() => havenOnNativeNotificationsChange(setNativeNotificationsOff), []);
  const [liveShare, setLiveShare] = useState({ jobId: null, state: "off" }); // off | sharing | stopped
  const [locationDenied, setLocationDenied] = useState(false);
  const liveShareJob = authSession ? activeJobs.find(j => havenLiveShareEligible(j, !!getSupabaseConfig())) : null;
  const liveShareJobId = liveShareJob ? String(liveShareJob.id) : null;
  const liveUserId = authSession ? (authSession.id || null) : null;
  function stopLiveSharing() {
    if (liveSenderRef.current) { liveSenderRef.current.stop(); liveSenderRef.current = null; }
    setLiveShare({ jobId: null, state: "off" });
  }
  // The session follows the signed-in Pro and their en-route job. A job that
  // leaves en_route or is taken away ends its session (the server already did).
  useEffect(() => {
    const ctl = liveSessionRef.current;
    ctl.setUser(liveUserId);
    ctl.setJob(liveShareJobId);
  }, [liveUserId, liveShareJobId, liveRestartTick]);
  const liveSessionId = liveShareJobId ? liveSessionRef.current.sessionFor(liveShareJobId) : null;
  // One sender per session id: a resume (new id) gets a new sender.
  useEffect(() => {
    if (!liveShareJobId || !liveSessionId || locationDenied) { stopLiveSharing(); return; } // no session or no permission: nothing is sent
    const cur = liveSenderRef.current;
    if (cur && cur.jobId === liveShareJobId && cur.sessionId === liveSessionId) return;
    stopLiveSharing();
    if (HAVEN_NATIVE_SPIKE_DIAGNOSTICS) havenDiagReset();
    const sid = liveSessionId, jid = liveShareJobId;
    const send = (jobId, fix) => sendProLiveLocation(jobId, sid, fix);
    const sender = havenCreateLiveSender(jid, {
      send: HAVEN_NATIVE_SPIKE_DIAGNOSTICS ? havenDiagWrapSend(send) : send,
      onStop: (code, res) => {
        // A real server refusal: this session is over. The session controller
        // decides whether the Pro sees Resume (session_stopped, expiry) or not
        // (the job is no longer theirs / en_route). The background watch ends too
        // (Quagon V2); a foreground-only watch keeps the "I've Arrived" check
        // working until the job leaves en_route.
        if (liveSenderRef.current === sender) liveSenderRef.current = null;
        setLiveShare({ jobId: jid, state: "stopped" });
        liveSessionRef.current.senderStopped(code, res);
      },
    });
    sender.sessionId = sid;
    liveSenderRef.current = sender;
    setLiveShare({ jobId: jid, state: "sharing" });
    // Start from a fix that arrived just before this session existed (e.g. the fix
    // that showed permission is back), only if it is under 30 s old.
    const last = lastPositionRef.current;
    if (last && typeof last.timestamp === "number" && Date.now() - last.timestamp < 30000) sender.onPosition(last);
  }, [liveShareJobId, liveSessionId, locationDenied, liveRestartTick]);
  useEffect(() => () => { if (liveSenderRef.current) liveSenderRef.current.stop(); }, []);

  // Live location — only watched while a job is actually en_route, to gate
  // "I've Arrived", power real turn-by-turn directions and, for an assigned
  // backend job, feed the live-location sender above. If the device or the
  // job has no coordinates, arrival stays closed. Missing coordinates are not
  // inside the radius. Not stopped when the app is hidden: it runs for as long
  // as the operating system keeps delivering positions. Signed out: no watch
  // (sign-out also ends it directly, see endLocationWatch).
  const locationWatchRef = useRef(null);
  const locationGeoRef = useRef(null); // the API the current watch was started on
  function endLocationWatch() {
    const geo = locationGeoRef.current;
    if (locationWatchRef.current != null && geo) geo.clearWatch(locationWatchRef.current);
    locationWatchRef.current = null;
    locationGeoRef.current = null;
    lastPositionRef.current = null;
    setProLiveLocation(null);
  }
  const signedInId = authSession ? (authSession.id || "signed-in") : null;
  // Background tracking only while this Pro's location is actually being
  // shared for a job: not for a SIM job, not after the server ended sharing,
  // not without permission. Otherwise the watch is foreground-only.
  const wantBackgroundLocation = !!liveShareJobId && !locationDenied && liveSession.jobId === liveShareJobId
    && (liveSession.phase === "starting" || liveSession.phase === "resuming" || liveSession.phase === "sharing");
  // After a permission denial the watch stays off until the Pro comes back to
  // the app (they may have changed the setting), so a denied Android plugin
  // can't keep a "Sharing…" notification up (Quagon V5).
  useEffect(() => {
    if (!locationDenied || typeof document === "undefined") return undefined;
    const onVisible = () => { if (document.visibilityState !== "hidden") setLocationDenied(false); };
    document.addEventListener("visibilitychange", onVisible);
    return () => document.removeEventListener("visibilitychange", onVisible);
  }, [locationDenied]);
  // The watch depends only on whether a job is en route, not on the job list
  // itself: a note, a photo or a live job update on another job must not
  // remove and re-add the native background watcher (integration, #76 + #77).
  const hasEnRouteJob = activeJobs.some(j => j.status === "en_route");
  useEffect(() => {
    // native app: background-capable plugin while sharing; otherwise (and in the
    // browser) the standard web location API
    const geo = havenLocationApi({ background: wantBackgroundLocation });
    if (!signedInId || locationDenied || !hasEnRouteJob || !geo) return;
    const watchId = geo.watchPosition(
      pos => {
        if (locationWatchRef.current !== watchId) return; // ended (sign-out): ignore late positions
        lastPositionRef.current = pos;
        if (HAVEN_NATIVE_SPIKE_DIAGNOSTICS) havenDiagFix(); // counts only, never the point
        setLocationDenied(false);
        setProLiveLocation({ lat: pos.coords.latitude, lng: pos.coords.longitude });
        if (liveSenderRef.current) liveSenderRef.current.onPosition(pos);
      },
      err => {
        if (locationWatchRef.current !== watchId) return;
        setProLiveLocation(null);
        if (err && err.code === 1) {
          // PERMISSION_DENIED (from the start or revoked while sharing): stop the
          // sender first (drops its cached fix), end the watch itself, then say
          // so. Nothing is sent; the watch comes back when the Pro returns.
          if (liveSenderRef.current) { liveSenderRef.current.stop(); liveSenderRef.current = null; }
          // 0037: a revoke ends the session (stop RPC, stored id deleted). When
          // permission returns nothing restarts it: the Pro sees Resume.
          liveSessionRef.current.stopSharing("permission");
          geo.clearWatch(watchId);
          locationWatchRef.current = null;
          locationGeoRef.current = null;
          lastPositionRef.current = null;
          setLiveShare({ jobId: null, state: "off" });
          setLocationDenied(true);
        }
      },
      { enableHighAccuracy: true, maximumAge: 10000, timeout: 10000 }
    );
    locationWatchRef.current = watchId;
    locationGeoRef.current = geo;
    return () => {
      if (locationWatchRef.current === watchId) { geo.clearWatch(watchId); locationWatchRef.current = null; locationGeoRef.current = null; lastPositionRef.current = null; }
    };
  }, [hasEnRouteJob, signedInId, wantBackgroundLocation, locationDenied, liveRestartTick]);

  // Tap the status bar to scroll to the top (same as Haven Customer). iOS
  // scrolls the page, not the app's inner scroll areas, when the status bar
  // is tapped. The page is one pixel taller than the screen and kept
  // scrolled down by that pixel; when it lands at 0 (the tap), the visible
  // screen scrolls to the top and the pixel is re-armed. Never while typing
  // (iOS also scrolls the page to show the keyboard).
  useEffect(() => {
    if (typeof window === "undefined" || typeof document === "undefined") return;
    let armed = false, timer = null;
    const se = () => document.scrollingElement || document.documentElement;
    const arm = () => {
      const canScroll = se().scrollHeight > window.innerHeight;
      if (canScroll && window.scrollY < 1) window.scrollTo(0, 1);
      armed = canScroll && window.scrollY >= 1;
    };
    const typing = () => { const a = document.activeElement; return !!a && (a.tagName === "INPUT" || a.tagName === "TEXTAREA" || a.tagName === "SELECT"); };
    const onScroll = () => {
      if (armed && window.scrollY <= 0) {
        armed = false;
        if (!typing()) {
          document.querySelectorAll("[data-swipe-foreground] .hp-scroll").forEach(el => {
            if (el.scrollTop > 0) {
              try { el.scrollTo({ top: 0, behavior: prefersReducedMotion() ? "auto" : "smooth" }); } catch (e) { el.scrollTop = 0; }
            }
          });
        }
        clearTimeout(timer); timer = setTimeout(arm, 400);
      }
    };
    const t0 = setTimeout(arm, 600);
    window.addEventListener("scroll", onScroll, { passive: true });
    window.addEventListener("resize", arm);
    return () => { clearTimeout(t0); clearTimeout(timer); window.removeEventListener("scroll", onScroll); window.removeEventListener("resize", arm); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function isNearJob(job) {
    // Arrival uses only the assigned-destination point; locked without one.
    const point = assignedPoint(job);
    if (!proLiveLocation || !point) return false;
    return haversineMiles(proLiveLocation.lat, proLiveLocation.lng, point.lat, point.lng) <= ARRIVAL_THRESHOLD_MI;
  }

  /* ── Eligibility pipeline: geography (unconditional) -> work categories
     -> travel radius -> Emergency-only toggle. Grouping by category is
     the board's own structure, not a separate filter step. ── */
  const proState = stateOf(homeCity || "");
  const categoryPassed = availableJobs.filter(j => workCategories.has(j.category));
  // Stored radius is the authority for backend jobs. City/state is not.
  // A missing distance is outside the radius. Simulated cards still use the
  // state label so a short fake distance in another state stays hidden.
  const eligibleJobs = categoryPassed.filter(j => {
    if (j.distanceMi == null || !Number.isFinite(Number(j.distanceMi)) || !(Number(j.distanceMi) <= travelRadius)) return false;
    if (j.radiusCheckedOnServer) return true;
    const city = j.city || "";
    if (!city || !homeCity) return false;
    return stateOf(city) === proState;
  });
  const boardJobs = eligibleJobs.filter(j => !emergencyOnly || j.emergency);

  // Sections ordered by sectionOrder — defaults to the pro's own
  // work-category order, but is directly reorderable via tap-and-hold on
  // a section header, so the board can match how each pro actually works.
  const boardSections = sectionOrder
    .filter(name => workCategories.has(name))
    .map(name => CATEGORIES.find(c => c.name === name))
    .map(c => ({ ...c, jobs: boardJobs.filter(j => j.category === c.name) }))
    .filter(section => section.jobs.length > 0);

  function toggleSection(name) {
    setCollapsedSections(prev => {
      const next = new Set(prev);
      next.has(name) ? next.delete(name) : next.add(name);
      return next;
    });
  }

  function toggleCollapseAll() {
    const allNames = boardSections.map(s => s.name);
    const allCollapsed = allNames.length > 0 && allNames.every(n => collapsedSections.has(n));
    setCollapsedSections(allCollapsed ? new Set() : new Set(allNames));
  }

  function swapSections(nameA, nameB) {
    setSectionOrder(prev => {
      const next = [...prev];
      const iA = next.indexOf(nameA), iB = next.indexOf(nameB);
      if (iA === -1 || iB === -1) return prev;
      [next[iA], next[iB]] = [next[iB], next[iA]];
      return next;
    });
  }

  /* ── Tap-and-hold to reorder section headers. A short tap still
     collapses/expands; holding for ~450ms without much movement lifts
     the section, and dragging up/down swaps it with its visible
     neighbor each time the drag crosses a threshold. ── */
  function sectionTouchStart(e, name) {
    dragBaseY.current = e.touches[0].clientY;
    clearTimeout(longPressTimer.current);
    longPressTimer.current = setTimeout(() => {
      setDraggingSection(name);
      suppressNextClick.current = true;
    }, 450);
  }
  function sectionTouchMove(e, name) {
    const y = e.touches[0].clientY;
    if (draggingSection === name) {
      e.preventDefault(); // belt-and-suspenders on top of user-select:none — stops selection/scroll mid-drag
      const dy = y - dragBaseY.current;
      const visibleNames = boardSections.map(s => s.name);
      const idx = visibleNames.indexOf(name);
      if (dy > 56 && idx < visibleNames.length - 1) {
        swapSections(name, visibleNames[idx + 1]);
        dragBaseY.current = y;
      } else if (dy < -56 && idx > 0) {
        swapSections(name, visibleNames[idx - 1]);
        dragBaseY.current = y;
      }
    } else if (Math.abs(y - dragBaseY.current) > 10) {
      clearTimeout(longPressTimer.current); // moved before the long-press fired — treat as a scroll, not a hold
    }
  }
  function sectionTouchEnd() {
    clearTimeout(longPressTimer.current);
    setDraggingSection(null);
  }
  function sectionClick(name) {
    if (suppressNextClick.current) { suppressNextClick.current = false; return; }
    toggleSection(name);
  }

  /* ── Job lifecycle — status vocabulary and transition ownership follow
     HAVEN_JOB_CONTRACT.md §2/§5 exactly. "posted" (available) → "en_route"
     is the Accept transition itself; there is no separate accepted-but-
     not-driving status, per the contract's explicit rejection of that.
     materials_requested → in_progress | inspection_completed is
     customer-triggered per the contract — since there's no live Customer
     App connection here, it's simulated: auto-resolves after a short
     delay, weighted toward approval, and every simulated resolution says
     so explicitly in its toast rather than pretending to be real. ── */
  async function acceptJob(job) {
    // Local/SIM guard — block when any active job exists across en_route/materials_requested/etc.
    if (hasBlockingActiveJob(activeJobs)) {
      showToast("Finish your current job to accept another.");
      return;
    }
    if (!marketplaceReady) {
      showToast(providerStepsOpen ? "Complete your Haven Pro verification before accepting jobs." : "Accepting jobs opens once verification and payouts are available.");
      setTab("profile");
      setProfileView("verificationCenter");
      return;
    }
    if (!online) { showToast("Go online to accept jobs"); return; }
    // If a backend is configured, claim there first and handle conflicts clearly
    const cfg = getSupabaseConfig();
    let backendClaimed = false;
    if (cfg && looksLikeUuid(job.id)) {
      if (acceptingJobId === job.id) return;
      setAcceptingJobId(job.id);
      try {
        const result = await claimJobOnSupabase(job);
        if (!result.ok) {
          if (result.conflict) {
            // Backend enforced one-active (or similar) — keep message crisp
            showToast("Finish your current job to accept another.");
          } else if (result.reason === "already_claimed") {
            showToast("This job was just taken by another pro.");
          } else {
            showToast("Unable to claim this job right now.");
          }
          // Best-effort refresh of posted jobs after a failed claim
          const refreshed = await fetchPostedJobsFromSupabase();
          if (Array.isArray(refreshed)) {
            const activeIds = new Set(activeJobsRef.current.map(j => j.id));
            const filtered = refreshed.filter(j => !activeIds.has(j.id));
            setAvailableJobs(filtered);
          }
          return;
        }
        backendClaimed = true;
        // Driving to Job succeeded on this device: the one automatic start (0037).
        liveSessionRef.current.claimSucceeded(job.id);
      } finally {
        setAcceptingJobId(null);
      }
    }
    // Local accept (SIM-only or after successful backend claim)
    setAvailableJobs(prev => prev.filter(j => j.id !== job.id));
    // No coordinates are copied from the board or the claim row (MAP-05 / 0030).
    const accepted = { ...job, lat: null, lng: null, status: "en_route", acceptedAt: Date.now(), jobNotes: "", beforePhoto: null, afterPhoto: null, backendClaimed };
    localJobChangeRef.current[String(job.id)] = Date.now(); // a read that started before the claim can't drop it
    setActiveJobs(prev => [...prev, accepted]);
    // Exact destination: once after a successful claim, from the assigned-destination RPC only.
    if (backendClaimed) requestDestination(accepted);
    setTab("jobs");
    setMyJobsStack([{ view: "detail", jobId: job.id }]);
    showToast(`Accepted — ${job.title}`);
  }

  // Live job updates: when this app last changed a job's status, so a server
  // read that started before that change can't walk it back.
  const localJobChangeRef = useRef({});
  function updateActiveJob(jobId, updates) {
    if (updates && Object.prototype.hasOwnProperty.call(updates, "status")) localJobChangeRef.current[String(jobId)] = Date.now();
    setActiveJobs(prev => prev.map(j => (j.id === jobId ? { ...j, ...updates } : j)));
  }
  // Arrival is a backend write for claimed jobs. Local status becomes arrived only
  // after the server row shows arrived (SIM jobs stay local-only).
  async function markArrived(jobId) {
    if (arrivingJobIdRef.current === jobId) return;
    const job = activeJobsRef.current.find(j => j.id === jobId);
    if (!job || job.status !== "en_route") return;
    if (isBackendClaimedJob(job)) {
      arrivingJobIdRef.current = jobId;
      setArrivingJobId(jobId);
      try {
        const result = await patchJobArrivedOnSupabase(job);
        if (!result.ok) {
          showToast("Couldn't confirm arrival. Try again.");
          return;
        }
      } finally {
        arrivingJobIdRef.current = null;
        setArrivingJobId(null);
      }
    }
    const current = activeJobsRef.current.find(j => j.id === jobId);
    if (!current || current.status !== "en_route") return;
    updateActiveJob(jobId, { status: "arrived", arrivedAt: Date.now() });
  }
  // diagnosing and in_progress require the backend to show arrived (or later) for claimed jobs.
  // On a backend-claimed UUID job the status is a PATCH. Local status moves only when the
  // returned row matches. A failed write keeps the prior status. SIM jobs stay local-only.
  async function advanceClaimedStatus(jobId, { fromStatuses, toStatus, gateToast, failToast, localUpdates }) {
    if (advancingJobIdRef.current === jobId) return;
    const job = activeJobsRef.current.find(j => j.id === jobId);
    if (!job || !fromStatuses.includes(job.status)) return;
    const fromStatus = job.status;
    advancingJobIdRef.current = jobId;
    setAdvancingJobId(jobId);
    try {
      const gate = await backendAllowsWorkAfterArrival(job);
      if (!gate.ok) {
        showToast(gateToast);
        return;
      }
      const afterGate = activeJobsRef.current.find(j => j.id === jobId);
      if (!afterGate || afterGate.status !== fromStatus) return;
      if (isBackendClaimedJob(afterGate)) {
        const result = await patchJobWorkStatusOnSupabase(afterGate, toStatus);
        if (!result.ok) {
          showToast(failToast);
          return;
        }
      }
      const current = activeJobsRef.current.find(j => j.id === jobId);
      if (!current || current.status !== fromStatus) return;
      updateActiveJob(jobId, typeof localUpdates === "function" ? localUpdates() : localUpdates);
    } finally {
      advancingJobIdRef.current = null;
      setAdvancingJobId(null);
    }
  }
  async function startDiagnosis(jobId) {
    await advanceClaimedStatus(jobId, {
      fromStatuses: ["arrived"],
      toStatus: "diagnosing",
      gateToast: "Confirm arrival before starting diagnosis.",
      failToast: "Couldn't start diagnosis. Try again.",
      localUpdates: () => ({ status: "diagnosing", diagnosingAt: Date.now() }),
    });
  }
  async function startWork(jobId) {
    await advanceClaimedStatus(jobId, {
      fromStatuses: ["arrived", "diagnosing"],
      toStatus: "in_progress",
      gateToast: "Confirm arrival before starting work.",
      failToast: "Couldn't start the job. Try again.",
      localUpdates: () => ({ status: "in_progress", workStartedAt: Date.now() }),
    });
  }

  function openMaterialsForm(jobId) {
    setMaterialsDraft({ jobId, items: [{ name: "", cost: "" }] });
    pushMyJobs({ view: "materials", jobId });
  }
  function cancelMaterialsForm() {
    setMaterialsDraft(null);
    popMyJobs();
  }
  async function submitMaterialsRequest() {
    if (!materialsDraft) return;
    const { jobId, items } = materialsDraft;
    const cleanItems = items.filter(it => it.name.trim() && Number(it.cost) > 0);
    if (cleanItems.length === 0) { showToast("Add at least one item with a cost"); return; }
    const totalCost = cleanItems.reduce((sum, it) => sum + Number(it.cost), 0);
    // Snapshot current job to decide backend behavior before we mutate local state
    const current = activeJobs.find(j => j.id === jobId);
    const cfg = getSupabaseConfig();
    const isBackendJob = !!current && !!cfg && looksLikeUuid(current.id) && !!current.backendClaimed;
    if (isBackendJob) {
      const synced = await bestEffortPatchMaterialsRequested(current, cleanItems, totalCost);
      if (!synced || !synced.ok) {
        showToast("Couldn't send the materials request. Try again.");
        return;
      }
    }
    updateActiveJob(jobId, { status: "materials_requested", materialsRequestedAt: Date.now(), pendingMaterialsRequest: { items: cleanItems, totalCost } });
    setMaterialsDraft(null);
    popMyJobs();
    showToast("Materials request sent — waiting on the customer");
    if (!isBackendJob) {
      // Local-only SIM — keep existing auto-resolution
      const timer = setTimeout(() => resolveMaterialsAuto(jobId), 4500);
      materialsTimers.current[jobId] = timer;
    }
  }

  /* ── Receipt submission — the actual reimbursement gate. Approval only
     authorized the purchase; the pro must submit a receipt-verified real
     cost before anything is credited, per the corrected materials flow. ── */
  function openReceiptForm(jobId) {
    const job = activeJobs.find(j => j.id === jobId);
    const estimate = job && job.pendingMaterialsRequest ? job.pendingMaterialsRequest.totalCost : "";
    setReceiptDraft({ jobId, cost: estimate ? String(estimate) : "", photo: null });
    pushMyJobs({ view: "receipt", jobId });
  }
  function cancelReceiptForm() {
    setReceiptDraft(null);
    popMyJobs();
  }
  async function submitReceipt() {
    if (submittingReceiptRef.current) return;
    if (!receiptDraft) return;
    const { jobId, cost, photo } = receiptDraft;
    if (!(Number(cost) > 0)) { showToast("Enter the actual amount you paid"); return; }
    if (!photo) { showToast("Attach a photo of the receipt"); return; }
    const job = activeJobsRef.current.find(j => j.id === jobId);
    submittingReceiptRef.current = true;
    try {
      // Receipt returns the job to in_progress. Claimed jobs stay blocked until the backend shows arrived.
      if (job) {
        const gate = await backendAllowsWorkAfterArrival(job);
        if (!gate.ok) {
          showToast("Confirm arrival before starting work.");
          return;
        }
      }
      const current = activeJobsRef.current.find(j => j.id === jobId) || job;
      // Snapshot before the PATCH so a poll that copies materials_reimbursed_cents
      // back onto the job cannot add the receipt amount a second time.
      const localUpdates = prevJobUpdatesForReceipt(current, Number(cost), photo);
      // Backend-claimed receipt: PATCH in_progress before any local advance.
      // A failed write leaves the job on materials_approved and keeps this form open.
      if (current && isBackendClaimedJob(current)) {
        if (current.status !== "materials_approved") {
          showToast("Couldn't submit the receipt. Try again.");
          return;
        }
        const reimbursedCents = Math.round(localUpdates.materialsReimbursed * 100);
        const extraFields = Number.isFinite(reimbursedCents) && reimbursedCents >= 0
          ? { materials_reimbursed_cents: reimbursedCents }
          : undefined;
        const result = await patchJobWorkStatusOnSupabase(current, "in_progress", extraFields);
        if (!result.ok) {
          showToast("Couldn't submit the receipt. Try again.");
          return;
        }
      }
      updateActiveJob(jobId, localUpdates);
      setReceiptDraft(null);
      popMyJobs();
      showToast("Receipt added. Your materials will be reimbursed in full. You can keep working on the job.");
    } finally {
      submittingReceiptRef.current = false;
    }
  }
  function prevJobUpdatesForReceipt(job, actualCost, photo) {
    const already = (job && job.materialsReimbursed) || 0;
    return {
      status: "in_progress",
      workStartedAt: (job && job.workStartedAt) || Date.now(),
      materialsReimbursed: already + actualCost,
      materialsReceiptPhoto: photo,
      pendingMaterialsRequest: null,
    };
  }

  /* ── Messaging customers isn't connected yet (HB-04): messages aren't
     stored or delivered, so the thread can't send, and nothing ever appears
     as if the customer wrote it. When job_messages is connected, sending
     goes there and replies come only from the customer. ── */
  const CUSTOMER_MESSAGING_CONNECTED = false;

  function sendSupportMessage() {
    const text = supportInput.trim();
    if (!text) return;
    setSupportMessages(prev => [...prev, { from: "pro", text, at: Date.now() }]);
    setSupportInput("");
    setTimeout(() => {
      const lower = text.toLowerCase();
      let reply = "Thanks for reaching out! This is a demo of Haven Support chat — a real team member will follow up here once this is connected to live support.";
      if (lower.includes("payout") || lower.includes("fee")) reply = "Your labor payout is fixed and shown before you accept. It's exactly what you receive, with no fee taken out. Tips are 100% yours, and materials you purchase are reimbursed in full.";
      else if (lower.includes("material")) reply = "After the customer approves your materials request, buy what's listed, then enter what you actually paid and add a photo of the receipt. You're reimbursed in full.";
      else if (lower.includes("categor")) reply = "You can update your Work Categories anytime from Profile — only jobs in your enabled categories show up on your board.";
      setSupportMessages(prev => [...prev, { from: "support", text: reply, at: Date.now() }]);
    }, 1400);
  }

  async function resolveMaterialsAuto(jobId) {
    delete materialsTimers.current[jobId];
    const job = activeJobsRef.current.find(j => j.id === jobId);
    if (!job || job.status !== "materials_requested") return; // job already moved on — nothing to resolve
    const approved = Math.random() < 0.7;
    if (approved) {
      // Approval authorizes the PURCHASE — it does not credit the estimate.
      // The pro still has to actually buy the materials and submit a
      // receipt-verified actual cost before anything is reimbursed.
      updateActiveJob(jobId, { status: "materials_approved" });
      showToast(`Customer approved materials for ${job.title} (simulated) — go ahead and purchase, then submit your receipt`);
    } else {
      const diagnosisPath = jobRequiresDiagnosis(job);
      let record = null;
      if (diagnosisPath) {
        const hasInspectionFee = (job.inspectionFee || 0) > 0;
        const fee = hasInspectionFee ? job.inspectionFee : INSPECTION_VISIT_FEE;
        record = await finalizeJob({ ...job, inspectionFee: fee }, "inspection_completed");
        if (!record) return;
        showToast(`Customer declined materials for ${job.title} (simulated) — Inspection Completed — Inspection Visit $${fee}`);
      } else {
        const convenienceFee = CONVENIENCE_FEE;
        record = await finalizeJob({ ...job, convenienceFee }, "materials_declined");
        if (!record) return;
        showToast(`Materials declined — job could not be completed — Convenience Fee $${convenienceFee}`);
      }
      setActiveJobs(prev => prev.filter(j => j.id !== jobId));
      setMyJobsStack([{ view: "list" }]);
    }
  }

  async function completeJob(jobId) {
    if (completingJobIdRef.current === jobId) return;
    const job = activeJobsRef.current.find(j => j.id === jobId);
    if (!job) return;
    completingJobIdRef.current = jobId;
    try {
      // Claimed jobs: await complete on the server before local history.
      // A failed write keeps the job active (still in_progress) and skips earnings.
      if (isBackendClaimedJob(job)) {
        const result = await patchJobCompleteOnSupabase(job);
        if (!result.ok) {
          showToast("Couldn't complete the job. Try again.");
          return;
        }
      }
      const current = activeJobsRef.current.find(j => j.id === jobId);
      if (!current) return;
      setActiveJobs(prev => prev.filter(j => j.id !== jobId));
      finalizeJob(current, "complete");
      setMyJobsStack([{ view: "list" }, { view: "jobComplete", jobId }]);
    } finally {
      completingJobIdRef.current = null;
    }
  }

  async function finalizeJob(job, finalStatus, syncOpts) {
    // No tip is invented (HB-02). A tip appears only once the backend records
    // a real one; until tips are connected, completed jobs carry none.
    const tipAmount = 0;
    const actualDurationMs = job.workStartedAt ? Date.now() - job.workStartedAt : null;
    const record = {
      id: job.id, category: job.category, title: job.title, city: job.city,
      status: finalStatus,
      payout: job.payout,
      inspectionFee: job.inspectionFee || 0,
      convenienceFee: job.convenienceFee || 0,
      tipAmount, tipStatus: tipAmount > 0 ? "paid" : "notAdded",
      materialsReimbursed: job.materialsReimbursed || 0,
      materialsReceiptPhoto: job.materialsReceiptPhoto || null,
      durationMin: job.durationMin,
      actualDurationMin: actualDurationMs != null ? Math.round(actualDurationMs / 60000) : null,
      actualDurationMs,
      jobNotes: job.jobNotes || "",
      beforePhoto: job.beforePhoto || null,
      afterPhoto: job.afterPhoto || null,
      completedAt: Date.now(),
    };
    // Decline terminals on a backend job must land before any local history.
    // A skipped write (no session) leaves the active job on screen.
    if ((finalStatus === "inspection_completed" || finalStatus === "materials_declined") && isBackendClaimedJob(job)) {
      const synced = await bestEffortPatchTerminalStatus(job, finalStatus, syncOpts);
      if (!synced || !synced.ok) {
        showToast("Couldn't update the job. Try again.");
        return null;
      }
      // Fees are server-owned: record what the server stored when it says.
      const srv = synced.row;
      if (srv && finalStatus === "inspection_completed" && typeof srv.inspection_fee_cents === "number") record.inspectionFee = Math.round(srv.inspection_fee_cents / 100);
      if (srv && finalStatus === "materials_declined" && typeof srv.convenience_fee_cents === "number") record.convenienceFee = Math.round(srv.convenience_fee_cents / 100);
    }
    setCompletedJobsHistory(prev => [...prev, record]);
    generateEarningsStatement(record);
    return record;
  }

  /* ── Job Earnings Statement — the canonical per-job financial record.
     Production shape: job finalizes -> backend creates this immutable
     record -> a server job renders a PDF -> a transactional email
     provider sends it -> delivery state is recorded. None of that backend
     exists here, so this simulates exactly those three steps (generated ->
     queued -> sent) without ever triggering a real email client, and never
     duplicates a statement for a job that already has one. */
  function generateEarningsStatement(record) {
    setEarningsStatements(prev => {
      if (prev.some(s => s.jobId === record.id)) return prev;
      const a = jobAmount(record);
      const statement = {
        id: `stmt_${record.id}`,
        jobId: record.id,
        proId: "demo-pro-alex",
        createdAt: Date.now(),
        financialSnapshot: { gross: a.gross, materials: a.materials, tip: a.tip, net: a.net, status: record.status },
        pdfUrl: null, // no real PDF generation in this prototype
        emailStatus: "pending",
        emailedAt: null,
      };
      return [...prev, statement];
    });
    setTimeout(() => {
      setEarningsStatements(prev => prev.map(s => (s.jobId === record.id && s.emailStatus === "pending" ? { ...s, emailStatus: "sent", emailedAt: Date.now() } : s)));
    }, 1500);
  }
  function resendEarningsStatement(jobId) {
    setEarningsStatements(prev => prev.map(s => (s.jobId === jobId ? { ...s, emailStatus: "pending" } : s)));
    showToast("Resending statement (simulated)");
    setTimeout(() => {
      setEarningsStatements(prev => prev.map(s => (s.jobId === jobId ? { ...s, emailStatus: "sent", emailedAt: Date.now() } : s)));
    }, 1200);
  }

  function openManageCategories() {
    setCategoriesDraft(new Set(workCategories));
    setProfileView("categories");
  }
  function saveCategories() {
    setWorkCategories(categoriesDraft);
    setProfileView("main");
    showToast("Work categories updated");
  }
  function cancelCategories() {
    setCategoriesDraft(null);
    setProfileView("main");
  }

  /* ── Identity Verification — production shape: Haven creates a session
     and hands off to the provider (Persona); it never decides "verified"
     itself. The visible ID/selfie steps are the CONCEPTUAL flow a hosted
     provider flow would show — submitting creates a provider session and
     waits. Only a DEV control (simulating the provider's webhook) can
     resolve it to a terminal state. ── */
  function startIdentityVerification() {
    setIdentityVerification(v => ({ ...v, status: "session_created", providerVerificationId: null }));
    setIdentityProgress({ idCaptured: false, selfieCaptured: false });
  }
  function submitIdentityVerification() {
    setIdentityVerification(v => ({ ...v, status: "pending", providerVerificationId: null }));
    // Waits here for a provider webhook — see the Dev Testing panel below.
  }
  function retryIdentityVerification() {
    setIdentityVerification({ provider: "persona", providerVerificationId: null, status: "not_started", verifiedAt: null, failureReasonCode: null, recheckAt: null });
    setIdentityProgress({ idCaptured: false, selfieCaptured: false });
  }
  /* Phase 1B A2: every Dev Testing action is a real server write. The new
     provider status is PATCHed into the tester's own profiles.pro_workspace
     first; the database (0024 profiles_guard_qa_fields) accepts it only for
     a founder-flagged tester. Local state changes only after the server
     accepts. A rejected or failed write changes nothing locally. */
  async function devCommitQaWorkspace(patch, label) {
    if (qaBusy) return false;
    if (!qaTester || !authSession || !authSession.id || accountSourceRef.current !== "auth") {
      showToast("QA tools need a signed-in tester account");
      return false;
    }
    if (typeof saveHavenProProfile !== "function") return false;
    setQaBusy(true);
    let res = null;
    try {
      // Only the QA-changed provider sections, merged into the server's workspace.
      res = await saveHavenProProfile(authSession.id, Object.assign({}, patch));
    } catch (e) {
      res = null;
    }
    setQaBusy(false);
    if (!res || !res.ok) {
      showToast("Haven didn't accept that QA change");
      return false;
    }
    if (profileBaselineRef.current && res.written) profileBaselineRef.current = Object.assign({}, profileBaselineRef.current, res.written);
    if (patch.identityVerification) setIdentityVerification(patch.identityVerification);
    if (patch.backgroundCheck) setBackgroundCheck(patch.backgroundCheck);
    if (patch.payoutAccount) setPayoutAccount(patch.payoutAccount);
    if (patch.taxProfile) setTaxProfile(patch.taxProfile);
    if (label) showToast(label);
    return true;
  }
  function devSetIdentityStatus(status) {
    const v = identityVerification || {};
    return devCommitQaWorkspace({ identityVerification: { ...v, status, verifiedAt: status === "verified" ? Date.now() : v.verifiedAt, failureReasonCode: status === "failed" ? "dev_simulated_mismatch" : null } }, "Identity set to " + status + " (QA, saved)");
  }

  /* ── Background Check — separate provider (Checkr) and separate consent
     step from identity. not_started and consent_required are distinct
     product/legal states: not_started means the pro hasn't begun;
     consent_required means screening is ready to proceed but the pro must
     review and authorize disclosures first — the consent UI only ever
     appears in that state, never earlier. "consider"/"disputed" exist
     because a real report isn't just pass/fail; Haven doesn't auto-resolve
     any of these. ── */
  function startBackgroundCheck() {
    setBackgroundCheck(v => ({ ...v, status: "consent_required" }));
  }
  function authorizeBackgroundCheck() {
    if (!backgroundConsent) { showToast("Check the consent box to authorize your background check"); return; }
    setBackgroundCheck(v => ({ ...v, status: "invited", providerReportId: null }));
    setTimeout(() => setBackgroundCheck(v => (v.status === "invited" ? { ...v, status: "pending" } : v)), 800);
    // Then waits for the provider's report — see the Dev Testing panel below.
  }
  function devSetBackgroundStatus(status) {
    const v = backgroundCheck || {};
    return devCommitQaWorkspace({ backgroundCheck: { ...v, status, clearedAt: status === "clear" ? Date.now() : v.clearedAt } }, "Background check set to " + status + " (QA, saved)");
  }

  /* ── Professional Credentials — uploading never auto-verifies. A
     credential becomes verification_available once it has enough
     structured data (number + jurisdiction) for an adapter to check;
     verifyProfessionalCredential() is the adapter seam a real per-type
     source (e.g. Florida DBPR for FL trade licenses) would plug into. ── */
  function openAddCredential(type) {
    setCredentialDraft({ type, name: "", jurisdiction: "", number: "", expiration: "" });
  }
  function saveCredential() {
    const d = credentialDraft;
    if (!d.name.trim()) { showToast("Enter a name or title for this credential"); return; }
    const hasVerifiableData = !!(d.number.trim() && d.jurisdiction.trim());
    setCredentials(prev => [...prev, {
      id: `cred${Date.now()}`, type: d.type, name: d.name.trim(), jurisdiction: d.jurisdiction.trim(), number: d.number.trim(), expiration: d.expiration.trim(),
      status: hasVerifiableData ? "verification_available" : "self_reported", verificationSource: null, verifiedAt: null, expiresAt: null, providerReference: null,
    }]);
    setCredentialDraft(null);
    showToast("Credential added — self-reported until verified");
  }
  function removeCredential(id) { setCredentials(prev => prev.filter(c => c.id !== id)); }
  /* Adapter seam: in production this calls the real per-type/jurisdiction
     verification source. Today it just moves the credential to "pending"
     and waits — the actual result only ever comes from the Dev Testing
     panel, simulating that adapter's response. */
  function verifyProfessionalCredential(id) {
    setCredentials(prev => prev.map(c => (c.id === id ? { ...c, status: "pending" } : c)));
  }
  /* Phase 1B A2: the credential-source Dev Testing panel is removed.
     Credentials are not stored on the server yet, so a simulated result
     could only be a local-only advancement. */

  /* ── Payout Setup — Stripe-Connect-style: Haven never collects raw bank
     details or auto-enables an account. "Set Up Payouts" conceptually
     redirects to the provider's hosted onboarding; it comes back pending
     until the provider's webhook (simulated via Dev Testing) says enabled. ── */
  function startPayoutSetup() {
    setPayoutAccount(v => ({ ...v, status: "pending", providerAccountId: null, requirementsDue: [] }));
  }
  function devSetPayoutStatus(status) {
    const v = payoutAccount || {};
    return devCommitQaWorkspace({ payoutAccount: {
      ...v, status,
      payoutsEnabled: status === "enabled",
      requirementsDue: status === "enabled" ? [] : v.requirementsDue,
      last4: v.last4 || null, // never invent bank digits
    } }, "Payouts set to " + status + " (QA, saved)");
  }

  /* ── Tax Information — no TIN is ever collected, only status + safe
     fields. Submitting conceptually hands off to the tax provider; it
     doesn't self-verify. ── */
  function openTaxInfo() {
    setTaxDraft({ legalName: taxLegalName, classification: taxClassification });
    setProfileView("taxInfo");
  }
  function submitTaxInfo() {
    if (!taxDraft.legalName.trim()) { showToast("Enter your legal name"); return; }
    setTaxLegalName(taxDraft.legalName.trim());
    setTaxClassification(taxDraft.classification);
    if (providerStepsOpen) setTaxProfile(v => ({ ...v, status: "pending", providerReference: null }));
    setTaxDraft(null);
    setProfileView("main");
    showToast(providerStepsOpen ? "Saved — waiting on tax verification" : "Saved on this device. Tax verification isn't available yet.");
  }
  function cancelTaxInfo() { setTaxDraft(null); setProfileView("main"); }
  function devSetTaxStatus(status) {
    const v = taxProfile || {};
    return devCommitQaWorkspace({ taxProfile: { ...v, status } }, "Tax status set to " + status + " (QA, saved)");
  }
  /* Dev shortcut, tester only: writes the four provider results to the
     tester's own profile on the server, then mirrors them locally. Does not
     change the account, name, city, categories, or onboarding. */
  function devJumpToMarketplaceReady() {
    const now = Date.now();
    const pa = payoutAccount || {};
    return devCommitQaWorkspace({
      identityVerification: { ...(identityVerification || {}), status: "verified", verifiedAt: now, failureReasonCode: null },
      backgroundCheck: { ...(backgroundCheck || {}), status: "clear", clearedAt: now },
      payoutAccount: { ...pa, status: "enabled", payoutsEnabled: true, requirementsDue: [], last4: pa.last4 || null },
      taxProfile: { ...(taxProfile || {}), status: "verified" },
    }, "Marketplace Ready (QA, saved)");
  }

  function openEditProfile() {
    setEditDraft({ firstName, lastName, about, homeCity, avatarEmoji, avatarPhoto });
    setProfileView("edit");
  }
  async function saveEditProfile() {
    if (!editDraft) return;
    // Phase 1B: a new city is accepted only if it resolves to a point. If it
    // doesn't, nothing is saved, the form stays open, and the profile keeps
    // the previous city and point.
    const nextCity = String(editDraft.homeCity || "").trim();
    if (nextCity && nextCity !== String(homeCity || "").trim() && typeof havenCheckOperatingCity === "function") {
      let found = false;
      try { found = await havenCheckOperatingCity(nextCity); } catch (e) { found = false; }
      if (!found) {
        showToast(HAVEN_GEOCODE_FAILED_COPY);
        return;
      }
    }
    // Phase 1B follow-up: save from the form, so a failed save keeps it open
    // with the edits and a Retry (which reads the server again, then saves).
    const draft = editDraft;
    if (profileSaveBusy) return;
    setProfileSaveBusy(true);
    let res = null;
    try {
      res = await saveProfileNow({ firstName: draft.firstName, lastName: draft.lastName, about: draft.about, homeCity: draft.homeCity, avatarEmoji: draft.avatarEmoji });
    } finally {
      setProfileSaveBusy(false);
    }
    if (!res || !res.ok) {
      if (res && res.geocodeFailed && !res.readFailed) { setProfileSaveError(null); showToast(HAVEN_GEOCODE_FAILED_COPY); return; }
      setProfileSaveError({ where: "edit", message: profileSaveErrorFor(res) });
      return;
    }
    setProfileSaveError(null);
    if (res.written && Object.prototype.hasOwnProperty.call(res.written, "operatingLat")) {
      setOperatingLat(res.written.operatingLat);
      setOperatingLng(res.written.operatingLng);
    }
    setFirstName(editDraft.firstName);
    setLastName(editDraft.lastName);
    setAbout(editDraft.about);
    setHomeCity(editDraft.homeCity);
    setAvatarEmoji(editDraft.avatarEmoji);
    setAvatarPhoto(editDraft.avatarPhoto);
    setEditDraft(null);
    setProfileView("main");
    showToast("Profile updated");
  }
  function cancelEditProfile() {
    setProfileSaveError(null);
    setEditDraft(null);
    setProfileView("main");
  }

  /* ── Bottom navigation ───────────────────────────────────────────── */
  function bottomNav() {
    const items = [
      { key: "home", label: "Home", icon: "🏠" },
      { key: "jobs", label: "My Jobs", icon: "🧰" },
      { key: "earnings", label: "Earnings", icon: "💰" },
      { key: "messages", label: "Messages", icon: "💬" },
      { key: "profile", label: "Profile", icon: "👷" },
    ];
    return (
      <div
        style={{
          // Fixed within the app frame so it never scrolls off-screen
          position: "absolute",
          left: 0,
          right: 0,
          bottom: 0,
          zIndex: 30,
          display: "flex",
          borderTop: `1px solid ${T.bd}`,
          background: T.w,
          // Sits low like native iOS tab bars (e.g. Instagram): icons ~52pt
          // above the screen edge on Face ID iPhones, labels still clear of
          // the home indicator. 6px minimum on phones without an inset.
          padding: "6px 4px max(6px, calc(env(safe-area-inset-bottom) - 12px))",
        }}
      >
        {items.map(it => {
          const active = tab === it.key;
          return (
            <button
              key={it.key}
              className="hp-tab-btn"
              onClick={() => goTab(it.key)}
              style={{ flex: 1, display: "flex", flexDirection: "column", alignItems: "center", gap: 2, padding: "5px 0" }}
            >
              <span style={{ fontSize: 20, opacity: active ? 1 : 0.55, filter: active ? "none" : "grayscale(35%)" }}>{it.icon}</span>
              <span style={{ fontSize: 11, fontWeight: active ? 700 : 500, color: active ? T.pg : T.tm, fontFamily: FONT }}>{it.label}</span>
            </button>
          );
        })}
      </div>
    );
  }

  function pill(label, icon, active, onClick, key) {
    return (
      <button
        key={key}
        className="hp-chip"
        onClick={onClick}
        style={{
          flexShrink: 0, display: "flex", alignItems: "center", gap: 6, padding: "8px 13px", borderRadius: 12,
          border: `1.5px solid ${active ? T.pg : T.bd}`, background: active ? T.pgt : T.w, cursor: "pointer", fontFamily: FONT,
        }}
      >
        {icon && <span style={{ fontSize: 13 }}>{icon}</span>}
        <span style={{ fontSize: 12.5, fontWeight: 700, color: active ? T.pgd : T.ts, whiteSpace: "nowrap" }}>{label}</span>
      </button>
    );
  }

  function emptyStateInfo() {
    if (workCategories.size === 0) {
      return { icon: "🗂️", title: "No categories selected", subtitle: "Choose the types of work you want to see.", ctaLabel: "Choose Categories", cta: () => { setTab("profile"); openManageCategories(); } };
    }
    if (categoryPassed.length === 0) {
      return { icon: "📭", title: "No jobs available", subtitle: "No jobs are available in your area right now." };
    }
    if (eligibleJobs.length === 0) {
      return { icon: "📍", title: "Outside your travel radius", subtitle: "No matching jobs are currently within your travel radius." };
    }
    return { icon: "🚨", title: "No emergency jobs", subtitle: "No emergency jobs are available in your area right now." };
  }

  /* ── Compact Trade Board job card — smaller than a hero card so several
     fit per category section, but still leads with the exact labor payout
     and never hides the Inspection Visit line. ── */
  function tradeBoardCard(job) {
    const diagnosis = jobRequiresDiagnosis(job);
    const blockedLabel = hasBlockingActiveJob(activeJobs) ? "Finish Current Job First" : !marketplaceReady ? (providerStepsOpen ? "Complete Verification" : "Verification Not Available Yet") : !online ? "Go Online to Accept" : null;
    const disabled = !!blockedLabel || acceptingJobId === job.id;
    return (
      <div key={job.id} style={{ background: T.w, borderRadius: 16, padding: 14, marginBottom: 8, border: `1px solid ${T.bd}` }}>
        {(job.emergency || diagnosis) && (
          <div style={{ display: "flex", gap: 6, marginBottom: 8, flexWrap: "wrap" }}>
            {job.emergency && <span style={{ fontSize: 11, fontWeight: 700, color: T.emTx, background: T.emBg, border: `1px solid ${T.emBd}`, borderRadius: 9, padding: "5px 9px" }}>🚨 Emergency</span>}
            {diagnosis && <span style={{ fontSize: 11, fontWeight: 700, color: T.dxTx, background: T.dxBg, border: `1px solid ${T.dxBd}`, borderRadius: 9, padding: "5px 9px" }}>🔍 Diagnosis Required</span>}
          </div>
        )}
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", marginBottom: 6 }}>
          <div style={{ minWidth: 0 }}>
            <div style={{ fontSize: 14, fontWeight: 800, color: T.tx, fontFamily: FONT }}>{job.title}</div>
            {(() => {
              const parts = [];
              // PRO-B30 / FE-08: city + the server's distance (no exact location before acceptance).
              const place = [job.city, job.distanceMi != null ? `${Number(job.distanceMi).toFixed(1)} mi` : null].filter(Boolean).join(" · ");
              if (place) parts.push(`📍 ${place}`);
              if (job.durationMin != null) parts.push(`⏱ ~${job.durationMin} min`);
              return parts.length > 0
                ? <div style={{ fontSize: 11.5, fontWeight: 500, color: T.ts, fontFamily: FONT, marginTop: 1 }}>{parts.join(" · ")}</div>
                : null;
            })()}
          </div>
          {job.payout != null && (
            <div style={{ fontSize: 21, fontWeight: 900, color: T.pg, fontFamily: FONT, letterSpacing: -0.4, flexShrink: 0, marginLeft: 10 }}>${job.payout}</div>
          )}
        </div>
        {diagnosis && job.inspectionFee != null && (
          <div style={{ fontSize: 11, fontWeight: 600, color: T.ts, fontFamily: FONT, marginBottom: 6 }}>
            Inspection Visit: ${job.inspectionFee} if repair can't proceed
          </div>
        )}
        <div style={{ fontSize: 10.5, fontWeight: 600, color: T.tm, fontFamily: FONT, marginBottom: 10 }}>
          📅 {job.requested} · 🕐 {formatJobAge(job.postedAt, now)}
        </div>
        <button
          className="hp-accept-btn"
          onClick={disabled ? undefined : () => acceptJob(job)}
          style={{
            width: "100%", padding: "10px 0", borderRadius: 12, border: "none", fontSize: 13.5, fontWeight: 800, fontFamily: FONT,
            cursor: "pointer", color: disabled ? T.tm : "#FFFFFF", background: disabled ? T.soonBg : T.cta,
          }}
        >
          {blockedLabel || (acceptingJobId === job.id ? "Accepting…" : "Accept Job")}
        </button>
      </div>
    );
  }

  /* ── Home screen — Trade Board: jobs grouped by category so a pro can
     scan their own trade(s) directly instead of a mixed list. Category
     order follows the pro's own work-category order (neutral for now;
     becomes the hook for a customizable priority order later). ── */
  function homeScreen() {
    const empty = boardSections.length === 0 ? emptyStateInfo() : null;
    return (
      <div style={{ flex: 1, display: "flex", flexDirection: "column", overflow: "hidden" }}>
        <div style={{ padding: "28px 20px 0" }}>
          <div style={{ fontSize: 13, fontWeight: 700, color: T.ts, fontFamily: FONT, letterSpacing: 0.2 }}>HAVEN PRO</div>
          <div style={{ fontSize: 24, fontWeight: 900, color: T.tx, fontFamily: FONT, marginTop: 2, marginBottom: 16 }}>Good afternoon</div>

          <button
            className="hp-toggle"
            role="switch"
            aria-checked={online}
            onClick={() => setOnline(o => !o)}
            style={{ width: "100%", display: "flex", alignItems: "center", justifyContent: "space-between", border: "none", cursor: "pointer", borderRadius: 18, padding: "16px 18px", marginBottom: 14, background: online ? T.online : T.soonBg, transition: "background .18s ease" }}
          >
            <div style={{ textAlign: "left" }}>
              <div style={{ fontSize: 15, fontWeight: 800, color: online ? "#FFFFFF" : T.tx, fontFamily: FONT }}>{online ? "You're Online" : "You're Offline"}</div>
              <div style={{ fontSize: 12, fontWeight: 500, color: online ? "rgba(255,255,255,.78)" : T.ts, fontFamily: FONT, marginTop: 1 }}>{online ? "You can accept jobs" : "Browsing only — go online to accept"}</div>
            </div>
            <div style={{ width: 46, height: 27, borderRadius: 20, background: online ? "rgba(255,255,255,.28)" : T.bd, position: "relative", flexShrink: 0, transition: "background .18s ease" }}>
              <div style={{ position: "absolute", top: 2.5, left: online ? 21 : 2.5, width: 22, height: 22, borderRadius: "50%", background: "#FFFFFF", boxShadow: "0 1px 3px rgba(0,0,0,.25)", transition: "left .18s ease" }} />
            </div>
          </button>

          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 14, gap: 8 }}>
            <div style={{ fontSize: 17, fontWeight: 800, color: T.tx, fontFamily: FONT, flexShrink: 0 }}>Job Board</div>
            <button
              onClick={toggleCollapseAll}
              className="hp-chip"
              style={{ display: "flex", alignItems: "center", gap: 5, border: `1px solid ${T.bd}`, background: "transparent", borderRadius: 10, padding: "6px 10px", cursor: "pointer" }}
            >
              <span style={{ fontSize: 11 }}>{boardSections.length > 0 && boardSections.every(s => collapsedSections.has(s.name)) ? "⊞" : "⊟"}</span>
              <span style={{ fontSize: 11.5, fontWeight: 700, color: T.ts, fontFamily: FONT, whiteSpace: "nowrap" }}>
                {boardSections.length > 0 && boardSections.every(s => collapsedSections.has(s.name)) ? "Expand All" : "Collapse All"}
              </span>
            </button>
            {pill("Emergency", "🚨", emergencyOnly, () => setEmergencyOnly(v => !v), "emergency-toggle")}
          </div>
        </div>

        <div className="hp-scroll" style={{ flex: 1, overflowY: "auto", padding: "0 20px 20px" }}>
          {boardSections.length > 0 ? (
            boardSections.map(section => {
              const collapsed = collapsedSections.has(section.name);
              const dragging = draggingSection === section.name;
              return (
                <div key={section.name} style={{ marginBottom: 12, position: "relative", zIndex: dragging ? 5 : 1 }}>
                  <button
                    onClick={() => sectionClick(section.name)}
                    onTouchStart={e => sectionTouchStart(e, section.name)}
                    onTouchMove={e => sectionTouchMove(e, section.name)}
                    onTouchEnd={sectionTouchEnd}
                    style={{
                      width: "100%", display: "flex", justifyContent: "space-between", alignItems: "center",
                      background: T.pgt, border: "none", borderRadius: 12, padding: "11px 13px", marginBottom: collapsed ? 0 : 8, cursor: "pointer",
                      boxShadow: dragging ? "0 8px 20px rgba(15,110,78,.30)" : "none",
                      transform: dragging ? "scale(1.03)" : "scale(1)",
                      transition: dragging ? "none" : "transform .15s ease",
                      WebkitUserSelect: "none", userSelect: "none", WebkitTouchCallout: "none", touchAction: "none",
                    }}
                  >
                    <span style={{ fontSize: 13, fontWeight: 800, color: T.pgd, fontFamily: FONT, display: "flex", alignItems: "center", gap: 6 }}>
                      <span style={{ opacity: 0.5, fontSize: 12 }}>⠿</span>
                      {section.icon} {section.name} ({section.jobs.length})
                    </span>
                    <span style={{ fontSize: 14, color: T.pgd }}>{collapsed ? "›" : "⌄"}</span>
                  </button>
                  {!collapsed && (
                    <div style={{ paddingLeft: 4 }}>
                      {section.jobs.map(tradeBoardCard)}
                    </div>
                  )}
                </div>
              );
            })
          ) : (
            <div style={{ display: "flex", flexDirection: "column", alignItems: "center", textAlign: "center", padding: "50px 16px" }}>
              <div style={{ width: 56, height: 56, borderRadius: 18, background: T.pgt, display: "flex", alignItems: "center", justifyContent: "center", fontSize: 24, marginBottom: 14 }}>{empty.icon}</div>
              <div style={{ fontSize: 15.5, fontWeight: 800, color: T.tx, fontFamily: FONT, marginBottom: 4 }}>{empty.title}</div>
              <div style={{ fontSize: 13, fontWeight: 500, color: T.ts, fontFamily: FONT, marginBottom: 14, maxWidth: 260 }}>{empty.subtitle}</div>
              {empty.cta && (
                <button onClick={empty.cta} style={{ border: "none", background: T.pg, color: "#FFF", fontWeight: 700, fontSize: 13, fontFamily: FONT, cursor: "pointer", padding: "10px 18px", borderRadius: 12 }}>
                  {empty.ctaLabel}
                </button>
              )}
            </div>
          )}
        </div>
      </div>
    );
  }

  function emptyState(icon, title, subtitle) {
    return (
      <div style={{ flex: 1, display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", textAlign: "center", padding: "60px 30px" }}>
        <div style={{ width: 64, height: 64, borderRadius: 20, background: T.pgt, display: "flex", alignItems: "center", justifyContent: "center", fontSize: 28, marginBottom: 16 }}>{icon}</div>
        <div style={{ fontSize: 17, fontWeight: 800, color: T.tx, fontFamily: FONT, marginBottom: 6 }}>{title}</div>
        <div style={{ fontSize: 13.5, fontWeight: 500, color: T.ts, fontFamily: FONT, lineHeight: 1.5, maxWidth: 260 }}>{subtitle}</div>
      </div>
    );
  }

  /* ── Inline primary action(s) for a job's current status — same set used
     on the compact My Jobs card and the full detail screen, so behavior
     never diverges between the two. ── */
  function statusActions(job) {
    const diagnosis = jobRequiresDiagnosis(job);
    const btnStyle = (primary) => ({
      flex: 1, padding: "12px 18px", borderRadius: 12, border: "none", fontSize: 13.5, fontWeight: 800, fontFamily: FONT, cursor: "pointer",
      color: primary ? "#FFFFFF" : T.pg, background: primary ? T.cta : T.pgt, textAlign: "center",
    });
    if (job.status === "en_route") {
      if (isNearJob(job)) {
        const busy = arrivingJobId === job.id;
        return (
          <button style={{ ...btnStyle(true), opacity: busy ? 0.7 : 1 }} disabled={busy} onClick={() => markArrived(job.id)}>
            {busy ? "Confirming…" : "I've Arrived"}
          </button>
        );
      }
      const point = assignedPoint(job);
      const dist = proLiveLocation && point ? haversineMiles(proLiveLocation.lat, proLiveLocation.lng, point.lat, point.lng) : null;
      return (
        <div style={{ textAlign: "center", padding: "10px 0", fontSize: 12.5, fontWeight: 700, color: T.tm, fontFamily: FONT }}>
          🚗 {dist != null ? `${dist.toFixed(1)} mi to go — ` : ""}keep driving to confirm arrival
        </div>
      );
    }
    if (job.status === "arrived") {
      const busy = advancingJobId === job.id;
      const label = diagnosis ? "Start Diagnosis" : "Start Job";
      const onClick = diagnosis ? () => startDiagnosis(job.id) : () => startWork(job.id);
      return (
        <button style={{ ...btnStyle(true), opacity: busy ? 0.7 : 1 }} disabled={busy} onClick={onClick}>
          {busy ? "Starting…" : label}
        </button>
      );
    }
    if (job.status === "diagnosing") {
      const busy = advancingJobId === job.id;
      return (
        <div style={{ display: "flex", gap: 8 }}>
          <button style={{ ...btnStyle(true), opacity: busy ? 0.7 : 1 }} disabled={busy} onClick={() => startWork(job.id)}>{busy ? "Starting…" : "Start Job"}</button>
          <button style={btnStyle(false)} onClick={() => openMaterialsForm(job.id)}>Request Materials</button>
        </div>
      );
    }
    if (job.status === "materials_requested") {
      return <div style={{ textAlign: "center", padding: "10px 0", fontSize: 12.5, fontWeight: 700, color: T.tm, fontFamily: FONT }}>⏳ Waiting on customer response…</div>;
    }
    if (job.status === "materials_approved") {
      return (
        <div>
          <div style={{ fontSize: 11.5, fontWeight: 600, color: T.ts, fontFamily: FONT, marginBottom: 8, textAlign: "center" }}>Approved. Buy the materials, then add your receipt to be reimbursed.</div>
          <button style={{ ...btnStyle(true), width: "100%" }} onClick={() => openReceiptForm(job.id)}>Submit Receipt</button>
        </div>
      );
    }
    if (job.status === "in_progress") {
      return (
        <div>
          <button style={{ ...btnStyle(true), width: "100%", marginBottom: 8 }} onClick={() => pushMyJobs({ view: "completionReview", jobId: job.id })}>Mark Complete</button>
          <button onClick={() => openMaterialsForm(job.id)} style={{ width: "100%", border: "none", background: "none", color: T.ts, fontSize: 12, fontWeight: 700, fontFamily: FONT, cursor: "pointer", padding: 0 }}>Need materials? Request them</button>
        </div>
      );
    }
    return null;
  }

  function myJobsCard(job) {
    return (
      <div key={job.id} style={{ background: T.w, border: `1px solid ${T.bd}`, borderRadius: 16, padding: 14, marginBottom: 10 }}>
        <div onClick={() => pushMyJobs({ view: "detail", jobId: job.id })} style={{ cursor: "pointer", display: "flex", justifyContent: "space-between", alignItems: "flex-start", marginBottom: 10 }}>
          <div>
            <div style={{ fontSize: 14, fontWeight: 800, color: T.tx, fontFamily: FONT }}>{iconFor(job.category)} {job.title}</div>
            <div style={{ fontSize: 11.5, fontWeight: 500, color: T.ts, fontFamily: FONT, marginTop: 2 }}>{job.category} · {job.city}</div>
          </div>
          <span style={{ fontSize: 11.5, fontWeight: 700, color: T.pgd, background: T.pgt, borderRadius: 9, padding: "5px 10px", whiteSpace: "nowrap" }}>{STATUS_LABELS[job.status]}</span>
        </div>
        {statusActions(job)}
      </div>
    );
  }

  function myJobsListScreen() {
    if (activeJobs.length === 0) {
      return (<div style={{ flex: 1, display: "flex", flexDirection: "column" }}>{screenHeader("My Jobs")}{emptyState("🧰", "No active jobs yet", "Accepted jobs will show up here — from driving to the site all the way through payout.")}</div>);
    }
    return (
      <div className="hp-scroll" style={{ flex: 1, overflowY: "auto" }}>
        {screenHeader("My Jobs")}
        <div style={{ padding: "0 20px 32px" }}>
          {activeJobs.map(myJobsCard)}
        </div>
      </div>
    );
  }

  /* ── En-route navigation: a real, working "Open in Maps" / "Get
     Directions" link. MAP-05a: the decorative drawn route (fake road path
     and markers) was removed. It looked like a map but showed nothing
     real. A real job-location map waits for HB-22 (server-enforced access
     to customer locations). ── */
  function mapPanel(job) {
    // MAP-05: the only exact destination is the assigned-destination RPC point.
    const dest = destinationEntry(job);
    const point = dest && dest.state === "ok" ? dest.point : null;
    const hasDestCoords = !!point;
    const destination = hasDestCoords ? `${point.lat},${point.lng}` : job.city;
    const hasOrigin = !!proLiveLocation;
    const mapsUrl = hasOrigin
      ? `https://www.google.com/maps/dir/?api=1&origin=${proLiveLocation.lat},${proLiveLocation.lng}&destination=${encodeURIComponent(destination)}&travelmode=driving`
      : `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(destination)}`;
    const retry = () => requestDestination(job, true);
    // MAP-05 M5-1/M5-2 (pro_maps.js): assigned-job map + Apple Maps. Off until the founder approves.
    if (HAVEN_ASSIGNED_JOB_MAP_ENABLED) {
      return <HavenEnRouteNavigation job={job} dest={dest} mapsUrl={mapsUrl} hasOrigin={hasOrigin} onRetry={retry} T={T} dark={theme === "dark"} font={FONT} />;
    }
    if (!hasDestCoords) {
      // No exact point: say why, and offer only a city-level search labelled as such.
      const msg = havenDestinationMessage(dest);
      return (
        <div data-testid="destination-status" data-dest-state={dest ? (dest.state === "error" ? dest.error : dest.state) : "loading"} style={{ borderRadius: 18, overflow: "hidden", marginBottom: 16, border: `1px solid ${T.bd}`, background: T.w }}>
          <div style={{ display: "flex", alignItems: "center", gap: 10, padding: "12px 14px" }}>
            <span aria-hidden="true" style={{ fontSize: 18 }}>📍</span>
            <span role="status" style={{ fontSize: 13, fontWeight: 700, color: T.tx, fontFamily: FONT }}>{msg.text}</span>
          </div>
          {msg.retry && (
            <div style={{ padding: "0 14px 12px" }}>
              <button type="button" onClick={retry} style={{ minHeight: 44, padding: "0 18px", borderRadius: 12, border: `1px solid ${T.bd}`, background: T.w, color: T.tx, fontSize: 13, fontWeight: 700, fontFamily: FONT, cursor: "pointer" }}>Try again</button>
            </div>
          )}
          {job.city && (
            <a href={mapsUrl} target="_blank" rel="noopener noreferrer" style={{ display: "block", textAlign: "center", padding: "12px 0", background: T.pgt, color: T.pgd, fontSize: 13, fontWeight: 800, fontFamily: FONT, textDecoration: "none" }}>
              🗺️ {havenCityOnlyLinkLabel(job.city)}
            </a>
          )}
        </div>
      );
    }
    return (
      <a
        href={mapsUrl}
        target="_blank"
        rel="noopener noreferrer"
        style={{ display: "block", borderRadius: 18, overflow: "hidden", marginBottom: 16, border: `1px solid ${T.bd}`, textDecoration: "none", cursor: "pointer" }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: 10, padding: "12px 14px", background: T.w }}>
          <span aria-hidden="true" style={{ fontSize: 18 }}>📍</span>
          <span style={{ fontSize: 13, fontWeight: 700, color: T.tx, fontFamily: FONT }}>{hasOrigin ? `Directions to ${job.city}` : `Navigating to ${job.city}`}</span>
        </div>
        <div style={{ display: "block", textAlign: "center", padding: "12px 0", background: T.cta, color: "#fff", fontSize: 13.5, fontWeight: 800, fontFamily: FONT }}>
          🗺️ {hasOrigin ? "Get Directions" : "Open in Maps"}
        </div>
      </a>
    );
  }


  // Sharing notice (0037). Driving to Job turns sharing on; it runs until
  // Arrived / the job leaves en_route / sign-out / "Stop sharing" / a revoke /
  // the server ends it. After a stop, a revoke or an expiry the Pro sees
  // "Resume location sharing", and only that tap turns it back on. Without OS
  // location permission nothing is sent.
  function liveShareNotice(job) {
    if (!havenLiveShareEligible(job, !!getSupabaseConfig())) return null;
    const id = String(job.id);
    const noGeo = !havenLocationApi();
    const ls = liveSession.jobId === id ? liveSession : { phase: "checking", reason: null };
    const senderStopped = liveShare.jobId === id && liveShare.state === "stopped";
    let state, text;
    if (locationDenied || noGeo) { state = "no-permission"; text = HAVEN_LIVE_NO_PERMISSION; }
    else if (ls.phase === "sharing" && !senderStopped) { state = "sharing"; text = HAVEN_LIVE_NOTICE; }
    else if (ls.phase === "starting" || ls.phase === "resuming" || ls.phase === "checking") { state = "starting"; text = HAVEN_LIVE_STARTING; }
    else if (ls.phase === "off") {
      state = "off";
      text = ls.reason === "expired" ? HAVEN_LIVE_EXPIRED : ls.reason === "resume_failed" ? HAVEN_LIVE_RESUME_FAILED : HAVEN_LIVE_OFF;
    } else { state = "stopped"; text = HAVEN_LIVE_STOPPED; }
    const sharing = state === "sharing";
    // Resume only while the job is still en_route and this Pro's, with permission.
    const canResume = ls.phase === "off" && !locationDenied && !noGeo;
    const linkBtn = { border: "none", background: "transparent", padding: "6px 0 0", fontSize: 13, fontWeight: 800, fontFamily: FONT, cursor: "pointer", textDecoration: "underline" };
    const notice = (
      <div data-testid="live-share-notice" data-live-state={state} role="status"
        style={{ display: "flex", alignItems: "flex-start", gap: 10, padding: "12px 14px", marginBottom: 12, borderRadius: 14, background: sharing ? T.pgt : T.w, border: sharing ? "none" : `1px solid ${T.bd}` }}>
        <span aria-hidden="true" style={{ fontSize: 16 }}>{sharing ? "📡" : state === "starting" ? "⏳" : "⚠️"}</span>
        <span style={{ display: "flex", flexDirection: "column", alignItems: "flex-start" }}>
          <span style={{ fontSize: 13, fontWeight: 700, color: sharing ? T.pgd : T.tx, fontFamily: FONT, lineHeight: 1.35 }}>{text}</span>
          {sharing && (
            <button type="button" data-testid="live-share-stop" onClick={() => liveSessionRef.current.stopSharing("explicit")}
              style={{ ...linkBtn, color: T.pgd }}>{HAVEN_LIVE_STOP_LABEL}</button>
          )}
        </span>
      </div>
    );
    const resume = canResume ? (
      <button type="button" data-testid="live-share-resume" onClick={() => liveSessionRef.current.resumeTap()}
        style={{ width: "100%", padding: "13px 16px", marginTop: -4, marginBottom: 12, borderRadius: 14, border: "none", background: T.pg, color: "#fff", fontSize: 15, fontWeight: 800, fontFamily: FONT, cursor: "pointer" }}>
        {HAVEN_LIVE_RESUME_LABEL}
      </button>
    ) : null;
    // Android 13+, notifications refused: sharing still runs; say the notification is hidden.
    const notifWarn = sharing && nativeNotificationsOff ? (
      <div data-testid="live-share-notifications-off" role="status"
        style={{ padding: "10px 14px", marginTop: -6, marginBottom: 12, borderRadius: 12, background: T.w, border: `1px solid ${T.bd}`, fontSize: 12.5, fontWeight: 600, color: T.tx, fontFamily: FONT, lineHeight: 1.35 }}>
        {HAVEN_NATIVE_NOTIFICATIONS_OFF_TEXT}
      </div>
    ) : null;
    // Native spike build only: counts and times (never coordinates) for device testing.
    if (!(HAVEN_NATIVE_SPIKE_DIAGNOSTICS && havenIsNativeApp())) return <>{notice}{resume}{notifWarn}</>;
    return <>{notice}{resume}{notifWarn}<HavenLiveDiagPanel T={T} font={FONT} /></>;
  }

  function formatElapsed(ms) {
    const totalSec = Math.max(0, Math.floor(ms / 1000));
    const h = Math.floor(totalSec / 3600);
    const m = Math.floor((totalSec % 3600) / 60);
    const s = totalSec % 60;
    if (h > 0) return `${h}h ${m}m ${s}s`;
    return `${m}:${String(s).padStart(2, "0")}`;
  }

  function timerPanel(job) {
    const elapsed = clockTick - job.workStartedAt;
    return (
      <div style={{ background: T.pgt, borderRadius: 18, padding: 20, marginBottom: 16, textAlign: "center" }}>
        <div style={{ fontSize: 11, fontWeight: 800, color: T.pgd, textTransform: "uppercase", letterSpacing: 0.3, marginBottom: 6 }}>Time On Job</div>
        <div style={{ fontSize: 34, fontWeight: 900, color: T.pgd, fontFamily: FONT, letterSpacing: 1 }}>{formatElapsed(elapsed)}</div>
      </div>
    );
  }

  /* Optional before/after photo — sandbox/local only (FileReader data URL),
     architecture anticipates real backend storage later. Never mandatory. */
  function photoUploadSlot(job, field, label) {
    function handleUpload(e) {
      const file = e.target.files && e.target.files[0];
      if (!file) return;
      const reader = new FileReader();
      reader.onload = ev => updateActiveJob(job.id, { [field]: ev.target.result });
      reader.readAsDataURL(file);
    }
    const photo = job[field];
    return (
      <label style={{ flex: 1, cursor: "pointer" }}>
        <input type="file" accept="image/*" onChange={handleUpload} style={{ display: "none" }} />
        <div style={{ width: "100%", aspectRatio: "1", borderRadius: 12, border: `1px dashed ${T.bd}`, background: T.bg, display: "flex", alignItems: "center", justifyContent: "center", overflow: "hidden" }}>
          {photo ? <img src={photo} alt={label} style={{ width: "100%", height: "100%", objectFit: "cover" }} /> : <span style={{ fontSize: 20 }}>📷</span>}
        </div>
        <div style={{ textAlign: "center", fontSize: 10.5, fontWeight: 700, color: T.ts, fontFamily: FONT, marginTop: 4 }}>{photo ? `${label} ✓` : label}</div>
      </label>
    );
  }

  function activeJobDetailScreen(jobId) {
    const job = activeJobs.find(j => j.id === jobId);
    if (!job) return myJobsListScreen();
    const diagnosis = jobRequiresDiagnosis(job);
    const steps = diagnosis
      ? ["en_route", "arrived", "diagnosing", "in_progress", "complete"]
      : ["en_route", "arrived", "in_progress", "complete"];
    const stepLabel = { en_route: "Driving", arrived: "Arrived", diagnosing: "Diagnosing", in_progress: "Working", complete: "Complete" };
    const materialsAnchorStep = diagnosis ? "diagnosing" : "in_progress"; // standard jobs can only hit materials while already in_progress
    const materialsMidflight = job.status === "materials_requested" || job.status === "materials_approved";
    const currentIdx = materialsMidflight ? steps.indexOf(materialsAnchorStep) + 0.5 : steps.indexOf(job.status);
    return (
      <div className="hp-scroll" style={{ flex: 1, overflowY: "auto" }} {...swipeBackHandlers(popMyJobs)}>
        {backHeader(job.title, popMyJobs)}
        <div style={{ padding: "0 20px 32px" }}>
          {job.status === "en_route" && liveShareNotice(job)}
          {job.status === "en_route" && mapPanel(job)}
          {job.status === "in_progress" && timerPanel(job)}
          <div style={{ background: T.w, border: `1px solid ${T.bd}`, borderRadius: 18, padding: 18, marginBottom: 16 }}>
            <div style={{ fontSize: 12.5, fontWeight: 600, color: T.ts, fontFamily: FONT, marginBottom: 10 }}>{job.category} · {job.city}</div>
            <div style={{ fontSize: 11, fontWeight: 800, color: T.ts, textTransform: "uppercase", letterSpacing: 0.3 }}>Labor Payout</div>
            <div style={{ fontSize: 26, fontWeight: 900, color: T.pg, fontFamily: FONT, marginBottom: diagnosis ? 6 : 12 }}>${job.payout}</div>
            {diagnosis && job.inspectionFee != null && <div style={{ fontSize: 12, fontWeight: 600, color: T.ts, fontFamily: FONT, marginBottom: 12 }}>Inspection Visit: ${job.inspectionFee} if the repair can't proceed</div>}
            <div style={{ display: "flex", gap: 18 }}>
              <div>
                <div style={{ fontSize: 10.5, fontWeight: 700, color: T.tm, textTransform: "uppercase" }}>Distance</div>
                <div style={{ fontSize: 13, fontWeight: 700, color: T.tx, marginTop: 2 }}>{job.distanceMi != null ? `📍 ${Number(job.distanceMi).toFixed(1)} mi` : "—"}</div>
              </div>
              <div>
                <div style={{ fontSize: 10.5, fontWeight: 700, color: T.tm, textTransform: "uppercase" }}>Requested</div>
                <div style={{ fontSize: 13, fontWeight: 700, color: T.tx, marginTop: 2 }}>📅 {job.requested}</div>
              </div>
            </div>
          </div>

          <button
            onClick={() => { setTab("messages"); setMessagesStack([{ view: "thread", jobId: job.id }]); }}
            style={{ width: "100%", display: "flex", alignItems: "center", justifyContent: "center", gap: 8, padding: "13px 0", borderRadius: 14, border: `1px solid ${T.bd}`, background: T.w, color: T.tx, fontSize: 13.5, fontWeight: 800, fontFamily: FONT, cursor: "pointer", marginBottom: 16 }}
          >
            💬 Message {job.customerName}
          </button>

          {job.status === "in_progress" && (
            <div style={{ background: T.w, border: `1px solid ${T.bd}`, borderRadius: 18, padding: 18, marginBottom: 16 }}>
              <div style={{ fontSize: 12, fontWeight: 800, color: T.ts, textTransform: "uppercase", letterSpacing: 0.3, marginBottom: 10 }}>Job Notes (Optional)</div>
              <textarea
                value={job.jobNotes || ""}
                onChange={e => updateActiveJob(job.id, { jobNotes: e.target.value })}
                placeholder="e.g. Replaced worn fill valve. Customer asked me to leave old part in garage."
                rows={2}
                style={{ width: "100%", padding: "10px 12px", borderRadius: 10, border: `1px solid ${T.bd}`, background: T.bg, color: T.tx, fontSize: 16, fontFamily: FONT, outline: "none", resize: "none", marginBottom: 14 }}
              />
              <div style={{ fontSize: 12, fontWeight: 800, color: T.ts, textTransform: "uppercase", letterSpacing: 0.3, marginBottom: 10 }}>Photos (Optional)</div>
              <div style={{ display: "flex", gap: 10 }}>
                {photoUploadSlot(job, "beforePhoto", "Before")}
                {photoUploadSlot(job, "afterPhoto", "After")}
              </div>
            </div>
          )}

          <div style={{ background: T.w, border: `1px solid ${T.bd}`, borderRadius: 18, padding: 18, marginBottom: 16 }}>
            <div style={{ fontSize: 12, fontWeight: 800, color: T.ts, textTransform: "uppercase", letterSpacing: 0.3, marginBottom: 12 }}>Progress</div>
            <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
              {steps.map((s, i) => {
                const done = i < currentIdx;
                const current = i === Math.floor(currentIdx) && job.status !== "complete";
                return (
                  <div key={s} style={{ display: "flex", alignItems: "center", gap: 10 }}>
                    <div style={{ width: 20, height: 20, borderRadius: "50%", background: done || current ? T.pg : T.bd, color: "#fff", display: "flex", alignItems: "center", justifyContent: "center", fontSize: 11, fontWeight: 800, flexShrink: 0 }}>
                      {done ? "✓" : i + 1}
                    </div>
                    <span style={{ fontSize: 13, fontWeight: current ? 800 : 600, color: current ? T.tx : done ? T.ts : T.tm }}>{stepLabel[s]}</span>
                    {materialsMidflight && s === materialsAnchorStep && (
                      <span style={{ fontSize: 11.5, fontWeight: 700, color: T.dxTx, background: T.dxBg, borderRadius: 8, padding: "5px 9px", marginLeft: 4 }}>
                        {job.status === "materials_requested" ? "Materials Requested" : "Approved — Get Receipt"}
                      </span>
                    )}
                  </div>
                );
              })}
            </div>
          </div>

          {statusActions(job)}
        </div>
      </div>
    );
  }

  function materialsFormScreen() {
    if (!materialsDraft) return myJobsListScreen();
    const job = activeJobs.find(j => j.id === materialsDraft.jobId);
    function updateItem(i, field, value) {
      setMaterialsDraft(prev => ({ ...prev, items: prev.items.map((it, idx) => (idx === i ? { ...it, [field]: value } : it)) }));
    }
    function addItem() { setMaterialsDraft(prev => ({ ...prev, items: [...prev.items, { name: "", cost: "" }] })); }
    function removeItem(i) { setMaterialsDraft(prev => ({ ...prev, items: prev.items.filter((_, idx) => idx !== i) })); }
    const total = materialsDraft.items.reduce((sum, it) => sum + (Number(it.cost) || 0), 0);
    return (
      <div className="hp-scroll" style={{ flex: 1, overflowY: "auto" }} {...swipeBackHandlers(cancelMaterialsForm)}>
        {backHeader("Request Materials", cancelMaterialsForm)}
        <div style={{ padding: "0 20px 32px" }}>
          {job && <div style={{ fontSize: 12.5, fontWeight: 600, color: T.ts, fontFamily: FONT, marginBottom: 16 }}>For {job.title} — the customer approves this before you buy anything. You're reimbursed in full for what you buy.</div>}
          {materialsDraft.items.map((it, i) => (
            <div key={i} style={{ background: T.w, border: `1px solid ${T.bd}`, borderRadius: 14, padding: 14, marginBottom: 10 }}>
              <div style={{ display: "flex", justifyContent: "space-between", marginBottom: 8 }}>
                <div style={{ fontSize: 11.5, fontWeight: 700, color: T.ts, fontFamily: FONT, textTransform: "uppercase" }}>Item {i + 1}</div>
                {materialsDraft.items.length > 1 && <button onClick={() => removeItem(i)} style={{ border: "none", background: "none", color: T.ts, fontSize: 12, fontWeight: 700, cursor: "pointer" }}>Remove</button>}
              </div>
              <input
                value={it.name}
                onChange={e => updateItem(i, "name", e.target.value)}
                placeholder="Material name"
                style={{ width: "100%", padding: "10px 12px", borderRadius: 10, border: `1px solid ${T.bd}`, background: T.bg, color: T.tx, fontSize: 16, fontFamily: FONT, outline: "none", marginBottom: 8 }}
              />
              <input
                value={it.cost}
                onChange={e => updateItem(i, "cost", e.target.value.replace(/[^0-9.]/g, ""))}
                placeholder="Cost ($)"
                inputMode="decimal"
                style={{ width: "100%", padding: "10px 12px", borderRadius: 10, border: `1px solid ${T.bd}`, background: T.bg, color: T.tx, fontSize: 16, fontFamily: FONT, outline: "none" }}
              />
            </div>
          ))}
          <button onClick={addItem} style={{ width: "100%", border: `1px dashed ${T.bd}`, background: "transparent", color: T.ts, fontSize: 12.5, fontWeight: 700, fontFamily: FONT, cursor: "pointer", padding: "10px 0", borderRadius: 12, marginBottom: 16 }}>+ Add another item</button>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 16 }}>
            <span style={{ fontSize: 13, fontWeight: 700, color: T.tx, fontFamily: FONT }}>Total</span>
            <span style={{ fontSize: 18, fontWeight: 900, color: T.pg, fontFamily: FONT }}>${total.toFixed(2).replace(/\.00$/, "")}</span>
          </div>
          <button onClick={submitMaterialsRequest} style={{ width: "100%", padding: "13px 0", borderRadius: 14, border: "none", background: T.cta, color: "#fff", fontSize: 14.5, fontWeight: 800, fontFamily: FONT, cursor: "pointer" }}>Submit Request</button>
        </div>
      </div>
    );
  }

  function receiptFormScreen() {
    if (!receiptDraft) return myJobsListScreen();
    const job = activeJobs.find(j => j.id === receiptDraft.jobId);
    function set(field, value) { setReceiptDraft(prev => ({ ...prev, [field]: value })); }
    function handleReceiptUpload(e) {
      const file = e.target.files && e.target.files[0];
      if (!file) return;
      const reader = new FileReader();
      reader.onload = () => set("photo", reader.result);
      reader.readAsDataURL(file);
    }
    return (
      <div className="hp-scroll" style={{ flex: 1, overflowY: "auto" }} {...swipeBackHandlers(cancelReceiptForm)}>
        {backHeader("Submit Receipt", cancelReceiptForm)}
        <div style={{ padding: "0 20px 32px" }}>
          {job && (
            <div style={{ fontSize: 12.5, fontWeight: 600, color: T.ts, fontFamily: FONT, marginBottom: 16, lineHeight: 1.5 }}>
              For {job.title}. Enter what you actually paid (it can differ from the estimate) and add a photo of the receipt. The customer covers this cost, and you're reimbursed in full with no fee taken out.
            </div>
          )}
          <div style={{ marginBottom: 16 }}>
            <div style={{ fontSize: 11.5, fontWeight: 700, color: T.ts, fontFamily: FONT, marginBottom: 6, textTransform: "uppercase", letterSpacing: 0.3 }}>Actual Cost Paid</div>
            <input
              value={receiptDraft.cost}
              onChange={e => set("cost", e.target.value.replace(/[^0-9.]/g, ""))}
              placeholder="$"
              inputMode="decimal"
              style={{ width: "100%", padding: "12px 14px", borderRadius: 12, border: `1px solid ${T.bd}`, background: T.w, color: T.tx, fontSize: 16, fontFamily: FONT, outline: "none" }}
            />
          </div>
          <div style={{ marginBottom: 18 }}>
            <div style={{ fontSize: 11.5, fontWeight: 700, color: T.ts, fontFamily: FONT, marginBottom: 8, textTransform: "uppercase", letterSpacing: 0.3 }}>Receipt Photo</div>
            {receiptDraft.photo ? (
              <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
                <img src={receiptDraft.photo} alt="Receipt" style={{ width: 64, height: 64, borderRadius: 12, objectFit: "cover", border: `1px solid ${T.bd}` }} />
                <label style={{ padding: "9px 14px", borderRadius: 10, border: `1px solid ${T.pg}`, color: T.pg, fontSize: 12.5, fontWeight: 700, fontFamily: FONT, cursor: "pointer" }}>
                  Replace
                  <input type="file" accept="image/*" onChange={handleReceiptUpload} style={{ display: "none" }} />
                </label>
              </div>
            ) : (
              <label style={{ display: "block", textAlign: "center", padding: "18px 0", borderRadius: 14, border: `1.5px dashed ${T.bd}`, color: T.ts, fontSize: 13, fontWeight: 700, fontFamily: FONT, cursor: "pointer" }}>
                📷 Attach Receipt Photo
                <input type="file" accept="image/*" onChange={handleReceiptUpload} style={{ display: "none" }} />
              </label>
            )}
          </div>
          <button onClick={submitReceipt} style={{ width: "100%", padding: "13px 0", borderRadius: 14, border: "none", background: T.cta, color: "#fff", fontSize: 14.5, fontWeight: 800, fontFamily: FONT, cursor: "pointer" }}>Submit Receipt</button>
        </div>
      </div>
    );
  }

  function jobCompleteScreen(jobId) {
    const job = completedJobsHistory.find(j => j.id === jobId);
    if (!job) return myJobsListScreen();
    return (
      <div className="hp-scroll" style={{ flex: 1, overflowY: "auto" }}>
        <div style={{ padding: "28px 20px 16px", textAlign: "center" }}>
          <div style={{ fontSize: 32, marginBottom: 8 }}>🎉</div>
          <div style={{ fontSize: 20, fontWeight: 900, color: T.tx, fontFamily: FONT }}>Job Complete!</div>
        </div>
        <div style={{ padding: "0 20px 32px" }}>
          {job.actualDurationMs != null && (
            <div style={{ background: T.pgt, borderRadius: 18, padding: 18, marginBottom: 16, textAlign: "center" }}>
              <div style={{ fontSize: 11, fontWeight: 800, color: T.pgd, textTransform: "uppercase", letterSpacing: 0.3, marginBottom: 6 }}>Exact Time On Job</div>
              <div style={{ fontSize: 30, fontWeight: 900, color: T.pgd, fontFamily: FONT, letterSpacing: 1 }}>{formatElapsed(job.actualDurationMs)}</div>
              <div style={{ fontSize: 11.5, fontWeight: 600, color: T.pgd, opacity: 0.75, marginTop: 4 }}>Estimated ~{job.durationMin} min</div>
            </div>
          )}
          {earningsStatementBody(job)}
          <button
            onClick={() => goTab("earnings")}
            style={{ width: "100%", marginTop: 16, padding: "13px 0", borderRadius: 14, border: "none", background: T.cta, color: "#fff", fontSize: 14.5, fontWeight: 800, fontFamily: FONT, cursor: "pointer" }}
          >
            See Earnings
          </button>
        </div>
      </div>
    );
  }

  function completionReviewScreen(jobId) {
    const job = activeJobs.find(j => j.id === jobId);
    if (!job) return myJobsListScreen();
    const isInspectionPath = false; // review only ever precedes a full "complete" — inspection_completed comes from the materials-decline path, which doesn't go through review
    return (
      <div className="hp-scroll" style={{ flex: 1, overflowY: "auto" }} {...swipeBackHandlers(popMyJobs)}>
        {backHeader("Review & Complete", popMyJobs)}
        <div style={{ padding: "0 20px 32px" }}>
          <div style={{ fontSize: 12.5, fontWeight: 500, color: T.ts, fontFamily: FONT, marginBottom: 18, lineHeight: 1.5 }}>
            Take a second look before you close this one out.
          </div>
          <div style={{ background: T.w, border: `1px solid ${T.bd}`, borderRadius: 18, padding: 18, marginBottom: 16 }}>
            <div style={{ fontSize: 17, fontWeight: 800, color: T.tx, fontFamily: FONT }}>{iconFor(job.category)} {job.title}</div>
            <div style={{ fontSize: 12.5, fontWeight: 500, color: T.ts, fontFamily: FONT, marginTop: 2, marginBottom: 14 }}>{job.category} · {job.city}</div>

            {job.jobNotes && (
              <div style={{ marginBottom: 14 }}>
                <div style={{ fontSize: 11, fontWeight: 800, color: T.ts, textTransform: "uppercase", letterSpacing: 0.3, marginBottom: 4 }}>Job Notes</div>
                <div style={{ fontSize: 13, fontWeight: 500, color: T.tx, fontFamily: FONT, lineHeight: 1.4 }}>{job.jobNotes}</div>
              </div>
            )}

            {(job.beforePhoto || job.afterPhoto) && (
              <div style={{ marginBottom: 14 }}>
                <div style={{ fontSize: 11, fontWeight: 800, color: T.ts, textTransform: "uppercase", letterSpacing: 0.3, marginBottom: 6 }}>Photos</div>
                <div style={{ display: "flex", gap: 10 }}>
                  {job.beforePhoto && <img src={job.beforePhoto} alt="Before" style={{ width: 64, height: 64, borderRadius: 10, objectFit: "cover", border: `1px solid ${T.bd}` }} />}
                  {job.afterPhoto && <img src={job.afterPhoto} alt="After" style={{ width: 64, height: 64, borderRadius: 10, objectFit: "cover", border: `1px solid ${T.bd}` }} />}
                </div>
              </div>
            )}

            <div style={{ borderTop: `1px solid ${T.bd}`, paddingTop: 14 }}>
              <div style={{ display: "flex", justifyContent: "space-between", padding: "6px 0" }}>
                <span style={{ fontSize: 13, fontWeight: 600, color: T.tx, fontFamily: FONT }}>Labor Payout</span>
                <span style={{ fontSize: 13, fontWeight: 700, color: T.tx, fontFamily: FONT }}>${job.payout}</span>
              </div>
              {job.materialsReimbursed > 0 && (
                <div style={{ display: "flex", justifyContent: "space-between", padding: "6px 0" }}>
                  <span style={{ fontSize: 13, fontWeight: 600, color: T.tx, fontFamily: FONT }}>Materials Reimbursement</span>
                  <span style={{ fontSize: 13, fontWeight: 700, color: T.tx, fontFamily: FONT }}>+${job.materialsReimbursed}</span>
                </div>
              )}
              <div style={{ fontSize: 10.5, fontWeight: 500, color: T.tm, fontFamily: FONT, marginTop: 8, lineHeight: 1.4 }}>
                Any tip will show up on your Job Earnings Statement once this job is complete — it isn't decided yet.
              </div>
            </div>
          </div>

          <button
            onClick={() => completeJob(jobId)}
            style={{ width: "100%", padding: "14px 0", borderRadius: 14, border: "none", background: T.cta, color: "#fff", fontSize: 15, fontWeight: 800, fontFamily: FONT, cursor: "pointer" }}
          >
            Complete Job
          </button>
        </div>
      </div>
    );
  }

  function jobsScreen(v = currentMyJobsView) {
    if (v.view === "detail") return activeJobDetailScreen(v.jobId);
    if (v.view === "materials") return materialsFormScreen();
    if (v.view === "receipt") return receiptFormScreen();
    if (v.view === "completionReview") return completionReviewScreen(v.jobId);
    if (v.view === "jobComplete") return jobCompleteScreen(v.jobId);
    return myJobsListScreen();
  }

  function monthKey(ts) { const d = new Date(ts); return `${d.getFullYear()}-${d.getMonth()}`; }
  function monthLabel(ts) { return new Date(ts).toLocaleDateString(undefined, { month: "long", year: "numeric" }); }
  function formatWeekRange(weekStartTs) {
    const fmt = ts => {
      const d = new Date(ts);
      return `${d.getMonth() + 1}/${d.getDate()}/${String(d.getFullYear()).slice(2)}`;
    };
    return `${fmt(weekStartTs)} - ${fmt(weekStartTs + 6 * DAY_MS)}`;
  }
  function formatDayHeading(ts) {
    return new Date(ts).toLocaleDateString(undefined, { weekday: "long", month: "numeric", day: "numeric" });
  }

  /* ── Swipeable earnings period panel — Week / Month / Year, each bucketed
     at a different granularity (day / week-of-month / month-of-year) so
     zooming out always shows a sensible number of bars. Every bucket is
     just a time range; clicking one swaps the ledger below to that range's
     jobs, regardless of which period produced it. ── */
  function computeWeekBuckets(ts) {
    const weekStart = startOfWeek(ts);
    const letters = ["S", "M", "T", "W", "T", "F", "S"];
    const buckets = letters.map((label, i) => {
      const start = weekStart + i * DAY_MS;
      const end = start + DAY_MS;
      const total = completedJobsHistory.filter(j => j.completedAt >= start && j.completedAt < end).reduce((s, j) => s + jobAmount(j).net, 0);
      return { label, start, end, total, fullLabel: `${formatDayHeading(start)} Completed Jobs`, shortLabel: formatShortDate(start) };
    });
    return { buckets, rangeLabel: formatWeekRange(weekStart), highlightIndex: new Date(ts).getDay() };
  }
  function computeMonthBuckets(ts) {
    const d = new Date(ts);
    const year = d.getFullYear(), month = d.getMonth();
    const daysInMonth = new Date(year, month + 1, 0).getDate();
    const numBuckets = Math.ceil(daysInMonth / 7);
    const buckets = [];
    for (let i = 0; i < numBuckets; i++) {
      const startDay = i * 7 + 1;
      const endDay = Math.min(startDay + 7, daysInMonth + 1);
      const start = new Date(year, month, startDay).getTime();
      const end = new Date(year, month, endDay).getTime();
      const total = completedJobsHistory.filter(j => j.completedAt >= start && j.completedAt < end).reduce((s, j) => s + jobAmount(j).net, 0);
      const startD = new Date(start), endD = new Date(end - DAY_MS);
      const fullLabel = `${startD.toLocaleDateString(undefined, { month: "short", day: "numeric" })}–${endD.toLocaleDateString(undefined, { day: "numeric" })} Completed Jobs`;
      buckets.push({ label: `W${i + 1}`, start, end, total, fullLabel, shortLabel: `${startD.toLocaleDateString(undefined, { month: "short", day: "numeric" })}–${endD.getDate()}` });
    }
    return { buckets, rangeLabel: new Date(year, month, 1).toLocaleDateString(undefined, { month: "long", year: "numeric" }), highlightIndex: Math.floor((d.getDate() - 1) / 7) };
  }
  function computeYearBuckets(ts) {
    const d = new Date(ts);
    const year = d.getFullYear();
    const letters = ["J", "F", "M", "A", "M", "J", "J", "A", "S", "O", "N", "D"];
    const buckets = letters.map((label, i) => {
      const start = new Date(year, i, 1).getTime();
      const end = new Date(year, i + 1, 1).getTime();
      const total = completedJobsHistory.filter(j => j.completedAt >= start && j.completedAt < end).reduce((s, j) => s + jobAmount(j).net, 0);
      const fullLabel = `${new Date(start).toLocaleDateString(undefined, { month: "long", year: "numeric" })} Completed Jobs`;
      return { label, start, end, total, fullLabel, shortLabel: new Date(start).toLocaleDateString(undefined, { month: "short" }) };
    });
    return { buckets, rangeLabel: String(year), highlightIndex: d.getMonth() };
  }
  function periodData(period, ts) {
    if (period === "month") return computeMonthBuckets(ts);
    if (period === "year") return computeYearBuckets(ts);
    return computeWeekBuckets(ts);
  }

  // ── Earnings time navigation ──
  // The chart shows one week, month or year. Swipe left for the next
  // (newer) period, right for the previous (older) one, or use the ‹ ›
  // buttons. It stops at the current period and at the period of the first
  // completed job. The totals come from the same bucket functions as
  // before; only the date they're anchored to changes.
  function periodStart(period, ts) {
    const d = new Date(ts);
    if (period === "year") return new Date(d.getFullYear(), 0, 1).getTime();
    if (period === "month") return new Date(d.getFullYear(), d.getMonth(), 1).getTime();
    return startOfWeek(ts);
  }
  function shiftPeriod(period, ts, dir) {
    const d = new Date(ts);
    if (period === "week") { d.setDate(d.getDate() + 7 * dir); return d.getTime(); }
    const y = d.getFullYear() + (period === "year" ? dir : 0);
    const m = d.getMonth() + (period === "month" ? dir : 0);
    const last = new Date(y, m + 1, 0).getDate();
    return new Date(y, m, Math.min(d.getDate(), last), d.getHours(), d.getMinutes()).getTime();
  }
  function earningsNav() {
    const anchor = earningsAnchor == null ? now : earningsAnchor;
    const start = periodStart(earningsPeriod, anchor);
    const currentStart = periodStart(earningsPeriod, now);
    const firstJobAt = completedJobsHistory.length ? Math.min(...completedJobsHistory.map(j => j.completedAt)) : now;
    const earliestStart = periodStart(earningsPeriod, Math.min(firstJobAt, now));
    const lastStart = periodStart(earningsPeriod, shiftPeriod(earningsPeriod, now, -1));
    return {
      anchor,
      isCurrent: start >= currentStart,
      isLast: start === lastStart,
      canPrev: start > earliestStart,
      canNext: start < currentStart,
    };
  }
  function goEarningsPeriod(dir) {
    const nav = earningsNav();
    if (dir < 0 ? !nav.canPrev : !nav.canNext) return false;
    const next = shiftPeriod(earningsPeriod, nav.anchor, dir);
    setEarningsAnchor(periodStart(earningsPeriod, next) >= periodStart(earningsPeriod, now) ? null : next);
    return true;
  }
  function selectEarningsPeriod(p) {
    if (p === earningsPeriod) return;
    // Keep the date being viewed: last week -> the month that week is in.
    if (earningsAnchor != null && periodStart(p, earningsAnchor) >= periodStart(p, now)) setEarningsAnchor(null);
    setEarningsPeriod(p);
  }

  // A swipe only counts when it's clearly horizontal (at least 50px across
  // and twice as far across as up/down), so scrolling the page never moves
  // the chart by accident. The card follows the finger once the gesture is
  // clearly sideways (touch-action: pan-y leaves vertical scrolling to the
  // browser), then slides to the next period or springs back.
  const periodSwipeStart = useRef(null);
  const periodSlideRef = useRef(null);
  function isHorizontalSwipe(dx, dy) { return Math.abs(dx) >= 50 && Math.abs(dx) >= 2 * Math.abs(dy); }
  function reducedMotion() {
    try { return typeof window !== "undefined" && window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches; } catch (e) { return false; }
  }
  function slideTo(x, ms) {
    const el = periodSlideRef.current;
    if (!el) return;
    el.style.transition = ms ? `transform ${ms}ms ease-out` : "none";
    el.style.transform = x ? `translateX(${x}px)` : "";
  }
  function periodSwipeHandlers() {
    return {
      onTouchStart: e => {
        const t = e.touches[0];
        periodSwipeStart.current = e.touches.length === 1 ? { x: t.clientX, y: t.clientY, lock: null } : null;
      },
      onTouchMove: e => {
        const st = periodSwipeStart.current;
        if (!st) return;
        const t = e.touches[0];
        const dx = t.clientX - st.x, dy = t.clientY - st.y;
        if (!st.lock && (Math.abs(dx) > 10 || Math.abs(dy) > 10)) st.lock = Math.abs(dx) > Math.abs(dy) * 1.2 ? "h" : "v";
        if (st.lock !== "h" || reducedMotion()) return;
        const nav = earningsNav();
        const blocked = dx < 0 ? !nav.canNext : !nav.canPrev;
        slideTo(blocked ? dx * 0.25 : dx, 0); // resist at the ends
      },
      onTouchEnd: e => {
        const st = periodSwipeStart.current;
        periodSwipeStart.current = null;
        if (!st) return;
        const t = e.changedTouches[0];
        const dx = t.clientX - st.x, dy = t.clientY - st.y;
        const dir = dx < 0 ? 1 : -1; // swipe left -> newer, right -> older
        const nav = earningsNav();
        const allowed = dir > 0 ? nav.canNext : nav.canPrev;
        if (!isHorizontalSwipe(dx, dy) || !allowed) { slideTo(0, 180); return; }
        if (reducedMotion() || !periodSlideRef.current) { goEarningsPeriod(dir); slideTo(0, 0); return; }
        const w = periodSlideRef.current.offsetWidth || 320;
        slideTo(dir > 0 ? -w : w, 140);
        setTimeout(() => {
          goEarningsPeriod(dir);
          slideTo(dir > 0 ? w * 0.35 : -w * 0.35, 0);
          setTimeout(() => slideTo(0, 160), 16);
        }, 140);
      },
      onTouchCancel: () => { periodSwipeStart.current = null; slideTo(0, 180); },
    };
  }
  function clickBucket(bucket) {
    if (bucket.total <= 0) return;
    setSelectedBucket(prev => (prev && prev.start === bucket.start && prev.end === bucket.end ? null : { start: bucket.start, end: bucket.end, fullLabel: bucket.fullLabel, shortLabel: bucket.shortLabel }));
  }

  function ledgerFilterSheet() {
    if (!ledgerFilterOpen) return null;
    const presentCategories = CATEGORIES.filter(c => completedJobsHistory.some(j => j.category === c.name));
    return (
      <div style={{ position: "absolute", inset: 0, background: "rgba(0,0,0,.35)", zIndex: 30, display: "flex", alignItems: "flex-end" }} onClick={() => setLedgerFilterOpen(false)}>
        <div onClick={e => e.stopPropagation()} style={{ background: T.w, width: "100%", borderRadius: "22px 22px 0 0", padding: "18px 20px 28px", maxHeight: "70%", overflowY: "auto" }} className="hp-scroll">
          <div style={{ width: 36, height: 4, borderRadius: 3, background: T.bd, margin: "0 auto 16px" }} />
          <div style={{ fontSize: 16, fontWeight: 800, color: T.tx, fontFamily: FONT, marginBottom: 14 }}>Filter Completed Jobs</div>
          <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
            {pill("All Categories", "🗂️", ledgerCategoryFilter === "all", () => { setLedgerCategoryFilter("all"); setLedgerFilterOpen(false); }, "ledger-all")}
            {presentCategories.map(c => pill(c.name, c.icon, ledgerCategoryFilter === c.name, () => { setLedgerCategoryFilter(c.name); setLedgerFilterOpen(false); }, "ledger-" + c.name))}
          </div>
        </div>
      </div>
    );
  }

  /* ── One reusable ledger row — tapping it always opens the Job Earnings Statement
     breakdown, whether it's reached from the main ledger, a day's list,
     or a week-day swap. ── */
  function ledgerRow(job) {
    const a = jobAmount(job);
    const isInspectionOnly = job.status === "inspection_completed";
    const isMaterialsDeclined = job.status === "materials_declined";
    return (
      <button
        key={job.id}
        onClick={() => pushEarnings({ view: "earningsStatement", jobId: job.id })}
        style={{ display: "block", width: "100%", textAlign: "left", background: T.w, border: `1px solid ${T.bd}`, borderRadius: 16, padding: 14, marginBottom: 10, cursor: "pointer", fontFamily: FONT }}
      >
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", marginBottom: 8 }}>
          <div>
            <div style={{ fontSize: 14, fontWeight: 800, color: T.tx, fontFamily: FONT }}>{iconFor(job.category)} {job.title}</div>
            <div style={{ fontSize: 11.5, fontWeight: 500, color: T.ts, fontFamily: FONT, marginTop: 2 }}>{job.category} · {job.city}</div>
          </div>
          <div style={{ textAlign: "right" }}>
            <div style={{ fontSize: 17, fontWeight: 900, color: T.pg, fontFamily: FONT }}>${a.net}</div>
            <div style={{ fontSize: 10, fontWeight: 700, color: T.tm }}>{formatShortDate(job.completedAt)}</div>
          </div>
        </div>
        <div style={{ display: "flex", gap: 6, flexWrap: "wrap", marginBottom: 8 }}>
          <span style={{ fontSize: 11.5, fontWeight: 700, color: (isInspectionOnly || isMaterialsDeclined) ? T.dxTx : T.pgd, background: (isInspectionOnly || isMaterialsDeclined) ? T.dxBg : T.pgt, border: `1px solid ${(isInspectionOnly || isMaterialsDeclined) ? T.dxBd : "transparent"}`, borderRadius: 9, padding: "5px 10px" }}>
            {isInspectionOnly ? "Inspection Completed" : isMaterialsDeclined ? "Materials declined — job could not be completed" : "Full Repair"}
          </span>
        </div>
        <div style={{ display: "flex", gap: 12, flexWrap: "wrap", fontSize: 11, fontWeight: 600, color: T.ts, borderTop: `1px solid ${T.bd}`, paddingTop: 8 }}>
          <span>{isInspectionOnly ? "Inspection Visit" : isMaterialsDeclined ? "Convenience Fee" : "Labor Payout"} ${a.gross}</span>
          {a.tip > 0 && <span>Tip +${a.tip}</span>}
          {a.materials > 0 && <span>Materials +${a.materials}</span>}
        </div>
      </button>
    );
  }

  function earningsMainScreen() {
    if (completedJobsHistory.length === 0) {
      return (<div style={{ flex: 1, display: "flex", flexDirection: "column" }}>{screenHeader("Earnings")}{emptyState("💵", "No completed payouts yet", "Every job you complete — payout, materials, and tips — will show up here, job by job.")}</div>);
    }

    const nav = earningsNav();
    const { buckets, rangeLabel } = periodData(earningsPeriod, nav.anchor);
    // "Today" is only highlighted when the chart shows the current period.
    const highlightIndex = buckets.findIndex(b => now >= b.start && now < b.end);
    const periodTotal = buckets.reduce((a, b) => a + b.total, 0);
    const maxBucket = Math.max(1, ...buckets.map(b => b.total));
    const periodName = { week: "Week", month: "Month", year: "Year" }[earningsPeriod];
    const periodTitle = nav.isCurrent ? `This ${periodName}` : nav.isLast ? `Last ${periodName}` : periodName;
    const lifetimeTotal = completedJobsHistory.reduce((sum, j) => sum + jobAmount(j).net, 0);
    const totalDurationHrs = completedJobsHistory.reduce((sum, j) => sum + j.durationMin, 0) / 60;
    const avgPerHour = totalDurationHrs > 0 ? Math.round(lifetimeTotal / totalDurationHrs) : 0;

    const bucketSelected = !!selectedBucket;
    const bucketJobs = bucketSelected
      ? completedJobsHistory.filter(j => j.completedAt >= selectedBucket.start && j.completedAt < selectedBucket.end).sort((a, b) => a.completedAt - b.completedAt)
      : [];
    const bucketDurationHrs = bucketJobs.reduce((sum, j) => sum + j.durationMin, 0) / 60;
    const bucketNetTotal = bucketJobs.reduce((sum, j) => sum + jobAmount(j).net, 0);
    const bucketAvgPerHour = bucketDurationHrs > 0 ? Math.round(bucketNetTotal / bucketDurationHrs) : 0;
    const categoryFilteredJobs = completedJobsHistory.filter(j => ledgerCategoryFilter === "all" || j.category === ledgerCategoryFilter);
    const sortedJobs = [...categoryFilteredJobs].sort((a, b) => b.completedAt - a.completedAt); // most-recent-first for the general ledger

    return (
      <div className="hp-scroll" data-earnings-scroll style={{ flex: 1, overflowY: "auto", position: "relative" }}>
        {screenHeader("Earnings")}
        <div style={{ padding: "0 20px 32px" }}>
          {/* Period chart — swipe left/right (or ‹ ›) to move through time; the toggle below picks Week / Month / Year */}
          <div {...periodSwipeHandlers()} data-earnings-chart style={{ background: T.w, border: `1px solid ${T.bd}`, borderRadius: 18, padding: 18, marginBottom: 14, overflow: "hidden", touchAction: "pan-y" }}>
            <div ref={periodSlideRef}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 4 }}>
              <div style={{ fontSize: 12, fontWeight: 800, color: T.ts, textTransform: "uppercase", letterSpacing: 0.3 }}>{periodTitle}</div>
              <div style={{ display: "flex", alignItems: "center", gap: 2 }}>
                <button onClick={() => goEarningsPeriod(-1)} disabled={!nav.canPrev} aria-label={`Previous ${periodName.toLowerCase()}`} className="hp-nav-btn" style={{ width: 26, height: 26, border: "none", background: "none", color: T.tm, fontSize: 18, lineHeight: 1, cursor: nav.canPrev ? "pointer" : "default", opacity: nav.canPrev ? 1 : 0.3, padding: 0 }}>‹</button>
                <div style={{ fontSize: 11, fontWeight: 700, color: T.tm, fontFamily: FONT, fontVariantNumeric: "tabular-nums" }}>{rangeLabel}</div>
                <button onClick={() => goEarningsPeriod(1)} disabled={!nav.canNext} aria-label={`Next ${periodName.toLowerCase()}`} className="hp-nav-btn" style={{ width: 26, height: 26, border: "none", background: "none", color: T.tm, fontSize: 18, lineHeight: 1, cursor: nav.canNext ? "pointer" : "default", opacity: nav.canNext ? 1 : 0.3, padding: 0 }}>›</button>
              </div>
            </div>
            <div style={{ fontSize: 30, fontWeight: 900, color: T.pg, fontFamily: FONT, marginBottom: 16 }}>${periodTotal}</div>
            <div style={{ display: "flex", alignItems: "flex-end", gap: 8, height: 90, marginBottom: 6 }}>
              {buckets.map((b, i) => {
                const isSelected = selectedBucket && selectedBucket.start === b.start && selectedBucket.end === b.end;
                return (
                  <button
                    key={i}
                    onClick={() => clickBucket(b)}
                    aria-label={`${(b.fullLabel || b.label).replace(/ Completed Jobs$/, "")}: ${b.total > 0 ? `$${b.total}` : "no earnings"}`}
                    aria-pressed={!!isSelected}
                    style={{ flex: 1, display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "flex-end", height: "100%", background: "none", border: "none", cursor: b.total > 0 ? "pointer" : "default", padding: 0 }}
                  >
                    <div style={{ fontSize: 9.5, fontWeight: 700, color: T.ts, marginBottom: 3, height: 12 }}>{b.total > 0 ? `$${b.total}` : ""}</div>
                    <div style={{
                      width: "100%", maxWidth: 26, borderRadius: "6px 6px 3px 3px",
                      height: Math.max(4, (b.total / maxBucket) * 62),
                      background: T.pgb,
                      opacity: b.total > 0 ? (!bucketSelected || isSelected ? 1 : 0.35) : 0.25,
                      outline: isSelected ? `2px solid ${T.pgd}` : "none",
                      outlineOffset: 1,
                    }} />
                  </button>
                );
              })}
            </div>
            <div style={{ display: "flex", gap: 8, marginBottom: 10 }}>
              {buckets.map((b, i) => (
                <div key={i} style={{ flex: 1, textAlign: "center", fontSize: 10.5, fontWeight: i === highlightIndex ? 800 : 600, color: i === highlightIndex ? T.pg : T.tm }}>{b.label}</div>
              ))}
            </div>
            </div>
            <div role="tablist" aria-label="Earnings period" style={{ display: "flex", gap: 3, background: T.bg, border: `1px solid ${T.bd}`, borderRadius: 10, padding: 3 }}>
              {[["week", "Week"], ["month", "Month"], ["year", "Year"]].map(([p, label]) => {
                const on = earningsPeriod === p;
                return (
                  <button key={p} role="tab" aria-selected={on} onClick={() => selectEarningsPeriod(p)} style={{ flex: 1, padding: "6px 0", borderRadius: 8, border: "none", background: on ? T.w : "transparent", boxShadow: on ? "0 1px 2px rgba(15,26,23,.12)" : "none", color: on ? T.pg : T.ts, fontSize: 12, fontWeight: on ? 800 : 600, fontFamily: FONT, cursor: "pointer" }}>{label}</button>
                );
              })}
            </div>
          </div>

          {/* Lifetime (tappable → monthly breakdown) + quick stats */}
          <div style={{ display: "flex", gap: 8, marginBottom: 18 }}>
            <button onClick={() => pushEarnings({ view: "monthly" })} style={{ flex: 1, background: T.w, border: `1px solid ${T.bd}`, borderRadius: 14, padding: "12px 8px", textAlign: "center", cursor: "pointer", fontFamily: FONT }}>
              <div style={{ fontSize: 18, fontWeight: 900, color: T.tx }}>${lifetimeTotal}</div>
              <div style={{ fontSize: 10.5, fontWeight: 700, color: T.pg, marginTop: 2 }}>Lifetime ›</div>
            </button>
            {statCard(bucketSelected ? String(bucketJobs.length) : String(completedJobsHistory.length), bucketSelected ? "Jobs In Range" : "Completed Jobs")}
            {statCard(bucketSelected ? `$${bucketAvgPerHour}/hr` : `$${avgPerHour}/hr`, bucketSelected ? "Range Avg Hourly" : "Avg Hourly")}
          </div>

          {/* Ledger — either a single bucket's jobs (swapped in from any period), or the filterable full list */}
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 10 }}>
            <div style={{ fontSize: 13, fontWeight: 800, color: T.tx, fontFamily: FONT, textTransform: "uppercase", letterSpacing: 0.3 }}>
              {bucketSelected ? selectedBucket.fullLabel : (ledgerCategoryFilter === "all" ? "All Completed Jobs" : `${ledgerCategoryFilter} Jobs`)}
            </div>
            {bucketSelected ? (
              <button onClick={() => setSelectedBucket(null)} style={{ display: "flex", alignItems: "center", gap: 4, border: `1px solid ${T.pg}`, background: T.pgt, borderRadius: 10, padding: "5px 9px", cursor: "pointer" }}>
                <span style={{ fontSize: 11.5, fontWeight: 700, color: T.pgd, fontFamily: FONT }}>{selectedBucket.shortLabel}</span>
                <span style={{ fontSize: 12, fontWeight: 800, color: T.pgd }}>✕</span>
              </button>
            ) : ledgerCategoryFilter !== "all" ? (
              <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                <button onClick={() => setLedgerFilterOpen(true)} style={{ display: "flex", alignItems: "center", gap: 4, border: `1px solid ${T.pg}`, background: T.pgt, borderRadius: 10, padding: "5px 9px", cursor: "pointer" }}>
                  <span style={{ fontSize: 12 }}>{iconFor(ledgerCategoryFilter)}</span>
                  <span style={{ fontSize: 11.5, fontWeight: 700, color: T.pgd, fontFamily: FONT }}>{ledgerCategoryFilter}</span>
                </button>
                <button onClick={() => setLedgerCategoryFilter("all")} aria-label="Clear filter" style={{ border: "none", background: "none", cursor: "pointer", color: T.ts, fontSize: 14, fontWeight: 800, padding: 0 }}>✕</button>
              </div>
            ) : (
              <button onClick={() => setLedgerFilterOpen(true)} style={{ display: "flex", alignItems: "center", gap: 5, border: `1px solid ${T.bd}`, background: "transparent", borderRadius: 10, padding: "5px 10px", cursor: "pointer" }}>
                <span style={{ fontSize: 12 }}>⚙️</span>
                <span style={{ fontSize: 11.5, fontWeight: 700, color: T.ts, fontFamily: FONT }}>Filter</span>
              </button>
            )}
          </div>

          {bucketSelected ? (
            bucketJobs.length === 0
              ? <div style={{ textAlign: "center", padding: "24px 0", fontSize: 12.5, fontWeight: 500, color: T.ts, fontFamily: FONT }}>No jobs completed in that range.</div>
              : bucketJobs.map(ledgerRow)
          ) : (
            <>
              {sortedJobs.length === 0 && (
                <div style={{ textAlign: "center", padding: "24px 0", fontSize: 12.5, fontWeight: 500, color: T.ts, fontFamily: FONT }}>No {ledgerCategoryFilter} jobs completed yet.</div>
              )}
              {sortedJobs.map(ledgerRow)}
            </>
          )}

          <div style={{ fontSize: 11, fontWeight: 500, color: T.tm, fontFamily: FONT, textAlign: "center", marginTop: 4, lineHeight: 1.5 }}>
            The payout shown before you accept is exactly what you receive, with no fee taken out. Tips are 100% yours, and materials you purchase are reimbursed in full.
          </div>
        </div>
        {ledgerFilterSheet()}
      </div>
    );
  }

  function monthlyBreakdownScreen() {
    const byMonth = {};
    completedJobsHistory.forEach(j => {
      const key = monthKey(j.completedAt);
      if (!byMonth[key]) byMonth[key] = { key, label: monthLabel(j.completedAt), total: 0, count: 0, sortTs: j.completedAt };
      const a = jobAmount(j);
      byMonth[key].total += a.net;
      byMonth[key].count += 1;
    });
    const months = Object.values(byMonth).sort((a, b) => b.sortTs - a.sortTs);
    return (
      <div className="hp-scroll" data-earnings-scroll style={{ flex: 1, overflowY: "auto" }} {...swipeBackHandlers(popEarnings)}>
        {backHeader("Monthly Breakdown", popEarnings)}
        <div style={{ padding: "0 20px 32px" }}>
          {months.map((m, i) => (
            <button
              key={i}
              onClick={() => pushEarnings({ view: "calendar", monthKey: m.key })}
              style={{ width: "100%", textAlign: "left", background: T.w, border: `1px solid ${T.bd}`, borderRadius: 14, padding: 14, marginBottom: 8, display: "flex", justifyContent: "space-between", alignItems: "center", cursor: "pointer", fontFamily: FONT }}
            >
              <div>
                <div style={{ fontSize: 14, fontWeight: 800, color: T.tx, fontFamily: FONT }}>{m.label}</div>
                <div style={{ fontSize: 11.5, fontWeight: 600, color: T.ts, fontFamily: FONT, marginTop: 2 }}>{m.count} job{m.count === 1 ? "" : "s"} · avg ${Math.round(m.total / m.count)}/job</div>
              </div>
              <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                <div style={{ fontSize: 18, fontWeight: 900, color: T.pg, fontFamily: FONT }}>${m.total}</div>
                <span style={{ color: T.tm, fontSize: 15 }}>›</span>
              </div>
            </button>
          ))}
        </div>
      </div>
    );
  }

  function calendarScreen(monthKeyStr) {
    const [year, month] = monthKeyStr.split("-").map(Number);
    const firstOfMonth = new Date(year, month, 1);
    const daysInMonth = new Date(year, month + 1, 0).getDate();
    const startWeekday = firstOfMonth.getDay();
    const dayMap = {};
    completedJobsHistory.forEach(j => {
      const d = new Date(j.completedAt);
      if (d.getFullYear() === year && d.getMonth() === month) {
        const key = d.getDate();
        if (!dayMap[key]) dayMap[key] = { total: 0, count: 0 };
        dayMap[key].total += jobAmount(j).net;
        dayMap[key].count += 1;
      }
    });
    const cells = [];
    for (let i = 0; i < startWeekday; i++) cells.push(null);
    for (let d = 1; d <= daysInMonth; d++) cells.push(d);

    return (
      <div className="hp-scroll" data-earnings-scroll style={{ flex: 1, overflowY: "auto" }} {...swipeBackHandlers(popEarnings)}>
        {backHeader(monthLabel(firstOfMonth.getTime()), popEarnings)}
        <div style={{ padding: "0 20px 32px" }}>
          <div style={{ display: "grid", gridTemplateColumns: "repeat(7, 1fr)", gap: 6, marginBottom: 8 }}>
            {["S", "M", "T", "W", "T", "F", "S"].map((d, i) => (
              <div key={i} style={{ textAlign: "center", fontSize: 10.5, fontWeight: 700, color: T.tm }}>{d}</div>
            ))}
          </div>
          <div style={{ display: "grid", gridTemplateColumns: "repeat(7, 1fr)", gap: 6 }}>
            {cells.map((day, i) => {
              if (day === null) return <div key={i} />;
              const info = dayMap[day];
              const hasJobs = !!info;
              return (
                <button
                  key={i}
                  onClick={() => hasJobs && pushEarnings({ view: "day", dateKey: `${year}-${month}-${day}` })}
                  aria-label={`${new Date(year, month, day).toLocaleDateString(undefined, { month: "long", day: "numeric" })}, ${hasJobs ? `${info.count} job${info.count === 1 ? "" : "s"}, $${info.total}` : "no jobs"}`}
                  aria-disabled={hasJobs ? undefined : "true"}
                  tabIndex={hasJobs ? undefined : -1}
                  style={{
                    aspectRatio: "1", borderRadius: 10, border: `1px solid ${hasJobs ? T.pg : T.bd}`,
                    background: hasJobs ? T.pgt : T.w, cursor: hasJobs ? "pointer" : "default",
                    display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", padding: 2,
                  }}
                >
                  <span style={{ fontSize: 11.5, fontWeight: 700, color: hasJobs ? T.pgd : T.tm }}>{day}</span>
                  {hasJobs && <span style={{ fontSize: 9, fontWeight: 800, color: T.pgd, marginTop: 1 }}>${info.total}</span>}
                </button>
              );
            })}
          </div>
        </div>
      </div>
    );
  }

  function dayDetailScreen(dateKeyStr) {
    const [year, month, day] = dateKeyStr.split("-").map(Number);
    const dayJobs = completedJobsHistory
      .filter(j => { const d = new Date(j.completedAt); return d.getFullYear() === year && d.getMonth() === month && d.getDate() === day; })
      .sort((a, b) => a.completedAt - b.completedAt); // order completed
    const label = new Date(year, month, day).toLocaleDateString(undefined, { weekday: "long", month: "short", day: "numeric", year: "numeric" });
    return (
      <div className="hp-scroll" data-earnings-scroll style={{ flex: 1, overflowY: "auto" }} {...swipeBackHandlers(popEarnings)}>
        {backHeader(label, popEarnings)}
        <div style={{ padding: "0 20px 32px" }}>
          {dayJobs.length === 0
            ? <div style={{ textAlign: "center", padding: "24px 0", fontSize: 12.5, fontWeight: 500, color: T.ts, fontFamily: FONT }}>No jobs completed that day.</div>
            : dayJobs.map(ledgerRow)}
        </div>
      </div>
    );
  }

  /* ── Job Earnings Statement document. Same document system as Haven
     Customer receipts (always light, HAVEN wordmark, small-caps sections,
     a heavy rule above the total) so both read as Haven paperwork.
     Earnings (labor or fee, plus tip) and materials reimbursement are kept
     apart: reimbursement repays what the Pro spent; it is not earnings.
     Amounts come from jobAmount(); nothing here recalculates pay. No
     statement number or payment status is shown: none exists yet. ── */
  const STMT = { paper: "#FFFFFF", tint: "#F5F2ED", tx: "#1C2B3A", ts: "#5A6B78", tm: "#66727C", bd: "#E5DED4", ok: "#047857", okBg: "#ECFDF5", dx: "#43536B", dxBg: "#EEF1F5" };
  const stmtMoney = n => "$" + (Math.round((Number(n) || 0) * 100) / 100).toFixed(2);
  const stmtDate = ts => new Date(ts).toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric" });
  const stmtTime = ts => new Date(ts).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });
  // A job reference only when the job has a real backend id (UUID).
  const stmtJobRef = job => (typeof job.id === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-/i.test(job.id)) ? job.id.slice(0, 8).toUpperCase() : null;
  function stmtEarningLabel(job) {
    return job.status === "inspection_completed" ? "Inspection visit" : job.status === "materials_declined" ? "Convenience fee" : "Labor payout";
  }
  function earningsStatementBody(job) {
    const a = jobAmount(job);
    const isInspectionOnly = job.status === "inspection_completed";
    const isMaterialsDeclined = job.status === "materials_declined";
    const earnings = a.gross + a.tip;
    const ref = stmtJobRef(job);
    const proName = `${firstName || ""} ${lastName || ""}`.trim();
    const label = { fontSize: 10, fontWeight: 700, color: STMT.tm, letterSpacing: 0.6, marginBottom: 6, fontFamily: FONT };
    const line = (l, v) => (
      <div key={l} style={{ display: "flex", justifyContent: "space-between", marginBottom: 9 }}>
        <span style={{ fontSize: 13, color: STMT.ts, fontFamily: FONT }}>{l}</span>
        <span style={{ fontSize: 13, color: STMT.tx, fontWeight: 600, fontFamily: FONT }}>{v}</span>
      </div>
    );
    return (
      <div style={{ background: STMT.paper, borderRadius: 18, padding: 20, boxShadow: "0 2px 12px rgba(28,43,58,.08)", color: STMT.tx, fontFamily: FONT }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", paddingBottom: 16, marginBottom: 18, borderBottom: `2px solid ${STMT.tx}` }}>
          <div>
            <div style={{ fontSize: 20, fontWeight: 900, letterSpacing: 3, color: STMT.tx }}>HAVEN</div>
            <div style={{ fontSize: 10, color: STMT.ts, marginTop: 2 }}>Haven Pro · Earnings</div>
          </div>
          <div style={{ textAlign: "right" }}>
            <div style={{ fontSize: 11, fontWeight: 800, letterSpacing: 1.5, color: STMT.tx }}>EARNINGS STATEMENT</div>
            {ref && <div style={{ fontSize: 10.5, color: STMT.ts, marginTop: 3 }}>Job {ref}</div>}
            <div style={{ fontSize: 11, color: STMT.ts, marginTop: 5 }}>{stmtDate(job.completedAt)}</div>
          </div>
        </div>

        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 16, marginBottom: 18 }}>
          {proName ? (
            <div>
              <div style={label}>PRO</div>
              <div style={{ fontSize: 13, fontWeight: 700 }}>{proName}</div>
              <div style={{ fontSize: 12, color: STMT.ts, marginTop: 2 }}>via Haven</div>
            </div>
          ) : <div aria-hidden="true" />}
          <div>
            <div style={label}>SERVICE LOCATION</div>
            <div style={{ fontSize: 13, fontWeight: 700 }}>{job.city}</div>
          </div>
        </div>

        <div style={{ display: "flex", alignItems: "center", gap: 12, background: STMT.tint, borderRadius: 14, padding: 14, marginBottom: 18 }}>
          <div style={{ width: 40, height: 40, borderRadius: 20, background: STMT.paper, display: "flex", alignItems: "center", justifyContent: "center", flexShrink: 0, fontSize: 20 }}>{iconFor(job.category)}</div>
          <div style={{ flex: 1, minWidth: 0 }}>
            <div style={{ fontWeight: 700, fontSize: 14 }}>{job.title}</div>
            <div style={{ fontSize: 11, color: STMT.ts, marginTop: 1 }}>{job.category} · Completed {stmtDate(job.completedAt)} at {stmtTime(job.completedAt)}</div>
            <span style={{ display: "inline-block", marginTop: 6, fontSize: 10.5, fontWeight: 800, letterSpacing: 0.3, padding: "2px 9px", borderRadius: 8, color: (isInspectionOnly || isMaterialsDeclined) ? STMT.dx : STMT.ok, background: (isInspectionOnly || isMaterialsDeclined) ? STMT.dxBg : STMT.okBg }}>
              {isInspectionOnly ? "Inspection completed" : isMaterialsDeclined ? "Not completed: materials declined" : "Full repair"}
            </span>
          </div>
        </div>

        {job.jobNotes && (
          <div style={{ marginBottom: 18 }}>
            <div style={label}>JOB NOTES</div>
            <div style={{ fontSize: 12, color: STMT.ts, lineHeight: 1.6 }}>{job.jobNotes}</div>
          </div>
        )}

        <div style={{ marginBottom: a.materials > 0 ? 18 : 6 }}>
          <div style={label}>EARNINGS</div>
          {line(stmtEarningLabel(job), stmtMoney(a.gross))}
          {a.tip > 0 && line("Tip (100% yours)", stmtMoney(a.tip))}
          <div style={{ borderTop: `2px solid ${STMT.tx}`, marginTop: 6, paddingTop: 12, display: "flex", justifyContent: "space-between", alignItems: "baseline" }}>
            <span style={{ fontSize: 14, fontWeight: 800 }}>Total earnings</span>
            <span style={{ fontSize: 20, fontWeight: 900 }}>{stmtMoney(earnings)}</span>
          </div>
        </div>

        {a.materials > 0 && (
          <div style={{ background: STMT.tint, borderRadius: 14, padding: 14, marginBottom: 6 }}>
            <div style={label}>MATERIALS REIMBURSEMENT</div>
            {line(`Materials you bought${job.materialsReceiptPhoto ? " · receipt on file" : ""}`, stmtMoney(a.materials))}
            <div style={{ fontSize: 11, color: STMT.ts, lineHeight: 1.5 }}>Repays what you spent, in full. It isn't earnings.</div>
            {job.materialsReceiptPhoto && <img src={job.materialsReceiptPhoto} alt="Materials receipt" style={{ width: 44, height: 44, borderRadius: 10, objectFit: "cover", border: `1px solid ${STMT.bd}`, marginTop: 10 }} />}
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", borderTop: `1px solid ${STMT.bd}`, marginTop: 12, paddingTop: 10 }}>
              <span style={{ fontSize: 12.5, fontWeight: 700 }}>Earnings + reimbursement</span>
              <span style={{ fontSize: 14, fontWeight: 800 }}>{stmtMoney(a.net)}</span>
            </div>
          </div>
        )}

        <div style={{ borderTop: `1px solid ${STMT.bd}`, paddingTop: 14, marginTop: 14, textAlign: "center" }}>
          <div style={{ fontSize: 10.5, color: STMT.tm, lineHeight: 1.6 }}>Recordkeeping document, not a tax form. Year-end tax documents will appear under Tax Documents once available.</div>
        </div>
      </div>
    );
  }

  function statementShareText(job) {
    const a = jobAmount(job);
    const ref = stmtJobRef(job);
    return [
      "Haven Pro — Earnings Statement" + (ref ? ` · Job ${ref}` : ""),
      `${job.title} · ${job.category} · ${job.city}`,
      `Completed ${stmtDate(job.completedAt)}`,
      "",
      "EARNINGS",
      `${stmtEarningLabel(job)}: ${stmtMoney(a.gross)}`,
      a.tip ? `Tip (100% yours): ${stmtMoney(a.tip)}` : null,
      `Total earnings: ${stmtMoney(a.gross + a.tip)}`,
      a.materials ? "" : null,
      a.materials ? "MATERIALS REIMBURSEMENT (repays what you spent; not earnings)" : null,
      a.materials ? `Materials you bought: ${stmtMoney(a.materials)}` : null,
      a.materials ? `Earnings + reimbursement: ${stmtMoney(a.net)}` : null,
      "",
      "Recordkeeping document, not a tax form.",
    ].filter(x => x !== null).join("\n");
  }
  async function shareStatement(job) {
    const text = statementShareText(job);
    try {
      if (typeof navigator !== "undefined" && navigator.share) { await navigator.share({ title: "Haven Pro earnings statement", text }); return; }
    } catch (e) { if (e && e.name === "AbortError") return; }
    try {
      if (typeof navigator !== "undefined" && navigator.clipboard) { await navigator.clipboard.writeText(text); showToast("Statement copied"); return; }
    } catch (_) {}
    showToast("Sharing isn't available on this device");
  }
  function printStatement() {
    try { window.print(); } catch (_) {}
  }

  function earningsStatementScreen(jobId) {
    const job = completedJobsHistory.find(j => j.id === jobId);
    if (!job) return monthlyBreakdownScreen();
    return (
      <div className="hp-scroll" data-earnings-scroll style={{ flex: 1, overflowY: "auto" }} {...swipeBackHandlers(popEarnings)}>
        {backHeader("Job Earnings Statement", popEarnings)}
        <div style={{ padding: "0 20px 32px" }}>
          <div data-print-statement>{earningsStatementBody(job)}</div>
          <div className="hp-no-print" style={{ display: "flex", gap: 8, marginTop: 12 }}>
            <button onClick={() => shareStatement(job)} style={{ flex: 1, padding: "12px 0", borderRadius: 12, border: `1px solid ${T.pg}`, background: "transparent", color: T.pg, fontSize: 13.5, fontWeight: 800, fontFamily: FONT, cursor: "pointer" }}>⬆️ Share</button>
            <button onClick={printStatement} style={{ flex: 1, padding: "12px 0", borderRadius: 12, border: `1px solid ${T.bd}`, background: T.w, color: T.tx, fontSize: 13.5, fontWeight: 800, fontFamily: FONT, cursor: "pointer" }}>🖨️ Print</button>
          </div>

        </div>
      </div>
    );
  }

  function earningsScreen(v = currentEarningsView) {
    if (v.view === "monthly") return monthlyBreakdownScreen();
    if (v.view === "calendar") return calendarScreen(v.monthKey);
    if (v.view === "day") return dayDetailScreen(v.dateKey);
    if (v.view === "earningsStatement") return earningsStatementScreen(v.jobId);
    return earningsMainScreen();
  }
  /* ── Shared chat bubble list — used by both the per-job customer thread
     and the support chat, so they look and behave identically. ── */
  function chatBubbles(messages) {
    return messages.map((m, i) => {
      const fromPro = m.from === "pro";
      return (
        <div key={i} style={{ display: "flex", justifyContent: fromPro ? "flex-end" : "flex-start", marginBottom: 8 }}>
          <div style={{
            maxWidth: "75%", background: fromPro ? T.cta : T.w, color: fromPro ? "#FFFFFF" : T.tx,
            border: fromPro ? "none" : `1px solid ${T.bd}`, borderRadius: 14, padding: "10px 13px",
            fontSize: 13, fontWeight: 500, fontFamily: FONT, lineHeight: 1.4,
          }}>
            {m.text}
          </div>
        </div>
      );
    });
  }

  function chatInputBar(value, onChange, onSend) {
    return (
      <div style={{ display: "flex", gap: 8, padding: "12px 20px", borderTop: `1px solid ${T.bd}`, background: T.bg }}>
        <input
          value={value}
          onChange={e => onChange(e.target.value)}
          onKeyDown={e => { if (e.key === "Enter") onSend(); }}
          placeholder="Type a message…"
          aria-label="Message"
          style={{ flex: 1, padding: "10px 14px", borderRadius: 20, border: `1px solid ${T.bd}`, background: T.w, color: T.tx, fontSize: 16, fontFamily: FONT, outline: "none" }}
        />
        <button onClick={onSend} style={{ width: 40, height: 40, borderRadius: "50%", border: "none", background: T.cta, color: "#fff", fontSize: 16, cursor: "pointer", flexShrink: 0 }}>➤</button>
      </div>
    );
  }

  function messageThreadScreen(jobId) {
    const job = activeJobs.find(j => j.id === jobId);
    if (!job) return messagesListScreen();
    const thread = jobMessages[jobId] || [];
    return (
      <div style={{ flex: 1, display: "flex", flexDirection: "column" }} {...swipeBackHandlers(popMessages)}>
        {backHeader(job.customerName, popMessages)}
        <div style={{ fontSize: 11, fontWeight: 600, color: T.tm, fontFamily: FONT, textAlign: "center", marginBottom: 6 }}>{job.title} · {job.category}</div>
        {CUSTOMER_MESSAGING_CONNECTED ? null : (
          <div role="status" style={{ margin: "6px 20px 4px", padding: "10px 14px", borderRadius: 12, background: T.w, border: `1px solid ${T.bd}`, fontSize: 12.5, fontWeight: 600, color: T.ts, fontFamily: FONT, textAlign: "center", lineHeight: 1.5 }}>
            Messaging customers isn't available yet, so messages can't be sent or received here.
          </div>
        )}
        <div className="hp-scroll" style={{ flex: 1, overflowY: "auto", padding: "0 20px 12px" }}>
          {thread.length === 0
            ? <div style={{ textAlign: "center", fontSize: 12.5, fontWeight: 500, color: T.ts, fontFamily: FONT, marginTop: 24 }}>Your conversation with {job.customerName} will appear here once messaging is available.</div>
            : chatBubbles(thread)}
        </div>
      </div>
    );
  }

  function messagesListScreen() {
    if (activeJobs.length === 0) {
      return (<div style={{ flex: 1, display: "flex", flexDirection: "column" }}>{screenHeader("Messages")}{emptyState("💬", "No conversations yet", "Messages with customers appear here once you accept a job.")}</div>);
    }
    return (
      <div className="hp-scroll" style={{ flex: 1, overflowY: "auto" }}>
        {screenHeader("Messages")}
        <div style={{ padding: "0 20px 32px" }}>
          {activeJobs.map(job => {
            const thread = jobMessages[job.id] || [];
            const last = thread[thread.length - 1];
            return (
              <button
                key={job.id}
                onClick={() => pushMessages({ view: "thread", jobId: job.id })}
                style={{ width: "100%", textAlign: "left", display: "flex", alignItems: "center", gap: 12, background: T.w, border: `1px solid ${T.bd}`, borderRadius: 16, padding: 14, marginBottom: 10, cursor: "pointer", fontFamily: FONT }}
              >
                <div style={{ width: 42, height: 42, borderRadius: "50%", background: T.pgt, display: "flex", alignItems: "center", justifyContent: "center", fontSize: 18, flexShrink: 0 }}>👤</div>
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ fontSize: 14, fontWeight: 800, color: T.tx }}>{job.customerName}</div>
                  <div style={{ fontSize: 12, fontWeight: 500, color: T.ts, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                    {last ? last.text : `${job.title} · Messaging not available yet`}
                  </div>
                </div>
              </button>
            );
          })}
        </div>
      </div>
    );
  }

  function messagesScreen(v = currentMessagesView) {
    if (v.view === "thread") return messageThreadScreen(v.jobId);
    return messagesListScreen();
  }

  /* ── Profile — main summary + sub-screens (edit / categories / settings) ── */
  function statCard(value, label) {
    return (
      <div style={{ flex: 1, background: T.w, border: `1px solid ${T.bd}`, borderRadius: 14, padding: "12px 8px", textAlign: "center" }}>
        <div style={{ fontSize: 18, fontWeight: 900, color: T.tx, fontFamily: FONT }}>{value}</div>
        <div style={{ fontSize: 10.5, fontWeight: 700, color: T.ts, fontFamily: FONT, marginTop: 2 }}>{label}</div>
      </div>
    );
  }
  function infoRow(icon, label, status) {
    return (
      <div style={{ display: "flex", alignItems: "center", gap: 12, padding: "13px 14px", background: T.w, border: `1px solid ${T.bd}`, borderRadius: 14, marginBottom: 8 }}>
        <span style={{ fontSize: 17 }}>{icon}</span>
        <span style={{ flex: 1, fontSize: 13.5, fontWeight: 600, color: T.tx, fontFamily: FONT }}>{label}</span>
        <span style={{ fontSize: 11.5, fontWeight: 700, color: T.pg, fontFamily: FONT }}>{status}</span>
      </div>
    );
  }
  function navRow(icon, label, valueText, onClick, soon) {
    return (
      <button
        onClick={onClick}
        disabled={!onClick}
        style={{ width: "100%", display: "flex", alignItems: "center", gap: 12, padding: "14px 14px", background: T.w, border: `1px solid ${T.bd}`, borderRadius: 14, marginBottom: 8, cursor: onClick ? "pointer" : "default", opacity: soon ? 0.55 : 1, textAlign: "left", fontFamily: FONT }}
      >
        <span style={{ fontSize: 17 }}>{icon}</span>
        <span style={{ flex: 1, minWidth: 0 }}>
          <div style={{ fontSize: 13.5, fontWeight: 700, color: T.tx }}>{label}</div>
          {valueText && <div style={{ fontSize: 12, fontWeight: 500, color: T.ts, marginTop: 1, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{valueText}</div>}
        </span>
        {soon ? <span style={{ fontSize: 10.5, fontWeight: 700, color: T.tm, background: T.soonBg, borderRadius: 6, padding: "3px 7px" }}>SOON</span> : onClick && <span style={{ color: T.tm, fontSize: 15 }}>›</span>}
      </button>
    );
  }
  function sectionLabel(text) {
    return <div style={{ fontSize: 13, fontWeight: 800, color: T.tx, fontFamily: FONT, textTransform: "uppercase", letterSpacing: 0.3, marginBottom: 10 }}>{text}</div>;
  }
  /* ── Shared labeled text input — used by every Earnings Setup /
     Verification form so they look and behave identically. ── */
  function formField(label, value, onChange, placeholder, inputMode, type) {
    return (
      <div style={{ marginBottom: 14 }}>
        <div style={{ fontSize: 11.5, fontWeight: 700, color: T.ts, fontFamily: FONT, marginBottom: 6, textTransform: "uppercase", letterSpacing: 0.3 }}>{label}</div>
        <input
          value={value}
          onChange={e => onChange(e.target.value)}
          placeholder={placeholder}
          aria-label={label}
          inputMode={inputMode}
          type={type || "text"}
          style={{ width: "100%", padding: "12px 14px", borderRadius: 12, border: `1px solid ${T.bd}`, background: T.w, color: T.tx, fontSize: 16, fontFamily: FONT, outline: "none" }}
        />
      </div>
    );
  }
  function subScreenHeader(title, onCancel, onSave, saveLabel) {
    return (
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", padding: "28px 20px 16px" }}>
        <button onClick={onCancel} style={{ border: "none", background: "none", color: T.ts, fontWeight: 700, fontSize: 14, fontFamily: FONT, cursor: "pointer", padding: "12px 10px", margin: "-11px -4px" }}>Cancel</button>
        <div style={{ fontSize: 15.5, fontWeight: 800, color: T.tx, fontFamily: FONT }}>{title}</div>
        {onSave ? (
          <button onClick={onSave} style={{ border: "none", background: "none", color: T.pg, fontWeight: 800, fontSize: 14, fontFamily: FONT, cursor: "pointer", padding: "12px 10px", margin: "-11px -4px" }}>{saveLabel || "Save"}</button>
        ) : <div style={{ width: 44 }} />}
      </div>
    );
  }

  /* ── Pure back-navigation header (no draft/save semantics) — used for
     Earnings drill-down screens and Settings. Pairs with swipe-back. ── */
  function backHeader(title, onBack) {
    return (
      <div style={{ display: "flex", alignItems: "center", gap: 8, padding: "28px 20px 16px" }}>
        <button onClick={onBack} aria-label="Back" style={{ border: "none", background: "none", color: T.pg, fontSize: 22, fontWeight: 800, cursor: "pointer", padding: "11px 18px 11px 16px", margin: "-11px -14px -11px -16px", lineHeight: 1 }}>‹</button>
        <div style={{ fontSize: 17, fontWeight: 800, color: T.tx, fontFamily: FONT }}>{title}</div>
      </div>
    );
  }

  function profileMainScreen() {
    const enabled = CATEGORIES.filter(c => workCategories.has(c.name));
    const catSummary = enabled.length === 0 ? "None selected" : enabled.length <= 2 ? enabled.map(c => c.name).join(", ") : `${enabled.slice(0, 2).map(c => c.name).join(", ")} +${enabled.length - 2} more`;
    const hasHistory = completedJobsHistory.length > 0;
    const memberSinceText = accountCreatedAt ? `Member since ${new Date(accountCreatedAt).toLocaleDateString(undefined, { month: "short", year: "numeric" })}` : "New member";
    return (
      <div className="hp-scroll" style={{ flex: 1, overflowY: "auto" }}>
        {screenHeader("Profile")}
        <div style={{ padding: "4px 20px 32px" }}>
          {/* A. Summary card */}
          <div style={{ background: T.w, border: `1px solid ${T.bd}`, borderRadius: 18, padding: 16, marginBottom: 14 }}>
            <div style={{ display: "flex", alignItems: "center", gap: 14, marginBottom: 12 }}>
              <div style={{ width: 60, height: 60, borderRadius: "50%", background: T.pgt, display: "flex", alignItems: "center", justifyContent: "center", fontSize: 26, flexShrink: 0, overflow: "hidden" }}>
                {avatarPhoto ? <img src={avatarPhoto} alt="Profile" style={{ width: "100%", height: "100%", objectFit: "cover" }} /> : avatarEmoji}
              </div>
              <div style={{ minWidth: 0 }}>
                <div style={{ fontSize: 17, fontWeight: 800, color: T.tx, fontFamily: FONT }}>{firstName || "New Pro"} {lastName}</div>
                <div style={{ fontSize: 11.5, fontWeight: 600, color: T.tm, fontFamily: FONT, marginTop: 3 }}>{memberSinceText}</div>
              </div>
            </div>
            <div style={{ display: "flex", gap: 8, marginBottom: 12 }}>
              {statCard(hasHistory ? "92" : "New", "Trust Score")}
              {statCard(hasHistory ? "4.9 ★" : "New", hasHistory ? "Rating (128)" : "Rating")}
              {statCard(String(completedJobsHistory.length), "Completed")}
            </div>
            {!hasHistory && (
              <div style={{ fontSize: 11, fontWeight: 500, color: T.tm, fontFamily: FONT, marginBottom: 12, lineHeight: 1.4 }}>
                Trust Score and rating build up once you've completed a few jobs.
              </div>
            )}
            <button onClick={openEditProfile} style={{ width: "100%", padding: "12px 0", borderRadius: 12, border: `1px solid ${T.pg}`, background: "transparent", color: T.pg, fontSize: 13.5, fontWeight: 800, fontFamily: FONT, cursor: "pointer" }}>Edit Profile</button>
          </div>

          <div style={{ marginBottom: 14 }}>
            {sectionLabel("About")}
            <div style={{ background: T.w, border: `1px solid ${T.bd}`, borderRadius: 14, padding: 14, fontSize: 13, fontWeight: 500, color: T.ts, fontFamily: FONT, lineHeight: 1.55 }}>{about}</div>
          </div>

          {/* Haven Pro Setup — readiness banner, links to the Verification Center */}
          <button
            onClick={() => setProfileView("verificationCenter")}
            style={{ width: "100%", textAlign: "left", display: "flex", alignItems: "center", gap: 12, background: marketplaceReady ? T.pgt : T.dxBg, border: `1px solid ${marketplaceReady ? T.pg : T.dxBd}`, borderRadius: 14, padding: 14, marginBottom: 14, cursor: "pointer", fontFamily: FONT }}
          >
            <div style={{ fontSize: 20 }}>{marketplaceReady ? "✅" : "🛡️"}</div>
            <div style={{ flex: 1 }}>
              <div style={{ fontSize: 13.5, fontWeight: 800, color: marketplaceReady ? T.pgd : T.dxTx }}>Haven Pro Setup — {readinessPercent}%</div>
              <div style={{ fontSize: 11.5, fontWeight: 600, color: marketplaceReady ? T.pgd : T.dxTx, opacity: 0.85, marginTop: 1 }}>{marketplaceReady ? "Marketplace ready" : "Action required before accepting jobs"}</div>
            </div>
            <span style={{ color: marketplaceReady ? T.pgd : T.dxTx, fontSize: 15 }}>›</span>
          </button>

          {/* B. Work setup */}
          <div style={{ marginBottom: 14 }}>
            {sectionLabel("Work Setup")}
            {navRow("🗂️", "Work Categories", catSummary, openManageCategories)}
            <div style={{ background: T.w, border: `1px solid ${T.bd}`, borderRadius: 14, padding: 14, marginBottom: 8 }}>
              <div style={{ fontSize: 13.5, fontWeight: 700, color: T.tx, fontFamily: FONT, marginBottom: 8 }}>Travel Radius</div>
              <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                {RADIUS_OPTIONS.map(r => pill(`${r} mi`, null, travelRadius === r, () => setTravelRadius(r), "radius-" + r))}
              </div>
            </div>
            {navRow("📍", "Service Area", `${homeCity} and surrounding areas`, null)}
          </div>

          {/* C. Verification */}
          <div style={{ marginBottom: 14 }}>
            {sectionLabel("Verification")}
            {navRow("🪪", "Identity", statusLabelText(shownStatus(identityVerification.status)), () => setProfileView("identity"))}
            {navRow(backgroundCheckIcon(), "Background Check", statusLabelText(shownStatus(backgroundCheck.status)), () => setProfileView("backgroundCheck"))}
            {navRow("📜", "Professional Credentials", `${credentials.filter(c => c.status === "verified").length} verified · ${credentials.length} total`, () => setProfileView("credentials"))}
          </div>

          {/* D. Payouts & Tax */}
          <div style={{ marginBottom: 14 }}>
            {sectionLabel("Payouts & Tax")}
            {navRow("🏦", "Payout Method", statusLabelText(shownStatus(payoutAccount.status)), () => setProfileView("payout"))}
            {navRow("🧾", "Tax Information", statusLabelText(shownStatus(taxProfile.status)), openTaxInfo)}
          </div>

          {accountSection()}

          {/* E. Settings — single destination */}
          <div style={{ marginBottom: 8 }}>
            {sectionLabel("Settings")}
            {navRow("⚙️", "Settings", "Notifications, Appearance, Help & Support", () => setProfileView("settings"))}
          </div>

          {profileSignOut()}
        </div>
      </div>
    );
  }

  function manageCategoriesScreen() {
    const draft = categoriesDraft || new Set(workCategories);
    function toggle(name) {
      const next = new Set(draft);
      next.has(name) ? next.delete(name) : next.add(name);
      setCategoriesDraft(next);
    }
    return (
      <div className="hp-scroll" style={{ flex: 1, overflowY: "auto" }} {...swipeBackHandlers(cancelCategories)}>
        {subScreenHeader("Work Categories", cancelCategories, saveCategories)}
        <div style={{ padding: "0 20px 32px" }}>
          <div style={{ fontSize: 13, fontWeight: 500, color: T.ts, fontFamily: FONT, marginBottom: 18, lineHeight: 1.5 }}>
            These determine which jobs enter your marketplace pool. Home filters can narrow this further, but jobs outside these categories never appear.
          </div>
          {CATEGORY_GROUPS.map(g => (
            <div key={g.group} style={{ marginBottom: 18 }}>
              {sectionLabel(g.group)}
              <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
                {g.categories.map(c => pill(c.name, c.icon, draft.has(c.name), () => toggle(c.name), g.group + "-" + c.name))}
              </div>
            </div>
          ))}
        </div>
      </div>
    );
  }

  /* ── Shared status vocabulary — one place mapping every status string
     used across Identity/Background/Credentials/Payouts/Tax to
     a label and a color family, so they all look consistent. ── */
  function statusLabelText(status) {
    const map = {
      not_started: "Not Started", session_created: "Session Created", pending: "Pending", verified: "Verified",
      needs_review: "Needs Review", failed: "Failed", expired: "Expired",
      consent_required: "Consent Required", invited: "Invited", clear: "Clear", consider: "Consider", disputed: "Disputed", suspended: "Suspended",
      self_reported: "Self-Reported", verification_available: "Ready to Verify", unable_to_verify: "Unable to Verify", rejected: "Rejected",
      restricted: "Restricted", enabled: "Enabled", not_available: "Not available yet",
    };
    return map[status] || status;
  }
  function notAvailableNote() {
    return (
      <div role="status" style={{ background: T.w, border: `1px solid ${T.bd}`, borderRadius: 14, padding: 16, marginBottom: 14, fontSize: 12.5, fontWeight: 600, color: T.ts, fontFamily: FONT, textAlign: "center", lineHeight: 1.5 }}>
        This step isn't available yet. Haven will open it once its verification and payout partners are connected. Until then, accepting jobs stays locked.
      </div>
    );
  }
  // PRO-02: a green check only when the check is actually clear; otherwise the
  // shield the setup card already uses for "not ready yet".
  function backgroundCheckIcon() {
    return shownStatus(backgroundCheck.status) === "clear" ? "✅" : "🛡️";
  }
  function statusPill(status) {
    const positive = ["verified", "clear", "enabled"].includes(status);
    const negative = ["failed", "rejected", "unable_to_verify", "expired", "suspended", "disputed"].includes(status);
    const warning = ["pending", "session_created", "invited", "needs_review", "restricted", "consent_required", "consider", "verification_available"].includes(status);
    const v = positive
      ? { bg: T.pgt, fg: T.pgd, bd: T.pg }
      : negative
      ? { bg: T.emBg, fg: T.emTx, bd: T.emBd }
      : warning
      ? { bg: T.dxBg, fg: T.dxTx, bd: T.dxBd }
      : { bg: T.soonBg, fg: T.tm, bd: T.bd };
    return <span style={{ fontSize: 11, fontWeight: 700, color: v.fg, background: v.bg, border: `1px solid ${v.bd}`, borderRadius: 8, padding: "4px 10px" }}>{statusLabelText(status)}</span>;
  }
  /* Dev-only test controls simulating a provider webhook result — these do
     NOT exist in the real user-facing flow. Production replaces every one
     of these buttons with the actual provider integration (Persona /
     Checkr / Stripe Connect / a per-credential verification adapter). */
  function devTestPanel(label, options) {
    // Phase 1B A2: QA testers only, confirmed by the server for this session.
    if (!qaTester || !authSession || !authSession.id || accountSourceRef.current !== "auth") return null;
    return (
      <div style={{ marginTop: 18, padding: 12, borderRadius: 10, border: `1px dashed ${T.tm}` }}>
        <div style={{ fontSize: 9.5, fontWeight: 800, color: T.tm, textTransform: "uppercase", letterSpacing: 0.5, marginBottom: 8, fontFamily: "monospace" }}>⚙ Dev Testing — simulate {label} provider webhook</div>
        <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
          {options.map((o, i) => (
            <button key={i} onClick={o.onClick} disabled={qaBusy} style={{ fontSize: 10, fontWeight: 700, padding: "5px 9px", borderRadius: 7, border: `1px solid ${T.tm}`, background: "transparent", color: T.ts, cursor: "pointer", fontFamily: "monospace" }}>{o.label}</button>
          ))}
        </div>
      </div>
    );
  }

  function identityScreen() {
    const bothCaptured = identityProgress.idCaptured && identityProgress.selfieCaptured;
    const status = shownStatus(identityVerification.status);
    return (
      <div className="hp-scroll" style={{ flex: 1, overflowY: "auto" }} {...swipeBackHandlers(() => setProfileView("verificationCenter"))}>
        {backHeader("Identity Verification", () => setProfileView("verificationCenter"))}
        <div style={{ padding: "0 20px 32px" }}>
          <div style={{ fontSize: 12.5, fontWeight: 500, color: T.ts, fontFamily: FONT, marginBottom: 6, lineHeight: 1.5 }}>
            Customers trust Haven Pros inside their homes. Identity verification is required before you can accept jobs.
          </div>
          <div style={{ fontSize: 11, fontWeight: 600, color: T.tm, fontFamily: FONT, marginBottom: 16 }}>Verified by Persona, Haven's identity partner — Haven never reviews your ID directly.</div>
          <div style={{ marginBottom: 16 }}>{statusPill(status)}</div>
{status === "not_available" && notAvailableNote()}

          {status === "not_started" && (
            <button onClick={startIdentityVerification} style={{ width: "100%", padding: "13px 0", borderRadius: 14, border: "none", background: T.cta, color: "#fff", fontSize: 14.5, fontWeight: 800, fontFamily: FONT, cursor: "pointer" }}>
              Start Identity Verification
            </button>
          )}

          {status === "session_created" && (
            <>
              <div style={{ fontSize: 11.5, fontWeight: 600, color: T.ts, fontFamily: FONT, marginBottom: 10 }}>This is what Persona's hosted flow collects — Haven itself never sees or stores the raw images.</div>
              <button onClick={() => setIdentityProgress(p => ({ ...p, idCaptured: true }))} style={{ width: "100%", marginBottom: 8, padding: "12px 0", borderRadius: 12, border: `1px solid ${identityProgress.idCaptured ? T.pg : T.bd}`, background: identityProgress.idCaptured ? T.pgt : T.w, color: identityProgress.idCaptured ? T.pgd : T.tx, fontSize: 13.5, fontWeight: 700, fontFamily: FONT, cursor: "pointer" }}>
                {identityProgress.idCaptured ? "✓ " : ""}Government-Issued ID (via Persona)
              </button>
              <button onClick={() => setIdentityProgress(p => ({ ...p, selfieCaptured: true }))} style={{ width: "100%", marginBottom: 14, padding: "12px 0", borderRadius: 12, border: `1px solid ${identityProgress.selfieCaptured ? T.pg : T.bd}`, background: identityProgress.selfieCaptured ? T.pgt : T.w, color: identityProgress.selfieCaptured ? T.pgd : T.tx, fontSize: 13.5, fontWeight: 700, fontFamily: FONT, cursor: "pointer" }}>
                {identityProgress.selfieCaptured ? "✓ " : ""}Selfie / Liveness Check (via Persona)
              </button>
              <button disabled={!bothCaptured} onClick={submitIdentityVerification} style={{ width: "100%", padding: "13px 0", borderRadius: 14, border: "none", background: T.cta, color: "#fff", fontSize: 14.5, fontWeight: 800, fontFamily: FONT, cursor: bothCaptured ? "pointer" : "default", opacity: bothCaptured ? 1 : 0.5 }}>
                Submit to Persona
              </button>
            </>
          )}

          {status === "pending" && (
            <div style={{ background: T.dxBg, border: `1px solid ${T.dxBd}`, borderRadius: 14, padding: 16, fontSize: 12.5, fontWeight: 600, color: T.dxTx, textAlign: "center" }}>
              ⏳ Persona is reviewing your submission. This is a real wait state in production — Haven doesn't control the timing.
            </div>
          )}
          {status === "verified" && (
            <div style={{ background: T.pgt, border: `1px solid ${T.pg}`, borderRadius: 14, padding: 16, fontSize: 12.5, fontWeight: 600, color: T.pgd, textAlign: "center" }}>✅ Your identity is verified.</div>
          )}
          {["needs_review", "failed", "expired"].includes(status) && (
            <>
              <div style={{ background: T.emBg, border: `1px solid ${T.emBd}`, borderRadius: 14, padding: 16, fontSize: 12.5, fontWeight: 600, color: T.emTx, textAlign: "center", marginBottom: 14 }}>
                {status === "needs_review" && "Persona flagged this for manual review."}
                {status === "failed" && `Persona couldn't verify your identity${identityVerification.failureReasonCode ? ` (${identityVerification.failureReasonCode})` : ""}.`}
                {status === "expired" && "Your identity verification has expired and needs to be redone."}
              </div>
              <button onClick={retryIdentityVerification} style={{ width: "100%", padding: "13px 0", borderRadius: 14, border: "none", background: T.cta, color: "#fff", fontSize: 14.5, fontWeight: 800, fontFamily: FONT, cursor: "pointer" }}>Try Again</button>
            </>
          )}

          {devTestPanel("Persona", [
            { label: "Verified", onClick: () => devSetIdentityStatus("verified") },
            { label: "Pending", onClick: () => devSetIdentityStatus("pending") },
            { label: "Needs Review", onClick: () => devSetIdentityStatus("needs_review") },
            { label: "Failed", onClick: () => devSetIdentityStatus("failed") },
            { label: "Expired", onClick: () => devSetIdentityStatus("expired") },
            { label: "Reset", onClick: retryIdentityVerification },
          ])}
        </div>
      </div>
    );
  }

  function backgroundCheckScreen() {
    const status = shownStatus(backgroundCheck.status);
    return (
      <div className="hp-scroll" style={{ flex: 1, overflowY: "auto" }} {...swipeBackHandlers(() => setProfileView("verificationCenter"))}>
        {backHeader("Background Check", () => setProfileView("verificationCenter"))}
        <div style={{ padding: "0 20px 32px" }}>
          <div style={{ fontSize: 12.5, fontWeight: 500, color: T.ts, fontFamily: FONT, marginBottom: 6, lineHeight: 1.5 }}>
            Checkr, Haven's FCRA-compliant screening partner, runs this independently of identity verification. Job acceptance is blocked until it comes back clear.
          </div>
          <div style={{ fontSize: 11, fontWeight: 600, color: T.tm, fontFamily: FONT, marginBottom: 16 }}>Production launch requires legal review of FCRA disclosures, consent language, and pre-/post-adverse-action procedures — not built here.</div>
          <div style={{ marginBottom: 16 }}>{statusPill(status)}</div>
{status === "not_available" && notAvailableNote()}

          {status === "not_started" && (
            <button onClick={startBackgroundCheck} style={{ width: "100%", padding: "13px 0", borderRadius: 14, border: "none", background: T.cta, color: "#fff", fontSize: 14.5, fontWeight: 800, fontFamily: FONT, cursor: "pointer" }}>
              Start Background Check
            </button>
          )}
          {status === "consent_required" && (
            <div style={{ background: T.w, border: `1px solid ${T.bd}`, borderRadius: 14, padding: 16 }}>
              <div style={{ fontSize: 12.5, fontWeight: 600, color: T.tx, fontFamily: FONT, marginBottom: 12 }}>Before Checkr can screen you, review and authorize the required disclosures.</div>
              <label style={{ display: "flex", alignItems: "flex-start", gap: 10, cursor: "pointer", marginBottom: 14 }}>
                <input type="checkbox" checked={backgroundConsent} onChange={e => setBackgroundConsent(e.target.checked)} style={{ marginTop: 2 }} />
                <span style={{ fontSize: 12.5, fontWeight: 500, color: T.ts, fontFamily: FONT, lineHeight: 1.4 }}>
                  I authorize Haven to invite me to a background check through Checkr, its screening provider.
                </span>
              </label>
              <button onClick={authorizeBackgroundCheck} style={{ width: "100%", padding: "13px 0", borderRadius: 14, border: "none", background: T.cta, color: "#fff", fontSize: 14.5, fontWeight: 800, fontFamily: FONT, cursor: "pointer" }}>
                Authorize Background Check
              </button>
            </div>
          )}
          {["invited", "pending"].includes(status) && (
            <div style={{ background: T.dxBg, border: `1px solid ${T.dxBd}`, borderRadius: 14, padding: 16, fontSize: 12.5, fontWeight: 600, color: T.dxTx, textAlign: "center" }}>⏳ Checkr is processing your report.</div>
          )}
          {status === "clear" && (
            <div style={{ background: T.pgt, border: `1px solid ${T.pg}`, borderRadius: 14, padding: 16, fontSize: 12.5, fontWeight: 600, color: T.pgd, textAlign: "center" }}>✅ Your background check came back clear.</div>
          )}
          {["consider", "disputed", "suspended", "expired"].includes(status) && (
            <div style={{ background: T.emBg, border: `1px solid ${T.emBd}`, borderRadius: 14, padding: 16, fontSize: 12.5, fontWeight: 600, color: T.emTx, textAlign: "center" }}>
              {status === "consider" && "Your report needs review — not an automatic disqualification. A real report at this stage requires pre-adverse-action procedures before any final decision."}
              {status === "disputed" && "You've disputed this report — it's under re-investigation with Checkr."}
              {status === "suspended" && "Your account access is suspended pending this report."}
              {status === "expired" && "Your background check has expired and needs to be redone."}
            </div>
          )}

          {devTestPanel("Checkr", [
            { label: "Clear", onClick: () => devSetBackgroundStatus("clear") },
            { label: "Pending", onClick: () => devSetBackgroundStatus("pending") },
            { label: "Consider", onClick: () => devSetBackgroundStatus("consider") },
            { label: "Disputed", onClick: () => devSetBackgroundStatus("disputed") },
            { label: "Reset", onClick: () => { setBackgroundCheck({ provider: "checkr", providerReportId: null, status: "not_started", clearedAt: null }); setBackgroundConsent(false); } },
          ])}
        </div>
      </div>
    );
  }

  function credentialsScreen() {
    const credTypes = ["License", "Certification", "Other"];
    const closeCredentials = () => { setCredentialDraft(null); setProfileView("verificationCenter"); };
    return (
      <div className="hp-scroll" style={{ flex: 1, overflowY: "auto" }} {...swipeBackHandlers(closeCredentials)}>
        {backHeader("Professional Credentials", closeCredentials)}
        <div style={{ padding: "0 20px 32px" }}>
          <div style={{ fontSize: 12.5, fontWeight: 500, color: T.ts, fontFamily: FONT, marginBottom: 18, lineHeight: 1.5 }}>
            Optional — not required to become a Haven Pro unless a specific job legally requires one. A credential is only ever shown as Verified once an authoritative source (a state registry, or the certifying organization) actually confirms it.
          </div>
          {credentials.length === 0 && <div style={{ fontSize: 12.5, fontWeight: 500, color: T.ts, fontFamily: FONT, marginBottom: 14 }}>No credentials added yet.</div>}
          {credentials.map(c => (
            <div key={c.id} style={{ background: T.w, border: `1px solid ${T.bd}`, borderRadius: 14, padding: 14, marginBottom: 10 }}>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", marginBottom: 8, gap: 8 }}>
                <div style={{ minWidth: 0 }}>
                  <div style={{ fontSize: 13.5, fontWeight: 700, color: T.tx, fontFamily: FONT }}>{c.name}</div>
                  <div style={{ fontSize: 11.5, fontWeight: 500, color: T.ts, fontFamily: FONT, marginTop: 1 }}>
                    {c.type}{c.jurisdiction ? ` · ${c.jurisdiction}` : ""}{c.number ? ` · ${c.number}` : ""}{c.expiration ? ` · Exp. ${c.expiration}` : ""}
                  </div>
                  {c.status === "verified" && c.verificationSource && <div style={{ fontSize: 10.5, fontWeight: 600, color: T.pg, fontFamily: FONT, marginTop: 3 }}>via {c.verificationSource}</div>}
                </div>
                {statusPill(shownCredentialStatus(c.status))}
              </div>
              <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                {providerStepsOpen && ["self_reported", "verification_available"].includes(c.status) && <button onClick={() => verifyProfessionalCredential(c.id)} style={{ fontSize: 11.5, fontWeight: 700, color: T.pg, background: "none", border: "none", cursor: "pointer", padding: 0 }}>Request Verification</button>}
                {providerStepsOpen && c.status === "pending" && <span style={{ fontSize: 11.5, fontWeight: 600, color: T.tm }}>Verifying…</span>}
                <button onClick={() => removeCredential(c.id)} style={{ fontSize: 11.5, fontWeight: 700, color: T.ts, background: "none", border: "none", cursor: "pointer", padding: 0, marginLeft: "auto" }}>Remove</button>
              </div>
            </div>
          ))}

          {credentialDraft ? (
            <div style={{ background: T.w, border: `1px solid ${T.pg}`, borderRadius: 14, padding: 14, marginTop: 8 }}>
              <div style={{ display: "flex", gap: 8, marginBottom: 12 }}>
                {credTypes.map(t => pill(t, null, credentialDraft.type === t, () => setCredentialDraft(p => ({ ...p, type: t })), "credtype-" + t))}
              </div>
              {formField("Name / Title", credentialDraft.name, v => setCredentialDraft(p => ({ ...p, name: v })), "e.g. Florida Plumbing Contractor")}
              {formField("Jurisdiction / State", credentialDraft.jurisdiction, v => setCredentialDraft(p => ({ ...p, jurisdiction: v })), "e.g. FL")}
              {formField("License / Certificate Number", credentialDraft.number, v => setCredentialDraft(p => ({ ...p, number: v })), "optional")}
              {formField("Expiration", credentialDraft.expiration, v => setCredentialDraft(p => ({ ...p, expiration: v })), "e.g. 2027-06")}
              <div style={{ fontSize: 11, fontWeight: 500, color: T.tm, fontFamily: FONT, marginBottom: 12 }}>📎 Document/photo upload — coming soon</div>
              <div style={{ display: "flex", gap: 8 }}>
                <button onClick={() => setCredentialDraft(null)} style={{ flex: 1, padding: "11px 0", borderRadius: 12, border: `1px solid ${T.bd}`, background: "transparent", color: T.ts, fontSize: 13, fontWeight: 700, fontFamily: FONT, cursor: "pointer" }}>Cancel</button>
                <button onClick={saveCredential} style={{ flex: 1, padding: "11px 0", borderRadius: 12, border: "none", background: T.cta, color: "#fff", fontSize: 13, fontWeight: 800, fontFamily: FONT, cursor: "pointer" }}>Add Credential</button>
              </div>
            </div>
          ) : (
            <button onClick={() => openAddCredential("License")} style={{ width: "100%", border: `1px dashed ${T.bd}`, background: "transparent", color: T.ts, fontSize: 12.5, fontWeight: 700, fontFamily: FONT, cursor: "pointer", padding: "10px 0", borderRadius: 12 }}>+ Add Credential</button>
          )}
        </div>
      </div>
    );
  }

  function payoutScreen() {
    const status = shownStatus(payoutAccount.status);
    return (
      <div className="hp-scroll" style={{ flex: 1, overflowY: "auto" }} {...swipeBackHandlers(() => setProfileView("main"))}>
        {backHeader("Payout Method", () => setProfileView("main"))}
        <div style={{ padding: "0 20px 32px" }}>
          <div style={{ fontSize: 12.5, fontWeight: 500, color: T.ts, fontFamily: FONT, marginBottom: 16, lineHeight: 1.5 }}>
            Haven partners with Stripe Connect to handle payouts — your bank details are entered on Stripe's hosted onboarding, never collected directly by Haven.
          </div>
          <div style={{ marginBottom: 16 }}>{statusPill(status)}</div>
{status === "not_available" && notAvailableNote()}

          {status === "not_started" && (
            <button onClick={startPayoutSetup} style={{ width: "100%", padding: "13px 0", borderRadius: 14, border: "none", background: T.cta, color: "#fff", fontSize: 14.5, fontWeight: 800, fontFamily: FONT, cursor: "pointer" }}>
              Set Up Payouts with Stripe
            </button>
          )}
          {status === "pending" && (
            <div style={{ background: T.dxBg, border: `1px solid ${T.dxBd}`, borderRadius: 14, padding: 16, fontSize: 12.5, fontWeight: 600, color: T.dxTx, textAlign: "center" }}>
              ⏳ Stripe is verifying your account details.
              {payoutAccount.requirementsDue.length > 0 && <div style={{ marginTop: 8, fontSize: 11, fontWeight: 600 }}>Outstanding: {payoutAccount.requirementsDue.join(", ")}</div>}
            </div>
          )}
          {status === "enabled" && (
            <div style={{ background: T.w, border: `1px solid ${T.bd}`, borderRadius: 14, padding: 16 }}>
              <div style={{ fontSize: 13, fontWeight: 700, color: T.tx, fontFamily: FONT, marginBottom: 4 }}>Bank account</div>
              <div style={{ fontSize: 13, fontWeight: 600, color: T.ts, fontFamily: FONT, marginBottom: 12 }}>•••• {payoutAccount.last4}</div>
              <div style={{ fontSize: 11, fontWeight: 500, color: T.tm, fontFamily: FONT }}>Stripe account: {payoutAccount.providerAccountId}</div>
            </div>
          )}
          {status === "restricted" && (
            <div style={{ background: T.emBg, border: `1px solid ${T.emBd}`, borderRadius: 14, padding: 16, fontSize: 12.5, fontWeight: 600, color: T.emTx, textAlign: "center" }}>⚠️ Stripe needs more information before you can receive funds.</div>
          )}

          {devTestPanel("Stripe Connect", [
            { label: "Enabled", onClick: () => devSetPayoutStatus("enabled") },
            { label: "Pending", onClick: () => devSetPayoutStatus("pending") },
            { label: "Restricted", onClick: () => devSetPayoutStatus("restricted") },
            { label: "Reset", onClick: () => setPayoutAccount({ provider: "stripe", providerAccountId: null, payoutsEnabled: false, requirementsDue: [], status: "not_started", last4: null }) },
          ])}
        </div>
      </div>
    );
  }

  function taxInfoScreen() {
    const d = taxDraft;
    const classifications = ["Individual", "LLC", "Corporation"];
    return (
      <div className="hp-scroll" style={{ flex: 1, overflowY: "auto" }} {...swipeBackHandlers(cancelTaxInfo)}>
        {subScreenHeader("Tax Information", cancelTaxInfo, submitTaxInfo, "Submit")}
        <div style={{ padding: "0 20px 32px" }}>
          <div style={{ fontSize: 12.5, fontWeight: 500, color: T.ts, fontFamily: FONT, marginBottom: 18, lineHeight: 1.5 }}>
            Used to prepare future tax documents at year end. Haven never collects or stores your SSN or EIN directly — TIN verification runs through Stripe Connect's connected-account tax reporting tooling.
          </div>
          {formField("Legal Name", d.legalName, v => setTaxDraft(p => ({ ...p, legalName: v })), "As it appears on your tax return")}
          <div style={{ marginBottom: 14 }}>
            <div style={{ fontSize: 11.5, fontWeight: 700, color: T.ts, fontFamily: FONT, marginBottom: 8, textTransform: "uppercase", letterSpacing: 0.3 }}>Tax Classification</div>
            <div style={{ display: "flex", gap: 8 }}>
              {classifications.map(t => pill(t, null, d.classification === t, () => setTaxDraft(p => ({ ...p, classification: t })), "tc-" + t))}
            </div>
          </div>
          <div style={{ fontSize: 11.5, fontWeight: 700, color: T.ts, fontFamily: FONT, marginBottom: 8, textTransform: "uppercase", letterSpacing: 0.3 }}>Current Status</div>
          <div style={{ marginBottom: 12 }}>{statusPill(shownStatus(taxProfile.status))}</div>
{shownStatus(taxProfile.status) === "not_available" && notAvailableNote()}
          {devTestPanel("Stripe Connect tax reporting", [
            { label: "Verified", onClick: () => devSetTaxStatus("verified") },
            { label: "Pending", onClick: () => devSetTaxStatus("pending") },
            { label: "Needs Review", onClick: () => devSetTaxStatus("needs_review") },
            { label: "Reset", onClick: () => devSetTaxStatus("not_started") },
          ])}
        </div>
      </div>
    );
  }

  function verificationCenterScreen() {
    const readinessRow = (label, ok) => (
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", padding: "7px 0" }}>
        <span style={{ fontSize: 12.5, fontWeight: 600, color: T.ts, fontFamily: FONT }}>{label}</span>
        <span style={{ fontSize: 11.5, fontWeight: 700, color: ok ? T.pg : T.tm, fontFamily: FONT }}>{ok ? "Complete" : label !== "Profile" && !providerStepsOpen ? "Not available yet" : "Action Required"}</span>
      </div>
    );
    return (
      <div className="hp-scroll" style={{ flex: 1, overflowY: "auto" }} {...swipeBackHandlers(() => setProfileView("main"))}>
        {backHeader("Verification Center", () => setProfileView("main"))}
        <div style={{ padding: "0 20px 32px" }}>
          <div style={{ background: T.w, border: `1px solid ${T.bd}`, borderRadius: 18, padding: 18, marginBottom: 18 }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", marginBottom: 10 }}>
              <div style={{ fontSize: 12.5, fontWeight: 800, color: T.tx, fontFamily: FONT, textTransform: "uppercase", letterSpacing: 0.3 }}>Haven Pro Setup</div>
              <div style={{ fontSize: 18, fontWeight: 900, color: T.pg, fontFamily: FONT }}>{readinessPercent}%</div>
            </div>
            <div style={{ height: 8, borderRadius: 4, background: T.bd, overflow: "hidden", marginBottom: 14 }}>
              <div style={{ height: "100%", width: `${readinessPercent}%`, background: T.pgb, borderRadius: 4 }} />
            </div>
            {readinessRow("Profile", profileComplete)}
            {readinessRow("Identity", identityVerified)}
            {readinessRow("Background Check", backgroundApproved)}
            {readinessRow("Payouts", payoutEnabled)}
            {readinessRow("Tax Information", taxComplete)}
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginTop: 14, paddingTop: 14, borderTop: `1px solid ${T.bd}` }}>
              <span style={{ fontSize: 13, fontWeight: 800, color: T.tx, fontFamily: FONT }}>Marketplace Access</span>
              <span style={{ fontSize: 12.5, fontWeight: 800, color: marketplaceReady ? T.pg : T.emTx, fontFamily: FONT }}>{marketplaceReady ? "Ready" : providerStepsOpen ? "Action Required" : "Not available yet"}</span>
            </div>
          </div>

          {sectionLabel("Required")}
          {navRow("🪪", "Identity Verification", statusLabelText(shownStatus(identityVerification.status)), () => setProfileView("identity"))}
          {navRow(backgroundCheckIcon(), "Background Check", statusLabelText(shownStatus(backgroundCheck.status)), () => setProfileView("backgroundCheck"))}

          <div style={{ marginTop: 18 }}>{sectionLabel("Optional / Trust Boosters")}</div>
          {navRow("📜", "Professional Credentials", `${credentials.filter(c => c.status === "verified").length} verified · ${credentials.length} total`, () => setProfileView("credentials"))}
        </div>
      </div>
    );
  }
  function editProfileScreen() {
    const d = editDraft;
    function set(field, value) { setEditDraft(prev => ({ ...prev, [field]: value })); }
    function handlePhotoUpload(e) {
      const file = e.target.files && e.target.files[0];
      if (!file) return;
      const reader = new FileReader();
      reader.onload = () => set("avatarPhoto", reader.result);
      reader.readAsDataURL(file);
    }
    function field(label, value, onChange, placeholder) {
      return (
        <div style={{ marginBottom: 14 }}>
          <div style={{ fontSize: 11.5, fontWeight: 700, color: T.ts, fontFamily: FONT, marginBottom: 6, textTransform: "uppercase", letterSpacing: 0.3 }}>{label}</div>
          <input
            value={value}
            onChange={e => onChange(e.target.value)}
            placeholder={placeholder}
            aria-label={label}
            style={{ width: "100%", padding: "12px 14px", borderRadius: 12, border: `1px solid ${T.bd}`, background: T.w, color: T.tx, fontSize: 16, fontFamily: FONT, outline: "none" }}
          />
        </div>
      );
    }
    return (
      <div className="hp-scroll" style={{ flex: 1, overflowY: "auto" }} {...swipeBackHandlers(cancelEditProfile)}>
        {subScreenHeader("Edit Profile", cancelEditProfile, saveEditProfile)}
        <div style={{ padding: "0 20px 32px" }}>
          {profileSaveErrorBanner("edit", saveEditProfile)}
          <div style={{ marginBottom: 18 }}>
            <div style={{ fontSize: 11.5, fontWeight: 700, color: T.ts, fontFamily: FONT, marginBottom: 8, textTransform: "uppercase", letterSpacing: 0.3 }}>Profile Photo</div>
            <div style={{ display: "flex", alignItems: "center", gap: 12, marginBottom: 10 }}>
              <div style={{ width: 56, height: 56, borderRadius: "50%", background: T.pgt, display: "flex", alignItems: "center", justifyContent: "center", fontSize: 24, overflow: "hidden", flexShrink: 0 }}>
                {d.avatarPhoto ? <img src={d.avatarPhoto} alt="Profile" style={{ width: "100%", height: "100%", objectFit: "cover" }} /> : d.avatarEmoji}
              </div>
              <label style={{ display: "inline-block", padding: "9px 14px", borderRadius: 10, border: `1px solid ${T.pg}`, color: T.pg, fontSize: 12.5, fontWeight: 700, fontFamily: FONT, cursor: "pointer" }}>
                Upload Photo
                <input type="file" accept="image/*" onChange={handlePhotoUpload} style={{ display: "none" }} />
              </label>
              {d.avatarPhoto && (
                <button onClick={() => set("avatarPhoto", null)} style={{ border: "none", background: "none", color: T.ts, fontSize: 12.5, fontWeight: 700, fontFamily: FONT, cursor: "pointer" }}>Remove</button>
              )}
            </div>
            <div style={{ fontSize: 11, fontWeight: 500, color: T.tm, fontFamily: FONT, marginBottom: 10 }}>Or pick an icon instead:</div>
            <div style={{ display: "flex", gap: 8 }}>
              {AVATAR_OPTIONS.map(a => (
                <button key={a} onClick={() => { set("avatarEmoji", a); set("avatarPhoto", null); }} className="hp-chip" style={{ width: 46, height: 46, borderRadius: "50%", border: `2px solid ${!d.avatarPhoto && d.avatarEmoji === a ? T.pg : T.bd}`, background: !d.avatarPhoto && d.avatarEmoji === a ? T.pgt : T.w, fontSize: 20, cursor: "pointer" }}>{a}</button>
              ))}
            </div>
          </div>
          {field("First Name", d.firstName, v => set("firstName", v))}
          {field("Last Name", d.lastName, v => set("lastName", v))}
          <div style={{ marginBottom: 14 }}>
            <div style={{ fontSize: 11.5, fontWeight: 700, color: T.ts, fontFamily: FONT, marginBottom: 6, textTransform: "uppercase", letterSpacing: 0.3 }}>About</div>
            <textarea
              aria-label="About"
              value={d.about}
              onChange={e => set("about", e.target.value)}
              rows={4}
              style={{ width: "100%", padding: "12px 14px", borderRadius: 12, border: `1px solid ${T.bd}`, background: T.w, color: T.tx, fontSize: 16, fontFamily: FONT, outline: "none", resize: "none" }}
            />
          </div>
          {field("Home Operating City", d.homeCity, v => set("homeCity", v), "City, ST")}
          <div style={{ fontSize: 12, fontWeight: 500, color: T.tm, fontFamily: FONT, marginTop: -6 }}>Determines which state's jobs you're eligible for.</div>
        </div>
      </div>
    );
  }

  const FAQ_ITEMS = [
    { q: "How is my payout calculated?", a: "Your labor payout is fixed and shown before you accept a job. It's exactly what you receive, with no fee taken out. Tips are 100% yours, and materials you purchase are reimbursed in full. Reimbursement repays what you spent; it isn't extra earnings." },
  { q: "What happens if a customer declines materials?", a: `If you were diagnosing the problem, the job ends as an inspection and you're paid the $${INSPECTION_VISIT_FEE} inspection fee. If it was a standard job, it ends as not completed and you're paid a $${CONVENIENCE_FEE} convenience fee. Haven keeps nothing either way.` },
    { q: "How do I get reimbursed for materials?", a: "After the customer approves your materials request, buy what's listed, then enter what you actually paid and add a photo of the receipt. You're reimbursed the full amount with no fee taken out, even if it differs from your estimate." },
    { q: "Why can't I see certain job categories on my board?", a: "Only jobs in your enabled Work Categories appear. Update them anytime from Profile → Work Categories." },
  ];

  function notificationsScreen() {
    function toggle(key) { setNotifPrefs(prev => ({ ...prev, [key]: !prev[key] })); }
    function row(key, icon, label, desc) {
      return (
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", background: T.w, border: `1px solid ${T.bd}`, borderRadius: 14, padding: 14, marginBottom: 8 }}>
          <div style={{ display: "flex", alignItems: "center", gap: 10, minWidth: 0 }}>
            <span style={{ fontSize: 17 }}>{icon}</span>
            <div>
              <div style={{ fontSize: 13.5, fontWeight: 700, color: T.tx, fontFamily: FONT }}>{label}</div>
              <div style={{ fontSize: 11.5, fontWeight: 500, color: T.ts, fontFamily: FONT, marginTop: 1 }}>{desc}</div>
            </div>
          </div>
          <button className="hp-toggle" role="switch" aria-checked={!!notifPrefs[key]} aria-label={label} onClick={() => toggle(key)} style={{ width: 46, height: 27, borderRadius: 20, background: notifPrefs[key] ? T.pg : T.bd, position: "relative", border: "none", cursor: "pointer", flexShrink: 0 }}>
            <div style={{ position: "absolute", top: 2.5, left: notifPrefs[key] ? 21 : 2.5, width: 22, height: 22, borderRadius: "50%", background: "#FFFFFF", boxShadow: "0 1px 3px rgba(0,0,0,.25)", transition: "left .18s ease" }} />
          </button>
        </div>
      );
    }
    return (
      <div className="hp-scroll" style={{ flex: 1, overflowY: "auto" }} {...swipeBackHandlers(() => setProfileView("settings"))}>
        {backHeader("Notifications", () => setProfileView("settings"))}
        <div style={{ padding: "0 20px 32px" }}>
          {row("newJobs", "🧰", "New Job Alerts", "Jobs matching your categories and radius")}
          {row("emergency", "🚨", "Emergency Jobs", "Urgent jobs, even outside your usual hours")}
          {row("materials", "🧾", "Materials Updates", "Customer approvals, declines, and receipt confirmations")}
          {row("earnings", "💰", "Payouts & Earnings", "Completed jobs, tips, and weekly summaries")}
        </div>
      </div>
    );
  }

  function helpSupportScreen() {
    return (
      <div className="hp-scroll" style={{ flex: 1, overflowY: "auto" }} {...swipeBackHandlers(() => setProfileView("settings"))}>
        {backHeader("Help & Support", () => setProfileView("settings"))}
        <div style={{ padding: "0 20px 32px" }}>
          <button
            onClick={() => setProfileView("supportChat")}
            style={{ width: "100%", display: "flex", alignItems: "center", gap: 10, background: T.pgt, border: `1px solid ${T.pg}`, borderRadius: 14, padding: 14, marginBottom: 18, cursor: "pointer", fontFamily: FONT, textAlign: "left" }}
          >
            <span style={{ fontSize: 20 }}>💬</span>
            <div style={{ flex: 1 }}>
              <div style={{ fontSize: 13.5, fontWeight: 800, color: T.pgd }}>Chat with Support</div>
              <div style={{ fontSize: 11.5, fontWeight: 600, color: T.pgd, opacity: 0.8, marginTop: 1 }}>Get quick answers from the Haven team</div>
            </div>
            <span style={{ color: T.pgd, fontSize: 15 }}>›</span>
          </button>
          <div style={{ fontSize: 13, fontWeight: 800, color: T.tx, fontFamily: FONT, textTransform: "uppercase", letterSpacing: 0.3, marginBottom: 10 }}>Frequently Asked</div>
          {FAQ_ITEMS.map((item, i) => (
            <div key={i} style={{ background: T.w, border: `1px solid ${T.bd}`, borderRadius: 14, padding: 14, marginBottom: 8 }}>
              <button onClick={() => setOpenFaq(openFaq === i ? null : i)} style={{ width: "100%", display: "flex", justifyContent: "space-between", alignItems: "center", gap: 10, background: "none", border: "none", cursor: "pointer", padding: 0, textAlign: "left", fontFamily: FONT }}>
                <span style={{ fontSize: 13.5, fontWeight: 700, color: T.tx }}>{item.q}</span>
                <span style={{ fontSize: 16, color: T.tm, flexShrink: 0 }}>{openFaq === i ? "−" : "+"}</span>
              </button>
              {openFaq === i && <div style={{ fontSize: 12.5, fontWeight: 500, color: T.ts, fontFamily: FONT, marginTop: 10, lineHeight: 1.5 }}>{item.a}</div>}
            </div>
          ))}
          <div style={{ fontSize: 13, fontWeight: 800, color: T.tx, fontFamily: FONT, textTransform: "uppercase", letterSpacing: 0.3, margin: "18px 0 10px" }}>Still Need Help?</div>
          <a href="mailto:pro-support@havenpro.example?subject=Haven%20Pro%20Support" style={{ display: "block", textAlign: "center", padding: "13px 0", borderRadius: 14, background: T.cta, color: "#fff", fontSize: 14.5, fontWeight: 800, fontFamily: FONT, textDecoration: "none" }}>
            ✉️ Email Support
          </a>
        </div>
      </div>
    );
  }

  function supportChatScreen() {
    return (
      <div style={{ flex: 1, display: "flex", flexDirection: "column" }} {...swipeBackHandlers(() => setProfileView("helpSupport"))}>
        {backHeader("Support Chat", () => setProfileView("helpSupport"))}
        <div style={{ fontSize: 11, fontWeight: 600, color: T.tm, fontFamily: FONT, textAlign: "center", marginBottom: 6 }}>Demo — replies are simulated for now</div>
        <div className="hp-scroll" style={{ flex: 1, overflowY: "auto", padding: "0 20px 12px" }}>
          {chatBubbles(supportMessages)}
        </div>
        {chatInputBar(supportInput, setSupportInput, sendSupportMessage)}
      </div>
    );
  }

  function authAccountCard({ showLabel = true } = {}) {
    let title = "Signed out";
    let detail = "Sign in to accept and manage jobs.";
    let contact = null;
    if (authSession) {
      title = authSession.email || "Signed in";
      detail = "Signed in";
      // PRO-01: email status only from Supabase Auth; phone isn't verifiable yet.
      contact = [
        authSession.emailConfirmed ? "Email confirmed" : "Email not confirmed yet. Check your inbox for the confirmation link.",
        accountPhone ? "Phone not verified. Phone verification isn't available yet." : null,
      ].filter(Boolean);
    }
    return (
      <div style={{ background: T.w, border: `1px solid ${T.bd}`, borderRadius: 14, padding: 14, marginBottom: 8 }}>
        {showLabel && <div style={{ fontSize: 11.5, fontWeight: 700, color: T.ts, fontFamily: FONT, textTransform: "uppercase", letterSpacing: 0.3 }}>Account</div>}
        <div style={{ fontSize: 14, fontWeight: 800, color: T.tx, fontFamily: FONT, marginTop: showLabel ? 4 : 0 }}>{title}</div>
        <div style={{ fontSize: 12, fontWeight: 600, color: T.ts, fontFamily: FONT, marginTop: 2 }}>{detail}</div>
        {contact && contact.map(line => (
          <div key={line} style={{ fontSize: 12, fontWeight: 500, color: T.ts, fontFamily: FONT, marginTop: 4, lineHeight: 1.45 }}>{line}</div>
        ))}
      </div>
    );
  }

  // Account (email, sign in) lives on Profile, above Settings (founder's
  // call); it used to be inside Settings. Sign Out is at the bottom of Profile.
  function accountSection() {
    return (
      <div style={{ marginBottom: 14 }}>
        {sectionLabel("Account")}
        {authAccountCard({ showLabel: false })}
        {!authSession && settingsAuthOpen && (
          <div style={{ marginTop: 8 }}>
            {formField("Email", signInDraft.email, v => setSignInDraft(p => ({ ...p, email: v })), "you@example.com", "email")}
            {formField("Password", signInDraft.password, v => setSignInDraft(p => ({ ...p, password: v })), "Your password", null, "password")}
            {authNotice && <div style={{ fontSize: 11.5, fontWeight: 600, color: T.emTx, fontFamily: FONT, marginBottom: 8 }}>{authNotice}</div>}
            <button onClick={submitEmailSignIn} disabled={authBusy} style={{ width: "100%", padding: "13px 0", borderRadius: 14, border: "none", background: T.cta, color: "#fff", fontSize: 14.5, fontWeight: 800, fontFamily: FONT, cursor: authBusy ? "default" : "pointer", opacity: authBusy ? 0.6 : 1 }}>
              {authBusy ? "Signing in…" : "Sign in"}
            </button>
          </div>
        )}
        {!authSession && !settingsAuthOpen && (
          <button onClick={openEmailSignIn} style={{ width: "100%", marginTop: 8, padding: "13px 0", borderRadius: 14, border: `1px solid ${T.pg}`, background: "transparent", color: T.pg, fontSize: 14.5, fontWeight: 800, fontFamily: FONT, cursor: "pointer" }}>
            Sign in with email
          </button>
        )}
      </div>
    );
  }

  // Sign Out sits alone at the very bottom of Profile, below Account and
  // Settings (founder's call). It still asks before signing out.
  function profileSignOut() {
    return (
      <div style={{ marginTop: 14 }}>
        {authSession ? (
          <button onClick={signOutHavenAccount} disabled={authBusy} style={{ width: "100%", padding: "13px 0", borderRadius: 14, border: `1px solid ${T.bd}`, background: "transparent", color: T.tx, fontSize: 14.5, fontWeight: 700, fontFamily: FONT, cursor: authBusy ? "default" : "pointer", opacity: authBusy ? 0.6 : 1 }}>
            {authBusy ? "Signing out…" : "Sign Out"}
          </button>
        ) : accountStatus === "signed_in" ? null : (
          <button disabled style={{ width: "100%", padding: "13px 0", borderRadius: 14, border: `1px solid ${T.bd}`, background: "transparent", color: T.tm, fontSize: 14.5, fontWeight: 700, fontFamily: FONT, cursor: "default" }}>Sign Out</button>
        )}
      </div>
    );
  }

  function settingsScreen() {
    const notifOnCount = Object.values(notifPrefs).filter(Boolean).length;
    return (
      <div className="hp-scroll" style={{ flex: 1, overflowY: "auto" }} {...swipeBackHandlers(() => setProfileView("main"))}>
        {backHeader("Settings", () => setProfileView("main"))}
        <div style={{ padding: "0 20px 32px" }}>
          {navRow("🔔", "Notifications", `${notifOnCount} of ${Object.keys(notifPrefs).length} on`, () => setProfileView("notifications"))}
          <div style={{ background: T.w, border: `1px solid ${T.bd}`, borderRadius: 14, padding: "14px", marginBottom: 8, display: "flex", alignItems: "center", justifyContent: "space-between" }}>
            <div>
              <div style={{ fontSize: 13.5, fontWeight: 700, color: T.tx, fontFamily: FONT }}>Appearance</div>
              <div style={{ fontSize: 12, fontWeight: 500, color: T.ts, fontFamily: FONT, marginTop: 1 }}>{theme === "dark" ? "Dark" : "Light"}</div>
            </div>
            <button
              className="hp-toggle"
              role="switch"
              aria-checked={theme === "dark"}
              aria-label="Dark mode"
              onClick={() => setTheme(t => (t === "dark" ? "light" : "dark"))}
              style={{ width: 46, height: 27, borderRadius: 20, background: theme === "dark" ? T.pg : T.bd, position: "relative", border: "none", cursor: "pointer" }}
            >
              <div style={{ position: "absolute", top: 2.5, left: theme === "dark" ? 21 : 2.5, width: 22, height: 22, borderRadius: "50%", background: "#FFFFFF", boxShadow: "0 1px 3px rgba(0,0,0,.25)", transition: "left .18s ease" }} />
            </button>
          </div>
          {navRow("🧭", "Navigation app", havenNavAppLabel(havenReadNavApp()) || "Ask when I tap Navigate", () => setProfileView("navApp"))}
          {navRow("❓", "Help & Support", `${FAQ_ITEMS.length} common questions answered`, () => setProfileView("helpSupport"))}
          {devTestPanel("account state", [
            { label: "Jump to Marketplace Ready", onClick: devJumpToMarketplaceReady },
          ])}
        </div>
      </div>
    );
  }

  // Settings → Navigation app: which map app "Navigate" opens (this phone only).
  function navAppScreen() {
    const current = havenReadNavApp();
    const choose = (id) => { havenSaveNavApp(id); setProfileView("settings"); };
    const options = HAVEN_NAV_APPS.map(a => ({ id: a.id, label: a.label })).concat([{ id: "", label: "Ask when I tap Navigate" }]);
    return (
      <div className="hp-scroll" style={{ flex: 1, overflowY: "auto" }} {...swipeBackHandlers(() => setProfileView("settings"))}>
        {backHeader("Navigation app", () => setProfileView("settings"))}
        <div style={{ padding: "0 20px 32px" }} role="radiogroup" aria-label="Navigation app">
          <div style={{ fontSize: 12.5, fontWeight: 600, color: T.ts, fontFamily: FONT, margin: "0 2px 12px", lineHeight: 1.45 }}>
            Navigate on a job opens this app with driving directions to the job. Saved on this phone only.
          </div>
          {options.map(o => (
            <button key={o.id || "ask"} type="button" role="radio" aria-checked={current === o.id} data-nav-option={o.id || "ask"} onClick={() => choose(o.id)}
              style={{ width: "100%", display: "flex", alignItems: "center", justifyContent: "space-between", background: T.w, border: `1px solid ${current === o.id ? T.pg : T.bd}`, borderRadius: 14, padding: "14px", marginBottom: 8, cursor: "pointer", fontFamily: FONT }}>
              <span style={{ fontSize: 13.5, fontWeight: 700, color: T.tx }}>{o.label}</span>
              {current === o.id ? <span aria-hidden="true" style={{ color: T.pg, fontWeight: 800 }}>✓</span> : null}
            </button>
          ))}
        </div>
      </div>
    );
  }

  function profileScreen(view = profileView) {
    if (view === "navApp") return navAppScreen();
    if (view === "edit" && editDraft) return editProfileScreen();
    if (view === "categories" && categoriesDraft) return manageCategoriesScreen();
    if (view === "settings") return settingsScreen();
    if (view === "notifications") return notificationsScreen();
    if (view === "helpSupport") return helpSupportScreen();
    if (view === "supportChat") return supportChatScreen();
    if (view === "verificationCenter") return verificationCenterScreen();
    if (view === "identity") return identityScreen();
    if (view === "backgroundCheck") return backgroundCheckScreen();
    if (view === "credentials") return credentialsScreen();
    if (view === "payout") return payoutScreen();
    if (view === "taxInfo" && taxDraft) return taxInfoScreen();
    return profileMainScreen();
  }

  function screenHeader(title) {
    return (
      <div style={{ padding: "28px 20px 16px" }}>
        <div style={{ fontSize: 13, fontWeight: 700, color: T.ts, fontFamily: FONT, letterSpacing: 0.2 }}>HAVEN PRO</div>
        <div style={{ fontSize: 24, fontWeight: 900, color: T.tx, fontFamily: FONT, marginTop: 2 }}>{title}</div>
      </div>
    );
  }

  /* ══════════════════════════════════════════════════════════════════
     ONBOARDING WIZARD — the true first-time experience. Deliberately
     reuses the same production-shaped verification primitives
     (identityVerification/backgroundCheck/payoutAccount/taxProfile,
     their real actions, and their DEV Testing panels) rather than a
     separate simplified onboarding-only verification model — a pro
     experiences the real thing from day one, not a preview of it.
     Provider steps let the pro Continue once they've taken the primary
     action (status !== "not_started"), not only once fully verified —
     a real background check can take days; onboarding shouldn't block
     on that, only Accept Job should (via the existing readiness gate).
     ══════════════════════════════════════════════════════════════════ */
  // PRO-01: no "verifyContact" step. Its tap-to-verify buttons only flipped a
  // local status. Email confirmation comes from Supabase Auth; phone
  // verification doesn't exist yet. A saved "verifyContact" step (older
  // builds) is moved on to createProfile below.
  const ONBOARDING_STEPS = ["welcome", "createAccount", "createProfile", "chooseCategories", "serviceArea", "identity", "background", "payout", "tax", "credentials", "ready"];
  function onboardingBack() {
    const idx = ONBOARDING_STEPS.indexOf(onboardingStep);
    if (idx <= 0) return;
    let prev = ONBOARDING_STEPS[idx - 1];
    setOnboardingStep(prev);
  }
  function onboardingNext() {
    const idx = ONBOARDING_STEPS.indexOf(onboardingStep);
    setOnboardingStep(ONBOARDING_STEPS[idx + 1]);
  }
  function onboardingChrome(title, subtitle, body, continueProps) {
    const idx = ONBOARDING_STEPS.indexOf(onboardingStep);
    const total = ONBOARDING_STEPS.length - 2; // welcome and ready are bookends, not progress ticks
    return (
      <div style={{ flex: 1, display: "flex", flexDirection: "column", background: T.bg }}>
        <div style={{ display: "flex", alignItems: "center", gap: 10, padding: "20px 20px 0" }}>
          <button onClick={onboardingBack} aria-label="Back" style={{ background: "none", border: "none", fontSize: 20, color: T.tx, cursor: "pointer", padding: "10px 16px", margin: "-10px -16px" }}>‹</button>
          <div style={{ flex: 1, height: 5, borderRadius: 3, background: T.bd, overflow: "hidden" }}>
            <div style={{ height: "100%", width: `${Math.min(100, Math.round((idx / total) * 100))}%`, background: T.pgb, borderRadius: 3, transition: "width .2s ease" }} />
          </div>
        </div>
        <div className="hp-scroll" style={{ flex: 1, overflowY: "auto", padding: "18px 20px 12px" }}>
          <div style={{ fontSize: 21, fontWeight: 900, color: T.tx, fontFamily: FONT, marginBottom: subtitle ? 4 : 16 }}>{title}</div>
          {subtitle && <div style={{ fontSize: 12.5, fontWeight: 500, color: T.ts, fontFamily: FONT, marginBottom: 18, lineHeight: 1.5 }}>{subtitle}</div>}
          {body}
        </div>
        {continueProps && (
          <div style={{ padding: "10px 20px 22px" }}>
            <button
              disabled={!continueProps.enabled}
              onClick={continueProps.onClick || onboardingNext}
              style={{ width: "100%", padding: "14px 0", borderRadius: 14, border: "none", background: T.cta, color: "#fff", fontSize: 15, fontWeight: 800, fontFamily: FONT, cursor: continueProps.enabled ? "pointer" : "default", opacity: continueProps.enabled ? 1 : 0.4 }}
            >
              {continueProps.label || "Continue"}
            </button>
          </div>
        )}
      </div>
    );
  }

  function onboardingWelcomeScreen() {
    return (
      <div style={{ flex: 1, display: "flex", flexDirection: "column", justifyContent: "space-between", background: `linear-gradient(180deg, ${T.pgt} 0%, ${T.bg} 55%)`, padding: "48px 24px 28px" }}>
        <div>
          <div style={{ fontSize: 15, fontWeight: 900, color: T.pgd, letterSpacing: 1.5, fontFamily: FONT, marginBottom: 4 }}>HAVEN PRO</div>
          <div style={{ fontSize: 30, fontWeight: 900, color: T.tx, fontFamily: FONT, lineHeight: 1.15, marginBottom: 26 }}>Work on<br />your terms.</div>
          {[
            ["📍", "Find nearby work"],
            ["✅", "Choose what you want to take"],
            ["💵", "Know your payout before accepting"],
            ["⏰", "Work when you want"],
          ].map(([icon, text], i) => (
            <div key={i} style={{ display: "flex", alignItems: "center", gap: 12, marginBottom: 14 }}>
              <span style={{ fontSize: 20 }}>{icon}</span>
              <span style={{ fontSize: 14.5, fontWeight: 700, color: T.tx, fontFamily: FONT }}>{text}</span>
            </div>
          ))}
        </div>
        <div>
          {authSession ? (
            <>
              {authAccountCard()}
              <button onClick={continueSignedInSetup} style={{ width: "100%", padding: "15px 0", borderRadius: 14, border: "none", background: T.cta, color: "#fff", fontSize: 15, fontWeight: 800, fontFamily: FONT, cursor: "pointer", marginBottom: 10 }}>
                Continue
              </button>
              <button onClick={signOutHavenAccount} disabled={authBusy} style={{ width: "100%", padding: "13px 0", borderRadius: 14, border: `1px solid ${T.bd}`, background: "transparent", color: T.tx, fontSize: 14, fontWeight: 700, fontFamily: FONT, cursor: authBusy ? "default" : "pointer", marginBottom: 10 }}>
                {authBusy ? "Signing out…" : "Sign out"}
              </button>
            </>
          ) : (
            <>
              <button onClick={() => { setAuthNotice(""); setOnboardingStatus("in_progress"); setOnboardingStep("createAccount"); }} style={{ width: "100%", padding: "15px 0", borderRadius: 14, border: "none", background: T.cta, color: "#fff", fontSize: 15, fontWeight: 800, fontFamily: FONT, cursor: "pointer", marginBottom: 10 }}>
                Create Account
              </button>
              <button onClick={openEmailSignIn} style={{ width: "100%", padding: "13px 0", borderRadius: 14, border: `1px solid ${T.bd}`, background: "transparent", color: T.tx, fontSize: 14, fontWeight: 700, fontFamily: FONT, cursor: "pointer" }}>
                Sign In
              </button>
              <button onClick={openEmailSignIn} style={{ width: "100%", marginTop: 10, padding: "13px 0", borderRadius: 14, border: `1px solid ${T.pg}`, background: "transparent", color: T.pg, fontSize: 14, fontWeight: 700, fontFamily: FONT, cursor: "pointer" }}>
                Sign in with email
              </button>
            </>
          )}
          <div style={{ marginTop: 14, fontSize: 11, fontWeight: 500, color: T.tm, fontFamily: FONT, textAlign: "center", lineHeight: 1.45 }}>
            Help &amp; Support · Terms · Privacy
          </div>
        </div>
      </div>
    );
  }

  function onboardingCreateAccountScreen() {
    const d = signUpDraft;
    const set = (k, v) => setSignUpDraft(p => ({ ...p, [k]: v }));
    const valid = d.firstName.trim() && d.lastName.trim() && d.email.trim() && d.phone.trim() && d.password.length >= 6 && d.password === d.confirm;
    async function submit() {
      if (!d.firstName.trim() || !d.lastName.trim()) { showToast("Enter your first and last name"); return; }
      if (!d.email.trim() || !d.phone.trim()) { showToast("Enter your email and phone number"); return; }
      if (d.password.length < 6) { showToast("Password must be at least 6 characters"); return; }
      if (d.password !== d.confirm) { showToast("Passwords don't match"); return; }
      const email = d.email.trim();
      // Account creation is Supabase Auth only. There is no local/demo account path.
      setAuthBusy(true);
      setAuthNotice("");
      let result;
      try {
        result = await havenAuthSignUp({ email: email, password: d.password });
      } catch (e) {
        result = { ok: false, reason: (e && e.message) || "signup_failed", retryable: havenAuthErrorIsNetwork(e) };
      }
      setAuthBusy(false);
      if (!result.ok) {
        console.warn("Haven Pro sign-up failed:", result.reason);
        if (result.reason === "not_configured" || result.retryable) {
          // Haven itself can't be reached — show the connection error with Retry.
          setBackendState("error");
          return;
        }
        const msg = "Couldn't create your account. Please try again.";
        setAuthNotice(msg);
        showToast(msg);
        return;
      }
      setFirstName(d.firstName.trim());
      setLastName(d.lastName.trim());
      setAccountEmail(email);
      setAccountPhone(d.phone.trim());
      setAccountCreatedAt(Date.now());
      setEmailVerifyStatus("pending");
      setPhoneVerifyStatus("pending");
      if (result.session) {
        accountSourceRef.current = "auth";
        const signedUp = sessionToAuthState(result.session);
        setAuthSession(signedUp);
        setAccountStatus("signed_in");
        setEmailVerifyStatus(signedUp && signedUp.emailConfirmed ? "verified" : "pending");
        setOnboardingStatus("in_progress");
        setOnboardingStep("createProfile");
        return;
      }
      // No session yet (email confirmation). Stay signed out until a real sign-in.
      setSignInDraft({ email: email, password: "" });
      setWelcomeAuthView("confirmEmail");
      setOnboardingStep("welcome");
      setAuthNotice("Account created. Confirm your email, then sign in.");
      showToast("Confirm your email to finish signing in");
    }
    return onboardingChrome("Create Account", "Creates a Haven Pro login.", (
      <>
        {formField("First Name", d.firstName, v => set("firstName", v), "Jordan")}
        {formField("Last Name", d.lastName, v => set("lastName", v), "Ellis")}
        {formField("Email", d.email, v => set("email", v), "you@example.com", "email")}
        {formField("Phone Number", d.phone, v => set("phone", v), "(555) 123-4567", "tel")}
        {formField("Password", d.password, v => set("password", v), "At least 6 characters", null, "password")}
        {d.password.length > 0 && d.password.length < 6 && (
          <div style={{ fontSize: 11, fontWeight: 600, color: T.emTx, fontFamily: FONT, marginTop: 4 }}>
            Password must be at least 6 characters
          </div>
        )}
        {formField("Confirm Password", d.confirm, v => set("confirm", v), "Re-enter your password", null, "password")}
        {d.confirm.length > 0 && d.password !== d.confirm && (
          <div style={{ fontSize: 11, fontWeight: 600, color: T.emTx, fontFamily: FONT, marginTop: 4 }}>
            Passwords don't match
          </div>
        )}
        {authNotice && (
          <div style={{ fontSize: 11.5, fontWeight: 600, color: T.emTx, fontFamily: FONT, marginTop: 4 }}>{authNotice}</div>
        )}
      </>
    ), { enabled: !!valid && !authBusy, onClick: submit, label: authBusy ? "Creating account…" : "Continue" });
  }

  function onboardingAuthGateScreen() {
    if (welcomeAuthView === "confirmEmail") {
      return (
        <div style={{ flex: 1, display: "flex", flexDirection: "column", justifyContent: "space-between", background: T.bg, padding: "28px 24px" }}>
          <div>
            <button onClick={() => { setWelcomeAuthView("home"); setAuthNotice(""); }} aria-label="Back" style={{ background: "none", border: "none", fontSize: 20, color: T.tx, cursor: "pointer", padding: "10px 16px", margin: "-10px -16px 2px" }}>‹</button>
            <div style={{ fontSize: 22, fontWeight: 900, color: T.tx, fontFamily: FONT, marginBottom: 8 }}>Confirm your email</div>
            <div style={{ fontSize: 13, fontWeight: 500, color: T.ts, fontFamily: FONT, lineHeight: 1.5, marginBottom: 12 }}>
              We created the Pro login for {signInDraft.email || accountEmail}. Open the confirmation email, then sign in here. The message returns to https://bluspots.github.io/haven-pro/.
            </div>
            {authNotice && <div style={{ fontSize: 12, fontWeight: 600, color: T.ts, fontFamily: FONT, lineHeight: 1.45 }}>{authNotice}</div>}
          </div>
          <button onClick={() => { setAuthNotice(""); setWelcomeAuthView("signIn"); }} style={{ width: "100%", padding: "15px 0", borderRadius: 14, border: "none", background: T.cta, color: "#fff", fontSize: 15, fontWeight: 800, fontFamily: FONT, cursor: "pointer" }}>
            Sign in
          </button>
        </div>
      );
    }
    return (
      <div style={{ flex: 1, display: "flex", flexDirection: "column", background: T.bg }}>
        <div style={{ padding: "28px 24px 0" }}>
          <button onClick={() => { setWelcomeAuthView("home"); setSettingsAuthOpen(false); setAuthNotice(""); }} aria-label="Back" style={{ background: "none", border: "none", fontSize: 20, color: T.tx, cursor: "pointer", padding: "10px 16px", margin: "-10px -16px" }}>‹</button>
          <div style={{ fontSize: 22, fontWeight: 900, color: T.tx, fontFamily: FONT, marginTop: 8 }}>Sign in</div>
          <div style={{ fontSize: 12.5, fontWeight: 500, color: T.ts, fontFamily: FONT, marginTop: 4, marginBottom: 16 }}>Haven Pro account. Claiming a job and later job updates use this login.</div>
        </div>
        <div className="hp-scroll" style={{ flex: 1, overflowY: "auto", padding: "0 24px 12px" }}>
          {formField("Email", signInDraft.email, v => setSignInDraft(p => ({ ...p, email: v })), "you@example.com", "email")}
          {formField("Password", signInDraft.password, v => setSignInDraft(p => ({ ...p, password: v })), "Your password", null, "password")}
          {authNotice && <div style={{ fontSize: 11.5, fontWeight: 600, color: T.emTx, fontFamily: FONT }}>{authNotice}</div>}
        </div>
        <div style={{ padding: "10px 24px 22px" }}>
          <button onClick={submitEmailSignIn} disabled={authBusy} style={{ width: "100%", padding: "14px 0", borderRadius: 14, border: "none", background: T.cta, color: "#fff", fontSize: 15, fontWeight: 800, fontFamily: FONT, cursor: authBusy ? "default" : "pointer", opacity: authBusy ? 0.6 : 1 }}>
            {authBusy ? "Signing in…" : "Sign in"}
          </button>
        </div>
      </div>
    );
  }

  function onboardingCreateProfileScreen() {
    function handlePhotoUpload(e) {
      const file = e.target.files && e.target.files[0];
      if (!file) return;
      const reader = new FileReader();
      reader.onload = ev => setAvatarPhoto(ev.target.result);
      reader.readAsDataURL(file);
    }
    return onboardingChrome("Create Your Profile", "Haven Pro represents you as an individual — no business info needed.", (
      <>
        {profileSaveErrorBanner("onboarding", continueFromCreateProfile)}
        <div style={{ display: "flex", justifyContent: "center", marginBottom: 20 }}>
          <label style={{ cursor: "pointer" }}>
            <input type="file" accept="image/*" onChange={handlePhotoUpload} style={{ display: "none" }} />
            <div style={{ width: 84, height: 84, borderRadius: "50%", background: T.pgt, border: `2px dashed ${T.pg}`, display: "flex", alignItems: "center", justifyContent: "center", fontSize: 32, overflow: "hidden" }}>
              {avatarPhoto ? <img src={avatarPhoto} alt="" style={{ width: "100%", height: "100%", objectFit: "cover" }} /> : avatarEmoji}
            </div>
            <div style={{ textAlign: "center", fontSize: 11, fontWeight: 700, color: T.pg, fontFamily: FONT, marginTop: 6 }}>Add Photo (Optional)</div>
          </label>
        </div>
        {formField("Home Operating City", homeCity, setHomeCity, "e.g. Orlando, FL")}
        <div style={{ marginBottom: 14 }}>
          <div style={{ fontSize: 11.5, fontWeight: 700, color: T.ts, fontFamily: FONT, marginBottom: 6, textTransform: "uppercase", letterSpacing: 0.3 }}>About (Optional)</div>
          <textarea
            value={about}
            onChange={e => setAbout(e.target.value)}
            placeholder="A sentence or two about your experience"
            rows={3}
            style={{ width: "100%", padding: "12px 14px", borderRadius: 12, border: `1px solid ${T.bd}`, background: T.w, color: T.tx, fontSize: 16, fontFamily: FONT, outline: "none", resize: "none" }}
          />
        </div>
      </>
    ), { enabled: !!homeCity.trim(), onClick: continueFromCreateProfile });
  }
  // Phase 1B: the city must resolve to a point before onboarding moves on;
  // otherwise the user sees HAVEN_GEOCODE_FAILED_COPY and stays here.
  async function continueFromCreateProfile() {
    const city = String(homeCity || "").trim();
    if (!city) return;
    if (typeof havenCheckOperatingCity === "function") {
      let found = false;
      try { found = await havenCheckOperatingCity(city); } catch (e) { found = false; }
      if (!found) {
        showToast(HAVEN_GEOCODE_FAILED_COPY);
        return;
      }
    }
    // Phase 1B follow-up: save this step's city (and the rest of the step)
    // before moving on. A failed save stays here with the values and a Retry.
    if (profileSaveBusy) return;
    setProfileSaveBusy(true);
    let res = null;
    try { res = await saveProfileNow({}, { includeCity: true }); } finally { setProfileSaveBusy(false); }
    if (!res || !res.ok) {
      if (res && res.geocodeFailed && !res.readFailed) { setProfileSaveError(null); showToast(HAVEN_GEOCODE_FAILED_COPY); return; }
      setProfileSaveError({ where: "onboarding", message: profileSaveErrorFor(res) });
      return;
    }
    setProfileSaveError(null);
    if (res.written && Object.prototype.hasOwnProperty.call(res.written, "operatingLat")) {
      setOperatingLat(res.written.operatingLat);
      setOperatingLng(res.written.operatingLng);
    }
    onboardingNext();
  }

  function onboardingChooseCategoriesScreen() {
    function toggle(name) {
      setWorkCategories(prev => {
        const next = new Set(prev);
        next.has(name) ? next.delete(name) : next.add(name);
        return next;
      });
    }
    return onboardingChrome("What kind of work do you want to see?", "Pick the categories you're comfortable performing — this shapes which jobs show up on your board.", (
      <>
        {CATEGORY_GROUPS.map(group => (
          <div key={group.group} style={{ marginBottom: 16 }}>
            <div style={{ fontSize: 11, fontWeight: 800, color: T.tm, fontFamily: FONT, textTransform: "uppercase", letterSpacing: 0.3, marginBottom: 8 }}>{group.group}</div>
            <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
              {group.categories.map(c => pill(c.name, c.icon, workCategories.has(c.name), () => toggle(c.name), "onb-cat-" + c.name))}
            </div>
          </div>
        ))}
      </>
    ), { enabled: workCategories.size > 0 });
  }

  function onboardingServiceAreaScreen() {
    return onboardingChrome("How far will you travel?", `Based out of ${homeCity || "your home city"}.`, (
      <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
        {RADIUS_OPTIONS.map(r => pill(`${r} mi`, null, travelRadius === r, () => setTravelRadius(r), "onb-radius-" + r))}
      </div>
    ), { enabled: true });
  }

  function onboardingIdentityScreen() {
    const status = shownStatus(identityVerification.status);
    const bothCaptured = identityProgress.idCaptured && identityProgress.selfieCaptured;
    return onboardingChrome("Verify Your Identity", "Customers trust Haven Pros inside their homes. Verified by Persona, Haven's identity partner.", (
      <>
        <div style={{ marginBottom: 16 }}>{statusPill(status)}</div>
{status === "not_available" && notAvailableNote()}
        {status === "not_started" && (
          <button onClick={startIdentityVerification} style={{ width: "100%", padding: "13px 0", borderRadius: 14, border: "none", background: T.cta, color: "#fff", fontSize: 14.5, fontWeight: 800, fontFamily: FONT, cursor: "pointer" }}>Start Identity Verification</button>
        )}
        {status === "session_created" && (
          <>
            <button onClick={() => setIdentityProgress(p => ({ ...p, idCaptured: true }))} style={{ width: "100%", marginBottom: 8, padding: "12px 0", borderRadius: 12, border: `1px solid ${identityProgress.idCaptured ? T.pg : T.bd}`, background: identityProgress.idCaptured ? T.pgt : T.w, color: identityProgress.idCaptured ? T.pgd : T.tx, fontSize: 13.5, fontWeight: 700, fontFamily: FONT, cursor: "pointer" }}>{identityProgress.idCaptured ? "✓ " : ""}Government-Issued ID (via Persona)</button>
            <button onClick={() => setIdentityProgress(p => ({ ...p, selfieCaptured: true }))} style={{ width: "100%", marginBottom: 14, padding: "12px 0", borderRadius: 12, border: `1px solid ${identityProgress.selfieCaptured ? T.pg : T.bd}`, background: identityProgress.selfieCaptured ? T.pgt : T.w, color: identityProgress.selfieCaptured ? T.pgd : T.tx, fontSize: 13.5, fontWeight: 700, fontFamily: FONT, cursor: "pointer" }}>{identityProgress.selfieCaptured ? "✓ " : ""}Selfie / Liveness Check (via Persona)</button>
            <button disabled={!bothCaptured} onClick={submitIdentityVerification} style={{ width: "100%", padding: "13px 0", borderRadius: 14, border: "none", background: T.cta, color: "#fff", fontSize: 14.5, fontWeight: 800, fontFamily: FONT, cursor: bothCaptured ? "pointer" : "default", opacity: bothCaptured ? 1 : 0.5 }}>Submit to Persona</button>
          </>
        )}
        {status === "pending" && <div style={{ background: T.dxBg, border: `1px solid ${T.dxBd}`, borderRadius: 14, padding: 16, fontSize: 12.5, fontWeight: 600, color: T.dxTx, textAlign: "center" }}>⏳ Persona is reviewing your submission.</div>}
        {status === "verified" && <div style={{ background: T.pgt, border: `1px solid ${T.pg}`, borderRadius: 14, padding: 16, fontSize: 12.5, fontWeight: 600, color: T.pgd, textAlign: "center" }}>✅ Your identity is verified.</div>}
        {["needs_review", "failed", "expired"].includes(status) && (
          <>
            <div style={{ background: T.emBg, border: `1px solid ${T.emBd}`, borderRadius: 14, padding: 16, fontSize: 12.5, fontWeight: 600, color: T.emTx, textAlign: "center", marginBottom: 14 }}>Persona flagged this one — you can try again.</div>
            <button onClick={retryIdentityVerification} style={{ width: "100%", padding: "13px 0", borderRadius: 14, border: "none", background: T.cta, color: "#fff", fontSize: 14.5, fontWeight: 800, fontFamily: FONT, cursor: "pointer" }}>Try Again</button>
          </>
        )}
        {devTestPanel("Persona", [
          { label: "Verified", onClick: () => devSetIdentityStatus("verified") },
          { label: "Needs Review", onClick: () => devSetIdentityStatus("needs_review") },
          { label: "Failed", onClick: () => devSetIdentityStatus("failed") },
        ])}
      </>
    ), { enabled: status !== "not_started", label: ["not_available", "verified"].includes(status) ? "Continue" : status === "not_started" ? "Start above to continue" : "Continue — I'll finish this later" });
  }

  function onboardingBackgroundScreen() {
    const status = shownStatus(backgroundCheck.status);
    return onboardingChrome("Background Check", "Checkr, Haven's screening partner, runs this independently of identity verification.", (
      <>
        <div style={{ marginBottom: 16 }}>{statusPill(status)}</div>
{status === "not_available" && notAvailableNote()}
        {status === "not_started" && (
          <button onClick={startBackgroundCheck} style={{ width: "100%", padding: "13px 0", borderRadius: 14, border: "none", background: T.cta, color: "#fff", fontSize: 14.5, fontWeight: 800, fontFamily: FONT, cursor: "pointer" }}>Start Background Check</button>
        )}
        {status === "consent_required" && (
          <div style={{ background: T.w, border: `1px solid ${T.bd}`, borderRadius: 14, padding: 16 }}>
            <label style={{ display: "flex", alignItems: "flex-start", gap: 10, cursor: "pointer", marginBottom: 14 }}>
              <input type="checkbox" checked={backgroundConsent} onChange={e => setBackgroundConsent(e.target.checked)} style={{ marginTop: 2 }} />
              <span style={{ fontSize: 12.5, fontWeight: 500, color: T.ts, fontFamily: FONT, lineHeight: 1.4 }}>I authorize Haven to invite me to a background check through Checkr.</span>
            </label>
            <button onClick={authorizeBackgroundCheck} style={{ width: "100%", padding: "13px 0", borderRadius: 14, border: "none", background: T.cta, color: "#fff", fontSize: 14.5, fontWeight: 800, fontFamily: FONT, cursor: "pointer" }}>Authorize Background Check</button>
          </div>
        )}
        {["invited", "pending"].includes(status) && <div style={{ background: T.dxBg, border: `1px solid ${T.dxBd}`, borderRadius: 14, padding: 16, fontSize: 12.5, fontWeight: 600, color: T.dxTx, textAlign: "center" }}>⏳ Checkr is processing your report.</div>}
        {status === "clear" && <div style={{ background: T.pgt, border: `1px solid ${T.pg}`, borderRadius: 14, padding: 16, fontSize: 12.5, fontWeight: 600, color: T.pgd, textAlign: "center" }}>✅ Your background check came back clear.</div>}
        {["consider", "disputed", "suspended", "expired"].includes(status) && <div style={{ background: T.emBg, border: `1px solid ${T.emBd}`, borderRadius: 14, padding: 16, fontSize: 12.5, fontWeight: 600, color: T.emTx, textAlign: "center" }}>This needs a closer look — not an automatic disqualification.</div>}
        {devTestPanel("Checkr", [
          { label: "Clear", onClick: () => devSetBackgroundStatus("clear") },
          { label: "Consider", onClick: () => devSetBackgroundStatus("consider") },
        ])}
      </>
    ), { enabled: status !== "not_started", label: ["not_available", "clear"].includes(status) ? "Continue" : status === "not_started" ? "Start above to continue" : "Continue — I'll finish this later" });
  }

  function onboardingPayoutScreen() {
    const status = shownStatus(payoutAccount.status);
    return onboardingChrome("Set Up Payouts", "Haven partners with Stripe Connect — your bank details go directly to Stripe, never to Haven.", (
      <>
        <div style={{ marginBottom: 16 }}>{statusPill(status)}</div>
{status === "not_available" && notAvailableNote()}
        {status === "not_started" && (
          <button onClick={startPayoutSetup} style={{ width: "100%", padding: "13px 0", borderRadius: 14, border: "none", background: T.cta, color: "#fff", fontSize: 14.5, fontWeight: 800, fontFamily: FONT, cursor: "pointer" }}>Set Up Payouts with Stripe</button>
        )}
        {status === "pending" && <div style={{ background: T.dxBg, border: `1px solid ${T.dxBd}`, borderRadius: 14, padding: 16, fontSize: 12.5, fontWeight: 600, color: T.dxTx, textAlign: "center" }}>⏳ Stripe is verifying your account details.</div>}
        {status === "enabled" && (
          <div style={{ background: T.w, border: `1px solid ${T.bd}`, borderRadius: 14, padding: 16 }}>
            <div style={{ fontSize: 13, fontWeight: 700, color: T.tx, fontFamily: FONT, marginBottom: 4 }}>Bank account</div>
            <div style={{ fontSize: 13, fontWeight: 600, color: T.ts, fontFamily: FONT }}>•••• {payoutAccount.last4}</div>
          </div>
        )}
        {devTestPanel("Stripe Connect", [{ label: "Enabled", onClick: () => devSetPayoutStatus("enabled") }])}
      </>
    ), { enabled: status !== "not_started", label: ["not_available", "enabled"].includes(status) ? "Continue" : status === "not_started" ? "Start above to continue" : "Continue — I'll finish this later" });
  }

  function onboardingTaxScreen() {
    return onboardingChrome("Tax Information", "Haven never collects your SSN or EIN directly — this runs through Stripe Connect's tax reporting tooling.", (
      <>
        {formField("Legal Name", taxLegalName, setTaxLegalName, "As it appears on your tax return")}
        <div style={{ marginBottom: 14 }}>
          <div style={{ fontSize: 11.5, fontWeight: 700, color: T.ts, fontFamily: FONT, marginBottom: 8, textTransform: "uppercase", letterSpacing: 0.3 }}>Tax Classification</div>
          <div style={{ display: "flex", gap: 8 }}>
            {["Individual", "LLC", "Corporation"].map(t => pill(t, null, taxClassification === t, () => setTaxClassification(t), "onb-tc-" + t))}
          </div>
        </div>
        <div style={{ marginBottom: 12 }}>{statusPill(shownStatus(taxProfile.status))}</div>
{shownStatus(taxProfile.status) === "not_available" && notAvailableNote()}
        {shownStatus(taxProfile.status) === "not_started" && (
          <button
            onClick={() => { if (!taxLegalName.trim()) { showToast("Enter your legal name"); return; } setTaxProfile(v => ({ ...v, status: "pending", providerReference: null })); }}
            style={{ width: "100%", padding: "13px 0", borderRadius: 14, border: "none", background: T.cta, color: "#fff", fontSize: 14.5, fontWeight: 800, fontFamily: FONT, cursor: "pointer" }}
          >
            Submit
          </button>
        )}
        {devTestPanel("Stripe Connect tax reporting", [{ label: "Verified", onClick: () => devSetTaxStatus("verified") }])}
      </>
    ), { enabled: shownStatus(taxProfile.status) !== "not_started", label: ["verified", "not_available"].includes(shownStatus(taxProfile.status)) ? "Continue" : taxProfile.status === "not_started" ? "Start above to continue" : "Continue — I'll finish this later" });
  }

  function onboardingCredentialsScreen() {
    return onboardingChrome("Add Credentials", "Optional — verified credentials can help customers feel more confident choosing you.", (
      <>
        {credentials.length === 0 && <div style={{ fontSize: 12.5, fontWeight: 500, color: T.ts, fontFamily: FONT, marginBottom: 14 }}>No credentials added yet — that's okay, you can add these anytime from Profile.</div>}
        {credentials.map(c => (
          <div key={c.id} style={{ display: "flex", justifyContent: "space-between", alignItems: "center", background: T.w, border: `1px solid ${T.bd}`, borderRadius: 14, padding: 14, marginBottom: 8 }}>
            <div>
              <div style={{ fontSize: 13.5, fontWeight: 700, color: T.tx, fontFamily: FONT }}>{c.name}</div>
              <div style={{ fontSize: 11.5, fontWeight: 500, color: T.ts, fontFamily: FONT }}>{c.type}</div>
            </div>
            {statusPill(shownCredentialStatus(c.status))}
          </div>
        ))}
        {credentialDraft ? (
          <div style={{ background: T.w, border: `1px solid ${T.pg}`, borderRadius: 14, padding: 14, marginTop: 8 }}>
            <div style={{ display: "flex", gap: 8, marginBottom: 12 }}>
              {["License", "Certification", "Other"].map(t => pill(t, null, credentialDraft.type === t, () => setCredentialDraft(p => ({ ...p, type: t })), "onb-credtype-" + t))}
            </div>
            {formField("Name / Title", credentialDraft.name, v => setCredentialDraft(p => ({ ...p, name: v })), "e.g. Florida Plumbing Contractor")}
            {formField("Jurisdiction / State", credentialDraft.jurisdiction, v => setCredentialDraft(p => ({ ...p, jurisdiction: v })), "e.g. FL")}
            {formField("License / Certificate Number", credentialDraft.number, v => setCredentialDraft(p => ({ ...p, number: v })), "optional")}
            <div style={{ display: "flex", gap: 8 }}>
              <button onClick={() => setCredentialDraft(null)} style={{ flex: 1, padding: "11px 0", borderRadius: 12, border: `1px solid ${T.bd}`, background: "transparent", color: T.ts, fontSize: 13, fontWeight: 700, fontFamily: FONT, cursor: "pointer" }}>Cancel</button>
              <button onClick={saveCredential} style={{ flex: 1, padding: "11px 0", borderRadius: 12, border: "none", background: T.cta, color: "#fff", fontSize: 13, fontWeight: 800, fontFamily: FONT, cursor: "pointer" }}>Add Credential</button>
            </div>
          </div>
        ) : (
          <button onClick={() => openAddCredential("License")} style={{ width: "100%", border: `1px dashed ${T.bd}`, background: "transparent", color: T.ts, fontSize: 12.5, fontWeight: 700, fontFamily: FONT, cursor: "pointer", padding: "10px 0", borderRadius: 12 }}>+ Add Credential</button>
        )}
      </>
    ), { enabled: true, label: "Skip / Continue" });
  }

  function onboardingReadyScreen() {
    const readinessRow = (label, ok) => (
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", padding: "7px 0" }}>
        <span style={{ fontSize: 12.5, fontWeight: 600, color: T.ts, fontFamily: FONT }}>{label}</span>
        <span style={{ fontSize: 11.5, fontWeight: 700, color: ok ? T.pg : T.tm, fontFamily: FONT }}>{ok ? "Complete" : label !== "Profile" && !providerStepsOpen ? "Not available yet" : "Pending"}</span>
      </div>
    );
    return (
      <div style={{ flex: 1, display: "flex", flexDirection: "column", justifyContent: "space-between", padding: "40px 24px 28px" }}>
        <div>
          <div style={{ fontSize: 40, marginBottom: 14, textAlign: "center" }}>{marketplaceReady ? "🎉" : "🛠️"}</div>
          <div style={{ fontSize: 22, fontWeight: 900, color: T.tx, fontFamily: FONT, textAlign: "center", marginBottom: 8 }}>
            {marketplaceReady ? "You're ready to find work." : "One more step before you can accept jobs."}
          </div>
          <div style={{ fontSize: 12.5, fontWeight: 500, color: T.ts, fontFamily: FONT, textAlign: "center", marginBottom: 24, lineHeight: 1.5 }}>
            {marketplaceReady ? "Go online whenever you want, browse jobs, and accept what fits." : providerStepsOpen ? "You can still browse jobs on your board — you just can't accept one until everything below is complete." : "You can browse jobs on your board. Verification and payouts aren't available yet, so accepting jobs stays locked until they open."}
          </div>
          <div style={{ background: T.w, border: `1px solid ${T.bd}`, borderRadius: 18, padding: 18 }}>
            {readinessRow("Profile", profileComplete)}
            {readinessRow("Identity", identityVerified)}
            {readinessRow("Background Check", backgroundApproved)}
            {readinessRow("Payouts", payoutEnabled)}
            {readinessRow("Tax Information", taxComplete)}
          </div>
        </div>
        <button
          onClick={() => { setOnboardingStatus("completed"); setOnboardingStep("done"); goTab("home"); }}
          style={{ width: "100%", padding: "15px 0", borderRadius: 14, border: "none", background: T.cta, color: "#fff", fontSize: 15, fontWeight: 800, fontFamily: FONT, cursor: "pointer" }}
        >
          {marketplaceReady ? "Find Work" : "Go to Job Board"}
        </button>
      </div>
    );
  }

  function onboardingScreen() {
    // Account required: without a real session only Welcome / Sign in / Create Account
    // (and the legal/support footer) are reachable.
    if (!authSession && onboardingStep !== "welcome" && onboardingStep !== "createAccount") {
      return welcomeAuthView === "signIn" || welcomeAuthView === "confirmEmail" ? onboardingAuthGateScreen() : onboardingWelcomeScreen();
    }
    if (onboardingStep === "welcome" && (welcomeAuthView === "signIn" || welcomeAuthView === "confirmEmail")) return onboardingAuthGateScreen();
    if (onboardingStep === "welcome") return onboardingWelcomeScreen();
    if (onboardingStep === "createAccount") return onboardingCreateAccountScreen();
    if (onboardingStep === "verifyContact") return onboardingCreateProfileScreen(); // older saved step; moved on by the effect above
    if (onboardingStep === "createProfile") return onboardingCreateProfileScreen();
    if (onboardingStep === "chooseCategories") return onboardingChooseCategoriesScreen();
    if (onboardingStep === "serviceArea") return onboardingServiceAreaScreen();
    if (onboardingStep === "identity") return onboardingIdentityScreen();
    if (onboardingStep === "background") return onboardingBackgroundScreen();
    if (onboardingStep === "payout") return onboardingPayoutScreen();
    if (onboardingStep === "tax") return onboardingTaxScreen();
    if (onboardingStep === "credentials") return onboardingCredentialsScreen();
    return onboardingReadyScreen();
  }

  /* ── Phase 1B A1: connection screen. Shown on boot while connecting, and
     instead of the whole app whenever Haven can't be reached or there is no
     real session behind a signed-in state. Retry re-runs the connect. ── */
  function connectionScreen() {
    const view = backendState === "ready" ? "error" : backendState;
    const busy = view === "connecting" || view === "retrying";
    return (
      <div style={{ flex: 1, display: "flex", flexDirection: "column", justifyContent: "space-between", background: `linear-gradient(180deg, ${T.pgt} 0%, ${T.bg} 55%)`, padding: "48px 24px 28px" }}>
        <div>
          <div style={{ fontSize: 15, fontWeight: 900, color: T.pgd, letterSpacing: 1.5, fontFamily: FONT, marginBottom: 4 }}>HAVEN PRO</div>
          {view === "connecting" ? (
            <div role="status" style={{ fontSize: 14.5, fontWeight: 700, color: T.ts, fontFamily: FONT, marginTop: 18 }}>{HAVEN_CONNECTING_COPY}</div>
          ) : (
            <div role="alert">
              <div style={{ fontSize: 22, fontWeight: 900, color: T.tx, fontFamily: FONT, marginTop: 18, marginBottom: 8 }}>{HAVEN_CONNECT_ERROR_TITLE}</div>
              <div style={{ fontSize: 13, fontWeight: 500, color: T.ts, fontFamily: FONT, lineHeight: 1.5 }}>{HAVEN_CONNECT_ERROR_DETAIL}</div>
            </div>
          )}
        </div>
        <div>
          {view !== "connecting" && (
            <button onClick={retryHavenConnect} disabled={busy} style={{ width: "100%", padding: "15px 0", borderRadius: 14, border: "none", background: T.cta, color: "#fff", fontSize: 15, fontWeight: 800, fontFamily: FONT, cursor: busy ? "default" : "pointer", opacity: busy ? 0.6 : 1 }}>
              {busy ? "Retrying…" : "Retry"}
            </button>
          )}
          <div style={{ marginTop: 14, fontSize: 11, fontWeight: 500, color: T.tm, fontFamily: FONT, textAlign: "center", lineHeight: 1.45 }}>
            Help &amp; Support · Terms · Privacy
          </div>
        </div>
      </div>
    );
  }

  function signOutConfirmSheet() {
    if (!showSignOutConfirm || !authSession) return null;
    return (
      <div style={{ position: "absolute", inset: 0, background: "rgba(0,0,0,.35)", zIndex: 40, display: "flex", alignItems: "flex-end" }} onClick={cancelProSignOut}>
        <div role="dialog" aria-modal="true" aria-labelledby="hp-signout-title" onClick={e => e.stopPropagation()} onKeyDown={e => { if (e.key === "Escape") cancelProSignOut(); }} style={{ background: T.w, width: "100%", borderRadius: "22px 22px 0 0", padding: "18px 20px 28px", paddingBottom: "max(28px, env(safe-area-inset-bottom))" }}>
          <div style={{ width: 36, height: 4, borderRadius: 3, background: T.bd, margin: "0 auto 16px" }} />
          <div id="hp-signout-title" style={{ fontSize: 17, fontWeight: 800, color: T.tx, fontFamily: FONT, textAlign: "center", marginBottom: 6 }}>Sign out of Haven Pro?</div>
          <div style={{ fontSize: 13, fontWeight: 500, color: T.ts, fontFamily: FONT, textAlign: "center", lineHeight: 1.5, marginBottom: 18 }}>You'll need to sign in again to see and claim jobs.</div>
          <button type="button" onClick={() => { void performProSignOut(); }} disabled={authBusy} style={{ width: "100%", padding: "14px 0", borderRadius: 14, border: "none", background: authBusy ? T.bd : "#B42318", color: "#fff", fontSize: 15, fontWeight: 800, fontFamily: FONT, cursor: authBusy ? "default" : "pointer", marginBottom: 10 }}>
            {authBusy ? "Signing out…" : "Sign out"}
          </button>
          <button type="button" autoFocus onClick={cancelProSignOut} disabled={authBusy} style={{ width: "100%", padding: "13px 0", borderRadius: 14, border: `1px solid ${T.bd}`, background: "transparent", color: T.ts, fontSize: 14.5, fontWeight: 700, fontFamily: FONT, cursor: authBusy ? "default" : "pointer" }}>
            Cancel
          </button>
        </div>
      </div>
    );
  }
  function toastEl() {
    if (!toast) return null;
    return (
      <div style={{ position: "absolute", bottom: 96, left: "50%", transform: "translateX(-50%)", background: T.pgd, color: "#FFFFFF", fontFamily: FONT, fontSize: 13, fontWeight: 700, padding: "11px 18px", borderRadius: 12, boxShadow: "0 10px 24px rgba(10,79,56,.35)", whiteSpace: "nowrap", animation: "havenProToastIn .2s ease", zIndex: 40 }}>
        {toast}
      </div>
    );
  }

  const CSS = `
    * { box-sizing: border-box; -webkit-tap-highlight-color: transparent; }
    body { margin: 0; }
    .haven-pro-frame-outer { padding: 20px; }
    /* App-wide: this is meant to feel like a native app, not a webpage — text
       selection and iOS's long-press callout menu should never trigger from
       normal taps or holds. Inputs/textareas are explicitly exempted since
       people still need to select/edit what they type. */
    button, .hp-phone-frame { -webkit-user-select: none; user-select: none; -webkit-touch-callout: none; }
    input, textarea { -webkit-user-select: text; user-select: text; -webkit-touch-callout: default; }
    @keyframes havenProToastIn { from { opacity:0; transform:translate(-50%,8px);} to { opacity:1; transform:translate(-50%,0);} }
    .hp-scroll::-webkit-scrollbar { display:none; }
    /* Printing an earnings statement prints only the statement card, in
       black on white whichever theme is on. */
    @media print {
      html, body { background: #fff !important; }
      body * { visibility: hidden !important; background: transparent !important; }
      [data-print-statement], [data-print-statement] * { visibility: visible !important; color: #000 !important; background: #fff !important; border-color: #ccc !important; }
      [data-print-statement] { position: absolute; left: 0; top: 0; width: 100%; }
      .hp-no-print { display: none !important; }
    }
    /* Vertical scrolling and pinch zoom stay with the browser; a sideways
       drag stays with the app, so the edge swipe isn't cancelled. */
    [data-swipe-host], [data-swipe-foreground], .hp-scroll { touch-action: pan-y; touch-action: pan-y pinch-zoom; }
    .hp-scroll { scrollbar-width: none; padding-bottom: calc(60px + env(safe-area-inset-bottom)) !important; }
    .hp-tab-btn { background:none; border:none; cursor:pointer; }
    .hp-accept-btn:active { transform: scale(0.97); }
    .hp-toggle:active { transform: scale(0.98); }
    .hp-chip:active { transform: scale(0.96); }
    .hp-nav-btn:active { transform: scale(0.92); }
  `;

  // The visible screen (it registers its Back action as it renders), then
  // the previous screen underneath while an edge swipe is in progress.
  backActionRef.current = null;
  const foregroundScreen = connectionBlocked ? connectionScreen() : needsOnboarding ? onboardingScreen() : (
    <>
      {tab === "home" && homeScreen()}
      {tab === "jobs" && jobsScreen()}
      {tab === "earnings" && earningsScreen()}
      {tab === "messages" && messagesScreen()}
      {tab === "profile" && profileScreen()}
    </>
  );
  backDestRef.current = connectionBlocked || needsOnboarding ? null : backDestination();
  const edgeAnimated = edgeBack.phase !== "idle" && !prefersReducedMotion();
  const edgeSettling = edgeBack.phase === "settling";
  const edgeW = edgeBack.width || 390;
  const edgeProgress = edgeSettling ? edgeBack.settleTo : Math.max(0, Math.min(1, edgeBack.dragX / edgeW));
  const edgeX = edgeAnimated ? (edgeSettling ? (edgeBack.settleTo === 1 ? edgeW : 0) : edgeBack.dragX) : 0;
  const edgeEase = edgeSettling ? `${EDGE_SETTLE_MS}ms cubic-bezier(0.32,0.72,0,1)` : null;
  let swipeUnderlay = null;
  if (edgeAnimated && edgeBack.dest) {
    renderingUnderlay.current = true;
    let under = null;
    try { under = renderTabView(edgeBack.dest); } finally { renderingUnderlay.current = false; }
    swipeUnderlay = (
      <div ref={underlayRef} data-swipe-underlay="" aria-hidden="true" inert=""
        style={{ position: "absolute", inset: 0, display: "flex", flexDirection: "column", background: T.bg, zIndex: 0, pointerEvents: "none",
          transform: `translateX(${-0.25 * edgeW * (1 - edgeProgress)}px)`, transition: edgeEase ? "transform " + edgeEase : "none" }}>
        {under}
        <div style={{ position: "absolute", inset: 0, background: "#000", opacity: 0.18 * (1 - edgeProgress), pointerEvents: "none", transition: edgeEase ? "opacity " + edgeEase : "none" }} />
      </div>
    );
  }
  const swipeForegroundStyle = {
    flex: 1, minHeight: 0, display: "flex", flexDirection: "column", background: T.bg, zIndex: 1,
    position: edgeAnimated ? "absolute" : "relative", inset: edgeAnimated ? 0 : "auto",
    transform: edgeAnimated ? `translateX(${edgeX}px)` : "none",
    transition: edgeEase ? "transform " + edgeEase : "none",
    boxShadow: edgeAnimated && edgeX > 0 ? "-8px 0 24px rgba(0,0,0,.15)" : "none",
  };

  // Compute outer and inner frame styles to support full-bleed on phones
  const outerStyle = showFrameChrome
    ? { minHeight: "100vh", background: "linear-gradient(155deg,#C7D2CB 0%,#B9C7BE 100%)", display: "flex", alignItems: "center", justifyContent: "center", fontFamily: FONT }
    : {
        // One screen tall plus one pixel. The frame below fills what's left
        // after the status-bar inset. The spare pixel lets the page scroll by
        // 1px, which "tap the status bar to scroll to top" needs (see the
        // effect above); it is the bottom edge of the tab bar's padding, so
        // nothing shows.
        height: "calc(100dvh + 1px)",
        background: T.bg,
        display: "flex",
        flexDirection: "column",
        fontFamily: FONT,
        padding: 0,
        // Respect iOS safe areas when launched standalone. No bottom padding
        // here: the bottom nav pads itself for the home indicator (its
        // background runs to the screen edge, like a native tab bar), and
        // .hp-scroll pads its content to clear the nav.
        paddingTop: "env(safe-area-inset-top)",
        paddingLeft: "env(safe-area-inset-left)",
        paddingRight: "env(safe-area-inset-right)",
      };
  const frameStyle = showFrameChrome
    ? { width: 390, height: 844, background: T.bg, borderRadius: 46, overflow: "hidden", boxShadow: "0 32px 80px rgba(15,26,23,.30), 0 0 0 1px rgba(15,26,23,.08)", display: "flex", flexDirection: "column", position: "relative" }
    : { width: "100%", flex: 1, minHeight: 0, background: T.bg, borderRadius: 0, overflow: "hidden", display: "flex", flexDirection: "column", position: "relative", boxShadow: "none" };

  return (
    <>
      <style>{CSS}</style>
      <div className="haven-pro-frame-outer" style={outerStyle}>
        <div className="hp-phone-frame" style={frameStyle}>
          <div data-swipe-host style={{ flex: 1, overflow: "hidden", display: "flex", flexDirection: "column", position: "relative" }}>
            {swipeUnderlay}
            <div ref={swipeLayerRef} data-swipe-foreground style={swipeForegroundStyle}>
              {foregroundScreen}
            </div>
          </div>
          {!connectionBlocked && !needsOnboarding && bottomNav()}
          {signOutConfirmSheet()}
          {toastEl()}
        </div>
      </div>
    </>
  );
}
