import type { APIRoute } from 'astro';
import { badOrigin, ipOf, userCan } from '../../../lib/adminAuth';
import { audit } from '../../../lib/adminAudit';
import { runSyncNow, setSyncEnabled, syncStatus } from '../../../lib/syncControl';

export const prerender = false;

/** Состояние загрузки объектов: включена ли ночная, идёт ли сейчас, когда была последняя. */
export const GET: APIRoute = async ({ cookies }) => {
  if (!(await userCan(cookies, 'objects'))) return new Response('Нет доступа', { status: 403 });
  return Response.json(await syncStatus(), { headers: { 'Cache-Control': 'no-store' } });
};

/** { enabled: true|false } — включить/выключить ночную загрузку; { run: true } — загрузить сейчас. */
export const POST: APIRoute = async ({ request, cookies, clientAddress }) => {
  const user = await userCan(cookies, 'objects');
  if (!user) return new Response('Нет доступа', { status: 403 });
  if (badOrigin(request)) return new Response('Bad origin', { status: 403 });
  try {
    const body = await request.json();
    const ip = ipOf(request, clientAddress);
    if (typeof body?.enabled === 'boolean') {
      await setSyncEnabled(body.enabled, user.login || user.name || 'admin');
      await audit(user, 'sync.enabled', String(body.enabled), ip);
    }
    if (body?.run === true) {
      const r = runSyncNow();
      await audit(user, 'sync.run', r.started ? 'запущено' : r.reason ?? '', ip);
      if (!r.started) return Response.json({ ok: false, error: r.reason, status: await syncStatus() }, { status: 409 });
    }
    return Response.json({ ok: true, status: await syncStatus() });
  } catch (e) {
    return Response.json({ ok: false, error: (e as Error).message.slice(0, 300) }, { status: 400 });
  }
};
