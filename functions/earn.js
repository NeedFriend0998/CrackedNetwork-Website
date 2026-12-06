'use strict';
/**
 * Netlify Function: proxy HTTPS -> backend Earn (HTTP di Embotic).
 * Rute (lewat redirect /earn-api/* di netlify.toml):
 *   GET  /earn-api/status?username=Steve
 *   POST /earn-api/start            {"username":"Steve"}
 *   GET  /earn-api/claim/<token>?hash=...   (tujuan redirect Linkvertise)
 * Env di Netlify:
 *   EARN_BACKEND_URL   contoh: http://IP-EMBOTIC:PORT  (tanpa garis miring di akhir)
 *   EARN_PROXY_SECRET  sama persis dengan "proxySecret" di config.json backend
 */
const TOKEN_RE = /^[0-9a-f]{32}$/;

function reply(status, body, type) {
  return {
    statusCode: status,
    headers: { 'Content-Type': type || 'application/json; charset=utf-8', 'Cache-Control': 'no-store' },
    body: body
  };
}
function json(status, obj) { return reply(status, JSON.stringify(obj)); }

exports.handler = async function (event) {
  const backend = (process.env.EARN_BACKEND_URL || '').replace(/\/+$/, '');
  const secret = process.env.EARN_PROXY_SECRET || '';
  if (!backend || !secret) return json(500, { ok: false, error: 'NOT_CONFIGURED' });

  const h = event.headers || {};
  const ip = h['x-nf-client-connection-ip'] || String(h['x-forwarded-for'] || '').split(',')[0].trim();
  if (!ip) return json(400, { ok: false, error: 'NO_CLIENT_IP' });

  const m = /(?:earn-api|\.netlify\/functions\/earn)\/(.*)$/.exec(event.path || '');
  const sub = m ? m[1].replace(/\/+$/, '') : '';
  const qs = event.queryStringParameters || {};
  const method = event.httpMethod;

  let target = null;
  let init = { method: method, headers: { 'X-Proxy-Secret': secret, 'X-Client-Ip': ip } };
  let isClaim = false;

  if (method === 'GET' && sub === 'status') {
    target = '/api/status?username=' + encodeURIComponent(String(qs.username || '').slice(0, 32));
  } else if (method === 'POST' && sub === 'start') {
    const raw = event.isBase64Encoded ? Buffer.from(event.body || '', 'base64').toString('utf8') : (event.body || '');
    if (raw.length > 2048) return json(413, { ok: false, error: 'BAD_REQUEST' });
    target = '/api/start';
    init.body = raw;
    init.headers['Content-Type'] = 'application/json';
  } else if (method === 'GET' && sub.indexOf('claim/') === 0) {
    const token = sub.slice(6);
    if (!TOKEN_RE.test(token)) return json(400, { ok: false, error: 'INVALID' });
    target = '/claim/' + token;
    if (qs.hash) target += '?hash=' + encodeURIComponent(String(qs.hash).slice(0, 200));
    isClaim = true;
  } else {
    return json(404, { ok: false, error: 'NOT_FOUND' });
  }

  const ctrl = new AbortController();
  const timer = setTimeout(function () { ctrl.abort(); }, 9000);
  init.signal = ctrl.signal;
  try {
    const r = await fetch(backend + target, init);
    const text = await r.text();
    return reply(r.status, text, r.headers.get('content-type') || undefined);
  } catch (e) {
    if (isClaim) {
      return reply(502, '<!doctype html><meta charset="utf-8"><body style="font-family:sans-serif;background:#10131a;color:#e8eaf0;'
        + 'text-align:center;padding:48px"><h1>Service offline</h1><p>Please try opening this link again in a minute.</p></body>',
        'text/html; charset=utf-8');
    }
    return json(502, { ok: false, error: 'BACKEND_DOWN' });
  } finally {
    clearTimeout(timer);
  }
};
