import { createClient } from 'npm:@supabase/supabase-js@2.90.1';
import { getCorsHeaders } from '../_shared/cors.ts';
import { carregarArquivos, chaveFiscal, readBounded } from './arquivos.ts';

export async function handleFiscalFiles(req: Request) {
  const cors = getCorsHeaders(req);
  const json = (body: unknown, status = 200) =>
    Response.json(body, {
      status,
      headers: {
        ...cors,
        'Cache-Control': 'private, no-store',
        'X-Content-Type-Options': 'nosniff',
      },
    });
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
  if (req.method !== 'POST') return json({ error: 'metodo' }, 405);
  const jwt = req.headers.get('Authorization');
  if (!jwt?.startsWith('Bearer ')) return json({ error: 'nao_autenticado' }, 401);
  let input;
  try {
    input = JSON.parse(
      new TextDecoder().decode(
        await readBounded(new Response(req.body, { headers: req.headers }), 2048)
      )
    );
  } catch {
    return json({ error: 'entrada_invalida' }, 400);
  }
  if (
    !input ||
    typeof input !== 'object' ||
    Array.isArray(input) ||
    Object.keys(input).some((k) => !['tipo', 'modo', 'id'].includes(k)) ||
    !['cte', 'mdfe'].includes(input.tipo) ||
    !['autorizacao', 'todos'].includes(input.modo) ||
    typeof input.id !== 'string' ||
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(input.id)
  )
    return json({ error: 'entrada_invalida' }, 400);
  const url = Deno.env.get('SUPABASE_URL');
  const key = Deno.env.get('SUPABASE_ANON_KEY');
  if (!url || !key) return json({ error: 'indisponivel' }, 503);
  try {
    const deadline = AbortSignal.any([AbortSignal.timeout(26_000), req.signal]);
    const user = createClient(url, key, {
      global: {
        headers: { Authorization: jwt },
        fetch: (resource, init) => fetch(resource, { ...init, signal: deadline }),
      },
      auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    });
    const { data, error } = await user.auth.getUser(jwt.slice(7));
    if (error || !data.user) return json({ error: 'nao_autenticado' }, 401);
    const role = await user.rpc('has_profile', { allowed: ['admin', 'financeiro'] });
    if (role.error || role.data !== true) return json({ error: 'sem_permissao' }, 403);
    const { tipo, modo } = input;
    const query = await user
      .from(tipo === 'cte' ? 'cte_emissions' : 'mdfe_emissions')
      .select('ref,status,' + (tipo === 'cte' ? 'chave_cte' : 'chave_mdfe') + ',response_received')
      .eq('id', input.id)
      .eq('ambiente', 'prod')
      .in(
        'status',
        tipo === 'cte' ? ['authorized', 'cancelled'] : ['authorized', 'cancelled', 'encerrado']
      )
      .maybeSingle();
    if (query.error) return json({ error: 'indisponivel' }, 503);
    if (!query.data) return json({ error: 'nao_encontrado' }, 404);
    const row = query.data as unknown as Record<string, unknown>;
    const fiscalKey = chaveFiscal(row[tipo === 'cte' ? 'chave_cte' : 'chave_mdfe'], tipo);
    if (!fiscalKey || typeof row.ref !== 'string' || !/^[a-z0-9_-]{1,120}$/i.test(row.ref))
      return json({ error: 'identidade_nao_confirmada' }, 422);
    return json(
      await carregarArquivos({
        tipo,
        modo,
        ref: row.ref,
        chave: fiscalKey,
        status: String(row.status),
        historico: row.response_received,
        token: Deno.env.get('FOCUS_NFE_TOKEN_PROD'),
        signal: deadline,
      })
    );
  } catch {
    return json({ error: 'indisponivel' }, 503);
  }
}
