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

export function fiscalXmlSelectable(document: FiscalXmlDocument) {
  return (
    !document.monthUnconfirmed &&
    Boolean(document.xml_storage_path || /^(?:(?:CTe|MDFe))?\d{44}$/i.test(document.key ?? ''))
  );
}

type FocusFile = { categoria: string; extensao: 'xml' | 'pdf'; base64: string };
type FocusBundle = { arquivos: FocusFile[]; pendencias: string[]; consulta_completa: boolean };

async function focusBundle(document: FiscalXmlDocument, modo: 'autorizacao' | 'todos') {
  const { data, error } = await supabase.functions.invoke<FocusBundle>('focus-arquivos-fiscais', {
    body: { id: document.id, tipo: document.kind, modo },
    timeout: 30000,
  });
  if (error || !data || !Array.isArray(data.arquivos) || !Array.isArray(data.pendencias))
    throw new Error('A consulta à Focus não foi concluída.');
  return data;
}

function focusBlob(file: FocusFile) {
  if (!['xml', 'pdf'].includes(file.extensao) || !file.base64 || file.base64.length > 7_000_000)
    throw new Error('Arquivo da Focus inválido.');
  const binary = atob(file.base64);
  const bytes = Uint8Array.from(binary, (c) => c.charCodeAt(0));
  return new Blob([bytes], {
    type: file.extensao === 'xml' ? 'application/xml' : 'application/pdf',
  });
}

function documentLabel(document: FiscalXmlDocument) {
  return `${FISCAL_XML_TYPES[document.kind]} ${document.serie}/${document.numero}`;
}

export class FiscalExportError extends Error {
  constructor(public readonly pendencias: string[]) {
    super(
      pendencias.length === 1
        ? pendencias[0]
        : `O ZIP não foi gerado: ${pendencias.length} pendências.`
    );
  }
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
  if (error || !data?.size) throw new Error(`Não foi possível baixar o XML de ${label}.`);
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
  onProgress: (completed: number) => void,
  options: { arquivosFocus?: boolean; pendenciasDoPeriodo?: string[] } = {}
) {
  const failures = [...(options.pendenciasDoPeriodo ?? [])];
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
  const attachments = ['Tipo;Série;Número;Categoria;Origem;Arquivo;Situação'];
  const dateFormat = new Intl.DateTimeFormat('pt-BR', { timeZone: TIME_ZONE });
  const names = new Set<string>();
  let processed = 0;
  let totalBytes = 0;
  const csvCells = (cells: (number | string)[]) =>
    cells
      .map((value) => {
        const cell = String(value);
        const safe = /^[\s]*[=+@-]|^[\t\r\n]/.test(cell) ? "'" + cell : cell;
        return '"' + safe.replace(/"/g, '""') + '"';
      })
      .join(';');
  const pushBlob = async (path: string, blob: Blob) => {
    if (names.has(path)) throw new Error('Há arquivos com nomes duplicados na seleção.');
    if (totalBytes + blob.size > 150 * 1024 * 1024)
      throw new FiscalExportError(['O pacote excede 150 MB. Exporte períodos menores.']);
    totalBytes += blob.size;
    names.add(path);
    addFile(path, new Uint8Array(await blob.arrayBuffer()));
  };
  for (const document of documents) {
    const label = documentLabel(document);
    if (document.monthUnconfirmed) {
      failures.push(label + ': competência fiscal pendente de conferência.');
      onProgress(++processed);
      continue;
    }
    const fields = [FISCAL_XML_TYPES[document.kind], document.serie, document.numero];
    const officialKey = (document.key ?? '').replace(/^(?:CTe|MDFe)/i, '');
    const stem = /^\d{44}$/.test(officialKey) ? officialKey : document.id;
    if (!/^[a-z0-9-]+$/i.test(stem)) throw new Error('Identificador fiscal inválido.');
    const path = document.kind + '/' + stem + '.xml';
    let xml: Blob | undefined;
    let xmlOrigin = 'Storage';
    let bundle: FocusBundle | undefined;
    if (options.arquivosFocus) {
      try {
        bundle = await focusBundle(document, 'todos');
        const auth = bundle.arquivos.find(
          (f) => f.categoria === 'autorizacao' && f.extensao === 'xml'
        );
        if (auth) {
          xml = focusBlob(auth);
          xmlOrigin = 'Focus';
        }
      } catch {
        failures.push(label + ': consulta de anexos da Focus indisponível.');
      }
    }
    if (!xml) {
      try {
        xml = await downloadXml(document);
      } catch {
        if (!options.arquivosFocus) {
          try {
            const reply = await focusBundle(document, 'autorizacao');
            const auth = reply.arquivos.find(
              (f) => f.categoria === 'autorizacao' && f.extensao === 'xml'
            );
            if (auth) {
              xml = focusBlob(auth);
              xmlOrigin = 'Focus';
            }
          } catch {
            /* Reporta o documento sem gerar pacote parcial. */
          }
        }
      }
    }
    if (!xml) failures.push('Não foi possível baixar o XML de ' + label + '.');
    else {
      await pushBlob(path, xml);
      rows.push(
        csvCells([
          ...fields,
          document.data_autorizacao ? dateFormat.format(new Date(document.data_autorizacao)) : '',
          FISCAL_XML_STATUSES[document.status],
          document.key ?? '',
          path,
        ])
      );
      attachments.push(csvCells([...fields, 'autorizacao', xmlOrigin, path, 'Incluído']));
    }
    if (bundle) {
      if (bundle.consulta_completa)
        attachments.push(
          csvCells([
            ...fields,
            'historico_eventos',
            'Focus',
            '',
            'Inclui somente arquivos localizados; cobertura histórica não verificada',
          ])
        );
      const pdf = bundle.arquivos.some((f) => f.extensao === 'pdf');
      const pending = bundle.pendencias.filter(
        (p) => !(p === 'xml_autorizacao_indisponivel' && xml)
      );
      if (!bundle.consulta_completa && !pending.includes('consulta_focus_indisponivel'))
        pending.push('consulta_focus_indisponivel');
      if (pending.length) {
        const explain = (code: string) =>
          (
            ({
              consulta_focus_indisponivel: 'não foi possível confirmar a lista na Focus',
              anexos_nao_conferidos: 'um ou mais links não puderam ser validados',
              xml_autorizacao_indisponivel: 'XML de autorização indisponível',
              xml_cancelamento_indisponivel: 'XML de cancelamento indisponível',
              xml_encerramento_indisponivel: 'XML de encerramento indisponível',
              autorizacao_divergente: 'a Focus forneceu mais de um XML de autorização diferente',
              limite_anexos: 'limite de tempo, quantidade ou tamanho atingido',
            }) as Record<string, string>
          )[code] ?? 'falha ao ler um arquivo da Focus';
        for (const reason of new Set(pending.map(explain)))
          failures.push(label + ': ' + reason + '.');
      }
      if (!pdf && bundle.consulta_completa)
        attachments.push(csvCells([...fields, 'pdf', 'Focus', '', 'Não informado pela Focus']));
      let n = 0;
      for (const file of bundle.arquivos) {
        if (file.categoria === 'autorizacao') continue;
        if (!/^[a-z0-9_]{1,80}$/.test(file.categoria)) {
          failures.push(label + ': identificação de anexo inválida.');
          continue;
        }
        const attachmentPath =
          document.kind + '/' + stem + '/' + file.categoria + '-' + ++n + '.' + file.extensao;
        let blob: Blob;
        try {
          blob = focusBlob(file);
        } catch {
          failures.push(label + ': anexo recebido em formato inválido.');
          continue;
        }
        await pushBlob(attachmentPath, blob);
        attachments.push(
          csvCells([...fields, file.categoria, 'Focus', attachmentPath, 'Incluído'])
        );
      }
    }
    onProgress(++processed);
  }
  if (failures.length) {
    archive.terminate();
    throw new FiscalExportError([...new Set(failures)]);
  }
  if (!names.size) {
    archive.terminate();
    throw new FiscalExportError(['Nenhum documento selecionado.']);
  }
  const toCsv = (lines: string[]) =>
    new TextEncoder().encode('\uFEFF' + lines.join('\r\n') + '\r\n');
  addFile('documentos.csv', toCsv(rows));
  if (options.arquivosFocus) addFile('arquivos-focus.csv', toCsv(attachments));
  archive.end();
  const fileLabel = options.arquivosFocus ? periodLabel + '-focus' : periodLabel;
  saveBlob(new Blob(parts, { type: 'application/zip' }), 'xml-contabilidade-' + fileLabel + '.zip');
}
