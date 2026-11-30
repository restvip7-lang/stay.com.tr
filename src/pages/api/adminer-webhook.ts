import type { APIRoute } from 'astro';
import { adminerSource, authorized, enqueue, kick, logLine, parseEvents, queueSize, webhookSecret } from '../../lib/adminerWebhook';

export const prerender = false;

/** Приём событий adminer (см. src/lib/adminerWebhook.ts). Отвечаем сразу, объект перечитывается в фоне. */
const json = (v: unknown, status = 200) => Response.json(v, { status, headers: { 'Cache-Control': 'no-store' } });

export const POST: APIRoute = async ({ request }) => {
  if (!webhookSecret()) return json({ ok: false, error: 'webhook is not configured' }, 503);
  if (!authorized(request)) { logLine({ status: 401 }); return json({ ok: false, error: 'unauthorized' }, 401); }
  const len = Number(request.headers.get('content-length') || 0);
  if (len > 256 * 1024) return json({ ok: false, error: 'too large' }, 413);
  let body: unknown;
  try {
    const t = await request.text();
    if (t.length > 256 * 1024) return json({ ok: false, error: 'too large' }, 413);
    body = JSON.parse(t);
  } catch {
    logLine({ status: 400, error: 'bad json' });
    return json({ ok: false, error: 'invalid JSON' }, 400);
  }
  const events = parseEvents(body);
  if (!events.length) { logLine({ status: 400, error: 'no object_id' }); return json({ ok: false, error: 'no valid object_id' }, 400); }
  if (!adminerSource()) { logLine({ status: 200, ignored: 'source is not adminer', ids: events.map((e) => e.id) }); return json({ ok: true, accepted: 0, ignored: 'source is not adminer' }); }
  const queued = enqueue(events);
  const run = kick();
  logLine({ status: 200, events: events.map((e) => `${e.event}:${e.id}${e.refno ? `:${e.refno}` : ''}`), queued, run });
  return json({ ok: true, accepted: events.length, queued, run });
};

/** Проверка связи: тот же ключ, ничего не меняет. */
export const GET: APIRoute = ({ request }) => {
  if (!webhookSecret()) return json({ ok: false, error: 'webhook is not configured' }, 503);
  if (!authorized(request)) return json({ ok: false, error: 'unauthorized' }, 401);
  return json({ ok: true, source: adminerSource() ? 'adminer' : 'other', queue: queueSize() });
};
