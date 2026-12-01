/**
 * Вебхук adminer.stayproperty.com: adminer сам сообщает, что объект добавили, изменили или удалили.
 *
 *   POST https://stay.com.tr/api/adminer-webhook
 *   Authorization: Bearer <ключ>
 *   Content-Type: application/json
 *   { "event": "objects.changed", "tags": ["site"], "changed": [4077, 4078], "removed": [4001] }   ← формат adminer (01.12)
 *   { "event": "object.updated", "object_id": 4077, "refno": "P000-004", "time": "2026-11-30T13:00:00Z" }
 *
 * Можно и пачкой: { "events": [ {…}, {…} ] } (до 500 за раз). Принимаем и object_id, и ID/id; событие — любое слово,
 * удаление узнаём по delete/remove/trash/unpublish, остальное — «перечитать объект». Вместо ID можно прислать refno.
 *
 * Ключ: наш STAY_ADMINER_WEBHOOK_SECRET (можно несколько через запятую) или «ключ клиента» adminer STAY_ADMINER_TOKEN —
 * тот, с которым мы сами входим в API adminer. Ищем его где угодно: Authorization (Bearer/Token/Basic/просто ключ),
 * любой заголовок, параметр адреса, поле тела; подпись HMAC (sha256/sha1 от тела) в заголовке со словом sign.
 * Отказ пишем в журнал с именами заголовков и полей (без значений), чтобы было видно, как adminer прислал ключ.
 *
 * Ответ сразу (200), а работа — в фоне: ID кладём в очередь STAY_DATA_DIR/portfolio/webhook-queue.json
 * и запускаем scripts/adminer-sync.mjs --queue, если загрузка ещё не идёт (если идёт — она дочитает очередь в конце).
 * Только для своего сервера и только при STAY_SYNC_SOURCE=adminer.
 */
import { spawn } from 'node:child_process';
import { createHmac, timingSafeEqual } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { dataDir } from './store';

export interface WebhookEvent { id: string; event: string; refno: string | null; time: string | null }

const MAX_EVENTS = 500;
const QUEUE = () => path.join(dataDir(), 'portfolio', 'webhook-queue.json');
const LOCK = () => path.join(dataDir(), 'portfolio', 'sync.lock');
const env = (k: string) => process.env[k] ?? (import.meta.env as Record<string, string | undefined>)[k];

/** Ключи, которыми adminer может подписать запрос: наш ключ вебхука (один или несколько) и «ключ клиента» adminer. */
export function webhookKeys(): string[] {
  const own = String(env('STAY_ADMINER_WEBHOOK_SECRET') ?? '').split(/[\s,;]+/);
  const client = String(env('STAY_ADMINER_TOKEN') ?? '');
  return [...new Set([...own, client].map((k) => k.trim()).filter((k) => k.length >= 12))];
}
/** Вебхук настроен, если есть хотя бы один ключ. */
export const webhookSecret = () => webhookKeys()[0] ?? '';
export const adminerSource = () => String(env('STAY_SYNC_SOURCE') ?? '').toLowerCase() === 'adminer';

const str = (v: unknown, max = 64) => (typeof v === 'string' || typeof v === 'number' ? String(v).trim().slice(0, max) : '');

const same = (given: string, key: string) => {
  const a = Buffer.from(given);
  const b = Buffer.from(key);
  return a.length === b.length && timingSafeEqual(a, b);
};

/** Что в значении может быть ключом: само значение, часть после «Bearer »/«Token »…, логин и пароль из Basic. */
function candidates(value: string): string[] {
  const v = value.trim();
  if (!v || v.length > 2048) return [];
  const out = [v];
  const m = /^([A-Za-z-]+)\s+(.+)$/.exec(v);
  if (m) {
    out.push(m[2].trim());
    if (m[1].toLowerCase() === 'basic') {
      try { const dec = Buffer.from(m[2].trim(), 'base64').toString('utf8'); out.push(dec, ...dec.split(':')); } catch { /* не base64 */ }
    }
  }
  return out;
}

/** Подпись HMAC тела ключом: hex или base64, sha256/sha1/sha512, с приставкой «sha256=» или без. */
function signed(sig: string, raw: string, keys: string[]): boolean {
  const v = sig.trim().replace(/^(sha(1|256|512))=/i, '');
  if (!v || v.length > 512 || !raw) return false;
  for (const key of keys) {
    for (const alg of ['sha256', 'sha1', 'sha512']) {
      const h = createHmac(alg, key).update(raw);
      const d = h.digest();
      if (same(v.toLowerCase(), d.toString('hex')) || same(v, d.toString('base64'))) return true;
    }
  }
  return false;
}

/**
 * Ключ верный? Смотрим заголовки, параметры адреса, поля тела (верхний уровень) и подписи.
 * raw — тело запроса как текст (для подписи), body — разобранный JSON или поля формы.
 */
export function authorized(request: Request, raw = '', body: unknown = null): boolean {
  const keys = webhookKeys();
  if (!keys.length) return false;
  const vals: string[] = [];
  const sigs: string[] = [];
  for (const [name, value] of request.headers) {
    if (['content-type', 'content-length', 'host', 'accept', 'accept-encoding', 'connection', 'user-agent'].includes(name)) continue;
    if (/sign/i.test(name)) sigs.push(value);
    vals.push(...candidates(value));
  }
  for (const [name, value] of new URL(request.url).searchParams) vals.push(...candidates(value), ...candidates(name));
  if (body && typeof body === 'object' && !Array.isArray(body)) {
    for (const [name, value] of Object.entries(body as Record<string, unknown>)) {
      if (typeof value !== 'string') continue;
      if (/sign/i.test(name)) sigs.push(value);
      vals.push(...candidates(value));
    }
  }
  if (vals.some((v) => keys.some((k) => same(v, k)))) return true;
  return sigs.some((s) => signed(s, raw, keys));
}

/** Для журнала отказа: как устроен запрос, без значений ключей. */
export function describeRequest(request: Request, raw: string, body: unknown): Record<string, unknown> {
  const keys = webhookKeys();
  // Имя тоже может оказаться ключом (…/adminer-webhook?<ключ>) — длинные имена и имена с ключом внутри не пишем.
  const safe = (n: string) => (n.length > 40 || keys.some((k) => n.includes(k)) ? '***' : n);
  const auth = request.headers.get('authorization') ?? '';
  const lens = (v: string) => candidates(v).map((c) => c.length);
  const headers = [...request.headers.keys()].map(safe);
  const u = new URL(request.url);
  const fields = body && typeof body === 'object' && !Array.isArray(body) ? Object.keys(body as object).slice(0, 30).map(safe) : [];
  return {
    method: request.method,
    ip: request.headers.get('x-real-ip') || request.headers.get('x-forwarded-for') || '',
    ua: (request.headers.get('user-agent') || '').slice(0, 120),
    contentType: request.headers.get('content-type') || '',
    bytes: raw.length,
    headers,
    auth: auth ? { scheme: safe(/^([A-Za-z-]+)\s/.exec(auth)?.[1] ?? '(без слова)'), lengths: lens(auth) } : 'нет',
    query: [...u.searchParams.keys()].map(safe),
    fields,
    event: body && typeof body === 'object' ? safe(str((body as Record<string, unknown>).event, 40)) : '',
    keyLengths: keys.map((k) => k.length),
  };
}

const ID_RE = /^\d{1,12}$/;
const REF_RE = /^[A-Za-z]{1,6}[\s-]?\d[\w\s-]{0,30}$/;
const idOf = (v: unknown) => (v && typeof v === 'object' ? (v as Record<string, unknown>).object_id ?? (v as Record<string, unknown>).ID ?? (v as Record<string, unknown>).id : v);

/** Тело формы (application/x-www-form-urlencoded): поля, повторы и key[] — массивами; payload/data с JSON — разворачиваем. */
export function parseForm(text: string): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k0, v] of new URLSearchParams(text)) {
    const k = k0.replace(/\[\]$/, '');
    if (k in out) out[k] = ([] as unknown[]).concat(out[k], v); else out[k] = k0.endsWith('[]') ? [v] : v;
  }
  for (const k of ['payload', 'data', 'json']) {
    if (typeof out[k] === 'string') { try { return { ...out, ...JSON.parse(out[k] as string) }; } catch { /* не JSON */ } }
  }
  for (const k of ['changed', 'removed', 'updated', 'created', 'deleted']) {
    if (typeof out[k] === 'string') out[k] = (out[k] as string).split(/[\s,;]+/).filter(Boolean);
  }
  return out;
}

const LISTS: [string, string][] = [['changed', 'objects.changed'], ['created', 'objects.created'], ['updated', 'objects.updated'], ['removed', 'objects.removed'], ['deleted', 'objects.deleted']];

/** Это список изменений adminer { event, changed:[…], removed:[…] } (может прийти и пустым — проверка связи)? */
export function isChangeList(body: unknown): boolean {
  const o = unwrap(body);
  return !!o && typeof o === 'object' && !Array.isArray(o) && LISTS.some(([k]) => Array.isArray((o as Record<string, unknown>)[k]));
}

function unwrap(body: unknown): unknown {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return body;
  const o = body as Record<string, unknown>;
  if (o.object_id != null || o.events != null || LISTS.some(([k]) => o[k] != null)) return body;
  for (const k of ['payload', 'data']) {
    const v = o[k];
    if (typeof v === 'string') { try { return JSON.parse(v); } catch { /* не JSON */ } }
    if (v && typeof v === 'object') return v;
  }
  return body;
}

/** Одна запись: ID adminer (число) или refno (P000-004) → событие; иначе null. */
function one(idRaw: unknown, event: string, refno: unknown, time: unknown): WebhookEvent | null {
  const v = str(idOf(idRaw), 40);
  if (ID_RE.test(v) && Number(v) !== 0) return { id: v, event, refno: str(refno, 40) || null, time: str(time, 40) || null };
  if (REF_RE.test(v)) return { id: `ref:${v.toUpperCase().replace(/\s+/g, '')}`, event, refno: v, time: str(time, 40) || null };
  return null;
}

/** Разобрать тело: список изменений adminer, один объект события, { events: [...] } или массив. Неверные записи пропускаем. */
export function parseEvents(body: unknown): WebhookEvent[] {
  body = unwrap(body);
  const out: WebhookEvent[] = [];
  if (isChangeList(body)) {
    const o = body as Record<string, unknown>;
    const time = o.time ?? o.timestamp;
    for (const [k, event] of LISTS) {
      for (const v of ((o[k] as unknown[]) ?? []).slice(0, MAX_EVENTS)) {
        const e = one(v, event, (v as Record<string, unknown>)?.refno, time);
        if (e && out.length < MAX_EVENTS) out.push(e);
      }
    }
    return out;
  }
  const raw: unknown[] = Array.isArray(body) ? body : Array.isArray((body as { events?: unknown[] })?.events) ? (body as { events: unknown[] }).events : [body];
  for (const e of raw.slice(0, MAX_EVENTS)) {
    if (!e || typeof e !== 'object') continue;
    const o = e as Record<string, unknown>;
    const ev = one(o.object_id ?? o.objectId ?? o.ID ?? o.id ?? o.refno, str(o.event ?? o.action ?? o.type, 40) || 'updated', o.refno, o.time ?? o.timestamp);
    if (ev) out.push(ev);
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
