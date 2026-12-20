(function () {
  'use strict';
/*
 * 91短视频（91short.org）站点插件。
 *
 * 站点是服务端渲染的列表/详情页，翻页使用 /m_sns/ 下的游标接口返回 HTML 片段。
 * 详情页的播放器把 HLS 清单地址写在 iframe 的初始化脚本里；清单使用标准
 * AES-128 HLS，由应用原生播放器直接解析。图片是站点自定义 AES-ECB 加密，
 * 这里保留原站封面地址，站点规则不在插件内重复实现解密。
 */
const BASE = 'https://91short.org';
const PAGE_UA = 'Mozilla/5.0 (compatible; Baiduspider/2.0; +http://www.baidu.com/search/spider.html)';
const FALLBACK_UA = 'Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)';
let categoryCache = null, categoryCachedAt = 0;
let filmCategoryCache = null, filmCategoryCachedAt = 0;
const CACHE_TTL = 2 * 60 * 1000;

function text(node) {
  return node ? String(Park.html.text(node) || '').replace(/\s+/g, ' ').trim() : '';
}
function validSiteUrl(value, base = BASE) {
  try {
    const url = new URL(String(value), base);
    if (url.protocol !== 'https:' || url.username || url.password || url.port || url.hash) return null;
    if (url.hostname !== '91short.org' && url.hostname !== 'www.91short.org') return null;
    return url;
  } catch (_) { return null; }
}
function imageUrl(value, base) {
  try {
    if (!value || /loading\.(?:jpg|jpeg|png|gif)/i.test(value)) return '';
    const url = new URL(String(value), base);
    if (url.protocol !== 'https:' || url.username || url.password || url.hash) return '';
    const parsed = Park.url.parse(url.href, base, [url.hostname]);
    return parsed ? parsed.href : '';
  } catch (_) { return ''; }
}
function canonicalSegment(value) {
  try { return encodeURIComponent(decodeURIComponent(String(value || ''))); }
  catch (_) { return String(value || ''); }
}
function workId(kind, encoded) {
  return kind + '/' + canonicalSegment(encoded);
}
function splitId(value) {
  const id = String(value || '').trim();
  const match = /^(short|film)\/([A-Za-z0-9_%=-]{1,128})$/.exec(id);
  if (!match) throw Park.error('NOT_FOUND', '内容不存在');
  return {kind: match[1], encoded: canonicalSegment(match[2])};
}
function pageUrl(id) {
  const {kind, encoded} = splitId(id);
  return BASE + '/' + kind + '/' + encoded;
}

Park.register({
  i18n: {
    'zh-Hant': {
      '91短视频': '91短視頻',
      '成人短视频与 AV 电影，支持搜索、分类和 HLS 播放': '成人短影片與 AV 電影，支援搜尋、分類和 HLS 播放',
      '站点正在维护，请稍后再试': '站點正在維護，請稍後再試',
      'AV电影': 'AV電影',
      'AV分类': 'AV分類',
    },
    ja: {
      '91短视频': '91ショート動画',
      '成人短视频与 AV 电影，支持搜索、分类和 HLS 播放': '成人向けショート動画と AV。検索、カテゴリ、HLS 再生に対応',
      '站点正在维护，请稍后再试': 'サイトはメンテナンス中です。しばらくしてから再試行してください',
      'AV电影': 'AV 映画',
      'AV分类': 'AV カテゴリ',
    },
    ko: {
      '91短视频': '91 숏 비디오',
      '成人短视频与 AV 电影，支持搜索、分类和 HLS 播放': '성인 숏 비디오 및 AV. 검색, 분류, HLS 재생 지원',
      '站点正在维护，请稍后再试': '사이트가 점검 중입니다. 잠시 후 다시 시도하세요',
      'AV电影': 'AV 영화',
      'AV分类': 'AV 분류',
    },
    en: {
      '91短视频': '91 Short',
      '成人短视频与 AV 电影，支持搜索、分类和 HLS 播放': 'Adult short videos and AV films with search, categories and HLS playback',
      '站点正在维护，请稍后再试': 'The site is under maintenance. Please try again later',
      'AV电影': 'AV films',
      'AV分类': 'AV categories',
    },
    es: {
      '91短视频': '91 Short',
      '成人短视频与 AV 电影，支持搜索、分类和 HLS 播放': 'Vídeos cortos para adultos y películas AV con búsqueda, categorías y reproducción HLS',
      '站点正在维护，请稍后再试': 'El sitio está en mantenimiento. Inténtalo de nuevo más tarde',
      'AV电影': 'Películas AV',
      'AV分类': 'Categorías AV',
    },
    ru: {
      '91短视频': '91 Short',
      '成人短视频与 AV 电影，支持搜索、分类和 HLS 播放': 'Короткие видео для взрослых и AV-фильмы с поиском, категориями и HLS',
      '站点正在维护，请稍后再试': 'Сайт на техническом обслуживании. Повторите попытку позже',
      'AV电影': 'AV-фильмы',
      'AV分类': 'AV-категории',
    },
    ar: {
      '91短视频': '91 Short',
      '成人短视频与 AV 电影，支持搜索、分类和 HLS 播放': 'مقاطع قصيرة للبالغين وأفلام AV مع البحث والتصنيفات وتشغيل HLS',
      '站点正在维护，请稍后再试': 'الموقع قيد الصيانة. يرجى المحاولة لاحقًا',
      'AV电影': 'أفلام AV',
      'AV分类': 'تصنيفات AV',
    },
  },
  key: 'short91',
  name: '91短视频',
  version: '0.0.2',
  minAppVersion: '0.17.5',
  type: 'video',
  category: 'shortvideo',
  color: '#E91E63',
  language: 'zh',
  description: '成人短视频与 AV 电影，支持搜索、分类和 HLS 播放',
  homepage: BASE,
  domains: ['91short.org'],
  network: {mode: 'native', vpnHint: true},
  media: {mode: 'native', scope: 'session', origin: BASE},
  imageDecrypt: {type: 'aes-ecb', key: 'Jui7X#cdleN^3eZb', padding: 'none'},
  linkPatterns: ['91short\\.org/((?:short|film)/[A-Za-z0-9_%=-]+)(?:[?#]|$)'],
  idPattern: '^(?:short|film)/[A-Za-z0-9_%=-]{1,128}$',
  idExample: 'short/XdL2Dt5ku4o',
  defaultFeed: 'short',
  feeds: [
    {key: 'short', label: '短视频'},
    {key: 'film', label: 'AV电影'},
    {key: 'category', label: '分类', options: [
      {key: 'category', label: '分类', type: 'select', default: '', dynamic: true, values: []},
    ]},
    {key: 'filmCategory', label: 'AV分类', options: [
      {key: 'category', label: '分类', type: 'select', default: '', dynamic: true, values: []},
    ]},
  ],
  searchHint: '搜索短视频、电影',

  async getPage(url, attempt = 0) {
    // 普通浏览器 UA 会被站点 302 到维护页；站点对搜索爬虫返回真实内容。
    const userAgent = attempt === 0 ? PAGE_UA : FALLBACK_UA;
    let response;
    try {
      response = await this.http.get(url, {timeout: 30000, headers: {'User-Agent': userAgent, 'Accept-Language': 'zh-CN,zh;q=0.9'}});
    } catch (error) {
      throw Park.error('NETWORK', '网络连接失败');
    }
    if (response.status === 404) throw Park.error('NOT_FOUND', '内容不存在');
    if (!response.ok) throw Park.error('HTTP', 'HTTP {status}', {params: {status: response.status}, status: response.status});
    const finalUrl = new URL(response.url || url);
    const site = validSiteUrl(finalUrl.href);
    if (!site) throw Park.error('BLOCKED', '访问受限');
    const html = String(response.body || '');
    if (html.length > 4 * 1024 * 1024) throw Park.error('PARSE', '加载失败');
    if (finalUrl.pathname === '/maintenance' || /<title>[^<]*维护中/.test(html)) {
      if (attempt === 0) return this.getPage(url, 1);
      throw Park.error('PARSE', '加载失败');
    }
    return {html, doc: Park.html.parse(html), url: finalUrl.href};
  },

  parseCards(html, baseUrl = BASE) {
    const doc = Park.html.parse(html);
    const items = [];
    const seen = new Set();
    for (const card of doc.querySelectorAll('.module-item')) {
      const link = card.querySelector('a[href*="/short/"], a[href*="/film/"]');
      if (!link) continue;
      let url;
      try { url = new URL(link.getAttribute('href') || '', baseUrl); } catch (_) { continue; }
      if (!validSiteUrl(url.href)) continue;
      const match = /^\/(short|film)\/([^/]+)\/?$/.exec(url.pathname);
      if (!match) continue;
      const id = workId(match[1], match[2]);
      if (seen.has(id)) continue;
      const image = card.querySelector('img');
      const title = text(card.querySelector('.module-item-title')) ||
        String(image?.getAttribute('alt') || image?.getAttribute('title') || '').trim() ||
        String(link.getAttribute('title') || '').trim();
      if (!title) continue;
      const cover = imageUrl(image?.getAttribute('data-cover') || image?.getAttribute('data-src') ||
        image?.getAttribute('data-original') || image?.getAttribute('src') || '', baseUrl);
      const badge = text(card.querySelector('.module-item-caption'));
      seen.add(id);
      items.push({
        id, title, cover, coverAspect: 16 / 9, mediaKind: 'video',
        ...(badge ? {badge} : {}),
      });
    }
    return items;
  },

  parseNext(html, baseUrl, currentUrl) {
    const doc = Park.html.parse(html);
    const candidates = [];
    const cc = doc.querySelector('[name="cc"]');
    if (cc) {
      const value = Park.html.unescape(text(cc));
      if (value && value.toLowerCase() !== 'fail') candidates.push(value);
    }
    const scriptMatch = /let\s+url\s*=\s*["']([^"']+)["']/.exec(html);
    if (scriptMatch && scriptMatch[1]) candidates.push(Park.html.unescape(scriptMatch[1]));
    for (const candidate of candidates) {
      let url;
      try { url = new URL(candidate, baseUrl); } catch (_) { continue; }
      if (!validSiteUrl(url.href)) continue;
      if (!url.pathname.startsWith('/m_sns/') && !url.pathname.startsWith('/short/') &&
          !url.pathname.startsWith('/film/') && url.pathname !== '/search') continue;
      if (url.href === currentUrl) continue;
      return url.href;
    }
    return null;
  },

  pageUrl,

  async feed(key, request = {}) {
    const page = Math.max(1, Math.floor(Number(request.page) || 1));
    const option = request.options?.category;
    let url;
    if (key === 'short') url = BASE + '/';
    else if (key === 'film') url = BASE + '/film';
    else if (key === 'category' || key === 'filmCategory') {
      const prefix = key === 'category' ? '/short/' : '/film/';
      const value = typeof option === 'string' ? option.trim() : '';
      if (value) {
        const selected = validSiteUrl(value.startsWith('/') ? value : '/' + value.replace(/^\/+/, ''));
        if (!selected || !selected.pathname.startsWith(prefix)) throw Park.error('CONFIG', '参数无效');
        url = selected.href;
      } else {
        url = key === 'category' ? BASE + '/' : BASE + '/film';
      }
    } else throw Park.error('CONFIG', '参数无效');

    if (request.cursor) {
      const cursor = validSiteUrl(request.cursor);
      if (!cursor || (!cursor.pathname.startsWith('/m_sns/') && !cursor.pathname.startsWith('/short/') &&
          !cursor.pathname.startsWith('/film/') && cursor.pathname !== '/search')) {
        throw Park.error('CONFIG', '分页链接无效');
      }
      url = cursor.href;
    } else if (page > 1) {
      // 原站只有游标翻页，没有可构造的页号参数。
      throw Park.error('CONFIG', '分页链接无效');
    }
    const {html, url: finalUrl} = await this.getPage(url);
    const items = this.parseCards(html, finalUrl);
    const next = this.parseNext(html, finalUrl, finalUrl);
    return {items, page, hasNext: !!next, cursor: next || undefined};
  },

  async search(request = {}) {
    const keyword = String(request.keyword || '').trim();
    if (!keyword) return {items: [], page: 1, hasNext: false};
    const page = Math.max(1, Math.floor(Number(request.page) || 1));
    let url;
    if (request.cursor) {
      const cursor = validSiteUrl(request.cursor);
      if (!cursor || (!cursor.pathname.startsWith('/m_sns/') && cursor.pathname !== '/search')) {
        throw Park.error('CONFIG', '分页链接无效');
      }
      url = cursor.href;
    } else {
      if (page > 1) throw Park.error('CONFIG', '分页链接无效');
      url = BASE + '/search?wd=' + encodeURIComponent(keyword);
    }
    const {html, url: finalUrl} = await this.getPage(url);
    const items = this.parseCards(html, finalUrl);
    const next = this.parseNext(html, finalUrl, finalUrl);
    return {items, page, hasNext: !!next, cursor: next || undefined};
  },

  async filterOptions(request) {
    if (request.scope !== 'feed') throw Park.error('CONFIG', '访问受限');
    const isFilm = request.feed === 'filmCategory';
    if (!['category', 'filmCategory'].includes(request.feed) || request.filter !== 'category') {
      throw Park.error('CONFIG', '访问受限');
    }
    const cached = isFilm ? filmCategoryCache : categoryCache;
    const cachedAt = isFilm ? filmCategoryCachedAt : categoryCachedAt;
    if (cached && Date.now() - cachedAt < CACHE_TTL) return cached;
    const {html, url} = await this.getPage(isFilm ? BASE + '/film' : BASE + '/');
    const doc = Park.html.parse(html);
    const values = [];
    const seen = new Set();
    const prefix = isFilm ? '/film/' : '/short/';
    for (const link of doc.querySelectorAll('#tablist a.van-tab, .van-tabs a.van-tab')) {
      let target;
      try { target = new URL(link.getAttribute('href') || '', url); } catch (_) { continue; }
      if (!validSiteUrl(target.href) || !target.pathname.startsWith(prefix)) continue;
      if (isFilm && target.pathname.startsWith('/film/home_actor_list')) continue;
      if (!/^\/film\/(?:home_list|home_category_list|label_related_list)\//.test(target.pathname) &&
          !/^\/short\/(?:home_category_list|label_related_list)\//.test(target.pathname)) continue;
      const label = text(link);
      if (!label || seen.has(target.pathname + target.search)) continue;
      seen.add(target.pathname + target.search);
      values.push({value: target.pathname + target.search, label: label.slice(0, 200)});
    }
    if (!values.length) throw Park.error('PARSE', '加载失败');
    const result = values.slice(0, 500);
    if (isFilm) { filmCategoryCache = result; filmCategoryCachedAt = Date.now(); }
    else { categoryCache = result; categoryCachedAt = Date.now(); }
    return result;
  },

  parseDetail(value, html, url, preview) {
    const id = String(value || '');
    const {kind} = splitId(id);
    const doc = Park.html.parse(html);
    const title = text(doc.querySelector('.player-box-side .module-title') ||
      doc.querySelector('.module-heading .module-title'));
    if (!title) throw Park.error('PARSE', '加载失败');
    let cover = '';
    if (preview?.id === id && preview.cover) cover = imageUrl(preview.cover, url);
    if (!cover) {
      const cards = this.parseCards(html, url);
      cover = cards.find((item) => item.id === id)?.cover || '';
    }
    const tags = [];
    const tagSeen = new Set();
    for (const link of doc.querySelectorAll('a.tag-link')) {
      const name = text(link);
      if (!name || tagSeen.has(name)) continue;
      tagSeen.add(name);
      tags.push({name, keyword: name});
    }
    const authors = [];
    const authorSeen = new Set();
    for (const node of doc.querySelectorAll('.actor_name')) {
      const name = text(node);
      if (!name || authorSeen.has(name)) continue;
      authorSeen.add(name);
      authors.push(name);
    }
    let workCode = '';
    if (kind === 'film') {
      const info = text(doc.querySelector('.player-box-side .module-item-in'));
      const match = /番号[：:]\s*([^\s]+)/.exec(info);
      if (match) workCode = match[1];
    }
    const related = this.parseCards(html, url).filter((item) => item.id !== id);
    return {
      id, title, cover, coverAspect: 16 / 9, url,
      description: '', authors, tags: tags.length ? [{namespace: '标签', label: '标签', tags}] : [],
      workCode, chapters: null, related,
    };
  },

  async detail(value, preview) {
    const id = String(value || '');
    const {kind, encoded} = splitId(id);
    const {html, url} = await this.getPage(BASE + '/' + kind + '/' + encoded);
    return this.parseDetail(id, html, url, preview);
  },

  parsePlayer(html, baseUrl) {
    // 播放器初始化脚本把 HLS 清单地址作为 iframe 的 url 参数；只接受 https 443 的公网地址。
    let candidate = '';
    const player = /(?:r13player|p2player)\.html\?url=([^\s"'<>]+)/i.exec(html);
    if (player) candidate = player[1].replace(/&amp;/g, '&');
    if (!candidate) {
      const match = /(https?:\/\/[^\s"'<>?]+?\.m3u8(?:\?[^\s"'<>]*)?)/i.exec(html);
      if (match) candidate = match[1].replace(/&amp;/g, '&');
    }
    if (!/^https?:\/\//i.test(candidate) && /^https?%3A/i.test(candidate)) {
      try { candidate = decodeURIComponent(candidate); } catch (_) { /* 保留原值 */ }
    }
    if (!candidate) throw Park.error('PARSE', '加载失败');
    try {
      const target = new URL(candidate);
      if (target.protocol !== 'https:' || target.username || target.password ||
          (target.port && target.port !== '443')) throw new Error();
      const parsed = Park.url.parse(target.href, baseUrl, [target.hostname]);
      if (!parsed) throw new Error();
      return parsed.href;
    } catch (_) { throw Park.error('PARSE', '加载失败'); }
  },

  async playableUrl(initial) {
    const normalize = (value) => {
      let target;
      try { target = new URL(value); } catch (_) { return ''; }
      if (target.protocol !== 'https:' || target.username || target.password || target.hash) return '';
      // 原生 HLS 只接受 443；站点偶尔会跳到非 443 的同路径，先尝试 443。
      if (target.port && target.port !== '443') target.port = '';
      const parsed = Park.url.parse(target.href, target.href, [target.hostname]);
      return parsed ? parsed.href : '';
    };
    let url = normalize(initial);
    if (!url) throw Park.error('PARSE', '加载失败');
    for (let attempt = 0; attempt < 3; attempt++) {
      const response = await this.http.get(url, {timeout: 15000, followRedirects: false});
      if (response.status >= 300 && response.status < 400) {
        const location = response.headers?.location || response.headers?.Location;
        if (!location) throw Park.error('PARSE', '加载失败');
        const next = normalize(new URL(location, url).href);
        if (!next || next === url) throw Park.error('PARSE', '加载失败');
        url = next;
        continue;
      }
      if (!response.ok) throw Park.error('PARSE', '加载失败');
      const body = String(response.body || '');
      if (!body.startsWith('#EXTM3U')) throw Park.error('PARSE', '加载失败');
      return url;
    }
    throw Park.error('PARSE', '加载失败');
  },

  async videos(value) {
    const id = String(value || '');
    const {kind, encoded} = splitId(id);
    const {html, url} = await this.getPage(BASE + '/' + kind + '/' + encoded);
    const stream = this.parsePlayer(html, url);
    const playable = await this.playableUrl(stream);
    return [{quality: 0, label: '原画', url: playable, format: 'hls', preferred: true}];
  },

  resolveContentLink(value) {
    let url;
    try { url = new URL(String(value || '')); } catch (_) { return null; }
    if (!validSiteUrl(url.href)) return null;
    const work = /^\/(short|film)\/([^/]+)\/?$/.exec(url.pathname);
    if (work && !['label_related_list', 'home_category_list'].includes(work[2])) {
      return {type: 'work', id: workId(work[1], work[2])};
    }
    if (url.pathname === '/' || url.pathname === '/film' || url.pathname === '/search' ||
        url.pathname.startsWith('/short/label_related_list/') ||
        url.pathname.startsWith('/short/home_category_list/') ||
        url.pathname.startsWith('/film/')) {
      return {type: 'search', url: url.href};
    }
    return null;
  },

  async searchLink(value, request = {}) {
    const url = validSiteUrl(String(value || ''));
    if (!url) throw Park.error('CONFIG', '链接无效');
    const page = Math.max(1, Math.floor(Number(request.page) || 1));
    let target = url.href;
    if (request.cursor) {
      const cursor = validSiteUrl(request.cursor);
      if (!cursor) throw Park.error('CONFIG', '分页链接无效');
      target = cursor.href;
    } else if (page > 1) {
      throw Park.error('CONFIG', '分页链接无效');
    }
    const {html, url: finalUrl} = await this.getPage(target);
    const next = this.parseNext(html, finalUrl, finalUrl);
    return {
      items: this.parseCards(html, finalUrl), page, hasNext: !!next,
      cursor: next || undefined,
    };
  },
});

})();
