-- AUTH-01: remove API-role access to the legacy valid_users view.
--
-- The view references auth.users and is not used by current application code.
-- The old profiles_select_valid_domain policy that referenced it is removed by
-- migration 20260225100000_fix_auth_rls_policies.sql.
--
-- Do not replace this with a security_invoker view: the current app obtains
-- profile data from public.profiles/current_user_profile(), and does not need
-- direct API access to auth.users.

REVOKE ALL PRIVILEGES ON TABLE public.valid_users FROM PUBLIC;
REVOKE ALL PRIVILEGES ON TABLE public.valid_users FROM anon;
REVOKE ALL PRIVILEGES ON TABLE public.valid_users FROM authenticated;

COMMENT ON VIEW public.valid_users IS
  'Legacy view over auth.users. API access revoked by AUTH-01; use public.profiles for application profile data.';
