/**
 * Vitrine Valentinas — servidor de checkout + catálogo
 * Ateliê Criativo Valentinas, Itaipava / Petrópolis-RJ
 *
 * O que faz:
 *  - GET  /health                    — saúde do servidor
 *  - GET  /api/products              — catálogo (46 produtos, products.json)
 *  - POST /api/checkout              — cria link do InfinitePay Checkout Integrado
 *                                        com os itens e o total exato do carrinho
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
  console.log(new Date().toISOString(), ...args);
}

app.get('/health', (req, res) => {
  res.json({ ok: true, service: 'vitrine-valentinas', time: new Date().toISOString() });
});

app.get('/api/products', (req, res) => {
  const catalog = loadProducts();
  res.json(catalog);
});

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

app.post('/api/checkout', async (req, res) => {
  try {
    const { items, customer } = req.body || {};
    if (!Array.isArray(items) || items.length === 0) {
      return res.status(400).json({ error: 'Carrinho vazio: envie items: [{name, quantity}]' });
    }
    if (items.length > 50) {
      return res.status(400).json({ error: 'Carrinho com itens demais (máx. 50 linhas).' });
    }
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
    if (totalCents < 100) {
      return res.status(400).json({ error: 'Total mínimo do pedido: R$ 1,00.' });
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
    if (INFINITE_API_KEY) headers['X-Api-Key'] = INFINITE_API_KEY;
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
      checkout_url: data.url,
      created_at: new Date().toISOString(),
    });
    saveOrders(orders);
    log(`Pedido ${orderNsu} criado: R$ ${(totalCents / 100).toFixed(2)} (${infiniteItems.length} itens)`);
    res.json({ checkout_url: data.url, order_nsu: orderNsu, total_cents: totalCents });
  } catch (err) {
    log('Erro em /api/checkout:', err.message);
    if (err && err.name === 'AbortError') {
      return res.status(502).json({ error: 'A InfinitePay demorou demais para responder. Tente novamente.' });
    }
    res.status(500).json({ error: 'Erro interno ao criar o checkout. Tente novamente.' });
  }
});

app.post('/api/webhook/infinitepay', async (req, res) => {
  try {
    const body = req.body || {};
    const { slug, order_nsu, transaction_nsu } = body;
    log(`Webhook recebido: order_nsu=${order_nsu || '?'} slug=${slug || '?'}`);
    if (!order_nsu || !slug) {
      log('Webhook sem order_nsu/slug; ignorado.');
      return res.status(200).json({ ok: true, verified: false, reason: 'missing order_nsu/slug' });
    }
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
    return res.status(200).json({ ok: true, verified: paid });
  } catch (err) {
    log('Erro em /api/webhook/infinitepay:', err.message);
    return res.status(200).json({ ok: true, verified: false, reason: 'internal error, logged' });
  }
});

app.use((req, res) => res.status(404).json({ error: 'Rota não encontrada.' }));

app.listen(PORT, '0.0.0.0', () => {
  log(`Vitrine Valentinas rodando na porta ${PORT} — handle InfinitePay: ${INFINITE_HANDLE}`);
  log('Checkout Integrado: POST /api/checkout -> InfinitePay /links; webhook: POST /api/webhook/infinitepay');
});
