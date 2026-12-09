-- AUTH-01: least privilege for CIOT API roles.
-- Preserve existing service_role privileges without granting additional access.
ALTER TABLE public.ciot_operations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ciot_plate_checks ENABLE ROW LEVEL SECURITY;

REVOKE ALL PRIVILEGES ON TABLE
    public.ciot_operations, public.ciot_plate_checks
FROM PUBLIC, anon, authenticated;

GRANT SELECT, INSERT, UPDATE ON TABLE public.ciot_operations TO authenticated;
GRANT SELECT ON TABLE public.ciot_plate_checks TO authenticated;

-- Table-level grants do not establish absence of column grants or inherited
-- privileges. Verify effective privileges and profile authorization in staging.
