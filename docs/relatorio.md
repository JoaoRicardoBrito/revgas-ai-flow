# Relatório do projeto: RevGás AI Flow

- **Data:** 2026-11-30
- **Projeto:** Projeto de Extensão iCEV, Engenharia de Software 2026.2
- **Cliente:** RevGás
- **Documentos de apoio:** [PRD](PRD.md), [fluxo da conversa](conversa.md), [ADRs](adr), [API da RevGás](revgas-api.md)

Base para a apresentação do projeto: o problema, a solução, os números medidos e o que ainda falta.

## 1. Resumo

Hoje, numa revenda de gás, um pedido pelo WhatsApp leva **cerca de 5 minutos** com um atendente. Construímos um atendente com IA que conduz a conversa e cria a venda direto no sistema da RevGás.

Numa simulação de **300 pedidos** com 22 tipos de cliente:

| Métrica | Resultado |
|---|---|
| Tempo até a venda (mediana) | **33 s**, contra 5 min hoje (**89% mais rápido**) |
| 90% dos pedidos fecham em até | 1 min 19 s |
| Cliente recorrente ("o mesmo de sempre") | 16 s, com 2 mensagens |
| Pedidos que viraram venda sem atendente | 81% |
| Pedidos que terminaram como esperado | 100% (inclui passar ao atendente quando o cliente pede) |
| Tempo do bot por resposta | 0,9 s (4,2 s com o Groq real) |
| Precisão do LLM nos dados do pedido | 100% (20 pedidos com o Groq real) |

Os tempos são **estimados por simulação**, não medidos com clientes reais (ver [seção 5](#5-como-medimos)). Com o Groq real, a mediana sobe para 42 s ([seção 7](#7-precisão-do-llm)).

## 2. O problema

O cliente pede gás pelo WhatsApp e um atendente conduz o pedido: pergunta nome, endereço, produto e forma de pagamento, e lança a venda no sistema. Isso leva uns 5 minutos e se repete mesmo para quem compra sempre a mesma coisa. Enquanto o atendente está ocupado, outros clientes esperam ou desistem.

**Objetivo:** levar o pedido até a venda criada no sistema da RevGás no menor tempo possível, sem tirar do cliente o direito de falar com uma pessoa.

## 3. A solução

### Como a conversa funciona

- **Cliente recorrente:** reconhecido pelo telefone. O bot já oferece o último pedido ("Mesmo pedido de sempre?") e o cliente confirma com um toque.
- **Cliente novo:** pode mandar tudo numa mensagem só ("um gás de 13, Rua X 45, Centro, pix, sou Ana"). O bot pede só o que faltar e cadastra o cliente junto com a venda.
- **Botões sempre que houver opções fechadas:** produto, forma de pagamento, confirmar, alterar e cancelar.
- **Atendente a qualquer momento:** quando o cliente pede, reclama, ou o bot não entende duas vezes seguidas. O atendente recebe o que já foi dito.

### Quem decide o quê

O ponto central do desenho é que **o LLM só lê a mensagem; quem decide é o código**.

| Parte | Responsabilidade |
|---|---|
| LLM (Groq, `gpt-oss-20b`) | Extrai da mensagem: intenção, produto, quantidade, endereço, pagamento, troco e nome. Uma chamada por mensagem, com a saída validada por schema |
| Máquina de estados | Decide o próximo passo da conversa: o que perguntar, quando mostrar o resumo, quando passar ao atendente |
| API da RevGás | Fonte de produto, estoque, cliente, formas de pagamento e venda |
| Tabela de preços | O preço vem da configuração da revenda, **nunca** do LLM |

Isso evita que o modelo invente preço, desconto ou estoque, e reduz o efeito de mensagens maliciosas: o texto do cliente nunca vira instrução.

### Quando algo falha

| Situação | Comportamento |
|---|---|
| LLM fora do ar ou no limite gratuito | A conversa segue só com botões. O cliente recorrente fecha o pedido normalmente |
| API da RevGás instável | O pedido fica guardado; na segunda falha seguida, atendente |
| Produto sem estoque | Avisa quanto há e oferece outro produto |
| Pagamento recusado | Oferece outra forma de pagamento; na segunda recusa, atendente |
| Áudio, imagem ou assunto fora de gás | Pede texto ou botões; na segunda vez, atendente |

### Tecnologia

TypeScript com NestJS, Postgres no Supabase (plano gratuito), Groq (plano gratuito) e um simulador de chat em React com cronômetro. O canal WhatsApp (Cloud API da Meta) existe como adaptador opcional. **Custo de infraestrutura: zero.** Detalhes e alternativas na [ADR 0001](adr/0001-arquitetura-do-prototipo.md) e na [ADR 0003](adr/0003-extracao-com-llm.md).

## 4. Integração com a RevGás

- A API da RevGás foi integrada a partir da documentação pública. Testamos a **leitura contra a API real**, e o simulador já cria vendas na **revenda de teste** da RevGás.
- A API real tem diferenças em relação à documentação (formato de listas vazias, códigos de pagamento extras, tipos de campos). O cliente da API e o mock reproduzem todas ([docs/revgas-api.md](revgas-api.md)).
- Por padrão, tudo roda contra um **mock fiel** da API: nenhuma venda real é criada por engano.
- A API **não tem preço por produto**. O preço vem de uma tabela da revenda (`PRODUCT_PRICES`).

## 5. Como medimos

Para medir o tempo sem clientes reais, criamos um **simulador de pedidos em lote** (`npm run simulate`). Ele gera clientes fictícios que conversam com o mesmo motor de conversa da versão real.

- **22 cenários** com pesos: recorrente, cliente novo, Pix, cartão, dinheiro com troco, cliente que não sabe o endereço, perguntas sobre modelos, prazo e preço, falta de estoque, pagamento recusado, cancelamento, abandono, áudio, reclamação e pedido de atendente.
- **Cada cenário diz como deveria terminar** (venda, atendente, cancelado ou abandono). Um final diferente é marcado como problema.
- **Relógio virtual:** conta o tempo do cliente lendo (1,5 s + 0,03 s por caractere), digitando (cerca de 4 caracteres por segundo) e tocando botões (1,5 a 4 s), mais o tempo do bot. O tempo do bot é o processamento medido, mais 300 ms por chamada à RevGás e 800 ms por chamada ao LLM.
- **Reproduzível:** a mesma semente gera a mesma rodada.

**Limites do método:** clientes reais demoram mais para responder, se distraem e escrevem de formas que não previmos. O número que vale para o negócio é o tempo medido com clientes reais num piloto. O sistema já registra isso por pedido, em `/metrics` e no painel de tempo.

## 6. Resultados

### Visão geral

| | 120 pedidos (semente 1) | 300 pedidos (semente 7) |
|---|---|---|
| Terminaram como esperado | 100% | 100% |
| Venda | 96 (80%) | 243 (81%) |
| Atendente | 12 (10%) | 24 (8%) |
| Cancelado | 8 (7%) | 16 (5%) |
| Abandono | 4 (3%) | 17 (6%) |
| Tempo até a venda: mediana | 35 s | 33 s |
| Tempo até a venda: média | 48 s | 47 s |
| 90% dos pedidos em até | 1 min 17 s | 1 min 19 s |
| Mensagens do cliente por pedido | 3,2 | 3,2 |

Os finais "atendente", "cancelado" e "abandono" são **esperados** nesses cenários (cliente pediu uma pessoa, desistiu ou parou de responder). Não são falhas do bot.

### Por tipo de cliente (rodada de 120)

| Cenário | Mediana até a venda | Mensagens |
|---|---|---|
| Recorrente: "o mesmo de sempre" | **16 s** | 2 |
| Recorrente com o LLM fora do ar (só botões) | 18 s | 2 |
| Recorrente pede outro tamanho e quantidade | 19 s | 2 |
| Pergunta quanto tempo demora a entrega | 22 s | 2 |
| Produto acabou: troca por outro | 21 s | 2 |
| Recorrente manda para outro endereço | 32 s | 3 |
| Recorrente troca a forma de pagamento no resumo | 33 s | 5 |
| Sem estoque: pede 5 de 45 kg, só há 3 | 35 s | 3 |
| Novo: manda tudo numa mensagem | **43 s** | 2 |
| Novo paga em dinheiro e pede troco | 49 s | 2 |
| Pagamento recusado: troca para Pix | 53 s | 4 |
| Pergunta o preço antes de pedir | 58 s | 5 |
| Novo: responde uma coisa por vez | 1 min 7 s | 6 |
| Pergunta quais botijões existem antes de pedir | 1 min 25 s | 6 |
| Novo não sabe o endereço: manda a localização | 3 min 32 s | 7 |

O que os números mostram:

- **O cliente recorrente é o maior ganho:** 16 s em vez de 5 min, com dois toques.
- **O cliente novo que manda tudo junto** fecha em menos de 1 minuto, já com o cadastro feito.
- **Sem o LLM**, o recorrente ainda fecha em 18 s só com botões. O limite do plano gratuito não derruba a demonstração.
- **O pior caso é o cliente que não sabe o endereço:** 3,5 min, ainda abaixo dos 5 min de hoje. Boa parte desse tempo é o cliente descobrindo o endereço.

### Vendas por forma de pagamento (rodada de 300)

| Forma | Vendas |
|---|---|
| Pix | 113 (45%) |
| Dinheiro | 75 (30%) |
| Cartão de crédito | 41 (16%) |
| Cartão de débito | 23 (9%) |

A distribuição reflete os pesos que demos aos perfis, não dados reais. O que importa aqui é que as quatro formas fecham venda, incluindo troco no dinheiro e recusa no cartão.

## 7. Precisão do LLM

Rodamos 20 pedidos com o Groq de verdade (`gpt-oss-20b`, plano gratuito). Cada mensagem do cliente simulado tem a extração esperada, e comparamos campo a campo.

| Campo | Acertos |
|---|---|
| Produto (tamanho) | 36/36 (100%) |
| Quantidade | 36/36 (100%) |
| Endereço (rua, número e bairro) | 36/36 (100%) |
| Forma de pagamento | 36/36 (100%) |
| Troco | 36/36 (100%) |
| Nome | 36/36 (100%) |
| Intenção que muda o rumo da conversa | 34/36 (94%) |

- **Os dados do pedido saíram 100% certos**, inclusive em mensagens com tudo junto ("um gás de 13, Rua X 45, Centro, troco pra 200, sou Ana").
- **Os 2 erros foram na mesma frase:** "demora muito a entrega hoje?" foi lida como **reclamação**, e o bot passou ao atendente. Isso foi corrigido junto com as perguntas ([seção 8](#8-o-que-a-simulação-revelou)): a frase agora é reconhecida como pergunta de prazo.
- **O LLM real é mais lento que a estimativa:** 4,2 s por resposta do bot, contra 0,9 s no modo roteirizado. Mesmo assim, a mediana até a venda ficou em **42 s** (86% mais rápido que os 5 min).
- **O limite do plano gratuito pesa:** a rodada esperou 169 s por limite de uso, que não entram no tempo dos pedidos. Com vários clientes ao mesmo tempo, o plano gratuito não basta para produção.

A amostra é pequena (20 pedidos, 36 mensagens). Serve como indício, não como medida definitiva.

## 8. O que a simulação revelou

A simulação encontrou respostas ruins que os testes de unidade não pegavam. As quatro primeiras já foram corrigidas:

| Situação | Antes | Depois da correção |
|---|---|---|
| "Quanto tempo demora a entrega?" | "Eu só atendo pedidos de gás de cozinha" (0 de 6 respondidas) | "A entrega costuma levar 30 a 50 minutos depois que o pedido é confirmado." e segue o pedido (6 de 6) |
| "Quais botijões vocês têm?" | Modelos só nos botões; o texto dizia "só atendo pedidos de gás" | "Temos GLP 13KG por R$ 120,00, GLP 20KG por R$ 180,00 e GLP 45KG por R$ 420,00." (4 de 4) |
| "Quanto tá o gás de 13?" | Colocava o P13 no pedido sem dizer o preço (0 de 4) | "O GLP 13KG está R$ 120,00." e já usa o P13 no pedido (4 de 4) |
| "Não sei o nome da rua" | Respondia "só atendo pedidos de gás" antes de pedir a localização | "Sem problema! Mande a sua localização pelo WhatsApp..." (7 de 7). Se já mandou ou repete que não sabe, atendente, que recebe o ponto no mapa (5 de 5) |
| Pede um produto que acabou, sendo recorrente | Avisa e oferece o pedido de sempre | Funciona; poderia oferecer outro tamanho |

**Causa e correção das perguntas:** o bot não tinha intenção para pergunta, então tratava como assunto fora de gás. Agora o LLM reconhece três perguntas (prazo, modelos e preço). O bot responde e volta para onde a conversa estava, sem perder o que já foi dito. Modelos e preço vêm do catálogo da revenda, nunca do LLM. O prazo vem da configuração da revenda (`DELIVERY_ESTIMATE`); sem ele, o bot não promete prazo.

**Endereço desconhecido:** "não sei o endereço" virou uma intenção própria. O bot pede a localização do WhatsApp e, com ela, acha a rua e o bairro no mapa (OpenStreetMap, gratuito) e pergunta só o número: "Você está na Avenida Miguel Rosa, Centro? Me diga o número da casa." O entregador recebe o ponto no mapa. Se o cliente não souber nem o número, o atendente assume com a localização em mãos.

**Com o Groq real,** as frases de pergunta e de "não sei o endereço" dos cenários foram classificadas certo em todas as tentativas, inclusive "demora muito a entrega hoje?", que antes virava reclamação. Uma reclamação de verdade ("pedi faz 2 horas e até agora nada") continua indo ao atendente.

## 9. Segurança e dados

- **Repositório público, sem segredos:** chaves só no `.env`; o CI roda o gitleaks no histórico inteiro.
- **A chave da RevGás exposta no início foi revogada e trocada.**
- **Dados pessoais mínimos:** telefone, endereço e mensagens ficam só no banco, nunca nos logs. CPF só se a nota fiscal exigir.
- **Retenção:** política descrita no README. A exclusão automática ainda precisa ser implementada antes do uso com clientes reais.
- **Terceiros:** o texto do cliente vai ao Groq para extração, e a localização (só as coordenadas) vai ao OpenStreetMap para achar a rua. Isso precisa constar na política de privacidade da revenda.

## 10. Estado do projeto

**Pronto:**

- Conversa completa para cliente recorrente e novo, com alteração, cancelamento, troco, falta de estoque, pagamento recusado e atendente.
- Respostas para perguntas de prazo, modelos e preço no meio do pedido, e pedido de localização para quem não sabe o endereço.
- Integração com a API da RevGás: leitura, cadastro de cliente novo, venda e cancelamento testados na revenda de teste.
- Simulador de chat com cronômetro, painel de tempo, Pix de demonstração, botão para mandar localização e entrega simulada (rastreio por etapas e mapa do motoboy).
- Painel do atendente, canal WhatsApp opcional, métricas por pedido.
- Simulação em lote com relatório.
- Mais de 500 testes automatizados e CI com lint, tipos, testes e verificação de segredos.

**Falta:**

- Ensaio cronometrado ([seção 11](#11-roteiro-sugerido-para-a-apresentação)) e slides com os números medidos.
- Rotina de exclusão automática de conversas antigas.
- Piloto com clientes reais para medir o tempo de verdade.

## 11. Roteiro sugerido para a apresentação

1. **O problema** (1 min): 5 minutos por pedido, atendente repetindo as mesmas perguntas.
2. **A ideia** (1 min): o LLM só lê, o código decide; preço e estoque vêm do sistema.
3. **Demonstração ao vivo** (5 min), no simulador com o cronômetro na tela. Os controles ficam em **Roteiro da demo**, embaixo do histórico; antes de repetir um cliente, toque em **Novo pedido**, no topo do chat:
   1. Cliente recorrente: "oi" e confirmar. O cronômetro para em cerca de 15 s. Deixe a entrega correr (cerca de 45 s): o rastreio avança, o mapa mostra o motoboy e o bot anuncia a chegada.
   2. Cliente novo pergunta "quais botijões vocês têm?" e depois manda tudo numa mensagem.
   3. Sem estoque: **Novo pedido**, **Zerar estoque do P13**, "oi" no cliente recorrente. O bot avisa que está em falta e oferece os outros. Não confirme; toque em **Voltar ao normal**.
   4. Pagamento recusado: **Novo pedido**, **Recusar próximo pagamento**, "oi", confirmar. Se o bot perguntar se quer outro pedido igual (houve um há menos de 10 min), responda **Sim, outro pedido**. Depois da recusa, escolha **Dinheiro** e confirme.
   5. Atendente: **Novo pedido**, "oi", escrever "atendente" e abrir o [painel do atendente](http://localhost:3000/attendant), com o pedido já anotado.
4. **Os números** (2 min): [seção 1](#1-resumo) e a tabela por tipo de cliente.
5. **O que aprendemos** (1 min): o que a simulação revelou ([seção 8](#8-o-que-a-simulação-revelou)).
6. **Próximos passos** (1 min): piloto real, WhatsApp em produção, Groq pago ou outro provedor para volume.

**Plano B:** se o Groq estiver no limite, a demonstração do cliente recorrente funciona só com botões. Abrir o painel do Supabase na véspera para o projeto não estar pausado.

Para ensaiar o plano B, apague o valor de `GROQ_API_KEY` no `.env` e reinicie. Os casos 1, 3, 4 e 5 funcionam com botões ("oi" e "atendente" não dependem do LLM). O cliente novo **não** fecha pedido sem o LLM: grave um vídeo dele no ensaio.

### Ensaio cronometrado

Alguém faz o papel do cliente, digitando no ritmo normal. Anote o tempo que o painel mostra.

| Ensaio | Data | Recorrente | Novo | Com recusa | Apresentação inteira | Observações |
|--------|------|------------|------|------------|----------------------|-------------|
| 1 | | | | | | |
| 2 | | | | | | |
| 3 | | | | | | |

Nos slides, separe o que foi medido no ensaio do que é estimativa da simulação ([seção 6](#6-resultados)).

## 12. Como reproduzir

```bash
npm install
npm run demo                                     # simulador em http://localhost:3000/chat/
npm run simulate                                 # 120 pedidos, relatório em relatorios/
npm run simulate -- --pedidos 300 --semente 7    # a rodada de 300 deste relatório
npm run simulate -- --groq --pedidos 20          # precisão do LLM (gasta cota do Groq)
```
