-- AUTH-01: align SQL privileges with the CIOT RLS policies.
-- Apply only after confirming the live app uses Edge Functions for plate-cache writes.
-- Keep authenticated CIOT history insert/update because the current UI has legacy/manual
-- history paths guarded by created_by policies. Deny anonymous access completely.

ALTER TABLE public.ciot_operations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ciot_plate_checks ENABLE ROW LEVEL SECURITY;

-- Anonymous clients must not have SQL privileges on CIOT operational data.
REVOKE ALL PRIVILEGES ON TABLE public.ciot_operations FROM anon;
REVOKE ALL PRIVILEGES ON TABLE public.ciot_plate_checks FROM anon;

-- CIOT operations: authenticated users retain SELECT/INSERT/UPDATE, subject to RLS.
-- DELETE is not part of the current authenticated application workflow.
REVOKE DELETE ON TABLE public.ciot_operations FROM authenticated;
GRANT SELECT, INSERT, UPDATE ON TABLE public.ciot_operations TO authenticated;

-- Plate-check cache is written by the trusted manage-ciot Edge Function using service_role.
-- Authenticated users may read only after the role-scoped RLS policy is applied.
REVOKE INSERT, UPDATE, DELETE ON TABLE public.ciot_plate_checks FROM authenticated;
GRANT SELECT ON TABLE public.ciot_plate_checks TO authenticated;

-- Preserve trusted backend access.
GRANT ALL PRIVILEGES ON TABLE public.ciot_operations TO service_role;
GRANT ALL PRIVILEGES ON TABLE public.ciot_plate_checks TO service_role;
