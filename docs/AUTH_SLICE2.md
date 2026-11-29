Slice 4 is the current rule for a missing session: claim and later Pro job writes stop, the screen does not advance, and they do not send `DEMO_PRO_ID`. The signed-in section below is what Slice 2 shipped.

# Haven Pro — Auth slice 2 (session-bound job writes)

Slice 1 stored a Supabase Auth session and, at that time, wrote jobs as `DEMO_PRO_ID` with the anon key as Bearer. Slice 2 changed the signed-in path only. Slice 4 stops the signed-out path.

## Signed in

When `getSession()` returns a user id and access token (or that pair is already in memory), every Pro job write this app already sends uses that identity:

| Call | Identity |
|---|---|
| Claim (`pro_claim_job` only; no direct jobs PATCH since 2026-11-29) | `pro_id` = auth uid (attached by the RPC). Bearer = access token |
| Arrive | filter `pro_id` = auth uid. Bearer = access token |
| Diagnosing / `in_progress` (including the receipt → `in_progress` write) | same |
| Materials request | same |
| Complete | same |
| Decline terminals (`inspection_completed`, `materials_declined`) | same |

`apikey` stays the anon key. Supabase still requires it. `Authorization` is `Bearer <access token>`, not the anon key.

The same actor is used for the assigned-job reads that follow those writes (active-job rehydrate, status re-read, materials poll). The signed-in posted-board read calls `jobs_posted_within_radius` with the user access token (Customer migration 0023). It does not select every `status=posted` row. Signed-out does not read jobs (account required; Customer migration 0020 revokes anon SELECT).

A session never falls through to `DEMO_PRO_ID`. If a session is present but the uid or access token is missing, the write returns `session_identity_missing` and does not call the demo path.

The old `haven_prototype_anon_mode` flag never overrode a real session (removed in Phase 1B A1).

## Signed out

Slice 2 left claim and later writes on `DEMO_PRO_ID` and `Authorization: Bearer <anon key>`. That fallback is retired. If there is no session, claim, arrive, diagnosing, `in_progress`, materials request, complete, and the decline terminals (`inspection_completed`, `materials_declined`) do not send. The screen stays where it was. They do not send `DEMO_PRO_ID` and do not send the anon key as the user identity. The anonymous-mode flag does not choose this. Anonymous grants are not revoked.

A Supabase session skips the demo Verify Your Contact Info wall and continues at Create Your Profile. Email sign-in already did this. Phase 1B A1 removed the local demo account creation path, so Create Account no longer reaches that wall.

## Customer migration required

This repo does not ship SQL. No ownership RLS is added here, and anonymous writes are not removed.

Signed-in claim and later writes send the user JWT, so PostgREST runs them as `authenticated`. Today those writes are granted to `anon`. Until the Customer app ships a migration that lets `authenticated` perform the same job writes `anon` can (claim RPC and/or PATCH, arrive, diagnosing, `in_progress`, materials, complete, and the decline terminal patches), a signed-in Pro claim or later write can fail with 401/403 or a 0-row update. The request is still the auth uid and the user access token. Do not treat that failure as a reason to fall back to `DEMO_PRO_ID`.

## Unchanged

Job lifecycle statuses, economics, materials, tips, inspection fees, and the 20/80 labor split are unchanged. A signed-out session does not claim.
