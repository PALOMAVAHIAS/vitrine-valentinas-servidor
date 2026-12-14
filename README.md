# Vitrine Valentinas — servidor

Servidor pequeno (Node.js + Express) da vitrine do Ateliê Criativo Valentinas.
Ele resolve o problema da vitrine estática atual: o botão de pagar só levava
para a loja genérica da InfinitePay, sem enviar os itens nem o total — a cliente
tinha que refazer o pedido. Agora o servidor cria um link de pagamento na
InfinitePay **com os itens e o total exato do carrinho**.

Também é a base da integração nova BASE OPERACIONAL → vitrine (ver a seção
abaixo e `GET /api/products/sync`): dedicada, separada do Pluga e do Conta Azul.

## Rotas

| Rota | O que faz |
| --- | --- |
| `GET /health` | Saúde do servidor: `{ok: true, ...}` |
| `GET /api/products` | Catálogo com os 46 produtos (`products.json`) |
| `POST /api/frete` | Recebe `{cep}` (destino, 8 dígitos, com ou sem hífen) e cota Correios PAC/SEDEX no Melhor Envio a partir do `CEP_ORIGEM`, com a embalagem padrão das variáveis `FRETE_*`. Devolve `{cep, options: [{service_id, name, price_cents, delivery_min_days, delivery_max_days}]}`. CEP inválido: 400. Sem `MELHOR_ENVIO_TOKEN`: 503 "frete não configurado" (nunca inventa valor). Falha do Melhor Envio: 502 |
| `POST /api/checkout` | Recebe `{items: [{name, quantity}], customer?, shipping?}`, confere preço/estoque contra o catálogo e cria o link do InfinitePay. Devolve `{checkout_url, order_nsu, total_cents}`. Com `shipping: {cep, service_id}` (1=PAC, 2=SEDEX), o servidor **re-cota o frete no Melhor Envio** (nunca aceita preço vindo do navegador), adiciona o item "Frete Correios PAC/SEDEX" ao link, soma ao total e registra `shipping {cep, service_id, service_name, frete_cents}` no pedido. Sem `shipping`, comportamento de antes (retirada/sem frete) |
| `POST /api/webhook/infinitepay` | Recebe o webhook da InfinitePay, confirma com `payment_check` e só marca o pedido como pago quando `paid: true`. Pedidos ficam em `orders.json` |
| `GET /api/products/sync` | **STUB — não implementado.** Devolve 501 com o desenho exato da sincronização com a BASE (abas e campos que vai ler) |

## Como rodar localmente

```bash
cd workspace/vitrine-servidor
npm install
cp .env.example .env   # edite só se precisar mudar handle/URLs; não coloque chave real no repositório
npm start              # ou: npm run dev
```

Teste rápido (sem criar pagamento):

```bash
curl http://localhost:3000/health
curl http://localhost:3000/api/products | head -c 400
curl http://localhost:3000/api/products/sync
curl -X POST http://localhost:3000/api/frete \
  -H 'Content-Type: application/json' \
  -d '{"cep":"01310-100"}'
# sem MELHOR_ENVIO_TOKEN no ambiente, devolve 503 "frete não configurado"
curl -X POST http://localhost:3000/api/checkout \
  -H 'Content-Type: application/json' \
  -d '{"items":[{"name":"BoraPlan — Um dia de cada vez","quantity":1}]}'
# com frete: acrescente "shipping":{"cep":"01310-100","service_id":1} ao corpo;
# o servidor re-cota e soma o PAC ao total
# sem Checkout Integrado habilitado na InfinitePay, o último comando devolve
# erro 502 — é esperado. Veja "Antes de testar o pagamento" abaixo.
```

## Variáveis de ambiente

| Variável | Obrigatória? | O que é |
| --- | --- | --- |
| `INFINITE_HANDLE` | Sim | A InfiniteTag sem o `$`: `ateliecriativovalentinas` |
| `INFINITE_API_KEY` | Não | Chave da integração, começa com `inchk_`. Só para opções do link (ex.: desconto no Pix). **Fica só no servidor, nunca no front-end, nunca em arquivo versionado.** Sem ela o checkout funciona só com a handle |
| `PORT` | Não | Padrão `3000` |
| `PUBLIC_URL` | Não | Padrão `https://www.ateliecriativovalentinas.com.br` |
| `REDIRECT_URL` | Não | Para onde a cliente volta depois de pagar. Padrão `$PUBLIC_URL/obrigado` |
| `WEBHOOK_URL` | Não | Para onde a InfinitePay avisa o pagamento. Padrão `$PUBLIC_URL/api/webhook/infinitepay` |
| `ALLOWED_ORIGINS` | Não | Origens que podem chamar a API. Padrão `*` (só para teste local — em produção, colocar só o domínio da vitrine) |
| `BASE_SHEET_ID` | Não | ID da planilha BASE OPERACIONAL: `1IVxqhzCUCn9T-NiES98DeID0RQXcs1ib3zJ8EhFkJs8` (usado só pelo stub de sincronização) |
| `MELHOR_ENVIO_TOKEN` | Sim, para frete | Token pessoal do Melhor Envio, gerado em **Integrações > Permissões de acesso** marcando só **Cotação de fretes**. Vale **~30 dias**; ao vencer, gerar outro e trocar no painel do Esteio. **Fica só no servidor, nunca no front-end, no chat ou em arquivo versionado.** Sem ele, `/api/frete` responde 503 e checkout com `shipping` não completa |
| `CEP_ORIGEM` | Não | CEP de origem das cotações. Padrão `25730740` (Itaipava) |
| `FRETE_PESO_KG` / `FRETE_ALTURA_CM` / `FRETE_LARGURA_CM` / `FRETE_COMPRIMENTO_CM` | Não | Embalagem típica pronta entrega aprovada pela Paloma em 14/12/2026: `0.5` kg, `6` × `26` × `32` cm (cotação de teste aprovada: Itaipava → SP 01310-100, PAC R$ 23,91 / SEDEX R$ 35,17) |

## Antes de testar o pagamento — a Paloma precisa fazer no InfinitePay

1. No app ou na Conta Web da InfinitePay, abrir **Configurações do Checkout**.
2. Ligar **Habilitar checkout integrado**. Vale na hora, sem pedido de liberação.
3. (Opcional, só se quiser desconto no Pix ou outras opções do link) Criar uma **API Key** nas mesmas configurações, dar um nome (ex.: `vitrine-valentinas`), copiar a chave — ela aparece **uma só vez** — e colocar no servidor como `INFINITE_API_KEY`. Nunca colar a chave na vitrine, no chat ou em arquivo do site.

## Como testar com R$ 1,00

A InfinitePay **não tem ambiente de testes**. O teste é uma compra real:

1. Com o servidor no ar e o Checkout Integrado habilitado, montar um carrinho de R$ 1,00 na vitrine (o mínimo por pedido é R$ 1,00).
2. Pagar com **Pix** (taxa zero) e conferir: o link de pagamento deve vir com o item e o total exato do carrinho, e depois do pagamento a cliente volta para a `redirect_url`.
3. Conferir em `orders.json` que o pedido ficou com `status: "paid"`.
4. Se quiser, estornar a compra de R$ 1,00 pelo app da InfinitePay.
5. Repetir o teste com cartão, se quiser validar o parcelamento em até 12x (taxa do cartão: 4,20% no crédito à vista D+1, segundo a InfinitePay).

## Como subir no Esteio (plano Hobby, R$ 19,90/mês)

Escolha da Paloma em 08/12/2026: Esteio Cloud, Hobby R$ 19,90/mês, servidor em
São Paulo, cobrança em real. O repositório vai para o GitHub e o Esteio faz
deploy a cada push; também aceita a imagem Docker (`Dockerfile` incluído).

1. Criar a conta no Esteio (a Paloma cria com os dados dela — CPF/CNPJ, e-mail e
   cartão para a cobrança em real).
2. Criar um projeto/serviço apontando para este repositório (ou para a imagem
   Docker), com as variáveis de ambiente da tabela acima — `INFINITE_API_KEY`
   e `MELHOR_ENVIO_TOKEN` como **segredos** do painel, nunca em arquivo. O
   token do Melhor Envio a Paloma gera na conta dela (Integrações >
   Permissões de acesso, só Cotação de fretes, vale ~30 dias) e cola direto
   no painel do Esteio — nunca no chat. Depois de salvar, testar
   `POST /api/frete` com um CEP conhecido e conferir PAC/SEDEX.
3. O serviço ganha um endereço `*.up.esteio.cloud` com HTTPS. Testar o
   `/health` e o checkout de R$ 1,00 nesse endereço primeiro.
4. Apontar o domínio: no painel do registrador do domínio
   `www.ateliecriativovalentinas.com.br`, criar um **CNAME** apontando para o
   endereço do Esteio (ver a documentação de domínios do Esteio). Só depois
   que o CNAME propagar, a vitrine passa a responder no domínio próprio.
5. Ajustar `PUBLIC_URL`, `REDIRECT_URL` e `WEBHOOK_URL` para o domínio próprio
   e restringir `ALLOWED_ORIGINS` a ele.

> Atenção: a vitrine (artifact `vitrine`, página estática) continua separada.
> Para o checkout funcionar, o botão "Pagar" da vitrine precisa chamar
> `POST {servidor}/api/checkout` com o carrinho e abrir a `checkout_url`
> devolvida — em vez do link genérico para a loja da InfinitePay.

## Integração BASE → vitrine (ainda não implementada)

Desenho completo no retorno de `GET /api/products/sync` e no relatório
`workspace/research_notes/vitrine-servidor-20261208.md`.

Resumo: leitura **somente** da planilha BASE OPERACIONAL
(`1IVxqhzCUCn9T-NiES98DeID0RQXcs1ib3zJ8EhFkJs8`), abas `CÓDIGOS DE BARRAS`
(SKU, descrição, preço de loja, custo, NCM, loja, status) e `FICHA TÉCNICA`
(nome, preço, custo, tempo, NCM, loja, APROVADO PARA CADASTRO?). Só entram
na vitrine produtos USADO com preço de loja preenchido. **Nada é escrito na
BASE e nada toca no Pluga nem no Conta Azul.**

Falta decidir com a Paloma, antes de implementar: qual campo marca o produto
pronto para a vitrine; onde ficam as fotos; como fica o estoque (a BASE não
tem coluna de estoque explícita); e a frequência da sincronização. Também
falta uma credencial somente leitura no Google Sheets (conta de serviço /
OAuth) com acesso só a esta planilha — por isso o sync está como stub nesta
versão.

## Arquivos

- `server.js` — o servidor (Express)
- `products.json` — catálogo com os 46 produtos, preços exatos conferidos em 08/12/2026
- `package.json`, `Dockerfile`, `.dockerignore`, `.gitignore`
- `.env.example` — modelo de variáveis (sem segredos reais)
- `orders.json` — pedidos criados/pagos (criado vazio; está no `.gitignore`, não versionar)
