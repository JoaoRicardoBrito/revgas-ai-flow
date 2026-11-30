# API da RevGás: o que usamos

- **Fonte:** documentação pública em <https://revgas.stoplight.io/docs/revgas-api> (OpenAPI 3.1, consultada em 2026-11-27)
- **Código:** [`src/revgas`](../src/revgas)

Resumo só do que o protótipo usa. A especificação completa fica na fonte acima e não é copiada para cá.

## Infraestrutura

| Tema | Regra documentada | Como tratamos |
|------|-------------------|---------------|
| Servidores | Produção `https://api.revgas.com/v1`; homologação `https://apihomologacao.revgas.com/v1` marcada como **"Não utilizar"** | Só produção, e só com `REVGAS_USE_MOCK=false` |
| Autenticação | Chave crua no header `Authorization` (sem `Bearer`), pedida ao suporte | `HttpRevgasClient` envia em toda requisição |
| Limite | 1 requisição por segundo; acima disso, 429 | Fila com intervalo mínimo de 1 s; 429 é repetido até 2 vezes |
| Paginação | `page` e `page_size` (padrão 10, máximo 100); resposta `{ data, pagination }` | Listagens percorrem todas as páginas com `page_size=100` |
| Datas | Filtros `from`/`to` com no máximo 366 dias; sem filtro, mês atual | Última venda busca os últimos 365 dias |
| Erros | `{ message }`, e em 409/422 `{ data: [{ field, message }], message }` | Viram `RevgasError` com `code` e `fields` |

## Rotas usadas

| Método do client | Rota |
|------------------|------|
| `findCustomersByPhone` | `GET /customers?phone=` |
| `getCustomer` | `GET /customers/{id}` |
| `createCustomer` | `POST /customers` |
| `updateCustomerAddress` | `GET` + `PUT /customers/{id}` (o PUT reenvia o cadastro) |
| `listProducts` | `GET /products?establishment_id=&inactive=false` |
| `getProduct` | `GET /products/{id}` (traz `stock_quantity`) |
| `listPaymentTypes` | `GET /payment-types?establishment_id=&status=ACTIVE` |
| `findLastSale` | `GET /sales?customer_id=&from=&to=&page_size=1` |
| `getSale` | `GET /sales/{id}` |
| `createSale` | `POST /sales` com `channel: WHATSAPP`, `origin: INTEGRATION`, `option: NORMAL`, `broadcast: NEW_SALE` |
| `updateSale` | `PUT /sales/{id}` |
| `cancelSale` | `PUT /sales/{id}/cancel` com `motive_cancel_sale_id` |
| `listCancelMotives` | `GET /motive-cancel-sale?status=true` |

Existem e ainda não usamos: `PUT /sales/{id}/warning` (Avisar), `/confirm`, `/ignore` (entregador recusa) e `/cancelDelivery`.

## Achados que mudam o PRD

- **Preço:** produto não tem campo de preço. A venda recebe o `value` de cada item de quem chama. O preço precisa vir de outro lugar (pergunta 2 da #1, issue #9).
- **Endereço:** o cliente tem **um** endereço só (`location`, `number`, `neighborhood`...). O "Casa ou Trabalho" do PRD 6.4 não tem onde ser guardado na RevGás.
- **Pix:** `PIX` é só uma forma de pagamento registrada na venda. Não há geração de cobrança nem conciliação (pergunta 4).
- **Status da venda:** `OPEN`, `ACTIVE`, `WARNING`, `CONFIRM`, `CHECK`, `CANCEL`, sem a máquina de estados documentada. O filtro de listagem usa `WARN`, mas a resposta usa `WARNING` (inconsistência da documentação).
- **Cancelamento:** o estabelecimento tem `allow_cancel_sale` ("permitir cancelamento de vendas fora do prazo"), o que indica um prazo que não está documentado.
- **Campos obrigatórios:** a especificação não marca nenhum. A API real exige rua, bairro, cidade e estado no cliente (ver abaixo); o fake também. Na venda, o fake supõe `products`.

## Visto na API real (2026-11-29, só leitura)

Diferenças entre a documentação e o que a produção responde. O fake reproduz todas.

| Comportamento | O que fazemos |
|---------------|---------------|
| Listagem vazia vem só com `pagination`, **sem** `data` (clientes e vendas) | `data` ausente vira lista vazia |
| `payment_type` tem códigos fora da documentação (`GAS_DO_POVO`) | Formas e pagamentos de venda com código desconhecido são ignorados; o bot pergunta a forma de pagamento |
| Sem chave: 401. Chave errada: **403** | Chave errada vira `forbidden` |
| `GET /customers?phone=` recusa número implausível com 422 (`phone.invalid`), mesmo com 10 ou 11 dígitos (ex.: `11900000000`) | Nada: números reais do WhatsApp passam. O contrato usa um número plausível |
| Na venda, `lat`/`lon` são número e o pagamento usa `payment_type` (a documentação diz texto e `type`) | Aceita número ou texto; lê `payment_type` |
| O catálogo mistura gás, vasilhame, água e acessórios (ex.: `GLP 13KG` e `VASILHAME 13KG`) | Só produto que começa com `GLP` recebe preço; o resto não é oferecido |
| `GET /establishments` lista as revendas da chave, com `status` (`T` e `A`) | 2580 é a revenda de teste (confirmado em 2026-11-30). Só nela o simulador usa a API real |
| `POST /customers` sem rua, bairro, cidade ou estado: **422** (`locationModel`, `neighborhoodModel`, `city`, `stateFederation`...) | Cidade e estado vêm da própria revenda (`GET /establishments`, uma vez por processo) quando o endereço não traz |
| O estado é gravado por extenso (`Piauí`), não como sigla | Usamos o valor que a revenda tem no cadastro dela |
| `POST /sales` sem cidade e estado: **400** `Delivery address not provided` | A venda também recebe a cidade e o estado da revenda. Se a RevGás recusar a venda duas vezes seguidas, o bot passa para o atendente |
| `POST /customers` com nome e endereço iguais a um cadastro existente: **422** (`personNameAddressNull`) | Ainda não tratado: vira falha da RevGás e, na segunda, atendente |
| `observation` da venda vazia (`""`): **422** `tamanho deve ser entre 1 e 255` | Sem troco, vai "Pedido feito pelo atendente virtual"; o texto é cortado em 255 |
| `PUT /sales/{id}/cancel` responde **204 sem corpo** | Depois do cancelamento, `GET /sales/{id}` traz a venda |

## O que o fake supõe

Comportamentos não documentados, marcados com `SUPOSIÇÃO` em [`fake-revgas-api.ts`](../src/revgas/fake/fake-revgas-api.ts):

- Venda sem estoque é recusada com 422 (configurável: `rejectSaleWithoutStock`).
- Venda baixa o estoque na criação; cancelamento devolve.
- Venda só é alterada em `OPEN`, `ACTIVE` ou `WARNING`; não cancela em `CHECK` ou `CANCEL`.
- Pagamento recusado (422 em `payments`) **não existe na API**; só no fake, para o caminho do PRD 6.8.

## Testes

- `npm test` roda o contrato inteiro contra o fake.
- `npm run test:contract:real` roda só a parte de **leitura** contra produção. Precisa de `REVGAS_API_KEY` e `REVGAS_ESTABLISHMENT_ID` no `.env`. Nunca cria nem altera nada.
