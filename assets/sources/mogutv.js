(function () {
  'use strict';
/*
 * 蘑菇视频（[日期].mgsp6.today）站点插件。
 *
 * 站点是 SPA，公开接口主机每天会通过 DNS TXT 记录轮换：
 *   newh5.mgsp.me TXT -> base64(JSON {url:[...]})
 * 请求体需要 request_id + 签名，响应是 AES-128-CBC 加密的 Base64 JSON。
 * 这里实现了必要的签名、AES-CBC 解密（纯 JS，避免依赖运行时不存在的接口）
 * 和接口主机发现。所有站点业务规则都在本文件内。
 */

// ── 小工具：Base64 / UTF-8 ─────────────────────────────────────────
const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
function b64ToBytes(value) {
  const clean = String(value || '').replace(/[^A-Za-z0-9+/=]/g, '');
  const out = [];
  let buffer = 0, bits = 0;
  for (const ch of clean) {
    if (ch === '=') break;
    const digit = B64.indexOf(ch);
    if (digit < 0) continue;
    buffer = (buffer << 6) | digit;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out.push((buffer >> bits) & 255);
      buffer &= (1 << bits) - 1;
    }
  }
  return out;
}
function bytesToText(bytes) {
  let text = '';
  for (let i = 0; i < bytes.length; i += 8192) {
    text += String.fromCharCode.apply(null, bytes.slice(i, i + 8192));
  }
  return text;
}
function utf8Text(bytes) {
  try { return decodeURIComponent(escape(bytesToText(bytes))); }
  catch (_) { return bytesToText(bytes); }
}
function base64Text(value) {
  return utf8Text(b64ToBytes(value));
}

// ── 小工具：AES-128-CBC / PKCS#7 解密 ─────────────────────────────
const AES_SBOX = [
  0x63,0x7c,0x77,0x7b,0xf2,0x6b,0x6f,0xc5,0x30,0x01,0x67,0x2b,0xfe,0xd7,0xab,0x76,
  0xca,0x82,0xc9,0x7d,0xfa,0x59,0x47,0xf0,0xad,0xd4,0xa2,0xaf,0x9c,0xa4,0x72,0xc0,
  0xb7,0xfd,0x93,0x26,0x36,0x3f,0xf7,0xcc,0x34,0xa5,0xe5,0xf1,0x71,0xd8,0x31,0x15,
  0x04,0xc7,0x23,0xc3,0x18,0x96,0x05,0x9a,0x07,0x12,0x80,0xe2,0xeb,0x27,0xb2,0x75,
  0x09,0x83,0x2c,0x1a,0x1b,0x6e,0x5a,0xa0,0x52,0x3b,0xd6,0xb3,0x29,0xe3,0x2f,0x84,
  0x53,0xd1,0x00,0xed,0x20,0xfc,0xb1,0x5b,0x6a,0xcb,0xbe,0x39,0x4a,0x4c,0x58,0xcf,
  0xd0,0xef,0xaa,0xfb,0x43,0x4d,0x33,0x85,0x45,0xf9,0x02,0x7f,0x50,0x3c,0x9f,0xa8,
  0x51,0xa3,0x40,0x8f,0x92,0x9d,0x38,0xf5,0xbc,0xb6,0xda,0x21,0x10,0xff,0xf3,0xd2,
  0xcd,0x0c,0x13,0xec,0x5f,0x97,0x44,0x17,0xc4,0xa7,0x7e,0x3d,0x64,0x5d,0x19,0x73,
  0x60,0x81,0x4f,0xdc,0x22,0x2a,0x90,0x88,0x46,0xee,0xb8,0x14,0xde,0x5e,0x0b,0xdb,
  0xe0,0x32,0x3a,0x0a,0x49,0x06,0x24,0x5c,0xc2,0xd3,0xac,0x62,0x91,0x95,0xe4,0x79,
  0xe7,0xc8,0x37,0x6d,0x8d,0xd5,0x4e,0xa9,0x6c,0x56,0xf4,0xea,0x65,0x7a,0xae,0x08,
  0xba,0x78,0x25,0x2e,0x1c,0xa6,0xb4,0xc6,0xe8,0xdd,0x74,0x1f,0x4b,0xbd,0x8b,0x8a,
  0x70,0x3e,0xb5,0x66,0x48,0x03,0xf6,0x0e,0x61,0x35,0x57,0xb9,0x86,0xc1,0x1d,0x9e,
  0xe1,0xf8,0x98,0x11,0x69,0xd9,0x8e,0x94,0x9b,0x1e,0x87,0xe9,0xce,0x55,0x28,0xdf,
  0x8c,0xa1,0x89,0x0d,0xbf,0xe6,0x42,0x68,0x41,0x99,0x2d,0x0f,0xb0,0x54,0xbb,0x16,
];
const AES_INV = new Uint8Array(256);
for (let i = 0; i < 256; i++) AES_INV[AES_SBOX[i]] = i;
function aesMul(a, b) {
  let result = 0;
  while (b) {
    if (b & 1) result ^= a;
    a = ((a << 1) ^ (a & 0x80 ? 0x1b : 0)) & 0xff;
    b >>= 1;
  }
  return result;
}
function aesExpand(key) {
  const words = new Uint8Array(176);
  words.set(key);
  let rcon = 1;
  for (let i = 16; i < 176; i += 4) {
    let a = words[i - 4], b = words[i - 3], c = words[i - 2], d = words[i - 1];
    if (i % 16 === 0) {
      const old = a;
      a = AES_SBOX[b] ^ rcon;
      b = AES_SBOX[c];
      c = AES_SBOX[d];
      d = AES_SBOX[old];
      rcon = ((rcon << 1) ^ (rcon & 0x80 ? 0x1b : 0)) & 0xff;
    }
    words[i] = words[i - 16] ^ a;
    words[i + 1] = words[i - 15] ^ b;
    words[i + 2] = words[i - 14] ^ c;
    words[i + 3] = words[i - 13] ^ d;
  }
  return words;
}
function aesDecryptBlock(words, block) {
  const state = new Uint8Array(block);
  const addKey = (round) => {
    for (let i = 0; i < 16; i++) state[i] ^= words[round * 16 + i];
  };
  const invShiftRows = () => {
    const copy = state.slice();
    for (let row = 1; row < 4; row++) {
      for (let col = 0; col < 4; col++) state[row + 4 * col] = copy[row + 4 * ((col - row + 4) % 4)];
    }
  };
  const invSubBytes = () => {
    for (let i = 0; i < 16; i++) state[i] = AES_INV[state[i]];
  };
  const invMixColumns = () => {
    for (let col = 0; col < 4; col++) {
      const i = 4 * col, a = state[i], b = state[i + 1], c = state[i + 2], d = state[i + 3];
      state[i] = aesMul(a, 14) ^ aesMul(b, 11) ^ aesMul(c, 13) ^ aesMul(d, 9);
      state[i + 1] = aesMul(a, 9) ^ aesMul(b, 14) ^ aesMul(c, 11) ^ aesMul(d, 13);
      state[i + 2] = aesMul(a, 13) ^ aesMul(b, 9) ^ aesMul(c, 14) ^ aesMul(d, 11);
      state[i + 3] = aesMul(a, 11) ^ aesMul(b, 13) ^ aesMul(c, 9) ^ aesMul(d, 14);
    }
  };
  addKey(10);
  for (let round = 9; round >= 1; round--) {
    invShiftRows();
    invSubBytes();
    addKey(round);
    invMixColumns();
  }
  invShiftRows();
  invSubBytes();
  addKey(0);
  return state;
}
function aesCbcDecryptText(base64Cipher, keyText, ivText) {
  const key = new Uint8Array(keyText.length);
  const iv = new Uint8Array(ivText.length);
  for (let i = 0; i < key.length; i++) key[i] = keyText.charCodeAt(i);
  for (let i = 0; i < iv.length; i++) iv[i] = ivText.charCodeAt(i);
  const cipher = Uint8Array.from(b64ToBytes(base64Cipher));
  if (key.length !== 16 || iv.length !== 16 || !cipher.length || cipher.length % 16) return '';
  const words = aesExpand(key);
  const plain = new Uint8Array(cipher.length);
  let previous = iv;
  for (let offset = 0; offset < cipher.length; offset += 16) {
    const block = aesDecryptBlock(words, cipher.subarray(offset, offset + 16));
    for (let i = 0; i < 16; i++) plain[offset + i] = block[i] ^ previous[i];
    previous = cipher.subarray(offset, offset + 16);
  }
  let padding = plain[plain.length - 1];
  if (padding < 1 || padding > 16) return '';
  for (let i = plain.length - padding; i < plain.length; i++) if (plain[i] !== padding) return '';
  return utf8Text(plain.subarray(0, plain.length - padding));
}

// ── 接口签名与主机发现 ─────────────────────────────────────────────
const SIGN_SECRET = 'xxxxxx5200';
let responseCipher = null;
const API_HOST_RECORD = 'newh5.mgsp.me';
const DOH_SOURCES = [
  'https://dns.alidns.com/resolve?name=' + API_HOST_RECORD + '&short=true&type=16',
  'https://dns.google/resolve?name=' + API_HOST_RECORD + '&type=TXT',
  'https://cloudflare-dns.com/dns-query?name=' + API_HOST_RECORD + '&type=TXT',
];
let apiBaseCache = null;
let apiBaseCachedAt = 0;
let initCache = null;
let initCachedAt = 0;
let typeCache = null;
let typeCachedAt = 0;
let labelCache = null;
let labelCachedAt = 0;
const CACHE_TTL = 10 * 60 * 1000;

function cleanTxt(value) {
  let text = String(value || '').trim().replace(/^"+|"+$/g, '');
  // DNS TXT 可能被拆成多段。
  text = text.replace(/"\s+"/g, '');
  return text;
}
function decodeHostPayload(text) {
  let json;
  try { json = JSON.parse(base64Text(cleanTxt(text))); }
  catch (_) { return []; }
  if (!json || !Array.isArray(json.url)) return [];
  return json.url.filter((item) => typeof item === 'string');
}
function dohValue(value) {
  if (Array.isArray(value)) return value.length ? value[0] : '';
  if (value && Array.isArray(value.Answer)) {
    const item = value.Answer.find((entry) => entry && typeof entry.data === 'string');
    return item ? item.data : '';
  }
  return '';
}
function validImageUrl(value, base) {
  try {
    const url = new URL(value, base || undefined);
    if (url.protocol !== 'https:' || url.username || url.password || url.hash) return '';
    if (!/^[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?\.[a-z]{2,}$/i.test(url.hostname)) return '';
    if (/(?:^|\.)(?:localhost|local)$/i.test(url.hostname)) return '';
    if (url.port && (Number(url.port) < 1024 || Number(url.port) > 65535)) return '';
    return url.href;
  } catch (_) { return ''; }
}
function validPublicHttps(value) {
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:' || url.username || url.password || url.port || url.hash) return null;
    const parsed = Park.url.parse(url.href, url.href, [url.hostname]);
    return parsed ? parsed.href.replace(/\/+$/, '') : null;
  } catch (_) { return null; }
}

Park.register({
  i18n: {
    'zh-Hant': {
      '蘑菇视频': '蘑菇視頻',
      '成人视频，支持分类、标签、搜索和原画 HLS 播放': '成人影片，支援分類、標籤、搜尋和原畫 HLS 播放',
      '站点接口不可用，请稍后重试': '站點介面無法使用，請稍後重試',
    },
    ja: {
      '蘑菇视频': '蘑菇動画',
      '成人视频，支持分类、标签、搜索和原画 HLS 播放': '成人向け動画。カテゴリ、タグ、検索、オリジナル HLS 再生に対応',
      '站点接口不可用，请稍后重试': 'サイトの API を利用できません。しばらくしてから再試行してください',
    },
    ko: {
      '蘑菇视频': '모구 비디오',
      '成人视频，支持分类、标签、搜索和原画 HLS 播放': '성인 동영상. 분류, 태그, 검색 및 원본 HLS 재생 지원',
      '站点接口不可用，请稍后重试': '사이트 API를 사용할 수 없습니다. 잠시 후 다시 시도하세요',
    },
    en: {
      '蘑菇视频': 'Mogu Video',
      '成人视频，支持分类、标签、搜索和原画 HLS 播放': 'Adult videos with categories, tags, search and original-quality HLS playback',
      '站点接口不可用，请稍后重试': 'The site API is unavailable. Please try again later',
    },
    es: {
      '蘑菇视频': 'Mogu Video',
      '成人视频，支持分类、标签、搜索和原画 HLS 播放': 'Vídeos para adultos con categorías, etiquetas, búsqueda y reproducción HLS en calidad original',
      '站点接口不可用，请稍后重试': 'La API del sitio no está disponible. Inténtalo de nuevo más tarde',
    },
    ru: {
      '蘑菇视频': 'Mogu Video',
      '成人视频，支持分类、标签、搜索和原画 HLS 播放': 'Видео для взрослых с категориями, тегами, поиском и HLS в исходном качестве',
      '站点接口不可用，请稍后重试': 'API сайта недоступен. Повторите попытку позже',
    },
    ar: {
      '蘑菇视频': 'Mogu Video',
      '成人视频，支持分类、标签、搜索和原画 HLS 播放': 'فيديوهات للبالغين مع التصنيفات والوسوم والبحث وتشغيل HLS بالجودة الأصلية',
      '站点接口不可用，请稍后重试': 'واجهة الموقع غير متاحة. يرجى المحاولة لاحقًا',
    },
  },
  key: 'mogutv',
  name: '蘑菇视频',
  version: '0.0.3',
  minAppVersion: '0.17.5',
  type: 'video',
  category: 'adult',
  color: '#F59E0B',
  language: 'zh',
  description: '成人视频，支持分类、标签、搜索和原画 HLS 播放',
  homepage: 'https://01mg.vip',
  domains: ['mgsp6.today', 'mgsp.me', 'jzzxtg.com'],
  network: {mode: 'native', vpnHint: true},
  media: {mode: 'native', scope: 'session', origin: 'https://mgsp6.today'},
  imageDecrypt: {type: 'aes-cbc-file'},
  linkPatterns: ['(?:[a-z0-9-]+\\.)?mgsp6\\.today/video/(\\d+)(?:[?#]|$)'],
  idPattern: '^\\d{1,10}$',
  idExample: '229253',
  defaultFeed: 'latest',
  feeds: [
    {key: 'latest', label: '最新'},
    {key: 'categories', label: '分类', options: [
      {key: 'type', label: '分类', type: 'multi', default: [], dynamic: true, values: []},
    ]},
    {key: 'tags', label: '标签', options: [
      {key: 'label', label: '标签', type: 'multi', default: [], dynamic: true, values: []},
    ]},
  ],
  searchHint: '搜索视频标题或关键词',

  async apiHost() {
    if (apiBaseCache && Date.now() - apiBaseCachedAt < CACHE_TTL) return apiBaseCache;
    const saved = this.store.get('apiBase', '');
    const savedAt = Number(this.store.get('apiBaseAt', 0)) || 0;
    if (saved && Date.now() - savedAt < CACHE_TTL) {
      const checked = validPublicHttps(saved);
      if (checked) { apiBaseCache = checked; apiBaseCachedAt = savedAt; return checked; }
    }
    const candidates = [];
    const add = (value) => {
      const url = validPublicHttps(value);
      if (url && !candidates.includes(url)) candidates.push(url);
    };
    for (const source of DOH_SOURCES) {
      try {
        const response = await this.http.get(source, {
          timeout: 10000, headers: {Accept: 'application/dns-json'}, followRedirects: true,
        });
        if (!response.ok) continue;
        let value;
        try { value = response.json(); } catch (_) { value = response.body; }
        let text;
        if (typeof value === 'string') {
          try { value = JSON.parse(value); } catch (_) { /* plain text */ }
          text = typeof value === 'string' ? value : dohValue(value);
        } else {
          text = dohValue(value);
        }
        for (const item of decodeHostPayload(text)) add(item);
        if (candidates.length) break;
      } catch (_) { /* 换下一个 DoH 来源 */ }
    }
    // DoH 全部不可用时，尝试当前已知的接口域名；仍会先 ping 再使用。
    if (!candidates.length) add('https://newapi.jzzxtg.com');
    if (!candidates.length) throw Park.error('NETWORK', '站点接口不可用，请稍后重试');
    for (const candidate of candidates) {
      try {
        const ping = await this.http.get(candidate + '/util/ping', {timeout: 8000});
        if (ping.ok && /ok/i.test(String(ping.body || ''))) {
          apiBaseCache = candidate;
          apiBaseCachedAt = Date.now();
          this.store.set('apiBase', candidate);
          this.store.set('apiBaseAt', apiBaseCachedAt);
          return candidate;
        }
      } catch (_) { /* 尝试下一个接口地址 */ }
    }
    throw Park.error('NETWORK', '站点接口不可用，请稍后重试');
  },

  async api(path, params = {}) {
    const call = async () => {
      const base = await this.apiHost();
      if (!responseCipher) {
        const hash = await Park.crypto.md5Hex(SIGN_SECRET);
        responseCipher = [hash.slice(0, 16), hash.slice(16, 32)];
      }
      const requestId = await Park.crypto.uuid();
      const innerSign = await Park.crypto.md5Hex(requestId + SIGN_SECRET);
      const sign = await Park.crypto.md5Hex(innerSign + SIGN_SECRET);
      const uuid = await Park.crypto.uuid();
      const response = await this.http.post(base + path, {
        timeout: 20000,
        headers: {'Content-Type': 'application/json'},
        json: {
          app_id: '1', version: '2.0.0', device_info: 'h5',
          request_id: requestId, sign, uuid,
          ...params,
        },
      });
      if (!response.ok) throw Park.error('HTTP', 'HTTP {status}', {params: {status: response.status}, status: response.status});
      const body = String(response.body || '').trim();
      if (!body) throw Park.error('PARSE', '加载失败');
      let payload;
      if (body.startsWith('{')) payload = JSON.parse(body);
      else {
        const text = aesCbcDecryptText(body, responseCipher[0], responseCipher[1]);
        if (!text) throw Park.error('PARSE', '加载失败');
        payload = JSON.parse(text);
      }
      if (!payload || typeof payload !== 'object') throw Park.error('PARSE', '加载失败');
      if (payload.code !== 200) {
        if (payload.code === 422) throw Park.error('CONFIG', '筛选参数无效');
        throw Park.error('HTTP', 'HTTP {status}', {params: {status: payload.code ?? 0}, status: payload.code ?? 0});
      }
      return payload.data;
    };
    try {
      return await call();
    } catch (error) {
      // 接口主机可能轮换；网络请求失败时清掉缓存重新发现一次。
      if (error && (error.code === 'NETWORK' || error.code === 'TIMEOUT')) {
        apiBaseCache = null;
        apiBaseCachedAt = 0;
        try { this.store.set('apiBaseAt', 0); } catch (_) {}
        return await call();
      }
      throw error;
    }
  },

  async init() {
    if (initCache && Date.now() - initCachedAt < CACHE_TTL) return initCache;
    const data = await this.api('/api/v2/init', {});
    const domains = Array.isArray(data?.photo_domain) ? data.photo_domain : [];
    const photo = domains.map((item) => validImageUrl(item)).find(Boolean) || null;
    initCache = {photoDomain: photo};
    initCachedAt = Date.now();
    return initCache;
  },

  async photoDomain() {
    const data = await this.init();
    if (!data.photoDomain) throw Park.error('PARSE', '加载失败');
    return data.photoDomain.replace(/\/+$/, '');
  },

  async coverUrl(value) {
    if (!value || typeof value !== 'string') return '';
    if (/^https:\/\//i.test(value)) return validImageUrl(value);
    const base = await this.photoDomain();
    return validImageUrl(value.replace(/^\/+/, ''), base + '/');
  },

  duration(value) {
    const seconds = Number(value);
    if (!Number.isFinite(seconds) || seconds <= 0) return '';
    const total = Math.floor(seconds);
    const h = Math.floor(total / 3600);
    const m = Math.floor((total % 3600) / 60);
    const s = total % 60;
    const pad = (n) => String(n).padStart(2, '0');
    return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${m}:${pad(s)}`;
  },

  pageUrl(id) {
    const now = new Date(Date.now() + 8 * 3600 * 1000);
    const date = now.toISOString().slice(0, 10).replace(/-/g, '');
    return `https://${date}.mgsp6.today/video/${id}`;
  },

  validId(value) {
    const id = String(value || '').trim();
    if (!/^\d{1,10}$/.test(id) || Number(id) <= 0) throw Park.error('NOT_FOUND', '内容不存在');
    return id;
  },

  async item(raw) {
    if (!raw || raw.id == null) return null;
    const id = String(raw.id);
    let cover = '';
    try { cover = await this.coverUrl(raw.cover); } catch (_) { cover = ''; }
    return {
      id,
      title: String(raw.title || '').trim(),
      cover,
      coverAspect: 16 / 9,
      duration: this.duration(raw.duration),
      views: Number.isFinite(Number(raw.views)) ? Number(raw.views) : undefined,
    };
  },

  async items(list) {
    const result = [];
    const seen = new Set();
    for (const raw of Array.isArray(list) ? list : []) {
      const item = await this.item(raw);
      if (!item || !item.title || seen.has(item.id)) continue;
      seen.add(item.id);
      result.push(item);
    }
    return result;
  },

  async filterOptions(request) {
    if (request.scope !== 'feed') throw Park.error('CONFIG', '访问受限');
    if (request.filter === 'type') {
      if (typeCache && Date.now() - typeCachedAt < CACHE_TTL) return typeCache;
      const data = await this.api('/api/v2/vod/type', {});
      const values = [];
      const seen = new Set();
      const walk = (nodes, path) => {
        for (const node of Array.isArray(nodes) ? nodes : []) {
          if (!node || node.id == null) continue;
          const name = String(node.name || '').trim();
          const children = Array.isArray(node.child) ? node.child : [];
          const nextPath = path ? path + ' / ' + name : name;
          if (children.length) walk(children, nextPath);
          else if (name && !seen.has(String(node.id))) {
            seen.add(String(node.id));
            values.push({value: String(node.id), label: nextPath.slice(0, 200)});
          }
        }
      };
      walk(data?.list, '');
      if (!values.length) throw Park.error('PARSE', '加载失败');
      typeCache = values.slice(0, 500);
      typeCachedAt = Date.now();
      return typeCache;
    }
    if (request.filter === 'label') {
      if (labelCache && Date.now() - labelCachedAt < CACHE_TTL) return labelCache;
      const data = await this.api('/api/v2/vodlabel/all', {});
      const values = [];
      const seen = new Set();
      for (const node of Array.isArray(data?.list) ? data.list : []) {
        const id = String(node?.id ?? '');
        const name = String(node?.name || '').trim();
        if (!/^\d+$/.test(id) || !name || seen.has(id)) continue;
        seen.add(id);
        values.push({value: id, label: name});
      }
      if (!values.length) throw Park.error('PARSE', '加载失败');
      labelCache = values.slice(0, 500);
      labelCachedAt = Date.now();
      return labelCache;
    }
    throw Park.error('CONFIG', '访问受限');
  },

  async feed(key, request = {}) {
    const page = Math.max(1, Math.floor(Number(request.page) || 1));
    const limit = 20;
    const params = {page, limit, order: '-id'};
    const values = (value) => Array.isArray(value) ? value : (value == null || value === '' ? [] : [value]);
    if (key === 'latest') {
      // 默认最新
    } else if (key === 'categories') {
      const types = values(request.options?.type).map(String).filter((id) => /^\d+$/.test(id));
      if (types.length) params.types = types.join(',');
    } else if (key === 'tags') {
      const labels = values(request.options?.label).map(String).filter((id) => /^\d+$/.test(id));
      if (labels.length) params.labels = labels.join(',');
    } else {
      throw Park.error('CONFIG', '参数无效');
    }
    const data = await this.api('/api/v2/vod/list', params);
    const items = await this.items(data?.list);
    const total = Number(data?.total);
    const hasNext = Number.isFinite(total) && total > 0 ? page * limit < total : items.length >= limit;
    return {items, page, total: Number.isFinite(total) ? total : undefined, hasNext};
  },

  async search(request = {}) {
    const keyword = String(request.keyword || '').trim();
    if (!keyword) return {items: [], page: 1, hasNext: false};
    const page = Math.max(1, Math.floor(Number(request.page) || 1));
    const limit = 20;
    const data = await this.api('/api/v2/vod/clever', {page, limit, wd: keyword});
    const items = await this.items(data?.list);
    const total = Number(data?.total);
    const hasNext = Number.isFinite(total) && total > 0 ? page * limit < total : items.length >= limit;
    return {items, page, total: Number.isFinite(total) ? total : undefined, hasNext};
  },


  async comments(value, options = {}) {
    const id = this.validId(value);
    if (options.sort && options.sort !== 'default') throw Park.error('UNSUPPORTED', '评论暂不支持此操作');
    if (options.parentId != null && String(options.parentId) !== '' && String(options.parentId) !== '0') {
      throw Park.error('UNSUPPORTED', '此内容暂不支持评论');
    }
    const page = Math.max(1, Math.floor(Number(options.page) || 1));
    const limit = 20;
    const data = await this.api('/api/v2/vod/comment/list', {vod_id: Number(id), page, limit});
    const rows = Array.isArray(data?.list) ? data.list : [];
    const items = [];
    const seen = new Set();
    for (const raw of rows) {
      if (!raw || raw.id == null) continue;
      const commentId = String(raw.id);
      if (seen.has(commentId)) continue;
      const text = String(raw.comment || '');
      if (!text.trim()) continue;
      let avatar = '';
      if (raw.user?.avatar) {
        try { avatar = await this.coverUrl(String(raw.user.avatar)); } catch (_) { avatar = ''; }
      }
      const item = {
        id: commentId,
        author: {name: String(raw.user?.name || ''), ...(avatar ? {avatar} : {})},
        body: Park.comments.text(text),
        date: Number.isFinite(Number(raw.created_at)) && Number(raw.created_at) > 0
          ? new Date(Number(raw.created_at) * 1000).toISOString() : '',
        likes: Number.isFinite(Number(raw.count)) && Number(raw.count) >= 0 ? Number(raw.count) : undefined,
      };
      if (raw.pid && Number(raw.pid) > 0) item.parentId = String(raw.pid);
      seen.add(commentId);
      items.push(item);
    }
    const total = Number(data?.total);
    return {
      items, page,
      total: Number.isFinite(total) ? total : undefined,
      hasNext: Number.isFinite(total) && total > page * limit,
    };
  },

  async danmaku(value, options = {}) {
    const id = this.validId(value);
    const data = await this.api('/api/v2/video/danmaku/list', {vod_id: Number(id), type: 1, video_type: 1});
    const rows = Array.isArray(data?.list) ? data.list : [];
    const items = [];
    const seen = new Set();
    for (const raw of rows) {
      if (!raw || raw.id == null) continue;
      const text = String(raw.content || '').trim();
      const time = Number(raw.time);
      if (!text || !Number.isFinite(time) || time < 0) continue;
      const key = String(raw.id);
      if (seen.has(key)) continue;
      seen.add(key);
      const like = Number(raw.like_count);
      items.push({id: key, time, text, ...(Number.isFinite(like) && like >= 0 ? {likes: like} : {})});
    }
    items.sort((a, b) => a.time - b.time || a.id.localeCompare(b.id));
    return {items};
  },

  async detail(value) {
    const id = this.validId(value);
    const info = await this.api('/api/v2/vod/info', {id: Number(id)});
    if (!info || info.id == null) throw Park.error('NOT_FOUND', '内容不存在');
    let cover = '';
    try { cover = await this.coverUrl(info.cover); } catch (_) { cover = ''; }
    const tags = [];
    const seen = new Set();
    for (const tag of Array.isArray(info.labels) ? info.labels : []) {
      const name = String(tag?.name || '').trim();
      if (!name || seen.has(name)) continue;
      seen.add(name);
      tags.push({name, keyword: name});
    }
    const created = Number(info.created_at);
    return {
      id,
      title: String(info.title || '').trim(),
      cover,
      coverAspect: 16 / 9,
      url: this.pageUrl(id),
      description: '',
      duration: this.duration(info.duration),
      views: Number.isFinite(Number(info.views)) ? Number(info.views) : undefined,
      uploaded: Number.isFinite(created) && created > 0 ? Park.utils.formatDate(created) : '',
      workCode: typeof info.nubmer === 'string' ? info.nubmer.trim() : '',
      authors: [],
      tags: tags.length ? [{namespace: '标签', label: '标签', tags}] : [],
      chapters: null,
      related: [],
      commentsAvailable: true,
    };
  },

  async videos(value) {
    const id = this.validId(value);
    const info = await this.api('/api/v2/vod/info', {id: Number(id)});
    if (!info || info.id == null) throw Park.error('NOT_FOUND', '内容不存在');
    const hlsType = typeof info.hls_type === 'string' && info.hls_type ? info.hls_type : 'vodhls';
    let lines = [];
    try {
      const data = await this.api('/api/v2/line', {id: Number(info.line_id) || 1});
      lines = Array.isArray(data?.list) ? data.list : [];
    } catch (_) { lines = []; }
    if (!lines.length) lines = [{id: Number(info.line_id) || 1, name: '默认线路'}];
    const preferred = Number(info.line_id) || 1;
    lines = lines.filter((line) => line && line.id != null).sort((a, b) =>
      (Number(b.id) === preferred ? 1 : 0) - (Number(a.id) === preferred ? 1 : 0));
    const candidates = [];
    const seen = new Set();
    for (const line of lines) {
      if (typeof line.m3u8_url === 'string' && line.m3u8_url) {
        try {
          const mediaHost = new URL(line.m3u8_url);
          if (mediaHost.protocol !== 'https:' || (mediaHost.port && mediaHost.port !== '443')) continue;
        } catch (_) { continue; }
      }
      let data;
      try {
        data = await this.api('/api/v2/vod/playurl', {
          vod_id: Number(id), hls_type: hlsType, line_id: Number(line.id),
        });
      } catch (_) { continue; }
      const raw = typeof data?.play_url === 'string' ? data.play_url.trim() : '';
      if (!raw) continue;
      let url;
      try {
        const parsed = new URL(raw);
        // 原生 HLS 播放只允许 443 端口的公网 HTTPS 地址；非 443 的线路不能交给原生播放器。
        if (parsed.protocol !== 'https:' || parsed.username || parsed.password || parsed.hash ||
            (parsed.port && parsed.port !== '443')) continue;
        url = Park.url.parse(raw, raw, [parsed.hostname])?.href || '';
      } catch (_) { url = ''; }
      if (!url || seen.has(url)) continue;
      seen.add(url);
      candidates.push(url);
    }
    const streams = [];
    for (const url of candidates) {
      // 清单里的密钥和分片也必须是 443；否则框架会在读取分片时拒绝。
      let compatible = false;
      try {
        const manifest = await this.http.get(url, {timeout: 12000});
        if (manifest.ok) {
          const lines2 = String(manifest.body || '').split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
          const uris = [];
          for (const line of lines2) {
            if (line.startsWith('#EXT-X-KEY') || line.startsWith('#EXT-X-MAP')) {
              const match = /URI="([^"]+)"/.exec(line);
              if (match) uris.push(match[1]);
            } else if (!line.startsWith('#')) {
              if (line.startsWith('#EXT-X-STREAM-INF')) continue;
              uris.push(line);
            }
          }
          if (uris.length) {
            compatible = uris.every((item) => {
              try {
                const parsed = new URL(item, url);
                return parsed.protocol === 'https:' && (!parsed.port || parsed.port === '443') &&
                  !parsed.username && !parsed.password;
              } catch (_) { return false; }
            });
          }
        }
      } catch (_) { compatible = false; }
      if (compatible) streams.push(url);
    }
    if (!streams.length) throw Park.error('UNSUPPORTED', '该媒体暂不支持，请在原站打开');
    return streams.map((url, index) => ({
      quality: 0, label: '原画', url, format: 'hls', preferred: index === 0,
    }));
  },

  webVideo(value) {
    const id = this.validId(value);
    return {
      url: this.pageUrl(id),
      navigationDomains: ['mgsp6.today', 'mgsp.me', 'jzzxtg.com'],
      frameDomains: [],
    };
  },

  resolveContentLink(value) {
    let url;
    try { url = new URL(String(value || '')); } catch (_) { return null; }
    if (url.protocol !== 'https:' || url.username || url.password || url.port) return null;
    const host = url.hostname.toLowerCase();
    if (host !== 'mgsp6.today' && !host.endsWith('.mgsp6.today')) return null;
    const match = /^\/video\/(\d{1,10})\/?$/.exec(url.pathname);
    return match ? {type: 'work', id: match[1]} : null;
  },
});

})();
