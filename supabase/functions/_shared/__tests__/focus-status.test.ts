import { describe, expect, it } from 'vitest';
import { focusRejection, resolveConsultStatus, resolveEmitStatus } from '../focus-status.ts';

const TOKEN_INVALIDO = {
  codigo: 'permissao_negada',
  mensagem: 'Access token inválido (host: api.focusnfe.com.br)',
};

describe('resolveEmitStatus', () => {
  it('token inválido (401/403 sem status) vira rejected, não processing', () => {
    expect(resolveEmitStatus(401, TOKEN_INVALIDO)).toBe('rejected');
    expect(resolveEmitStatus(403, TOKEN_INVALIDO)).toBe('rejected');
  });

  it('qualquer HTTP >= 400 não mapeado vira rejected', () => {
    expect(resolveEmitStatus(400, { codigo: 'requisicao_invalida' })).toBe('rejected');
    expect(resolveEmitStatus(500, {})).toBe('rejected');
  });

  it('corpo com `codigo` e sem `status` vira rejected mesmo em 2xx', () => {
    expect(resolveEmitStatus(200, { codigo: 'erro_validacao_schema' })).toBe('rejected');
  });

  it('mantém o fluxo normal', () => {
    expect(resolveEmitStatus(202, {})).toBe('processing');
    expect(resolveEmitStatus(200, { status: 'processando_autorizacao' })).toBe('processing');
    expect(resolveEmitStatus(200, { status: 'autorizado' })).toBe('authorized');
    expect(resolveEmitStatus(200, { status: 'cancelado' })).toBe('cancelled');
    expect(resolveEmitStatus(200, { status: 'erro_autorizacao' })).toBe('rejected');
    expect(resolveEmitStatus(200, { status: 'denegado' })).toBe('rejected');
    expect(resolveEmitStatus(422, { codigo: 'erro_validacao' })).toBe('rejected');
  });

  it('409 (ref já existe na Focus) segue processing para o polling resolver', () => {
    expect(resolveEmitStatus(409, { codigo: 'already_processed' })).toBe('processing');
  });
});

describe('resolveConsultStatus', () => {
  it('mapeia os status conhecidos da Focus', () => {
    expect(resolveConsultStatus(200, { status: 'autorizado' }, 'processing')).toEqual({
      status: 'authorized',
      error: null,
    });
    expect(resolveConsultStatus(200, { status: 'denegado' }, 'processing').status).toBe('rejected');
    expect(
      resolveConsultStatus(200, { status: 'processando_autorizacao' }, 'processing').status
    ).toBe('processing');
  });

  it('erro de token na consulta NÃO muda o status, mas devolve o erro', () => {
    const r = resolveConsultStatus(403, TOKEN_INVALIDO, 'processing');
    expect(r.status).toBeNull();
    expect(r.error).toBe(TOKEN_INVALIDO.mensagem);
  });

  it('erro de token nunca derruba um CT-e já autorizado', () => {
    expect(resolveConsultStatus(401, TOKEN_INVALIDO, 'authorized').status).toBeNull();
  });

  it('404 com linha pendente = Focus nunca recebeu → rejected', () => {
    const body = { codigo: 'nao_encontrado', mensagem: 'CTe não encontrado' };
    expect(resolveConsultStatus(404, body, 'processing')).toEqual({
      status: 'rejected',
      error: 'CTe não encontrado',
    });
    expect(resolveConsultStatus(404, body, 'sent').status).toBe('rejected');
  });

  it('404 com linha já autorizada não rebaixa o status', () => {
    const r = resolveConsultStatus(404, { mensagem: 'CTe não encontrado' }, 'authorized');
    expect(r.status).toBeNull();
    expect(r.error).toBe('CTe não encontrado');
  });

  it('erro sem mensagem usa o HTTP status', () => {
    expect(resolveConsultStatus(500, {}, 'processing').error).toBe('Focus HTTP 500');
  });

  it('resposta 2xx sem status reconhecido não muda nada', () => {
    expect(resolveConsultStatus(200, {}, 'processing')).toEqual({ status: null, error: null });
  });
});

describe('focusRejection', () => {
  it('prioriza dados da SEFAZ', () => {
    expect(
      focusRejection(200, {
        status_sefaz: '539',
        mensagem_sefaz: 'Duplicidade de CT-e',
        mensagem: 'x',
      })
    ).toEqual({ code: '539', msg: 'Duplicidade de CT-e' });
  });

  it('cai para codigo/mensagem da Focus e depois para o HTTP status', () => {
    expect(focusRejection(403, TOKEN_INVALIDO)).toEqual({
      code: 'permissao_negada',
      msg: TOKEN_INVALIDO.mensagem,
    });
    expect(focusRejection(500, {})).toEqual({ code: '500', msg: '' });
  });
});
