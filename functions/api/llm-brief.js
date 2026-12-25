const GEMINI_ENDPOINT =
  'https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent';

function jsonResponse(payload, status = 200) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
    },
  });
}

export async function onRequestGet({ env }) {
  return jsonResponse({
    ok: true,
    endpoint: 'llm-brief',
    version: '3.0',
    hasServerGeminiKey: Boolean(env && env.GEMINI_API_KEY),
    timestamp: new Date().toISOString(),
  });
}

export async function onRequestPost({ request, env }) {
  try {
    const body = await request.json().catch(() => ({}));
    const apiKey = (
      request.headers.get('X-Gemini-Key') ||
      body.geminiApiKey ||
      (env && env.GEMINI_API_KEY) ||
      ''
    ).trim();

    if (!apiKey) {
      return jsonResponse({
        ok: false,
        fallback: true,
        message: 'GEMINI_API_KEY not configured; using deterministic Quant-NLP compiler.',
      });
    }

    const snapshot = body.snapshot || {};
    const systemPrompt = [
      'You are an institutional Indian Macro & Derivatives Strategist covering NSE and MCX.',
      'Strictly ground every statement in the provided JSON numbers. Never invent prices, percentages, or tickers.',
      'Approved tickers only: TCS, INFY, HCLTECH, HDFCBANK, ICICIBANK, SBIN, DLF, BAJFINANCE, ONGC, OIL, INDIGO, ASIANPAINT, BPCL, HINDALCO, TATASTEEL, VEDL, SUNPHARMA, CIPLA, HINDUNILVR, ITC, NIFTY, BANKNIFTY.',
      'If indiaVix >= 18 or highImpactEvent is true, never recommend aggressive naked option buying; advise wait/defined-risk.',
      'Return valid JSON with exact keys: headline, causalChain, equityPlan, mcxPlan, optionsGuardrail, invalidationRule, directionalBias ("BULLISH" | "BEARISH" | "NEUTRAL").',
    ].join(' ');

    const res = await fetch(`${GEMINI_ENDPOINT}?key=${encodeURIComponent(apiKey)}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: systemPrompt }] },
        contents: [
          {
            role: 'user',
            parts: [{ text: `Generate grounded morning brief for snapshot: ${JSON.stringify(snapshot)}` }],
          },
        ],
        generationConfig: {
          temperature: 0.1,
          responseMimeType: 'application/json',
        },
      }),
    });

    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      return jsonResponse(
        {
          ok: false,
          fallback: true,
          message: data?.error?.message || `Gemini HTTP ${res.status}`,
        },
        200
      );
    }

    const rawText = data?.candidates?.[0]?.content?.parts?.[0]?.text || '{}';
    const parsed = JSON.parse(rawText);

    return jsonResponse({
      ok: true,
      brief: parsed,
      timestamp: new Date().toISOString(),
    });
  } catch (err) {
    return jsonResponse({
      ok: false,
      fallback: true,
      message: `LLM synthesis fallback: ${err.message}`,
    });
  }
}
