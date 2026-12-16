/**
 * Recebe webhooks de lead do TailorTalk e grava no pipeline "Lead Taylor"
 * (tabela tailortalk_leads) via RPC tailortalk_upsert_lead.
 *
 * Idempotência: upsert por tailortalk_id. Reenvio do mesmo evento não duplica.
 * Cada evento atualiza dados do lead e raw_payload; stage/position/client_id/
 * quote_id (do Kanban) nunca são tocados. Evento mais antigo que o último já
 * gravado é ignorado (stale).
 *
 * Não cria cliente, não cria cotação, não manda mensagem. Isso acontece no Kanban.
 *
 * AUTENTICAÇÃO: origem NÃO autenticada (verify_jwt = false). O TailorTalk não
 * assina o webhook nem aceita header customizado. Mitigação:
 *  - secret TAILORTALK_WEBHOOK_TOKEN definido → exige `?token=` igual na URL (401 se não);
 *  - secret ausente → aceita e loga aviso (modo transição até trocar a URL no painel);
 *  - corpo ≤ 256 KB, validação estrita e campos truncados (ver lead.ts).
 *
 * Respostas: 200 ok/duplicado/teste; 400 payload inválido e 413 grande (TailorTalk
 * não refaz); 401 token; 500 falha de gravação (TailorTalk refaz; upsert é seguro).
 *
 * Secrets: SUPABASE_URL e SUPABASE_SERVICE_ROLE_KEY (automáticos);
 * TAILORTALK_WEBHOOK_TOKEN (opcional).
 */
import { createClient } from 'npm:@supabase/supabase-js@2.45.4';
import { parseEvent, readBodyLimited, tokenMatches } from './lead.ts';

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });

Deno.serve(async (req) => {
  if (req.method !== 'POST') {
    return json({ error: 'Method not allowed' }, 405);
  }

  const expectedToken = Deno.env.get('TAILORTALK_WEBHOOK_TOKEN');
  if (expectedToken) {
    const given = new URL(req.url).searchParams.get('token');
    if (!(await tokenMatches(given, expectedToken))) {
      console.warn('[tailortalk-lead] rejected: bad or missing token');
      return json({ error: 'Unauthorized' }, 401);
    }
  } else {
    console.warn('[tailortalk-lead] TAILORTALK_WEBHOOK_TOKEN not set: accepting unauthenticated request');
  }

  const raw = await readBodyLimited(req);
  if (raw === null) {
    console.warn('[tailortalk-lead] rejected: body too large');
    return json({ error: 'Payload too large' }, 413);
  }

  let body: unknown;
  try {
    body = JSON.parse(raw);
  } catch {
    return json({ error: 'Invalid JSON' }, 400);
  }

  const result = parseEvent(body, req.headers.get('x-webhook-timestamp'));
  if (!result.ok) {
    console.warn('[tailortalk-lead] rejected:', result.error);
    return json({ error: result.error }, result.status);
  }

  if (result.test) {
    console.log('[tailortalk-lead] test event, not persisted', { lead_id: result.leadId, trigger: result.trigger });
    return json({ received: true, test: true }, 200);
  }

  const { row } = result;
  const supabase = createClient(
    Deno.env.get('SUPABASE_URL')!,
    Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!,
    { auth: { persistSession: false, autoRefreshToken: false } },
  );

  const { data, error } = await supabase.rpc('tailortalk_upsert_lead', { p: row });

  if (error) {
    // Detalhe só no log; resposta genérica. 500 faz o TailorTalk reenviar.
    console.error('[tailortalk-lead] upsert failed:', error.code, error.message, { lead_id: row.tailortalk_id });
    return json({ error: 'Internal error' }, 500);
  }

  const rec = Array.isArray(data) ? data[0] : null;
  if (!rec) {
    console.log('[tailortalk-lead] stale event ignored', { lead_id: row.tailortalk_id, trigger: row.last_trigger });
    return json({ received: true, stale: true }, 200);
  }

  console.log('[tailortalk-lead]', rec.inserted ? 'lead created' : 'lead updated', {
    lead_id: row.tailortalk_id,
    id: rec.id,
    trigger: row.last_trigger,
  });
  return json({ received: true, id: rec.id, created: rec.inserted }, 200);
});
