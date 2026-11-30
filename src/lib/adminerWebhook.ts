/**
 * Вебхук adminer.stayproperty.com: adminer сам сообщает, что объект добавили, изменили или удалили.
 *
 *   POST https://stay.com.tr/api/adminer-webhook
 *   Authorization: Bearer <STAY_ADMINER_WEBHOOK_SECRET>
 *   Content-Type: application/json
 *   { "event": "object.updated", "object_id": 4077, "refno": "P000-004", "time": "2026-11-30T13:00:00Z" }
 *
 * Можно и пачкой: { "events": [ {…}, {…} ] } (до 500 за раз). Принимаем и object_id, и ID/id; событие — любое слово,
 * удаление узнаём по delete/remove/trash/unpublish, остальное — «перечитать объект».
 *
 * Ответ сразу (200), а работа — в фоне: ID кладём в очередь STAY_DATA_DIR/portfolio/webhook-queue.json
 * и запускаем scripts/adminer-sync.mjs --queue, если загрузка ещё не идёт (если идёт — она дочитает очередь в конце).
 * Только для своего сервера и только при STAY_SYNC_SOURCE=adminer.
 */
import { spawn } from 'node:child_process';
import { timingSafeEqual } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { dataDir } from './store';

export interface WebhookEvent { id: string; event: string; refno: string | null; time: string | null }

const MAX_EVENTS = 500;
const QUEUE = () => path.join(dataDir(), 'portfolio', 'webhook-queue.json');
const LOCK = () => path.join(dataDir(), 'portfolio', 'sync.lock');
const env = (k: string) => process.env[k] ?? (import.meta.env as Record<string, string | undefined>)[k];

export const webhookSecret = () => String(env('STAY_ADMINER_WEBHOOK_SECRET') ?? '').trim();
export const adminerSource = () => String(env('STAY_SYNC_SOURCE') ?? '').toLowerCase() === 'adminer';

/** Ключ из заголовка Authorization: Bearer … (или X-Webhook-Secret), сравнение без утечки по времени. */
export function authorized(request: Request): boolean {
  const secret = webhookSecret();
  if (secret.length < 16) return false;
  const auth = request.headers.get('authorization') ?? '';
  const given = auth.toLowerCase().startsWith('bearer ') ? auth.slice(7).trim() : (request.headers.get('x-webhook-secret') ?? '').trim();
  const a = Buffer.from(given);
  const b = Buffer.from(secret);
  return a.length === b.length && timingSafeEqual(a, b);
}

const str = (v: unknown, max = 64) => (typeof v === 'string' || typeof v === 'number' ? String(v).trim().slice(0, max) : '');

/** Разобрать тело: один объект события, { events: [...] } или массив. Неверные записи пропускаем. */
export function parseEvents(body: unknown): WebhookEvent[] {
  const raw: unknown[] = Array.isArray(body) ? body : Array.isArray((body as { events?: unknown[] })?.events) ? (body as { events: unknown[] }).events : [body];
  const out: WebhookEvent[] = [];
  for (const e of raw.slice(0, MAX_EVENTS)) {
    if (!e || typeof e !== 'object') continue;
    const o = e as Record<string, unknown>;
    const id = str(o.object_id ?? o.objectId ?? o.ID ?? o.id, 12);
    if (!/^\d{1,12}$/.test(id) || Number(id) === 0) continue;
    out.push({ id, event: str(o.event ?? o.action ?? o.type, 40) || 'updated', refno: str(o.refno, 40) || null, time: str(o.time ?? o.timestamp, 40) || null });
  }
  return out;
}

const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };
function syncRunning(): boolean {
  try { const l = JSON.parse(fs.readFileSync(LOCK(), 'utf8')); return !!l?.pid && alive(l.pid); } catch { return false; }
}

/** Дописать события в очередь (по объекту хранится последнее событие). */
export function enqueue(events: WebhookEvent[]): number {
  const f = QUEUE();
  fs.mkdirSync(path.dirname(f), { recursive: true });
  let items: Record<string, { event: string; refno: string | null; time: string | null; at: string }> = {};
  try { items = JSON.parse(fs.readFileSync(f, 'utf8'))?.items ?? {}; } catch { /* очереди нет */ }
  const at = new Date().toISOString();
  for (const e of events) items[e.id] = { event: e.event, refno: e.refno, time: e.time, at };
  const tmp = `${f}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify({ items }));
  fs.renameSync(tmp, f);
  return Object.keys(items).length;
}

export function queueSize(): number {
  try { return Object.keys(JSON.parse(fs.readFileSync(QUEUE(), 'utf8'))?.items ?? {}).length; } catch { return 0; }
}

/** Журнал приёма (одна строка JSON на запрос) — рядом с логом загрузки. */
export function logLine(v: Record<string, unknown>) {
  try {
    const dir = fs.existsSync('/home/stay/logs') ? '/home/stay/logs' : path.join(dataDir(), 'portfolio');
    fs.appendFileSync(path.join(dir, 'adminer-webhook.log'), `${JSON.stringify({ at: new Date().toISOString(), ...v })}\n`);
  } catch { /* журнал не обязателен */ }
}

/** Запустить обработку очереди в фоне, если загрузка ещё не идёт. */
export function kick(): 'started' | 'running' | 'no-script' {
  if (syncRunning()) return 'running';
  const script = path.resolve('scripts', 'adminer-sync.mjs');
  if (!fs.existsSync(script)) return 'no-script';
  const dir = fs.existsSync('/home/stay/logs') ? '/home/stay/logs' : path.join(dataDir(), 'portfolio');
  const out = fs.openSync(path.join(dir, 'portfolio-sync.log'), 'a');
  const child = spawn(process.execPath, [script, '--queue'], { cwd: process.cwd(), env: process.env, detached: true, stdio: ['ignore', out, out] });
  child.unref();
  return 'started';
}
