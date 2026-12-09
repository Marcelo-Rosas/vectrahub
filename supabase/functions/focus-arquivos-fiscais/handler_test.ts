import { handleFiscalFiles } from './handler.ts';

const id = '11111111-2222-4333-8444-555555555555';
const endpoint = 'https://example.invalid/functions/v1/focus-arquivos-fiscais';

function expect(value: unknown, wanted: unknown) {
  if (value !== wanted)
    throw new Error('Esperava ' + JSON.stringify(wanted) + ', obtido ' + JSON.stringify(value));
}

Deno.test(
  'permissões da Edge de arquivos: autenticação real, perfil e RLS antes da Focus',
  async () => {
    const prev = new Map<string, string | undefined>();
    const env = {
      SUPABASE_URL: 'https://sb.invalid',
      SUPABASE_ANON_KEY: 'anon-fixture',
      FOCUS_NFE_TOKEN_PROD: 'token-fixture',
    };
    for (const [k, v] of Object.entries(env)) {
      prev.set(k, Deno.env.get(k));
      Deno.env.set(k, v);
    }
    const real = globalThis.fetch;
    let profile = false;
    let jwtValid = true;
    let calls: string[] = [];
    globalThis.fetch = async (resource, init) => {
      const options = init as { headers?: HeadersInit; body?: BodyInit } | undefined;
      const url = new URL(resource instanceof Request ? resource.url : resource.toString());
      const h = new Headers(
        options?.headers || (resource instanceof Request ? resource.headers : undefined)
      );
      calls.push(url.pathname);
      if (url.origin !== env.SUPABASE_URL)
        throw new Error('Não podia acessar outro host para esta resposta.');
      expect(h.get('Authorization'), 'Bearer token-login-teste');
      expect(h.get('apikey'), 'anon-fixture');
      if (url.pathname === '/auth/v1/user') {
        return jwtValid
          ? Response.json({ id, aud: 'authenticated' })
          : Response.json({ msg: 'invalid' }, { status: 401 });
      }
      if (url.pathname === '/rest/v1/rpc/has_profile') {
        expect(JSON.parse(String(options?.body)).allowed.join(','), 'admin,financeiro');
        return Response.json(profile);
      }
      expect(url.pathname, '/rest/v1/mdfe_emissions');
      expect(url.searchParams.get('ambiente'), 'eq.prod');
      expect(url.searchParams.get('id'), 'eq.' + id);
      expect(url.searchParams.get('status'), 'in.(authorized,cancelled,encerrado)');
      return Response.json([]);
    };
    try {
      const request = (body: unknown, auth = true) =>
        new Request(endpoint, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            ...(auth ? { Authorization: 'Bearer token-login-teste' } : {}),
          },
          body: JSON.stringify(body),
        });
      const input = { tipo: 'mdfe', modo: 'todos', id };
      expect((await handleFiscalFiles(request(input, false))).status, 401);
      expect(
        (await handleFiscalFiles(request({ ...input, url: 'https://example.invalid' }))).status,
        400
      );
      expect(calls.length, 0);
      jwtValid = false;
      expect((await handleFiscalFiles(request(input))).status, 401);
      expect(calls.join(','), '/auth/v1/user');
      jwtValid = true;
      calls = [];
      expect((await handleFiscalFiles(request(input))).status, 403);
      expect(calls.join(','), '/auth/v1/user,/rest/v1/rpc/has_profile');
      profile = true;
      calls = [];
      const deniedRow = await handleFiscalFiles(request(input));
      expect(deniedRow.status, 404);
      expect(deniedRow.headers.get('cache-control'), 'private, no-store');
      expect(calls.join(','), '/auth/v1/user,/rest/v1/rpc/has_profile,/rest/v1/mdfe_emissions');
    } finally {
      globalThis.fetch = real;
      for (const [k, v] of prev) {
        if (v === undefined) Deno.env.delete(k);
        else Deno.env.set(k, v);
      }
    }
  }
);
