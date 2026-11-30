# RevGás AI Flow

Protótipo de um atendente com IA que recebe pedidos de gás por chat e cria a venda no sistema RevGás. Projeto de Extensão do iCEV (Engenharia de Software, 2026.2).

**[Relatório do projeto](docs/relatorio.md):** problema, solução, resultados da simulação de 300 pedidos e roteiro da apresentação.

## Desafio

Hoje um pedido leva cerca de **5 minutos**. O objetivo é reduzir esse tempo ao máximo. O **tempo do pedido** é medido do primeiro "oi" até a venda criada.

## Escopo do protótipo

- Cliente recorrente: reconhecido pelo telefone, recebe "o mesmo de sempre" em poucos toques.
- Cliente novo: cadastro e pedido na mesma conversa.
- Demonstração em simulador de chat web, com cronômetro e histórico do tempo de cada pedido.
- Canal WhatsApp (Cloud API da Meta, número de teste) como adaptador opcional.

## Decisões

O que queremos resolver está no [PRD](docs/PRD.md). O fluxo da conversa está em [docs/conversa.md](docs/conversa.md). As decisões de arquitetura ficam em [`docs/adr`](docs/adr). Comece pela [ADR 0001](docs/adr/0001-arquitetura-do-prototipo.md).

## Stack

TypeScript, NestJS, Postgres (Supabase gratuito), Groq (modelo aberto), simulador web em React. API da RevGás simulada por um mock fiel à documentação pública.

## Como rodar

Requer Node 22.12 ou superior (o CI usa a versão do `.nvmrc`).

```bash
npm install
cp .env.example .env   # opcional: sem .env, sobe em modo mock com valores padrão
npm run start:dev      # http://localhost:3000/health
```

Com `REVGAS_USE_MOCK=true` (padrão) nada é enviado à API real da RevGás. Sem `DATABASE_URL`, o banco é um PGlite em memória, já migrado; com ela, rode `npm run db:migrate` antes da primeira subida. A configuração é validada na subida; se faltar ou sobrar algo, a aplicação não sobe e lista as variáveis com problema, sem mostrar os valores.

### Simulador de chat

```bash
npm run demo   # compila e sobe; abra http://localhost:3000/chat/
```

A tela usa o mesmo núcleo de conversa do canal WhatsApp. Escolha o cliente simulado (recorrente, sem pedidos ou novo). Sem `GROQ_API_KEY`, só os botões são entendidos; para escrever livremente, use uma chave do plano gratuito da Groq. O botão de alfinete, ao lado do campo, manda a localização do computador (o navegador pede permissão), como o cliente faria pelo WhatsApp; sem permissão, manda um ponto de demonstração no centro de Teresina. O bot acha a rua e o bairro pelo mapa e pede só o número. O simulador só responde na própria máquina, e com a RevGás simulada.

Para testar contra a API real, só na revenda de teste:

```bash
# .env
REVGAS_USE_MOCK=false
REVGAS_ESTABLISHMENT_ID=2580
SIMULATOR_REAL_API=true
```

Com qualquer outra revenda, a aplicação não sobe. Na revenda de teste, cada venda confirmada vira um pedido de verdade no sistema da RevGás, com aviso de nova venda.

Depois da venda, o simulador encena a entrega em ritmo acelerado (cerca de 45 s): aguardando confirmação, procurando motoboy, motoboy a caminho (com a localização dele num mapa que se move no chat) e a chegada. O rastreio aparece na coluna da direita. É tudo fictício (motoboy, placa, rota) e não chama a RevGás real; com a RevGás simulada, o mock registra o entregador. No WhatsApp não há entrega simulada.

Ao lado do chat, o painel de tempo mostra o cronômetro do pedido, a comparação com os 5 minutos de hoje e o histórico com o tempo por etapa (LLM, RevGás e o restante, que é principalmente o cliente respondendo).

Para mexer na tela com recarga automática, rode `npm run start:dev` e, em outro terminal, `npm run web:dev` (http://localhost:5173/chat/).

### WhatsApp (opcional)

Canal real com o número de teste gratuito da Meta, no mesmo núcleo de conversa do simulador. Mantenha `REVGAS_USE_MOCK=true`: com a API real, um pedido feito pelo WhatsApp vira venda de verdade.

1. Em [developers.facebook.com](https://developers.facebook.com), crie um app com o produto WhatsApp. Em "API Setup", pegue o token de acesso (o temporário vale 24 horas) e o ID do número de teste, e cadastre o seu telefone como destinatário. O App Secret fica em "App settings > Basic".
2. No `.env`, preencha `WHATSAPP_TOKEN`, `WHATSAPP_PHONE_NUMBER_ID`, `WHATSAPP_APP_SECRET` e `WHATSAPP_VERIFY_TOKEN` (uma frase longa que você inventa). Suba com `npm run demo`.
3. Abra um túnel gratuito com o [cloudflared](https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/do-more-with-tunnels/trycloudflare/), que não pede conta:

   ```bash
   cloudflared tunnel --url http://localhost:3000
   ```

4. Na Meta, em "WhatsApp > Configuration", informe `https://<endereço-do-túnel>/whatsapp/webhook` e o mesmo `WHATSAPP_VERIFY_TOKEN`, e assine o campo `messages`. O endereço muda a cada vez que o túnel sobe.

Pelo túnel, o webhook só aceita mensagens assinadas pela Meta, e o simulador e o painel do atendente respondem 404. `/health` e `/metrics` (tempos dos pedidos, sem dados pessoais) ficam visíveis a quem tiver o endereço: feche o túnel depois da demo. Não use `--http-host-header`, que faria o pedido de fora parecer local.

Limites do adaptador: só texto, botões, listas e localização são lidos (áudio e imagem ficam sem resposta); falha de envio não é repetida; o aviso de despacho sai na próxima mensagem do cliente. Os clientes do mock são fictícios, então o seu telefone entra como cliente novo.

| Comando | O que faz |
|---------|-----------|
| `npm run check` | Formatação, lint, tipos, testes e e2e, na mesma ordem do CI |
| `npm test` / `npm run test:e2e` | Testes de unidade (`src/**/*.spec.ts`) e e2e (`test/**/*.e2e-spec.ts`). O e2e [`demo-roteiro`](test/demo-roteiro.e2e-spec.ts) roda o roteiro da apresentação inteiro (recorrente com Pix e entrega, cliente novo com localização, perguntas, atendente, cancelamento) contra um mock com as regras da API real: se ele quebrar, a demo quebra |
| `npm run lint` | oxlint com regras que usam tipos |
| `npm run format` | Prettier |
| `npm run build` | Compila a API para `dist/` e a tela para `web/dist/` |
| `npm run db:generate` | Gera a migration SQL a partir de `src/database/schema.ts` |
| `npm run db:migrate` | Aplica as migrations no `DATABASE_URL` (Supabase) |
| `npm run db:check` | Falha se o schema mudou sem migration (roda no CI) |
| `npm run test:llm:live` | Extração contra o Groq real (gasta cota; precisa de `GROQ_API_KEY`) |
| `npm run test:contract:real` | Contrato de leitura contra a API real da RevGás |
| `npm run simulate` | Simula pedidos em lote e gera um relatório (abaixo) |

### Simulação em lote

`npm run simulate` roda 120 pedidos de clientes fictícios contra o núcleo real da conversa, com a RevGás simulada e o banco em memória. Os cenários incluem recorrente, cliente novo, Pix, cartão, dinheiro com troco, quem não sabe o endereço, perguntas sobre modelos, prazo e preço, falta de estoque, pagamento recusado, cancelamento, abandono e pedido de atendente. O relógio é virtual: conta o cliente lendo, digitando e tocando, mais o tempo do bot. O resumo sai no terminal; o relatório completo, com as conversas que terminaram diferente do esperado, vai para `relatorios/` (fora do git).

```bash
npm run simulate -- --pedidos 300 --semente 7   # a mesma semente repete a rodada
npm run simulate -- --groq --pedidos 20         # texto vai ao Groq e mede a precisão da extração
```

Sem `--groq`, o LLM é roteirizado: cada frase do cliente vem com a extração que um modelo correto daria, então a rodada é grátis e reproduzível. Com `--groq`, só a chave do Groq sai do `.env`; banco e RevGás continuam simulados. Outras opções: `--saida <arquivo.md>`, `--latencia-api <ms>` (padrão 300 por requisição) e `--latencia-llm <ms>` (padrão 800 por chamada, só sem `--groq`).

## Segurança

Este repositório é público. Não versione chaves, tokens, dados de clientes nem documentação interna da RevGás.

- **Segredos:** chaves ficam só no `.env` (ignorado pelo git; o modelo é o `.env.example`). O CI roda o [gitleaks](https://github.com/gitleaks/gitleaks) no histórico inteiro e falha se achar uma chave. Se uma chave vazar, revogue-a no provedor antes de qualquer outra coisa: apagar o commit não basta.
- **Chave da RevGás:** a chave exposta anteriormente foi revogada e trocada por uma nova (2026-11-30), que fica só no `.env`. O padrão continua sendo o mock (`REVGAS_USE_MOCK=true`); com a API real, o simulador só cria vendas na revenda de teste 2580 (`SIMULATOR_REAL_API`).
- **Dados pessoais:** guardamos o mínimo. CPF só é pedido se a nota fiscal exigir (`CPF_REQUIRED`). Telefone, endereço e texto das mensagens ficam só no banco; não vão para log (`toLogSafe`, logger do Drizzle desligado, erros logam só o tipo).
- **Terceiros:** o texto do cliente é enviado ao Groq para extrair o pedido. Sem `GROQ_API_KEY`, nada sai e a conversa segue só com botões. Quando o cliente manda a localização, o ponto (só as coordenadas, sem nome ou telefone) vai ao OpenStreetMap para achar a rua e o bairro; `REVERSE_GEOCODING=false` desliga. Isso precisa constar na política de privacidade antes do uso real.

### Retenção de dados

| Dado | Onde | Quanto tempo |
|------|------|--------------|
| Conversa e mensagens (telefone, endereço, texto) | Banco (`conversations`, `messages`) | Enquanto a conversa estiver ativa. A sessão expira após `CONVERSATION_TTL_MINUTES` sem mensagem (padrão 30) e deixa de ser retomada |
| Métricas do pedido (tempos, turnos, resultado) | Banco (`order_metrics`) | Sem dado do cliente além da ligação com a conversa; mantidas para medir o ganho sobre os 5 minutos de hoje |
| Demonstração | PGlite em memória (sem `DATABASE_URL`) | Some quando o processo termina |

**Limitação atual:** expirar a sessão não apaga as linhas do banco, e ainda não há rotina de exclusão automática. No Supabase real, o teto deve ser **90 dias** para conversas e mensagens, e a rotina de exclusão precisa existir antes do uso com clientes de verdade ([ADR 0002](docs/adr/0002-banco-de-dados.md)). Um pedido de exclusão do cliente (LGPD) é atendido apagando a conversa, e as mensagens e métricas saem junto (`ON DELETE CASCADE`).
