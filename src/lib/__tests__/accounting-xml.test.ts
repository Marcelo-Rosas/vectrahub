import { strFromU8, unzipSync } from 'fflate';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  exportFiscalXmls,
  listFiscalXmls,
  monthPeriod,
  validPeriod,
  type FiscalXmlDocument,
} from '../accounting-xml';

const { fromTable, fromBucket, download, invoke } = vi.hoisted(() => ({
  fromTable: vi.fn(),
  fromBucket: vi.fn(),
  download: vi.fn(),
  invoke: vi.fn(),
}));

vi.mock('@/integrations/supabase/client', () => ({
  supabase: { from: fromTable, storage: { from: fromBucket }, functions: { invoke } },
}));

const cte: FiscalXmlDocument = {
  id: 'cte-id',
  kind: 'cte',
  key: '5'.repeat(44),
  ref: 'CTE001',
  serie: 1,
  numero: 12,
  status: 'authorized',
  data_autorizacao: '2026-12-01T03:00:00Z',
  xml_storage_path: 'cte-documents/5.xml',
};
const mdfe: FiscalXmlDocument = {
  ...cte,
  id: 'mdfe-id',
  kind: 'mdfe',
  key: null,
  status: 'encerrado',
  xml_storage_path: 'mdfe-documents/prod/M001.xml',
};

describe('XMLs para contabilidade', () => {
  it('aceita dia único, ano inteiro e fevereiro bissexto e rejeita intervalos inválidos', () => {
    expect(monthPeriod('2024-02').end).toBe('2024-02-29');
    expect(validPeriod({ start: '2024-02-29', end: '2024-02-29' })).toBe(true);
    expect(validPeriod({ start: '2026-01-01', end: '2026-12-31' })).toBe(true);
    expect(validPeriod({ start: '2026-02-29', end: '2026-03-01' })).toBe(false);
    expect(validPeriod({ start: '2026-05-12', end: '2026-05-11' })).toBe(false);
  });
  beforeEach(() => {
    vi.resetAllMocks();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('limita a consulta a produção e usa o mês de Brasília na virada do ano', async () => {
    const query = {
      select: vi.fn().mockReturnThis(),
      in: vi.fn().mockReturnThis(),
      eq: vi.fn().mockReturnThis(),
      gte: vi.fn().mockReturnThis(),
      lt: vi.fn().mockReturnThis(),
      order: vi.fn().mockReturnThis(),
      range: vi.fn().mockReturnThis(),
      abortSignal: vi.fn().mockResolvedValue({ data: [mdfe], error: null }),
    };
    fromTable.mockReturnValue(query);

    expect(
      await listFiscalXmls(monthPeriod('2026-12'), 'mdfe', new AbortController().signal)
    ).toEqual([mdfe]);
    expect(fromTable).toHaveBeenCalledExactlyOnceWith('mdfe_emissions');
    expect(query.in).toHaveBeenCalledWith('status', ['authorized', 'encerrado', 'cancelled']);
    expect(query.eq).toHaveBeenCalledWith('ambiente', 'prod');
    expect(query.gte).toHaveBeenCalledWith('data_autorizacao', '2026-12-01T00:00:00.000Z');
    expect(query.lt).toHaveBeenCalledWith('data_autorizacao', '2027-01-01T00:00:00-03:00');
  });

  it.each(['cte', 'mdfe'] as const)(
    'classifica %s pelo protocolo nos dois lados da virada',
    async (kind) => {
      const template = kind === 'cte' ? cte : mdfe;
      const fixtures = [
        // Mesma data gravada: um registro legado pertence a dezembro, o UTC correto a novembro.
        ['legacy', '2026-12-01T00:15:00Z', '2026-12-01T00:15:00-03:00'],
        ['utc', '2026-12-01T00:15:00Z', '2026-11-30T21:15:00-03:00'],
        ['last', '2027-01-01T02:59:59Z', '2026-12-31T23:59:59-03:00'],
        ['next', '2027-01-01T00:00:00Z', '2027-01-01T00:00:00-03:00'],
        ['missing', '2027-01-01T01:00:00Z', ''],
      ];
      const rows = fixtures.map(([id, stored, receipt]) => ({
        ...template,
        id,
        data_autorizacao: stored,
        xml_storage_path: receipt ? `${kind}-documents/${id}.xml` : null,
      }));
      const query = {
        select: vi.fn().mockReturnThis(),
        in: vi.fn().mockReturnThis(),
        eq: vi.fn().mockReturnThis(),
        gte: vi.fn().mockReturnThis(),
        lt: vi.fn().mockReturnThis(),
        order: vi.fn().mockReturnThis(),
        range: vi.fn().mockReturnThis(),
        abortSignal: vi.fn().mockResolvedValue({ data: rows, error: null }),
      };
      fromTable.mockReturnValue(query);
      fromBucket.mockReturnValue({ download });
      download.mockImplementation(async (path: string) => {
        const receipt = fixtures.find(([id]) => path === id + '.xml')?.[2];
        const tag = kind === 'cte' ? 'protCTe' : 'protMDFe';
        return {
          data: new Blob([
            `<${tag}><infProt><dhRecbto>${receipt}</dhRecbto><cStat>100</cStat></infProt></${tag}>`,
          ]),
          error: null,
        };
      });
      const result = await listFiscalXmls(
        monthPeriod('2026-12'),
        kind,
        new AbortController().signal
      );
      expect(result.map((doc) => doc.id)).toEqual(['last', 'legacy', 'missing']);
      expect(result[1].data_autorizacao).toBe('2026-12-01T03:15:00.000Z');
      expect(result[2].monthUnconfirmed).toBe(true);
      await expect(exportFiscalXmls([result[2]], '2026-12', vi.fn())).rejects.toThrow(
        /competência/i
      );
    }
  );

  it('arquiva os bytes originais e resolve caminhos do Storage de ambas as famílias', async () => {
    fromBucket.mockReturnValue({ download });
    download
      .mockResolvedValueOnce({ data: new Blob(['<cteProc/>']), error: null })
      .mockResolvedValueOnce({ data: new Blob(['<mdfeProc/>']), error: null });
    const createUrl = vi.spyOn(URL, 'createObjectURL');
    const anchor = { click: vi.fn(), remove: vi.fn(), href: '', download: '' };
    vi.stubGlobal('document', {
      body: { appendChild: vi.fn() },
      createElement: () => anchor,
    });
    vi.stubGlobal('window', {
      document: globalThis.document,
      setTimeout: (callback: () => void) => callback(),
    });
    const progress = vi.fn();

    await exportFiscalXmls([cte, mdfe], '2026-12', progress);

    expect(fromBucket.mock.calls).toEqual([['cte-documents'], ['mdfe-documents']]);
    expect(download.mock.calls).toEqual([['5.xml'], ['prod/M001.xml']]);
    expect(progress.mock.calls).toEqual([[1], [2]]);
    expect(anchor.download).toBe('xml-contabilidade-2026-12.zip');
    expect(anchor.click).toHaveBeenCalledOnce();
    const [[blob]] = createUrl.mock.calls;
    if (!(blob instanceof Blob)) throw new Error('O download deveria receber um Blob.');
    const files = unzipSync(new Uint8Array(await blob.arrayBuffer()));
    expect(Object.keys(files)).toEqual([
      `cte/${cte.key}.xml`,
      'mdfe/mdfe-id.xml',
      'documentos.csv',
    ]);
    const csv = strFromU8(files['documentos.csv']);
    expect(csv.trim().split('\r\n')).toHaveLength(3);
    expect(csv).toContain(String(cte.key));
    expect(csv).toContain('mdfe/mdfe-id.xml');
    expect(strFromU8(files[`cte/${cte.key}.xml`])).toBe('<cteProc/>');
    expect(strFromU8(files['mdfe/mdfe-id.xml'])).toBe('<mdfeProc/>');
  });

  it('interrompe a exportação sem baixar um pacote parcial quando um XML falha', async () => {
    fromBucket.mockReturnValue({ download });
    download
      .mockResolvedValueOnce({ data: new Blob(['<cteProc/>']), error: null })
      .mockResolvedValueOnce({ data: null, error: new Error('Objeto indisponível') });
    const createUrl = vi.spyOn(URL, 'createObjectURL');

    await expect(exportFiscalXmls([cte, mdfe], '2026-12', vi.fn())).rejects.toThrow('MDF-e 1/12');
    expect(createUrl).not.toHaveBeenCalled();
  });
  function downloadedZip() {
    const anchor = { click: vi.fn(), remove: vi.fn(), href: '', download: '' };
    vi.stubGlobal('document', { body: { appendChild: vi.fn() }, createElement: () => anchor });
    vi.stubGlobal('window', {
      document: globalThis.document,
      setTimeout: (fn: () => void) => fn(),
    });
    return { anchor, save: vi.spyOn(URL, 'createObjectURL') };
  }

  it('consulta a Focus só se o XML não abre no Storage, sem aceitar XML de encerramento como autorização', async () => {
    fromBucket.mockReturnValue({ download });
    download.mockResolvedValue({ data: null, error: new Error('HTTP 400') });
    invoke.mockResolvedValue({
      error: null,
      data: {
        consulta_completa: true,
        pendencias: [],
        arquivos: [
          { categoria: 'autorizacao', extensao: 'xml', base64: btoa('<mdfeProc/>') },
          { categoria: 'encerramento', extensao: 'xml', base64: btoa('<procEventoMDFe/>') },
        ],
      },
    });
    const { save } = downloadedZip();
    await exportFiscalXmls([mdfe], '2026-10', vi.fn());
    expect(invoke).toHaveBeenCalledOnce();
    expect(invoke.mock.calls[0][1].body).toEqual({
      tipo: 'mdfe',
      modo: 'autorizacao',
      id: mdfe.id,
    });
    const files = unzipSync(new Uint8Array(await (save.mock.calls[0][0] as Blob).arrayBuffer()));
    expect(Object.keys(files)).toEqual(['mdfe/mdfe-id.xml', 'documentos.csv']);
    expect(strFromU8(files['mdfe/mdfe-id.xml'])).toBe('<mdfeProc/>');
  });

  it('inclui PDF, evento e manifesto da Focus com uma consulta por documento selecionado', async () => {
    invoke.mockResolvedValue({
      error: null,
      data: {
        consulta_completa: true,
        pendencias: [],
        arquivos: [
          { categoria: 'autorizacao', extensao: 'xml', base64: btoa('<mdfeProc/>') },
          { categoria: 'damdfe', extensao: 'pdf', base64: btoa('%PDF-1.7') },
          { categoria: 'encerramento', extensao: 'xml', base64: btoa('<procEventoMDFe/>') },
        ],
      },
    });
    const { save, anchor } = downloadedZip();
    await exportFiscalXmls([mdfe], '2026-10', vi.fn(), { arquivosFocus: true });
    expect(invoke.mock.calls[0][1].body.modo).toBe('todos');
    expect(invoke).toHaveBeenCalledOnce();
    expect(fromBucket).not.toHaveBeenCalled();
    expect(anchor.download).toBe('xml-contabilidade-2026-10-focus.zip');
    const files = unzipSync(new Uint8Array(await (save.mock.calls[0][0] as Blob).arrayBuffer()));
    expect(strFromU8(files['mdfe/mdfe-id/damdfe-1.pdf'])).toBe('%PDF-1.7');
    expect(strFromU8(files['mdfe/mdfe-id/encerramento-2.xml'])).toBe('<procEventoMDFe/>');
    const manifest = strFromU8(files['arquivos-focus.csv']);
    expect(manifest.trim().split('\r\n')).toHaveLength(5);
    expect(manifest).toContain('cobertura histórica não verificada');
  });

  it('mostra todas as falhas sem emitir um ZIP parcial', async () => {
    fromBucket.mockReturnValue({ download });
    download.mockResolvedValue({ data: null, error: new Error('HTTP 400') });
    invoke.mockResolvedValue({ error: new Error('indisponível') });
    const save = vi.spyOn(URL, 'createObjectURL');
    const one = { ...cte, numero: 45 };
    const two = { ...mdfe, numero: 17 };
    await expect(exportFiscalXmls([one, two], '2026', vi.fn())).rejects.toMatchObject({
      pendencias: [
        'Não foi possível baixar o XML de CT-e 1/45.',
        'Não foi possível baixar o XML de MDF-e 1/17.',
      ],
    });
    expect(invoke).toHaveBeenCalledTimes(2);
    expect(save).not.toHaveBeenCalled();
  });
});
