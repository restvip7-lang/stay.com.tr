/**
 * Команда: сотрудники, офисы и отделы (Anuar 30.11.2026: «команду нужно увеличить… добавь кого нет и разделы»,
 * «отображать филиалами», «в админке команду тоже покажи, чтобы можно было изменения вносить, на всех языках»).
 *
 * Хранится в хранилище сайта (config/team.json), правится в /admin → «Команда». Пока файла нет — состав ниже
 * (DEFAULT_TEAM): со stayproperty.com/about/staff/ (снимок 30.11.2026) + прежние 9 менеджеров из about.json.
 * Тексты на 5 языках; где перевода нет — английский, затем русский.
 * Сотрудник может стоять в нескольких местах: places = ['main/sales', 'cyprus'] (офис или офис/отдел).
 * Порядок сотрудников внутри отдела = порядок в общем списке.
 */
import { LANGS, type Lang } from '../i18n/config';
import about from '../content/data/about.json';
import { readJson, storeReady, writeJson } from './store';

export type Txt = Partial<Record<Lang, string>>;

export interface TeamMember {
  /** Адрес страницы: /{lang}/team/{slug}/ (латиница, цифры, дефис). */
  slug: string;
  name: Txt;
  role: Txt;
  /** Фото: свой файл (/media/…, /uploads/…) или https. */
  photo: string;
  phone: string;
  whatsapp: string;
  email: string;
  /** Коды языков общения: ru, en, tr, de, uk, ar, kk, sr, bs, el… */
  langs: string[];
  /** 'офис' или 'офис/отдел'. */
  places: string[];
  /** Показывать в карточке «Ваш менеджер» на странице объекта. */
  onCard: boolean;
  hidden: boolean;
}
export interface TeamDept { id: string; name: Txt }
export interface TeamOffice { id: string; name: Txt; city: Txt; depts: TeamDept[] }
export interface TeamConfig { offices: TeamOffice[]; members: TeamMember[] }

/** Текст на языке страницы: свой → английский → русский. */
export const tx = (t: Txt | undefined, lang: Lang) => (t?.[lang] || t?.en || t?.ru || '').trim();

/** Языки общения, которые можно отметить в админке (код → подпись). */
export const LANG_OPTIONS: [string, string][] = [
  ['ru', 'русский'], ['en', 'английский'], ['tr', 'турецкий'], ['de', 'немецкий'], ['uk', 'украинский'], ['ar', 'арабский'],
  ['kk', 'казахский'], ['sr', 'сербский'], ['bs', 'боснийский'], ['el', 'греческий'], ['fr', 'французский'], ['fa', 'персидский'],
  ['az', 'азербайджанский'], ['uz', 'узбекский'], ['pl', 'польский'], ['it', 'итальянский'], ['es', 'испанский'], ['zh', 'китайский'],
];
const LANG_BY_RU = new Map(LANG_OPTIONS.map(([c, n]) => [n, c]));
const langCodes = (s: string) => s.toLowerCase().split(/[,\s]+/).map((x) => LANG_BY_RU.get(x.trim())).filter((x): x is string => !!x);

/* ---------- Состав по умолчанию ---------- */

const ROLES = {
  ceo: { ru: 'Генеральный директор и основатель компании', en: 'CEO and founder', tr: 'Genel müdür ve kurucu', de: 'Geschäftsführer und Gründer', sr: 'Generalni direktor i osnivač' },
  cfo: { ru: 'Финансовый директор', en: 'Chief financial officer', tr: 'Finans direktörü', de: 'Finanzdirektor', sr: 'Finansijski direktor' },
  salesHead: { ru: 'Руководитель отдела продаж', en: 'Head of sales', tr: 'Satış müdürü', de: 'Vertriebsleiterin', sr: 'Rukovodilac prodaje' },
  sales: { ru: 'Специалист отдела продаж', en: 'Sales specialist', tr: 'Satış uzmanı', de: 'Vertriebsspezialist(in)', sr: 'Specijalista prodaje' },
  manager: { ru: 'Менеджер по продажам', en: 'Sales manager', tr: 'Satış danışmanı', de: 'Vertriebsmanager(in)', sr: 'Menadžer prodaje' },
  agents: { ru: 'Специалист отдела по работе с агентами', en: 'Agent relations specialist', tr: 'Acente ilişkileri uzmanı', de: 'Spezialistin für Maklerpartner', sr: 'Specijalista za saradnju sa agentima' },
  partner: { ru: 'Партнёр', en: 'Partner', tr: 'Partner', de: 'Partner(in)', sr: 'Partner' },
  title: { ru: 'Специалист по оформлению права собственности', en: 'Title deed specialist', tr: 'Tapu işlemleri uzmanı', de: 'Spezialist für Eigentumsurkunden (Tapu)', sr: 'Specijalista za tapiju (vlasnički list)' },
  rent: { ru: 'Специалист отдела аренды', en: 'Rental specialist', tr: 'Kiralama uzmanı', de: 'Vermietungsspezialistin', sr: 'Specijalista za iznajmljivanje' },
  portfolio: { ru: 'Специалист отдела портфолио', en: 'Portfolio specialist', tr: 'Portföy uzmanı', de: 'Portfolio-Spezialist', sr: 'Specijalista za portfolio' },
  designer: { ru: 'Графический дизайнер', en: 'Graphic designer', tr: 'Grafik tasarımcı', de: 'Grafikdesigner', sr: 'Grafički dizajner' },
  accountant: { ru: 'Бухгалтер', en: 'Accountant', tr: 'Muhasebe', de: 'Buchhaltung', sr: 'Računovođa' },
  istDubaiHead: { ru: 'Руководитель офисов в Стамбуле и Дубае', en: 'Head of the Istanbul and Dubai offices', tr: 'İstanbul ve Dubai ofis müdürü', de: 'Leiter der Büros in Istanbul und Dubai', sr: 'Rukovodilac kancelarija u Istanbulu i Dubaiju' },
  moscowHead: { ru: 'Руководитель офиса в Москве', en: 'Head of the Moscow office', tr: 'Moskova ofis müdürü', de: 'Leiterin des Moskauer Büros', sr: 'Rukovodilac kancelarije u Moskvi' },
  kzHead: { ru: 'Руководитель офиса в Казахстане', en: 'Head of the Kazakhstan office', tr: 'Kazakistan ofis müdürü', de: 'Leiterin des Büros in Kasachstan', sr: 'Rukovodilac kancelarije u Kazahstanu' },
} satisfies Record<string, Txt>;
type Role = keyof typeof ROLES;

const OFFICES: TeamOffice[] = [
  {
    id: 'main',
    name: { ru: 'Главный офис', en: 'Head office', tr: 'Merkez ofis', de: 'Hauptbüro', sr: 'Glavna kancelarija' },
    city: { ru: 'Алания', en: 'Alanya', tr: 'Alanya', de: 'Alanya', sr: 'Alanja' },
    depts: [
      { id: 'management', name: { ru: 'Руководство компании', en: 'Management', tr: 'Yönetim', de: 'Geschäftsführung', sr: 'Rukovodstvo' } },
      { id: 'sales', name: { ru: 'Отдел продаж', en: 'Sales', tr: 'Satış', de: 'Vertrieb', sr: 'Prodaja' } },
      { id: 'agents', name: { ru: 'Отдел по работе с агентами', en: 'Agent relations', tr: 'Acente ilişkileri', de: 'Maklerpartner', sr: 'Saradnja sa agentima' } },
      { id: 'partners', name: { ru: 'Партнёры', en: 'Partners', tr: 'Partnerler', de: 'Partner', sr: 'Partneri' } },
      { id: 'aftersale', name: { ru: 'Отдел послепродажного сервиса', en: 'After-sales service', tr: 'Satış sonrası hizmet', de: 'After-Sales-Service', sr: 'Usluge posle kupovine' } },
      { id: 'rent', name: { ru: 'Отдел аренды', en: 'Rentals', tr: 'Kiralama', de: 'Vermietung', sr: 'Iznajmljivanje' } },
      { id: 'portfolio', name: { ru: 'Отдел портфолио', en: 'Portfolio', tr: 'Portföy', de: 'Portfolio', sr: 'Portfolio' } },
      { id: 'marketing', name: { ru: 'Отдел маркетинга', en: 'Marketing', tr: 'Pazarlama', de: 'Marketing', sr: 'Marketing' } },
      { id: 'accounting', name: { ru: 'Бухгалтерия', en: 'Accounting', tr: 'Muhasebe', de: 'Buchhaltung', sr: 'Računovodstvo' } },
    ],
  },
  { id: 'istanbul', name: { ru: 'Офис в Стамбуле', en: 'Istanbul office', tr: 'İstanbul ofisi', de: 'Büro Istanbul', sr: 'Kancelarija u Istanbulu' }, city: { ru: 'Стамбул', en: 'Istanbul', tr: 'İstanbul', de: 'Istanbul', sr: 'Istanbul' }, depts: [] },
  { id: 'moscow', name: { ru: 'Офис в Москве', en: 'Moscow office', tr: 'Moskova ofisi', de: 'Büro Moskau', sr: 'Kancelarija u Moskvi' }, city: { ru: 'Москва', en: 'Moscow', tr: 'Moskova', de: 'Moskau', sr: 'Moskva' }, depts: [] },
  { id: 'almaty', name: { ru: 'Офис в Алматы', en: 'Almaty office', tr: 'Almatı ofisi', de: 'Büro Almaty', sr: 'Kancelarija u Almatiju' }, city: { ru: 'Алматы', en: 'Almaty', tr: 'Almatı', de: 'Almaty', sr: 'Almati' }, depts: [] },
  { id: 'cyprus', name: { ru: 'Офис на Северном Кипре', en: 'Northern Cyprus office', tr: 'Kuzey Kıbrıs ofisi', de: 'Büro Nordzypern', sr: 'Kancelarija na Severnom Kipru' }, city: { ru: 'Северный Кипр', en: 'Northern Cyprus', tr: 'Kuzey Kıbrıs', de: 'Nordzypern', sr: 'Severni Kipar' }, depts: [] },
  { id: 'dubai', name: { ru: 'Офис в Дубае', en: 'Dubai office', tr: 'Dubai ofisi', de: 'Büro Dubai', sr: 'Kancelarija u Dubaiju' }, city: { ru: 'Дубай', en: 'Dubai', tr: 'Dubai', de: 'Dubai', sr: 'Dubai' }, depts: [] },
];

/** Прежние 9 менеджеров (about.json: фото, телефоны): имя → [slug, латиница, должность, места, почта со stayproperty.com, если у нас пусто]. */
const OLD: Record<string, [string, string, Role, string[], string?]> = {
  'Ульяна Коркмаз': ['ulyana-korkmaz', 'Ulyana Korkmaz', 'salesHead', ['main/sales', 'cyprus']],
  'Наталья Лихошапка': ['natalia-likhoshapka', 'Natalia Likhoshapka', 'partner', ['main/partners'], 'natalia@stayproperty.com'],
  'Самет Гёльгелен': ['samet-golgelen', 'Samet Gölgelen', 'manager', ['main/sales']],
  'Юлия Лега': ['yulia-lega', 'Yulia Lega', 'manager', ['main/sales']],
  'Елена Тебенко': ['elena-tebenko', 'Elena Tebenko', 'sales', ['main/partners']],
  'Ильмира Алиева': ['ilmira-alieva', 'Ilmira Alieva', 'partner', ['main/partners'], 'ilmira@stayproperty.com'],
  'Салих Хамут': ['salih-hamut', 'Salih Hamut', 'istDubaiHead', ['istanbul', 'dubai']],
  'Вероника Панфиленко': ['veronika-panfilenko', 'Veronika Panfilenko', 'rent', ['main/rent']],
  'Ольга Кувшинова': ['olga-kuvshinova', 'Olga Kuvshinova', 'manager', ['moscow']],
};

/** Новые со stayproperty.com/about/staff/: [slug, имя, латиница, должность, место, телефон, почта, языки]. */
const NEW: [string, string, string, Role, string, string, string, string][] = [
  ['halil-ibrahim-daye', 'Халиль Ибрагим Дайе', 'Halil Ibrahim Daye', 'ceo', 'main/management', '+90-530-178-29-02', 'halil@stayproperty.com', 'турецкий, английский, немецкий'],
  ['mehmet-daye', 'Мехмет Дайе', 'Mehmet Daye', 'cfo', 'main/management', '+90-533-450-37-70', 'mehmet@stayproperty.com', 'турецкий'],
  ['anna-mermer', 'Анна Мермер', 'Anna Mermer', 'sales', 'main/sales', '+90-530-178-29-16', 'mermer@stayproperty.com', 'немецкий, русский, английский, турецкий'],
  ['maria-sun', 'Мария Сун', 'Maria Sun', 'sales', 'main/sales cyprus', '+90-530-178-29-16', 'maria@stayproperty.com', 'русский, турецкий'],
  ['tijana-bradic', 'Тияна Брадич', 'Tijana Bradić', 'sales', 'main/sales', '+90-530-178-29-16', 'bradic@stayproperty.com', 'сербский, боснийский, греческий, английский'],
  ['olga-yildiz', 'Ольга Йылдыз', 'Olga Yıldız', 'agents', 'main/agents', '+90-530-178-29-16', 'olga@stayproperty.com', 'русский, английский, турецкий'],
  ['diana-alieva', 'Диана Алиева', 'Diana Alieva', 'partner', 'main/partners', '+90-530-178-29-16', '', 'русский, английский'],
  ['ruslan-aliev', 'Руслан Алиев', 'Ruslan Aliev', 'partner', 'main/partners', '+90-530-178-29-16', '', 'русский, английский'],
  ['ismet-tumerden', 'Исмет Тюмерден', 'İsmet Tümerden', 'title', 'main/aftersale', '+90-530-178-29-16', 'aftersale@stayproperty.com', 'турецкий, английский'],
  ['alla-iz', 'Алла Из', 'Alla Iz', 'rent', 'main/rent', '+90-530-178-29-16', 'allaiz@stayproperty.com', 'русский, английский, турецкий'],
  ['mehmet-tarik-turkyilmaz', 'Мехмет Тарык Тюркйылмаз', 'Mehmet Tarık Türkyılmaz', 'portfolio', 'main/portfolio', '+90-530-178-29-16', 'portfolio@stayproperty.com', 'турецкий'],
  ['tuna-omer', 'Туна Омер', 'Tuna Ömer', 'portfolio', 'main/portfolio', '+90-530-178-29-16', 'portfolio@stayproperty.com', 'турецкий'],
  ['emirhan-develi', 'Эмирхан Девели', 'Emirhan Develi', 'designer', 'main/marketing', '+90-530-178-29-16', 'emirhan@stayproperty.com', 'турецкий, английский'],
  ['sevginur-toraman', 'Севгинур Тораман', 'Sevginur Toraman', 'accountant', 'main/accounting', '+90-530-178-29-16', '', 'турецкий'],
  ['alevtina-kalinina', 'Алевтина Калинина', 'Alevtina Kalinina', 'moscowHead', 'moscow', '+7(903)039-22-20', 'msk@staypropertymoscow.com', 'русский, английский'],
  ['ekaterina-ermusheva', 'Екатерина Ермушева', 'Ekaterina Ermusheva', 'sales', 'moscow', '+7(903)039-22-20', 'ekaterina@staypropertymoscow.com', 'русский'],
  ['asel-bafina', 'Асель Бафина', 'Asel Bafina', 'kzHead', 'almaty', '+90-530-178-29-16', 'asel@staypropertykz.com', 'казахский, русский, английский'],
  ['zhanna-nasyrova', 'Жанна Насырова', 'Zhanna Nasyrova', 'sales', 'almaty', '+90-530-178-29-16', 'zhanna@staypropertykz.com', 'казахский, русский, турецкий'],
];

const ORDER = ['halil-ibrahim-daye', 'mehmet-daye', 'ulyana-korkmaz', 'anna-mermer', 'maria-sun', 'tijana-bradic', 'samet-golgelen', 'yulia-lega', 'olga-yildiz',
  'ilmira-alieva', 'natalia-likhoshapka', 'elena-tebenko', 'diana-alieva', 'ruslan-aliev', 'ismet-tumerden', 'alla-iz', 'veronika-panfilenko',
  'mehmet-tarik-turkyilmaz', 'tuna-omer', 'emirhan-develi', 'sevginur-toraman', 'salih-hamut', 'alevtina-kalinina', 'ekaterina-ermusheva', 'olga-kuvshinova',
  'asel-bafina', 'zhanna-nasyrova'];

function defaults(): TeamConfig {
  const old: TeamMember[] = (about.team as Record<string, string>[]).map((m) => {
    const [slug, latin, role, places, mail] = OLD[m.name] ?? [m.name.toLowerCase().replace(/\s+/g, '-'), m.name, 'manager' as Role, ['main/sales']];
    return {
      slug, name: { ru: m.name, en: latin }, role: ROLES[role], photo: m.photo,
      phone: m['Телефон'] && !m['Телефон'].startsWith('http') ? m['Телефон'] : '',
      whatsapp: m.whatsapp || '', email: m['E-mail'] || mail || '', langs: langCodes(m['Языки'] || ''),
      places, onCard: true, hidden: false,
    };
  });
  const fresh: TeamMember[] = NEW.map(([slug, ru, latin, role, places, phone, email, langs]) => {
    const digits = phone.replace(/\D/g, '');
    return {
      slug, name: { ru, en: latin }, role: ROLES[role], photo: `/media/team/${slug}.webp`, phone,
      whatsapp: /^(905|79)/.test(digits) ? `https://api.whatsapp.com/send?phone=${digits}` : '',
      email, langs: langCodes(langs), places: places.split(' '), onCard: false, hidden: false,
    };
  });
  const all = [...old, ...fresh];
  const rank = (s: string) => { const i = ORDER.indexOf(s); return i < 0 ? 999 : i; };
  return { offices: structuredClone(OFFICES), members: all.sort((a, b) => rank(a.slug) - rank(b.slug)) };
}

/* ---------- Проверка и хранение ---------- */

const ID = /^[a-z0-9][a-z0-9-]{0,60}$/;
const str = (v: unknown, max = 300) => (typeof v === 'string' ? v.slice(0, max).trim() : '');
const txt = (v: any, max = 200): Txt => {
  const out: Txt = {};
  if (v && typeof v === 'object') for (const l of LANGS) { const s = str(v[l], max); if (s) out[l] = s; }
  return out;
};
const photo = (v: unknown) => { const s = str(v, 500); return /^(https:\/\/|\/(media|uploads|hero)\/)/.test(s) ? s : ''; };
const link = (v: unknown) => { const s = str(v, 300); return /^https:\/\//.test(s) ? s : ''; };

export function normalizeTeam(x: any): TeamConfig {
  const offices: TeamOffice[] = [];
  const seenO = new Set<string>();
  for (const o of Array.isArray(x?.offices) ? x.offices : []) {
    const id = str(o?.id, 61).toLowerCase();
    if (!ID.test(id) || seenO.has(id)) continue;
    seenO.add(id);
    const seenD = new Set<string>();
    const depts: TeamDept[] = [];
    for (const d of Array.isArray(o.depts) ? o.depts : []) {
      const did = str(d?.id, 61).toLowerCase();
      if (!ID.test(did) || seenD.has(did)) continue;
      seenD.add(did);
      depts.push({ id: did, name: txt(d.name) });
    }
    offices.push({ id, name: txt(o.name), city: txt(o.city), depts });
  }
  const places = new Set(offices.flatMap((o) => [o.id, ...o.depts.map((d) => `${o.id}/${d.id}`)]));
  const members: TeamMember[] = [];
  const seenM = new Set<string>();
  for (const m of Array.isArray(x?.members) ? x.members : []) {
    const slug = str(m?.slug, 61).toLowerCase();
    const name = txt(m?.name, 120);
    if (!ID.test(slug) || seenM.has(slug) || !(name.ru || name.en)) continue;
    seenM.add(slug);
    members.push({
      slug, name, role: txt(m.role), photo: photo(m.photo),
      phone: str(m.phone, 40), whatsapp: link(m.whatsapp), email: str(m.email, 120),
      langs: Array.isArray(m.langs) ? [...new Set(m.langs.map((l: unknown) => str(l, 5).toLowerCase()).filter((l: string) => /^[a-z]{2,3}$/.test(l)))] as string[] : [],
      places: Array.isArray(m.places) ? [...new Set(m.places.map((p: unknown) => str(p, 130)).filter((p: string) => places.has(p)))] as string[] : [],
      onCard: !!m.onCard, hidden: !!m.hidden,
    });
  }
  return { offices, members };
}

const KEY = 'config/team.json';
let memo: { at: number; value: TeamConfig } | null = null;

/** Состав команды. all = с отметкой «Скрыть» (для админки). */
export async function getTeam(all = false): Promise<TeamConfig> {
  if (!memo || Date.now() - memo.at > 30_000) {
    const saved = await readJson(KEY);
    memo = { at: Date.now(), value: saved ? normalizeTeam(saved) : defaults() };
  }
  return all ? memo.value : { ...memo.value, members: memo.value.members.filter((m) => !m.hidden) };
}

export async function saveTeam(x: unknown): Promise<TeamConfig> {
  if (!storeReady()) throw new Error('Хранилище не подключено');
  const value = normalizeTeam(x);
  if (!value.offices.length) throw new Error('Нужен хотя бы один офис');
  await writeJson(KEY, value, true);
  memo = { at: Date.now(), value };
  return value;
}

/* ---------- Для страниц ---------- */

export interface TeamGroup { id: string; name: string; members: TeamMember[] }
export interface OfficeView { id: string; name: string; city: string; groups: TeamGroup[]; count: number }

/** Офисы с отделами и сотрудниками на языке страницы; пустые отделы и офисы не показываем. */
export function teamByOffice(t: TeamConfig, lang: Lang): OfficeView[] {
  return t.offices.map((o) => {
    const at = (place: string) => t.members.filter((m) => m.places.includes(place));
    const groups: TeamGroup[] = [
      { id: '', name: '', members: at(o.id) },
      ...o.depts.map((d) => ({ id: d.id, name: tx(d.name, lang), members: at(`${o.id}/${d.id}`) })),
    ].filter((g) => g.members.length);
    const count = new Set(groups.flatMap((g) => g.members.map((m) => m.slug))).size;
    return { id: o.id, name: tx(o.name, lang), city: tx(o.city, lang), groups, count };
  }).filter((o) => o.count);
}

export const memberBySlug = async (slug: string) => (await getTeam()).members.find((m) => m.slug === slug) ?? null;
