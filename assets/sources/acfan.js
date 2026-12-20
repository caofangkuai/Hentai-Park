(function () {
  'use strict';
/*
 * AcFan 社区帖子插件。
 *
 * acfan.com 是导航入口，会跳转到不断更换的导航域名；导航域名上的
 * /web/new/address/api/list/{随机串} 会列出当前可用的 H5 / 网站版线路。
 * 插件每次从主域重新读取最新线路，不依赖固定线路域名；线路共享的
 * `**.work` 后缀由 domains 放行。线路提供公开的社区帖子接口和 m3u8
 * 解析接口，不需要账号。接口地址和线路都在本插件内发现、校验并缓存。
 */
const ENTRY = 'https://acfan.com';
const NAV_CACHE_TTL = 60 * 60 * 1000;
const ORIGIN_CACHE_TTL = 30 * 60 * 1000;
let memoryOrigin = null, memoryOriginAt = 0, memoryKind = null;
let acPublicKeyCache = null, acGuestCache = null;

function formatDuration(value) {
  const seconds = Number(value);
  if (!Number.isFinite(seconds) || seconds <= 0) return '';
  const total = Math.floor(seconds);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const sec = total % 60;
  const pad = (n) => String(n).padStart(2, '0');
  return h > 0 ? h + ':' + pad(m) + ':' + pad(sec) : m + ':' + pad(sec);
}
function isoDate(value) {
  const text = String(value || '').trim();
  if (!text) return '';
  const local = /^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2}:\d{2})(?:\.\d+)?$/.exec(text);
  if (local) return local[1] + 'T' + local[2] + '+08:00';
  if (/^\d{4}-\d{2}-\d{2}T/.test(text)) {
    const time = Date.parse(text);
    return Number.isFinite(time) ? new Date(time).toISOString() : '';
  }
  return '';
}
function validOrigin(value, allowPort = false) {
  try {
    const url = new URL(String(value || ''));
    if (url.protocol !== 'https:' || url.username || url.password || url.hash) return null;
    if (url.port && (!allowPort || Number(url.port) < 1024 || Number(url.port) > 65535)) return null;
    if (!/^[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?\.[a-z]{2,}$/i.test(url.hostname)) return null;
    const parsed = Park.url.parse(url.href.replace(/\/+$/, '') + '/', url.href, [url.hostname]);
    if (!parsed) return null;
    return parsed.origin;
  } catch (_) { return null; }
}
function publicUrl(base, path) {
  try {
    if (!path) return '';
    const raw = String(path).trim();
    let url;
    if (/^https?:\/\//i.test(raw)) url = new URL(raw);
    else {
      const root = new URL(base);
      if (root.protocol !== 'https:' || root.username || root.password || root.port) return '';
      url = new URL(raw.replace(/^\/+/, ''), root.href.replace(/\/+$/, '') + '/');
    }
    if (url.protocol !== 'https:' || url.username || url.password || url.port || url.hash) return '';
    if (!/^[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?\.[a-z]{2,}$/i.test(url.hostname)) return '';
    if (/(?:^|\.)(?:localhost|local)$/i.test(url.hostname)) return '';
    return url.href;
  } catch (_) { return ''; }
}
function imageUrls(raw, cdn) {
  const paths = Array.isArray(raw?.authDynamicImg) && raw.authDynamicImg.length
    ? raw.authDynamicImg : (Array.isArray(raw?.dynamicImg) ? raw.dynamicImg : []);
  const result = [];
  const seen = new Set();
  for (const path of paths) {
    const url = publicUrl(cdn, path);
    if (url && !seen.has(url)) { seen.add(url); result.push(url); }
  }
  return result;
}
function videoPreview(raw, cdn) {
  const video = raw?.video;
  if (!video) return '';
  const paths = Array.isArray(video.authCoverImg) && video.authCoverImg.length
    ? video.authCoverImg : (Array.isArray(video.coverImg) ? video.coverImg : []);
  for (const path of paths) {
    const url = publicUrl(cdn, path);
    if (url) return url;
  }
  return '';
}
function videoDecodeUrl(origin, video, domain) {
  try {
    if (!video || typeof video.videoUrl !== 'string' || !video.videoUrl) return '';
    const params = new URLSearchParams();
    params.set('path', video.videoUrl);
    params.set('auth_key', String(video.authKey || ''));
    if (domain) params.set('domain', domain);
    const url = new URL('/api/m3u8/public/decode/authPath?' + params.toString(), origin);
    if (url.protocol !== 'https:' || url.username || url.password || url.port) return '';
    return url.href;
  } catch (_) { return ''; }
}
function cdnDomains(raw) {
  const result = [];
  const seen = new Set();
  for (const row of Array.isArray(raw?.video?.cdnList) ? raw.video.cdnList : []) {
    if (!row || row.status === false) continue;
    const origin = validOrigin(row.domain);
    if (!origin || seen.has(origin)) continue;
    seen.add(origin);
    result.push(origin);
  }
  return result;
}
function tagsOf(raw) {
  const names = [];
  const seen = new Set();
  for (const tag of Array.isArray(raw?.coteries) ? raw.coteries : []) {
    const name = String(tag?.name || '').trim();
    if (!name || seen.has(name)) continue;
    seen.add(name);
    names.push(name);
  }
  return names;
}
function validId(value) {
  const id = String(value ?? '').trim();
  if (!/^\d{1,12}$/.test(id) || Number(id) <= 0) throw Park.error('NOT_FOUND', '内容不存在');
  return id;
}

// ── 评论所需：AcFan 的游客票据、请求签名与响应解密 ─────────────────
const ACFAN_APP_VERSION = '2.0.0';
const ACFAN_REQUEST_SECRET = 'aB3!k9$zL2@mQ8#xV5^nY7*pW1(jH4&';
const ACFAN_B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

function acB64ToBytes(value) {
  const clean = String(value || '').replace(/[^A-Za-z0-9+/=]/g, '');
  const out = [];
  let buffer = 0, bits = 0;
  for (const ch of clean) {
    if (ch === '=') break;
    const digit = ACFAN_B64.indexOf(ch);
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
function acBytesToB64(bytes) {
  let out = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const a = bytes[i] || 0, b = i + 1 < bytes.length ? bytes[i + 1] : 0, c = i + 2 < bytes.length ? bytes[i + 2] : 0;
    out += ACFAN_B64[a >> 2] + ACFAN_B64[((a & 3) << 4) | (b >> 4)];
    out += i + 1 < bytes.length ? ACFAN_B64[((b & 15) << 2) | (c >> 6)] : '=';
    out += i + 2 < bytes.length ? ACFAN_B64[c & 63] : '=';
  }
  return out;
}
function acBytesToText(bytes) {
  let text = '';
  for (let i = 0; i < bytes.length; i += 8192) text += String.fromCharCode.apply(null, bytes.slice(i, i + 8192));
  return text;
}
function acUtf8Text(bytes) {
  try { return new TextDecoder().decode(new Uint8Array(bytes)); }
  catch (_) { return acBytesToText(bytes); }
}
function acUtf8Bytes(text) {
  return Array.from(new TextEncoder().encode(String(text || '')));
}
function acHex(bytes) {
  return bytes.map((b) => (b & 255).toString(16).padStart(2, '0')).join('');
}
function acStableStringify(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value ?? '');
  if (Array.isArray(value)) return '[' + value.map(acStableStringify).join(',') + ']';
  return '{' + Object.keys(value).sort().map((key) => JSON.stringify(key) + ':' + acStableStringify(value[key])).join(',') + '}';
}
function acFirstImage(value) {
  if (!Array.isArray(value) || !value.length) return '';
  const first = value[0];
  if (typeof first === 'string') return first;
  return first?.url || first?.assetUrl || first?.src || '';
}

// AES-128-CBC / PKCS#7，只用于解密评论接口的 encData。
const ACFAN_AES_SBOX = [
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
const ACFAN_AES_INV = new Uint8Array(256);
for (let i = 0; i < 256; i++) ACFAN_AES_INV[ACFAN_AES_SBOX[i]] = i;
function acAesMul(a, b) {
  let result = 0;
  while (b) {
    if (b & 1) result ^= a;
    a = ((a << 1) ^ (a & 0x80 ? 0x1b : 0)) & 0xff;
    b >>= 1;
  }
  return result;
}
function acAesExpand(key) {
  const words = new Uint8Array(176);
  words.set(key);
  let rcon = 1;
  for (let i = 16; i < 176; i += 4) {
    let a = words[i - 4], b = words[i - 3], c = words[i - 2], d = words[i - 1];
    if (i % 16 === 0) {
      const old = a;
      a = ACFAN_AES_SBOX[b] ^ rcon;
      b = ACFAN_AES_SBOX[c];
      c = ACFAN_AES_SBOX[d];
      d = ACFAN_AES_SBOX[old];
      rcon = ((rcon << 1) ^ (rcon & 0x80 ? 0x1b : 0)) & 0xff;
    }
    words[i] = words[i - 16] ^ a;
    words[i + 1] = words[i - 15] ^ b;
    words[i + 2] = words[i - 14] ^ c;
    words[i + 3] = words[i - 13] ^ d;
  }
  return words;
}
function acAesDecryptBlock(words, block) {
  const state = new Uint8Array(block);
  const addKey = (round) => { for (let i = 0; i < 16; i++) state[i] ^= words[round * 16 + i]; };
  const invShiftRows = () => {
    const copy = state.slice();
    for (let row = 1; row < 4; row++) for (let col = 0; col < 4; col++) state[row + 4 * col] = copy[row + 4 * ((col - row + 4) % 4)];
  };
  const invSubBytes = () => { for (let i = 0; i < 16; i++) state[i] = ACFAN_AES_INV[state[i]]; };
  const invMixColumns = () => {
    for (let col = 0; col < 4; col++) {
      const i = 4 * col, a = state[i], b = state[i + 1], c = state[i + 2], d = state[i + 3];
      state[i] = acAesMul(a, 14) ^ acAesMul(b, 11) ^ acAesMul(c, 13) ^ acAesMul(d, 9);
      state[i + 1] = acAesMul(a, 9) ^ acAesMul(b, 14) ^ acAesMul(c, 11) ^ acAesMul(d, 13);
      state[i + 2] = acAesMul(a, 13) ^ acAesMul(b, 9) ^ acAesMul(c, 14) ^ acAesMul(d, 11);
      state[i + 3] = acAesMul(a, 11) ^ acAesMul(b, 13) ^ acAesMul(c, 9) ^ acAesMul(d, 14);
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
function acAesCbcDecryptText(base64Cipher, keyText, ivText) {
  const key = new Uint8Array(keyText.length);
  const iv = new Uint8Array(ivText.length);
  for (let i = 0; i < key.length; i++) key[i] = keyText.charCodeAt(i);
  for (let i = 0; i < iv.length; i++) iv[i] = ivText.charCodeAt(i);
  const cipher = Uint8Array.from(acB64ToBytes(base64Cipher));
  if (key.length !== 16 || iv.length !== 16 || !cipher.length || cipher.length % 16) return '';
  const words = acAesExpand(key);
  const plain = new Uint8Array(cipher.length);
  let previous = iv;
  for (let offset = 0; offset < cipher.length; offset += 16) {
    const block = acAesDecryptBlock(words, cipher.subarray(offset, offset + 16));
    for (let i = 0; i < 16; i++) plain[offset + i] = block[i] ^ previous[i];
    previous = cipher.subarray(offset, offset + 16);
  }
  let padding = plain[plain.length - 1];
  if (padding < 1 || padding > 16) return '';
  for (let i = plain.length - padding; i < plain.length; i++) if (plain[i] !== padding) return '';
  return acUtf8Text(plain.subarray(0, plain.length - padding));
}

// RSA-OAEP-SHA256，只用于向站点换取匿名游客票据；站点同时支持浏览器 WebCrypto。
function acAsn1(bytes, pos) {
  const tag = bytes[pos++];
  let length = bytes[pos++];
  if (length & 0x80) {
    const count = length & 0x7f;
    length = 0;
    for (let i = 0; i < count; i++) length = (length << 8) | bytes[pos++];
  }
  return {tag, start: pos, end: pos + length};
}
function acBigInt(bytes) {
  let value = 0n;
  for (const byte of bytes) value = (value << 8n) | BigInt(byte);
  return value;
}
function acBigIntBytes(value, length) {
  const out = new Array(length).fill(0);
  for (let i = length - 1; i >= 0; i--) {
    out[i] = Number(value & 0xffn);
    value >>= 8n;
  }
  if (value !== 0n) throw Error();
  return out;
}
function acModPow(base, exponent, modulus) {
  let result = 1n;
  base %= modulus;
  while (exponent > 0n) {
    if (exponent & 1n) result = (result * base) % modulus;
    base = (base * base) % modulus;
    exponent >>= 1n;
  }
  return result;
}
async function acSha256(bytes) {
  return await Park.crypto.digestBytes('sha256', bytes);
}
async function acMgf1(seed, length) {
  const out = [];
  for (let counter = 0; out.length < length; counter++) {
    const tail = [(counter >>> 24) & 255, (counter >>> 16) & 255, (counter >>> 8) & 255, counter & 255];
    out.push(...await acSha256(seed.concat(tail)));
  }
  return out.slice(0, length);
}
async function acRsaOaep(message, pem) {
  const der = acB64ToBytes(String(pem || '').replace(/-----[^-]+-----/g, '').replace(/\s+/g, ''));
  const outer = acAsn1(der, 0);
  let p = outer.start;
  const algorithm = acAsn1(der, p); p = algorithm.end;
  const bitString = acAsn1(der, p);
  const bits = der.slice(bitString.start, bitString.end);
  if (bits[0] !== 0) throw Error();
  const rsa = acAsn1(bits, 1);
  let q = rsa.start;
  const modulusNode = acAsn1(bits, q); q = modulusNode.end;
  const exponentNode = acAsn1(bits, q);
  let modulusBytes = bits.slice(modulusNode.start, modulusNode.end);
  if (modulusBytes[0] === 0) modulusBytes = modulusBytes.slice(1);
  const exponentBytes = bits.slice(exponentNode.start, exponentNode.end);
  const modulus = acBigInt(modulusBytes);
  const exponent = acBigInt(exponentBytes);
  const k = modulusBytes.length;
  const hLen = 32;
  if (message.length > k - 2 * hLen - 2) throw Error();
  const labelHash = await acSha256([]);
  const padding = new Array(k - message.length - 2 * hLen - 2).fill(0);
  const db = [...labelHash, ...padding, 1, ...message];
  const seed = await Park.crypto.randomBytes(hLen);
  const dbMask = await acMgf1(seed, k - hLen - 1);
  const maskedDb = db.map((byte, index) => byte ^ dbMask[index]);
  const seedMask = await acMgf1(maskedDb, hLen);
  const maskedSeed = seed.map((byte, index) => byte ^ seedMask[index]);
  const encoded = [0, ...maskedSeed, ...maskedDb];
  return acBigIntBytes(acModPow(acBigInt(encoded), exponent, modulus), k);
}

Park.register({
  i18n: {
    'zh-Hant': {
      'AcFan 社区': 'AcFan 社群',
      '二次元社区帖子，支持图片、视频和搜索': '二次元社群貼文，支援圖片、影片和搜尋',
      '站点接口不可用，请稍后重试': '站點介面無法使用，請稍後重試',
      '帖子内容为空': '貼文內容為空',
      '该媒体暂不支持原生播放': '該媒體暫不支援原生播放',
    },
    ja: {
      'AcFan 社区': 'AcFan コミュニティ',
      '二次元社区帖子，支持图片、视频和搜索': '二次元コミュニティの投稿。画像、動画、検索に対応',
      '站点接口不可用，请稍后重试': 'サイトの API を利用できません。しばらくしてから再試行してください',
      '帖子内容为空': '投稿内容が空です',
      '该媒体暂不支持原生播放': 'このメディアは現在ネイティブ再生に対応していません',
    },
    ko: {
      'AcFan 社区': 'AcFan 커뮤니티',
      '二次元社区帖子，支持图片、视频和搜索': '2차원 커뮤니티 게시글. 이미지, 동영상 및 검색 지원',
      '站点接口不可用，请稍后重试': '사이트 API를 사용할 수 없습니다. 잠시 후 다시 시도하세요',
      '帖子内容为空': '게시글 내용이 비어 있습니다',
      '该媒体暂不支持原生播放': '이 미디어는 현재 네이티브 재생을 지원하지 않습니다',
    },
    en: {
      'AcFan 社区': 'AcFan Community',
      '二次元社区帖子，支持图片、视频和搜索': 'Community posts with images, videos and search',
      '站点接口不可用，请稍后重试': 'The site API is unavailable. Please try again later',
      '帖子内容为空': 'The post is empty',
      '该媒体暂不支持原生播放': 'This media cannot be played natively yet',
    },
    es: {
      'AcFan 社区': 'AcFan Comunidad',
      '二次元社区帖子，支持图片、视频和搜索': 'Publicaciones de la comunidad con imágenes, vídeos y búsqueda',
      '站点接口不可用，请稍后重试': 'La API del sitio no está disponible. Inténtalo de nuevo más tarde',
      '帖子内容为空': 'La publicación está vacía',
      '该媒体暂不支持原生播放': 'Este medio aún no se puede reproducir de forma nativa',
    },
    ru: {
      'AcFan 社区': 'AcFan Сообщество',
      '二次元社区帖子，支持图片、视频和搜索': 'Публикации сообщества с изображениями, видео и поиском',
      '站点接口不可用，请稍后重试': 'API сайта недоступен. Повторите попытку позже',
      '帖子内容为空': 'Публикация пуста',
      '该媒体暂不支持原生播放': 'Этот медиафайл пока нельзя воспроизвести нативно',
    },
    ar: {
      'AcFan 社区': 'مجتمع AcFan',
      '二次元社区帖子，支持图片、视频和搜索': 'منشورات المجتمع مع الصور والفيديو والبحث',
      '站点接口不可用，请稍后重试': 'واجهة الموقع غير متاحة. يرجى المحاولة لاحقًا',
      '帖子内容为空': 'المنشور فارغ',
      '该媒体暂不支持原生播放': 'لا يمكن تشغيل هذه الوسائط محليًا حاليًا',
    },
  },
  key: 'acfan',
  name: 'AcFan 社区',
  version: '0.0.4',
  minAppVersion: '0.17.5',
  postShortVideos: true,
  type: 'article',
  category: 'feed',
  color: '#8B5CF6',
  language: 'zh',
  description: '二次元社区帖子，支持图片、视频和搜索',
  homepage: ENTRY,
  // 社区接口和游客票据只在不断更换的 *.work 线路上提供；地址列表从主域获取，`**.work` 允许任意父域。
  domains: ['acfan.com', 'acfan.shop', 'acfan.pro', 'acfansm08.com', '*.acfansm08.com', '**.work'],
  network: {mode: 'native', vpnHint: true},
  media: {mode: 'native', scope: 'session', origin: ENTRY},
  imageDecrypt: {type: 'xor-prefix', key: '2020-zq3-888', length: 100},
  linkPatterns: ['(?:acfan\\.com|acfan\\.shop|acfan\\.pro)/community/(\\d+)(?:[?#/]|$)'],
  idPattern: '^\\d{1,12}$',
  idExample: '2173510',
  defaultFeed: 'latest',
  feeds: [{key: 'latest', label: '最新'}],
  searchHint: '搜索帖子内容',

  async navOrigin(force = false) {
    const saved = this.store.get('acfanNav', '');
    const savedAt = Number(this.store.get('acfanNavAt', 0)) || 0;
    if (!force && saved && Date.now() - savedAt < NAV_CACHE_TTL) {
      const origin = validOrigin(saved);
      if (origin) return origin;
    }
    try {
      const response = await this.http.get(ENTRY + '/', {timeout: 15000});
      if (response.ok) {
        const finalUrl = new URL(response.url || ENTRY);
        const origin = validOrigin(finalUrl.origin);
        if (origin) {
          this.store.set('acfanNav', origin);
          this.store.set('acfanNavAt', Date.now());
          return origin;
        }
      }
    } catch (_) { /* 尝试已保存的导航域名 */ }
    if (saved) {
      const origin = validOrigin(saved);
      if (origin) return origin;
    }
    throw Park.error('NETWORK', '站点接口不可用，请稍后重试');
  },

  async discoverOrigin(forceNav = false) {
    let nav = await this.navOrigin(forceNav);
    const bytes = await Park.crypto.randomBytes(12);
    const token = bytes.map((value) => Number(value).toString(16).padStart(2, '0')).join('').slice(0, 32);
    const readAddress = async (origin) => {
      const response = await this.http.get(origin + '/web/new/address/api/list/' + token, {timeout: 15000});
      if (!response.ok) throw new Error();
      return response.json();
    };
    let payload;
    try {
      payload = await readAddress(nav);
    } catch (_) {
      try {
        this.store.set('acfanNavAt', 0);
        nav = await this.navOrigin(true);
        payload = await readAddress(nav);
      } catch (_) { throw Park.error('NETWORK', '站点接口不可用，请稍后重试'); }
    }
    const rows = Array.isArray(payload?.data?.data) ? payload.data.data : [];
    const candidates = [];
    const seen = new Set();
    for (const row of rows) {
      if (!row || row.status === false || ![1, 2].includes(Number(row.addressType))) continue;
      const origin = validOrigin(row.domain);
      if (!origin || seen.has(origin)) continue;
      const remark = String(row.remark || '');
      const kind = Number(row.addressType) === 2 ? 'seo' : (/H5|观看/i.test(remark) ? 'h5' : 'web');
      let score = kind === 'seo' ? 100 : 0;
      if (kind === 'h5') score += 60;
      if (/APP/i.test(remark)) score += 5;
      seen.add(origin);
      candidates.push({origin, score, kind});
    }
    candidates.sort((a, b) => b.score - a.score);
    for (const candidate of candidates) {
      try {
        const response = await this.http.get(candidate.origin + '/api/community/dynamic/public/list?page=1&pageSize=1', {timeout: 12000});
        if (!response.ok) continue;
        const check = response.json();
        if (check?.code === 200 && Array.isArray(check?.data?.data)) {
          memoryOrigin = candidate.origin;
          memoryOriginAt = Date.now();
          memoryKind = candidate.kind;
          this.store.set('acfanOrigin', candidate.origin);
          this.store.set('acfanOriginAt', memoryOriginAt);
          this.store.set('acfanOriginKind', candidate.kind);
          return candidate.origin;
        }
      } catch (_) { /* 尝试下一条线路 */ }
    }
    throw Park.error('NETWORK', '站点接口不可用，请稍后重试');
  },

  async origin() {
    if (memoryOrigin && Date.now() - memoryOriginAt < ORIGIN_CACHE_TTL) return memoryOrigin;
    const saved = this.store.get('acfanOrigin', '');
    // 每次进程启动或缓存过期都先从 acfan.com 读取导航和地址列表；主域不可用时回退到上次成功线路。
    try {
      return await this.discoverOrigin(true);
    } catch (error) {
      const origin = validOrigin(saved);
      if (origin) {
        memoryOrigin = origin;
        memoryOriginAt = Date.now();
        memoryKind = this.store.get('acfanOriginKind', 'seo') || 'seo';
        return origin;
      }
      throw error;
    }
  },

  invalidateOrigin() {
    memoryOrigin = null;
    memoryOriginAt = 0;
    memoryKind = null;
    try { this.store.set('acfanOriginAt', 0); } catch (_) {}
  },

  async acDeviceId() {
    const saved = String(this.store.get('acfanDeviceId', '') || '');
    if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(saved)) return saved;
    const id = await Park.crypto.uuid();
    this.store.set('acfanDeviceId', id);
    return id;
  },

  async acHeaders(extra = {}) {
    const origin = await this.origin();
    const deviceId = await this.acDeviceId();
    const t = String(Date.now());
    const s = await Park.crypto.md5Hex(t.slice(3, 8));
    return {
      Accept: 'application/json, text/plain, */*',
      Origin: origin,
      Referer: origin + '/',
      'User-Mark': 'xhp',
      deviceId,
      device: 'PC',
      clientType: 'h5',
      appVersion: ACFAN_APP_VERSION,
      hr: 'ver=' + ACFAN_APP_VERSION,
      t, s,
      ...extra,
    };
  },

  async acSensitiveHeaders(method, path, data) {
    const timestamp = String(Date.now());
    const nonce = await Park.crypto.uuid();
    const body = await Park.crypto.sha256Hex(acStableStringify(data ?? ''));
    const signature = await Park.crypto.sha256Hex(
      [method.toUpperCase(), path, timestamp, nonce, body, ACFAN_REQUEST_SECRET].join('\n'));
    return {
      'X-Sensitive-Action': '1',
      'X-Request-Timestamp': timestamp,
      'X-Request-Nonce': nonce,
      'X-Request-Body-SHA256': body,
      'X-Request-Signature': signature,
    };
  },

  async acPublicKey() {
    if (acPublicKeyCache) return acPublicKeyCache;
    const origin = await this.origin();
    let response;
    try { response = await this.http.get(origin + '/api/user/public-key/v1', {timeout: 15000, headers: await this.acHeaders()}); }
    catch (_) { throw Park.error('NETWORK', '网络连接失败'); }
    if (!response.ok) throw Park.error('HTTP', 'HTTP {status}', {params: {status: response.status}, status: response.status});
    let payload;
    try { payload = response.json(); } catch (_) { throw Park.error('PARSE', '加载失败'); }
    const key = payload?.data?.publicKey || payload?.publicKey;
    if (typeof key !== 'string' || !/^-----BEGIN PUBLIC KEY-----/.test(key)) throw Park.error('PARSE', '加载失败');
    acPublicKeyCache = key;
    return key;
  },

  async acDecryptTraveler(data, key, timestamp) {
    const offsets = [Number(timestamp) % 8, -1, ...Array.from({length: key.length - 16 + 1}, (_, i) => i)];
    const seen = new Set();
    for (const offset of offsets) {
      if (seen.has(offset)) continue;
      seen.add(offset);
      try {
        const k = key.substring(offset, offset + 16).split('').reverse().join('');
        if (k.length !== 16) continue;
        const text = await Park.crypto.aesEcbDecrypt(data, k);
        if (text) {
          try { return JSON.parse(text); } catch (_) { return text; }
        }
      } catch (_) { /* 尝试下一个偏移 */ }
    }
    throw Park.error('PARSE', '评论数据无效');
  },

  async acGuest(force = false) {
    if (!force && acGuestCache?.token) return acGuestCache;
    if (!force) {
      const saved = this.store.get('acfanGuest', null);
      if (saved && saved.token && saved.deviceId) {
        acGuestCache = saved;
        return saved;
      }
    }
    const deviceId = await this.acDeviceId();
    const travelerKey = acHex(await Park.crypto.randomBytes(12));
    const pem = await this.acPublicKey();
    const aesKey = await Park.crypto.randomBytes(32);
    const iv = await Park.crypto.randomBytes(12);
    const payload = {projectType: 1, code: '{}', deviceId};
    const cipher = await Park.crypto.aesGcmEncrypt(
      acHex(acUtf8Bytes(JSON.stringify(payload))), acHex(aesKey), acHex(iv), '');
    const body = {
      encryptedKey: acBytesToB64(await acRsaOaep(aesKey, pem)),
      iv: acBytesToB64(iv),
      encryptedData: acBytesToB64(cipher),
    };
    const path = '/api/user/traveler/' + travelerKey + '/login/v1';
    const sensitive = await this.acSensitiveHeaders('POST', path, body);
    let response;
    for (let attempt = 0; attempt < 2; attempt++) {
      const origin = await this.origin();
      try {
        response = await this.http.post(origin + path, {timeout: 20000, headers: await this.acHeaders({'Content-Type': 'application/json', ...sensitive}), json: body});
      } catch (_) {
        if (attempt === 0) { this.invalidateOrigin(); continue; }
        throw Park.error('NETWORK', '网络连接失败');
      }
      if (response.ok) break;
      if (attempt === 0) { this.invalidateOrigin(); continue; }
      throw Park.error('HTTP', 'HTTP {status}', {params: {status: response.status}, status: response.status});
    }
    let result;
    try { result = response.json(); } catch (_) { throw Park.error('PARSE', '评论数据无效'); }
    let data = result?.data;
    if (typeof data === 'string') {
      const text = data.trim().startsWith('{') ? data : await this.acDecryptTraveler(data, travelerKey, sensitive['X-Request-Timestamp']);
      try { data = JSON.parse(text); } catch (_) { throw Park.error('PARSE', '评论数据无效'); }
    }
    const token = data?.token || data?.accessToken;
    if (!data || typeof token !== 'string' || !token) throw Park.error('NETWORK', '评论数据无效');
    const guest = {token, deviceId, userId: data.userId, name: data.nickName || ''};
    acGuestCache = guest;
    this.store.set('acfanGuest', guest);
    return guest;
  },

  async acToken(force = false) {
    return (await this.acGuest(force)).token;
  },

  async acCommentData(dynamicId, page, pageSize, parentId, token) {
    let response;
    for (let attempt = 0; attempt < 2; attempt++) {
      const origin = await this.origin();
      const url = origin + '/api/community/dynamic/commentList?dynamicId=' + encodeURIComponent(dynamicId) +
        '&page=' + page + '&pageSize=' + pageSize + '&parentId=' + encodeURIComponent(parentId);
      try {
        response = await this.http.get(url, {timeout: 20000, headers: await this.acHeaders({aut: token})});
      } catch (_) {
        if (attempt === 0) { this.invalidateOrigin(); continue; }
        throw Park.error('NETWORK', '网络连接失败');
      }
      if (response.ok) break;
      if (attempt === 0) { this.invalidateOrigin(); continue; }
      throw Park.error('HTTP', 'HTTP {status}', {params: {status: response.status}, status: response.status});
    }
    let payload;
    try { payload = response.json(); } catch (_) { return null; }
    if (!payload || payload.code !== 200) {
      if (payload && (payload.code === 1001 || payload.code === 1003)) return null;
      throw Park.error('HTTP', 'HTTP {status}', {params: {status: payload?.code ?? 0}, status: payload?.code ?? 0});
    }
    if (typeof payload.encData === 'string' && payload.encData) {
      const key = token.slice(2, 18);
      const text = acAesCbcDecryptText(payload.encData, key, key);
      if (!text) throw Park.error('PARSE', '评论数据无效');
      try { return JSON.parse(text); } catch (_) { throw Park.error('PARSE', '评论数据无效'); }
    }
    return payload.data;
  },

  acCommentItem(raw, cdn, origin, topLevel) {
    if (!raw || raw.commentId == null) return null;
    const id = String(raw.commentId);
    const body = Park.comments.text(String(raw.content || ''));
    const imagePath = acFirstImage(raw.authImageList) || acFirstImage(raw.imageList) || raw.authGifUrl || raw.gifUrl || '';
    const image = imagePath ? publicUrl(cdn || origin, imagePath) : '';
    if (image) body.push({type: 'image', url: image});
    if (!body.length) return null;
    const avatar = publicUrl(cdn || origin, raw.authLogo || raw.logo || '');
    const replyNum = Number(raw.replyNum);
    const item = {
      id,
      author: {name: String(raw.nickName || ''), ...(avatar ? {avatar} : {})},
      body,
      date: isoDate(raw.createdAt),
      likes: (() => { const value = Number(raw.fakeLikes ?? raw.likeCount); return Number.isFinite(value) && value >= 0 ? value : undefined; })(),
      replyCount: Number.isFinite(replyNum) && replyNum >= 0 ? replyNum : 0,
      repliesAvailable: topLevel && Number.isFinite(replyNum) && replyNum > 0,
    };
    if (raw.parentId && Number(raw.parentId) > 0) item.parentId = String(raw.parentId);
    return item;
  },

  async acPopularComments(id) {
    const {data} = await this.api('/api/community/dynamic/public/dynamicInfo?dynamicId=' + id);
    const raw = data?.data || data;
    const cdn = raw?.authImageCdn || raw?.domain || '';
    const rows = Array.isArray(raw?.popularComments) ? raw.popularComments : [];
    const items = [];
    const seen = new Set();
    for (const row of rows) {
      const item = this.acCommentItem(row, cdn, '', true);
      if (!item || seen.has(item.id)) continue;
      seen.add(item.id);
      items.push(item);
    }
    return {items, page: 1, total: items.length, hasNext: false};
  },

  async comments(value, options = {}) {
    const id = validId(value);
    const page = Math.max(1, Math.floor(Number(options.page) || 1));
    if (options.sort && options.sort !== 'default') throw Park.error('UNSUPPORTED', '评论暂不支持此操作');
    const parentId = options.parentId == null || String(options.parentId) === '0' ? '0' : validId(options.parentId);
    const pageSize = 20;
    let token = '';
    let data = null;
    try {
      token = await this.acToken(false);
      data = await this.acCommentData(id, page, pageSize, parentId, token);
    } catch (_) { data = null; }
    if (!data) {
      try {
        token = await this.acToken(true);
        data = await this.acCommentData(id, page, pageSize, parentId, token);
      } catch (_) { data = null; }
    }
    if (!data) {
      if (page === 1 && parentId === '0') return await this.acPopularComments(id);
      throw Park.error('LOGIN_REQUIRED', '此内容暂不支持评论');
    }
    const origin = (await this.origin());
    const rows = Array.isArray(data.data) ? data.data : [];
    const cdn = data.authImageCdn || data.domain || '';
    const topLevel = parentId === '0';
    const items = [];
    const seen = new Set();
    for (const raw of rows) {
      const item = this.acCommentItem(raw, cdn, origin, topLevel);
      if (!item || seen.has(item.id)) continue;
      seen.add(item.id);
      items.push(item);
    }
    const total = Number(data.total);
    return {
      items, page,
      total: Number.isFinite(total) ? total : undefined,
      hasNext: Number.isFinite(total) ? total > page * pageSize : rows.length >= pageSize,
    };
  },

  async api(path) {
    const run = async () => {
      const origin = await this.origin();
      const kind = memoryKind || this.store.get('acfanOriginKind', 'seo') || 'seo';
      let response;
      try {
        response = await this.http.get(origin + path, {timeout: 20000});
      } catch (_) {
        throw Park.error('NETWORK', '网络连接失败');
      }
      if (!response.ok) throw Park.error('HTTP', 'HTTP {status}', {params: {status: response.status}, status: response.status});
      let payload;
      try { payload = response.json(); }
      catch (_) { throw Park.error('PARSE', '加载失败'); }
      if (!payload || payload.code !== 200) throw Park.error('HTTP', 'HTTP {status}', {params: {status: payload?.code ?? 0}, status: payload?.code ?? 0});
      return {origin, kind, data: payload.data};
    };
    try {
      return await run();
    } catch (error) {
      if (error && (error.code === 'NETWORK' || error.code === 'HTTP' || error.code === 'TIMEOUT')) {
        memoryOrigin = null;
        memoryOriginAt = 0;
        memoryKind = null;
        try { this.store.set('acfanOriginAt', 0); } catch (_) {}
        return await run();
      }
      throw error;
    }
  },

  postItem(raw, origin, kind = 'seo', defaultCdn) {
    if (!raw || raw.dynamicId == null) return null;
    const id = String(raw.dynamicId);
    const cdn = String(raw.authImageCdn || defaultCdn || '').trim();
    const images = imageUrls(raw, cdn);
    const preview = videoPreview(raw, cdn);
    const media = [];
    images.forEach((url, index) => {
      media.push({id: 'img-' + index, type: 'image', url, preview: url});
    });
    let videoUrl = '';
    if (raw.video) {
      const domains = cdnDomains(raw);
      videoUrl = videoDecodeUrl(origin, raw.video, domains[0] || '');
      if (videoUrl) {
        media.push({
          id: 'video', type: 'video', url: videoUrl, format: 'hls',
          ...(preview ? {preview} : {}),
        });
      }
    }
    const title = String(raw.nickName || '').trim() ||
      String(raw.content || '').split(/\r?\n/).map((line) => line.trim()).find(Boolean)?.slice(0, 80) || 'AcFan';
    const width = Number(raw.video?.width), height = Number(raw.video?.height);
    const aspect = raw.video && Number.isFinite(width) && Number.isFinite(height) && width > 0 && height > 0
      ? width / height : 1;
    return {
      id,
      title,
      text: String(raw.content || ''),
      subtitle: String(raw.content || '').split(/\r?\n/).map((line) => line.trim()).find(Boolean)?.slice(0, 160) || '',
      date: isoDate(raw.createdAt),
      uploaded: isoDate(raw.createdAt),
      url: origin + (kind === 'h5' ? '/dynamicDetails/' : '/community/') + id,
      cover: images[0] || preview || '',
      coverAspect: aspect,
      coverImages: images.slice(0, 6),
      authors: raw.nickName ? [String(raw.nickName)] : [],
      uploader: raw.nickName ? String(raw.nickName) : '',
      tags: tagsOf(raw),
      views: Number.isFinite(Number(raw.lookedNum)) ? Number(raw.lookedNum) : undefined,
      likes: Number.isFinite(Number(raw.fakeLikes)) ? Number(raw.fakeLikes) : undefined,
      duration: formatDuration(raw.video?.playTime),
      presentation: 'post',
      mediaKind: 'article',
      commentsAvailable: raw.commentForbidden !== true,
      pages: media.length,
      media,
    };
  },

  postDetail(raw, origin, kind = 'seo') {
    const item = this.postItem(raw, origin, kind);
    if (!item) throw Park.error('NOT_FOUND', '内容不存在');
    const cdn = String(raw.authImageCdn || '').trim();
    const images = imageUrls(raw, cdn);
    const blocks = [];
    for (const line of String(raw.content || '').split(/\r?\n/)) {
      const value = line.trim();
      if (value) blocks.push({type: 'text', text: value});
    }
    for (const url of images) blocks.push({type: 'image', url});
    let videoPreviewUrl = '';
    if (raw.video) {
      const preview = videoPreview(raw, cdn);
      videoPreviewUrl = preview;
      if (raw.video.id != null) {
        blocks.push({
          type: 'video', id: String(raw.video.id),
          ...(preview ? {preview} : {}),
        });
      }
    }
    if (!blocks.length) throw Park.error('PARSE', '帖子内容为空');
    return {
      ...item,
      description: String(raw.content || ''),
      cover: images[0] || videoPreviewUrl || item.cover,
      coverImages: images.slice(0, 6),
      coverAspect: item.coverAspect,
      blocks,
      chapters: null,
      mediaKind: 'article',
      tags: tagsOf(raw),
    };
  },

  async feed(key, request = {}) {
    if (key !== 'latest') throw Park.error('CONFIG', '未知列表');
    const page = Math.max(1, Math.floor(Number(request.page) || 1));
    const pageSize = 20;
    const {origin, kind, data} = await this.api('/api/community/dynamic/public/list?page=' + page + '&pageSize=' + pageSize);
    const list = Array.isArray(data?.data) ? data.data : [];
    const items = [];
    const seen = new Set();
    for (const raw of list) {
      const item = this.postItem(raw, origin, kind, undefined);
      if (!item || seen.has(item.id)) continue;
      seen.add(item.id);
      items.push(item);
    }
    const total = Number(data?.total);
    return {
      items, page,
      total: Number.isFinite(total) ? total : undefined,
      hasNext: items.length > 0 && (!Number.isFinite(total) || page * pageSize < total),
    };
  },

  async search(request = {}) {
    const keyword = String(request.keyword || '').trim();
    if (!keyword) return {items: [], page: 1, hasNext: false};
    const page = Math.max(1, Math.floor(Number(request.page) || 1));
    const pageSize = 20;
    const {origin, kind, data} = await this.api('/api/search/public/keyWord?searchWord=' + encodeURIComponent(keyword) +
      '&page=' + page + '&pageSize=' + pageSize + '&searchType=3');
    const list = Array.isArray(data?.dynamicList) ? data.dynamicList : [];
    const items = [];
    const seen = new Set();
    for (const raw of list) {
      const item = this.postItem(raw, origin, kind, data?.authImageCdn);
      if (!item || seen.has(item.id)) continue;
      seen.add(item.id);
      items.push(item);
    }
    const total = Number(data?.count);
    const hasNext = Number.isFinite(total) && total > 0 ? page * pageSize < total : list.length >= pageSize;
    return {items, page, total: Number.isFinite(total) ? total : undefined, hasNext};
  },

  async detail(value) {
    const id = validId(value);
    const {origin, kind, data} = await this.api('/api/community/dynamic/public/dynamicInfo?dynamicId=' + id);
    const raw = data?.data || data;
    if (!raw || raw.dynamicId == null) throw Park.error('NOT_FOUND', '内容不存在');
    return this.postDetail(raw, origin, kind);
  },

  async videos(value, episodeId = '_') {
    const id = validId(value);
    const {origin, data} = await this.api('/api/community/dynamic/public/dynamicInfo?dynamicId=' + id);
    const raw = data?.data || data;
    const video = raw?.video;
    if (!video || !video.videoUrl) throw Park.error('NOT_FOUND', '内容不存在');
    if (episodeId !== '_' && String(episodeId) !== String(video.id)) throw Park.error('NOT_FOUND', '内容不存在');
    const domains = cdnDomains(raw);
    const candidates = [];
    const seen = new Set();
    const add = (domain) => {
      const url = videoDecodeUrl(origin, video, domain);
      if (url && !seen.has(url)) { seen.add(url); candidates.push(url); }
    };
    for (const domain of domains) add(domain);
    if (!candidates.length) add('');
    const compatible = [];
    for (const url of candidates) {
      try {
        const response = await this.http.get(url, {timeout: 15000});
        if (!response.ok) continue;
        const body = String(response.body || '');
        if (!body.startsWith('#EXTM3U')) continue;
        let ok = true;
        for (const line of body.split(/\r?\n/).map((line) => line.trim()).filter(Boolean)) {
          if (line.startsWith('#')) {
            if (line.startsWith('#EXT-X-KEY') || line.startsWith('#EXT-X-MAP')) {
              const match = /URI="([^"]+)"/.exec(line);
              if (match) {
                const target = new URL(match[1], url);
                if (target.protocol !== 'https:' || (target.port && target.port !== '443') ||
                    target.username || target.password) { ok = false; break; }
              }
            }
            continue;
          }
          const target = new URL(line, url);
          if (target.protocol !== 'https:' || (target.port && target.port !== '443') ||
              target.username || target.password) { ok = false; break; }
        }
        if (ok) compatible.push(url);
      } catch (_) { /* 线路可能被限制，尝试下一条 */ }
    }
    if (!compatible.length) throw Park.error('UNSUPPORTED', '该媒体暂不支持，请在原站打开');
    const width = Number(video.width), height = Number(video.height);
    const quality = Number.isFinite(width) && Number.isFinite(height) && width > 0 && height > 0
      ? Math.min(Math.floor(width), Math.floor(height)) : 0;
    const label = quality > 0 ? quality + 'P' : '原画';
    return compatible.map((url, index) => ({
      quality, label, url, format: 'hls', preferred: index === 0,
    }));
  },

  async webVideo(value) {
    const id = validId(value);
    const origin = await this.origin();
    const kind = memoryKind || this.store.get('acfanOriginKind', 'seo') || 'seo';
    return {
      url: origin + (kind === 'h5' ? '/dynamicDetails/' : '/community/') + id,
      navigationDomains: ['acfan.com', 'acfan.shop', 'acfan.pro', new URL(origin).hostname],
      frameDomains: [],
    };
  },

  async resolveContentLink(value) {
    let url;
    try { url = new URL(String(value || '')); } catch (_) { return null; }
    if (url.protocol !== 'https:' || url.username || url.password || url.port || url.hash) return null;
    const host = url.hostname.toLowerCase();
    const allowed = ['acfan.com', 'acfan.shop', 'acfan.pro'];
    let saved = '';
    try { saved = new URL(this.store.get('acfanOrigin', '') || 'https://invalid').hostname.toLowerCase(); }
    catch (_) { saved = ''; }
    if (!allowed.includes(host) && host !== saved) return null;
    const match = /^(?:\/community|\/dynamicDetails)\/(\d{1,12})\/?$/.exec(url.pathname);
    return match ? {type: 'work', id: match[1]} : null;
  },
});

})();
