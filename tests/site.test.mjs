/**
 * Собранный сайт (dist/) на тестовых данных adminer: главные страницы открываются, каталог и карточки на месте,
 * проданный объект с плашкой, нет «0 €», robots и sitemap, вебхук пускает только с ключом.
 * Нужна сборка: STAY_TARGET=node npm run build. Запуск: npm test.
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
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
let mock, dir, site, base;

const freePort = () => new Promise((res) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => res(p)); }); });
const get = async (p, init) => { const r = await fetch(base + p, { redirect: 'manual', ...init }); return { status: r.status, text: await r.text() }; };

before(async () => {
  if (!existsSync(ENTRY)) throw new Error('Нет dist/server/entry.mjs — сначала STAY_TARGET=node npm run build');
  mock = await startAdminerMock();
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'stay-site-'));
  const env = {
    ...process.env, STAY_DATA_DIR: dir, STAY_ADMINER_BASE: mock.base, STAY_ADMINER_USER: 'u', STAY_ADMINER_PASSWORD: 'p', STAY_ADMINER_TOKEN: 'k',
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
