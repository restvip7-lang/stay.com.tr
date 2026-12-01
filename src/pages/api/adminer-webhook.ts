import type { APIRoute } from 'astro';
import { adminerSource, authorized, describeRequest, enqueue, isChangeList, kick, logLine, parseEvents, parseForm, queueSize, webhookSecret } from '../../lib/adminerWebhook';

export const prerender = false;

/** Приём событий adminer (см. src/lib/adminerWebhook.ts). Отвечаем сразу, объект перечитывается в фоне. */
const json = (v: unknown, status = 200) => Response.json(v, { status, headers: { 'Cache-Control': 'no-store' } });
const LIMIT = 256 * 1024;

/** Тело: JSON или поля формы; null — не разобрали. */
function parseBody(text: string, type: string): unknown {
  const t = text.trim();
  if (!t) return {};
  try { return JSON.parse(t); } catch { /* не JSON */ }
  if (/x-www-form-urlencoded/i.test(type) || /^[\w[\]%.-]+=/.test(t)) return parseForm(t);
  return null;
}

const receive: APIRoute = async ({ request }) => {
  if (!webhookSecret()) return json({ ok: false, error: 'webhook is not configured' }, 503);
  const len = Number(request.headers.get('content-length') || 0);
  if (len > LIMIT) return json({ ok: false, error: 'too large' }, 413);
  const text = await request.text();
  if (text.length > LIMIT) return json({ ok: false, error: 'too large' }, 413);
  const body = parseBody(text, request.headers.get('content-type') || '');
  if (!authorized(request, text, body)) {
    logLine({ status: 401, ...describeRequest(request, text, body) });
    return json({ ok: false, error: 'unauthorized' }, 401);
  }
  if (body === null) {
    logLine({ status: 400, error: 'bad json', bytes: text.length, contentType: request.headers.get('content-type') || '' });
    return json({ ok: false, error: 'invalid JSON' }, 400);
  }
  const events = parseEvents(body);
  if (!events.length) {
    // Пустой список изменений (или проверка связи) — это не ошибка.
    if (isChangeList(body) || text.trim() === '' || text.trim() === '{}') { logLine({ status: 200, empty: true }); return json({ ok: true, accepted: 0 }); }
    logLine({ status: 400, error: 'no object_id', fields: body && typeof body === 'object' ? Object.keys(body).slice(0, 30) : [] });
    return json({ ok: false, error: 'no valid object_id' }, 400);
  }
  const tags = body && typeof body === 'object' && Array.isArray((body as { tags?: unknown }).tags) ? (body as { tags: unknown[] }).tags.slice(0, 10) : undefined;
  if (!adminerSource()) { logLine({ status: 200, ignored: 'source is not adminer', ids: events.map((e) => e.id) }); return json({ ok: true, accepted: 0, ignored: 'source is not adminer' }); }
  const queued = enqueue(events);
  const run = kick();
  logLine({ status: 200, tags, events: events.slice(0, 50).map((e) => `${e.event}:${e.id}${e.refno ? `:${e.refno}` : ''}`), count: events.length, queued, run });
  return json({ ok: true, accepted: events.length, queued, run });
};

export const POST = receive;
export const PUT = receive;

/** Проверка связи: тот же ключ, ничего не меняет. */
export const GET: APIRoute = ({ request }) => {
  if (!webhookSecret()) return json({ ok: false, error: 'webhook is not configured' }, 503);
  if (!authorized(request)) { logLine({ status: 401, ...describeRequest(request, '', null) }); return json({ ok: false, error: 'unauthorized' }, 401); }
  return json({ ok: true, source: adminerSource() ? 'adminer' : 'other', queue: queueSize() });
};
