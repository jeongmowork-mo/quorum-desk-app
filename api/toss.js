// Vercel serverless function that proxies read-only Toss Securities Open API calls.
// The real client_id / client_secret live only in Vercel environment variables —
// never sent to the browser. This file NEVER creates, modifies, or cancels orders;
// it only reads market data and (optionally) holdings.
//
// IMPORTANT — IP allowlist: Toss Open API requires the caller's IP to be registered
// in advance (WTS > Open API > 허용 IP 관리). Vercel serverless functions do not have
// a fixed outbound IP by default, so calls may get blocked with 403 until you set up
// a static-IP option (see README.md "IP 허용 목록" section).

const TOSS_BASE = 'https://openapi.tossinvest.com';

let cachedToken = null; // { access_token, expires_at }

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
    body: new URLSearchParams({
      grant_type: 'client_credentials',
      client_id: clientId,
      client_secret: clientSecret,
    }),
  });
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(`토큰 발급 실패 (${res.status}): ${text}`);
  }
  const data = await res.json();
  cachedToken = {
    access_token: data.access_token,
    expires_at: Date.now() + (data.expires_in ? data.expires_in * 1000 : 3600_000),
  };
  return cachedToken.access_token;
}

// Whitelist of read-only paths this proxy will forward. Order endpoints are
// intentionally excluded — this app never places, modifies, or cancels trades.
const ALLOWED_PATHS = [
  '/api/v1/prices',
  '/api/v1/candles',
  '/api/v1/stocks',
  '/api/v1/orderbook',
  '/api/v1/trades',
  '/api/v1/price-limits',
  '/api/v1/exchange-rate',
  '/api/v1/market-calendar/KR',
  '/api/v1/market-calendar/US',
  '/api/v1/holdings',
  '/api/v1/accounts',
];

export default async function handler(req, res) {
  if (req.method !== 'GET') {
    res.status(405).json({ error: { message: 'Method not allowed (read-only proxy)' } });
    return;
  }

  const { path, ...query } = req.query;
  if (!path || !ALLOWED_PATHS.includes(path)) {
    res.status(400).json({ error: { message: '허용되지 않은 경로입니다: ' + path } });
    return;
  }

  try {
    const token = await getAccessToken();
    const qs = new URLSearchParams(query).toString();
    const url = `${TOSS_BASE}${path}${qs ? '?' + qs : ''}`;

    const headers = { Authorization: `Bearer ${token}` };
    // Account-scoped endpoints need the account header. Never accept this from
    // the browser directly — always read it from our own env var.
    if (path === '/api/v1/holdings' || path === '/api/v1/accounts') {
      if (process.env.TOSS_ACCOUNT_SEQ) {
        headers['X-Tossinvest-Account'] = process.env.TOSS_ACCOUNT_SEQ;
      }
    }

    const upstream = await fetch(url, { headers });
    const data = await upstream.json();
    res.status(upstream.status).json(data);
  } catch (err) {
    res.status(502).json({ error: { message: err.message } });
  }
}
