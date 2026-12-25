const GLOBAL_TICKERS = [
  { key: 'sp500',    label: 'S&P 500',         ticker: '^GSPC',     unit: 'pts',   defaultSigma: 0.95 },
  { key: 'nasdaq',   label: 'Nasdaq 100',      ticker: '^NDX',      unit: 'pts',   defaultSigma: 1.25 },
  { key: 'usVix',    label: 'US CBOE VIX',     ticker: '^VIX',      unit: 'idx',   defaultSigma: 6.50 },
  { key: 'nikkei',   label: 'Nikkei 225',      ticker: '^N225',     unit: 'pts',   defaultSigma: 1.30 },
  { key: 'hangSeng', label: 'Hang Seng',       ticker: '^HSI',      unit: 'pts',   defaultSigma: 1.45 },
  { key: 'dxy',      label: 'US Dollar (DXY)', ticker: 'DX-Y.NYB',  unit: 'idx',   defaultSigma: 0.42 },
  { key: 'us10y',    label: 'US 10Y Yield',    ticker: '^TNX',      unit: '%',     defaultSigma: 6.0, isYield: true },
  { key: 'usdinr',   label: 'USD / INR',       ticker: 'INR=X',     unit: '₹',     defaultSigma: 0.22 },
  { key: 'brent',    label: 'Brent Crude',     ticker: 'BZ=F',      unit: '$/bbl', defaultSigma: 1.75 },
  { key: 'wti',      label: 'NYMEX WTI Crude', ticker: 'CL=F',      unit: '$/bbl', defaultSigma: 1.85 },
  { key: 'gold',     label: 'COMEX Gold',      ticker: 'GC=F',      unit: '$/oz',  defaultSigma: 0.95 },
  { key: 'silver',   label: 'COMEX Silver',    ticker: 'SI=F',      unit: '$/oz',  defaultSigma: 1.80 },
  { key: 'copper',   label: 'COMEX Copper',    ticker: 'HG=F',      unit: '$/lb',  defaultSigma: 1.35 },
  { key: 'niftyRef', label: 'Nifty 50 Ref',    ticker: '^NSEI',     unit: 'pts',   defaultSigma: 0.85 },
  { key: 'indiaVix', label: 'India VIX',       ticker: '^INDIAVIX', unit: 'idx',   defaultSigma: 4.50 },
];

const HOSTS = ['https://query1.finance.yahoo.com', 'https://query2.finance.yahoo.com'];

function pctChange(latest, base) {
  if (!Number.isFinite(latest) || !Number.isFinite(base) || base === 0) return 0;
  return Number((((latest - base) / base) * 100).toFixed(2));
}

function computeRealizedSigma(closes, isYield = false, fallback = 1.0) {
  if (!Array.isArray(closes) || closes.length < 6) return fallback;
  const diffs = [];
  for (let i = 1; i < closes.length; i++) {
    const prev = closes[i - 1];
    const cur = closes[i];
    if (!prev || !Number.isFinite(prev) || !Number.isFinite(cur)) continue;
    // Yield changes measured in basis points; asset changes in %
    diffs.push(isYield ? (cur - prev) * 100 : ((cur - prev) / prev) * 100);
  }
  if (diffs.length < 4) return fallback;
  const mean = diffs.reduce((a, b) => a + b, 0) / diffs.length;
  const variance = diffs.reduce((a, b) => a + (b - mean) ** 2, 0) / (diffs.length - 1);
  const sd = Math.sqrt(variance);
  return Number(Math.max(sd, fallback * 0.35).toFixed(2));
}

async function fetchSingleTicker(item) {
  const encoded = encodeURIComponent(item.ticker);
  let lastError = 'Unknown upstream error';

  for (const host of HOSTS) {
    try {
      const url = `${host}/v8/finance/chart/${encoded}?range=1mo&interval=1d`;
      const res = await fetch(url, {
        headers: {
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
          Accept: 'application/json',
        },
        cf: { cacheTtl: 180, cacheEverything: true },
      });

      if (!res.ok) {
        lastError = `HTTP ${res.status}`;
        continue;
      }

      const json = await res.json();
      const result = json?.chart?.result?.[0];
      if (!result || json?.chart?.error) {
        lastError = json?.chart?.error?.description || 'Empty chart payload';
        continue;
      }

      const meta = result.meta || {};
      const rawCloses = result.indicators?.quote?.[0]?.close || [];
      let closes = rawCloses.filter((v) => typeof v === 'number' && Number.isFinite(v));

      let price = Number(meta.regularMarketPrice ?? closes[closes.length - 1] ?? 0);
      let prevClose = Number(
        meta.chartPreviousClose ?? meta.previousClose ?? closes[closes.length - 2] ?? price
      );

      // Guard against Yahoo ^TNX 10x scaling (e.g. 42.50 -> 4.25%)
      if (item.key === 'us10y' && price > 15) {
        price = price / 10;
        prevClose = prevClose / 10;
        closes = closes.map((c) => (c > 15 ? c / 10 : c));
      }

      let refPrev =
        closes.length >= 2 && Math.abs(price - closes[closes.length - 1]) < 1e-6
          ? closes[closes.length - 2]
          : prevClose;

      const close5d = closes.length >= 6 ? closes[closes.length - 6] : closes[0] ?? refPrev;
      const close20d = closes[0] ?? refPrev;

      price = Number(price.toFixed(item.key === 'copper' ? 3 : 2));
      refPrev = Number(refPrev.toFixed(item.key === 'copper' ? 3 : 2));

      const change = Number((price - refPrev).toFixed(item.key === 'copper' ? 3 : 2));
      const pct1d = pctChange(price, refPrev);
      const pct5d = pctChange(price, close5d);
      const pct20d = pctChange(price, close20d);
      const bps1d = item.isYield ? Math.round(change * 100) : null;

      const sigma1d = computeRealizedSigma(closes, Boolean(item.isYield), item.defaultSigma);
      const moveMetric = item.isYield ? bps1d : pct1d;
      const zScore = sigma1d > 0 ? Number((moveMetric / sigma1d).toFixed(2)) : 0;

      const trend =
        pct5d > 0.4 && pct20d > 0.4
          ? 'UPTREND'
          : pct5d < -0.4 && pct20d < -0.4
          ? 'DOWNTREND'
          : 'MIXED';

      return {
        ok: true,
        key: item.key,
        label: item.label,
        ticker: item.ticker,
        unit: item.unit,
        price,
        prevClose: refPrev,
        change,
        pct1d,
        pct5d,
        pct20d,
        bps1d,
        sigma1d,
        zScore,
        trend,
        marketState: meta.marketState || 'REGULAR',
      };
    } catch (err) {
      lastError = err.message;
    }
  }

  return { ok: false, key: item.key, label: item.label, ticker: item.ticker, error: lastError };
}

export async function onRequestGet({ request, env }) {
  const url = new URL(request.url);
  if (url.searchParams.get('health') === '1') {
    return new Response(
      JSON.stringify({ ok: true, endpoint: 'global-cues', version: '3.0', timestamp: new Date().toISOString() }),
      { headers: { 'Content-Type': 'application/json; charset=utf-8' } }
    );
  }

  const settled = await Promise.all(GLOBAL_TICKERS.map(fetchSingleTicker));
  const cues = {};
  const failed = [];

  for (const row of settled) {
    if (row.ok) {
      cues[row.key] = row;
    } else {
      failed.push({ key: row.key, ticker: row.ticker, error: row.error });
    }
  }

  // India 10Y G-Sec Yield benchmark (CCIL/RBI reference fallback or Cloudflare env override)
  const in10yBase = Number((env && env.INDIA_10Y_YIELD) || url.searchParams.get('in10y') || 6.76);
  const in10yBps = Number(url.searchParams.get('in10yBps') || 0);
  cues.in10y = {
    ok: true,
    key: 'in10y',
    label: 'India 10Y G-Sec',
    ticker: 'IN10Y-GSEC',
    unit: '%',
    price: Number(in10yBase.toFixed(2)),
    prevClose: Number((in10yBase - in10yBps / 100).toFixed(2)),
    change: Number((in10yBps / 100).toFixed(2)),
    pct1d: Number(((in10yBps / 100 / in10yBase) * 100).toFixed(2)),
    pct5d: 0,
    pct20d: 0,
    bps1d: Math.round(in10yBps),
    sigma1d: 3.5,
    zScore: Number((in10yBps / 3.5).toFixed(2)),
    trend: 'MIXED',
    isReferenceBenchmark: true,
  };

  // Pre-compute the 4 institutional cross-asset ratios
  const us10yLvl = cues.us10y?.price ?? 4.25;
  const goldPrice = cues.gold?.price ?? 2650;
  const silverPrice = cues.silver?.price ?? 31.2;
  const brentPrice = cues.brent?.price ?? 74.5;
  const wtiPrice = cues.wti?.price ?? 70.8;
  const copperPct = cues.copper?.pct1d ?? 0;
  const goldPct = cues.gold?.pct1d ?? 0;

  const ratios = {
    carrySpreadBps: Math.round((cues.in10y.price - us10yLvl) * 100),
    copperGoldImpulsePct: Number((copperPct - goldPct).toFixed(2)),
    goldSilverRatio: silverPrice > 0 ? Number((goldPrice / silverPrice).toFixed(1)) : 85.0,
    brentWtiSpread: Number((brentPrice - wtiPrice).toFixed(2)),
  };

  const successCount = Object.keys(cues).length;

  return new Response(
    JSON.stringify({
      ok: successCount > 1,
      version: '3.0',
      source: 'yahoo-v8-chart+rbi-ref',
      fetched: successCount,
      total: GLOBAL_TICKERS.length + 1,
      failed,
      cues,
      ratios,
      timestamp: new Date().toISOString(),
    }),
    {
      status: successCount > 1 ? 200 : 502,
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'public, max-age=180, s-maxage=180',
      },
    }
  );
}
