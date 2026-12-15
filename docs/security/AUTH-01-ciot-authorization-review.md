# AUTH-01 — Authentication, Authorization and Tenant Boundary Review

**Status:** Draft — evidence-backed review; implementation gated on live-schema verification  
**Repository:** Marcelo-Rosas/vectrahub  
**Base:** main  
**Branch:** security/auth-01-ciot-authorization

## Objective

Harden authorization around CIOT operations without changing existing business behavior or assuming a tenant model that is not present in the inspected public TMS schema.

## Evidence reviewed

- `src/hooks/useAuth.tsx`: Supabase password login, session listener, session restoration and sign-out.
- `src/components/auth/ProtectedRoute.tsx`: frontend route and role restrictions.
- `src/hooks/useUserRole.ts`: `current_user_profile()` and role derivation.
- `src/lib/edgeFunctions.ts`: publishable key + user access token, token refresh and Edge Function invocation.
- `supabase/functions/manage-ciot/index.ts`: manual JWT validation, `auth.getUser()`, `has_profile(['admin','operacional','financeiro'])`, then service-role client.
- `supabase/functions/generate-ciot/index.ts`: corresponding user authentication and role check inside CIOT Online emission path.
- `supabase/migrations/20260729000000_add_ciot_operations_and_trip_orders_ciot.sql`: broad authenticated SELECT on `ciot_operations`.
- `supabase/migrations/20261110120000_ciot_online_provider.sql`: broad authenticated SELECT on `ciot_plate_checks`, service-role write policy, and unique active CIOT Online index.
- `supabase/migrations/20260225100000_fix_auth_rls_policies.sql`: public TMS `orders_select` and related operational role policies.
- `docs/superpowers/specs/2026-08-18-feira-ihrsa-buckler-design.md`: Feira tenant isolation is a separate `feira` schema using `company_id`; it does not establish a `company_id` boundary for public TMS `orders`.

## Findings

### AUTH-01-F1 — CIOT history visibility is broader than role-based operation access

The current SELECT policy on `public.ciot_operations` uses `USING (true)` for all authenticated users. This permits any authenticated identity to read CIOT history, even when that identity is not one of the operational profiles accepted by the CIOT Edge Functions.

**Proposed remediation:** replace broad read access with the approved CIOT operator profile set, after confirming the actual profile enum and UI read use cases. Keep writes through the existing controlled Edge Function/service-role path where possible. Do not assume `created_by` ownership is the right boundary for shared operational records.

### AUTH-01-F2 — CIOT plate-check cache visibility is broad

The SELECT policy on `public.ciot_plate_checks` also uses `USING (true)`. Rows contain transportador/vehicle lookup details and raw provider response data.

**Proposed remediation:** restrict direct reads to the profiles that need this operational data, or move reads behind an authenticated Edge Function. Preserve service-role-only writes. Review whether `raw` should be retained and which fields are necessary.

### AUTH-01-F3 — Service-role operations require an explicit authorization boundary

Both CIOT functions authenticate the user and check a profile before constructing a service-role client. That ordering is positive. However, the live schema and the intended access model must be verified before changing record-level checks.

The public TMS orders policy currently allows authenticated SELECT, and the repository's Feira design places tenant isolation in a separate `feira` schema with `company_id`. The inspected sources do not establish a `company_id` tenant boundary for public `orders`.

**Proposed remediation:** preserve the current Vectra-wide operational model unless live schema evidence shows otherwise. Add explicit resource/action authorization tests for each `manage-ciot` action and ensure user identity/profile validation precedes all privileged reads/writes. Do not invent tenant columns or block legitimate Vectra staff access.

### AUTH-01-F4 — Frontend-exposed CFN API key requires classification

`src/lib/edgeFunctions.ts` reads `VITE_CFN_API_KEY` and sends it as `x-api-key`. Any `VITE_*` value is bundled into browser assets.

**Proposed remediation:** establish whether this is a public identifier or a secret. If secret, move it to a server-side secret and proxy the relevant call through an Edge Function. Do not rotate or remove it until all consumers are mapped.

### AUTH-01-F5 — Manual JWT verification is part of the security contract

`supabase/config.toml` sets `verify_jwt = false` for `generate-ciot` and `manage-ciot` to accommodate CORS preflight. Both functions must therefore retain strict internal Bearer validation and `auth.getUser()` checks on every non-preflight path.

**Proposed remediation:** add regression tests for missing, malformed, expired/invalid JWT and unauthorized profile. Do not switch gateway verification without testing the current CORS behavior.

## Test matrix

- No Authorization header → 401.
- Malformed/invalid JWT → 401.
- Authenticated user with disallowed profile → 403.
- Allowed operational profile → permitted only for supported actions and valid state.
- CIOT history SELECT by disallowed profile → denied after policy tightening.
- Plate cache SELECT by disallowed profile → denied after policy tightening.
- CIOT provider token and Supabase service-role key never appear in browser bundle or logs.
- User JWT is not replaced by service-role credentials when evaluating user authorization.
- Existing CIOT lifecycle behavior (precheck, link, consult, cancel, close) remains unchanged for authorized operators.

## Implementation gates

Before changing RLS or service-role resource checks:

1. Inspect the live Supabase project schema, installed migrations and current policies.
2. Confirm the complete `user_profile` enum and all legitimate readers of the two CIOT tables.
3. Confirm the production role model for public TMS users versus Feira users.
4. Run tests against a non-production database or Supabase branch.
5. Run Supabase security advisors and negative authorization tests.

## Explicit non-goals

- No production CIOT issuance, cancellation or closure.
- No production migration.
- No changes to the OS-2026-11-0004 record.
- No invented `tenant_id` / `company_id` columns on public TMS tables.
- No changes to password policy or login behavior in this PR.

## Acceptance criteria

- All authorization findings have an evidence-backed disposition.
- RLS policy changes match the actual application access model.
- Edge Function tests prove authentication and profile checks on every action.
- Cross-tenant tests apply only where a real tenant relationship exists.
- CIOT operational regression tests pass.
- No production deployment until explicit approval.
