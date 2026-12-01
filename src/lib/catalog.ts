/**
 * Каталог в терминах ТЗ: объекты с гео-слагами, типом и фичами, категории
 * (гео × сделка × тип × фича), счётчики и статистика для посадочных и метатегов.
 * Данные — из API (api.ts), здесь только раскладка по структуре сайта.
 */
import type { Lang } from '../i18n/config';
import { rawListings, rawUnits, citizenshipIds, getProjects, getComplex, fixImage, type Project, type RawListing } from './api';
import { resolveGeo, countryBySlug, cityBySlug, districtBySlug, slugify, CITIES, COUNTRIES, NEIGHBOURS } from './geo';
import { getMarks, PROMO_LABELS, type Label, type Marks } from './objectsConfig';
import { getHomeConfig } from './homeConfig';
import { featuresOf, featureDef, featureAllowed, FEATURES, TYPES, DEALS, type Deal, type FeatureSlug, type TypeSlug } from './segments';
import type { ProjInfo } from './newProject';

export interface Item {
  id: string;
  deal: Deal;
  country: string;
  city: string;
  district: string | null;
  type: TypeSlug;
  rawType: string | null;
  rooms: string | null;
  bedrooms: number | null;
  price: number | null;
  /** Цена в валюте объекта, если она не евро (price — уже в евро по курсу на день загрузки). */
  priceOrig?: { value: number; currency: string };
  area: number | null;
  sea: number | null;
  floor: number | null;
  ref: string | null;
  isPrivate: boolean;
  image: string | null;
  titleRu: string;
  /** Слаг ЖК, если объект в комплексе. */
  complex: string | null;
  /** Корпус (блок) квартиры проекта — из названия лота («…, Блок C, …»), латиницей: A, B, C… */
  block?: string | null;
  features: FeatureSlug[];
  /** Квартира из проектов Stay (Битрикс) — описаний и переводов нет. */
  unit: boolean;
  citizenship: boolean;
  /** Ярлык из админки («Продано», «Срочно»…). */
  label?: Label | null;
  /** Закреплён в админке — первым в выдаче. */
  pinned?: boolean;
  /** Наш объект (объект компании, отметка в админке): фиолетовое выделение; в общем списке продажи — только через фильтр. */
  own?: boolean;
  /** Ручные отметки админки: бейджи «Гражданство» и «ВНЖ» на фото. */
  citMark?: boolean;
  resMark?: boolean;
  /** Отметки из базы adminer (stay_object, citizenship, residence_permit) — складываются с ручными отметками админки. */
  dbOwn?: boolean;
  dbCit?: boolean;
  dbRes?: boolean;
  /** Продан по базе (relevance = sold). */
  dbSold?: boolean;
  /** Новостройка-проект adminer: несколько планировок, цена «от», площадь «от–до» — показываем проектом (как на stayproperty.com). */
  proj?: ProjInfo;
}

const TYPE_MAP: Record<string, TypeSlug> = {
  'Finished Apartment': 'apartments', 'New Project': 'apartments', 'New Projects': 'apartments', 'Apartment (AE)': 'apartments',
  'Apartments (inv)': 'apartments', 'Hotel Apartments': 'apartments', 'Resale Property': 'apartments', 'Rent': 'apartments',
  'StayProperty Project': 'apartments', 'Duplex': 'duplexes', 'Penthouse': 'penthouses', 'Villa': 'villas', 'Villa (AE)': 'villas',
  'Townhouse (AE)': 'townhouses', 'Townhouse (inv)': 'townhouses', 'Land': 'land', 'Commercial': 'commercial',
};

/** Тип по названию справочника, если его нет в TYPE_MAP (у adminer подписи могут отличаться от Portfolio). */
function typeByName(s: unknown): TypeSlug {
  const t = String(s ?? '').toLowerCase();
  return /villa|вилл/.test(t) ? 'villas' : /duplex|дуплекс/.test(t) ? 'duplexes' : /penthouse|пентхаус/.test(t) ? 'penthouses' : /townhouse|таунхаус/.test(t) ? 'townhouses' : /land|земл|участ/.test(t) ? 'land' : /commerc|коммерч|office|shop/.test(t) ? 'commercial' : 'apartments';
}

function bedrooms(r: string | null): number | null {
  if (!r) return null;
  const n = Number(String(r).split('+')[0]);
  return Number.isFinite(n) ? n : null;
}

/** «…, Блок С, …» → «C»: кириллические буквы-двойники переводим в латиницу, чтобы «Блок А» и «Блок A» были одним корпусом. */
const LOOK: Record<string, string> = { А: 'A', В: 'B', С: 'C', Е: 'E', Н: 'H', К: 'K', М: 'M', О: 'O', Р: 'P', Т: 'T', Х: 'X' };
export function blockOf(title: string): string | null {
  const m = title.match(/Блок\s*([A-Za-zА-Яа-я0-9]{1,4})/i);
  return m ? m[1].toUpperCase().replace(/[А-Я]/g, (c) => LOOK[c] ?? c) : null;
}
const numOrNull = (v: unknown) => (v == null || v === '' ? null : Number.isFinite(Number(v)) ? Number(v) : null);

function toItem(x: RawListing, deal: Deal, unit = false, citizenship = false, fallback?: { city: string; district: string | null }): Item | null {
  const geo = resolveGeo(x.city, x.area) ?? fallback ?? null;
  if (!geo) return null;
  const city = cityBySlug(geo.city)!;
  // Квартиры проектов: тип по полю базы; проекты вилл (VILLA_PROJECTS, отметка Anuar) — все лоты виллы.
  const villaProject = unit && !!x.projectCode && VILLA_SLUGS.has(slugify(String(x.projectCode)));
  // Новостройка adminer: «Новые проекты» может стоять любым из типов; вид недвижимости — остальные типы (квартиры, дуплексы…).
  const typesRaw: string[] = Array.isArray(x.propertyTypes) ? x.propertyTypes : x.propertyType ? [x.propertyType] : [];
  const newProject = !unit && (!!x.newProject || typesRaw.some((t) => /new\s*project/i.test(t)));
  const kinds = [...new Set(typesRaw.filter((t) => !/new\s*project|stayproperty/i.test(t)).map((t) => TYPE_MAP[t] ?? typeByName(t)))];
  const type: TypeSlug = unit ? (villaProject || /вилл/i.test(x.objectType || '') ? 'villas' : /дуплекс/i.test(x.objectType || '') ? 'duplexes' : /пентхаус/i.test(x.objectType || '') ? 'penthouses' : 'apartments') : newProject && kinds.length ? kinds[0] : TYPE_MAP[x.propertyType] ?? typeByName(x.propertyType);
  const rooms = x.roomLabel ?? null;
  const roomsAll: string[] = Array.isArray(x.roomLabels) && x.roomLabels.length ? x.roomLabels.map(String) : rooms ? [rooms] : [];
  // Проектом показываем, если у новостройки несколько планировок, диапазон площади или цена «от»; одиночная квартира в новостройке остаётся квартирой.
  const areaFrom = numOrNull(x.areaFrom), areaTo = numOrNull(x.areaTo);
  const asProject = newProject && (roomsAll.length > 1 || !!areaFrom || !!areaTo || !!x.priceFrom);
  const it: Item = {
    id: unit ? `u${x.id}` : String(x.id),
    deal,
    country: city.country,
    city: geo.city,
    district: geo.district,
    type,
    rawType: x.propertyType ?? null,
    rooms,
    bedrooms: bedrooms(rooms),
    // Цены выше 100 млн € — ошибка ввода в Portfolio: показываем «Цена по запросу».
    price: (() => { const p = numOrNull(x.price); return p && p < 100_000_000 ? p : null; })(),
    ...(numOrNull(x.priceOriginal) && x.currency && x.currency !== 'EUR' ? { priceOrig: { value: numOrNull(x.priceOriginal)!, currency: String(x.currency) } } : {}),
    area: numOrNull(x.totalArea) ?? (asProject ? areaFrom : null),
    sea: numOrNull(x.distanceToSea),
    // Этаж 0 — цокольный (в базе квартир проектов так записан нижний этаж).
    floor: x.floor != null && x.floor !== '' && Number.isFinite(Number(x.floor)) ? Math.round(Number(x.floor)) : null,
    ref: x.objectCode ?? null,
    isPrivate: !!x.isPrivate,
    // Продан по базе (relevance = sold) — ярлык «Продано»; ручной ярлык админки ставится поверх.
    label: x.sold ? 'sold' : (PROMO_LABELS.find((l) => Array.isArray(x.promo) && x.promo.includes(l)) ?? null),
    image: fixImage(x.imageUrl),
    titleRu: String(x.title || '').trim(),
    complex: x.projectCode ? String(x.projectCode) : null,
    block: unit ? blockOf(String(x.title || '')) : null,
    features: [],
    unit,
    citizenship,
    ...(x.stayObject ? { dbOwn: true } : {}),
    ...(x.citizenshipOk ? { dbCit: true } : {}),
    ...(x.residenceOk ? { dbRes: true } : {}),
    ...(x.sold ? { dbSold: true } : {}),
    ...(asProject ? { proj: { rooms: roomsAll, areaFrom: areaFrom ?? numOrNull(x.totalArea), areaTo, kinds: kinds.length ? kinds : [type], titles: x.titles && typeof x.titles === 'object' ? x.titles : {} } } : {}),
  };
  it.features = featuresOf({ deal, country: it.country, type, rawType: it.rawType, title: it.titleRu, price: it.price, sea: it.sea, bedrooms: it.bedrooms, unit, citizenship, newProject });
  return it;
}

let memo: { at: number; items: Item[]; units: Item[] } | null = null;
/** Забыть список объектов в памяти (вызывает /api/revalidate после загрузки, иначе новое видно только через 5 минут). */
let memoGen = 0;
export function resetCatalog() { memo = null; cxMemo = null; ownMemo = null; memoGen++; }

/** Отметки админки поверх базы: скрытые убираем, ярлык и закрепление проставляем. */
const marked = new WeakMap<Item[], { marks: Marks; priveKey: string; all: Item[]; shown: Item[]; visible: Item[] }>();
/** PRIVE-ЖК из админки (null — как в базе). Ключ — для пересчёта кэшей при изменении списка. */
async function priveCodes(): Promise<{ set: Set<string> | null; key: string }> {
  const codes = (await getHomeConfig().catch(() => null))?.prive?.codes ?? null;
  return { set: codes ? new Set(codes) : null, key: codes ? codes.join(',') : '' };
}

async function withMarks(list: Item[]) {
  const [marks, pc] = await Promise.all([getMarks(), priveCodes()]);
  const hit = marked.get(list);
  if (hit && hit.marks === marks && hit.priveKey === pc.key) return hit;
  const all = list.map((x) => {
    const m = marks[x.id];
    // PRIVE: квартиры проектов PRIVE (флаг базы) + любой объект с отметкой «PRIVE» в админке (решение Anuar 25.11.2026).
    // «Гражданство» и «ВНЖ» — только ручные отметки (по цене не подходит): из фич убираем расчётные, ставим по отметкам.
    // С adminer отметки приходят и из базы: показываем, если стоит хоть одна (база или админка).
    const cit = !!(m?.cit || x.dbCit), res = !!(m?.res || x.dbRes);
    const features = x.features.filter((f) => f !== 'citizenship' && f !== 'residence-permit');
    if (cit && x.deal === 'sale') features.push('citizenship');
    if (res && x.deal === 'sale') features.push('residence-permit');
    // «Объекты Stay»: все квартиры наших проектов (STAY PROJECTS) + объекты с отметкой «Наш объект» в админке.
    const ourUnit = !!(x.unit && x.complex && OUR_SLUGS.has(slugify(x.complex))) || !!x.dbOwn;
    // Квартира ЖК: PRIVE по списку PRIVE-ЖК из админки (если задан), иначе по флагу базы.
    const basePrive = x.unit && pc.set ? !!x.complex && pc.set.has(x.complex) : x.isPrivate;
    const base = { ...x, features, isPrivate: basePrive || !!m?.prive, citMark: cit, resMark: res, own: ourUnit };
    return m ? { ...base, label: m.label ?? base.label ?? null, pinned: !!m.pinned, own: ourUnit || !!m.own } : base;
  });
  const shown = all.filter((x) => !marks[x.id]?.hidden);
  // Проданные по базе в каталог не идут (в adminer их почти половина), но страница по старой ссылке открывается с плашкой «Продано».
  const v = { marks, priveKey: pc.key, all, shown, visible: SOLD_IN_CATALOG ? shown : shown.filter((x) => !x.dbSold) };
  marked.set(list, v);
  return v;
}

/** Показывать ли проданные по базе объекты в каталоге (false — только по прямой ссылке). */
const SOLD_IN_CATALOG = false;

/** Все объекты каталога (продажа + аренда из Portfolio), без скрытых в админке. */
export async function getItems(): Promise<Item[]> {
  return (await withMarks((await load()).items)).visible;
}

/** Объекты вместе с проданными по базе (для sitemap: страницы проданных остаются в поиске). */
export async function getItemsWithSold(): Promise<Item[]> {
  return (await withMarks((await load()).items)).shown;
}

/** Квартиры в проектах Stay (для режима PRIVE, «Гражданство ТР» и страниц ЖК), без скрытых. */
export async function getUnits(): Promise<Item[]> {
  return (await withMarks((await load()).units)).visible;
}

/** Для админки: все объекты вместе со скрытыми. */
export async function getAllForAdmin(): Promise<Item[]> {
  const m = await load();
  return [...(await withMarks(m.items)).all, ...(await withMarks(m.units)).all];
}

/** Объект скрыт в админке — его страница отдаёт 410. */
export async function isHidden(id: string): Promise<boolean> {
  return !!(await getMarks())[id]?.hidden;
}

async function load() {
  if (memo && Date.now() - memo.at < 5 * 60_000) return memo;
  const gen = memoGen;
  const [sale, rent, units, cit] = await Promise.all([
    rawListings('sale'),
    rawListings('rental'),
    rawUnits().catch(() => []),
    citizenshipIds().catch(() => new Set<string>()),
  ]);
  const items = [
    // В выдаче продажи Portfolio есть объекты аренды (propertyType «Rent») — показываем их в аренде.
    ...sale.map((x) => toItem(x, x.propertyType === 'Rent' ? 'rent' : 'sale')),
    ...rent.map((x) => toItem(x, 'rent')),
  ].filter(Boolean) as Item[];
  // У части квартир в базе не указан город (например, 79 из 86 в Exodus Panorama Istanbul) — берём город и район их ЖК.
  const cxGeo = new Map((await getComplexes().catch(() => [] as Complex[])).map((c) => [slugify(c.code), { city: c.city, district: c.district }]));
  const u = units.map((x) => toItem(x, 'sale', true, cit.has(`u${x.id}`), x.projectCode ? cxGeo.get(slugify(String(x.projectCode))) : undefined)).filter(Boolean) as Item[];
  const fresh = { at: Date.now(), items, units: u };
  // Сброс пришёл, пока собирали список: этот список мог собраться из старых данных — отдаём, но не запоминаем.
  if (gen === memoGen) memo = fresh;
  return fresh;
}

/* ---------- Категории ---------- */

export interface Cat {
  country: string;
  city?: string;
  district?: string;
  deal?: Deal;
  type?: TypeSlug;
  feature?: FeatureSlug;
}

export function matchCat(x: Item, c: Cat): boolean {
  if (c.country && x.country !== c.country) return false;
  if (c.city && x.city !== c.city) return false;
  if (c.district && x.district !== c.district) return false;
  if (c.deal && x.deal !== c.deal) return false;
  if (c.type && x.type !== c.type) return false;
  if (c.feature && !x.features.includes(c.feature)) return false;
  return true;
}

export async function itemsOf(c: Cat): Promise<Item[]> {
  return (await getItems()).filter((x) => matchCat(x, c));
}

export interface Stats {
  n: number;
  minPrice: number | null;
  maxPrice: number | null;
  avgPerM2: number | null;
  minArea: number | null;
  maxArea: number | null;
  nearSeaShare: number;
}

export function stats(list: Item[]): Stats {
  const prices = list.map((x) => x.price).filter((p): p is number => !!p);
  const areas = list.map((x) => x.area).filter((p): p is number => !!p);
  const perM2 = list.filter((x) => x.price && x.area && x.area > 15).map((x) => x.price! / x.area!);
  return {
    n: list.length,
    minPrice: prices.length ? Math.min(...prices) : null,
    maxPrice: prices.length ? Math.max(...prices) : null,
    avgPerM2: perM2.length ? Math.round(perM2.reduce((a, b) => a + b, 0) / perM2.length) : null,
    minArea: areas.length ? Math.min(...areas) : null,
    maxArea: areas.length ? Math.max(...areas) : null,
    nearSeaShare: list.length ? list.filter((x) => x.sea && x.sea <= 500).length / list.length : 0,
  };
}

/** Порог индексации (ТЗ 5.2). */
export const INDEX_MIN = 3;

/* ---------- Адреса ---------- */

export function catPath(c: Partial<Cat> & { country: string }, extra?: { complexes?: boolean; page?: number }): string {
  // Новостройки есть только в продаже: …/sale/complexes/ при любой сделке в cat.
  const parts = [c.country, c.city, c.city && c.district, extra?.complexes ? 'sale' : c.deal];
  if (extra?.complexes) parts.push('complexes');
  else parts.push(c.deal && c.type, c.deal && c.type && c.feature);
  if (extra?.page && extra.page > 1) parts.push(`page-${extra.page}`);
  return parts.filter(Boolean).join('/') + '/';
}

export const catUrl = (lang: Lang, c: Partial<Cat> & { country: string }, extra?: { complexes?: boolean; page?: number }) => `/${lang}/${catPath(c, extra)}`;

/** Карточка объекта: …/{district}/{deal}/id{ID} — без слеша на конце (ТЗ 2.3, 3.3). */
export function itemPath(x: Pick<Item, 'id' | 'country' | 'city' | 'district' | 'deal'>): string {
  return [x.country, x.city, x.district, x.deal, `id${x.id}`].filter(Boolean).join('/');
}
export const itemUrl = (lang: Lang, x: Pick<Item, 'id' | 'country' | 'city' | 'district' | 'deal'>) => `/${lang}/${itemPath(x)}`;

export async function findItem(id: string): Promise<Item | null> {
  const all = id.startsWith('u') ? await getUnits() : (await withMarks((await load()).items)).shown;
  return all.find((x) => x.id === id) ?? null;
}

/* ---------- Комплексы (ЖК) ---------- */

export interface Complex {
  slug: string;
  code: string;
  title: string;
  country: string;
  city: string;
  district: string | null;
  priceFrom: number | null;
  priceTo: number | null;
  image: string | null;
  isPrivate: boolean;
  action: string | null;
  lat: number | null;
  lng: number | null;
  rooms: string[];
  project: Project;
  /** Новостройка-проект adminer в списке «Новостройки»: карточка ведёт на страницу объекта. */
  item?: Item;
}

let cxMemo: { at: number; key: string; list: Complex[] } | null = null;

export async function getComplexes(): Promise<Complex[]> {
  const pc = await priveCodes();
  if (cxMemo && cxMemo.key === pc.key && Date.now() - cxMemo.at < 5 * 60_000) return cxMemo.list;
  const projects = await getProjects();
  const used = new Set<string>();
  const list: Complex[] = [];
  for (const p of projects) {
    const raw = (p as any).rawCity ?? p.city;
    const geo = resolveGeo(raw === 'Аланья' ? 'Алания' : raw, (p as any).rawArea ?? p.area);
    if (!geo) continue;
    let slug = slugify(p.title) || slugify(p.code);
    if (used.has(slug)) slug = slugify(p.code);
    used.add(slug);
    const prices = p.units.map((u) => u.priceFrom).filter((x): x is number => !!x);
    list.push({
      slug,
      code: p.code,
      title: p.title.trim(),
      country: cityBySlug(geo.city)!.country,
      city: geo.city,
      district: geo.district,
      priceFrom: prices.length ? Math.min(...prices) : p.priceFrom,
      priceTo: prices.length > 1 ? Math.max(...prices) : null,
      image: p.image,
      isPrivate: pc.set ? pc.set.has(p.code) : p.isPrivate,
      action: p.action,
      lat: p.lat,
      lng: p.lng,
      rooms: p.rooms,
      project: p,
    });
  }
  cxMemo = { at: Date.now(), key: pc.key, list };
  return list;
}

/**
 * Наши проекты (STAY PROJECTS) — только они показываются в списках комплексов (…/sale/complexes/).
 * Список от руководства (папки P000-001…P000-024, VL001). Сверяем по названию (slugify), чтобы проект,
 * которого пока нет в базе (Euro Residence, Euro City, Balkan Residence), появился сам, когда его заведут.
 * Страницы отдельных ЖК не трогаем — они открываются по прямой ссылке как раньше.
 */
const OUR_PROJECTS = [
  'Exodus Premium Town', // P000-001 Kargıcak
  'Exodus Riverside Residence', // P000-002 Demirtaş
  'Exodus Twins Residence', // P000-003
  'Exodus Dreams Residence', // P000-004 Payallar
  'Exodus Panorama Residence Istanbul', // P000-005
  'Exodus Aqua Deluxe Konakli', // P000-006
  'Blue Sunlight', // P000-007 Mahmutlar
  'Prime Garden Residence', // P000-008
  'Prime Botanic Residence', // P000-009 Mahmutlar
  'Blue Dream Residence', // P000-010 Gazipaşa
  'Prime Loft Residence', // P000-014 Mahmutlar
  'Faralya Residence', // P000-015 Payallar
  'Prime Stone Residence', // P000-018 Gazipaşa
  'Blue Sunlight 2 Residence', // P000-020 Mahmutlar
  'Euro Residence', // P000-021 Avsallar
  'Euro City', // P000-022 Avsallar
  'Mostar Residence', // P000-023 Avsallar
  'Balkan Residence', // P000-024 Mahmutlar
  'Villa Rabbit Hill', // VL001 Bektaş
];
const OUR_SLUGS = new Set(OUR_PROJECTS.map(slugify));
/** Проекты вилл (Anuar 25.11.2026): их лоты — виллы, на карточке проекта метка «Виллы». */
const VILLA_PROJECTS = ['Riva Port Villas Side', 'Villa Rabbit Hill'];
const VILLA_SLUGS = new Set(VILLA_PROJECTS.map(slugify));
export const isVillaComplex = (c: Pick<Complex, 'title' | 'code'>) => VILLA_SLUGS.has(slugify(c.title)) || VILLA_SLUGS.has(slugify(c.code));
export const isOurComplex = (c: Pick<Complex, 'title' | 'code'>) => OUR_SLUGS.has(slugify(c.title)) || OUR_SLUGS.has(slugify(c.code));
/** Комплексы для списков «Новостройки / STAY PROJECTS»: только наши проекты. */
export async function getOurComplexes(): Promise<Complex[]> {
  return (await getComplexes()).filter(isOurComplex);
}
/** Старые адреса ЖК после исправления названия → новый адрес (301). */
/** Пагинация списков ЖК (Anuar 26.11.2026): на первой странице широкая карточка + 24 плитки, на остальных — 24 плитки. */
export const COMPLEXES_FIRST = 25;
export const COMPLEXES_PER = 24;
export const complexPageCount = (n: number) => (n <= COMPLEXES_FIRST ? 1 : 1 + Math.ceil((n - COMPLEXES_FIRST) / COMPLEXES_PER));
export const complexPageSlice = <T,>(all: T[], page: number) =>
  page <= 1 ? all.slice(0, COMPLEXES_FIRST) : all.slice(COMPLEXES_FIRST + (page - 2) * COMPLEXES_PER, COMPLEXES_FIRST + (page - 1) * COMPLEXES_PER);

export const COMPLEX_SLUG_ALIASES: Record<string, string> = { 'azura-world-agency': 'azura-world-residence' };
/** ЖК для общих списков («Новостройки», цифры городов): PRIVE-ЖК только в разделе PRIVE, наши проекты — всегда (Anuar 26.11.2026). */
export const isPublicComplex = (c: Pick<Complex, 'title' | 'code' | 'isPrivate'>) => !c.isPrivate || isOurComplex(c);

/**
 * Единый список «Проекты STAY» для шапки (бургер), подвала, блока и слайдера на главной (Anuar 26.11.2026):
 * только наши проекты; порядок — из админки «Главная», новые наши — в конце (от дешёвых); скрытые в админке не показываем.
 */
export async function stayProjectsList(): Promise<Complex[]> {
  const [ours, home] = await Promise.all([getOurComplexes(), getHomeConfig()]);
  const hidden = new Set(home.projectsHidden ?? []);
  const order = new Map((home.projects ?? []).map((c, i) => [c, i]));
  return ours
    .filter((c) => !hidden.has(c.code))
    .sort((a, b) => (order.get(a.code) ?? 999) - (order.get(b.code) ?? 999) || (a.priceFrom ?? Infinity) - (b.priceFrom ?? Infinity));
}

/** Наши проекты: название, слаг и срок сдачи из карточки ЖК («III кв. 2027 г.» → год 2027) — для карточек квартир и фильтра «Срок сдачи». */
export interface OwnInfo { title: string; slug: string; ready: string | null; year: number | null }
let ownMemo: { at: number; map: Map<string, OwnInfo> } | null = null;
export async function ownInfo(): Promise<Map<string, OwnInfo>> {
  if (ownMemo && Date.now() - ownMemo.at < 30 * 60_000) return ownMemo.map;
  const ours = await getOurComplexes();
  const pairs = await Promise.all(ours.map(async (c) => {
    const d = await getComplex(c.project.slug).catch(() => null);
    const v = d?.facts.find((x) => x.label === 'build-end')?.value?.trim() || null;
    const y = Number(v?.match(/20\d\d/)?.[0]);
    return [c.code, { title: c.title, slug: c.slug, ready: v, year: y || null }] as const;
  }));
  ownMemo = { at: Date.now(), map: new Map(pairs) };
  return ownMemo.map;
}
/** Год сдачи по коду ЖК (фильтр «Срок сдачи»). */
export async function readyYears(): Promise<Map<string, number | null>> {
  return new Map([...(await ownInfo())].map(([k, v]) => [k, v.year]));
}

export function complexPath(c: Pick<Complex, 'country' | 'city' | 'district' | 'slug'>) {
  return [c.country, c.city, c.district, 'sale', 'complexes', c.slug].filter(Boolean).join('/');
}
export const complexUrl = (lang: Lang, c: Pick<Complex, 'country' | 'city' | 'district' | 'slug'> & { item?: Item }) => (c.item ? itemUrl(lang, c.item) : `/${lang}/${complexPath(c)}`);

/**
 * Новостройки-проекты adminer для списка «Новостройки» в виде карточек ЖК (решение Anuar 01.12.2026: показывать проектами, как на stayproperty.com).
 * Без проданных, PRIVE (они только в разделе PRIVE) и наших (наши — в STAY PROJECTS и через фильтр).
 */
export async function adminerProjects(): Promise<Complex[]> {
  return (await getItems())
    .filter((x) => x.proj && x.deal === 'sale' && x.label !== 'sold' && !x.isPrivate && !x.own)
    .map((x) => ({
      slug: `id${x.id}`, code: x.ref ?? x.id, title: x.titleRu, country: x.country, city: x.city, district: x.district,
      priceFrom: x.price, priceTo: null, image: x.image, isPrivate: false, action: null, lat: null, lng: null,
      rooms: x.proj!.rooms, project: null as unknown as Project, item: x,
    }));
}

/**
 * Список «Новостройки»: новостройки-проекты adminer по цене. Пока их нет (сайт ещё на Portfolio, превью Vercel
 * или новая версия выложена, а полной загрузки adminer после неё ещё не было) — прежний список ЖК, чтобы раздел не пустел.
 */
export async function newBuildList(): Promise<Complex[]> {
  const pr = await adminerProjects();
  if (pr.length) return pr.sort((a, b) => (a.priceFrom ?? Infinity) - (b.priceFrom ?? Infinity));
  return (await getComplexes()).filter(isPublicComplex)
    .sort((a, b) => Number(isOurComplex(b)) - Number(isOurComplex(a)) || (a.priceFrom ?? Infinity) - (b.priceFrom ?? Infinity));
}

export async function complexByCode(code: string): Promise<Complex | null> {
  const s = String(code).replace(/_/g, '-').replace(/-+$/, '').toLowerCase();
  return (await getComplexes()).find((c) => c.code === code || slugify(c.code) === s || c.slug === s) ?? null;
}

export function matchComplex(x: Complex, c: Cat) {
  return x.country === c.country && (!c.city || x.city === c.city) && (!c.district || x.district === c.district);
}

/* ---------- Разбор адреса ---------- */

export type Route =
  | { kind: 'hub'; cat: Cat }
  | { kind: 'listing'; cat: Cat & { deal: Deal }; page: number }
  | { kind: 'complexes'; cat: Cat; page: number }
  | { kind: 'complex'; cat: Cat; slug: string }
  | { kind: 'picker'; cat: Cat; slug: string }
  | { kind: 'item'; cat: Cat & { deal: Deal }; id: string };

/** Разбирает путь после языка. null — такой страницы нет (404). */
export async function parseRoute(segs: string[]): Promise<Route | null> {
  await getItems(); // регистрирует районы из данных
  await getComplexes();
  const s = [...segs];
  let page = 1;
  const last = s[s.length - 1];
  const pm = last?.match(/^page-(\d+)$/);
  if (pm) {
    page = Number(pm[1]);
    if (page < 1) return null;
    s.pop();
  }
  // /{lang}/sale/… и /{lang}/rent/… — все страны (Stay Property), страна не указана.
  const world = s[0] === 'sale' || s[0] === 'rent';
  const country = world ? null : countryBySlug(s.shift() ?? '');
  if (!world && !country) return null;
  const cat: Cat = { country: country?.slug ?? '' };
  if (country && s[0] && cityBySlug(s[0])?.country === country.slug) {
    cat.city = s.shift()!;
    if (s[0] && s[0] !== 'sale' && s[0] !== 'rent') {
      if (!districtBySlug(cat.city, s[0])) return null;
      cat.district = s.shift()!;
    }
  }
  if (!s.length) return pm ? null : { kind: 'hub', cat };
  const deal = s.shift();
  if (deal !== 'sale' && deal !== 'rent') return null;
  cat.deal = deal;
  if (!s.length) return { kind: 'listing', cat: cat as Cat & { deal: Deal }, page };
  const seg = s.shift()!;
  if (seg === 'complexes') {
    if (deal !== 'sale' || world) return null;
    delete cat.deal;
    if (!s.length) return { kind: 'complexes', cat, page };
    if (!pm && s.length === 2 && s[1] === 'picker') return { kind: 'picker', cat, slug: s[0] };
    if (pm || s.length > 1) return null;
    return { kind: 'complex', cat, slug: s[0] };
  }
  const idm = seg.match(/^id(u?\d+)$/);
  if (idm) {
    if (pm || s.length || world) return null;
    return { kind: 'item', cat: cat as Cat & { deal: Deal }, id: idm[1] };
  }
  if (!(TYPES as string[]).includes(seg)) return null;
  cat.type = seg as TypeSlug;
  if (s.length) {
    const f = featureDef(s.shift()!);
    if (!f || s.length || !featureAllowed(f, deal, cat.type, cat.country)) return null;
    cat.feature = f.slug;
  }
  return { kind: 'listing', cat: cat as Cat & { deal: Deal }, page };
}

/** Города страны и районы города, где есть объекты (для карточек дочерних гео). */
export async function childGeo(c: Cat) {
  const all = await getItems();
  const counts = new Map<string, number>();
  for (const x of all) {
    // Все страны: дочерние — страны.
    if (!c.country) { counts.set(x.country, (counts.get(x.country) ?? 0) + 1); continue; }
    if (x.country !== c.country) continue;
    if (!c.city) counts.set(x.city, (counts.get(x.city) ?? 0) + 1);
    else if (x.city === c.city && x.district) counts.set(x.district, (counts.get(x.district) ?? 0) + 1);
  }
  return [...counts.entries()].sort((a, b) => b[1] - a[1]).map(([slug, n]) => {
    const sample = all.find((x) => (!c.country ? x.country === slug : c.city ? x.city === c.city && x.district === slug : x.city === slug) && x.image);
    return { slug, n, image: sample?.image ?? null };
  });
}

export { CITIES };

/* ---------- Фильтр поверх посадочной (GET-параметры, ТЗ 8.1) ---------- */

export type SortKey = 'new' | 'price-asc' | 'price-desc' | 'area-desc' | 'sea-asc';
export const SORTS: SortKey[] = ['new', 'price-asc', 'price-desc', 'area-desc', 'sea-asc'];
/** Параметры, которые считаются фильтром (страница с ними — noindex + canonical на чистый URL). */
export const FILTER_PARAMS = ['price_from', 'price_to', 'rooms', 'sea_from', 'sea_to', 'area_from', 'area_to', 'floor_from', 'floor_to', 'sort', 'prive', 'citizenship', 'own', 'ref', 'f', 'view', 'project', 'block', 'ready_from', 'ready_to'];

export interface Filters {
  priceFrom?: number;
  priceTo?: number;
  rooms: string[];
  seaFrom?: number;
  seaTo?: number;
  /** Площадь, м² (фильтр страницы PRIVE). */
  areaFrom?: number;
  areaTo?: number;
  floorFrom?: number;
  floorTo?: number;
  sort: SortKey;
  prive: boolean;
  citizenship: boolean;
  /** «Объекты Stay»: только наши объекты. */
  own?: boolean;
  ref?: string;
  /** «Проект» (только STAY PROJECTS, как у образца): коды ЖК, ?project=…, можно несколько. */
  projects: string[];
  /** «Корпус» (при одном выбранном проекте): ?block=C. */
  blocks: string[];
  /** «Срок сдачи» диапазоном, как у образца («с 2027 г — по 2027 г»): год сдачи ЖК, ?ready_from=2026&ready_to=2027. */
  readyFrom?: number;
  readyTo?: number;
  /** Дополнительные фичи (?f=…, можно несколько — «Все фильтры»), объект должен подходить под все. */
  extras: FeatureSlug[];
}

export function parseFilters(sp: URLSearchParams): Filters {
  const n = (k: string) => {
    const v = Number((sp.get(k) || '').replace(/[\s.,]/g, ''));
    return Number.isFinite(v) && v > 0 ? v : undefined;
  };
  const sort = sp.get('sort') as SortKey;
  return {
    priceFrom: n('price_from'),
    priceTo: n('price_to'),
    rooms: sp.getAll('rooms').flatMap((r) => r.split(',')).filter(Boolean),
    seaFrom: n('sea_from'),
    seaTo: n('sea_to'),
    areaFrom: n('area_from'),
    areaTo: n('area_to'),
    floorFrom: n('floor_from'),
    floorTo: n('floor_to'),
    sort: SORTS.includes(sort) ? sort : 'new',
    prive: sp.get('prive') === '1',
    citizenship: sp.get('citizenship') === '1',
    own: sp.get('own') === '1',
    ref: sp.get('ref')?.trim() || undefined,
    projects: [...new Set(sp.getAll('project').flatMap((v) => v.split(',')).map((v) => v.trim()).filter(Boolean))],
    blocks: [...new Set(sp.getAll('block').flatMap((v) => v.split(',')).map((v) => v.trim().toUpperCase()).filter(Boolean))],
    readyFrom: n('ready_from'),
    readyTo: n('ready_to'),
    extras: [...new Set(sp.getAll('f').flatMap((v) => v.split(',')).map((v) => featureDef(v)?.slug).filter((v): v is FeatureSlug => !!v))],
  };
}

export const hasFilters = (sp: URLSearchParams) => FILTER_PARAMS.some((k) => sp.has(k));

function roomsBucket(r: string | null): string | null {
  if (!r) return null;
  if (r === '1+0') return 'studio';
  const n = Number(r.split('+')[0]);
  if (!Number.isFinite(n)) return null;
  return n >= 4 ? '4+' : `${n}+1`;
}

/** Включён ли хоть один фильтр (сортировка не в счёт). */
const usesFilter = (f: Filters) => !!(f.priceFrom || f.priceTo || f.rooms.length || f.seaFrom || f.seaTo || f.areaFrom || f.areaTo || f.floorFrom || f.floorTo || f.prive || f.citizenship || f.own || f.ref || f.projects.length || f.blocks.length || f.readyFrom || f.readyTo || f.extras.length);

/** Список категории с учётом GET-фильтров и сортировки. */
export async function filtered(cat: Cat, f: Filters): Promise<Item[]> {
  let base: Item[];
  const geo = { ...cat, feature: undefined };
  // «Лоты PRIVE» (тоггл): только PRIVE — квартиры проектов PRIVE и отмеченные в админке. Без тоггла PRIVE-лоты в выдаче не показываем.
  if (f.prive) base = [...(await getItems()), ...(await getUnits())].filter((x) => x.isPrivate && matchCat(x, geo) && (!cat.feature || x.features.includes(cat.feature)));
  else base = (await itemsOf(cat)).filter((x) => !x.isPrivate);
  // Новостройки (…/new/ или ?f=new): кроме объектов Portfolio — квартиры, дуплексы и виллы всех ЖК (кроме PRIVE).
  if (!f.prive && (cat.feature === 'new' || f.extras.includes('new'))) base = [...base, ...(await getUnits()).filter((x) => !x.isPrivate && matchCat(x, geo))];
  // «Гражданство ТР» (тоггл) и посадочные «под гражданство» / «под ВНЖ»: только объекты с ручной отметкой,
  // включая квартиры в проектах Stay. Без тоггла показываются все объекты, в том числе отмеченные.
  const mark = f.citizenship || cat.feature === 'citizenship' ? 'citMark' : cat.feature === 'residence-permit' ? 'resMark' : null;
  if (mark) {
    const units = f.prive ? [] : (await getUnits()).filter((x) => !x.isPrivate && matchCat(x, geo) && (!cat.feature || x.features.includes(cat.feature)));
    base = [...new Set([...base, ...units])].filter((x) => x[mark]);
  }
  // Наши объекты: в общем списке продажи (Stay Property) не показываем; находятся, если включён любой фильтр,
  // а тумблер «Объекты Stay» оставляет только их.
  // PRIVE и «Объекты Stay» вместе — как классы у образца (галочки в «Тип недвижимости»): показываем и те, и другие.
  if (f.own) {
    const pool = mark && !f.prive ? base : [...(await getItems()), ...(await getUnits())].filter((x) => matchCat(x, geo) && (!cat.feature || x.features.includes(cat.feature)) && (!mark || x[mark]));
    const own = pool.filter((x) => x.own);
    base = f.prive ? [...new Set([...base, ...own])] : own;
  }
  // На «Новостройках» (…/new/) наши проекты показываем всегда — это тоже новостройки.
  else if (cat.deal === 'sale' && !usesFilter(f) && cat.feature !== 'new') base = base.filter((x) => !x.own);
  const ref = f.ref?.toLowerCase();
  const readyOf = f.readyFrom || f.readyTo ? await readyYears() : null;
  let out = base.filter((x) => {
    if (f.projects.length && !f.projects.includes(x.complex ?? '')) return false;
    if (f.blocks.length && !f.blocks.includes(x.block ?? '')) return false;
    if (readyOf) {
      const y = readyOf.get(x.complex ?? '') ?? null;
      if (y == null || (f.readyFrom && y < f.readyFrom) || (f.readyTo && y > f.readyTo)) return false;
    }
    if (f.extras.some((e) => !x.features.includes(e))) return false;
    if (ref && !(x.ref?.toLowerCase().includes(ref) || x.id === ref)) return false;
    if (f.priceFrom && (x.price ?? 0) < f.priceFrom) return false;
    if (f.priceTo && (x.price ?? Infinity) > f.priceTo) return false;
    if (f.seaFrom && (x.sea ?? 0) < f.seaFrom) return false;
    if (f.seaTo && (x.sea ?? Infinity) > f.seaTo) return false;
    if (f.areaFrom && (x.area ?? 0) < f.areaFrom) return false;
    if (f.areaTo && (x.area ?? Infinity) > f.areaTo) return false;
    if (f.floorFrom && (x.floor ?? 0) < f.floorFrom) return false;
    if (f.floorTo && (x.floor ?? Infinity) > f.floorTo) return false;
    if (f.rooms.length && !f.rooms.includes(roomsBucket(x.rooms) ?? '')) return false;
    return true;
  });
  const by = (k: (x: Item) => number) => (a: Item, b: Item) => k(a) - k(b);
  if (f.sort === 'price-asc') out = out.toSorted(by((x) => x.price ?? Infinity));
  if (f.sort === 'price-desc') out = out.toSorted(by((x) => -(x.price ?? 0)));
  if (f.sort === 'area-desc') out = out.toSorted(by((x) => -(x.area ?? 0)));
  if (f.sort === 'sea-asc') out = out.toSorted(by((x) => x.sea ?? Infinity));
  if (f.sort === 'new') out = out.toSorted(by((x) => -Number(String(x.id).replace(/\D/g, ''))));
  // Закреплённые в админке — первыми в выдаче по умолчанию, проданные — в конце при любой сортировке.
  if (f.sort === 'new') out = out.toSorted(by((x) => (x.pinned ? 0 : 1)));
  out = out.toSorted(by((x) => (x.label === 'sold' ? 1 : 0)));
  return out;
}

/** Размер страницы листинга (ТЗ 8.2: 24–30). */
export const PER_PAGE = 24;

/** Фича-лендинги категории, где есть объекты (для блока «Уточнить запрос»). */
export async function featureCounts(cat: Cat): Promise<[FeatureSlug, number][]> {
  if (!cat.deal) return [];
  const list = await itemsOf({ ...cat, feature: undefined });
  const m = new Map<FeatureSlug, number>();
  for (const x of list) for (const f of x.features) m.set(f, (m.get(f) ?? 0) + 1);
  return [...m.entries()].filter(([f]) => featureAllowed(featureDef(f)!, cat.deal!, cat.type ?? null, cat.country) && (cat.type ? true : false));
}

/** Число объектов по типам в гео × сделке. */
export async function typeCounts(cat: Cat): Promise<[TypeSlug, number][]> {
  const list = await itemsOf({ ...cat, type: undefined, feature: undefined });
  const m = new Map<TypeSlug, number>();
  for (const x of list) m.set(x.type, (m.get(x.type) ?? 0) + 1);
  return [...m.entries()].sort((a, b) => b[1] - a[1]);
}

export const noFilters = (): Filters => parseFilters(new URLSearchParams());

/** Число объектов категории так, как его видит посетитель без фильтров (для порога индексации). */
export async function countOf(cat: Cat): Promise<number> {
  return (await filtered(cat, noFilters())).length;
}

export type Ranges = { price: [number, number]; area: [number, number]; sea: [number, number] };
/** Точные минимум и максимум цены, площади и расстояния до моря по объектам — границы полей «от/до» в фильтре. */
export function rangesOf(list: Item[], fallback: Partial<Ranges> = {}): Ranges {
  const span = (v: (number | null)[], fb: [number, number]): [number, number] => {
    const n = v.filter((x): x is number => typeof x === 'number' && x > 0);
    return n.length ? [Math.floor(Math.min(...n)), Math.ceil(Math.max(...n))] : fb;
  };
  return {
    price: span(list.map((x) => x.price), fallback.price ?? [0, 1_000_000]),
    area: span(list.map((x) => x.area), fallback.area ?? [10, 800]),
    sea: span(list.map((x) => x.sea), fallback.sea ?? [1, 1000]),
  };
}

/** Варианты гео для фильтра: страны → города → районы, где есть объекты сделки. */
export async function geoOptions(deal: Deal) {
  const all = (await getItems()).filter((x) => x.deal === deal);
  const byCountry = new Map<string, number>();
  const byCity = new Map<string, number>();
  const byDistrict = new Map<string, number>();
  const inc = (m: Map<string, number>, k: string) => m.set(k, (m.get(k) ?? 0) + 1);
  for (const x of all) {
    inc(byCountry, x.country);
    inc(byCity, x.city);
    if (x.district) inc(byDistrict, `${x.city}/${x.district}`);
  }
  const prices = all.map((x) => x.price).filter((p): p is number => !!p);
  return {
    countries: COUNTRIES.filter((c) => byCountry.has(c.slug)),
    cities: CITIES.filter((c) => byCity.has(c.slug)).sort((a, b) => byCity.get(b.slug)! - byCity.get(a.slug)!),
    districts: [...byDistrict.entries()]
      .map(([k, n]) => { const [city, d] = k.split('/'); return { city, d: districtBySlug(city, d)!, n }; })
      .filter((x) => x.d)
      .sort((a, b) => b.n - a.n),
    priceMin: prices.length ? Math.min(...prices) : 0,
    // Верх шкалы — 98-й перцентиль: единичные выбросы (отели, участки) не растягивают ползунок.
    priceMax: prices.length ? [...prices].sort((a, b) => a - b)[Math.floor((prices.length - 1) * 0.98)] : 1_000_000,
  };
}

/** Какие фичи допустимы для сделки × типа (для фильтра: сочетание из белого списка → ЧПУ). */
export function allowedFeatureMap(country: string): Record<Deal, Record<string, FeatureSlug[]>> {
  const out = {} as Record<Deal, Record<string, FeatureSlug[]>>;
  for (const deal of DEALS) {
    out[deal] = {};
    for (const type of TYPES) out[deal][type] = FEATURES.filter((f) => featureAllowed(f, deal, type, country)).map((f) => f.slug);
  }
  return out;
}

/** Соседние гео того же уровня: районы рядом (по карте Алании или по числу объектов), другие города, другие страны. */
export async function neighbours(c: Cat, limit = 6): Promise<Cat[]> {
  const all = await getItems();
  if (c.city && c.district) {
    const near = NEIGHBOURS[`${c.city}/${c.district}`];
    if (near) return near.filter((d) => districtBySlug(c.city!, d)).slice(0, limit).map((d) => ({ country: c.country, city: c.city, district: d }));
    const cnt = new Map<string, number>();
    for (const x of all) if (x.city === c.city && x.district && x.district !== c.district) cnt.set(x.district, (cnt.get(x.district) ?? 0) + 1);
    return [...cnt.entries()].sort((a, b) => b[1] - a[1]).slice(0, limit).map(([d]) => ({ country: c.country, city: c.city, district: d }));
  }
  if (c.city) {
    const cnt = new Map<string, number>();
    for (const x of all) if (x.country === c.country && x.city !== c.city) cnt.set(x.city, (cnt.get(x.city) ?? 0) + 1);
    return [...cnt.entries()].sort((a, b) => b[1] - a[1]).slice(0, limit).map(([city]) => ({ country: c.country, city }));
  }
  return COUNTRIES.filter((x) => x.slug !== c.country && all.some((i) => i.country === x.slug)).map((x) => ({ country: x.slug }));
}

/**
 * Белый список (ТЗ 8.1): типизированный листинг с одним «чистым» параметром → 301 на ЧПУ-лендинг.
 * ?rooms=2+1 → …/apartments/2-bedrooms/, ?price_to=150000 → …/price-to-150000/, ?citizenship=1 → …/citizenship/.
 */
export function whitelistFeature(cat: Cat & { deal: Deal }, sp: URLSearchParams): FeatureSlug | null {
  if (!cat.type || cat.feature) return null;
  const keys = [...new Set([...sp.keys()])];
  if (keys.length !== 1) return null;
  const k = keys[0];
  const vals = sp.getAll(k);
  if (vals.length !== 1) return null;
  const v = vals[0];
  const ROOMS: Record<string, FeatureSlug> = { '1+1': '1-bedroom', '2+1': '2-bedrooms', '3+1': '3-bedrooms', '4+': '4-bedrooms' };
  let f: FeatureSlug | null = null;
  if (k === 'rooms') f = ROOMS[v] ?? null;
  else if (k === 'price_to' && ['100000', '150000', '200000'].includes(v)) f = `price-to-${v}` as FeatureSlug;
  else if (k === 'citizenship' && v === '1' && cat.deal === 'sale') f = 'citizenship';
  const def = f ? featureDef(f) : null;
  return def && featureAllowed(def, cat.deal, cat.type, cat.country) ? def.slug : null;
}
