/**
 * Курсы к евро для пересчёта цен объектов (сайт везде показывает и считает цену в евро).
 * rates[X] = сколько X за 1 €. Источники: ЕЦБ (USD, GBP, TRY и др.), AED — по фиксированному курсу к доллару
 * (3,6725), RUB — ЦБ РФ (у ЕЦБ рубля нет). Удачные курсы сохраняем в portfolio/fx-rates.json и берём их,
 * если источники недоступны; если нет и их — запасная таблица (в журнал пишется предупреждение).
 * Курс обновляется раз в сутки: если сохранённым курсам меньше 20 часов, берём их и в источники не ходим
 * (вебхук и кнопка «Обновить сейчас» днём считают по тому же курсу, что и ночная загрузка).
 * STAY_FX_RATES='{"USD":1.1}' — курсы вручную (тесты).
 */
import fs from 'node:fs/promises';
import path from 'node:path';

const AED_PER_USD = 3.6725;
/** Запасные курсы (ноябрь 2026, приблизительно) — только если ни источники, ни сохранённый файл недоступны. */
const FALLBACK = { USD: 1.08, GBP: 0.85, TRY: 37.5, AED: 3.97, RUB: 100 };

async function ecb() {
  const xml = await (await fetch('https://www.ecb.europa.eu/stats/eurofxref/eurofxref-daily.xml', { signal: AbortSignal.timeout(10_000) })).text();
  const r = {};
  for (const m of xml.matchAll(/currency='([A-Z]{3})' rate='([\d.]+)'/g)) r[m[1]] = Number(m[2]);
  if (!r.USD) throw new Error('ЕЦБ: нет курса USD');
  r.AED = r.USD * AED_PER_USD;
  return r;
}

async function cbrRub() {
  const xml = await (await fetch('https://www.cbr.ru/scripts/XML_daily.asp', { signal: AbortSignal.timeout(10_000) })).text();
  const m = xml.match(/<CharCode>EUR<\/CharCode>\s*<Nominal>(\d+)<\/Nominal>[\s\S]*?<Value>([\d,]+)<\/Value>/);
  if (!m) throw new Error('ЦБ РФ: нет курса EUR');
  return Number(m[2].replace(',', '.')) / Number(m[1]);
}

const FRESH_MS = 20 * 3600_000;

export async function loadRates(dir, log = console.log) {
  if (process.env.STAY_FX_RATES) return { EUR: 1, ...JSON.parse(process.env.STAY_FX_RATES) };
  const file = path.join(dir, 'fx-rates.json');
  let saved = null;
  try { saved = JSON.parse(await fs.readFile(file, 'utf8')); } catch { /* нет файла */ }
  if (saved?.rates && Date.now() - Date.parse(saved.at) < FRESH_MS) return { ...FALLBACK, ...saved.rates, EUR: 1 };
  let fresh = null;
  try { fresh = await ecb(); } catch (e) { log(`Курсы ЕЦБ недоступны: ${e.message}`); }
  if (fresh) {
    try { fresh.RUB = await cbrRub(); } catch (e) { log(`Курс рубля ЦБ РФ недоступен: ${e.message}`); if (saved?.rates?.RUB) fresh.RUB = saved.rates.RUB; }
    await fs.writeFile(file, JSON.stringify({ at: new Date().toISOString(), rates: fresh })).catch(() => {});
    log(`Курсы обновлены: USD ${fresh.USD}, GBP ${fresh.GBP}, TRY ${fresh.TRY}, AED ${fresh.AED?.toFixed(4)}, RUB ${fresh.RUB ?? '—'} за 1 €`);
    return { ...FALLBACK, ...fresh, EUR: 1 };
  }
  if (saved?.rates) { log(`Беру сохранённые курсы от ${saved.at}`); return { ...FALLBACK, ...saved.rates, EUR: 1 }; }
  log('ВНИМАНИЕ: курсов нет, беру запасную таблицу');
  return { ...FALLBACK, EUR: 1 };
}

/** Цена в евро (целое). null — если валюта неизвестна курсам. */
export function toEur(price, currency, rates) {
  if (price == null) return null;
  const k = !currency || currency === 'EUR' ? 1 : rates[currency];
  return k ? Math.round(price / k) : null;
}
