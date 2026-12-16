-- Persistência completa do webhook TailorTalk em tailortalk_leads.
--
-- Idempotente: roda com ou sem a 20261112120000 já aplicada em produção.
--
-- O webhook passa a atualizar o lead a cada evento (first_message, on_hot,
-- on_converted, on_escalated...), sem mexer no que pertence ao Kanban:
-- stage, position, client_id e quote_id.

ALTER TABLE public.tailortalk_leads
  ADD COLUMN IF NOT EXISTS lead_status           text,
  ADD COLUMN IF NOT EXISTS category              text,
  ADD COLUMN IF NOT EXISTS is_converted          boolean,
  ADD COLUMN IF NOT EXISTS escalated             boolean,
  ADD COLUMN IF NOT EXISTS flagged               boolean,
  ADD COLUMN IF NOT EXISTS tags                  text[],
  ADD COLUMN IF NOT EXISTS last_trigger          text,
  ADD COLUMN IF NOT EXISTS last_escalation       jsonb,
  ADD COLUMN IF NOT EXISTS raw_payload           jsonb,
  ADD COLUMN IF NOT EXISTS tailortalk_created_at timestamptz,
  ADD COLUMN IF NOT EXISTS last_event_at         timestamptz,
  ADD COLUMN IF NOT EXISTS event_count           integer NOT NULL DEFAULT 0;

COMMENT ON COLUMN public.tailortalk_leads.raw_payload IS
  'Último envelope do webhook TailorTalk, sem filtro (inclui chat_history). Origem não autenticada: dado não confiável.';

-- Upsert chamado só pela edge function tailortalk-lead (service role).
-- p é montado e validado na função; aqui só se confia no formato.
--  * insert: etapa 'lead', mais recente primeiro na coluna (position negativa).
--  * update: campos mapeados com COALESCE (evento sem o campo não apaga dado);
--            raw_payload e last_trigger sempre do evento mais novo.
--  * evento mais antigo que last_event_at (reenvio fora de ordem) é ignorado:
--    nenhuma linha retorna.
CREATE OR REPLACE FUNCTION public.tailortalk_upsert_lead(p jsonb)
RETURNS TABLE (id uuid, inserted boolean)
LANGUAGE sql
SECURITY INVOKER
SET search_path = public
AS $$
  INSERT INTO public.tailortalk_leads AS t (
    tailortalk_id, stage, position,
    lead_name, lead_contact, lead_source, integration,
    lead_status, category, is_converted, escalated, flagged, tags,
    cargo_type, cargo_weight_volume, pickup_city, delivery_city,
    quote_intent, shipping_priority, special_requirements, chat_summary,
    last_trigger, last_escalation, raw_payload,
    tailortalk_created_at, last_event_at, event_count
  )
  VALUES (
    p->>'tailortalk_id',
    'lead',
    -floor(extract(epoch FROM now()))::integer,
    p->>'lead_name', p->>'lead_contact', p->>'lead_source', p->>'integration',
    p->>'lead_status', p->>'category',
    (p->>'is_converted')::boolean, (p->>'escalated')::boolean, (p->>'flagged')::boolean,
    CASE WHEN jsonb_typeof(p->'tags') = 'array'
         THEN ARRAY(SELECT jsonb_array_elements_text(p->'tags')) END,
    p->>'cargo_type', p->>'cargo_weight_volume', p->>'pickup_city', p->>'delivery_city',
    p->>'quote_intent', p->>'shipping_priority', p->>'special_requirements', p->>'chat_summary',
    p->>'last_trigger',
    CASE WHEN jsonb_typeof(p->'last_escalation') = 'object' THEN p->'last_escalation' END,
    p->'raw_payload',
    (p->>'tailortalk_created_at')::timestamptz,
    (p->>'last_event_at')::timestamptz,
    1
  )
  ON CONFLICT (tailortalk_id) DO UPDATE SET
    lead_name             = COALESCE(EXCLUDED.lead_name, t.lead_name),
    lead_contact          = COALESCE(EXCLUDED.lead_contact, t.lead_contact),
    lead_source           = COALESCE(EXCLUDED.lead_source, t.lead_source),
    integration           = COALESCE(EXCLUDED.integration, t.integration),
    lead_status           = COALESCE(EXCLUDED.lead_status, t.lead_status),
    category              = COALESCE(EXCLUDED.category, t.category),
    is_converted          = COALESCE(EXCLUDED.is_converted, t.is_converted),
    escalated             = COALESCE(EXCLUDED.escalated, t.escalated),
    flagged               = COALESCE(EXCLUDED.flagged, t.flagged),
    tags                  = COALESCE(EXCLUDED.tags, t.tags),
    cargo_type            = COALESCE(EXCLUDED.cargo_type, t.cargo_type),
    cargo_weight_volume   = COALESCE(EXCLUDED.cargo_weight_volume, t.cargo_weight_volume),
    pickup_city           = COALESCE(EXCLUDED.pickup_city, t.pickup_city),
    delivery_city         = COALESCE(EXCLUDED.delivery_city, t.delivery_city),
    quote_intent          = COALESCE(EXCLUDED.quote_intent, t.quote_intent),
    shipping_priority     = COALESCE(EXCLUDED.shipping_priority, t.shipping_priority),
    special_requirements  = COALESCE(EXCLUDED.special_requirements, t.special_requirements),
    chat_summary          = COALESCE(EXCLUDED.chat_summary, t.chat_summary),
    last_trigger          = EXCLUDED.last_trigger,
    last_escalation       = COALESCE(EXCLUDED.last_escalation, t.last_escalation),
    raw_payload           = EXCLUDED.raw_payload,
    tailortalk_created_at = COALESCE(t.tailortalk_created_at, EXCLUDED.tailortalk_created_at),
    last_event_at         = COALESCE(EXCLUDED.last_event_at, t.last_event_at),
    event_count           = t.event_count + 1
  WHERE t.last_event_at IS NULL
     OR EXCLUDED.last_event_at IS NULL
     OR EXCLUDED.last_event_at >= t.last_event_at
  RETURNING t.id, (t.xmax = 0) AS inserted;
$$;

REVOKE ALL ON FUNCTION public.tailortalk_upsert_lead(jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.tailortalk_upsert_lead(jsonb) TO service_role;

-- Menor privilégio (padrão AUTH-01): app lê e move cards; cria só o webhook.
REVOKE ALL PRIVILEGES ON TABLE public.tailortalk_leads FROM PUBLIC, anon, authenticated;
GRANT SELECT, UPDATE ON TABLE public.tailortalk_leads TO authenticated;
