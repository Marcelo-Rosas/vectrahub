/**
 * Recebe webhooks de lead do TailorTalk e cria o lead no pipeline "Lead Taylor"
 * (tabela tailortalk_leads), sempre na etapa `lead`.
 *
 * Idempotência: upsert por tailortalk_id com ignoreDuplicates. Reenvio do mesmo
 * lead não sobrescreve nada, então a etapa movida manualmente é preservada.
 *
 * Não cria cliente nem cotação. Isso acontece no Kanban, pelos formulários do app.
 *
 * Secrets: SUPABASE_URL e SUPABASE_SERVICE_ROLE_KEY são injetados automaticamente.
 *
 * Autenticação: o TailorTalk não envia assinatura. Endpoint é público
 * (verify_jwt = false). Escrita limitada a uma linha nova por lead.
 */
import { createClient } from 'npm:@supabase/supabase-js@2.45.4';

interface TailorTalkLeadData {
  id: string;
  lead_name?: string | null;
  lead_contact?: string | null;
  lead_source?: string | null;
  integration?: string | null;
  cargo_type?: string | null;
  cargo_weight_volume?: string | null;
  pickup_city?: string | null;
  delivery_city?: string | null;
  quote_intent?: string | null;
  shipping_priority?: string | null;
  special_requirements?: string | null;
  chat_summary?: string | null;
  [key: string]: unknown;
}

interface TailorTalkEvent {
  webhook_trigger?: string;
  event_type: string;
  event_version?: string;
  occurred_at?: string;
  data: TailorTalkLeadData;
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });

const str = (v: unknown) => (typeof v === 'string' ? v.trim() : '');
const nullable = (v: unknown) => str(v) || null;

function validate(body: unknown): { ok: true; event: TailorTalkEvent } | { ok: false; error: string } {
  if (!body || typeof body !== 'object') {
    return { ok: false, error: 'Body must be a JSON object' };
  }
  const e = body as Partial<TailorTalkEvent>;
  if (e.event_type !== 'lead') {
    return { ok: false, error: `Unsupported event_type: ${String(e.event_type)}` };
  }
  if (!e.data || typeof e.data !== 'object' || !str(e.data.id)) {
    return { ok: false, error: 'Missing data.id' };
  }
  return { ok: true, event: e as TailorTalkEvent };
}

Deno.serve(async (req) => {
  if (req.method !== 'POST') {
    return json({ error: 'Method not allowed' }, 405);
  }

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return json({ error: 'Invalid JSON' }, 400);
  }

  const result = validate(body);
  if (!result.ok) {
    console.warn('[tailortalk-lead] rejected:', result.error);
    return json({ error: result.error }, 400);
  }

  const { data: d } = result.event;
  const leadId = str(d.id);

  const supabase = createClient(
    Deno.env.get('SUPABASE_URL')!,
    Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!,
    { auth: { persistSession: false, autoRefreshToken: false } },
  );

  const row = {
    tailortalk_id: leadId,
    stage: 'lead',
    // Mais recente aparece primeiro na coluna (ordenação ascendente por position).
    position: -Math.floor(Date.now() / 1000),
    lead_name: nullable(d.lead_name),
    lead_contact: nullable(d.lead_contact),
    lead_source: nullable(d.lead_source),
    integration: nullable(d.integration),
    cargo_type: nullable(d.cargo_type),
    cargo_weight_volume: nullable(d.cargo_weight_volume),
    pickup_city: nullable(d.pickup_city),
    delivery_city: nullable(d.delivery_city),
    quote_intent: nullable(d.quote_intent),
    shipping_priority: nullable(d.shipping_priority),
    special_requirements: nullable(d.special_requirements),
    chat_summary: nullable(d.chat_summary),
  };

  const { data: inserted, error } = await supabase
    .from('tailortalk_leads')
    .upsert(row, { onConflict: 'tailortalk_id', ignoreDuplicates: true })
    .select('id');

  if (error) {
    console.error('[tailortalk-lead] upsert failed:', error.message);
    return json({ error: 'Insert failed' }, 500);
  }

  if (!inserted || inserted.length === 0) {
    console.log('[tailortalk-lead] duplicate ignored', { lead_id: leadId });
    return json({ received: true, duplicate: true }, 200);
  }

  console.log('[tailortalk-lead] lead created', { lead_id: leadId, id: inserted[0].id });
  return json({ received: true, id: inserted[0].id }, 200);
});
