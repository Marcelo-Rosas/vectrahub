# Arquivos da Focus para contabilidade

Base: [Guia Focus NFe API do Vectra Hub](focus-nfe-api.md). Escopo: CT-e (57) e MDF-e
(58) **emitidos no Hub em produção**, já autorizados, cancelados ou encerrados.
Não inclui outros produtos (NF-e, NFC-e, NFS-e etc.), documentos recebidos fora
do Hub, inutilizações de numeração nem emissão/envio de eventos.

## O que sai da janela XMLs para contabilidade

- Por padrão, o exportador lê o XML de autorização no bucket privado. Se ele
  estiver ausente, vazio ou não abrir, consulta o documento na Focus pela
  referência original, recupera o XML de autorização e preserva os bytes.
  A data de autorização usada no filtro não é trocada pela data do evento.
- A opção **Incluir PDFs e XMLs de eventos localizados na Focus** solicita todos os arquivos
  anunciados na resposta de consulta ou identificáveis na última resposta salva
  para aquele documento: XML autorizado, DACTE/DAMDFE, XML de cancelamento,
  encerramento, cartas de correção e outros eventos publicados como arquivos.
  Um evento não substitui o XML de autorização. O ZIP completo inclui
  `documentos.csv` (uma linha por documento) e `arquivos-focus.csv` (uma linha
  por arquivo, com origem e nome no ZIP; ausência de PDF informada por escrito).
- Histórico antigo: o Hub não guarda um inventário independente de todas as
  notificações da Focus, e a consulta pode não retornar eventos antigos. O
  pacote cobre os arquivos efetivamente retornados pela consulta e pela
  última resposta preservada, não é prova de inexistência de outros eventos
  no portal ou na SEFAZ. A ressalva aparece na interface e no CSV que acompanha o ZIP.
- Seleção anual: um caminho cadastrado não é prova de leitura. Se um documento
  listado estiver excluído, com competência pendente ou sem XML recuperável,
  o ZIP do ano não é gerado. Pendências são exibidas juntas. Para um lote
  parcial deliberado, use o intervalo e selecione as linhas desejadas.
- Sem sincronização automática, migration de dados, mudança no Storage ou
  reemissão. O fallback resolve a leitura sem regravar a emissão ou o arquivo,
  inclusive se o Storage tiver o nome mas recusar o download.

Referência dos campos: [consultar CT-e](https://doc.focusnfe.com.br/reference/consultar_cte_cte_os),
[consultar MDF-e](https://doc.focusnfe.com.br/reference/consultar_mdfe),
[carta de correção](https://doc.focusnfe.com.br/reference/carta_correcao_cte_cte_os),
[encerramento MDF-e](https://doc.focusnfe.com.br/reference/encerrar_mdfe) e
[eventos CT-e](https://doc.focusnfe.com.br/reference/emitir_evento_cte).
As páginas de criação de evento documentam formatos; os respectivos métodos
de escrita não são chamados pelo exportador. A consulta vai direto à Focus
(`GET /v2/cte/{ref}?completa=1` e `GET /v2/mdfe/{ref}`). Não usa o
`consult` do Hub, que pode atualizar a emissão, nem reenvia os webhooks.

## Rollout e aceite

- Publicar primeiro a Edge Function `focus-arquivos-fiscais`, depois o dashboard.
  Usa a chave Focus de produção **já configurada** no Supabase. Em produção,
  conferir a existência dos nomes dos secrets, nunca exibir seus valores.
- Cada consulta valida JWT e perfil Administrador/Financeiro, lê a emissão
  respeitando RLS pelo cliente do usuário e não usa service role. Aceita apenas
  ID, família e modo; não aceita URLs, referência, empresa ou ambiente do
  navegador. Arquivos têm origem oficial permitida, CNPJ/chave conferidos,
  tipo e limites de leitura. O navegador não recebe links da Focus nem tokens.
- Homologar com credencial de teste e dados controlados antes de publicar.
  Verificar o MDF-e encerrado com XML ilegível no Storage, o CT-e restaurado,
  os dois juntos no ZIP/CSV, cancelamento, PDF, evento de outro documento
  rejeitado e usuário sem perfil recusado.
- Em volume alto, o exportador lê somente os selecionados, trabalha por
  documento e limita cada pacote a 150 MB de arquivos; dividir por período se
  necessário. Não há consulta geral à Focus ao abrir a tela.
