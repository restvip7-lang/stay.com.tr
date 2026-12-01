#!/usr/bin/env node
/**
 * Объекты из adminer.stayproperty.com/ws (единая точка раздачи объектов вместо Portfolio, решение Anuar 26.11.2026).
 * Пишет снимок в том же формате, что scripts/portfolio-sync.mjs (STAY_DATA_DIR/portfolio/), поэтому сайт менять не нужно.
 *
 *   node --env-file=/home/stay/stay.env scripts/adminer-sync.mjs            # обычный запуск (только изменённые)
 *   ... --full                                                               # перечитать все объекты
 *   ... --probe                                                              # проба: сырые ответы API + 20 объектов, ничего не пишет
 *   ... --test                                                               # полная загрузка без сброса кэша сайта и картинок
 *                                                                            # (для сверки в отдельную папку STAY_DATA_DIR)
 *   ... --cron                                                               # запуск по расписанию: пропускается, если выключен в админке
 *   ... --compare=/home/stay/data/portfolio                                  # после загрузки сравнить со снимком Portfolio
 *   ... --queue                                                              # обновить только объекты из очереди вебхука
 *                                                                            # (STAY_DATA_DIR/portfolio/webhook-queue.json, её пишет /api/adminer-webhook)
 *
 * Включается на сервере строкой STAY_SYNC_SOURCE=adminer в stay.env: тогда portfolio-sync.mjs (его зовёт cron)
 * передаёт работу сюда. Откат — убрать строку, следующий запуск снова возьмёт Portfolio.
 *
 * Переменные: STAY_ADMINER_USER, STAY_ADMINER_PASSWORD, STAY_ADMINER_TOKEN (ключ клиента), необязательно STAY_ADMINER_BASE.
 *
 * Как устроено:
 *  - вход POST /login/auth (ключ клиента в Bearer, логин и пароль полями формы) → result.token;
 *  - справочники грузим один раз (/taxonomy/list, /taxonomy/terms/{id} на ru и en), у объекта берём только id терминов;
 *  - продажа/аренда — по названию термина offer_type; ЖК («Проекты StayProperty») в каталог не идут, их список — в projects.json;
 *  - дубли ЖК с кодами DP…/RP… (тот же ЖК обычным объектом) скрываем;
 *  - stay_com_tr = N → объекта на сайте нет (Y или пусто — показываем);
 *  - новостройка-проект: тип «Новые проекты» среди любых типов → newProject, все планировки, price_from, area_from/area_to;
 *  - отметки базы: prive → PRIVE, stay_object → «Объект Stay», citizenship / residence_permit → «Гражданство» / «ВНЖ»,
 *    relevance = sold → «Продано». Ручные отметки админки сайта по-прежнему действуют поверх;
 *  - адреса не меняются: объект с тем же refno, что был в снимке Portfolio, сохраняет прежний номер (id-map.json).
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { cleanImgCache } from './img-cache-clean.mjs';
import { guardStart, syncEnabled } from './sync-guard.mjs';
import { loadRates, toEur } from './fx-rates.mjs';

const args = new Set(process.argv.slice(2));
const arg = (k) => [...args].find((a) => a.startsWith(`--${k}=`))?.split('=').slice(1).join('=') || '';
const PROBE = args.has('--probe');
const TEST = args.has('--test') || PROBE;
const FULL = args.has('--full') || TEST;
const LIMIT = Number(arg('limit') || (PROBE ? 20 : 0));
const COMPARE = arg('compare');
const QUEUE = args.has('--queue');
const BASE = (process.env.STAY_ADMINER_BASE || 'https://adminer.stayproperty.com/ws').replace(/\/$/, '');
const USER = process.env.STAY_ADMINER_USER;
const PASS = process.env.STAY_ADMINER_PASSWORD;
const KEY = process.env.STAY_ADMINER_TOKEN;
const DATA = path.resolve(process.env.STAY_DATA_DIR || 'data');
const OUT = path.join(DATA, 'portfolio');
const LANGS = ['ru', 'en', 'tr', 'de', 'sr'];
const PAGE = 100;
const PARALLEL = Number(process.env.STAY_ADMINER_PARALLEL || 4);

const log = (...a) => console.log(...a);
const short = (v, n = 1500) => { const s = JSON.stringify(v, (k, x) => (/token|password|secret/i.test(k) && typeof x === 'string' ? '***' : x)); return s && s.length > n ? `${s.slice(0, n)}…(+${s.length - n})` : s; };
const shape = (v, depth = 0) => {
  if (Array.isArray(v)) return depth > 2 ? `[${v.length}]` : [`${v.length} шт.`, v.length ? shape(v[0], depth + 1) : null];
  if (v && typeof v === 'object') return depth > 2 ? '{…}' : Object.fromEntries(Object.entries(v).slice(0, 40).map(([k, x]) => [k, shape(x, depth + 1)]));
  return typeof v === 'string' ? (v.length > 40 ? `${v.slice(0, 40)}…` : v) : v;
};

if (!USER || !PASS || !KEY) {
  console.error('Нет STAY_ADMINER_USER / STAY_ADMINER_PASSWORD / STAY_ADMINER_TOKEN — пропускаю.');
  process.exit(2);
}

/* ---------- HTTP ---------- */

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let token = '';
let cookie = '';
/** Как подписывать запросы после входа: токеном из ответа или ключом клиента + cookie. Выбирается пробой. */
let authMode = '';

function parseLoose(t, p) {
  try { return JSON.parse(t); } catch { /* ниже */ }
  for (let i = t.indexOf('{'); i >= 0; i = t.indexOf('{', i + 1)) {
    if (!/^\{\s*"/.test(t.slice(i))) continue;
    try { return JSON.parse(t.slice(i)); } catch { /* следующий */ }
  }
  throw new Error(`adminer ${p}: ответ не JSON (${t.slice(0, 80).replace(/\s+/g, ' ')})`);
}

async function login() {
  const r = await fetch(`${BASE}/login/auth`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${KEY}`, Accept: 'application/json' },
    body: new URLSearchParams({ username: USER, password: PASS }),
    signal: AbortSignal.timeout(30_000),
  });
  const body = parseLoose(await r.text(), '/login/auth');
  if (!r.ok) throw new Error(`Вход в adminer не удался: ${r.status} ${body?.messageText || ''}`);
  const res = body?.result ?? {};
  token = (typeof res === 'string' ? res : res.token || res.access_token || res.jwt || '') || '';
  cookie = (r.headers.getSetCookie?.() ?? []).map((c) => c.split(';', 1)[0]).filter(Boolean).join('; ');
  if (PROBE) log('ВХОД:', short({ status: r.status, result: shape(res), cookie: cookie ? 'есть' : 'нет', token: token ? `есть (${token.length} симв.)` : 'нет' }));
  if (!token && !cookie) throw new Error('adminer принял вход, но не выдал ни token, ни cookie.');
}

const MODES = {
  token: () => ({ Authorization: `Bearer ${token}`, ...(cookie ? { Cookie: cookie } : {}) }),
  key: () => ({ Authorization: `Bearer ${KEY}`, ...(cookie ? { Cookie: cookie } : {}), ...(token ? { 'X-Auth-Token': token } : {}) }),
};

async function raw(p, { body, form, mode } = {}) {
  const headers = { Accept: 'application/json', ...MODES[mode || authMode || 'token']() };
  let payload;
  if (form) payload = new URLSearchParams(form);
  else if (body) { payload = JSON.stringify(body); headers['Content-Type'] = 'application/json'; }
  return fetch(BASE + p, { method: payload ? 'POST' : 'GET', headers, body: payload, signal: AbortSignal.timeout(45_000) });
}

async function api(p, opts = {}, relogin = true) {
  if (!token && !cookie) await login();
  if (!authMode) await pickAuth();
  for (let attempt = 0; ; attempt++) {
    let r;
    try { r = await raw(p, opts); } catch (e) {
      if (attempt < 2) { await sleep(500 * 2 ** attempt); continue; }
      throw e;
    }
    if (r.status === 401 && relogin) { token = cookie = ''; await login(); return api(p, opts, false); }
    if ([429, 502, 503, 504].includes(r.status) && attempt < 3) { await sleep(1000 * 2 ** attempt); continue; }
    const t = await r.text();
    if (!r.ok) throw Object.assign(new Error(`adminer ${p}: ${r.status} ${t.slice(0, 120).replace(/\s+/g, ' ')}`), { status: r.status });
    return parseLoose(t, p);
  }
}

async function pickAuth() {
  for (const m of token ? ['token', 'key'] : ['key']) {
    const r = await raw('/taxonomy/list', { mode: m }).catch(() => null);
    if (PROBE) log(`ПОДПИСЬ ${m}:`, r?.status);
    if (r?.ok) { authMode = m; return; }
  }
  throw new Error('adminer: ни токен из входа, ни ключ клиента не дают доступа к /taxonomy/list');
}

/* ---------- Справочники ---------- */

const obj = (v) => (v && typeof v === 'object' && !Array.isArray(v) ? v : {});
const arr = (v) => (Array.isArray(v) ? v : v && typeof v === 'object' ? Object.values(v) : []);
const text = (...vs) => { for (const v of vs) if (typeof v === 'string' && v.trim()) return v.trim(); return null; };
function num(v) {
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  if (typeof v !== 'string' || !v.trim()) return null;
  const n = Number(v.trim().replace(/\s/g, '').replace(',', '.'));
  return Number.isFinite(n) ? n : null;
}
const yes = (v) => /^(y|yes|1|true|да|on|evet)$/i.test(String(Array.isArray(v) ? v[0] : v ?? '').trim());

/** Список из ответа: result может быть массивом или объектом с objects/items/terms/data. */
function listOf(r, ...keys) {
  const res = r?.result ?? r;
  if (Array.isArray(res)) return res;
  for (const k of [...keys, 'objects', 'items', 'terms', 'data', 'list', 'results']) if (Array.isArray(res?.[k])) return res[k];
  return [];
}

let taxBySlug = new Map();
/** term_id → { tax, parent, ru, en } */
const termInfo = new Map();
async function loadTaxonomies() {
  const r = await api('/taxonomy/list');
  const list = listOf(r, 'taxonomies');
  if (PROBE) log('СПРАВОЧНИКИ:', short(list.map((t) => `${t.taxonomy_id ?? t.id}:${t.slug ?? t.name}`), 800));
  taxBySlug = new Map(list.map((t) => [String(t.slug ?? t.name), Number(t.taxonomy_id ?? t.id)]));
  for (const [, id] of taxBySlug) {
    for (const lang of ['en', 'ru']) {
      const tr = await api(`/taxonomy/terms/${id}?language=${lang}`).catch(() => null);
      const terms = listOf(tr);
      if (PROBE && id === taxBySlug.get('offer_type') && lang === 'en') log('offer_type термины:', short(terms, 800));
      for (const t of terms) {
        const tid = Number(t.term_id ?? t.id);
        if (!Number.isFinite(tid)) continue;
        const cur = termInfo.get(tid) ?? { tax: id, parent: Number(t.parent ?? 0), slug: t.slug ?? null };
        cur[lang] = t.translation || t.name || null;
        termInfo.set(tid, cur);
      }
    }
  }
  if (!taxBySlug.has('offer_type')) throw new Error('В adminer нет справочника offer_type — формат API изменился.');
}
const taxId = (...slugs) => slugs.map((s) => taxBySlug.get(s)).find((x) => Number.isFinite(x));
const label = (tid, lang = 'en') => { const t = termInfo.get(tid); return t ? t[lang] || t.en || t.ru || null : null; };

/** id терминов объекта по справочнику: object_terms может быть { "1": [..] }, [{ taxonomy_id, term_id }] или [{ terms: [...] }]. */
function objectTerms(d) {
  const src = d.object_terms ?? d.terms ?? d.taxonomies ?? {};
  const out = new Map();
  const add = (tax, t) => {
    const tid = Number(typeof t === 'object' ? t?.term_id ?? t?.id : t);
    if (!Number.isFinite(tid)) return;
    const tx = Number(typeof t === 'object' && t?.taxonomy_id != null ? t.taxonomy_id : tax ?? termInfo.get(tid)?.tax);
    if (!out.has(tx)) out.set(tx, []);
    if (!out.get(tx).includes(tid)) out.get(tx).push(tid);
    if (typeof t === 'object' && t && !termInfo.has(tid)) termInfo.set(tid, { tax: tx, parent: Number(t.parent ?? 0), en: t.translation || t.name || null, ru: t.translation || t.name || null });
  };
  const visit = (v, tax) => {
    if (Array.isArray(v)) v.forEach((x) => visit(x, tax));
    else if (v && typeof v === 'object' && (v.term_id != null || (v.id != null && v.name != null))) add(tax, v);
    else if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) visit(x, /^\d+$/.test(k) ? Number(k) : taxBySlug.get(k) ?? tax);
    else if (typeof v === 'number' || (typeof v === 'string' && /^\d+$/.test(v))) add(tax, v);
  };
  visit(src, undefined);
  return out;
}

/* ---------- Разбор объекта ---------- */

/** Миниатюра adminer → открытое крупное фото: /ws/img/700/393b…/thumbnail.jpg → /photo/700/393b….jpg (проверено 30.11.2026). */
const bigPhoto = (u) => u.replace(/\/ws\/img\/(\d+)\/([0-9a-f]+)\/[a-z0-9_-]+\.(jpe?g|png|webp)(\?.*)?$/i, '/photo/$1/$2.jpg');

function urls(v) {
  const out = [];
  const visit = (x) => {
    if (typeof x === 'string') x = bigPhoto(x);
    if (typeof x === 'string' && /^https?:\/\//i.test(x) && !x.includes('/ws/') && !x.includes('/states/docs.php') && /\.(jpe?g|png|webp|avif)(\?|$)/i.test(x)) out.push(x);
    else if (Array.isArray(x)) x.forEach(visit);
    else if (x && typeof x === 'object') {
      // Из вариантов размера берём крупный (1024 / large / original), а не все три.
      const best = x.original ?? x.full ?? x['1024'] ?? x.large ?? x.url ?? x.src;
      if (typeof best === 'string') visit(best);
      else Object.values(x).forEach(visit);
    }
  };
  visit(v);
  return [...new Set(out)];
}

function translations(d) {
  const i = obj(d.i18n ?? d.translations);
  const out = {};
  for (const l of LANGS) {
    const title = text(obj(i.post_title)[l], obj(i[l]).post_title, obj(i[l]).title, l === 'en' ? d.post_title : null);
    const content = text(obj(i.post_content)[l], obj(i[l]).post_content, obj(i[l]).content, l === 'en' ? d.post_content : null);
    if (title || content) out[l] = { title, content };
  }
  return out;
}

const PLACE_RU = {
  alanya: 'Аланья', antalya: 'Анталья', side: 'Сиде', gazipasa: 'Газипаша', payallar: 'Паяллар', kargicak: 'Каргыджак',
  oba: 'Оба', mahmutlar: 'Махмутлар', konakli: 'Конаклы', turkler: 'Тюрклер', ciplakli: 'Чыплаклы',
};
const placeRu = (v) => (v ? PLACE_RU[v.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]/g, '')] || v : null);

function location(ids) {
  const ts = ids.map((id) => ({ id, ...termInfo.get(id) }));
  const root = ts.find((t) => !t.parent) ?? ts.find((t) => !ids.includes(t.parent));
  const city = ts.find((t) => root && t.parent === root.id);
  const area = ts.find((t) => city && t.parent === city.id);
  return { country: root ? label(root.id) : null, city: city ? placeRu(label(city.id)) : null, area: area ? placeRu(label(area.id)) : null };
}

const CUR = [[/usd|\$|доллар|dollar/i, 'USD'], [/eur|€|евро/i, 'EUR'], [/try|₺|лир|lira/i, 'TRY'], [/aed|дирхам|dirham/i, 'AED'], [/gbp|£|фунт/i, 'GBP'], [/rub|₽|рубл/i, 'RUB']];
const currencyOf = (s) => { if (!s) return null; const t = String(s).trim(); if (/^[A-Z]{3}$/.test(t)) return t; return CUR.find(([re]) => re.test(t))?.[1] ?? null; };

/** refno без пробелов и в одном регистре: «P000 - 001» → «P000-001». */
export const normRef = (v) => String(v ?? '').toUpperCase().replace(/\s+/g, '').trim();
const normTitle = (s) => String(s ?? '').toLowerCase().replace(/[^a-zа-я0-9]+/gi, ' ').trim();
const PROJECT_TERMS = new Set([131, 417]);
/** «Новые проекты» в справочнике object_type (дубли терминов с id 400+ узнаём по названию). */
const NEW_PROJECT_TERMS = new Set([133]);

const SKIP_META = /^(_|object_gallery|sales_cost|price|currency|refno|latitude|longitude|lat$|lng$|map|video|youtube|i18n|content|title|description|post_)/i;
function extraMeta(meta) {
  const out = {};
  for (const [k, v0] of Object.entries(meta)) {
    if (SKIP_META.test(k)) continue;
    const v = Array.isArray(v0) && v0.length === 1 ? v0[0] : v0;
    const val = typeof v === 'number' || typeof v === 'boolean' ? String(v) : typeof v === 'string' ? v.trim() : null;
    if (val && val.length <= 120 && !/^https?:/i.test(val)) out[k] = val;
    if (Object.keys(out).length >= 60) break;
  }
  return out;
}
const one = (v) => (Array.isArray(v) ? v[0] : v);
function coords(meta) {
  const m = one(meta.map);
  let lat = num(meta.latitude ?? meta.lat), lng = num(meta.longitude ?? meta.lng);
  if ((lat == null || lng == null) && m) {
    const o = typeof m === 'string' ? (() => { try { return JSON.parse(m); } catch { const p = m.split(/[,;\s]+/).map(num); return { lat: p[0], lng: p[1] }; } })() : m;
    lat = num(o?.lat ?? o?.latitude); lng = num(o?.lng ?? o?.lon ?? o?.longitude);
  }
  return lat && lng ? { lat, lng } : { lat: null, lng: null };
}

let firstRaw = true;
async function getObject(id) {
  const all = [...taxBySlug.values()].join(',');
  const tries = [
    // Фото приходят миниатюрами /ws/img/<n>/<код>/thumbnail.jpg; крупное фото — /photo/<n>/<код>.jpg (см. bigPhoto).
    // Параметры featured_image/gallery_images=large дают сразу крупные ссылки, но замедляют ответ в разы (полная загрузка > 1 ч).
    `/objects/get/${id}?i18n=1&object_meta=1&object_terms=${all}`,
    `/objects/get?object_id=${id}&i18n=true&object_meta=true&object_terms=${all}`,
  ];
  let last;
  for (const p of tries) {
    try {
      const r = await api(p);
      const d = obj(r?.result?.object ?? r?.result);
      if (Number(d.ID ?? d.id) === Number(id)) {
        if (PROBE && firstRaw) { firstRaw = false; log(`ОБЪЕКТ ${id} (${p.split('?')[0]}): структура`, short(shape(d), 3000)); log('ОБЪЕКТ сырой (начало):', short(d, 2500)); }
        return d;
      }
      last = new Error(`объект ${id}: пустой ответ ${p.split('?')[0]}`);
    } catch (e) { last = e; }
  }
  throw last;
}

/** Один объект → { card, detail, project? } или { skip }. */
async function readObject(it) {
  const id = Number(it.ID ?? it.id);
  const d = await getObject(id);
  const status = String(d.post_status ?? it.post_status ?? 'publish').toLowerCase();
  if (!['publish', 'published'].includes(status)) return { skip: 'не опубликован' };
  const meta = obj(d.object_meta ?? d.post_meta ?? d.meta);
  if (meta.active != null && one(meta.active) !== '' && !yes(meta.active)) return { skip: 'не активен' };
  // stay_com_tr = N — объект не для stay.com.tr (решает adminer). Y или поле пустое — показываем.
  const forSite = one(meta.stay_com_tr ?? d.stay_com_tr);
  if (forSite != null && String(forSite).trim() !== '' && !yes(forSite)) return { skip: 'не для stay.com.tr' };

  const terms = objectTerms(d);
  const ids = (slug) => terms.get(taxId(slug)) ?? [];
  const labels = (slug, lang) => [...new Set(ids(slug).map((t) => label(t, lang)).filter(Boolean))];
  const tr = translations(d);
  const refno = normRef(one(meta.refno)) || null;
  const flags = {
    prive: yes(meta.prive), own: yes(meta.stay_object), cit: yes(meta.citizenship), res: yes(meta.residence_permit),
    sold: String(one(meta.relevance) ?? '').trim().toLowerCase() === 'sold',
  };
  const gallery = urls(meta.object_gallery ?? d.gallery ?? d.images ?? meta._thumbnail ?? d.featured_image);
  const thumb = urls(d.featured_image ?? meta._thumbnail)[0] ?? null;
  const place = location(ids('location'));
  const { lat, lng } = coords(meta);
  const video = text(one(meta.video), one(meta.video_url), one(meta.youtube));
  const typeIds = ids('object_type');
  // Акции (таксономия promotion): 188/463 Горячее предложение, 189/464 Хит продаж, 190/465 Первая линия (у терминов есть дубли).
  const promoEn = labels('promotion', 'en').join(' ');
  const promoIds = ids('promotion');
  const promo = [
    ...(promoIds.some((x) => [188, 463].includes(x)) || /hot/i.test(promoEn) ? ['hot'] : []),
    ...(promoIds.some((x) => [189, 464].includes(x)) || /best\s*sell/i.test(promoEn) ? ['bestseller'] : []),
    ...(promoIds.some((x) => [190, 465].includes(x)) || /first\s*line/i.test(promoEn) ? ['firstline'] : []),
  ];

  if (typeIds.some((t) => PROJECT_TERMS.has(t)) || labels('object_type', 'en').some((s) => /stayproperty/i.test(s))) {
    return { project: { adminerId: String(id), refno, title: tr.ru?.title || tr.en?.title || '', titleEn: tr.en?.title || '', ...flags, city: place.city, area: place.area, lat, lng, video, photos: gallery.length, priceFrom: num(one(meta.price_from)) } };
  }
  const offer = labels('offer_type', 'en').join(' ') + ' ' + labels('offer_type', 'ru').join(' ');
  const offerIds = ids('offer_type');
  const operation = /sale|продаж|satılık|satilik/i.test(offer) || offerIds.includes(216) ? 'sale' : /rent|аренд|kiralık|kiralik/i.test(offer) || offerIds.some((x) => [214, 215].includes(x)) ? 'rental' : null;
  if (!operation) return { skip: 'нет типа сделки' };

  const priceRaw = num(one(meta.sales_cost)) ?? (operation === 'rental' ? num(one(meta.rent_price_day)) : null);
  const totalArea = num(one(meta.area_square));
  const curLabel = ids('currencies').map((t) => label(t, 'en')).find(Boolean) ?? null;
  const currency = currencyOf(one(meta.price_currency) || one(meta.currency) || curLabel);
  // Сайт считает и показывает цену в евро: пересчитываем по курсу, исходную цену храним рядом.
  const price = priceRaw ? toEur(priceRaw, currency, RATES) : priceRaw;
  const modified = d.post_modified_gmt || d.post_modified || it.post_modified_gmt || it.post_modified || null;
  // Новостройка-проект (как на stayproperty.com): тип «Новые проекты» (термин 133) — любой из типов объекта, не только первый.
  // У проекта несколько планировок, цена «от» (price_from = Y) и площадь «от–до» (area_from / area_to).
  const typesEn = labels('object_type', 'en');
  const newProject = typeIds.some((t) => NEW_PROJECT_TERMS.has(t)) || typesEn.some((s) => /new\s*project/i.test(s));
  const roomsAll = labels('rooms_layout', 'en').sort((a, b) => (parseFloat(a) || 99) - (parseFloat(b) || 99));
  const areaFrom = num(one(meta.area_from));
  const areaTo = num(one(meta.area_to));
  const card = {
    id: String(id),
    adminerId: String(id),
    source: 'adminer',
    bitrixId: '',
    code: d.post_name || it.post_name || String(id),
    title: tr.ru?.title || '',
    projectBitrixId: null,
    projectCode: null,
    projectName: null,
    roomLabel: labels('rooms_layout', 'en')[0] ?? null,
    // Тип — английская подпись справочника (как в Portfolio: Finished Apartment, Villa…), сайт сам раскладывает по разделам.
    propertyType: labels('object_type', 'en')[0] ?? null,
    city: place.city,
    area: place.area,
    operation,
    objectType: 'object',
    price,
    currency,
    ...(priceRaw && currency && currency !== 'EUR' ? { priceOriginal: priceRaw } : {}),
    totalArea,
    distanceToSea: num(one(meta.distance_sea)),
    floor: text(String(one(meta.floor) ?? '')),
    objectCode: refno || String(id),
    buildName: null,
    isPrivate: flags.prive,
    ...(flags.own ? { stayObject: true } : {}),
    ...(flags.cit ? { citizenshipOk: true } : {}),
    ...(flags.res ? { residenceOk: true } : {}),
    ...(flags.sold ? { sold: true } : {}),
    ...(promo.length ? { promo } : {}),
    discount: num(one(meta.discount_rate)) || null,
    imageUrl: gallery[0] || thumb,
    detailUrl: `/${operation}/${id}?source=adminer&language=ru`,
    langs: LANGS.filter((l) => tr[l]?.title),
    ...(typesEn.length > 1 ? { propertyTypes: typesEn } : {}),
    ...(newProject ? { newProject: true } : {}),
    ...(roomsAll.length > 1 ? { roomLabels: roomsAll } : {}),
    ...(yes(meta.price_from) ? { priceFrom: true } : {}),
    ...(areaFrom ? { areaFrom } : {}),
    ...(areaTo ? { areaTo } : {}),
    // Названия проекта на других языках — для списка «Новостройки» (в карточке каталога название собирает сайт).
    ...(newProject ? { titles: Object.fromEntries(LANGS.filter((l) => tr[l]?.title).map((l) => [l, tr[l].title])) } : {}),
    modified,
  };
  const detail = {
    id: String(id),
    operation,
    i18n: tr,
    imageUrls: gallery.length ? gallery : thumb ? [thumb] : [],
    yearBuilt: one(meta.year_built) ? String(one(meta.year_built)) : null,
    regionName: [place.area, place.city].filter(Boolean).join(', ') || null,
    country: place.country,
    pricePerSquare: price && totalArea ? Math.round(price / totalArea) : null,
    videoUrl: video,
    latitude: lat,
    longitude: lng,
    amenities: { ru: labels('amenities', 'ru'), en: labels('amenities', 'en') },
    view: { ru: labels('view', 'ru'), en: labels('view', 'en') },
    purpose: { ru: labels('purpose', 'ru'), en: labels('purpose', 'en') },
    businessType: { ru: labels('business_type', 'ru'), en: labels('business_type', 'en') },
    extra: {
      ...extraMeta(meta),
      ...(labels('toilet', 'ru')[0] ? { toilet: labels('toilet', 'ru')[0] } : {}),
      ...(labels('bedrooms', 'ru')[0] ? { bedrooms: labels('bedrooms', 'ru')[0] } : {}),
    },
    modified,
  };
  return { card, detail };
}

/* ---------- Список ---------- */

let firstList = true;
async function listAll() {
  const out = [];
  let total = Infinity;
  for (let page = 1; out.length < total && page <= 300; page++) {
    const body = { language: 'en', order: 'ASC', orderby: 'ID', page, paged_options: { results_per_page: PAGE } };
    const r = await api('/objects/query', { body });
    if (PROBE && firstList) { firstList = false; log('СПИСОК (стр. 1):', short(shape(r?.result ?? r), 1500)); }
    const items = listOf(r);
    const t = Number(r?.result?.total_results ?? r?.result?.total ?? r?.result?.found ?? NaN);
    total = Number.isFinite(t) ? t : items.length < PAGE ? out.length + items.length : Infinity;
    out.push(...items);
    if (!items.length || (LIMIT && out.length >= LIMIT)) break;
  }
  if (LIMIT) out.length = Math.min(out.length, LIMIT);
  return out;
}

/* ---------- Запуск ---------- */

async function readJson(f, fallback) { try { return JSON.parse(await fs.readFile(f, 'utf8')); } catch { return fallback; } }
async function writeJson(f, v) { const tmp = `${f}.${process.pid}.tmp`; await fs.writeFile(tmp, JSON.stringify(v)); await fs.rename(tmp, f); }
async function pool(items, n, fn) {
  let i = 0;
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => { while (i < items.length) { const k = i++; await fn(items[k], k); } }));
}

/** refno → номер объекта на сайте. Первый раз заполняется из снимка Portfolio, чтобы адреса и отметки админки не поменялись. */
async function idMap(prevCards) {
  const f = path.join(OUT, 'id-map.json');
  const saved = await readJson(f, null);
  if (saved) return saved;
  const m = {};
  for (const c of prevCards) if (!c.adminerId && /^\d+$/.test(String(c.id)) && c.objectCode) { const r = normRef(c.objectCode); if (r && !m[r]) m[r] = String(c.id); }
  return m;
}

let RATES = { EUR: 1 };

async function main() {
  // Ночная загрузка выключена в админке (или запуск --rates) — цены всё равно раз в сутки пересчитываем по новому курсу.
  if (args.has('--rates') || (args.has('--cron') && !syncEnabled())) {
    if (!guardStart({ cron: false, test: false })) return;
    await fs.mkdir(OUT, { recursive: true });
    RATES = await loadRates(OUT, log, { refresh: args.has('--cron') || args.has('--rates') });
    await recalcPrices();
    return;
  }
  if (!guardStart({ cron: args.has('--cron'), test: TEST })) return;
  await fs.mkdir(OUT, { recursive: true });
  RATES = await loadRates(OUT, log, { refresh: args.has('--cron') || args.has('--rates') });
  if (QUEUE) { await fs.mkdir(path.join(OUT, "objects"), { recursive: true }); await processQueue(); return; }
  const t0 = Date.now();
  await fs.mkdir(path.join(OUT, 'objects'), { recursive: true });
  await loadTaxonomies();
  const list = await listAll();
  log(`В списке adminer: ${list.length}`);

  const prevCards = [...(await readJson(path.join(OUT, 'sale.json'), [])), ...(await readJson(path.join(OUT, 'rental.json'), []))];
  const prev = new Map(prevCards.filter((c) => c.adminerId).map((c) => [c.adminerId, c]));
  const prevMeta = await readJson(path.join(OUT, 'meta.json'), {});
  // Для сверки в отдельной папке номера берём из снимка Portfolio, с которым сравниваем.
  const seed = prevCards.length || !COMPARE ? prevCards : [...(await readJson(path.join(COMPARE, 'sale.json'), [])), ...(await readJson(path.join(COMPARE, 'rental.json'), []))];
  const map = await idMap(seed);
  const results = [];
  const projects = [];
  const skipped = {};
  const errors = [];
  let fetched = 0;
  await pool(list, PARALLEL, async (it, k) => {
    const aid = String(it.ID ?? it.id);
    const mod = it.post_modified_gmt || it.post_modified || null;
    const old = prev.get(aid);
    if (!FULL && old && mod && old.modified === mod) { results.push({ card: old, cached: true }); return; }
    if (!FULL && !old && prevMeta.skippedIds?.[aid] && prevMeta.skippedIds[aid] === mod) { skipped.cached = (skipped.cached || 0) + 1; return; }
    try {
      const r = await readObject(it);
      fetched++;
      if (r.project) { projects.push(r.project); return; }
      if (r.skip) { skipped[r.skip] = (skipped[r.skip] || 0) + 1; (prevMeta.nextSkipped ??= {})[aid] = mod; return; }
      results.push(r);
    } catch (e) {
      errors.push(`${aid}: ${e.message}`);
      if (old) results.push({ card: old, cached: true });
    }
    if (!PROBE && (k + 1) % 250 === 0) log(`… ${k + 1} из ${list.length}`);
  });

  // Дубли ЖК: тот же ЖК обычным объектом с кодом DP…/RP… (название совпадает с ЖК из «Проектов StayProperty»).
  const projTitles = new Set(projects.flatMap((p) => [normTitle(p.title), normTitle(p.titleEn)]).filter(Boolean));
  const dupes = [];
  const kept = results.filter((r) => {
    const ref = normRef(r.card.objectCode);
    const dup = /^(DP|RP)\d/.test(ref) && projTitles.has(normTitle(r.card.title));
    if (dup) dupes.push(ref);
    return !dup;
  });

  // Номера на сайте: прежний номер по refno, иначе номер adminer.
  const used = new Set();
  for (const r of kept) {
    const ref = normRef(r.card.objectCode);
    let sid = (ref && map[ref]) || r.card.adminerId;
    if (used.has(sid)) sid = String(10_000_000 + Number(r.card.adminerId));
    used.add(sid);
    if (ref && !map[ref]) map[ref] = sid;
    if (r.card.id !== sid) { r.card = { ...r.card, id: sid, detailUrl: r.card.detailUrl.replace(/\/\d+\?/, `/${sid}?`) }; if (r.detail) r.detail = { ...r.detail, id: sid }; }
  }
  const cards = kept.map((r) => r.card);
  const sale = cards.filter((c) => c.operation === 'sale').sort((a, b) => Number(b.id) - Number(a.id));
  const rental = cards.filter((c) => c.operation === 'rental').sort((a, b) => Number(b.id) - Number(a.id));
  const summary = { source: BASE, listed: list.length, sale: sale.length, rental: rental.length, projects: projects.length, dupesHidden: dupes.length, fetched, skipped, errors: errors.length, seconds: Math.round((Date.now() - t0) / 1000) };

  if (PROBE) {
    log('ИТОГ ПРОБЫ:', JSON.stringify(summary, null, 1));
    log('ПРИМЕР КАРТОЧКИ:', short(kept[0]?.card, 2500));
    log('ПРИМЕР ОПИСАНИЯ:', short(kept[0]?.detail ? { ...kept[0].detail, i18n: Object.keys(kept[0].detail.i18n) } : null, 2500));
    if (projects[0]) log('ПРИМЕР ЖК:', short(projects[0], 800));
    if (errors.length) log('ОШИБКИ:', errors.slice(0, 5));
    return;
  }
  if (!cards.length) { console.error(JSON.stringify({ status: 'rejected', reason: 'ни одного объекта', ...summary, errorSamples: errors.slice(0, 5) })); process.exit(1); }
  const prevCount = prevCards.length;
  if (!TEST && prevCount && cards.length < prevCount / 2) {
    console.error(JSON.stringify({ status: 'rejected', reason: `объектов ${cards.length}, было ${prevCount} — похоже на сбой API, снимок не заменён`, ...summary }));
    process.exit(1);
  }
  for (const r of kept) if (r.detail) await writeJson(path.join(OUT, 'objects', `${r.card.id}.json`), r.detail);
  await writeJson(path.join(OUT, 'sale.json'), sale);
  await writeJson(path.join(OUT, 'rental.json'), rental);
  await writeJson(path.join(OUT, 'id-map.json'), map);
  if (FULL || projects.length) await writeJson(path.join(OUT, 'projects.json'), projects.sort((a, b) => a.refno?.localeCompare(b.refno ?? '') ?? 0));
  await writeJson(path.join(OUT, 'meta.json'), { syncedAt: new Date().toISOString(), ...summary, dupes, skippedIds: { ...(FULL ? {} : prevMeta.skippedIds), ...prevMeta.nextSkipped }, errorSamples: errors.slice(0, 20), taxonomies: [...taxBySlug.keys()] });
  const keep = new Set(cards.map((c) => `${c.id}.json`));
  for (const f of await fs.readdir(path.join(OUT, 'objects'))) if (f.endsWith('.json') && !keep.has(f)) await fs.rm(path.join(OUT, 'objects', f)).catch(() => {});

  if (COMPARE) await compare(COMPARE, cards, projects);
  if (TEST) { log(JSON.stringify({ status: 'ok', test: true, ...summary })); return; }

  const secret = process.env.REVALIDATE_SECRET || process.env.CRON_SECRET;
  if (secret && fetched) await fetch(`http://127.0.0.1:${process.env.PORT || 4321}/api/revalidate`, { headers: { Authorization: `Bearer ${secret}` }, signal: AbortSignal.timeout(60_000) }).catch(() => {});
  const warm = await warmTiles(cards).catch((e) => ({ error: e.message }));
  const clean = FULL ? await cleanImgCache({ days: 60 }).catch((e) => ({ error: e.message })) : undefined;
  log(JSON.stringify({ status: 'ok', ...summary, warm, clean }));
  // События вебхука, пришедшие во время загрузки, могли опоздать к своему объекту — дочитываем их.
  await processQueue().catch((e) => log(JSON.stringify({ status: 'queue-failed', error: e.message })));
}

/* ---------- Вебхук: обновить отдельные объекты ---------- */

const QUEUE_FILE = path.join(OUT, 'webhook-queue.json');
const DELETE_EVENT = /delet|remov|trash|unpublish|удал/i;

/** Забрать очередь целиком (переименованием, чтобы новые события писались уже в новый файл). */
async function takeQueue() {
  const work = `${QUEUE_FILE}.${process.pid}.work`;
  try { await fs.rename(QUEUE_FILE, work); } catch { return {}; }
  const q = await readJson(work, {});
  await fs.rm(work, { force: true });
  return q?.items && typeof q.items === 'object' ? q.items : {};
}

/** Вернуть события в очередь (не затирая новые, пришедшие за это время). */
async function requeue(items) {
  const cur = (await readJson(QUEUE_FILE, {}))?.items ?? {};
  await writeJson(QUEUE_FILE, { items: { ...items, ...cur } });
}

/**
 * Очередь вебхука: { items: { "<ID adminer>": { event, refno, at } } }.
 * Каждый объект перечитываем из adminer и правим снимок: добавлен/изменён — заменяем карточку и описание,
 * удалён, снят с публикации или стал ЖК — убираем из каталога (страница ответит «объект снят», 410).
 */
async function processQueue() {
  let rounds = 0, total = 0;
  const report = { updated: 0, removed: 0, skipped: {}, errors: [] };
  for (;;) {
    const items = await takeQueue();
    if (!Object.keys(items).length || ++rounds > 50) break;
    // adminer недоступен (вход, справочники) — события не теряем, вернутся в очередь до следующего запуска.
    if (!taxBySlug.size) await loadTaxonomies().catch(async (e) => { await requeue(items); throw e; });
    const t0 = Date.now();
    const sale = await readJson(path.join(OUT, 'sale.json'), null);
    const rental = await readJson(path.join(OUT, 'rental.json'), null);
    // Снимок не прочитался — ничего не пишем (иначе каталог перезапишется пустым), события возвращаем в очередь.
    if (!Array.isArray(sale) || !Array.isArray(rental)) { await requeue(items); throw new Error('снимок sale.json/rental.json не прочитан, очередь сохранена'); }
    const projects = await readJson(path.join(OUT, 'projects.json'), []);
    const map = await readJson(path.join(OUT, 'id-map.json'), {});
    const projTitles = new Set(projects.flatMap((p) => [normTitle(p.title), normTitle(p.titleEn)]).filter(Boolean));
    let cards = [...sale, ...rental];
    const byAid = new Map(cards.filter((c) => c.adminerId).map((c) => [String(c.adminerId), c]));
    // adminer прислал refno вместо ID — находим ID по снимку; новый объект с неизвестным refno подхватит ночная загрузка.
    const aidByRef = new Map(cards.filter((c) => c.adminerId && c.objectCode).map((c) => [normRef(c.objectCode), String(c.adminerId)]));
    for (const p of projects) if (p.refno && p.adminerId) aidByRef.set(normRef(p.refno), String(p.adminerId));
    for (const k of Object.keys(items).filter((x) => x.startsWith('ref:'))) {
      const aid = aidByRef.get(normRef(k.slice(4)));
      if (aid && !items[aid]) items[aid] = items[k];
      if (!aid) report.skipped['неизвестный refno'] = (report.skipped['неизвестный refno'] || 0) + 1;
      delete items[k];
    }
    const ids = Object.keys(items).filter((k) => /^\d{1,12}$/.test(k));
    if (!ids.length) continue;
    const changed = [];
    const retry = {};
    const drop = async (aid) => {
      const old = byAid.get(aid);
      if (!old) return false;
      cards = cards.filter((c) => c !== old);
      byAid.delete(aid);
      await fs.rm(path.join(OUT, 'objects', `${old.id}.json`), { force: true });
      return true;
    };
    await pool(ids, PARALLEL, async (aid) => {
      const ev = String(items[aid]?.event ?? '');
      try {
        if (DELETE_EVENT.test(ev)) { if (await drop(aid)) report.removed++; return; }
        const r = await readObject({ ID: aid });
        if (r.project || r.skip) {
          const why = r.project ? 'ЖК' : r.skip;
          report.skipped[why] = (report.skipped[why] || 0) + 1;
          if (await drop(aid)) report.removed++;
          return;
        }
        const ref = normRef(r.card.objectCode);
        if (/^(DP|RP)\d/.test(ref) && projTitles.has(normTitle(r.card.title))) { report.skipped['дубль ЖК'] = (report.skipped['дубль ЖК'] || 0) + 1; return; }
        // Номер на сайте: прежний у этого объекта, иначе по refno, иначе номер adminer (как при полной загрузке).
        const old = byAid.get(aid);
        let sid = old?.id ?? ((ref && map[ref]) || aid);
        if (!old && cards.some((c) => String(c.id) === String(sid))) sid = String(10_000_000 + Number(aid));
        if (ref && !map[ref]) map[ref] = sid;
        const card = { ...r.card, id: sid, detailUrl: r.card.detailUrl.replace(/\/\d+\?/, `/${sid}?`) };
        if (old) cards = cards.map((c) => (c === old ? card : c)); else cards.push(card);
        byAid.set(aid, card);
        await writeJson(path.join(OUT, 'objects', `${sid}.json`), { ...r.detail, id: sid });
        changed.push(card);
        report.updated++;
      } catch (e) {
        report.errors.push(`${aid}: ${e.message}`);
        // Не прочитался (сбой связи) — вернём в очередь, до 3 попыток; дальше дождётся ночной загрузки.
        const tries = Number(items[aid]?.tries || 0) + 1;
        if (tries < 3) retry[aid] = { ...items[aid], tries };
      }
    });
    const bySort = (a, b) => Number(b.id) - Number(a.id);
    await writeJson(path.join(OUT, 'sale.json'), cards.filter((c) => c.operation === 'sale').sort(bySort));
    await writeJson(path.join(OUT, 'rental.json'), cards.filter((c) => c.operation === 'rental').sort(bySort));
    await writeJson(path.join(OUT, 'id-map.json'), map);
    const meta = await readJson(path.join(OUT, 'meta.json'), {});
    await writeJson(path.join(OUT, 'meta.json'), { ...meta, webhook: { at: new Date().toISOString(), objects: ids.length, ...report, errors: report.errors.length, seconds: Math.round((Date.now() - t0) / 1000) } });
    total += ids.length;
    if (Object.keys(retry).length) { await requeue(retry); await sleep(30_000); }
  }
  if (!total) return;
  const secret = process.env.REVALIDATE_SECRET || process.env.CRON_SECRET;
  if (secret && !TEST) await fetch(`http://127.0.0.1:${process.env.PORT || 4321}/api/revalidate`, { headers: { Authorization: `Bearer ${secret}` }, signal: AbortSignal.timeout(60_000) }).catch(() => {});
  log(JSON.stringify({ status: 'ok', webhook: true, objects: total, ...report, errorSamples: report.errors.slice(0, 5), errors: report.errors.length }));
}

/** Пересчитать цены в евро по текущему курсу без обращения к adminer (исходная цена priceOriginal хранится в карточке). */
async function recalcPrices() {
  const sale = await readJson(path.join(OUT, 'sale.json'), null);
  const rental = await readJson(path.join(OUT, 'rental.json'), null);
  if (!Array.isArray(sale) || !Array.isArray(rental)) throw new Error('снимок sale.json/rental.json не прочитан');
  let changed = 0;
  for (const c of [...sale, ...rental]) {
    if (!c.priceOriginal || !c.currency || c.currency === 'EUR') continue;
    const eur = toEur(c.priceOriginal, c.currency, RATES);
    if (eur == null || eur === c.price) continue;
    c.price = eur;
    changed++;
    const f = path.join(OUT, 'objects', `${c.id}.json`);
    const d = await readJson(f, null);
    if (d) { d.pricePerSquare = c.totalArea ? Math.round(eur / c.totalArea) : null; await writeJson(f, d); }
  }
  if (changed) {
    await writeJson(path.join(OUT, 'sale.json'), sale);
    await writeJson(path.join(OUT, 'rental.json'), rental);
    const secret = process.env.REVALIDATE_SECRET || process.env.CRON_SECRET;
    if (secret && !TEST) await fetch(`http://127.0.0.1:${process.env.PORT || 4321}/api/revalidate`, { headers: { Authorization: `Bearer ${secret}` }, signal: AbortSignal.timeout(60_000) }).catch(() => {});
  }
  log(JSON.stringify({ status: 'ok', rates: true, changed }));
}

/** Сверка с прежним снимком Portfolio: сколько совпало по refno, чего нет, насколько заполнены поля. */
async function compare(dir, cards, projects) {
  const old = [...(await readJson(path.join(dir, 'sale.json'), [])), ...(await readJson(path.join(dir, 'rental.json'), []))];
  const oldBy = new Map(old.map((c) => [normRef(c.objectCode), c]));
  const newBy = new Map(cards.map((c) => [normRef(c.objectCode), c]));
  const both = [...newBy.keys()].filter((r) => oldBy.has(r));
  const onlyOld = [...oldBy.keys()].filter((r) => !newBy.has(r));
  const onlyNew = [...newBy.keys()].filter((r) => !oldBy.has(r));
  const sameId = both.filter((r) => String(oldBy.get(r).id) === String(newBy.get(r).id)).length;
  const priceDiff = both.filter((r) => Number(oldBy.get(r).price || 0) !== Number(newBy.get(r).price || 0));
  const curDiff = both.filter((r) => (oldBy.get(r).currency || '') !== (newBy.get(r).currency || ''));
  const pct = (f, list = cards) => `${list.filter(f).length} из ${list.length}`;
  const byType = {};
  for (const c of cards) { const k = `${c.operation}:${c.propertyType || '—'}`; byType[k] = (byType[k] || 0) + 1; }
  const oldByType = {};
  for (const c of old) { const k = `${c.operation}:${c.propertyType || '—'}`; oldByType[k] = (oldByType[k] || 0) + 1; }
  const types = [...new Set([...Object.keys(byType), ...Object.keys(oldByType)])].sort().map((k) => `${k}: adminer ${byType[k] || 0} / Portfolio ${oldByType[k] || 0}`);
  const sample = (list) => list.slice(0, 15).join(', ');
  const rep = [
    `СВЕРКА adminer ↔ Portfolio (${new Date().toISOString().slice(0, 16)})`,
    `Объектов: adminer ${cards.length} (продажа ${cards.filter((c) => c.operation === 'sale').length}, аренда ${cards.filter((c) => c.operation === 'rental').length}); Portfolio ${old.length}`,
    `Совпало по refno: ${both.length}, из них с тем же номером на сайте: ${sameId}`,
    `Есть только в Portfolio (с сайта пропадут): ${onlyOld.length} — ${sample(onlyOld)}`,
    `Есть только в adminer (новые на сайте): ${onlyNew.length} — ${sample(onlyNew)}`,
    `Цена отличается: ${priceDiff.length} — ${sample(priceDiff.map((r) => `${r} ${oldBy.get(r).price}→${newBy.get(r).price}`))}`,
    `Валюта отличается: ${curDiff.length} — ${sample(curDiff.map((r) => `${r} ${oldBy.get(r).currency}→${newBy.get(r).currency}`))}`,
    '',
    'ЗАПОЛНЕННОСТЬ (adminer):',
    `цена ${pct((c) => c.price)}, валюта ${pct((c) => c.currency)}, площадь ${pct((c) => c.totalArea)}, до моря ${pct((c) => c.distanceToSea)}, фото ${pct((c) => c.imageUrl)}`,
    `город ${pct((c) => c.city)}, район ${pct((c) => c.area)}, планировка ${pct((c) => c.roomLabel)}, тип ${pct((c) => c.propertyType)}, этаж ${pct((c) => c.floor)}`,
    `текст ru ${pct((c) => c.langs.includes('ru'))}, en ${pct((c) => c.langs.includes('en'))}, tr ${pct((c) => c.langs.includes('tr'))}, de ${pct((c) => c.langs.includes('de'))}, sr ${pct((c) => c.langs.includes('sr'))}`,
    `PRIVE ${pct((c) => c.isPrivate)}, Объект Stay ${pct((c) => c.stayObject)}, Гражданство ${pct((c) => c.citizenshipOk)}, ВНЖ ${pct((c) => c.residenceOk)}, Продано ${pct((c) => c.sold)}`,
    '',
    'ПО ТИПАМ:', ...types,
    '',
    `ЖК («Проекты StayProperty»): ${projects.length}`,
    ...projects.map((p) => `${p.refno} | ${p.title} | PRIVE ${p.prive ? 'да' : '—'} | Stay ${p.own ? 'да' : '—'} | продано ${p.sold ? 'да' : '—'} | карта ${p.lat ? 'да' : '—'} | видео ${p.video ? 'да' : '—'} | фото ${p.photos}`),
  ].join('\n');
  await fs.writeFile(path.join(OUT, 'sverka.txt'), rep);
  log(rep);
}

async function warmTiles(cards) {
  if (['0', 'false', 'no'].includes(String(process.env.STAY_WARM_IMAGES || '').toLowerCase())) return { skipped: 'off' };
  const file = path.join(OUT, 'warmed.json');
  const prev = await readJson(file, {});
  const now = Date.now();
  const srcs = [...new Set(cards.map((c) => c.imageUrl).filter((u) => typeof u === 'string' && u.startsWith('https://')).map((u) => u.replace(/([^:])\/\/+/g, '$1/')))];
  const next = {};
  for (const s of srcs) if (prev[s] && now - prev[s] < 30 * 86_400_000) next[s] = prev[s];
  const todo = srcs.filter((s) => !next[s]).slice(0, 300);
  const site = `http://127.0.0.1:${process.env.PORT || 4321}`;
  let ok = 0, fail = 0;
  await pool(todo, 2, async (src) => {
    let good = true;
    for (const w of [640, 960]) {
      const r = await fetch(`${site}/img?url=${encodeURIComponent(src)}&w=${w}&q=75`, { headers: { Accept: 'image/avif,image/webp,*/*' }, signal: AbortSignal.timeout(60_000) }).catch(() => null);
      if (r) await r.arrayBuffer().catch(() => {});
      if (!r?.ok) good = false;
    }
    if (good) { next[src] = now; ok++; } else fail++;
  });
  await writeJson(file, next);
  return { ready: Object.keys(next).length, of: srcs.length, warmedNow: ok, failed: fail };
}

main().catch((e) => { console.error(JSON.stringify({ status: 'failed', error: e.message })); process.exit(1); });
