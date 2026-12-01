/**
 * Загрузчик adminer на тестовом adminer (tests/fixtures/adminer-mock.mjs), без сети.
 * Запуск: npm test (или node --test tests/).
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { startAdminerMock } from './fixtures/adminer-mock.mjs';

const run = promisify(execFile);
const SCRIPT = path.resolve('scripts/adminer-sync.mjs');
let mock, dir, env;

const read = async (f) => JSON.parse(await fs.readFile(path.join(dir, 'portfolio', f), 'utf8'));
const sync = (...args) => run(process.execPath, [SCRIPT, ...args], { env, timeout: 60_000 });
const byRef = async () => {
  const all = [...(await read('sale.json')), ...(await read('rental.json'))];
  return Object.fromEntries(all.map((c) => [c.objectCode, c]));
};

before(async () => {
  mock = await startAdminerMock();
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'stay-adminer-'));
  env = { ...process.env, STAY_DATA_DIR: dir, STAY_ADMINER_BASE: mock.base, STAY_ADMINER_USER: 'u', STAY_ADMINER_PASSWORD: 'p', STAY_ADMINER_TOKEN: 'k', STAY_WARM_IMAGES: '0', STAY_FX_RATES: '{"USD":1.5}', REVALIDATE_SECRET: '', CRON_SECRET: '' };
  await sync('--full');
});
after(async () => { mock?.server.close(); await fs.rm(dir, { recursive: true, force: true }); });

test('полная загрузка: продажа, аренда, ЖК отдельно, пропуски', async () => {
  const sale = await read('sale.json');
  const rental = await read('rental.json');
  const meta = await read('meta.json');
  assert.deepEqual(sale.map((c) => c.objectCode).sort(), ['P550', 'RS1', 'X102', 'X103', 'X108']);
  assert.deepEqual(rental.map((c) => c.objectCode), ['X106']);
  assert.equal(meta.projects, 1, 'ЖК (P000/DP) — в projects.json, не в каталоге');
  assert.equal(meta.skipped['не опубликован'], 1);
  assert.equal(meta.skipped['нет типа сделки'], 1);
  assert.equal(meta.skipped['не для stay.com.tr'], 1, 'stay_com_tr = N — объекта на сайте нет');
  assert.equal(meta.errors, 0);
});

test('цена, валюта, отметки базы и акции', async () => {
  const c = await byRef();
  assert.equal(c.RS1.price, 100000);
  assert.equal(c.RS1.currency, 'EUR');
  assert.equal(c.X102.currency, 'USD');
  assert.equal(c.X102.price, 100000, 'доллары пересчитаны в евро по курсу');
  assert.equal(c.X102.priceOriginal, 150000, 'исходная цена сохранена');
  assert.equal(c.RS1.priceOriginal, undefined, 'у евро исходной цены нет');
  assert.equal(c.RS1.citizenshipOk, true);
  assert.equal(c.X102.residenceOk, true);
  assert.equal(c.X102.isPrivate, true);
  assert.equal(c.X103.sold, true);
  assert.deepEqual(c.RS1.promo, ['hot']);
  assert.deepEqual(c.X102.promo, ['bestseller']);
  assert.equal(c.X108.price, 0);
});

test('новостройка-проект: все типы, все планировки, цена «от», площадь «от–до»', async () => {
  const p = (await byRef()).P550;
  assert.equal(p.newProject, true, 'тип «Новые проекты» вторым — всё равно новостройка');
  assert.deepEqual(p.propertyTypes, ['Apartment', 'New Project', 'Duplex']);
  assert.deepEqual(p.roomLabels, ['1+1', '2+1', '3+1'], 'планировки по возрастанию');
  assert.equal(p.priceFrom, true);
  assert.equal(p.areaFrom, 55);
  assert.equal(p.areaTo, 175);
  assert.equal(p.price, 145500);
  assert.equal(p.titles.ru, 'Квартира 111');
  assert.equal((await byRef()).RS1.newProject, undefined, 'обычная квартира — не проект');
});

test('фото: миниатюра adminer превращается в крупное /photo/', async () => {
  const c = await byRef();
  assert.equal(c.RS1.imageUrl, 'https://adminer.stayproperty.com/photo/700/a101b.jpg');
});

test('вебхук: очередь перечитывает только нужные объекты', async () => {
  mock.state.price101 = 123456;
  mock.state.extra = [109];
  const q = { items: { 101: { event: 'object.updated' }, 102: { event: 'object.deleted' }, 109: { event: 'object.created' } } };
  await fs.writeFile(path.join(dir, 'portfolio', 'webhook-queue.json'), JSON.stringify(q));
  await sync('--queue');
  const c = await byRef();
  assert.equal(c.RS1.price, 123456, 'изменённая цена');
  assert.equal(c.X102, undefined, 'удалённый объект ушёл');
  assert.ok(c.X109, 'новый объект появился');
  await assert.rejects(fs.stat(path.join(dir, 'portfolio', 'webhook-queue.json')), 'очередь разобрана');
});

test('вебхук: adminer недоступен — события остаются в очереди, каталог не трогается', async () => {
  const before = await read('sale.json');
  mock.state.down = true;
  await fs.writeFile(path.join(dir, 'portfolio', 'webhook-queue.json'), JSON.stringify({ items: { 101: { event: 'object.updated' } } }));
  await assert.rejects(sync('--queue'));
  mock.state.down = false;
  assert.deepEqual(await read('sale.json'), before);
  assert.ok((await read('webhook-queue.json')).items['101'], 'событие вернулось в очередь');
  await sync('--queue');
});

test('вебхук: нечитаемый снимок не перезаписывается пустым', async () => {
  const f = path.join(dir, 'portfolio', 'sale.json');
  const good = await fs.readFile(f, 'utf8');
  await fs.writeFile(f, '{битый');
  await fs.writeFile(path.join(dir, 'portfolio', 'webhook-queue.json'), JSON.stringify({ items: { 101: { event: 'object.updated' } } }));
  await assert.rejects(sync('--queue'));
  assert.equal(await fs.readFile(f, 'utf8'), '{битый');
  await fs.writeFile(f, good);
  await sync('--queue');
});

test('защита: если пришло меньше половины объектов, снимок не заменяется', async () => {
  const before = await read('sale.json');
  const big = before.concat(Array.from({ length: 20 }, (_, i) => ({ ...before[0], id: String(900 + i), adminerId: String(900 + i), objectCode: `Z${i}` })));
  await fs.writeFile(path.join(dir, 'portfolio', 'sale.json'), JSON.stringify(big));
  await assert.rejects(sync('--full'));
  assert.equal((await read('sale.json')).length, big.length);
  await fs.writeFile(path.join(dir, 'portfolio', 'sale.json'), JSON.stringify(before));
});

test('вебхук: stay_com_tr = N убирает объект, refno вместо ID тоже работает', async () => {
  mock.state.hide = [110, 108];
  await fs.writeFile(path.join(dir, 'portfolio', 'webhook-queue.json'), JSON.stringify({ items: { 'ref:X108': { event: 'objects.changed' }, 'ref:NOPE1': { event: 'objects.changed' } } }));
  await sync('--queue');
  assert.equal((await byRef()).X108, undefined, 'снятый с stay.com.tr объект ушёл из каталога');
  assert.equal((await read('meta.json')).webhook.skipped['не для stay.com.tr'], 1);
  mock.state.hide = [110];
  await fs.writeFile(path.join(dir, 'portfolio', 'webhook-queue.json'), JSON.stringify({ items: { 108: { event: 'objects.changed' } } }));
  await sync('--queue');
  assert.ok((await byRef()).X108, 'вернули Y — объект снова на сайте');
});

test('курс: --rates пересчитывает цены из исходной без обращения к adminer', async () => {
  // X102 (доллары) удалили в тесте вебхука — вернём его событием.
  await fs.writeFile(path.join(dir, 'portfolio', 'webhook-queue.json'), JSON.stringify({ items: { 102: { event: 'object.updated' } } }));
  await sync('--queue');
  mock.state.down = true;
  try {
    await run(process.execPath, [SCRIPT, '--rates'], { env: { ...env, STAY_FX_RATES: '{"USD":3}' }, timeout: 60_000 });
    assert.equal((await byRef()).X102.price, 50000, 'новый курс');
    assert.equal((await byRef()).RS1.price, 123456, 'евро не трогаем');
    await run(process.execPath, [SCRIPT, '--rates'], { env, timeout: 60_000 });
    assert.equal((await byRef()).X102.price, 100000);
  } finally { mock.state.down = false; }
});
