// Vercel serverless function that places a REAL order via Toss Securities Open API.
//
// SAFETY MODEL — read this before changing anything:
// - This endpoint NEVER fires on its own. It only runs when the browser sends a
//   POST request, which only happens when the person clicks the final confirm
//   button in the UI after typing the ticker symbol to confirm (see public/index.html).
// - There is no scheduler, no cron, no automatic retry loop here. One click = one
//   attempt. If it fails, the person must consciously click again.
// - clientOrderId is required and must be unique per attempt, so accidental
//   double-submits don't create two orders (Toss rejects duplicate clientOrderId
//   with idempotency-key-conflict / request-in-progress).

const TOSS_BASE = 'https://openapi.tossinvest.com';
let cachedToken = null;

async function getAccessToken() {
  if (cachedToken && cachedToken.expires_at > Date.now() + 30_000) {
    return cachedToken.access_token;
  }
  const clientId = process.env.TOSS_CLIENT_ID;
  const clientSecret = process.env.TOSS_CLIENT_SECRET;
  if (!clientId || !clientSecret) {
    throw new Error('TOSS_CLIENT_ID / TOSS_CLIENT_SECRET 환경변수가 설정되지 않았습니다.');
  }
  const res = await fetch(`${TOSS_BASE}/oauth2/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'client_credentials', client_id: clientId, client_secret: clientSecret }),
  });
  if (!res.ok) throw new Error(`토큰 발급 실패 (${res.status})`);
  const data = await res.json();
  cachedToken = { access_token: data.access_token, expires_at: Date.now() + (data.expires_in ? data.expires_in * 1000 : 3600_000) };
  return cachedToken.access_token;
}

export default async function handler(req, res) {
  if (req.method !== 'POST') {
    res.status(405).json({ error: { message: 'Method not allowed' } });
    return;
  }

  const { symbol, side, quantity, orderType, price, market, clientOrderId, confirmSymbol } = req.body || {};

  // Hard guard: the person must have re-typed the exact symbol in the UI as a
  // last-second confirmation. If it doesn't match what they're about to buy/sell,
  // refuse — this is on purpose, not a bug.
  if (!symbol || !confirmSymbol || String(confirmSymbol).trim().toUpperCase() !== String(symbol).trim().toUpperCase()) {
    res.status(400).json({ error: { message: '확인 문구가 종목코드와 일치하지 않습니다. 주문을 보내지 않았습니다.' } });
    return;
  }
  if (!['BUY', 'SELL'].includes(side)) {
    res.status(400).json({ error: { message: 'side는 BUY 또는 SELL 이어야 합니다.' } });
    return;
  }
  if (!quantity || Number(quantity) <= 0) {
    res.status(400).json({ error: { message: '수량이 올바르지 않습니다.' } });
    return;
  }
  if (!clientOrderId) {
    res.status(400).json({ error: { message: 'clientOrderId가 필요합니다 (중복 주문 방지용).' } });
    return;
  }
  if (!process.env.TOSS_ACCOUNT_SEQ) {
    res.status(500).json({ error: { message: 'TOSS_ACCOUNT_SEQ 환경변수가 설정되지 않았습니다.' } });
    return;
  }

  try {
    const token = await getAccessToken();
    const body = {
      clientOrderId,
      symbol,
      market: market || 'KR',
      side,
      quantity: Number(quantity),
      orderType: orderType === 'MARKET' ? 'MARKET' : 'LIMIT',
    };
    if (body.orderType === 'LIMIT') {
      if (!price) { res.status(400).json({ error: { message: '지정가 주문은 price가 필요합니다.' } }); return; }
      body.price = Number(price);
    }

    const upstream = await fetch(`${TOSS_BASE}/api/v1/orders`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
        'X-Tossinvest-Account': process.env.TOSS_ACCOUNT_SEQ,
      },
      body: JSON.stringify(body),
    });
    const data = await upstream.json();
    res.status(upstream.status).json(data);
  } catch (err) {
    res.status(502).json({ error: { message: err.message } });
  }
}
