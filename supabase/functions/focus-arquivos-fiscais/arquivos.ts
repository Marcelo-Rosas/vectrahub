export type Tipo = 'cte' | 'mdfe';
export type Modo = 'autorizacao' | 'todos';
export type Anexo = { categoria: string; extensao: 'xml' | 'pdf'; base64: string };
export type Pacote = { arquivos: Anexo[]; pendencias: string[]; consulta_completa: boolean };
type Objeto = Record<string, unknown>;
const BASE = 'https://api.focusnfe.com.br';
const FOCUS_HOSTS = new Set([
  'api.focusnfe.com.br',
  'focusnfe.s3.sa-east-1.amazonaws.com',
  'focusnfe.s3-sa-east-1.amazonaws.com',
]);
const MAX_FILE = 5 * 1024 * 1024;
const MAX_TOTAL = 12 * 1024 * 1024;
const MAX_FILES = 40;
const fields = /^caminho_(?:xml|pdf|dacte|damdfe)(?:_[a-z0-9]+)*$/;
const groups =
  /^(?:eventos(?:_.*)?|cartas_(?:de_)?correcao|carta_(?:de_)?correcao|cancelamento|encerramento|inclus(?:ao|oes)_(?:condutor|dfe))$/;

export function chaveFiscal(value: unknown, tipo: Tipo): string | null {
  if (typeof value !== 'string') return null;
  const key = value.replace(/^(?:CTe|MDFe)/i, '');
  return /^\d{44}$/.test(key) && key.slice(20, 22) === (tipo === 'cte' ? '57' : '58') ? key : null;
}

export function urlArquivo(raw: unknown, key: string): URL | null {
  if (typeof raw !== 'string' || raw.length > 2048 || /[\\\u0000-\u0020]/.test(raw)) return null;
  try {
    if (!raw.startsWith('https://') && !raw.startsWith('/arquivos/')) return null;
    const url = new URL(raw, BASE);
    if (
      !FOCUS_HOSTS.has(url.hostname) ||
      url.protocol !== 'https:' ||
      url.port ||
      url.username ||
      url.password ||
      url.hash ||
      url.search
    )
      return null;
    const m = url.pathname.match(
      /^\/arquivos\/(\d{14})(?:_\d+)?\/\d{6}\/(?:[A-Za-z0-9_-]+\/)*([A-Za-z0-9_.-]+\.(?:xml|pdf))$/i
    );
    if (
      !m ||
      m[1] !== key.slice(6, 20) ||
      !m[2].includes(key) ||
      url.pathname.includes('..') ||
      raw.includes('%')
    )
      return null;
    return url;
  } catch {
    return null;
  }
}

export async function readBounded(
  response: Response,
  cap: number
): Promise<Uint8Array<ArrayBuffer>> {
  const size = response.headers.get('content-length');
  if (size && Number(size) > cap) {
    await response.body?.cancel();
    throw new Error('limite');
  }
  const reader = response.body?.getReader();
  if (!reader) throw new Error('vazio');
  let total = 0;
  const parts: Uint8Array[] = [];
  try {
    while (true) {
      const part = await reader.read();
      if (part.done) break;
      total += part.value.byteLength;
      if (total > cap) {
        await reader.cancel();
        throw new Error('limite');
      }
      parts.push(part.value);
    }
  } finally {
    reader.releaseLock();
  }
  if (!total) throw new Error('vazio');
  const out = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.byteLength;
  }
  return out;
}

function object(value: unknown): Objeto | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Objeto) : null;
}

function collect(raw: unknown, key: string) {
  const urls = new Map<string, { field: string; url: URL }>();
  let visited = 0;
  let truncated = false;
  function visit(node: unknown, group = '', depth = 0) {
    if (++visited > 400 || depth > 6) {
      truncated = true;
      return;
    }
    if (Array.isArray(node)) {
      for (const child of node) {
        if (visited >= 400) {
          truncated = true;
          break;
        }
        visit(child, group, depth + 1);
      }
      return;
    }
    const obj = object(node);
    if (!obj) return;
    for (const [field, value] of Object.entries(obj)) {
      if (fields.test(field)) {
        if (value == null || value === '') continue;
        const url = urlArquivo(value, key);
        if (!url) {
          truncated = true;
          continue;
        }
        const label = (group || field).slice(0, 80);
        if (!urls.has(url.href)) {
          if (urls.size >= MAX_FILES) {
            truncated = true;
            continue;
          }
          urls.set(url.href, { field: label, url });
        }
      } else if (groups.test(field)) visit(value, field, depth + 1);
    }
  }
  visit(raw);
  return { urls: [...urls.values()], truncated };
}

export function classificarArquivo(
  bytes: Uint8Array,
  url: URL,
  tipo: Tipo,
  key: string,
  field: string
): { categoria: string; extensao: 'xml' | 'pdf' } | null {
  if (url.pathname.endsWith('.pdf')) {
    return new TextDecoder().decode(bytes.subarray(0, 5)) === '%PDF-'
      ? {
          categoria: field.includes('dacte')
            ? 'dacte'
            : field.includes('damdfe')
              ? 'damdfe'
              : 'pdf',
          extensao: 'pdf',
        }
      : null;
  }
  const text = new TextDecoder().decode(bytes);
  if (/<!DOCTYPE|<!ENTITY/i.test(text)) return null;
  const xml = text
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/(<\/?)[\w.-]+:/g, '$1')
    .trim();
  const tag = tipo === 'cte' ? 'CTe' : 'MDFe';
  const root = xml.replace(/^<\?xml[^?]*\?>\s*/i, '').match(/^<([\w]+)\b/)?.[1];
  const matchesKey = new RegExp('<ch' + tag + '>\\s*' + key + '\\s*</ch' + tag + '>').test(xml);
  const prot =
    xml.match(new RegExp('<prot' + tag + '\\b[^>]*>[\\s\\S]*?</prot' + tag + '>'))?.[0] ?? '';
  if (
    root === (tipo === 'cte' ? 'cteProc' : 'mdfeProc') &&
    matchesKey &&
    new RegExp('Id=["\']' + tag + key + '["\']').test(xml) &&
    /<cStat>\s*100\s*<\/cStat>/.test(prot) &&
    /<nProt>\d{15}<\/nProt>/.test(prot)
  )
    return { categoria: 'autorizacao', extensao: 'xml' };
  if (
    !matchesKey ||
    !new RegExp('^(?:procEvento|evento|retEvento)' + tag + '$', 'i').test(root ?? '')
  )
    return null;
  const code = xml.match(/<tpEvento>\s*(\d{6})\s*<\/tpEvento>/)?.[1];
  if (!code) return null;
  const known: Record<string, string> = {
    '110110': 'carta_correcao',
    '110111': 'cancelamento',
    '110112': 'encerramento',
    '110190': 'insucesso_entrega',
    '110191': 'cancelamento_insucesso_entrega',
  };
  return { categoria: known[code] ?? 'evento_' + code, extensao: 'xml' };
}

function base64(bytes: Uint8Array) {
  let output = '';
  for (let i = 0; i < bytes.length; i += 24576)
    output += btoa(String.fromCharCode(...bytes.subarray(i, i + 24576)));
  return output;
}

async function readFile(
  url: URL,
  key: string,
  token: string | null,
  http: typeof fetch,
  signal: AbortSignal,
  cap: number
) {
  for (let i = 0; i < 2; i++) {
    const headers = url.origin === BASE && token ? { Authorization: token } : undefined;
    const response = await http(url, { method: 'GET', headers, redirect: 'manual', signal });
    if (response.status >= 300 && response.status < 400 && i === 0) {
      await response.body?.cancel();
      const dest = urlArquivo(response.headers.get('location'), key);
      if (!dest) throw new Error('redirect recusado');
      url = dest;
      continue;
    }
    if (!response.ok) {
      await response.body?.cancel();
      throw new Error('indisponível');
    }
    return readBounded(response, cap);
  }
  throw new Error('redirect recusado');
}

export async function carregarArquivos(params: {
  tipo: Tipo;
  modo: Modo;
  ref: string;
  chave: string;
  status: string;
  historico: unknown;
  token: string | undefined;
  http?: typeof fetch;
  signal?: AbortSignal;
}): Promise<Pacote> {
  const { tipo, modo, ref, chave, status, token, historico, http = fetch } = params;
  const signal = AbortSignal.any([
    AbortSignal.timeout(24_000),
    ...(params.signal ? [params.signal] : []),
  ]);
  const auth = token ? 'Basic ' + btoa(token + ':') : null;
  const pendencias: string[] = [];
  let resposta: Objeto | null = null;
  if (auth) {
    try {
      const consulta = new URL('/v2/' + tipo + '/' + encodeURIComponent(ref), BASE);
      // A Focus documenta "completa" para CT-e, não para MDF-e.
      if (tipo === 'cte') consulta.searchParams.set('completa', '1');
      const res = await http(consulta, {
        method: 'GET',
        headers: { Authorization: auth, Accept: 'application/json' },
        redirect: 'error',
        signal,
      });
      if (res.ok) {
        const obj = object(
          JSON.parse(new TextDecoder().decode(await readBounded(res, 2 * 1024 * 1024)))
        );
        if (
          obj &&
          obj.status &&
          ['autorizado', 'cancelado', 'encerrado'].includes(String(obj.status)) &&
          (obj.ref == null || obj.ref === ref) &&
          chaveFiscal(obj.chave, tipo) === chave
        )
          resposta = obj;
      } else await res.body?.cancel();
    } catch {
      /* Sem fingir cobertura integral quando a consulta não foi concluída. */
    }
  }
  const fresh = collect(resposta, chave);
  const old = collect(historico, chave);
  if (modo === 'todos' && !resposta) pendencias.push('consulta_focus_indisponivel');
  if (modo === 'todos' && (fresh.truncated || old.truncated))
    pendencias.push('anexos_nao_conferidos');
  const files: Anexo[] = [];
  const tried = new Set<string>();
  const hashes = new Set<string>();
  let total = 0;
  for (const { url, field } of [...fresh.urls, ...old.urls]) {
    if (modo === 'autorizacao' && (field !== 'caminho_xml' || !url.pathname.endsWith('.xml')))
      continue;
    if (tried.has(url.href)) continue;
    if (tried.size >= MAX_FILES || total >= MAX_TOTAL || signal.aborted) {
      if (modo === 'todos') pendencias.push('limite_anexos');
      break;
    }
    tried.add(url.href);
    try {
      const bytes = await readFile(
        url,
        chave,
        auth,
        http,
        signal,
        Math.min(MAX_FILE, MAX_TOTAL - total)
      );
      const info = classificarArquivo(bytes, url, tipo, chave, field);
      if (!info) throw new Error('arquivo divergente');
      if (modo === 'autorizacao' && info.categoria !== 'autorizacao') continue;
      const hash = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))).join(
        ','
      );
      if (hashes.has(hash)) continue;
      hashes.add(hash);
      if (info.categoria === 'autorizacao' && files.some((f) => f.categoria === 'autorizacao')) {
        pendencias.push('autorizacao_divergente');
        continue;
      }
      total += bytes.byteLength;
      files.push({ ...info, base64: base64(bytes) });
      if (modo === 'autorizacao') break;
    } catch {
      if (modo === 'todos') pendencias.push('falha_' + field);
    }
  }
  if (!files.some((f) => f.categoria === 'autorizacao'))
    pendencias.push('xml_autorizacao_indisponivel');
  if (modo === 'todos') {
    if (
      (status === 'cancelled' || resposta?.status === 'cancelado') &&
      !files.some((f) => f.categoria === 'cancelamento')
    )
      pendencias.push('xml_cancelamento_indisponivel');
    if (
      (status === 'encerrado' || resposta?.status === 'encerrado') &&
      !files.some((f) => f.categoria === 'encerramento')
    )
      pendencias.push('xml_encerramento_indisponivel');
  }
  return {
    arquivos: files,
    pendencias: [...new Set(pendencias)],
    consulta_completa: resposta !== null,
  };
}
