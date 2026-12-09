import { fiscalAuthorizationTime } from '../../supabase/functions/_shared/mdfe-xml-protocol';
import { supabase } from '@/integrations/supabase/client';

const TIME_ZONE = 'America/Sao_Paulo';
const PAGE_SIZE = 250;
const MAX_ARCHIVE_BYTES = 50 * 1024 * 1024;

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

function monthBounds(month: string) {
  const [year, number] = month.split('-').map(Number);
  const nextMonth =
    number === 12 ? `${year + 1}-01` : `${year}-${String(number + 1).padStart(2, '0')}`;
  // O Hub só emite documentos em períodos posteriores ao fim do horário de verão no Brasil.
  return { start: `${month}-01T00:00:00-03:00`, end: `${nextMonth}-01T00:00:00-03:00` };
}

async function listByKind(kind: FiscalXmlKind, month: string, signal: AbortSignal) {
  const { start, end } = monthBounds(month);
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

export async function listFiscalXmls(month: string, filter: FiscalXmlFilter, signal: AbortSignal) {
  const kinds: FiscalXmlKind[] = filter === 'all' ? ['cte', 'mdfe'] : [filter];
  const groups = await Promise.all(kinds.map((kind) => listByKind(kind, month, signal)));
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
  month: string,
  onProgress: (completed: number) => void
) {
  if (documents.some((doc) => doc.monthUnconfirmed))
    throw new Error('Competência fiscal pendente de conferência.');
  const { zip } = await import('fflate');
  const entries: Record<string, Uint8Array> = {};
  let bytes = 0;
  let completed = 0;

  for (const document of documents) {
    const data = await downloadXml(document);
    bytes += data.size;
    if (bytes > MAX_ARCHIVE_BYTES) {
      throw new Error('A seleção excede 50 MB de XMLs. Divida os documentos em lotes menores.');
    }
    const stem = document.key && /^\d{44}$/.test(document.key) ? document.key : document.id;
    entries[`${document.kind}/${stem}.xml`] = new Uint8Array(await data.arrayBuffer());
    completed += 1;
    onProgress(completed);
  }

  const archive = await new Promise<Uint8Array>((resolve, reject) => {
    zip(entries, { level: 0 }, (error, bytes) => {
      if (error) reject(error);
      else resolve(bytes);
    });
  });
  const blob = new Blob([new Uint8Array(archive)], { type: 'application/zip' });
  saveBlob(blob, `xml-contabilidade-${month}.zip`);
}
