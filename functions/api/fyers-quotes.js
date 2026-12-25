const FYERS_QUOTES_URL = 'https://api-t1.fyers.in/data/quotes';
const MAX_SYMBOLS_PER_CALL = 50;
const AUTH_ERROR_CODES = new Set([-8, -15, -16, -17]);

function jsonResponse(payload, status = 200) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
    },
  });
}

function resolveAuthHeader(request, body = {}, env = {}) {
  const directAuth = request.headers.get('Authorization');
  if (directAuth && directAuth.includes(':')) {
    return directAuth.replace(/^Bearer\s+/i, '').trim();
  }
  const appId = (
    request.headers.get('X-Fyers-App-Id') ||
    body.appId ||
    body.app_id ||
    (env && env.FYERS_APP_ID) ||
    ''
  ).trim();
  const token = (
    request.headers.get('X-Fyers-Token') ||
    body.accessToken ||
    body.access_token ||
    ''
  ).trim();
  return appId && token ? `${appId}:${token}` : '';
}

function normalizeSymbolList(raw) {
  if (!raw) return [];
  const arr = Array.isArray(raw) ? raw : String(raw).split(',');
  return [...new Set(arr.map((s) => String(s).trim()).filter(Boolean))];
}

async function fetchQuotesBatch(symbols, authHeader) {
  const query = new URLSearchParams({ symbols: symbols.join(',') });
  const res = await fetch(`${FYERS_QUOTES_URL}?${query.toString()}`, {
    method: 'GET',
    headers: {
      Authorization: authHeader,
      Accept: 'application/json',
    },
  });
  const data = await res.json().catch(() => ({}));
  return { status: res.status, ok: res.ok, data };
}

async function handleQuotes(symbols, authHeader) {
  if (!symbols.length) {
    return jsonResponse({
      ok: true,
      endpoint: 'fyers-quotes',
      version: '3.0',
      message: 'Ready. Pass ?symbols=NSE:NIFTY50-INDEX,NSE:NIFTYBANK-INDEX',
      timestamp: new Date().toISOString(),
    });
  }

  if (!authHeader) {
    return jsonResponse(
      { ok: false, s: 'error', code: -16, message: 'Missing FYERS Authorization (appId:accessToken).' },
      401
    );
  }

  const allItems = [];
  for (let i = 0; i < symbols.length; i += MAX_SYMBOLS_PER_CALL) {
    const batch = symbols.slice(i, i + MAX_SYMBOLS_PER_CALL);
    const { status, ok, data } = await fetchQuotesBatch(batch, authHeader);

    if (data.code === -429 || status === 429) {
      return jsonResponse(
        { ok: false, s: 'error', code: -429, message: 'FYERS rate limit reached. Cool down for 60s.' },
        429
      );
    }

    if (AUTH_ERROR_CODES.has(data.code)) {
      return jsonResponse(
        { ok: false, s: 'error', code: data.code, message: data.message || 'FYERS token expired or invalid.' },
        401
      );
    }

    if (!ok || data.s !== 'ok') {
      return jsonResponse(
        { ok: false, s: 'error', code: data.code ?? status, message: data.message || 'FYERS quotes request failed.' },
        ok ? 502 : status
      );
    }

    if (Array.isArray(data.d)) {
      allItems.push(...data.d);
    }
  }

  const normalized = {};
  for (const item of allItems) {
    if (!item || item.s !== 'ok' || !item.v) continue;
    const v = item.v;
    const lp = Number(v.lp ?? 0);
    const ch = Number(v.ch ?? 0);
    const prevClose =
      v.prev_close_price !== undefined && v.prev_close_price !== null
        ? Number(v.prev_close_price)
        : Number((lp - ch).toFixed(2));
    const chp =
      v.chp !== undefined && v.chp !== null
        ? Number(v.chp)
        : prevClose > 0
        ? Number((((lp - prevClose) / prevClose) * 100).toFixed(2))
        : 0;

    normalized[item.n] = {
      symbol: item.n,
      lp,
      ch,
      chp,
      prevClose,
      open: Number(v.open_price ?? lp),
      high: Number(v.high_price ?? lp),
      low: Number(v.low_price ?? lp),
      volume: Number(v.volume ?? 0),
      bid: Number(v.bid ?? 0),
      ask: Number(v.ask ?? 0),
    };
  }

  return jsonResponse({
    ok: true,
    s: 'ok',
    count: Object.keys(normalized).length,
    quotes: normalized,
    d: allItems,
    timestamp: new Date().toISOString(),
  });
}

export async function onRequestGet({ request, env }) {
  const url = new URL(request.url);
  if (url.searchParams.get('health') === '1') {
    return jsonResponse({ ok: true, endpoint: 'fyers-quotes', version: '3.0', timestamp: new Date().toISOString() });
  }
  const symbols = normalizeSymbolList(url.searchParams.get('symbols'));
  return handleQuotes(symbols, resolveAuthHeader(request, {}, env));
}

export async function onRequestPost({ request, env }) {
  const body = await request.json().catch(() => ({}));
  const symbols = normalizeSymbolList(body.symbols);
  return handleQuotes(symbols, resolveAuthHeader(request, body, env));
}
