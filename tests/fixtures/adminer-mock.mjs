/**
 * Тестовый adminer: отвечает как https://adminer.stayproperty.com/ws, без сети.
 * Объекты:
 *  101 RS 1     продажа, евро, «Горячее предложение», гражданство, фото
 *  102 X102     продажа, доллары, PRIVE, ВНЖ, «Хит продаж»
 *  103 X103     продажа, продан (relevance = sold)
 *  104 DP 001   «Проект StayProperty» (ЖК, в каталог не идёт)
 *  105 X105     черновик (пропускается)
 *  106 X106     аренда
 *  107 X107     без типа сделки (пропускается)
 *  108 X108     продажа, цена 0 (на сайте «по запросу»)
 *  110 X110     stay_com_tr = N (не для stay.com.tr, пропускается); у 101 stay_com_tr = Y, у остальных поля нет
 *  111 P550     новостройка-проект: типы Apartment + New Project + Duplex, планировки 2+1/1+1/3+1, цена «от», площадь 55–175
 * state.price101 / state.down / state.extra / state.hide — меняются из теста.
 */
import http from 'node:http';

const TAX = [
  { taxonomy_id: 1, slug: 'object_type' }, { taxonomy_id: 2, slug: 'location' }, { taxonomy_id: 3, slug: 'amenities' },
  { taxonomy_id: 4, slug: 'currencies' }, { taxonomy_id: 14, slug: 'promotion' }, { taxonomy_id: 15, slug: 'rooms_layout' },
  { taxonomy_id: 16, slug: 'offer_type' },
];
const TERMS = {
  1: [{ term_id: 132, name: 'Finished Apartment' }, { term_id: 131, name: 'StayProperty Projects' }, { term_id: 135, name: 'Villa' },
    { term_id: 133, name: 'New Project' }, { term_id: 139, name: 'Apartment' }, { term_id: 134, name: 'Duplex' }],
  2: [{ term_id: 10, name: 'Turkey', parent: 0 }, { term_id: 11, name: 'Alanya', parent: 10 }, { term_id: 12, name: 'Oba', parent: 11 }],
  3: [{ term_id: 60, name: 'Pool' }],
  4: [{ term_id: 40, name: 'Euro €' }, { term_id: 41, name: 'USD' }],
  14: [{ term_id: 188, name: 'Hot Offer' }, { term_id: 189, name: 'Best Seller' }, { term_id: 190, name: 'First line' }],
  15: [{ term_id: 50, name: '2+1' }, { term_id: 51, name: '1+1' }, { term_id: 52, name: '3+1' }],
  16: [{ term_id: 216, name: 'For Sale' }, { term_id: 215, name: 'Long Term Rental' }],
};

export function startAdminerMock() {
  const state = { price101: 100000, down: false, extra: [], hide: [110] };
  const ids = () => [101, 102, 103, 104, 105, 106, 107, 108, 110, 111, ...state.extra];
  const obj = (id) => {
    const offer = id === 106 ? [{ term_id: 215 }] : id === 107 ? [] : [{ term_id: 216 }];
    const promo = id === 101 ? [{ term_id: 188 }] : id === 102 ? [{ term_id: 464 }] : [];
    return {
      ID: id,
      post_status: id === 105 ? 'draft' : 'publish',
      post_modified_gmt: '2026-11-30 10:00:00',
      i18n: { ru: { title: `Квартира ${id}`, content: 'Описание' }, en: { title: `Apartment ${id}`, content: 'Text' } },
      object_meta: {
        refno: [id === 101 ? 'RS 1' : id === 104 ? 'DP 001' : id === 111 ? 'P550' : `X${id}`],
        sales_cost: [String(id === 101 ? state.price101 : id === 108 ? 0 : id === 106 ? 900 : id === 111 ? 145500 : 150000)],
        area_square: [id === 111 ? '' : '80'],
        ...(id === 111 ? { price_from: ['Y'], area_from: ['55'], area_to: ['175'] } : {}),
        distance_sea: ['300'],
        prive: [id === 102 ? 'Y' : 'N'],
        stay_object: ['N'],
        citizenship: [id === 101 ? 'Y' : 'N'],
        residence_permit: [id === 102 ? 'yes' : 'no'],
        relevance: [id === 103 ? 'sold' : ''],
        stay_com_tr: state.hide.includes(id) ? ['N'] : id === 101 ? ['Y'] : undefined,
        object_gallery: [`https://adminer.stayproperty.com/ws/img/700/a${id}b/thumbnail.jpg`],
        map: { lat: '36.5', lng: '32.0' },
      },
      object_terms: {
        1: id === 111 ? [{ term_id: 139 }, { term_id: 133 }, { term_id: 134 }] : [{ term_id: id === 104 ? 131 : 132 }],
        2: [{ term_id: 10 }, { term_id: 11 }, { term_id: 12 }], 3: [{ term_id: 60 }],
        4: [{ term_id: id === 102 ? 41 : 40 }], 14: promo, 15: id === 111 ? [{ term_id: 50 }, { term_id: 51 }, { term_id: 52 }] : [{ term_id: 50 }], 16: offer,
      },
    };
  };
  const server = http.createServer((q, r) => {
    let body = '';
    q.on('data', (d) => { body += d; });
    q.on('end', () => {
      const u = new URL(q.url, 'http://x');
      const send = (code, v) => { r.writeHead(code, { 'content-type': 'application/json' }); r.end(JSON.stringify(v)); };
      if (state.down) return send(503, { error: 'down' });
      if (u.pathname === '/ws/login/auth') return send(200, { result: { token: 'tok' } });
      if (q.headers.authorization !== 'Bearer tok') return send(401, {});
      if (u.pathname === '/ws/taxonomy/list') return send(200, { result: TAX });
      if (u.pathname.startsWith('/ws/taxonomy/terms/')) return send(200, { result: TERMS[u.pathname.split('/').pop()] ?? [] });
      if (u.pathname === '/ws/objects/query') return send(200, { result: { objects: ids().map((ID) => ({ ID, post_status: 'publish', post_modified_gmt: '2026-11-30 10:00:00' })), total_results: ids().length } });
      if (u.pathname.startsWith('/ws/objects/get/')) return send(200, { result: obj(Number(u.pathname.split('/').pop())) });
      return send(404, {});
    });
  });
  return new Promise((res) => server.listen(0, '127.0.0.1', () => res({ server, state, base: `http://127.0.0.1:${server.address().port}/ws` })));
}
