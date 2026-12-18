// deno test --allow-env supabase/functions/tailortalk-lead/handler_test.ts
// Só caminhos que respondem antes do banco (sem rede, sem service role).
import { assertEquals } from 'jsr:@std/assert@1';
import { handler } from './handler.ts';
import { MAX_BODY_BYTES } from './lead.ts';

const post = (body: BodyInit, query = '') =>
  new Request(`http://x/tailortalk-lead${query}`, { method: 'POST', body, headers: { 'content-type': 'application/json' } });

Deno.test('corpo acima de 1 MB → 413 com corpo JSON', async () => {
  Deno.env.delete('TAILORTALK_WEBHOOK_TOKEN');
  const big = JSON.stringify({ event_type: 'lead', data: { id: 'x', pad: 'x'.repeat(MAX_BODY_BYTES) } });
  const res = await handler(post(big));
  assertEquals(res.status, 413);
  assertEquals(await res.json(), { error: 'Payload too large' });
});

Deno.test('corpo de 1 MB exato passa do limite de tamanho (cai na validação)', async () => {
  Deno.env.delete('TAILORTALK_WEBHOOK_TOKEN');
  const res = await handler(post('x'.repeat(MAX_BODY_BYTES)));
  assertEquals(res.status, 400); // JSON inválido, não 413
  await res.body?.cancel();
});

Deno.test('token configurado: sem token → 401, token certo com corpo grande → 413', async () => {
  Deno.env.set('TAILORTALK_WEBHOOK_TOKEN', 'segredo-de-teste');
  try {
    const r1 = await handler(post('{}'));
    assertEquals(r1.status, 401);
    await r1.body?.cancel();
    const r2 = await handler(post('x'.repeat(MAX_BODY_BYTES + 1), '?token=segredo-de-teste'));
    assertEquals(r2.status, 413);
    await r2.body?.cancel();
  } finally {
    Deno.env.delete('TAILORTALK_WEBHOOK_TOKEN');
  }
});

Deno.test('sample_trigger continua 200 sem gravar', async () => {
  Deno.env.delete('TAILORTALK_WEBHOOK_TOKEN');
  const res = await handler(post(JSON.stringify({ webhook_trigger: 'sample_trigger', event_type: 'lead', data: { id: 'a' } })));
  assertEquals(res.status, 200);
  assertEquals(await res.json(), { received: true, test: true });
});
