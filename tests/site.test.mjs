/**
 * Собранный сайт (dist/) на тестовых данных adminer: главные страницы открываются, каталог и карточки на месте,
 * проданный объект с плашкой, нет «0 €», robots и sitemap, вебхук пускает только с ключом.
 * Нужна сборка: STAY_TARGET=node npm run build. Запуск: npm test.
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { createHmac } from 'node:crypto';
import fs from 'node:fs/promises';
import { existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { promisify } from 'node:util';
import { startAdminerMock } from './fixtures/adminer-mock.mjs';

const run = promisify(execFile);
const ENTRY = path.resolve('dist/server/entry.mjs');
const SECRET = 'test-webhook-secret-0123456789';
const CLIENT = 'adminer-client-key-abcdef0123';
let mock, dir, site, base;

const freePort = () => new Promise((res) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => res(p)); }); });
const get = async (p, init) => { const r = await fetch(base + p, { redirect: 'manual', ...init }); return { status: r.status, text: await r.text() }; };

before(async () => {
  if (!existsSync(ENTRY)) throw new Error('Нет dist/server/entry.mjs — сначала STAY_TARGET=node npm run build');
  mock = await startAdminerMock();
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'stay-site-'));
  const env = {
    ...process.env, STAY_DATA_DIR: dir, STAY_ADMINER_BASE: mock.base, STAY_ADMINER_USER: 'u', STAY_ADMINER_PASSWORD: 'p', STAY_ADMINER_TOKEN: CLIENT,
    STAY_WARM_IMAGES: '0', STAY_FX_RATES: '{"USD":1.5}', STAY_SYNC_SOURCE: 'adminer', STAY_ADMINER_WEBHOOK_SECRET: SECRET, REVALIDATE_SECRET: '', CRON_SECRET: '',
  };
  await run(process.execPath, ['scripts/adminer-sync.mjs', '--full'], { env, timeout: 60_000 });
  const port = await freePort();
  base = `http://127.0.0.1:${port}`;
  site = spawn(process.execPath, [ENTRY], { env: { ...env, HOST: '127.0.0.1', PORT: String(port) }, stdio: ['ignore', 'ignore', 'inherit'] });
  for (let i = 0; i < 60; i++) {
    try { if ((await fetch(`${base}/ru/`)).ok) return; } catch { /* ещё стартует */ }
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error('сайт не поднялся за 30 с');
});
after(async () => { site?.kill(); mock?.server.close(); await fs.rm(dir, { recursive: true, force: true }); });

test('главная на 5 языках', async () => {
  for (const l of ['ru', 'en', 'tr', 'de', 'sr']) assert.equal((await get(`/${l}/`)).status, 200, `/${l}/`);
});

test('каталог продажи и аренды: объекты, фото, нет «0 €», проданного нет', async () => {
  const sale = await get('/ru/turkey/sale/');
  assert.equal(sale.status, 200);
  assert.match(sale.text, /\/sale\/id101/, 'объект RS 1 в каталоге');
  assert.doesNotMatch(sale.text, /\/sale\/id103/, 'проданный в каталог не попадает');
  assert.match(sale.text, /adminer\.stayproperty\.com|\/img\?url=/, 'фото есть');
  assert.doesNotMatch(sale.text, />\s*0\s*(€|&nbsp;€| €)/, 'нет цены «0 €»');
  assert.match(sale.text, /Горячее предложение/, 'тег акции');
  const rent = await get('/ru/turkey/rent/');
  assert.equal(rent.status, 200);
  assert.match(rent.text, /\/rent\/id106|id106/, 'аренда на месте');
});

test('карточка объекта и проданный объект по прямой ссылке', async () => {
  const one = await get('/ru/turkey/alanya/oba/sale/id101');
  assert.equal(one.status, 200);
  assert.match(one.text, /Квартира 101|RS1|RS 1/);
  const sold = await get('/ru/turkey/alanya/oba/sale/id103');
  assert.equal(sold.status, 200, 'проданный открывается');
  assert.match(sold.text, /продан/i, 'с плашкой «Продано»');
  const usd = await get('/ru/turkey/alanya/oba/sale/id102');
  assert.equal(usd.status, 200);
  assert.match(usd.text, /100[\s\u00a0\u202f]000[\s\u00a0\u202f]*€/, 'цена в евро по курсу');
  assert.match(usd.text, /150[\s\u00a0\u202f]000 USD/, 'исходная цена в долларах');
});

test('новостройка-проект: в каталоге и на своей странице — проектом, в «Новостройках» — карточкой проекта', async () => {
  const one = await get('/ru/turkey/alanya/oba/sale/id111');
  assert.equal(one.status, 200);
  assert.match(one.text, /Новый проект 1\+1, 2\+1, 3\+1, 55–175 м²/, 'H1 проекта');
  assert.match(one.text, /от 145[\s\u00a0\u202f]500[\s\u00a0\u202f]*€/, 'цена «от»');
  assert.match(one.text, /Квартиры, Дуплексы/, 'вид недвижимости');
  assert.doesNotMatch(one.text, /Квартира 1\+1/, 'не квартира');
  // В каталоге новостроек сначала идут квартиры замороженных ЖК, поэтому ищем по страницам.
  let cat = null;
  for (let n = 1; n <= 10 && !cat; n++) {
    const r = await get(`/ru/turkey/alanya/oba/sale/apartments/new/${n > 1 ? `page-${n}/` : ''}`);
    if (r.status !== 200) break;
    if (/\/sale\/id111/.test(r.text)) cat = r;
  }
  assert.ok(cat, 'в каталоге новостроек');
  assert.match(cat.text, /Планировки: 1\+1, 2\+1, 3\+1/);
  const cx = await get('/ru/turkey/sale/complexes/');
  assert.equal(cx.status, 200);
  assert.match(cx.text, /\/ru\/turkey\/alanya\/oba\/sale\/id111/, 'в «Новостройках» карточка ведёт на страницу проекта');
  assert.match(cx.text, /ID P550/);
  // Ссылки на наши ЖК в меню и подвале остаются; в самих карточках списка — только проекты adminer.
  const cards = cx.text.match(/<article[\s\S]*?<\/article>/g) ?? [];
  assert.ok(cards.length > 0, 'карточки в списке');
  assert.ok(cards.every((c) => !/\/sale\/complexes\/[a-z0-9-]+\/?"/.test(c)), 'старых ЖК в списке нет');
});

test('robots.txt и sitemap (проданный остаётся в sitemap)', async () => {
  assert.equal((await get('/robots.txt')).status, 200);
  assert.equal((await get('/sitemap.xml')).status, 200);
  const objs = await get('/sitemap-objects-ru.xml');
  assert.equal(objs.status, 200);
  assert.match(objs.text, /id103/);
});

test('проверка выкладки (smoke из deploy/release.sh) проходит на исправном сайте', async () => {
  const sh = `source deploy/release.sh; HOST_HDR=127.0.0.1; smoke ${base}`;
  const { stdout } = await run('bash', ['-c', sh], { timeout: 120_000 });
  assert.match(stdout, /в каталоге есть объекты/);
});

test('вебхук: без ключа и с чужим ключом — отказ, с верным — принят', async () => {
  const body = JSON.stringify({ event: 'object.updated', object_id: 101 });
  const h = { 'content-type': 'application/json' };
  assert.equal((await get('/api/adminer-webhook', { method: 'POST', headers: h, body })).status, 401);
  assert.equal((await get('/api/adminer-webhook', { method: 'POST', headers: { ...h, authorization: 'Bearer wrong-key-0000000000' }, body })).status, 401);
  assert.equal((await get('/api/adminer-webhook', { method: 'POST', headers: { ...h, authorization: `Bearer ${SECRET}` }, body: '{bad' })).status, 400);
  const ok = await get('/api/adminer-webhook', { method: 'POST', headers: { ...h, authorization: `Bearer ${SECRET}` }, body });
  assert.equal(ok.status, 200);
  assert.equal(JSON.parse(ok.text).accepted, 1);
});

test('вебхук: ключ в любом обычном виде, ключ клиента adminer, подпись HMAC', async () => {
  const body = JSON.stringify({ event: 'objects.changed', tags: ['site'], changed: [101], removed: [] });
  const h = { 'content-type': 'application/json' };
  const post = async (headers, q = '', b = body) => (await get(`/api/adminer-webhook${q}`, { method: 'POST', headers: { ...h, ...headers }, body: b })).status;
  assert.equal(await post({ authorization: `Bearer ${CLIENT}` }), 200, 'ключ клиента adminer');
  assert.equal(await post({ authorization: SECRET }), 200, 'Authorization без слова Bearer');
  assert.equal(await post({ 'x-api-key': SECRET }), 200, 'X-Api-Key');
  assert.equal(await post({ token: CLIENT }), 200, 'заголовок token');
  assert.equal(await post({}, `?key=${SECRET}`), 200, 'параметр адреса');
  assert.equal(await post({}, '', JSON.stringify({ key: CLIENT, changed: [101] })), 200, 'поле тела');
  assert.equal(await post({ authorization: `Basic ${Buffer.from(`stay:${SECRET}`).toString('base64')}` }), 200, 'Basic');
  const sig = createHmac('sha256', CLIENT).update(body).digest('hex');
  assert.equal(await post({ 'x-signature': `sha256=${sig}` }), 200, 'подпись HMAC');
  assert.equal(await post({ 'x-signature': 'sha256=00ff' }), 401, 'неверная подпись');
  assert.equal(await post({ 'x-api-key': 'not-the-key-000000000000' }), 401, 'чужой ключ');
  const put = await get('/api/adminer-webhook', { method: 'PUT', headers: { ...h, authorization: `Bearer ${SECRET}` }, body });
  assert.equal(put.status, 200, 'PUT тоже принимаем');
  const form = await get('/api/adminer-webhook', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', authorization: `Bearer ${SECRET}` }, body: 'event=objects.changed&changed[]=101&changed[]=108' });
  assert.equal(JSON.parse(form.text).accepted, 2, 'поля формы');
});

test('вебхук: формат adminer objects.changed — changed и removed, пустой список не ошибка', async () => {
  const h = { 'content-type': 'application/json', authorization: `Bearer ${SECRET}` };
  const r = await get('/api/adminer-webhook', { method: 'POST', headers: h, body: JSON.stringify({ event: 'objects.changed', tags: ['site'], changed: [101, '108'], removed: [999999] }) });
  assert.equal(r.status, 200);
  assert.equal(JSON.parse(r.text).accepted, 3);
  const empty = await get('/api/adminer-webhook', { method: 'POST', headers: h, body: JSON.stringify({ event: 'objects.changed', tags: ['site'], changed: [], removed: [] }) });
  assert.equal(empty.status, 200);
  assert.equal(JSON.parse(empty.text).accepted, 0);
  const refs = await get('/api/adminer-webhook', { method: 'POST', headers: h, body: JSON.stringify({ event: 'objects.changed', changed: ['RS 1'] }) });
  assert.equal(JSON.parse(refs.text).accepted, 1, 'refno вместо ID');
  assert.equal((await get('/api/adminer-webhook', { method: 'POST', headers: h, body: JSON.stringify({ hello: 1 }) })).status, 400);
});

test('вебхук: отказ пишется в журнал с именами заголовков, без самих ключей', async () => {
  await get('/api/adminer-webhook', { method: 'POST', headers: { 'content-type': 'application/json', 'x-adminer-token': 'wrong-wrong-wrong-0000' }, body: '{"changed":[1]}' });
  await get('/api/adminer-webhook?not-a-key-but-a-long-name-0123456789abcdef', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"changed":[1]}' });
  assert.equal((await get(`/api/adminer-webhook?${SECRET}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"changed":[1]}' })).status, 200, 'ключ без имени в адресе');
  const log = await fs.readFile(path.join(dir, 'portfolio', 'adminer-webhook.log'), 'utf8');
  const last = JSON.parse(log.trim().split('\n').filter((l) => l.includes('"status":401') && l.includes('x-adminer-token')).pop());
  assert.ok(last.headers.includes('x-adminer-token'), 'видно, в каком заголовке пришёл ключ');
  assert.deepEqual(last.fields, ['changed']);
  const masked = JSON.parse(log.trim().split('\n').filter((l) => l.includes('"status":401')).pop());
  assert.deepEqual(masked.query, ['***'], 'длинное имя параметра скрыто');
  assert.doesNotMatch(log, new RegExp(`${SECRET}|${CLIENT}|wrong-wrong-wrong|not-a-key-but-a-long-name`), 'значений ключей в журнале нет');
});
