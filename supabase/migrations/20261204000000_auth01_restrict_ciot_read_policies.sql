-- AUTH-01: Restrict direct CIOT data reads to operational profiles.
-- The public TMS is currently a shared Vectra operational workspace; Feira tenant
-- isolation is implemented separately in schema feira. Do not invent company_id
-- predicates for these public tables without a confirmed ownership model.
--
-- service_role remains available to trusted Edge Functions. Authenticated inserts
-- and updates on ciot_operations retain their existing created_by policies.

DROP POLICY IF EXISTS "Allow authenticated read" ON public.ciot_operations;
DROP POLICY IF EXISTS "ciot_operations_select_authorized" ON public.ciot_operations;

CREATE POLICY "ciot_operations_select_authorized"
  ON public.ciot_operations
  FOR SELECT
  TO authenticated
  USING (
    public.has_profile(
      ARRAY['admin', 'operacional', 'financeiro']::public.user_profile[]
    )
  );

DROP POLICY IF EXISTS "Allow authenticated read" ON public.ciot_plate_checks;
DROP POLICY IF EXISTS "ciot_plate_checks_select_authorized" ON public.ciot_plate_checks;

CREATE POLICY "ciot_plate_checks_select_authorized"
  ON public.ciot_plate_checks
  FOR SELECT
  TO authenticated
  USING (
    public.has_profile(
      ARRAY['admin', 'operacional', 'financeiro']::public.user_profile[]
    )
  );
