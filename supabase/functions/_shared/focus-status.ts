/**
 * Tradução das respostas da Focus NFe para o status de `cte_emissions`.
 *
 * Existe porque erros sem `status` no corpo (token inválido, ref inexistente,
 * pré-validação) caíam no default `processing` e prendiam a linha para sempre.
 */

export type FocusEmissionStatus = 'processing' | 'authorized' | 'cancelled' | 'rejected';

type FocusBody = Record<string, unknown>;

const KNOWN_STATUS: Record<string, FocusEmissionStatus> = {
  autorizado: 'authorized',
  cancelado: 'cancelled',
  erro_autorizacao: 'rejected',
  denegado: 'rejected',
  processando_autorizacao: 'processing',
};

function knownStatus(body: FocusBody): FocusEmissionStatus | null {
  return KNOWN_STATUS[String(body?.status ?? '')] ?? null;
}

function focusMessage(body: FocusBody): string {
  return String(body?.mensagem_sefaz ?? body?.mensagem ?? '');
}

/** Status da emissão logo após o POST /v2/cte. */
export function resolveEmitStatus(httpStatus: number, body: FocusBody): FocusEmissionStatus {
  const known = knownStatus(body);
  if (known) return known;
  if (httpStatus === 202) return 'processing';
  // 409 = ref já existe na Focus; o polling de consulta traz o status real.
  if (httpStatus === 409) return 'processing';
  // Sem `status` e com HTTP de erro ou `codigo`: a Focus não aceitou o documento.
  if (httpStatus >= 400 || body?.codigo) return 'rejected';
  return 'processing';
}

/**
 * Status após GET /v2/cte/<ref>.
 * `status: null` = não alterar a linha. `error` = mensagem para mostrar ao usuário.
 *
 * Falha de consulta (token, 5xx) nunca altera o status: o documento pode estar
 * autorizado na SEFAZ mesmo com a consulta quebrada. A exceção é o 404 em linha
 * ainda pendente, que prova que a Focus nunca recebeu a emissão.
 */
export function resolveConsultStatus(
  httpStatus: number,
  body: FocusBody,
  currentStatus: string
): { status: FocusEmissionStatus | null; error: string | null } {
  const known = knownStatus(body);
  if (known) return { status: known, error: null };
  if (httpStatus < 400) return { status: null, error: null };

  const error = focusMessage(body) || `Focus HTTP ${httpStatus}`;
  const pending = currentStatus === 'sent' || currentStatus === 'processing';
  if (httpStatus === 404 && pending) return { status: 'rejected', error };
  return { status: null, error };
}

/** Código e mensagem de rejeição: SEFAZ primeiro, depois Focus, depois HTTP. */
export function focusRejection(httpStatus: number, body: FocusBody): { code: string; msg: string } {
  return {
    code: String(body?.codigo_status ?? body?.status_sefaz ?? body?.codigo ?? httpStatus),
    msg: focusMessage(body),
  };
}
