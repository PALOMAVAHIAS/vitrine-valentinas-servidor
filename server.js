/**
 * Vitrine Valentinas — servidor de checkout + catálogo
 * Ateliê Criativo Valentinas, Itaipava / Petrópolis-RJ
 *
 * O que faz:
 *  - GET  /health                    — saúde do servidor
 *  - GET  /api/products              — catálogo (46 produtos, products.json)
 *  - POST /api/frete                 — cota frete Correios (PAC/SEDEX) no Melhor
 *                                        Envio, a partir do CEP de origem da loja
 *  - POST /api/checkout              — cria link do InfinitePay Checkout Integrado
 *                                        com os itens e o total exato do carrinho;
 *                                        aceita shipping {cep, service_id} opcional
 *                                        (frete RE-COTADO no servidor, nunca o
 *                                        preço que vem do navegador)
 *  - POST /api/webhook/infinitepay   — recebe o webhook e confirma via payment_check;
 *                                        só marca o pedido como pago quando paid:true
 *  - GET  /api/products/sync         — STUB: sincronização BASE -> vitrine,
 *                                        NÃO implementada (ver o objeto de retorno)
 *
 * O que NÃO faz (de propósito):
 *  - Não edita a BASE OPERACIONAL, não toca no Pluga nem no Conta Azul.
 *  - Não guarda nenhuma chave/segredo em arquivo: INFINITE_API_KEY vem de variável
 *    de ambiente e nunca vai para o front-end nem para log.
 *  - Não confia no preço que vem do navegador: o preço de cada item é conferido
 *    contra products.json antes de criar o link de pagamento.
 *
 * InfinitePay Checkout Integrado (documentação oficial):
 *  - Criar link:  POST https://api.checkout.infinitepay.io/links
 *    body: { handle, items: [{description, quantity, price}], order_nsu,
 *            redirect_url, webhook_url, customer? }
 *    price em CENTAVOS. A handle sozinha basta; a API key (inchk_...) só é
 *    obrigatória para opções do link e vai no header X-Api-Key, só no servidor.
 *  - Confirmar:   POST https://api.checkout.infinitepay.io/payment_check
 *    Só liberar o pedido quando a resposta tiver paid: true.
 *    O webhook da InfinitePay NÃO tem assinatura: nunca confie só nele.
 *  - Não há ambiente de testes: o teste é uma compra real de R$ 1,00 no Pix.
 */
'use strict';

const express = require('express');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const app = express();
app.use(express.json({ limit: '100kb' }));

// CORS simples: em produção, restrinja ALLOWED_ORIGINS ao domínio da vitrine.
const ALLOWED_ORIGINS = (process.env.ALLOWED_ORIGINS || '*').split(',').map(s => s.trim());
app.use((req, res, next) => {
  const origin = req.headers.origin;
  if (ALLOWED_ORIGINS.includes('*') || (origin && ALLOWED_ORIGINS.includes(origin))) {
    res.setHeader('Access-Control-Allow-Origin', origin || '*');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  }
  if (req.method === 'OPTIONS') return res.sendStatus(204);
  next();
});

const PORT = Number(process.env.PORT || 3000);
const INFINITE_HANDLE = process.env.INFINITE_HANDLE || 'ateliecriativovalentinas';
const INFINITE_API_KEY = process.env.INFINITE_API_KEY || '';
const PUBLIC_URL = process.env.PUBLIC_URL || 'https://www.ateliecriativovalentinas.com.br';
const REDIRECT_URL = process.env.REDIRECT_URL || `${PUBLIC_URL}/obrigado`;
const WEBHOOK_URL = process.env.WEBHOOK_URL || `${PUBLIC_URL}/api/webhook/infinitepay`;
const BASE_SHEET_ID = process.env.BASE_SHEET_ID || '1IVxqhzCUCn9T-NiES98DeID0RQXcs1ib3zJ8EhFkJs8';

const INFINITE_LINKS_URL = 'https://api.checkout.infinitepay.io/links';
const INFINITE_CHECK_URL = 'https://api.checkout.infinitepay.io/payment_check';

// Frete Correios via Melhor Envio. Token pessoal da Paloma (permissão
// "Cotação de fretes"), gerado em Integrações > Permissões de acesso no
// Melhor Envio, vale ~30 dias. Fica SÓ em variável de ambiente do servidor.
const MELHOR_ENVIO_TOKEN = process.env.MELHOR_ENVIO_TOKEN || '';
const MELHOR_ENVIO_CALCULATE_URL = 'https://www.melhorenvio.com.br/api/v2/me/shipment/calculate';
const CEP_ORIGEM = (process.env.CEP_ORIGEM || '25730740').replace(/\D/g, '');
const FRETE_PACOTE = {
  weight: Number(process.env.FRETE_PESO_KG || 0.5),
  height: Number(process.env.FRETE_ALTURA_CM || 6),
  width: Number(process.env.FRETE_LARGURA_CM || 26),
  length: Number(process.env.FRETE_COMPRIMENTO_CM || 32),
};
const FRETE_SERVICOS = '1,2'; // 1 = PAC, 2 = SEDEX (Correios)

const PRODUCTS_PATH = path.join(__dirname, 'products.json');
const ORDERS_PATH = path.join(__dirname, 'orders.json');

function loadProducts() {
  return JSON.parse(fs.readFileSync(PRODUCTS_PATH, 'utf8'));
}
function loadOrders() {
  try {
    return JSON.parse(fs.readFileSync(ORDERS_PATH, 'utf8'));
  } catch { return []; }
}
function saveOrders(orders) {
  fs.writeFileSync(ORDERS_PATH, JSON.stringify(orders, null, 2) + '\n', 'utf8');
}
function log(...args) {
  // Nunca logar a API key nem corpos com segredo.
  console.log(new Date().toISOString(), ...args);
}

app.get('/health', (req, res) => {
  res.json({ ok: true, service: 'vitrine-valentinas', time: new Date().toISOString() });
});

// ---------------------------------------------------------------- catálogo
app.get('/api/products', (req, res) => {
  const catalog = loadProducts();
  res.json(catalog);
});

// ------------------------------------------------- sincronização com a BASE
// STUB — NÃO IMPLEMENTADO. Ver README.md ("Integração BASE -> vitrine").
app.get('/api/products/sync', (req, res) => {
  res.status(501).json({
    status: 'NOT_IMPLEMENTED',
    message: 'Sincronização automática BASE OPERACIONAL -> vitrine ainda não implementada. Nenhuma leitura na planilha foi feita.',
    base_sheet_id: BASE_SHEET_ID,
    design: {
      direction: 'somente leitura; nunca escreve na BASE, nunca toca no Pluga nem no Conta Azul',
      source_of_truth: 'BASE OPERACIONAL VALENTINAS (FICHA TÉCNICA / CÓDIGOS DE BARRAS) é a fonte de custo e preço',
      reads: [
        { tab: 'CÓDIGOS DE BARRAS', fields: ['SKU (código)', 'Descrição (nome do produto)', 'Preço de loja', 'Custo', 'NCM', 'Loja (141/150)', 'Status (USADO/LIVRE)'] },
        { tab: 'FICHA TÉCNICA', fields: ['Nome', 'Preço de loja', 'Custo', 'Tempo de produção', 'NCM', 'Loja', 'APROVADO PARA CADASTRO?'] },
        { tab: 'NCM CONTA AZUL', fields: ['NCM', 'ID NCM CA'] },
        { tab: 'AUTOMAÇÃO CONTA AZUL', fields: ['apenas consulta; NÃO alterar'] },
      ],
      rule: 'Só entram na vitrine produtos com status USADO na aba CÓDIGOS DE BARRAS e com preço de loja preenchido. Produtos personalizáveis entram com preço "a partir de".',
      open_questions: [
        'Qual campo da BASE marca que um produto está pronto para a vitrine? (ex.: APROVADO PARA CADASTRO? / SINCRONIZAR?) — confirmar com a Paloma, não inventar.',
        'Onde ficam as fotos: na BASE, nos mockups do Bindylab (2160x2700) ou upload direto na vitrine?',
        'Estoque na vitrine: a BASE não tem coluna de estoque explícita — usar o estoque do Ordena ou outro controle?',
        'Frequência: imediata ao aprovar a ficha, ou periódica (ex.: a cada hora / diária)?',
      ],
      needs_before_implementation: [
        'Conta de serviço / OAuth somente leitura no Google Sheets, com acesso só a esta planilha.',
        'Decisão da Paloma sobre os 4 pontos acima.',
        'Teste em modo somente leitura, comparando catálogo gerado x catálogo atual, antes de qualquer publicação automática.',
      ],
    },
  });
});

// ------------------------------------------------------------------- frete
function normalizarCep(cep) {
  return String(cep == null ? '' : cep).replace(/\D/g, '');
}

// Cota PAC/SEDEX no Melhor Envio. Devolve [{service_id, name, price_cents,
// delivery_min_days, delivery_max_days}]. Erros vêm com .statusHttp para a
// rota responder sem vazar token nem corpo bruto da resposta.
async function cotarFrete(cepDestino) {
  if (!MELHOR_ENVIO_TOKEN) {
    const err = new Error('Frete não configurado no servidor (MELHOR_ENVIO_TOKEN ausente).');
    err.statusHttp = 503;
    throw err;
  }
  const payload = {
    from: { postal_code: CEP_ORIGEM },
    to: { postal_code: cepDestino },
    package: FRETE_PACOTE,
    services: FRETE_SERVICOS,
  };
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 15000);
  let response;
  try {
    response = await fetch(MELHOR_ENVIO_CALCULATE_URL, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        Authorization: `Bearer ${MELHOR_ENVIO_TOKEN}`,
        'User-Agent': 'Atelie Criativo Valentinas (vitrine) - ateliecriativovalentinas.com.br',
      },
      body: JSON.stringify(payload),
      signal: controller.signal,
    });
  } catch (err) {
    const falha = new Error('Não foi possível cotar o frete agora. Tente novamente.');
    falha.statusHttp = 502;
    falha.cause = err;
    throw falha;
  } finally {
    clearTimeout(timeout);
  }
  const data = await response.json().catch(() => null);
  if (!response.ok || !Array.isArray(data)) {
    log('Melhor Envio calculate falhou:', response.status);
    const falha = new Error('Não foi possível cotar o frete agora. Tente novamente.');
    falha.statusHttp = 502;
    throw falha;
  }
  return data
    .filter(s => s && !s.error && s.price != null)
    .map(s => ({
      service_id: s.id,
      name: s.name,
      price_cents: Math.round(Number(s.custom_price != null ? s.custom_price : s.price) * 100),
      delivery_min_days: s.delivery_range ? s.delivery_range.min : s.delivery_time,
      delivery_max_days: s.delivery_range ? s.delivery_range.max : s.delivery_time,
    }));
}

app.post('/api/frete', async (req, res) => {
  const cep = normalizarCep(req.body && req.body.cep);
  if (!/^\d{8}$/.test(cep)) {
    return res.status(400).json({ error: 'CEP inválido: envie {cep} com 8 dígitos (com ou sem hífen).' });
  }
  try {
    const opcoes = await cotarFrete(cep);
    if (opcoes.length === 0) {
      return res.status(502).json({ error: 'Nenhuma opção de frete dos Correios para este CEP.' });
    }
    res.json({ cep, options: opcoes });
  } catch (err) {
    res.status(err.statusHttp || 502).json({ error: err.message });
  }
});

// ---------------------------------------------------------------- checkout
app.post('/api/checkout', async (req, res) => {
  try {
    const { items, customer, shipping } = req.body || {};
    if (!Array.isArray(items) || items.length === 0) {
      return res.status(400).json({ error: 'Carrinho vazio: envie items: [{name, quantity}]' });
    }
    if (items.length > 50) {
      return res.status(400).json({ error: 'Carrinho com itens demais (máx. 50 linhas).' });
    }

    // Preço SEMPRE conferido contra o catálogo — o que vem do navegador não vale.
    const catalog = loadProducts().products;
    const byName = new Map(catalog.map(p => [p.name, p]));
    const infiniteItems = [];
    let totalCents = 0;
    for (const item of items) {
      const quantity = Number(item.quantity);
      if (!item || typeof item.name !== 'string' || !Number.isInteger(quantity) || quantity < 1 || quantity > 99) {
        return res.status(400).json({ error: `Item inválido no carrinho: ${JSON.stringify(item)}` });
      }
      const product = byName.get(item.name);
      if (!product) {
        return res.status(400).json({ error: `Produto não encontrado no catálogo: ${item.name}` });
      }
      if (product.stock != null && quantity > product.stock) {
        return res.status(400).json({ error: `Quantidade acima do estoque (${product.stock}) para: ${item.name}` });
      }
      infiniteItems.push({ description: product.name, quantity, price: product.price_cents });
      totalCents += product.price_cents * quantity;
    }
    if (totalCents < 100) { // mínimo da InfinitePay: R$ 1,00
      return res.status(400).json({ error: 'Total mínimo do pedido: R$ 1,00.' });
    }

    // Frete opcional: RE-COTA no servidor — preço de frete vindo do
    // navegador nunca é aceito. Sem shipping, o comportamento é o de antes
    // (retirada / sem frete).
    let frete = null;
    if (shipping != null) {
      const cep = normalizarCep(shipping.cep);
      const serviceId = Number(shipping.service_id);
      if (!/^\d{8}$/.test(cep) || !Number.isInteger(serviceId)) {
        return res.status(400).json({ error: 'Frete inválido: envie shipping: {cep (8 dígitos), service_id (1=PAC, 2=SEDEX)}.' });
      }
      let opcoes;
      try {
        opcoes = await cotarFrete(cep);
      } catch (err) {
        return res.status(err.statusHttp || 502).json({ error: err.message });
      }
      const escolhida = opcoes.find(o => o.service_id === serviceId);
      if (!escolhida) {
        return res.status(400).json({ error: 'Serviço de frete indisponível para este CEP.' });
      }
      frete = { cep, service_id: escolhida.service_id, name: escolhida.name, price_cents: escolhida.price_cents };
      infiniteItems.push({ description: `Frete Correios ${escolhida.name}`, quantity: 1, price: escolhida.price_cents });
      totalCents += escolhida.price_cents;
    }

    const orderNsu = `VAL-${new Date().toISOString().slice(0, 10).replace(/-/g, '')}-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;

    const payload = {
      handle: INFINITE_HANDLE,
      items: infiniteItems,
      order_nsu: orderNsu,
      redirect_url: REDIRECT_URL,
      webhook_url: WEBHOOK_URL,
    };
    if (customer && typeof customer === 'object') {
      payload.customer = {
        ...(customer.name ? { name: String(customer.name).slice(0, 100) } : {}),
        ...(customer.email ? { email: String(customer.email).slice(0, 100) } : {}),
        ...(customer.phone_number ? { phone_number: String(customer.phone_number).slice(0, 20) } : {}),
      };
    }

    const headers = { 'Content-Type': 'application/json' };
    if (INFINITE_API_KEY) headers['X-Api-Key'] = INFINITE_API_KEY; // só no servidor, nunca no front

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 15000);
    let response;
    try {
      response = await fetch(INFINITE_LINKS_URL, {
        method: 'POST',
        headers,
        body: JSON.stringify(payload),
        signal: controller.signal,
      });
    } finally {
      clearTimeout(timeout);
    }
    const data = await response.json().catch(() => ({}));
    if (!response.ok || !data.url) {
      log('InfinitePay /links falhou:', response.status, data && data.message ? data.message : 'sem URL de checkout na resposta');
      return res.status(502).json({ error: 'Não foi possível criar o link de pagamento na InfinitePay. Tente novamente.' });
    }

    const orders = loadOrders();
    orders.push({
      order_nsu: orderNsu,
      status: 'created',
      total_cents: totalCents,
      items: infiniteItems,
      ...(frete ? { shipping: { cep: frete.cep, service_id: frete.service_id, service_name: frete.name, frete_cents: frete.price_cents } } : {}),
      checkout_url: data.url,
      created_at: new Date().toISOString(),
    });
    saveOrders(orders);
    log(`Pedido ${orderNsu} criado: R$ ${(totalCents / 100).toFixed(2)} (${infiniteItems.length} itens)`);

    res.json({
      checkout_url: data.url,
      order_nsu: orderNsu,
      total_cents: totalCents,
      ...(frete ? { shipping: { cep: frete.cep, service_id: frete.service_id, service_name: frete.name, frete_cents: frete.price_cents } } : {}),
    });
  } catch (err) {
    log('Erro em /api/checkout:', err.message);
    if (err && err.name === 'AbortError') {
      return res.status(502).json({ error: 'A InfinitePay demorou demais para responder. Tente novamente.' });
    }
    res.status(500).json({ error: 'Erro interno ao criar o checkout. Tente novamente.' });
  }
});

// ----------------------------------------------------------------- webhook
app.post('/api/webhook/infinitepay', async (req, res) => {
  try {
    const body = req.body || {};
    // Campos usuais do webhook: slug (fatura), order_nsu, transaction_nsu.
    const { slug, order_nsu, transaction_nsu } = body;
    log(`Webhook recebido: order_nsu=${order_nsu || '?'} slug=${slug || '?'}`);

    if (!order_nsu || !slug) {
      // Sem identificar o pedido, não há o que confirmar — responde 200 para
      // a InfinitePay não ficar repetindo, e registra o ocorrido.
      log('Webhook sem order_nsu/slug; ignorado.');
      return res.status(200).json({ ok: true, verified: false, reason: 'missing order_nsu/slug' });
    }

    // O webhook NÃO tem assinatura: a confirmação de verdade é o payment_check.
    const checkPayload = { handle: INFINITE_HANDLE, order_nsu, slug };
    if (transaction_nsu) checkPayload.transaction_nsu = transaction_nsu;
    const checkHeaders = { 'Content-Type': 'application/json' };
    if (INFINITE_API_KEY) checkHeaders['X-Api-Key'] = INFINITE_API_KEY;

    let paid = false;
    try {
      const checkController = new AbortController();
      const checkTimeout = setTimeout(() => checkController.abort(), 15000);
      let check;
      try {
        check = await fetch(INFINITE_CHECK_URL, {
          method: 'POST',
          headers: checkHeaders,
          body: JSON.stringify(checkPayload),
          signal: checkController.signal,
        });
      } finally {
        clearTimeout(checkTimeout);
      }
      const checkData = await check.json().catch(() => ({}));
      paid = check.ok && checkData.paid === true;
      if (!paid) log(`payment_check não confirmou pagamento: order_nsu=${order_nsu} status=${check.status}`);
    } catch (err) {
      log(`payment_check falhou (rede): order_nsu=${order_nsu} ${err.message}`);
    }

    const orders = loadOrders();
    const order = orders.find(o => o.order_nsu === order_nsu);
    if (order) {
      order.status = paid ? 'paid' : 'payment_not_confirmed';
      order.paid_at = paid ? new Date().toISOString() : undefined;
      order.webhook_received_at = new Date().toISOString();
      saveOrders(orders);
    } else {
      orders.push({ order_nsu, status: paid ? 'paid' : 'payment_not_confirmed', webhook_received_at: new Date().toISOString(), note: 'Pedido não encontrado em orders.json (pode ter sido criado antes deste servidor).' });
      saveOrders(orders);
    }
    log(`Pedido ${order_nsu}: ${paid ? 'PAGO' : 'pagamento NÃO confirmado'}`);
    // 200 sempre: a InfinitePay repete o webhook quando recebe 400.
    return res.status(200).json({ ok: true, verified: paid });
  } catch (err) {
    log('Erro em /api/webhook/infinitepay:', err.message);
    return res.status(200).json({ ok: true, verified: false, reason: 'internal error, logged' });
  }
});

// Feed de produtos para a sacolinha do Instagram/Facebook (Meta Commerce).
app.get('/feed-meta.xml', (req, res) => {
  const base = 'https://www.ateliecriativovalentinas.com.br';
  const items = JSON.parse(fs.readFileSync(path.join(__dirname, 'catalogo-meta.json'), 'utf8'));
  const esc = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const xmlItems = items.map(p => `    <item>
      <g:id>${esc(p.id)}</g:id>
      <g:title>${esc(p.title)}</g:title>
      <g:description>${esc(p.description)}</g:description>
      <g:link>${base}/produto/${esc(p.id)}</g:link>
      <g:image_link>${base}/${esc(p.image)}</g:image_link>
${(p.images || []).map(i => `      <g:additional_image_link>${base}/${esc(i)}</g:additional_image_link>`).join('\n')}
      <g:availability>in stock</g:availability>
      <g:condition>new</g:condition>
      <g:price>${p.price.toFixed(2)} BRL</g:price>
      <g:brand>Valentinas</g:brand>
    </item>`).join('\n');
  res.setHeader('Content-Type', 'application/xml; charset=utf-8');
  res.send(`<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:g="http://base.google.com/ns/1.0">
  <channel>
    <title>Ateliê Criativo Valentinas</title>
    <link>${base}</link>
    <description>Papelaria criativa e presentes personalizados — Papel, Cola e Carinho!</description>
${xmlItems}
  </channel>
</rss>`);
});

app.use(express.static(path.join(__dirname, 'public')));

// Páginas da vitrine: produto (sacolinha) e checkout (Meta) abrem a mesma vitrine.
app.get(['/produto/:id', '/checkout'], (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

app.use((req, res) => res.status(404).json({ error: 'Rota não encontrada.' }));

app.listen(PORT, '0.0.0.0', () => {
  log(`Vitrine Valentinas rodando na porta ${PORT} — handle InfinitePay: ${INFINITE_HANDLE}`);
  log('Checkout Integrado: POST /api/checkout -> InfinitePay /links; webhook: POST /api/webhook/infinitepay');
});
