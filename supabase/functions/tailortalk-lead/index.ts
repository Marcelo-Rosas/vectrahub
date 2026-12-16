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
 *  - corpo ≤ 1 MB (acima: corpo descartado e 413), validação estrita e campos truncados (ver lead.ts).
 *
 * Respostas: 200 ok/duplicado/teste; 400 payload inválido e 413 grande (TailorTalk
 * não refaz); 401 token; 500 falha de gravação (TailorTalk refaz; upsert é seguro).
 *
 * Secrets: SUPABASE_URL e SUPABASE_SERVICE_ROLE_KEY (automáticos);
 * TAILORTALK_WEBHOOK_TOKEN (opcional).
 */
import { handler } from './handler.ts';

Deno.serve(handler);
