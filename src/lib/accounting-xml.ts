import { fiscalAuthorizationTime } from '../../supabase/functions/_shared/mdfe-xml-protocol';
import { supabase } from '@/integrations/supabase/client';

const TIME_ZONE = 'America/Sao_Paulo';
const PAGE_SIZE = 250;

export type FiscalXmlKind = 'cte' | 'mdfe';
export type FiscalXmlFilter = FiscalXmlKind | 'all';
type FiscalStatus = 'authorized' | 'cancelled' | 'encerrado';

export const FISCAL_XML_TYPES = { cte: 'CT-e', mdfe: 'MDF-e' } as const;
export const FISCAL_XML_STATUSES: Record<FiscalStatus, string> = {
  authorized: 'Autorizado',
  cancelled: 'Cancelado',
  encerrado: 'Encerrado',
};

export interface FiscalXmlDocument {
  id: string;
  kind: FiscalXmlKind;
  key: string | null;
  ref: string;
  serie: number;
  numero: number;
  status: FiscalStatus;
  data_autorizacao: string | null;
  xml_storage_path: string | null;
  monthUnconfirmed?: boolean;
}

export function currentAccountingMonth() {
  const today = new Intl.DateTimeFormat('sv-SE', {
    timeZone: TIME_ZONE,
    year: 'numeric',
    month: '2-digit',
  });
  return today.format(new Date());
}

export interface AccountingPeriod {
  start: string;
  end: string;
}

export function monthPeriod(month: string): AccountingPeriod {
  const [year, number] = month.split('-').map(Number);
  return {
    start: month + '-01',
    end: new Date(Date.UTC(year, number, 0)).toISOString().slice(0, 10),
  };
}

export function validPeriod({ start, end }: AccountingPeriod) {
  return (
    [start, end].every(
      (date) =>
        /^[2-9]\d{3}-\d{2}-\d{2}$/.test(date) &&
        Number.isFinite(Date.parse(date)) &&
        new Date(date).toISOString().startsWith(date + 'T')
    ) && start <= end
  );
}

async function listByKind(kind: FiscalXmlKind, period: AccountingPeriod, signal: AbortSignal) {
  const start = period.start + 'T00:00:00-03:00';
  const nextDay = new Date(Date.parse(period.end) + 86400000).toISOString().slice(0, 10);
  const end = nextDay + 'T00:00:00-03:00';
  // O webhook legado gravava o relógio de Brasília como UTC. Apenas estas
  // duas janelas podem mudar a competência por causa desse deslocamento.
  const startMs = Date.parse(start);
  const endMs = Date.parse(end);
  const legacyOffsetMs = 3 * 3600_000;
  const earliest = new Date(startMs - legacyOffsetMs).toISOString();
  const endWindow = endMs - legacyOffsetMs;
  const documents: FiscalXmlDocument[] = [];
  const fields = 'id, ref, serie, numero, status, data_autorizacao, xml_storage_path' as const;

  for (let offset = 0; ; offset += PAGE_SIZE) {
    const page =
      kind === 'cte'
        ? await supabase
            .from('cte_emissions')
            .select(`${fields}, key:chave_cte`)
            .in('status', ['authorized', 'cancelled'])
            .eq('ambiente', 'prod')
            .gte('data_autorizacao', earliest)
            .lt('data_autorizacao', end)
            .order('data_autorizacao', { ascending: false })
            .order('id')
            .range(offset, offset + PAGE_SIZE - 1)
            .abortSignal(signal)
        : await supabase
            .from('mdfe_emissions')
            .select(`${fields}, key:chave_mdfe`)
            .in('status', ['authorized', 'encerrado', 'cancelled'])
            .eq('ambiente', 'prod')
            .gte('data_autorizacao', earliest)
            .lt('data_autorizacao', end)
            .order('data_autorizacao', { ascending: false })
            .order('id')
            .range(offset, offset + PAGE_SIZE - 1)
            .abortSignal(signal);
    if (page.error) throw page.error;

    for (const row of page.data) {
      const { status } = row;
      if (status === 'authorized' || status === 'cancelled' || status === 'encerrado') {
        const document = { ...row, kind, status };
        const stored = Date.parse(row.data_autorizacao ?? '');
        if (stored >= startMs && stored < endWindow) {
          documents.push(document);
          continue;
        }
        signal.throwIfAborted();
        let authorized: string | null = null;
        if (row.xml_storage_path) {
          try {
            const xml = await downloadXml(document);
            authorized = fiscalAuthorizationTime(await xml.text(), kind);
          } catch {
            // O documento continua visível para conferência se o arquivo não puder ser lido.
          }
        }
        signal.throwIfAborted();
        if (!authorized) {
          documents.push({ ...document, monthUnconfirmed: true, data_autorizacao: null });
        } else if (Date.parse(authorized) >= startMs && Date.parse(authorized) < endMs) {
          documents.push({ ...document, data_autorizacao: authorized });
        }
      }
    }
    if (page.data.length < PAGE_SIZE) return documents;
  }
}

export async function listFiscalXmls(
  period: AccountingPeriod,
  filter: FiscalXmlFilter,
  signal: AbortSignal
) {
  if (!validPeriod(period)) throw new Error('Período inválido.');
  const kinds: FiscalXmlKind[] = filter === 'all' ? ['cte', 'mdfe'] : [filter];
  const groups = await Promise.all(kinds.map((kind) => listByKind(kind, period, signal)));
  return groups
    .flat()
    .sort(
      (a, b) =>
        (b.data_autorizacao ? Date.parse(b.data_autorizacao) : 0) -
        (a.data_autorizacao ? Date.parse(a.data_autorizacao) : 0)
    );
}

export function fiscalXmlId(document: FiscalXmlDocument) {
  return `${document.kind}:${document.id}`;
}

async function downloadXml(document: FiscalXmlDocument) {
  const bucket = document.kind === 'cte' ? 'cte-documents' : 'mdfe-documents';
  const prefix = `${bucket}/`;
  const objectPath = document.xml_storage_path?.startsWith(prefix)
    ? document.xml_storage_path.slice(prefix.length)
    : '';
  const label = `${FISCAL_XML_TYPES[document.kind]} ${document.serie}/${document.numero}`;

  if (!objectPath || !objectPath.toLowerCase().endsWith('.xml')) {
    throw new Error(`O XML de ${label} está indisponível.`);
  }

  const { data, error } = await supabase.storage.from(bucket).download(objectPath);
  if (error || !data.size) throw new Error(`Não foi possível baixar o XML de ${label}.`);
  return data;
}

function saveBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const link = window.document.createElement('a');
  link.href = url;
  link.download = filename;
  window.document.body.appendChild(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export async function exportFiscalXmls(
  documents: FiscalXmlDocument[],
  periodLabel: string,
  onProgress: (completed: number) => void
) {
  if (documents.some((doc) => doc.monthUnconfirmed))
    throw new Error('Competência fiscal pendente de conferência.');
  const { Zip, ZipDeflate } = await import('fflate');
  const parts: Blob[] = [];
  const archive = new Zip((error, chunk) => {
    if (error) throw error;
    parts.push(new Blob([new Uint8Array(chunk)]));
  });
  function addFile(path: string, content: Uint8Array) {
    const entry = new ZipDeflate(path, { level: 3 });
    archive.add(entry);
    entry.push(content, true);
  }
  const rows = ['Tipo;Série;Número;Data de autorização;Situação;Chave de acesso;Arquivo XML'];
  const dateFormat = new Intl.DateTimeFormat('pt-BR', { timeZone: TIME_ZONE });
  const names = new Set<string>();
  for (const document of documents) {
    const data = await downloadXml(document);
    const stem = document.key && /^\d{44}$/.test(document.key) ? document.key : document.id;
    const path = `${document.kind}/${stem}.xml`;
    if (names.has(path)) throw new Error('Há arquivos com nomes duplicados na seleção.');
    names.add(path);
    addFile(path, new Uint8Array(await data.arrayBuffer()));
    const cells = [
      FISCAL_XML_TYPES[document.kind],
      document.serie,
      document.numero,
      document.data_autorizacao ? dateFormat.format(new Date(document.data_autorizacao)) : '',
      FISCAL_XML_STATUSES[document.status],
      document.key ?? '',
      path,
    ];
    rows.push(
      cells
        .map((value) => {
          const cell = String(value);
          const safe = /^[\s]*[=+@-]|^[\t\r\n]/.test(cell) ? "'" + cell : cell;
          return '"' + safe.replaceAll('"', '""') + '"';
        })
        .join(';')
    );
    onProgress(names.size);
  }
  addFile('documentos.csv', new TextEncoder().encode('\uFEFF' + rows.join('\r\n') + '\r\n'));
  archive.end();
  saveBlob(new Blob(parts, { type: 'application/zip' }), `xml-contabilidade-${periodLabel}.zip`);
}
