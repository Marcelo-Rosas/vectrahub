import { describe, expect, it, vi } from 'vitest';
import {
  carregarArquivos,
  classificarArquivo,
  urlArquivo,
} from '../../../supabase/functions/focus-arquivos-fiscais/arquivos';
const issuer = '12345678000100';
const key = '422610' + issuer + '58' + '1'.repeat(22);
const second = '422610' + issuer + '58' + '2'.repeat(22);
const s3 = 'https://focusnfe.s3.sa-east-1.amazonaws.com';
const prefix = '/arquivos/' + issuer + '_01/202610/XMLs/';
const main = s3 + prefix + 'MDFe' + key + '-mdfe.xml';
const end = s3 + prefix + key + '_v03.00-eventoMDFe.xml';
const pdf = s3 + prefix + key + '.pdf';
const original =
  '<mdfeProc><MDFe><infMDFe Id="MDFe' +
  key +
  '"/></MDFe><protMDFe><infProt><chMDFe>' +
  key +
  '</chMDFe><nProt>123456789012345</nProt><cStat>100</cStat></infProt></protMDFe></mdfeProc>';
const event =
  '<procEventoMDFe><eventoMDFe><infEvento><chMDFe>' +
  key +
  '</chMDFe><tpEvento>110112</tpEvento></infEvento></eventoMDFe></procEventoMDFe>';
function handler(provider: Record<string, unknown>, files: Record<string, string>) {
  return vi.fn(async (input: URL | RequestInfo, init?: RequestInit) => {
    expect(init?.method).toBe('GET');
    const url = String(input);
    if (url.startsWith('https://api.focusnfe.com.br/v2/')) {
      expect(init?.headers).toMatchObject({ Authorization: 'Basic ' + btoa('somente-fake:') });
      return Response.json(provider);
    }
    expect(init?.headers).toBeUndefined();
    return files[url] !== undefined
      ? new Response(files[url])
      : new Response(null, { status: 404 });
  });
}
const params = {
  tipo: 'mdfe' as const,
  ref: 'TESTE-REF',
  chave: key,
  status: 'encerrado',
  token: 'somente-fake',
  historico: { caminho_xml: end },
};
describe('Arquivos da Focus', () => {
  it('no MDF-e encerrado recupera a autorização na consulta e não confunde o XML histórico do evento', async () => {
    const http = handler(
      {
        ref: params.ref,
        chave: 'MDFe' + key,
        status: 'encerrado',
        caminho_xml: main,
        caminho_xml_encerramento: end,
      },
      { [main]: original, [end]: event }
    );
    const answer = await carregarArquivos({ ...params, modo: 'autorizacao', http });
    expect(answer.arquivos.map((f) => f.categoria)).toEqual(['autorizacao']);
    expect(atob(answer.arquivos[0].base64)).toBe(original);
    expect(http).toHaveBeenCalledTimes(2);
    expect(answer.pendencias).toEqual([]);
  });

  it('preserva os bytes dos três arquivos e deduplica URL do evento já registrado', async () => {
    const http = handler(
      {
        chave: key,
        status: 'encerrado',
        caminho_xml: main,
        caminho_damdfe: pdf,
        caminho_xml_encerramento: end,
      },
      { [main]: original, [end]: event, [pdf]: '%PDF-1.7' }
    );
    const answer = await carregarArquivos({ ...params, modo: 'todos', http });
    expect(answer.arquivos.map((f) => f.categoria)).toEqual([
      'autorizacao',
      'damdfe',
      'encerramento',
    ]);
    expect(answer.pendencias).toEqual([]);
    expect(http).toHaveBeenCalledTimes(4);
  });

  it('recusa destino fora da Focus, de outro emissor, de outra chave ou de homologação', () => {
    for (const candidate of [
      main.replace(s3, 'https://example.org'),
      main.replace(issuer, '99999999999999'),
      main.replace(key, second),
      main.replace('/arquivos/', '/arquivos_development/'),
      main + '?token=abc',
    ])
      expect(urlArquivo(candidate, key)).toBeNull();
    expect(urlArquivo(main, key)).not.toBeNull();
  });

  it('bloqueia XML de outro documento ou conteúdo HTML no lugar de PDF', () => {
    const enc = new TextEncoder();
    expect(
      classificarArquivo(
        enc.encode(original.replaceAll(key, second)),
        new URL(main),
        'mdfe',
        key,
        'caminho_xml'
      )
    ).toBeNull();
    expect(
      classificarArquivo(enc.encode('<html>'), new URL(pdf), 'mdfe', key, 'caminho_damdfe')
    ).toBeNull();
  });

  it('não marca pacote como completo se faltar o XML de encerramento', async () => {
    const http = handler(
      { chave: key, status: 'encerrado', caminho_xml: main },
      { [main]: original }
    );
    const answer = await carregarArquivos({ ...params, modo: 'todos', historico: {}, http });
    expect(answer.pendencias).toContain('xml_encerramento_indisponivel');
  });

  it('bloqueia redirecionamento para host estranho sem fazer a segunda chamada', async () => {
    const http = vi.fn(async (url: RequestInfo | URL) => {
      if (String(url).includes('/v2/'))
        return Response.json({ chave: key, status: 'autorizado', caminho_xml: main });
      return Response.redirect('https://example.org/data');
    });
    const answer = await carregarArquivos({ ...params, modo: 'autorizacao', historico: {}, http });
    expect(answer.arquivos).toHaveLength(0);
    expect(http).toHaveBeenCalledTimes(2);
  });
  it('usa só GET e não interpreta uma CC-e localizada como histórico completo', async () => {
    const cteKey = '422610' + issuer + '57' + '1'.repeat(22);
    const cce = (seq: number) =>
      '<procEventoCTe><eventoCTe><infEvento><chCTe>' +
      cteKey +
      '</chCTe><tpEvento>110110</tpEvento><nSeqEvento>' +
      seq +
      '</nSeqEvento></infEvento></eventoCTe></procEventoCTe>';
    const authXml =
      '<cteProc><CTe><infCte Id="CTe' +
      cteKey +
      '"/></CTe><protCTe><infProt><chCTe>' +
      cteKey +
      '</chCTe><nProt>123456789012345</nProt><cStat>100</cStat></infProt></protCTe></cteProc>';
    const authPath = s3 + prefix + 'CTe' + cteKey + '-cte.xml';
    const cce1 = s3 + prefix + cteKey + '_110110_01-procEventoCTe.xml';
    const cce2 = s3 + prefix + cteKey + '_110110_02-procEventoCTe.xml';
    const http = handler(
      {
        chave: cteKey,
        status: 'autorizado',
        caminho_xml: authPath,
        cartas_correcao: [{ caminho_xml: cce2 }],
      },
      { [authPath]: authXml, [cce1]: cce(1), [cce2]: cce(2) }
    );
    const pacote = await carregarArquivos({
      ...params,
      tipo: 'cte',
      modo: 'todos',
      chave: cteKey,
      status: 'authorized',
      historico: {},
      http,
    });
    expect(pacote.arquivos.map((a) => a.categoria)).toEqual(['autorizacao', 'carta_correcao']);
    expect(atob(pacote.arquivos[1].base64)).toBe(cce(2));
    expect(http.mock.calls.map(([url]) => String(url))).toEqual([
      'https://api.focusnfe.com.br/v2/cte/' + params.ref + '?completa=1',
      authPath,
      cce2,
    ]);
  });

  it('consulta o MDF-e sem o parâmetro que só está documentado para CT-e', async () => {
    const http = handler(
      { chave: key, status: 'encerrado', caminho_xml: main },
      { [main]: original }
    );
    await carregarArquivos({ ...params, modo: 'autorizacao', http });
    expect(String(http.mock.calls[0][0])).toBe('https://api.focusnfe.com.br/v2/mdfe/' + params.ref);
  });
});
