-- Leads vindos do TailorTalk, em pipeline próprio ("Lead Taylor").
-- Etapas são manuais: lead -> contato -> realizado -> cadastro.
-- No handoff, o cliente é cadastrado pelo ClientForm (client_id) e a cotação
-- é criada pelo QuoteFormWizard (quote_id). Ambos preenchidos pelo usuário logado.
-- Escrita pelo webhook (edge function tailortalk-lead) usa service role, que ignora RLS.

CREATE TABLE IF NOT EXISTS public.tailortalk_leads (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tailortalk_id         text NOT NULL UNIQUE,
  stage                 text NOT NULL DEFAULT 'lead'
                          CHECK (stage IN ('lead', 'contato', 'realizado', 'cadastro')),
  position              integer NOT NULL DEFAULT 0,

  lead_name             text,
  lead_contact          text,
  lead_source           text,
  integration           text,
  cargo_type            text,
  cargo_weight_volume   text,
  pickup_city           text,
  delivery_city         text,
  quote_intent          text,
  shipping_priority     text,
  special_requirements  text,
  chat_summary          text,

  client_id             uuid REFERENCES public.clients(id) ON DELETE SET NULL,
  quote_id              uuid REFERENCES public.quotes(id) ON DELETE SET NULL,

  stage_changed_at      timestamptz NOT NULL DEFAULT now(),
  created_at            timestamptz NOT NULL DEFAULT now(),
  updated_at            timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS tailortalk_leads_stage_position_idx
  ON public.tailortalk_leads (stage, position);

CREATE OR REPLACE FUNCTION public.tailortalk_leads_touch()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  NEW.updated_at = now();
  IF NEW.stage IS DISTINCT FROM OLD.stage THEN
    NEW.stage_changed_at = now();
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS tailortalk_leads_touch_trg ON public.tailortalk_leads;
CREATE TRIGGER tailortalk_leads_touch_trg
  BEFORE UPDATE ON public.tailortalk_leads
  FOR EACH ROW EXECUTE FUNCTION public.tailortalk_leads_touch();

ALTER TABLE public.tailortalk_leads ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS tailortalk_leads_select ON public.tailortalk_leads;
CREATE POLICY tailortalk_leads_select ON public.tailortalk_leads
  FOR SELECT TO authenticated
  USING (public.has_any_role(auth.uid(), ARRAY['admin', 'comercial']::app_role[]));

DROP POLICY IF EXISTS tailortalk_leads_update ON public.tailortalk_leads;
CREATE POLICY tailortalk_leads_update ON public.tailortalk_leads
  FOR UPDATE TO authenticated
  USING (public.has_any_role(auth.uid(), ARRAY['admin', 'comercial']::app_role[]))
  WITH CHECK (public.has_any_role(auth.uid(), ARRAY['admin', 'comercial']::app_role[]));

-- Sem policy de INSERT/DELETE para authenticated: criação só pelo webhook (service role).
