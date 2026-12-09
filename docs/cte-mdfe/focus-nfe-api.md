# API Focus NFe no Vectra Hub

Referência para desenvolvimento e operação. Portal da Focus NFe v2.0 consultado em 09/12/2026. Código do Vectra Hub conferido em `main`, commit `30c6428`.

- [Ambientes e credenciais](#ambientes-e-credenciais)
- [Integração existente no Vectra Hub](#integração-existente-no-vectra-hub)
- [CT-e e MDF-e no operacional](#ct-e-e-mdf-e-no-operacional)
- [Outras superfícies da Focus](#outras-superfícies-da-focus)
- [Estados, erros e retentativas](#estados-erros-e-retentativas)
- [Webhooks e documentos fiscais](#webhooks-e-documentos-fiscais)
- [Validação em homologação](#validação-em-homologação)
- [Catálogo da API Focus NFe](#catálogo-da-api-focus-nfe)
- [Guias oficiais complementares](#guias-oficiais-complementares)

A Focus recebe os dados fiscais, faz a assinatura digital e se comunica com o órgão autorizador. No Hub, a integração existente cobre CT-e e MDF-e pelo backend Supabase. A inclusão de um produto no catálogo indica disponibilidade na referência pública da Focus. Para usá-lo, confirme a habilitação do emissor e os requisitos do produto e do ambiente. [Introdução da Focus](https://doc.focusnfe.com.br/reference/introducao)

## Ambientes e credenciais

| Ambiente | URL base da Focus | Efeito | Token no Hub |
| --- | --- | --- | --- |
| Homologação | `https://homologacao.focusnfe.com.br` | Emissão de teste sem validade fiscal | `FOCUS_NFE_TOKEN_HOMOLOG` |
| Produção | `https://api.focusnfe.com.br` | Emissão com validade fiscal após autorização | `FOCUS_NFE_TOKEN_PROD` |

A API usa HTTP Basic com o token como usuário e senha vazia. O valor do cabeçalho é `Basic BASE64(token:)`. Em chamadas JSON, envie `Content-Type: application/json` quando houver corpo e peça `Accept: application/json` nas operações com resposta JSON. Use HTTPS e mantenha o token somente no backend. [Ambientes](https://doc.focusnfe.com.br/reference/ambiente) · [Autenticação](https://doc.focusnfe.com.br/reference/autenticacao)

No Hub, `FOCUS_NFE_AMBIENTE` aceita `homolog` ou `prod` e o cliente usa `homolog` por padrão. Os tokens e o segredo do webhook pertencem aos secrets das Edge Functions. Preserve a separação entre os projetos Supabase, os tokens e os destinos dos webhooks dos dois ambientes. Passe pelo backend para qualquer operação acionada pelo frontend. [Cliente da Focus](../../supabase/functions/_shared/focus-client.ts) · [Documentação das Edge Functions](../api.md)

Exemplo somente de leitura em homologação, usando uma referência existente no ambiente de teste. Carregue `FOCUS_NFE_TOKEN_HOMOLOG` no shell por um mecanismo seguro.

```bash
: "${FOCUS_NFE_TOKEN_HOMOLOG:?Carregue o token de homologação}"
ref="VECTRATESTE001"
curl --silent --show-error --include --max-time 20 \
  --user "${FOCUS_NFE_TOKEN_HOMOLOG}:" \
  --header "Accept: application/json" \
  "https://homologacao.focusnfe.com.br/v2/cte/${ref}?completa=1"
```

A opção `completa=1` pede os dados completos, quando disponíveis. O resultado pode conter dados fiscais. Use uma referência fictícia ou de um documento exclusivo de homologação e limite o acesso à saída. [Consulta de CT-e](https://doc.focusnfe.com.br/reference/consultar_cte_cte_os)

## Integração existente no Vectra Hub

| Função ou componente | Papel |
| --- | --- |
| [`emit-cte`](../../supabase/functions/emit-cte/index.ts) e [`cte-mapper.ts`](../../supabase/functions/_shared/cte-mapper.ts) | Montam e enviam CT-e com dados da operação, cadastro do emitente, partes, trechos, valores e documentos da carga. |
| [`manage-cte`](../../supabase/functions/manage-cte/index.ts) | Consulta, cancelamento e carta de correção do CT-e. |
| [`emit-mdfe`](../../supabase/functions/emit-mdfe/index.ts) e [`mdfe-mapper.ts`](../../supabase/functions/_shared/mdfe-mapper.ts) | Compõem o MDF-e com os CT-es vinculados à viagem e dados rodoviários. |
| [`manage-mdfe`](../../supabase/functions/manage-mdfe/index.ts) | Consulta, cancelamento e encerramento do manifesto. O encerramento tem integração com CIOT Online quando configurada. |
| [`focus-client.ts`](../../supabase/functions/_shared/focus-client.ts) e [`focus-status.ts`](../../supabase/functions/_shared/focus-status.ts) | Cliente HTTP da Focus e normalização de status de CT-e. |
| [`focus-webhook`](../../supabase/functions/focus-webhook/index.ts) | Recebe notificações, atualiza CT-e ou MDF-e e espelha XML e PDF de documentos autorizados. |
| [Schema fiscal do Hub](../../supabase/migrations/20260731000000_cte_mdfe_emissions_schema.sql) | Persistência em `cte_emissions`, `mdfe_emissions` e `mdfe_cte_link`, com sequências de numeração por ambiente. |
| [CIOT](../CIOT/MODELO-DOMINIO-CIOT.md) | Fluxo do prestador de CIOT. Dados aplicáveis são usados na montagem do MDF-e. |

```mermaid
flowchart TD
    A["Operacional"] --> B["Edge Functions"]
    B --> C["Focus NFe"]
    B --> E["Supabase"]
    C --> D["Órgão autorizador"]
    C --> F["focus-webhook"]
    F --> E
```

### Referência, chave e número

- `ref` é a identidade da emissão na Focus no escopo do token e é usada para consultar o documento. Mantenha a referência desde a primeira tentativa de envio até a conciliação.
- A chave fiscal identifica o documento autorizado. Série e número pertencem à numeração fiscal. Persista esses campos junto da referência e do ambiente.
- Para novas emissões, a Focus orienta compor a `ref` apenas com letras e números, sem espaços, acentos ou pontuação. Hoje, `buildCteRef` e `buildMdfeRef` inserem hífens, o que diverge do formato documentado. Ao adequar os mapeadores, valide o novo formato em homologação e preserve a `ref` original para consultar ou conciliar emissões já registradas. [Formato da referência na Focus](https://doc.focusnfe.com.br/reference/referencia)
- Uma referência já autorizada fica vinculada ao documento mesmo após cancelamento. Após rejeição confirmada, a Focus geralmente permite corrigir e reenviar com a mesma referência. Preserve o histórico e confira as regras do fluxo do Hub antes de gerar nova tentativa. [Referência da Focus](https://doc.focusnfe.com.br/reference/referencia) · [Mapper CT-e](../../supabase/functions/_shared/cte-mapper.ts) · [Mapper MDF-e](../../supabase/functions/_shared/mdfe-mapper.ts)

## CT-e e MDF-e no operacional

### CT-e

1. Identifique a OS e a rota de emissão do embarcador. O fluxo do Hub verifica `emit_cte_via` antes de emitir pela Focus.
2. Monte o payload pelo mapper. Valide cadastro fiscal e endereço do emitente, papéis das partes, municípios e UFs da prestação, documentação da carga, CFOP, valores, tributos e o modal. Use os campos requeridos pelo cenário e pelo ambiente. O guia do endpoint traz os leiautes por modal.
3. Emita por `POST /v2/cte?ref={ref}`. O CT-e convencional entra em processamento assíncrono após a pré-validação. Consulte `GET /v2/cte/{referencia}` e acompanhe a autorização pelo webhook.
4. Após autorização, vincule à operação a chave, o protocolo, o XML e o DACTE. Cancelamento e carta de correção são ações fiscais com critérios no contrato de cada endpoint. [Emissão de CT-e](https://doc.focusnfe.com.br/reference/emitir_cte) · [Cancelar CT-e](https://doc.focusnfe.com.br/reference/cancelar_cte_cte_os) · [Carta de correção](https://doc.focusnfe.com.br/reference/carta_correcao_cte_cte_os)

CT-e OS e CT-e Simplificado têm rotas de emissão próprias e processamento síncrono. A Focus descreve consulta, cancelamento e carta de correção nas rotas da família `/v2/cte/{referencia}`. Interprete o corpo da resposta, inclusive quando o HTTP indicar uma requisição aceita ou processada. [CT-e OS](https://doc.focusnfe.com.br/reference/emitir_cte_os) · [CT-e Simplificado](https://doc.focusnfe.com.br/reference/emitir_cte_simp)

### MDF-e

1. Componha a viagem com os documentos autorizados aplicáveis e seus municípios. Valide percurso, UFs, veículo, condutor, RNTRC e seguro. Confira os grupos de proprietário, pagamento do frete, CIOT e vale-pedágio conforme o cenário da operação e o leiaute.
2. Emita por `POST /v2/mdfe?ref={ref}`. O processamento é normalmente assíncrono, com opção síncrona na configuração da Focus. Consulte `GET /v2/mdfe/{referencia}` e vincule os artefatos após autorização.
3. Use `POST /v2/mdfe/{referencia}/encerrar` para o encerramento da viagem. O cliente do Hub envia `data`, `sigla_uf` e `nome_municipio`. Confira a confirmação fiscal antes de considerar o manifesto encerrado. Use a operação de cancelamento quando o cenário fiscal permitir. [Emissão de MDF-e](https://doc.focusnfe.com.br/reference/emitir_mdfe) · [Encerramento](https://doc.focusnfe.com.br/reference/encerrar_mdfe) · [Cancelamento](https://doc.focusnfe.com.br/reference/cancelar_mdfe)

## Outras superfícies da Focus

| Superfície | Como consultar o contrato |
| --- | --- |
| NF-e, NFC-e, NFCom, DC-e, NF-e ABI e NFGás | Cada produto tem leiaute, eventos, estados e opções de processamento próprios. NFGás aparece como beta no portal. [Documentos fiscais](#documentos-fiscais) |
| NFS-e municipal e NFS-e Nacional | Confirme o sistema autorizador e o credenciamento do emitente. Para integrações municipais, consulte a disponibilidade, a lista de serviços, os códigos tributários e o JSON de exemplo por código IBGE. [Cenários de NFS-e](https://doc.focusnfe.com.br/docs/nfse-os-tres-cenarios-de-emissao) · [Municípios](https://doc.focusnfe.com.br/reference/municipios) |
| CT-e, NF-e e NFS-e Nacional recebidos | As listagens usam `versao` e até 100 documentos por resposta. Conclua a gravação da página antes de avançar o cursor com `X-Max-Version`. Controle o cursor por CNPJ e família documental. Para NF-e recebida, o XML completo pode depender da manifestação. [CT-e recebido](https://doc.focusnfe.com.br/reference/consultar_ctes_recebidas) · [NF-e recebida](https://doc.focusnfe.com.br/reference/consultar_nfes_recebidas) · [NFS-e Nacional recebida](https://doc.focusnfe.com.br/reference/consultar_nfsen_recebidas) |
| Empresas | A API oficial de gestão de empresas opera em produção. As operações de criação e atualização aceitam `dry_run=1` para simulação. Os retornos podem conter tokens. Trate-os como dados sigilosos. [Empresas](https://doc.focusnfe.com.br/reference/empresas) |
| Comunicador Offline | Aplicação desktop para NFC-e. O contrato HTTP local se aplica a partir da build 3.0.0 e usa o endereço local configurado. [Comunicador Offline](https://doc.focusnfe.com.br/reference/comunicador) |
| APIs acessórias | Consultas de CEP, CFOP, CNAE, CNPJ, municípios e NCM. Verifique os filtros e a disponibilidade no contrato de cada rota antes de incorporar os dados ao cadastro. [APIs acessórias](#apis-acessórias) |

## Estados, erros e retentativas

Persista o HTTP retornado, o `status` do corpo e, quando presentes, `status_sefaz`, `mensagem_sefaz` e `codigo`. Use o contrato de cada documento para interpretar os campos e mantenha a referência disponível para conciliação.

| Sinal recebido | Tratamento operacional |
| --- | --- |
| `processando_autorizacao` | Mantenha a emissão pendente e aguarde webhook ou consulta espaçada. |
| `autorizado` | Persista chave, protocolo e arquivos. Libere o documento às etapas que exigem autorização. |
| `erro_autorizacao` ou `denegado` | Registre código e motivo fiscal. Revise com o responsável antes de uma nova ação. O normalizador de CT-e mapeia ambos para `rejected`. |
| `cancelado` | Persista o evento de cancelamento e mantenha os artefatos e a trilha. |
| HTTP 400, 415 ou 422 | Consulte o corpo para corrigir formato, dados ou permissão conforme o contrato. |
| HTTP 401 ou 403 | Confira ambiente, token e permissão da empresa. |
| HTTP 404 em consulta | Confirme o produto, a referência, o ambiente e o token usados na submissão. O normalizador de CT-e rejeita uma linha ainda pendente ao receber 404. |
| HTTP 409 | Consulte a referência existente para diferenciar processamento em curso de documento já autorizado. |
| HTTP 429 | Reduza a concorrência por token e use espera progressiva. A Focus documenta 100 requisições por minuto por token como limite padrão. |
| Timeout, falha de rede ou HTTP 5xx | Trate o resultado de uma escrita como incerto. Consulte a mesma referência antes de decidir sobre um novo envio. |

O cliente atual tem até duas retentativas por falha de rede ou HTTP 5xx, inclusive nas mutações. Para mudanças nesse fluxo, valide o cenário em que a Focus registra o documento antes de a resposta chegar ao Hub. Confirme ainda que uma consulta ou notificação atrasada preserve estados fiscais já confirmados. [Cliente](../../supabase/functions/_shared/focus-client.ts) · [Normalizador de CT-e](../../supabase/functions/_shared/focus-status.ts) · [Rate limit](https://doc.focusnfe.com.br/docs/cuidado-com-o-rate-limit) · [Emissões assíncronas](https://doc.focusnfe.com.br/docs/cuidados-na-emissao-de-documentos-assincronos)

## Webhooks e documentos fiscais

Cadastre um gatilho por evento, com destino do ambiente correto e o CNPJ cadastrado, conforme o contrato. Para CT-e e MDF-e, os eventos são `cte` e `mdfe`. O cadastro usa `POST /v2/hooks`, com `event`, `url` e, para autenticação, `authorization_header` e `authorization`. No Hub, o nome padrão é `X-Focus-Auth`, configurável em `FOCUS_WEBHOOK_HEADER`, e o valor esperado vem de `FOCUS_WEBHOOK_SECRET`. A função valida o CNPJ quando `VECTRA_CNPJ` contém o valor configurado e identifica CT-e pelo modelo `57` e MDF-e pelo `58`. [Webhooks da Focus](https://doc.focusnfe.com.br/docs/webhooks) · [Cadastro do webhook](https://doc.focusnfe.com.br/reference/criar_webhook) · [Webhook no Hub](../../supabase/functions/focus-webhook/index.ts)

A Focus documenta retentativas automáticas por até 48 horas em caso de falha de entrega. Para recuperar notificações perdidas, consulte o status ou use a operação de reenvio do documento. Ao evoluir a função, confirme o recebimento depois de registrar duravelmente o evento e trate duplicidade e ordem de chegada. No código atual, o webhook atualiza as emissões pela `ref` e tenta espelhar os anexos durante a requisição. [Retentativas de webhook](https://doc.focusnfe.com.br/docs/utilizando-webhooks) · [Reenvio de CT-e](https://doc.focusnfe.com.br/reference/reenviar_hook_cte_cte_os) · [Reenvio de MDF-e](https://doc.focusnfe.com.br/reference/reenviar_hook_mdfe)

O XML autorizado, os XMLs dos eventos e os PDFs de representação têm funções diferentes no arquivo fiscal. Guarde o vínculo com o documento, a chave e o protocolo. A migração do Hub cria buckets privados para XML e PDF de CT-e e MDF-e. A API de backups da Focus lista cópias por CNPJ e o portal informa cobertura para NF-e, NFC-e, NFCom, CT-e e MDF-e. [Buckets do Hub](../../supabase/migrations/20260731000002_cte_mdfe_storage_buckets.sql) · [Backups da Focus](https://doc.focusnfe.com.br/reference/backups)

## Validação em homologação

- [ ] Confirmar projeto Supabase isolado, ambiente Focus `homolog` e token correspondente.
- [ ] Conferir empresa emissora, credenciamento, certificado e documentos habilitados. Validar leiautes com o cenário fiscal de teste.
- [ ] Usar uma OS de homologação com emitente, veículo, condutor e dados de carga apropriados. Preparar cenários com uma e com múltiplas OS quando aplicável ao MDF-e.
- [ ] Acompanhar CT-e e MDF-e de ponta a ponta, da submissão à autorização, e conferir o vínculo de chave, protocolo, XML, DACTE e DAMDFE.
- [ ] Validar falhas de schema, rejeição fiscal, credencial inválida, timeout, conflito de referência, limite de chamadas e reenvio de webhook.
- [ ] Repetir uma notificação e simular entrega fora de ordem. Conferir o estado final, o arquivamento e as ações derivadas.
- [ ] Testar carta de correção e cancelamento de CT-e, cancelamento e encerramento de MDF-e em documentos de teste distintos, conforme as precondições de cada ação. Conferir o fluxo de CIOT quando habilitado.

O repositório contém um [script de smoke](../../scripts/smoke-cte-mdfe-homolog.ts). As flags `--live-cte` e `--live-mdfe` chamam as Edge Functions do projeto apontado pelo ambiente do script. Confirme o alvo e a configuração efetiva dessas funções antes de habilitar as flags. Os resultados do script podem incluir dados fiscais e devem ficar fora do GitHub.

Para atualizar este guia, compare o [índice oficial](https://doc.focusnfe.com.br/llms.txt) com as tabelas e confira a especificação OpenAPI nas páginas de operação. Revise também os vínculos com o código do Hub após mudanças nos fluxos fiscais.
## Catálogo da API Focus NFe

O índice oficial lista 135 operações. As tabelas usam o método, a rota e os códigos HTTP declarados no OpenAPI de cada página. A URL base entra antes das rotas relativas. Os parâmetros de consulta obrigatórios aparecem na rota e os parâmetros opcionais estão na referência da operação.

A página de cada operação contém o esquema, os parâmetros, os corpos de exemplo, os retornos e os links para os leiautes completos, quando disponíveis. Os códigos HTTP listados descrevem o contrato publicado de cada operação.

### Conceitos iniciais

- [Introdução](https://doc.focusnfe.com.br/reference/introducao)
- [Ambiente](https://doc.focusnfe.com.br/reference/ambiente)
- [Autenticação](https://doc.focusnfe.com.br/reference/autenticacao)
- [Referência](https://doc.focusnfe.com.br/reference/referencia)

### Documentos Fiscais


#### CTe/CTeOs

[Visão geral de CTe/CTeOs](https://doc.focusnfe.com.br/reference/ctecteos)

| Operação | Método | Rota | HTTP na especificação |
| --- | --- | --- | --- |
| [Emitir CTe](https://doc.focusnfe.com.br/reference/emitir_cte) | `POST` | `/v2/cte?ref={ref}` | 202, 400, 401, 409, 422 |
| [Emitir CT-e OS](https://doc.focusnfe.com.br/reference/emitir_cte_os) | `POST` | `/v2/cte_os?ref={ref}` | 202, 400, 401, 409, 422 |
| [Emitir CT-e Simplificado](https://doc.focusnfe.com.br/reference/emitir_cte_simp) | `POST` | `/v2/cte_simp?ref={ref}` | 202, 400, 401, 409, 422 |
| [Consultar](https://doc.focusnfe.com.br/reference/consultar_cte_cte_os) | `GET` | `/v2/cte/{referencia}` | 200, 401, 404 |
| [Cancelar](https://doc.focusnfe.com.br/reference/cancelar_cte_cte_os) | `DELETE` | `/v2/cte/{referencia}` | 200, 400, 401, 404, 415 |
| [Carta de correção](https://doc.focusnfe.com.br/reference/carta_correcao_cte_cte_os) | `POST` | `/v2/cte/{referencia}/carta_correcao` | 200, 400, 401, 404 |
| [Emitir Evento](https://doc.focusnfe.com.br/reference/emitir_evento_cte) | `POST` | `/v2/cte/{referencia}/evento` | 200, 400, 401, 404, 422 |
| [Cancelar evento](https://doc.focusnfe.com.br/reference/cancelar_evento_cte) | `DELETE` | `/v2/cte/{referencia}/evento` | 200, 400, 401, 404, 422 |
| [Solicitar reenvio de notificação](https://doc.focusnfe.com.br/reference/reenviar_hook_cte_cte_os) | `POST` | `/v2/cte/{referencia}/hook` | 200 |

#### DCe

[Visão geral de DCe](https://doc.focusnfe.com.br/reference/dce)

| Operação | Método | Rota | HTTP na especificação |
| --- | --- | --- | --- |
| [Emitir](https://doc.focusnfe.com.br/reference/emitir_dce) | `POST` | `/v2/dce?ref={ref}` | 201, 401, 403 |
| [Consultar](https://doc.focusnfe.com.br/reference/consultar_dce) | `GET` | `/v2/dce/{referencia}` | 200, 401, 404 |
| [Cancelar](https://doc.focusnfe.com.br/reference/cancelar_dce) | `DELETE` | `/v2/dce/{referencia}` | 200, 400, 401, 404, 415 |
| [Solicitar reenvio de notificação](https://doc.focusnfe.com.br/reference/reenviar_hook_dce) | `POST` | `/v2/dce/{referencia}/hook` | 200 |

#### NFe ABI

[Visão geral de NFe ABI](https://doc.focusnfe.com.br/reference/nfabi)

| Operação | Método | Rota | HTTP na especificação |
| --- | --- | --- | --- |
| [Emitir](https://doc.focusnfe.com.br/reference/emitir_nfabi) | `POST` | `/v2/nfabi?ref={ref}` | 201, 202, 400, 401, 403, 409, 415, 422 |
| [Consultar](https://doc.focusnfe.com.br/reference/consultar_nfabi) | `GET` | `/v2/nfabi/{referencia}` | 200, 401, 404 |
| [Cancelar](https://doc.focusnfe.com.br/reference/cancelar_nfabi) | `DELETE` | `/v2/nfabi/{referencia}` | 200, 400, 401, 404, 415, 422 |
| [Solicitar reenvio de notificação](https://doc.focusnfe.com.br/reference/reenviar_hook_nfabi) | `POST` | `/v2/nfabi/{referencia}/hook` | 200, 401, 404 |

#### MDFe

[Visão geral de MDFe](https://doc.focusnfe.com.br/reference/mdfe)

| Operação | Método | Rota | HTTP na especificação |
| --- | --- | --- | --- |
| [Emitir](https://doc.focusnfe.com.br/reference/emitir_mdfe) | `POST` | `/v2/mdfe?ref={ref}` | 202, 400, 401, 409, 422 |
| [Consultar](https://doc.focusnfe.com.br/reference/consultar_mdfe) | `GET` | `/v2/mdfe/{referencia}` | 200, 401, 404 |
| [Cancelar](https://doc.focusnfe.com.br/reference/cancelar_mdfe) | `DELETE` | `/v2/mdfe/{referencia}` | 200, 400, 401, 404, 415 |
| [Incluir um condutor](https://doc.focusnfe.com.br/reference/incluir_condutor_mdfe) | `POST` | `/v2/mdfe/{referencia}/inclusao_condutor` | 200, 400, 401, 404 |
| [Incluir um DFe](https://doc.focusnfe.com.br/reference/incluir_dfe_mdfe) | `POST` | `/v2/mdfe/{referencia}/inclusao_dfe` | 200, 400, 401, 404 |
| [Encerrar](https://doc.focusnfe.com.br/reference/encerrar_mdfe) | `POST` | `/v2/mdfe/{referencia}/encerrar` | 200, 400, 401, 404, 422 |
| [Solicitar reenvio de notificação](https://doc.focusnfe.com.br/reference/reenviar_hook_mdfe) | `POST` | `/v2/mdfe/{referencia}/hook` | 200 |

#### NFCom

[Visão geral de NFCom](https://doc.focusnfe.com.br/reference/nfcom)

| Operação | Método | Rota | HTTP na especificação |
| --- | --- | --- | --- |
| [Emitir](https://doc.focusnfe.com.br/reference/emitir_nfcom) | `POST` | `/v2/nfcom?ref={ref}` | 202, 401, 403 |
| [Consultar](https://doc.focusnfe.com.br/reference/consultar_nfcom) | `GET` | `/v2/nfcom/{referencia}` | 200, 401, 404 |
| [Cancelar](https://doc.focusnfe.com.br/reference/cancelar_nfcom) | `DELETE` | `/v2/nfcom/{referencia}` | 200, 400, 401, 404, 415 |
| [Solicitar reenvio de notificação](https://doc.focusnfe.com.br/reference/reenviar_hook_nfcom) | `POST` | `/v2/nfcom/{referencia}/hook` | 200 |

#### NFCe

[Visão geral de NFCe](https://doc.focusnfe.com.br/reference/nfce)

| Operação | Método | Rota | HTTP na especificação |
| --- | --- | --- | --- |
| [Emitir](https://doc.focusnfe.com.br/reference/emitir_nfce) | `POST` | `/v2/nfce?ref={ref}` | 201, 400, 401, 403, 415, 422 |
| [Consultar](https://doc.focusnfe.com.br/reference/consultar_nfce) | `GET` | `/v2/nfce/{referencia}` | 200, 401, 403, 404 |
| [Cancelar](https://doc.focusnfe.com.br/reference/cancelar_nfce) | `DELETE` | `/v2/nfce/{referencia}` | 200, 400, 401, 403, 404, 415, 422 |
| [Enviar NFC-e por email](https://doc.focusnfe.com.br/reference/enviar_nfce_email) | `POST` | `/v2/nfce/{referencia}/email` | 200, 400, 401, 403, 404, 415 |
| [Inutilizar numeração](https://doc.focusnfe.com.br/reference/inutilizar_numeracao_nfce) | `POST` | `/v2/nfce/inutilizacao` | 200, 400, 401, 403, 415, 422 |
| [Consultar inutilizações](https://doc.focusnfe.com.br/reference/consultar_inutilizacoes_nfce) | `GET` | `/v2/nfce/inutilizacoes` | 200, 400, 401 |
| [Registrar Conciliação Financeira (ECONF)](https://doc.focusnfe.com.br/reference/registrar_econf_nfce) | `POST` | `/v2/nfce/{referencia}/econf` | 200, 400, 401, 403, 404, 415, 422 |
| [Consultar ECONF](https://doc.focusnfe.com.br/reference/consultar_econf_nfce) | `GET` | `/v2/nfce/{referencia}/econf/{numero_protocolo}` | 200, 401, 403, 404 |
| [Cancelar ECONF](https://doc.focusnfe.com.br/reference/cancelar_econf_nfce) | `DELETE` | `/v2/nfce/{referencia}/econf/{numero_protocolo}` | 200, 401, 403, 404, 422 |

#### NFe

[Visão geral de NFe](https://doc.focusnfe.com.br/reference/nfe)

| Operação | Método | Rota | HTTP na especificação |
| --- | --- | --- | --- |
| [Emitir](https://doc.focusnfe.com.br/reference/emitir_nfe) | `POST` | `/v2/nfe?ref={ref}` | 201, 202, 400, 401, 415, 422 |
| [Consultar](https://doc.focusnfe.com.br/reference/consultar_nfe) | `GET` | `/v2/nfe/{referencia}` | 200, 401, 404 |
| [Cancelar](https://doc.focusnfe.com.br/reference/cancelar_nfe) | `DELETE` | `/v2/nfe/{referencia}` | 200, 400, 401, 404, 415, 422 |
| [Emitir Carta de Correção](https://doc.focusnfe.com.br/reference/emitir_carta_correcao) | `POST` | `/v2/nfe/{referencia}/carta_correcao` | 200, 400, 401, 404, 415 |
| [Registrar Ator Interessado](https://doc.focusnfe.com.br/reference/emitir_evento_ator_interessado) | `POST` | `/v2/nfe/{referencia}/ator_interessado` | 200, 400, 401, 404, 415 |
| [Registrar Insucesso na Entrega](https://doc.focusnfe.com.br/reference/emitir_evento_insucesso_entrega) | `POST` | `/v2/nfe/{referencia}/insucesso_entrega` | 200, 400, 401, 404, 415 |
| [Cancelar Insucesso na Entrega](https://doc.focusnfe.com.br/reference/cancelar_evento_insucesso_entrega) | `DELETE` | `/v2/nfe/{referencia}/insucesso_entrega` | 200, 400, 401, 404, 415, 422 |
| [Enviar NFe por Email](https://doc.focusnfe.com.br/reference/enviar_email_nfe) | `POST` | `/v2/nfe/{referencia}/email` | 200, 400, 401, 404, 415 |
| [Inutilizar Numeração](https://doc.focusnfe.com.br/reference/inutilizar_numeracao) | `POST` | `/v2/nfe/inutilizacao` | 200, 400, 401, 404, 415, 422 |
| [Consultar Inutilizações](https://doc.focusnfe.com.br/reference/consultar_inutilizacoes) | `GET` | `/v2/nfe/inutilizacoes` | 200, 400, 401 |
| [Importar NFe](https://doc.focusnfe.com.br/reference/importar_nfe) | `POST` | `/v2/nfe/importacao` | 200, 400, 401, 415 |
| [DANFe Etiqueta HTML](https://doc.focusnfe.com.br/reference/danfe_etiqueta_html) | `GET` | `/v2/nfe/{referencia}/danfe_etiqueta.html` | 200, 401, 404 |
| [DANFe Etiqueta PDF](https://doc.focusnfe.com.br/reference/danfe_etiqueta_pdf) | `GET` | `/v2/nfe/{referencia}/danfe_etiqueta.pdf` | 200, 401, 404 |
| [Pré-visualização de DANFe](https://doc.focusnfe.com.br/reference/previsualizar_danfe) | `POST` | `/v2/nfe/danfe` | 200, 401 |
| [Registrar Conciliação Financeira (ECONF)](https://doc.focusnfe.com.br/reference/emitir_evento_econf) | `POST` | `/v2/nfe/{referencia}/econf` | 200, 400, 401, 404, 415, 422 |
| [Consultar Conciliação Financeira (ECONF)](https://doc.focusnfe.com.br/reference/consultar_evento_econf) | `GET` | `/v2/nfe/{referencia}/econf/{numero_protocolo}` | 200, 401, 404 |
| [Cancelar Conciliação Financeira (ECONF)](https://doc.focusnfe.com.br/reference/cancelar_evento_econf) | `DELETE` | `/v2/nfe/{referencia}/econf/{numero_protocolo}` | 200, 400, 401, 404, 422 |
| [Emitir Evento](https://doc.focusnfe.com.br/reference/emitir_evento_nfe) | `POST` | `/v2/nfe/{referencia}/evento` | 200, 400, 422 |
| [Cancelar evento](https://doc.focusnfe.com.br/reference/cancelar_evento_nfe) | `DELETE` | `/v2/nfe/{referencia}/evento` | 200, 400, 422 |
| [Solicitar reenvio de notificação de NFe](https://doc.focusnfe.com.br/reference/reenviar_hook_nfe) | `POST` | `/v2/nfe/{referencia}/hook` | 200 |

#### NFGás (Beta)

[Visão geral de NFGás (Beta)](https://doc.focusnfe.com.br/reference/nfgas)

| Operação | Método | Rota | HTTP na especificação |
| --- | --- | --- | --- |
| [Emitir](https://doc.focusnfe.com.br/reference/emitir_nfgas) | `POST` | `/v2/nfgas?ref={ref}` | 202, 401, 403 |
| [Consultar](https://doc.focusnfe.com.br/reference/consultar_nfgas) | `GET` | `/v2/nfgas/{referencia}` | 200, 401, 404 |
| [Cancelar](https://doc.focusnfe.com.br/reference/cancelar_nfgas) | `DELETE` | `/v2/nfgas/{referencia}` | 200, 400, 401, 404, 415 |
| [Solicitar reenvio de notificação](https://doc.focusnfe.com.br/reference/reenviar_hook_nfgas) | `POST` | `/v2/nfgas/{referencia}/hook` | 200 |

#### NFSe

[Visão geral de NFSe](https://doc.focusnfe.com.br/reference/nfse)

| Operação | Método | Rota | HTTP na especificação |
| --- | --- | --- | --- |
| [Emitir](https://doc.focusnfe.com.br/reference/emitir_nfse) | `POST` | `/v2/nfse?ref={ref}` | 201, 400, 401, 422 |
| [Consultar](https://doc.focusnfe.com.br/reference/consultar_nfse) | `GET` | `/v2/nfse/{referencia}` | 200, 404 |
| [Cancelar](https://doc.focusnfe.com.br/reference/cancelar_nfse) | `DELETE` | `/v2/nfse/{referencia}` | 200, 400, 404 |
| [Reenviar email](https://doc.focusnfe.com.br/reference/reenviar_email_nfse) | `POST` | `/v2/nfse/{referencia}/email` | 200, 404 |
| [Solicitar reenvio de notificação](https://doc.focusnfe.com.br/reference/reenviar_hook_nfse) | `POST` | `/v2/nfse/{referencia}/hook` | 200 |

#### NFSe Nacional

[Visão geral de NFSe Nacional](https://doc.focusnfe.com.br/reference/nfse-nacional)

| Operação | Método | Rota | HTTP na especificação |
| --- | --- | --- | --- |
| [Emitir](https://doc.focusnfe.com.br/reference/emitir_dps_nacional) | `POST` | `/v2/nfsen?ref={ref}` | 202, 400, 401, 422 |
| [Consultar](https://doc.focusnfe.com.br/reference/consultar_nfse_nacional) | `GET` | `/v2/nfsen/{referencia}` | 200, 404 |
| [Cancelar](https://doc.focusnfe.com.br/reference/cancelar_nfse_nacional) | `DELETE` | `/v2/nfsen/{referencia}` | 200, 404 |
| [Reenviar email](https://doc.focusnfe.com.br/reference/reenviar_email_nfsen) | `POST` | `/v2/nfsen/{referencia}/email` | 200, 404 |
| [Solicitar reenvio de notificação](https://doc.focusnfe.com.br/reference/reenviar_hook_nfsen) | `POST` | `/v2/nfsen/{referencia}/hook` | 200 |

### Documentos Recebidos


#### CTe Recebidas

[Visão geral de CTe Recebidas](https://doc.focusnfe.com.br/reference/cte-recebidas)

| Operação | Método | Rota | HTTP na especificação |
| --- | --- | --- | --- |
| [Consultar](https://doc.focusnfe.com.br/reference/consultar_ctes_recebidas) | `GET` | `/v2/ctes_recebidas?cnpj={cnpj}` | 200, 400, 401, 404 |
| [Consultar por chave](https://doc.focusnfe.com.br/reference/consultar_cte_recebida_individual) | `GET` | `/v2/ctes_recebidas/{chave}` | 200, 401, 404 |
| [Consulta em formato JSON](https://doc.focusnfe.com.br/reference/consultar_cte_recebida_individual_json) | `GET` | `/v2/ctes_recebidas/{chave}.json` | 200, 401, 404 |
| [Baixar o XML](https://doc.focusnfe.com.br/reference/consultar_cte_recebida_individual_xml) | `GET` | `/v2/ctes_recebidas/{chave}.xml` | 200, 401, 404 |
| [Baixar o DACTe](https://doc.focusnfe.com.br/reference/consultar_cte_recebida_individual_pdf) | `GET` | `/v2/ctes_recebidas/{chave}.pdf` | 200, 401, 404 |
| [Baixar o XML de cancelamento](https://doc.focusnfe.com.br/reference/consultar_cte_recebida_cancelamento_xml) | `GET` | `/v2/ctes_recebidas/{chave}/cancelamento.xml` | 200, 401, 404 |
| [Baixar o XML de carta de correção](https://doc.focusnfe.com.br/reference/consultar_cte_recebida_carta_correcao_xml) | `GET` | `/v2/ctes_recebidas/{chave}/carta_correcao.xml` | 200, 401, 404 |
| [Informar desacordo](https://doc.focusnfe.com.br/reference/informar_desacordo_cte_recebida) | `POST` | `/v2/ctes_recebidas/{chave}/desacordo` | 200, 400, 401, 403, 404, 415 |
| [Consultar desacordo](https://doc.focusnfe.com.br/reference/consultar_desacordo_cte) | `GET` | `/v2/ctes_recebidas/{chave}/desacordo` | 200, 401, 404 |
| [Solicitar reenvio de notificação](https://doc.focusnfe.com.br/reference/reenviar_hook_cte_recebida) | `POST` | `/v2/ctes_recebidas/{chave}/hook` | 200 |
| [Evento](https://doc.focusnfe.com.br/reference/emitir_evento_ctes_recebidas) | `POST` | `/v2/ctes_recebidas/{chave}/evento` | 200, 400, 401, 404, 422 |

#### NFe Recebidas

[Visão geral de NFe Recebidas](https://doc.focusnfe.com.br/reference/nfe-recebidas)

| Operação | Método | Rota | HTTP na especificação |
| --- | --- | --- | --- |
| [Consultar](https://doc.focusnfe.com.br/reference/consultar_nfes_recebidas) | `GET` | `/v2/nfes_recebidas?cnpj={cnpj}` | 200, 400, 401, 403 |
| [Consultar por chave](https://doc.focusnfe.com.br/reference/consultar_nfe_recebida_individual) | `GET` | `/v2/nfes_recebidas/{chave}` | 200, 401, 404 |
| [Consulta em formato JSON](https://doc.focusnfe.com.br/reference/consultar_nfe_recebida_individual_json) | `GET` | `/v2/nfes_recebidas/{chave}.json` | 200, 401, 404 |
| [Baixar o XML](https://doc.focusnfe.com.br/reference/consultar_nfe_recebida_individual_xml) | `GET` | `/v2/nfes_recebidas/{chave}.xml` | 200, 401, 404 |
| [Baixar o DANFe](https://doc.focusnfe.com.br/reference/consultar_nfe_recebida_individual_pdf) | `GET` | `/v2/nfes_recebidas/{chave}.pdf` | 200, 302, 401, 404 |
| [Baixar o XML de cancelamento](https://doc.focusnfe.com.br/reference/consultar_nfe_recebida_cancelamento_xml) | `GET` | `/v2/nfes_recebidas/{chave}/cancelamento.xml` | 200, 401, 404 |
| [Baixar o XML de carta de correção](https://doc.focusnfe.com.br/reference/consultar_nfe_recebida_carta_correcao_xml) | `GET` | `/v2/nfes_recebidas/{chave}/carta_correcao.xml` | 200, 401, 404 |
| [Manifestar](https://doc.focusnfe.com.br/reference/manifestar_nfe_recebida) | `POST` | `/v2/nfes_recebidas/{chave}/manifesto` | 200, 400, 401, 404, 415 |
| [Solicitar reenvio de notificação](https://doc.focusnfe.com.br/reference/reenviar_hook_nfe_recebida) | `POST` | `/v2/nfes_recebidas/{chave}/hook` | 200 |
| [Evento](https://doc.focusnfe.com.br/reference/emitir_evento_nfes_recebidas) | `POST` | `/v2/nfes_recebidas/{chave}/evento` | 200, 400 |
| [Cancelar evento](https://doc.focusnfe.com.br/reference/cancelar_evento_nfes_recebidas) | `DELETE` | `/v2/nfes_recebidas/{chave}/evento` | 200, 400, 422 |

#### NFSe Nacional Recebidas

[Visão geral de NFSe Nacional Recebidas](https://doc.focusnfe.com.br/reference/nfsen-recebidas)

| Operação | Método | Rota | HTTP na especificação |
| --- | --- | --- | --- |
| [Consultar](https://doc.focusnfe.com.br/reference/consultar_nfsen_recebidas) | `GET` | `/v2/nfsens_recebidas?cnpj={cnpj}` | 200, 400, 401 |
| [Consulta em formato JSON](https://doc.focusnfe.com.br/reference/consultar_nfsen_recebida_individual_json) | `GET` | `/v2/nfsens_recebidas/{chave}.json` | 200, 401, 404 |
| [Consultar em formato XML](https://doc.focusnfe.com.br/reference/consultar_nfsen_recebida_individual_xml) | `GET` | `/v2/nfsens_recebidas/{chave}.xml` | 200, 401, 404 |
| [Visualizar/Baixar o PDF da DANFSe](https://doc.focusnfe.com.br/reference/consultar_nfsen_recebida_individual_pdf) | `GET` | `/v2/nfsens_recebidas/{chave}.pdf` | 200, 401, 404 |
| [DANFSe HTML](https://doc.focusnfe.com.br/reference/consultar_nfsen_recebida_individual_html) | `GET` | `/v2/nfsens_recebidas/{chave}.html` | 200, 401, 404 |
| [Solicitar reenvio de notificação](https://doc.focusnfe.com.br/reference/reenviar_hook_nfsen_recebida) | `POST` | `/v2/nfsens_recebidas/{chave}/hook` | 200, 401, 404 |

### Gestão


#### Empresas

[Visão geral de Empresas](https://doc.focusnfe.com.br/reference/empresas)

| Operação | Método | Rota | HTTP na especificação |
| --- | --- | --- | --- |
| [Criar](https://doc.focusnfe.com.br/reference/criar_empresa) | `POST` | `/v2/empresas` | 200, 400, 401, 422 |
| [Listar](https://doc.focusnfe.com.br/reference/listar_empresas) | `GET` | `/v2/empresas` | 200, 401 |
| [Consultar por ID](https://doc.focusnfe.com.br/reference/consultar_empresa_por_id) | `GET` | `/v2/empresas/{id}` | 200, 401, 404, 422 |
| [Atualizar](https://doc.focusnfe.com.br/reference/atualizar_empresa) | `PUT` | `/v2/empresas/{id}` | 200, 400, 401, 404, 422 |
| [Excluir](https://doc.focusnfe.com.br/reference/excluir_empresa) | `DELETE` | `/v2/empresas/{id}` | 200, 401, 404, 422 |

#### Backups

[Visão geral de Backups](https://doc.focusnfe.com.br/reference/backups)

| Operação | Método | Rota | HTTP na especificação |
| --- | --- | --- | --- |
| [Consultar por CNPJ](https://doc.focusnfe.com.br/reference/consultar_backups_por_cnpj) | `GET` | `/v2/backups/{cnpj}.json` | 200, 401, 403 |

#### Emails Bloqueados

[Visão geral de Emails Bloqueados](https://doc.focusnfe.com.br/reference/emails-bloqueados)

| Operação | Método | Rota | HTTP na especificação |
| --- | --- | --- | --- |
| [Consultar](https://doc.focusnfe.com.br/reference/consultar_email_bloqueado) | `GET` | `/v2/blocked_emails/{email}` | 200, 401, 404 |
| [Solicitar exclusão](https://doc.focusnfe.com.br/reference/excluir_email_bloqueado) | `DELETE` | `/v2/blocked_emails/{email}` | 200, 401, 404, 422 |

#### Webhooks

[Visão geral de Webhooks](https://doc.focusnfe.com.br/reference/webhooks)

| Operação | Método | Rota | HTTP na especificação |
| --- | --- | --- | --- |
| [Criar](https://doc.focusnfe.com.br/reference/criar_webhook) | `POST` | `/v2/hooks` | 200, 400, 404 |
| [Listar](https://doc.focusnfe.com.br/reference/listar_webhooks) | `GET` | `/v2/hooks` | 200, 400 |
| [Consultar por ID](https://doc.focusnfe.com.br/reference/consultar_webhook) | `GET` | `/v2/hooks/{id}` | 200 |
| [Excluir](https://doc.focusnfe.com.br/reference/excluir_webhook) | `DELETE` | `/v2/hooks/{id}` | 200 |

### Ferramentas


#### Comunicador Offline

[Visão geral de Comunicador Offline](https://doc.focusnfe.com.br/reference/comunicador)

| Operação | Método | Rota | HTTP na especificação |
| --- | --- | --- | --- |
| [Emitir NFCe](https://doc.focusnfe.com.br/reference/emitir_nfce_local) | `POST` | `http://localhost:{porta}/v2/fiscal/nfce?ref={ref}` | 200 |
| [Cancelar NFCe](https://doc.focusnfe.com.br/reference/cancelar_nfce_local) | `DELETE` | `http://localhost:{porta}/v2/fiscal/nfce/{referencia}` | 200 |
| [Consultar NFCe](https://doc.focusnfe.com.br/reference/consultar_nfce_local) | `GET` | `http://localhost:{porta}/v2/fiscal/nfce/{referencia}` | 200 |
| [Gerar espelho PDF da NFCe](https://doc.focusnfe.com.br/reference/gerar_pdf_nfce_local) | `GET` | `http://localhost:{porta}/v2/fiscal/nfce/{chave_nfe}.pdf` | 200 |
| [Gerar XML autorizado da NFCe](https://doc.focusnfe.com.br/reference/gerar_xml_nfce_local) | `GET` | `http://localhost:{porta}/v2/fiscal/nfce/{chave_nfe}.xml` | 200 |
| [Gerar XML cancelado da NFCe](https://doc.focusnfe.com.br/reference/gerar_xml_cancelado_nfce_local) | `GET` | `http://localhost:{porta}/v2/fiscal/nfce/{chave_nfe}-canc.xml` | 200 |
| [Listar NFCes pendentes de efetivação](https://doc.focusnfe.com.br/reference/listar_nfces_pendentes_local) | `GET` | `http://localhost:{porta}/v2/fiscal/nfce/pendentes` | 200 |
| [Efetivar NFCe em contingência](https://doc.focusnfe.com.br/reference/efetivar_nfce_contingencia_local) | `PUT` | `http://localhost:{porta}/v2/fiscal/nfce/{referencia}/efetivar` | 200 |

### APIs Acessórias


#### CEPs

[Visão geral de CEPs](https://doc.focusnfe.com.br/reference/ceps)

| Operação | Método | Rota | HTTP na especificação |
| --- | --- | --- | --- |
| [Consultar](https://doc.focusnfe.com.br/reference/consultar_ceps) | `GET` | `/v2/ceps` | 200, 400, 401 |
| [Consultar por número](https://doc.focusnfe.com.br/reference/consultar_cep_por_codigo) | `GET` | `/v2/ceps/{cep}` | 200, 401, 404 |

#### CFOP

[Visão geral de CFOP](https://doc.focusnfe.com.br/reference/cfop)

| Operação | Método | Rota | HTTP na especificação |
| --- | --- | --- | --- |
| [Consultar](https://doc.focusnfe.com.br/reference/consultar_cfops) | `GET` | `/v2/cfops` | 200, 401 |
| [Consultar por código](https://doc.focusnfe.com.br/reference/consultar_cfop_especifico) | `GET` | `/v2/cfops/{codigo}` | 200, 401, 404 |

#### CNAE

[Visão geral de CNAE](https://doc.focusnfe.com.br/reference/cnae)

| Operação | Método | Rota | HTTP na especificação |
| --- | --- | --- | --- |
| [Consultar](https://doc.focusnfe.com.br/reference/listar_codigos_cnae) | `GET` | `/v2/codigos_cnae` | 200, 401 |
| [Consultar por código](https://doc.focusnfe.com.br/reference/consultar_codigo_cnae) | `GET` | `/v2/codigos_cnae/{codigo}` | 200, 401, 404 |

#### CNPJ

[Visão geral de CNPJ](https://doc.focusnfe.com.br/reference/cnpj)

| Operação | Método | Rota | HTTP na especificação |
| --- | --- | --- | --- |
| [Consultar](https://doc.focusnfe.com.br/reference/consultar_cnpj) | `GET` | `/v2/cnpjs/{cnpj}` | 200, 400, 401, 404 |

#### Municípios

[Visão geral de Municípios](https://doc.focusnfe.com.br/reference/municipios)

| Operação | Método | Rota | HTTP na especificação |
| --- | --- | --- | --- |
| [Listar ou filtrar municípios](https://doc.focusnfe.com.br/reference/listar_municipios) | `GET` | `/v2/municipios` | 200, 401 |
| [Consultar município por código IBGE](https://doc.focusnfe.com.br/reference/consultar_municipio) | `GET` | `/v2/municipios/{codigo_municipio}` | 200, 401, 404 |
| [Listar itens da lista de serviço do município](https://doc.focusnfe.com.br/reference/listar_itens_lista_servico_municipio) | `GET` | `/v2/municipios/{codigo_municipio}/itens_lista_servico` | 200, 401, 404 |
| [Consultar item da lista de serviço por código](https://doc.focusnfe.com.br/reference/consultar_item_lista_servico_municipio) | `GET` | `/v2/municipios/{codigo_municipio}/itens_lista_servico/{codigo}` | 200, 401, 404 |
| [Listar códigos tributários municipais](https://doc.focusnfe.com.br/reference/listar_codigos_tributarios_municipio) | `GET` | `/v2/municipios/{codigo_municipio}/codigos_tributarios_municipio` | 200, 401, 404 |
| [Consultar código tributário municipal por código](https://doc.focusnfe.com.br/reference/consultar_codigo_tributario_municipio) | `GET` | `/v2/municipios/{codigo_municipio}/codigos_tributarios_municipio/{codigo}` | 200, 401, 404 |
| [Consultar o JSON de exemplo do município pelo código IBGE](https://doc.focusnfe.com.br/reference/consultar_json_municipio) | `GET` | `/v2/municipios/{codigo_municipio}/json` | 200, 401, 404 |

#### NCM

[Visão geral de NCM](https://doc.focusnfe.com.br/reference/ncm)

| Operação | Método | Rota | HTTP na especificação |
| --- | --- | --- | --- |
| [Consultar](https://doc.focusnfe.com.br/reference/consultar_ncms) | `GET` | `/v2/ncms` | 200, 401 |
| [Consultar por código](https://doc.focusnfe.com.br/reference/consultar_ncm_especifico) | `GET` | `/v2/ncms/{codigo}` | 200, 401, 404 |

## Guias oficiais complementares

O portal também lista 34 guias, incluindo credenciamento, regras de processamento, contingência e tributos.

### O que é o Guides

- [O que são os Guides](https://doc.focusnfe.com.br/docs/o-que-sao-os-guides)
- [Recursos disponíveis para clientes Focus NFe](https://doc.focusnfe.com.br/docs/recursos-disponiveis-para-clientes-focus-nfe)
- [Por onde começar?](https://doc.focusnfe.com.br/docs/por-onde-comecar)

### Preparando seu sistema

- [Introdução](https://doc.focusnfe.com.br/docs/introducao)
- [Testando seu acesso](https://doc.focusnfe.com.br/docs/testando-seu-acesso)
- [Tipos de documentos fiscais](https://doc.focusnfe.com.br/docs/tipos-de-documentos-fiscais)
- [Tecnologias necessárias](https://doc.focusnfe.com.br/docs/tecnologias-necessarias)
- [Modelagem dos dados](https://doc.focusnfe.com.br/docs/modelagem-dos-dados)
- [Teste antes de implementar](https://doc.focusnfe.com.br/docs/teste-antes-de-implementar)
- [Cuidado com o Rate-Limit](https://doc.focusnfe.com.br/docs/cuidado-com-o-rate-limit)
- [Cuidados na emissão de documentos assíncronos](https://doc.focusnfe.com.br/docs/cuidados-na-emissao-de-documentos-assincronos)
- [Utilizando webhooks](https://doc.focusnfe.com.br/docs/utilizando-webhooks)

### Configurando uma empresa

- [Como cadastrar uma empresa](https://doc.focusnfe.com.br/docs/como-cadastrar-uma-empresa)

### DOCUMENTOS

- [NF-e (Modelo 55)](https://doc.focusnfe.com.br/docs/nf-e-modelo-55-guia-de-integracao)
  - [Operações disponíveis na API](https://doc.focusnfe.com.br/docs/operacoes-disponiveis-na-api)
  - [Processamento e ambientes](https://doc.focusnfe.com.br/docs/arquitetura-de-processamento-e-ambientes)
  - [Credenciamento](https://doc.focusnfe.com.br/docs/requisitos-de-credenciamento)
  - [Contingência automática (SVC)](https://doc.focusnfe.com.br/docs/mecanismo-de-contingencia-automatica-svc)
  - [Os tributos](https://doc.focusnfe.com.br/docs/os-tributos)
  - [ICMS](https://doc.focusnfe.com.br/docs/icms-imposto-sobre-circulacao-de-mercadorias-e-servicos)
  - [IPI](https://doc.focusnfe.com.br/docs/ipi-imposto-sobre-produtos-industrializados)
  - [IBS e CBS](https://doc.focusnfe.com.br/docs/ibs-e-cbs)
- [NFC-e (modelo 65)](https://doc.focusnfe.com.br/docs/nfc-e-modelo-65)
  - [Operações disponíveis na API](https://doc.focusnfe.com.br/docs/nfce-operacoes-disponiveis-na-api)
  - [Processamento e ambientes](https://doc.focusnfe.com.br/docs/nfce-arquitetura-de-processamento-e-ambientes)
  - [Credenciamento](https://doc.focusnfe.com.br/docs/nfce-requisitos-de-credenciamento)
  - [Contingência offline](https://doc.focusnfe.com.br/docs/nfce-mecanismo-de-contingencia-offline)
- [NFS-e](https://doc.focusnfe.com.br/docs/nfs-e)
  - [Operações disponíveis na API](https://doc.focusnfe.com.br/docs/nfse-operacoes-disponiveis-na-api)
  - [Processamento e ambientes](https://doc.focusnfe.com.br/docs/nfse-arquitetura-de-processamento-e-ambientes)
  - [Os três cenários de emissão](https://doc.focusnfe.com.br/docs/nfse-os-tres-cenarios-de-emissao)
  - [Credenciamento](https://doc.focusnfe.com.br/docs/nfse-requisitos-de-credenciamento)
  - [NFS-e Nacional Recebidas](https://doc.focusnfe.com.br/docs/nfs-e-nacional-recebidas)
- [Webhooks](https://doc.focusnfe.com.br/docs/webhooks)
