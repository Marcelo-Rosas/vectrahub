import { describe, expect, it } from 'vitest';
import {
  buildCtePayload,
  type PartyRow,
  type QuoteRow,
  type VectraConfig,
} from '../../../supabase/functions/_shared/cte-mapper';

const vectra: VectraConfig = {
  cnpj: '62188748000117',
  nome: 'VECTRA HUB LTDA',
  fantasia: 'VECTRA HUB',
  ie: '263768406',
  iest: '263768406',
  rntrc: '59734055',
  logradouro: 'Rodovia Jorge Lacerda',
  numero: '725',
  bairro: 'Espinheiros',
  municipio: 'Itajaí',
  ibge: 4208203,
  uf: 'SC',
  cep: '88317100',
  crt: 1,
};

const shipper = {
  name: 'ROTHA FITNESS LTDA',
  cnpj: '43466166000100',
  state: 'SP',
  city: 'TABOAO DA SERRA',
  ibge_code: 3552809,
  ie_indicator: 1,
} as unknown as PartyRow;

const client = {
  name: 'FULL FORCE LTDA',
  cnpj: '68699805000109',
  state: 'PR',
  city: 'CAMPINA DA LAGOA',
  ibge_code: 4103909,
  ie_indicator: 1,
} as unknown as PartyRow;

type Comp = { nome: string; valor: number };
const soma = (c: Comp[]) => Number(c.reduce((s, x) => s + x.valor, 0).toFixed(2));

describe('buildCtePayload — vPrest (rejeição SEFAZ 531, COT-2026-12-0014)', () => {
  it('sem pricing_breakdown: envia componente único igual ao valor da prestação', () => {
    const quote = {
      id: 'q1',
      quote_code: 'COT-2026-12-0014',
      cargo_value: 156322.11,
      cargo_type: 'ACESSÓRIOS',
      weight: 3641.74,
      value: 6295.12,
      tomador_tipo: 3,
      nfe_keys: [],
    } as unknown as QuoteRow;

    const { payload } = buildCtePayload({ quote, shipper, client, serie: 1, numero: 59, vectra });
    const p = payload as Record<string, unknown>;
    const comps = p.componentes_valor as Comp[];

    expect(comps.length).toBeGreaterThan(0);
    expect(soma(comps)).toBe(p.valor_total);
    expect(p.valor_receber as number).toBeLessThanOrEqual(p.valor_total as number);
  });

  it('componentes que não somam o valor da prestação: substitui por componente único', () => {
    const quote = {
      id: 'q2',
      quote_code: 'COT-X',
      cargo_value: 1000,
      value: 6295.12,
      tomador_tipo: 3,
      nfe_keys: [],
      pricing_breakdown: { frete_peso: 100, pedagio: 50 },
    } as unknown as QuoteRow;

    const { payload } = buildCtePayload({ quote, shipper, client, serie: 1, numero: 60, vectra });
    const p = payload as Record<string, unknown>;
    expect(soma(p.componentes_valor as Comp[])).toBe(p.valor_total);
  });

  it('componentes que somam o valor da prestação: mantém o detalhamento', () => {
    const quote = {
      id: 'q3',
      quote_code: 'COT-Y',
      cargo_value: 1000,
      value: 150,
      tomador_tipo: 3,
      nfe_keys: [],
      pricing_breakdown: { frete_peso: 100, pedagio: 50, totals: { totalCliente: 150 } },
    } as unknown as QuoteRow;

    const { payload } = buildCtePayload({ quote, shipper, client, serie: 1, numero: 61, vectra });
    const p = payload as Record<string, unknown>;
    const comps = p.componentes_valor as Comp[];
    expect(comps.map((c) => c.nome)).toEqual(['FRETE PESO', 'PEDAGIO']);
    expect(soma(comps)).toBe(p.valor_total);
  });
});

describe('buildCtePayload — vTotDFe (reforma tributária)', () => {
  it('envia valor_total_dfe = valor da prestação (sem ele SEFAZ compara vRec com 0 → 531)', () => {
    const quote = {
      id: 'q4',
      quote_code: 'COT-2026-12-0014',
      cargo_value: 156322.11,
      value: 6295.12,
      tomador_tipo: 3,
      nfe_keys: [],
    } as unknown as QuoteRow;

    const { payload } = buildCtePayload({ quote, shipper, client, serie: 1, numero: 60, vectra });
    const p = payload as Record<string, unknown>;
    expect(p.valor_total_dfe).toBe(6295.12);
    expect(p.valor_receber as number).toBeLessThanOrEqual(p.valor_total_dfe as number);
    // chave legada lida pela aba CT-e (OrderCteTab) a partir de payload_sent
    expect(p.componentes_valor_servico).toEqual(p.componentes_valor);
  });
});
