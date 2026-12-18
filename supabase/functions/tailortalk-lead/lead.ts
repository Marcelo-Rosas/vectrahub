/**
 * Validação e mapeamento do webhook TailorTalk (sem I/O, testável com `deno test`).
 *
 * ORIGEM NÃO AUTENTICADA. O TailorTalk não assina o webhook nem permite header
 * customizado (só envia Content-Type, User-Agent, X-Webhook-Version e
 * X-Webhook-Timestamp). Defesa possível hoje: token opcional na query da URL
 * (`?token=`) + validação estrita. Tudo que vem do payload é dado não confiável:
 * só vira coluna de texto/booleano truncada, nunca dispara ação sensível.
 * Trocar por verificação de assinatura quando o TailorTalk oferecer.
 */

export const MAX_BODY_BYTES = 1024 * 1024;
/**
 * Acima de MAX_BODY_BYTES o corpo é lido e descartado até este teto, para o 413
 * chegar ao cliente (responder sem consumir o corpo derruba a conexão: HTTP 000).
 * Acima do teto o stream é cancelado (conexão pode cair; é abuso, não lead).
 */
export const MAX_DRAIN_BYTES = 16 * 1024 * 1024;

/** Triggers documentados em https://tailortalk.ai/guide/webhook/webhook */
export const KNOWN_TRIGGERS = new Set([
  'first_message',
  'on_warm',
  'on_hot',
  'on_converted',
  'on_escalated',
  'every_message',
  'custom',
]);

/** Eventos do botão "Test Webhook" / "Sample Payload": validados, não gravados. */
export const TEST_TRIGGERS = new Set(['sample_trigger', 'test']);

export interface LeadRow {
  tailortalk_id: string;
  lead_name: string | null;
  lead_contact: string | null;
  lead_source: string | null;
  integration: string | null;
  lead_status: string | null;
  category: string | null;
  is_converted: boolean | null;
  escalated: boolean | null;
  flagged: boolean | null;
  tags: string[] | null;
  cargo_type: string | null;
  cargo_weight_volume: string | null;
  pickup_city: string | null;
  delivery_city: string | null;
  quote_intent: string | null;
  shipping_priority: string | null;
  special_requirements: string | null;
  chat_summary: string | null;
  last_trigger: string;
  last_escalation: { escalation_id: string | null; name: string | null; summary: string | null } | null;
  raw_payload: Record<string, unknown>;
  tailortalk_created_at: string | null;
  last_event_at: string | null;
}

export type ParseResult =
  | { ok: true; test: true; leadId: string; trigger: string }
  | { ok: true; test: false; row: LeadRow }
  | { ok: false; status: 400; error: string };

// deno-lint-ignore no-control-regex
const CONTROL_CHARS = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g;

/** String aparada, sem caracteres de controle, truncada; vazio vira null. */
export function text(v: unknown, max: number): string | null {
  if (typeof v !== 'string') return null;
  const s = v.replace(CONTROL_CHARS, '').trim();
  return s ? s.slice(0, max) : null;
}

function bool(v: unknown): boolean | null {
  return typeof v === 'boolean' ? v : null;
}

/** ISO 8601 válido → ISO UTC; qualquer outra coisa → null. */
export function isoDate(v: unknown): string | null {
  if (typeof v !== 'string' && typeof v !== 'number') return null;
  const ms = typeof v === 'number' ? v : Date.parse(v);
  if (!Number.isFinite(ms)) return null;
  const d = new Date(ms);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

function tags(v: unknown): string[] | null {
  if (!Array.isArray(v)) return null;
  const out: string[] = [];
  for (const t of v) {
    const s = text(t, 100);
    if (s) out.push(s);
    if (out.length >= 50) break;
  }
  return out;
}

const isObject = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === 'object' && !Array.isArray(v);

/** Postgres jsonb rejeita \u0000 em string ou chave: remove recursivamente. */
export function stripNul(v: unknown): unknown {
  if (typeof v === 'string') return v.replaceAll('\u0000', '');
  if (Array.isArray(v)) return v.map(stripNul);
  if (isObject(v)) {
    const out: Record<string, unknown> = {};
    for (const [k, val] of Object.entries(v)) out[k.replaceAll('\u0000', '')] = stripNul(val);
    return out;
  }
  return v;
}

/**
 * @param body JSON já parseado.
 * @param headerTimestamp X-Webhook-Timestamp (epoch s), fallback de last_event_at.
 */
export function parseEvent(body: unknown, headerTimestamp?: string | null): ParseResult {
  if (!isObject(body)) return { ok: false, status: 400, error: 'Body must be a JSON object' };
  if (body.event_type !== 'lead') {
    return { ok: false, status: 400, error: 'Unsupported event_type' };
  }
  const d = body.data;
  if (!isObject(d)) return { ok: false, status: 400, error: 'Missing data' };

  const leadId = text(d.id, 129);
  if (!leadId) return { ok: false, status: 400, error: 'Missing data.id' };
  if (leadId.length > 128) return { ok: false, status: 400, error: 'Invalid data.id' };

  const rawTrigger = text(body.webhook_trigger, 64)?.toLowerCase() ?? null;
  if (rawTrigger && TEST_TRIGGERS.has(rawTrigger)) {
    return { ok: true, test: true, leadId, trigger: rawTrigger };
  }
  // Trigger desconhecido não é rejeitado (400 não tem retry e perderia o lead);
  // só não é confiado como valor de coluna.
  const trigger = rawTrigger && KNOWN_TRIGGERS.has(rawTrigger) ? rawTrigger : 'unknown';

  const esc = isObject(body.escalation)
    ? {
        escalation_id: text(body.escalation.escalation_id, 128),
        name: text(body.escalation.name, 200),
        summary: text(body.escalation.summary, 4000),
      }
    : null;

  const headerTs = headerTimestamp && /^\d{9,11}$/.test(headerTimestamp)
    ? isoDate(Number(headerTimestamp) * 1000)
    : null;

  return {
    ok: true,
    test: false,
    row: {
      tailortalk_id: leadId,
      lead_name: text(d.lead_name, 200),
      lead_contact: text(d.lead_contact, 100),
      lead_source: text(d.lead_source, 100),
      integration: text(d.integration, 100),
      lead_status: text(d.lead_status, 50),
      category: text(d.category, 200),
      is_converted: bool(d.is_converted),
      escalated: bool(d.escalated),
      flagged: bool(d.flagged),
      tags: tags(d.tags),
      cargo_type: text(d.cargo_type, 500),
      cargo_weight_volume: text(d.cargo_weight_volume, 500),
      pickup_city: text(d.pickup_city, 200),
      delivery_city: text(d.delivery_city, 200),
      quote_intent: text(d.quote_intent, 500),
      shipping_priority: text(d.shipping_priority, 200),
      special_requirements: text(d.special_requirements, 2000),
      chat_summary: text(d.chat_summary, 8000),
      last_trigger: trigger,
      last_escalation: esc,
      raw_payload: stripNul(body) as Record<string, unknown>,
      tailortalk_created_at: isoDate(d.created_at),
      last_event_at: isoDate(body.occurred_at) ?? headerTs,
    },
  };
}

/**
 * Lê o corpo com teto de bytes, sem confiar no Content-Length. null = excedeu.
 * Se exceder, continua lendo e descartando (sem guardar) até `drainBytes`.
 */
export async function readBodyLimited(
  req: Request,
  maxBytes = MAX_BODY_BYTES,
  drainBytes = MAX_DRAIN_BYTES,
): Promise<string | null> {
  if (!req.body) return '';
  const reader = req.body.getReader();

  const declared = Number(req.headers.get('content-length'));
  let over = Number.isFinite(declared) && declared > maxBytes;
  if (over && declared > drainBytes) {
    await reader.cancel();
    return null;
  }

  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) over = true;
    if (over) {
      chunks.length = 0;
      if (total > drainBytes) {
        await reader.cancel();
        return null;
      }
      continue;
    }
    chunks.push(value);
  }
  if (over) return null;

  const buf = new Uint8Array(total);
  let off = 0;
  for (const c of chunks) {
    buf.set(c, off);
    off += c.byteLength;
  }
  return new TextDecoder().decode(buf);
}

/** Comparação em tempo constante (via SHA-256, não vaza tamanho). */
export async function tokenMatches(given: string | null, expected: string): Promise<boolean> {
  if (!given) return false;
  const enc = new TextEncoder();
  const [a, b] = await Promise.all([
    crypto.subtle.digest('SHA-256', enc.encode(given)),
    crypto.subtle.digest('SHA-256', enc.encode(expected)),
  ]);
  const x = new Uint8Array(a);
  const y = new Uint8Array(b);
  let diff = 0;
  for (let i = 0; i < x.length; i++) diff |= x[i] ^ y[i];
  return diff === 0;
}
