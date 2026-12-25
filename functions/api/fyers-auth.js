const FYERS_VALIDATE_URL = 'https://api-t1.fyers.in/api/v3/validate-authcode';

function jsonResponse(payload, status = 200) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
    },
  });
}

async function sha256Hex(input) {
  const bytes = new TextEncoder().encode(input);
  const hashBuffer = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(hashBuffer))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

function getNext630AmIstIso() {
  // FYERS resets daily tokens at 06:30 AM IST === 01:00 AM UTC
  const now = new Date();
  const expiry = new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), 1, 0, 0, 0)
  );
  if (now.getTime() >= expiry.getTime()) {
    expiry.setUTCDate(expiry.getUTCDate() + 1);
  }
  return expiry.toISOString();
}

export async function onRequestGet({ env }) {
  return jsonResponse({
    ok: true,
    endpoint: 'fyers-auth',
    version: '3.0',
    hasServerSecrets: Boolean(env && env.FYERS_APP_ID && env.FYERS_SECRET_KEY),
    timestamp: new Date().toISOString(),
  });
}

export async function onRequestPost({ request, env }) {
  try {
    const body = await request.json().catch(() => null);
    if (!body || typeof body !== 'object') {
      return jsonResponse({ ok: false, s: 'error', message: 'Invalid JSON request body.' }, 400);
    }

    const appId = (
      body.appId ||
      body.app_id ||
      body.client_id ||
      (env && env.FYERS_APP_ID) ||
      ''
    ).trim();
    const secretKey = (
      body.secretKey ||
      body.appSecret ||
      body.secret_key ||
      (env && env.FYERS_SECRET_KEY) ||
      ''
    ).trim();
    const authCode = (body.authCode || body.auth_code || body.code || '').trim();

    if (!appId || !secretKey || !authCode) {
      return jsonResponse(
        {
          ok: false,
          s: 'error',
          message:
            'Missing required credentials: provide appId, secretKey (or set FYERS_SECRET_KEY in Cloudflare Secrets), and authCode.',
        },
        400
      );
    }

    const appIdHash = await sha256Hex(`${appId}:${secretKey}`);

    const fyersRes = await fetch(FYERS_VALIDATE_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        grant_type: 'authorization_code',
        appIdHash,
        code: authCode,
      }),
    });

    const data = await fyersRes.json().catch(() => ({}));

    if (!fyersRes.ok || data.s !== 'ok' || !data.access_token) {
      return jsonResponse(
        {
          ok: false,
          s: 'error',
          code: data.code ?? fyersRes.status,
          message: data.message || 'FYERS v3 auth_code validation failed.',
        },
        fyersRes.ok ? 401 : fyersRes.status
      );
    }

    return jsonResponse({
      ok: true,
      s: 'ok',
      code: data.code ?? 200,
      appId,
      access_token: data.access_token,
      accessToken: data.access_token,
      expiresAt: getNext630AmIstIso(),
      message: 'FYERS v3 access token generated. Valid until 06:30 AM IST.',
    });
  } catch (err) {
    return jsonResponse(
      { ok: false, s: 'error', message: `Auth proxy exception: ${err.message}` },
      500
    );
  }
}
