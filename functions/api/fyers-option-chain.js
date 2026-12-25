const FYERS_OC_URL = 'https://api-t1.fyers.in/data/options-chain-v3';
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

function parseDdMmYyyy(dateStr) {
  const parts = String(dateStr || '').split('-').map(Number);
  if (parts.length !== 3 || parts.some(Number.isNaN)) return null;
  const [dd, mm, yyyy] = parts;
  return new Date(Date.UTC(yyyy, mm - 1, dd));
}

function countWeekdaysUntil(targetUtcDate) {
  if (!targetUtcDate) return 99;
  const now = new Date();
  const cursor = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  let count = 0;
  while (cursor < targetUtcDate && count < 45) {
    cursor.setUTCDate(cursor.getUTCDate() + 1);
    const day = cursor.getUTCDay();
    if (day !== 0 && day !== 6) count += 1;
  }
  return count;
}

async function fetchOptionChain(params, authHeader) {
  const query = new URLSearchParams({
    symbol: params.symbol,
    strikecount: String(Math.min(50, Math.max(1, Number(params.strikecount || 6)))),
    greeks: String(params.greeks ?? '1'),
  });
  if (params.timestamp) {
    query.set('timestamp', String(params.timestamp));
  }

  const res = await fetch(`${FYERS_OC_URL}?${query.toString()}`, {
    method: 'GET',
    headers: {
      Authorization: authHeader,
      Accept: 'application/json',
    },
  });
  const data = await res.json().catch(() => ({}));
  return { status: res.status, ok: res.ok, data };
}

function buildChainSummary(ocData) {
  const chain = Array.isArray(ocData?.optionsChain) ? ocData.optionsChain : [];
  const underlying = chain.find((row) => row.strike_price === -1 || !row.option_type) || {};
  const calls = chain.filter((row) => row.option_type === 'CE');
  const puts = chain.filter((row) => row.option_type === 'PE');

  const callOi = Number(ocData?.callOi ?? 0);
  const putOi = Number(ocData?.putOi ?? 0);
  const pcr = callOi > 0 ? Number((putOi / callOi).toFixed(2)) : 1.0;

  const callOiChg = calls.reduce((acc, r) => acc + Number(r.oich ?? 0), 0);
  const putOiChg = puts.reduce((acc, r) => acc + Number(r.oich ?? 0), 0);

  const pickBestDelta = (rows, targetAbsDelta = 0.56) => {
    const valid = rows.filter(
      (r) => r.greeks && Number.isFinite(Number(r.greeks.delta)) && Number(r.oi ?? 0) >= 0
    );
    if (!valid.length) return rows[Math.floor(rows.length / 2)] || null;
    return valid.reduce((best, cur) => {
      const dCur = Math.abs(Math.abs(Number(cur.greeks.delta)) - targetAbsDelta);
      const dBest = Math.abs(Math.abs(Number(best.greeks.delta)) - targetAbsDelta);
      return dCur < dBest ? cur : best;
    });
  };

  return {
    spotPrice: Number(underlying.ltp ?? 0),
    futuresPrice: Number(underlying.fp ?? underlying.ltp ?? 0),
    futuresChp: Number(underlying.fpchp ?? underlying.ltpchp ?? 0),
    indiaVix: Number(ocData?.indiavixData?.ltp ?? 0),
    callOi,
    putOi,
    callOiChg,
    putOiChg,
    pcr,
    suggestedCE: pickBestDelta(calls, 0.56),
    suggestedPE: pickBestDelta(puts, 0.56),
  };
}

async function handleOptionChain(params, authHeader) {
  if (!params.symbol) {
    return jsonResponse({
      ok: true,
      endpoint: 'fyers-option-chain',
      version: '3.0',
      message: 'Ready. Pass ?symbol=NSE:SBIN-EQ&strikecount=6&greeks=1',
      timestamp: new Date().toISOString(),
    });
  }

  if (!authHeader) {
    return jsonResponse(
      { ok: false, s: 'error', code: -16, message: 'Missing FYERS Authorization (appId:accessToken).' },
      401
    );
  }

  let result = await fetchOptionChain(params, authHeader);
  if (result.data.code === -429 || result.status === 429) {
    return jsonResponse(
      { ok: false, s: 'error', code: -429, message: 'FYERS rate limit reached. Cool down for 60s.' },
      429
    );
  }
  if (AUTH_ERROR_CODES.has(result.data.code)) {
    return jsonResponse(
      { ok: false, s: 'error', code: result.data.code, message: result.data.message || 'FYERS token expired or invalid.' },
      401
    );
  }
  if (!result.ok || result.data.s !== 'ok') {
    return jsonResponse(
      { ok: false, s: 'error', code: result.data.code ?? result.status, message: result.data.message || 'Option chain request failed.' },
      result.ok ? 502 : result.status
    );
  }

  // Auto-rollover to next monthly expiry when <= 4 weekdays remain (avoids physical delivery & extreme gamma/theta)
  let rolledOver = false;
  let activeExpiry = result.data?.data?.expiryData?.[0] || null;
  let weekdaysLeft = activeExpiry ? countWeekdaysUntil(parseDdMmYyyy(activeExpiry.date)) : 99;
  const shouldAutoRoll = String(params.autoRollover ?? '1') !== '0' && !params.timestamp;

  if (shouldAutoRoll && activeExpiry && result.data?.data?.expiryData?.length > 1 && weekdaysLeft <= 4) {
    const nextExpiry = result.data.data.expiryData[1];
    const rolledResult = await fetchOptionChain({ ...params, timestamp: nextExpiry.expiry }, authHeader);
    if (rolledResult.ok && rolledResult.data.s === 'ok') {
      result = rolledResult;
      activeExpiry = nextExpiry;
      weekdaysLeft = countWeekdaysUntil(parseDdMmYyyy(nextExpiry.date));
      rolledOver = true;
    }
  }

  return jsonResponse({
    ok: true,
    s: 'ok',
    symbol: params.symbol,
    activeExpiry,
    weekdaysLeft,
    rolledOver,
    summary: buildChainSummary(result.data.data),
    data: result.data.data,
    timestamp: new Date().toISOString(),
  });
}

export async function onRequestGet({ request, env }) {
  const url = new URL(request.url);
  if (url.searchParams.get('health') === '1') {
    return jsonResponse({ ok: true, endpoint: 'fyers-option-chain', version: '3.0', timestamp: new Date().toISOString() });
  }
  const params = {
    symbol: url.searchParams.get('symbol') || '',
    strikecount: url.searchParams.get('strikecount') || '6',
    greeks: url.searchParams.get('greeks') || '1',
    timestamp: url.searchParams.get('timestamp') || '',
    autoRollover: url.searchParams.get('autoRollover') || '1',
  };
  return handleOptionChain(params, resolveAuthHeader(request, {}, env));
}

export async function onRequestPost({ request, env }) {
  const body = await request.json().catch(() => ({}));
  return handleOptionChain(body, resolveAuthHeader(request, body, env));
}
