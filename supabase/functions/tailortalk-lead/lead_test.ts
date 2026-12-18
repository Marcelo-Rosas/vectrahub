// deno test supabase/functions/tailortalk-lead/lead_test.ts
import { assert, assertEquals } from 'jsr:@std/assert@1';
import { MAX_BODY_BYTES, MAX_DRAIN_BYTES, parseEvent, readBodyLimited, text, tokenMatches } from './lead.ts';

// Formato do envelope do guia TailorTalk; dados fictícios.
const sample = () => ({
  webhook_trigger: 'first_message',
  event_type: 'lead',
  event_version: 'v1',
  occurred_at: '2026-12-16T10:15:00-03:00',
  data: {
    id: 'lead_abc123',
    lead_name: '  Fulano de Tal  ',
    lead_contact: '5547900000000',
    lead_status: 'warm',
    category: 'Frete lotação',
    integration: 'whatsapp',
    lead_source: 'whatsapp',
    is_converted: false,
    escalated: false,
    flagged: false,
    tags: ['frete', '', 42, 'SC'],
    chat_history: [{ role: 'user', content: 'Quero cotar um frete' }],
    metadata: [],
    created_at: '2026-12-16T13:14:00Z',
    pickup_city: 'Itajaí',
  },
});

Deno.test('payload de exemplo vira linha mapeada', () => {
  const r = parseEvent(sample());
  assert(r.ok && !r.test);
  const row = r.row;
  assertEquals(row.tailortalk_id, 'lead_abc123');
  assertEquals(row.lead_name, 'Fulano de Tal');
  assertEquals(row.lead_status, 'warm');
  assertEquals(row.category, 'Frete lotação');
  assertEquals(row.integration, 'whatsapp');
  assertEquals(row.is_converted, false);
  assertEquals(row.tags, ['frete', 'SC']);
  assertEquals(row.last_trigger, 'first_message');
  assertEquals(row.last_event_at, '2026-12-16T13:15:00.000Z');
  assertEquals(row.tailortalk_created_at, '2026-12-16T13:14:00.000Z');
  assertEquals(row.pickup_city, 'Itajaí');
  assertEquals(row.last_escalation, null);
  // payload bruto guardado inteiro, inclusive chat_history
  assertEquals((row.raw_payload.data as Record<string, unknown>).chat_history, sample().data.chat_history);
});

Deno.test('sample_trigger / test são aceitos e não gravados', () => {
  for (const trig of ['sample_trigger', 'test', 'SAMPLE_TRIGGER']) {
    const r = parseEvent({ ...sample(), webhook_trigger: trig });
    assert(r.ok && r.test, trig);
  }
});

Deno.test('sem data.id → 400', () => {
  const b = sample() as Record<string, unknown>;
  for (const id of [undefined, '', '   ', 123, null]) {
    const r = parseEvent({ ...b, data: { ...sample().data, id } });
    assert(!r.ok);
    assertEquals(r.status, 400);
    assertEquals(r.error, 'Missing data.id');
  }
  const noData = parseEvent({ event_type: 'lead' });
  assert(!noData.ok && noData.status === 400);
});

Deno.test('formato inválido → 400', () => {
  for (const body of [null, [], 'x', { ...sample(), event_type: 'order' }]) {
    const r = parseEvent(body);
    assert(!r.ok && r.status === 400);
  }
  const longId = parseEvent({ ...sample(), data: { ...sample().data, id: 'x'.repeat(200) } });
  assert(!longId.ok && longId.error === 'Invalid data.id');
});

Deno.test('reenvio do mesmo evento gera a mesma linha (chave de upsert estável)', () => {
  const a = parseEvent(sample());
  const b = parseEvent(sample());
  assert(a.ok && !a.test && b.ok && !b.test);
  assertEquals(a.row, b.row);
});

Deno.test('chaves extras: só no raw_payload, nunca em coluna', () => {
  const body = {
    ...sample(),
    stage: 'cadastro',
    escalation: { escalation_id: 'esc1', name: 'Pediu humano', summary: 'Cliente quer falar com vendedor', extra: 1 },
    data: { ...sample().data, stage: 'cadastro', client_id: 'x', quote_id: 'y', is_converted: 'yes', custom_attr: 'z' },
  };
  const r = parseEvent({ ...body, webhook_trigger: 'on_escalated' });
  assert(r.ok && !r.test);
  const row = r.row as unknown as Record<string, unknown>;
  assertEquals('stage' in row, false);
  assertEquals('client_id' in row, false);
  assertEquals('quote_id' in row, false);
  assertEquals(row.is_converted, null); // tipo errado não vira true
  assertEquals(row.last_trigger, 'on_escalated');
  assertEquals(row.last_escalation, { escalation_id: 'esc1', name: 'Pediu humano', summary: 'Cliente quer falar com vendedor' });
  assertEquals(((row.raw_payload as Record<string, unknown>).data as Record<string, unknown>).custom_attr, 'z');
});

Deno.test('trigger desconhecido é aceito como unknown', () => {
  const r = parseEvent({ ...sample(), webhook_trigger: 'drop table' });
  assert(r.ok && !r.test && r.row.last_trigger === 'unknown');
});

Deno.test('occurred_at inválido cai no X-Webhook-Timestamp', () => {
  const r = parseEvent({ ...sample(), occurred_at: 'ontem' }, '1781615700');
  assert(r.ok && !r.test);
  assertEquals(r.row.last_event_at, new Date(1781615700 * 1000).toISOString());
  const none = parseEvent({ ...sample(), occurred_at: 'ontem' }, 'abc');
  assert(none.ok && !none.test && none.row.last_event_at === null);
});

Deno.test('texto: controle e NUL removidos, truncado; NUL removido do raw_payload', () => {
  assertEquals(text('a\u0000b\u0007c', 10), 'abc');
  assertEquals(text('x'.repeat(500), 200)?.length, 200);
  const r = parseEvent({ ...sample(), data: { ...sample().data, lead_name: 'A\u0000B', ['k\u0000']: 'v\u0000' } });
  assert(r.ok && !r.test);
  assertEquals(r.row.lead_name, 'AB');
  assertEquals(JSON.stringify(r.row.raw_payload).includes('\\u0000'), false);
});

Deno.test('corpo acima do limite → null', async () => {
  const ok = new Request('http://x', { method: 'POST', body: '{"a":1}' });
  assertEquals(await readBodyLimited(ok), '{"a":1}');

  const big = new Request('http://x', { method: 'POST', body: 'x'.repeat(MAX_BODY_BYTES + 1) });
  assertEquals(await readBodyLimited(big), null);

  // Content-Length mentindo pra baixo: stream é cortado mesmo assim
  const stream = new ReadableStream<Uint8Array>({
    start(c) {
      c.enqueue(new Uint8Array(MAX_BODY_BYTES));
      c.enqueue(new Uint8Array(10));
      c.close();
    },
  });
  const chunked = new Request('http://x', { method: 'POST', body: stream, headers: { 'content-length': '5' } });
  assertEquals(await readBodyLimited(chunked), null);
});

Deno.test('corpo acima do limite é drenado até o fim (para o 413 chegar)', async () => {
  let pulled = 0;
  let cancelled = false;
  const mk = (chunks: number, size: number) =>
    new ReadableStream<Uint8Array>({
      pull(c) {
        if (pulled >= chunks) return c.close();
        pulled++;
        c.enqueue(new Uint8Array(size));
      },
      cancel() {
        cancelled = true;
      },
    });

  // 3 MB declarado: lê tudo, descarta, devolve null sem cancelar
  const req = new Request('http://x', { method: 'POST', body: mk(3, 1024 * 1024) });
  assertEquals(await readBodyLimited(req), null);
  assertEquals(pulled, 3);
  assert(!cancelled);

  // acima do teto de descarte: cancela o stream
  pulled = 0;
  const huge = new Request('http://x', { method: 'POST', body: mk(100, 1024 * 1024) });
  assertEquals(await readBodyLimited(huge, MAX_BODY_BYTES, MAX_DRAIN_BYTES), null);
  assert(cancelled);
  assert(pulled < 100);
});

Deno.test('token: igual passa, diferente/ausente falha', async () => {
  assertEquals(await tokenMatches('s3cr3t', 's3cr3t'), true);
  assertEquals(await tokenMatches('s3cr3T', 's3cr3t'), false);
  assertEquals(await tokenMatches('', 's3cr3t'), false);
  assertEquals(await tokenMatches(null, 's3cr3t'), false);
});
