/* Workspace — криптография хранилища (всё в браузере, WebCrypto).
 *
 * Мастер-пароль → PBKDF2-SHA256 (600 000 итераций, своя соль) → 512 бит:
 *   первые 256 — KEK, ключ-обёртка; вторые 256 — «ключ доступа» (сервер хранит его scrypt-хэш,
 *   чтобы смена мастер-пароля и сброс требовали знания пароля).
 * Ключ хранилища — случайный AES-256-GCM, лежит на сервере только обёрнутым KEK.
 * Каждая запись — AES-GCM со своим случайным IV, id записи идёт в AAD (шифротексты нельзя переставить).
 * Мастер-пароль и ключи не покидают браузер.
 */
(function () {
  'use strict';
  const W = (globalThis.window || globalThis).W;
  const C = globalThis.crypto;
  const S = C.subtle;
  const te = new TextEncoder(), td = new TextDecoder();

  const ITER = 600000;
  const b64 = (buf) => { const b = new Uint8Array(buf); let s = ''; for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode.apply(null, b.subarray(i, i + 0x8000)); return btoa(s); };
  const unb64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
  const rand = (n) => C.getRandomValues(new Uint8Array(n));

  async function derive(password, kdf) {
    const base = await S.importKey('raw', te.encode(password.normalize('NFC')), 'PBKDF2', false, ['deriveBits']);
    const bits = new Uint8Array(await S.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt: unb64(kdf.salt), iterations: kdf.iter }, base, 512));
    const kek = await S.importKey('raw', bits.slice(0, 32), 'AES-GCM', false, ['wrapKey', 'unwrapKey']);
    return { kek, auth: b64(bits.slice(32)) };
  }
  async function wrap(vaultKey, kek) {
    const iv = rand(12);
    return { iv: b64(iv), ct: b64(await S.wrapKey('raw', vaultKey, kek, { name: 'AES-GCM', iv })) };
  }
  async function unwrap(wrapped, kek, extractable = false) {
    return S.unwrapKey('raw', unb64(wrapped.ct), kek, { name: 'AES-GCM', iv: unb64(wrapped.iv) }, { name: 'AES-GCM' }, extractable, ['encrypt', 'decrypt']);
  }

  /** новое хранилище: { setup: тело для /api/vault/setup, key } */
  async function create(password, iter = ITER) {
    const kdf = { name: 'PBKDF2-SHA256', iter, salt: b64(rand(16)) };
    const { kek, auth } = await derive(password, kdf);
    const raw = await S.generateKey({ name: 'AES-GCM', length: 256 }, true, ['encrypt', 'decrypt']);
    const wrapped = await wrap(raw, kek);
    return { setup: { kdf, wrapped, auth }, key: await unwrap(wrapped, kek) };
  }
  /** открыть: ключ хранилища (неизвлекаемый) или null, если пароль неверный */
  async function unlock(meta, password) {
    const { kek, auth } = await derive(password, meta.kdf);
    try { return { key: await unwrap(meta.wrapped, kek), auth }; } catch { return null; }
  }
  /** сменить мастер-пароль: тот же ключ, новая обёртка */
  async function rekey(meta, oldPassword, newPassword, iter = ITER) {
    const old = await derive(oldPassword, meta.kdf);
    let raw;
    try { raw = await unwrap(meta.wrapped, old.kek, true); } catch { return null; }
    const kdf = { name: 'PBKDF2-SHA256', iter, salt: b64(rand(16)) };
    const { kek, auth } = await derive(newPassword, kdf);
    return { body: { kdf, wrapped: await wrap(raw, kek), auth, oldAuth: old.auth } };
  }
  async function enc(key, id, obj) {
    const iv = rand(12);
    const ct = await S.encrypt({ name: 'AES-GCM', iv, additionalData: te.encode(id) }, key, te.encode(JSON.stringify(obj)));
    return { iv: b64(iv), ct: b64(ct) };
  }
  async function dec(key, id, data) {
    const pt = await S.decrypt({ name: 'AES-GCM', iv: unb64(data.iv), additionalData: te.encode(id) }, key, unb64(data.ct));
    return JSON.parse(td.decode(pt));
  }
  const newId = () => (C.randomUUID ? C.randomUUID() : b64(rand(18)).replace(/[+/=]/g, 'x'));

  /* ---------- TOTP (RFC 6238) ---------- */
  function unbase32(s) {
    s = String(s).toUpperCase().replace(/[\s=-]/g, '');
    const A = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
    let bits = 0, val = 0; const out = [];
    for (const ch of s) {
      const i = A.indexOf(ch);
      if (i < 0) return null;
      val = (val << 5) | i; bits += 5;
      if (bits >= 8) { out.push((val >>> (bits - 8)) & 255); bits -= 8; }
    }
    return out.length ? new Uint8Array(out) : null;
  }
  /** секрет или otpauth://-ссылка → { secret, digits, period, algo, issuer, account } | null */
  function parseTotp(input) {
    input = String(input || '').trim();
    if (!input) return null;
    let o = { secret: input, digits: 6, period: 30, algo: 'SHA-1' };
    if (/^otpauth:\/\//i.test(input)) {
      try {
        const u = new URL(input);
        if (u.host.toLowerCase() !== 'totp') return null;
        const q = u.searchParams;
        const label = decodeURIComponent(u.pathname.slice(1));
        const [iss, acc] = label.includes(':') ? label.split(/:(.*)/s) : [null, label];
        o = { secret: q.get('secret') || '', digits: +q.get('digits') || 6, period: +q.get('period') || 30,
          algo: { SHA1: 'SHA-1', SHA256: 'SHA-256', SHA512: 'SHA-512' }[(q.get('algorithm') || 'SHA1').toUpperCase()] || 'SHA-1',
          issuer: q.get('issuer') || iss || '', account: (acc || '').trim() };
      } catch { return null; }
    }
    if (![6, 7, 8].includes(o.digits) || o.period < 5 || o.period > 300) return null;
    const key = unbase32(o.secret);
    if (!key || key.length < 5) return null;
    o.secret = o.secret.toUpperCase().replace(/[\s=-]/g, '');
    return o;
  }
  const totpKeys = new Map();
  async function totp(input, now = Date.now()) {
    const o = typeof input === 'string' ? parseTotp(input) : input;
    if (!o) return null;
    const ck = o.algo + ':' + o.secret;
    let k = totpKeys.get(ck);
    if (!k) { k = await S.importKey('raw', unbase32(o.secret), { name: 'HMAC', hash: o.algo }, false, ['sign']); totpKeys.set(ck, k); }
    const step = Math.floor(now / 1000 / o.period);
    const msg = new Uint8Array(8);
    new DataView(msg.buffer).setUint32(0, Math.floor(step / 2 ** 32)); new DataView(msg.buffer).setUint32(4, step >>> 0);
    const mac = new Uint8Array(await S.sign('HMAC', k, msg));
    const off = mac[mac.length - 1] & 15;
    const bin = ((mac[off] & 127) << 24) | (mac[off + 1] << 16) | (mac[off + 2] << 8) | mac[off + 3];
    return { code: String(bin % 10 ** o.digits).padStart(o.digits, '0'), left: o.period - (Math.floor(now / 1000) % o.period), period: o.period };
  }

  /* ---------- генератор ---------- */
  function randInt(n) { // без перекоса
    const lim = Math.floor(2 ** 32 / n) * n;
    const b = new Uint32Array(1);
    do C.getRandomValues(b); while (b[0] >= lim);
    return b[0] % n;
  }
  const SETS = { lower: 'abcdefghijkmnopqrstuvwxyz', upper: 'ABCDEFGHJKLMNPQRSTUVWXYZ', digits: '23456789', symbols: '!@#$%^&*-_=+?.:~' };
  const AMBIG = { lower: 'l', upper: 'IO', digits: '01' };
  /** пароль: хотя бы один символ из каждого включённого набора */
  function genPassword({ length = 20, lower = true, upper = true, digits = true, symbols = true, ambiguous = false } = {}) {
    const sets = Object.entries({ lower, upper, digits, symbols }).filter(([, on]) => on).map(([k]) => SETS[k] + (ambiguous && AMBIG[k] ? AMBIG[k] : ''));
    if (!sets.length) sets.push(SETS.lower);
    length = Math.max(Math.max(4, sets.length), Math.min(128, length | 0));
    const all = sets.join('');
    const out = sets.map((s) => s[randInt(s.length)]);
    while (out.length < length) out.push(all[randInt(all.length)]);
    for (let i = out.length - 1; i > 0; i--) { const j = randInt(i + 1); [out[i], out[j]] = [out[j], out[i]]; }
    return { value: out.join(''), bits: Math.round(length * Math.log2(all.length)) };
  }
  // фраза из произносимых слов: слог = согласная + гласная (+ иногда согласная) — ~7.3 бит на слог
  const CONS = 'bdfghjklmnprstvz', VOW = 'aeiou', TAIL = 'nrst';
  function genPhrase({ words = 4, sep = '-', capitalize = true, number = true } = {}) {
    words = Math.max(3, Math.min(10, words | 0));
    let bits = 0;
    const list = [];
    for (let w = 0; w < words; w++) {
      let s = '';
      for (let k = 0; k < 3; k++) { s += CONS[randInt(CONS.length)] + VOW[randInt(VOW.length)]; bits += Math.log2(CONS.length * VOW.length); }
      if (randInt(2)) { s += TAIL[randInt(TAIL.length)]; } bits += 1 + Math.log2(TAIL.length) / 2;
      list.push(capitalize ? s[0].toUpperCase() + s.slice(1) : s);
    }
    if (number) { const i = randInt(words); list[i] += randInt(10); bits += Math.log2(10 * words); }
    return { value: list.join(sep), bits: Math.round(bits) };
  }

  /* ---------- оценка надёжности ---------- */
  const COMMON = new Set(('123456 123456789 12345678 password qwerty 12345 1234567 111111 123123 1234567890 000000 abc123 qwerty123 1q2w3e4r 1qaz2wsx ' +
    'password1 iloveyou admin welcome monkey dragon letmein football baseball sunshine princess master shadow superman michael ' +
    'qwertyuiop 654321 666666 777777 888888 121212 123321 7777777 987654321 zxcvbnm asdfgh asdfghjkl passw0rd p@ssw0rd trustno1 ' +
    'starwars hello freedom whatever login root toor changeme secret test test123 qazwsx 1q2w3e 1q2w3e4r5t ytrewq йцукен пароль').split(' '));
  const SEQS = ['abcdefghijklmnopqrstuvwxyz', '01234567890', 'qwertyuiopasdfghjklzxcvbnm', 'йцукенгшщзхъфывапролджэячсмитьбю'];
  function strength(pw) {
    pw = String(pw || '');
    if (!pw) return { score: 0, bits: 0, label: 'Пусто', warn: '' };
    const low = pw.toLowerCase();
    if (COMMON.has(low) || COMMON.has(low.replace(/\d+$/, ''))) return { score: 0, bits: 4, label: 'Очень слабый', warn: 'Один из самых популярных паролей' };
    let pool = 0;
    if (/[a-z]/.test(pw)) pool += 26;
    if (/[A-Z]/.test(pw)) pool += 26;
    if (/\d/.test(pw)) pool += 10;
    if (/[^a-zA-Z0-9]/.test(pw)) pool += /[а-яё]/i.test(pw) ? 66 : 20;
    // штрафы: повторы, последовательности
    let eff = 0, warn = '';
    for (let i = 0; i < pw.length; i++) {
      const c = low[i];
      if (i >= 1 && c === low[i - 1]) { eff += 0.15; warn = warn || 'Повторяющиеся символы'; continue; }
      if (i >= 2 && SEQS.some((s) => s.includes(low.slice(i - 2, i + 1)))) { eff += 0.25; warn = warn || 'Последовательности вроде abc, 123, qwe'; continue; }
      eff += 1;
    }
    if (/^\d+$/.test(pw)) warn = warn || 'Только цифры';
    if (/^(19|20)\d{2}$/.test(pw.slice(-4)) && pw.length < 12) warn = warn || 'Год в конце легко угадать';
    const bits = Math.round(eff * Math.log2(pool || 1));
    const score = bits < 28 ? 0 : bits < 40 ? 1 : bits < 60 ? 2 : bits < 80 ? 3 : 4;
    return { score, bits, label: ['Очень слабый', 'Слабый', 'Средний', 'Надёжный', 'Очень надёжный'][score], warn };
  }

  /* ---------- утечки: SHA-1 и k-анонимность (наружу — 5 символов хэша) ---------- */
  async function sha1hex(s) { return [...new Uint8Array(await S.digest('SHA-1', te.encode(s)))].map((b) => b.toString(16).padStart(2, '0')).join('').toUpperCase(); }

  /* ---------- CSV ---------- */
  function parseCsv(text) {
    const rows = []; let row = [], f = '', q = false;
    text = String(text).replace(/^﻿/, '');
    for (let i = 0; i < text.length; i++) {
      const c = text[i];
      if (q) { if (c === '"') { if (text[i + 1] === '"') { f += '"'; i++; } else q = false; } else f += c; }
      else if (c === '"') q = true;
      else if (c === ',' || c === ';' && !text.slice(0, 200).includes(',')) { row.push(f); f = ''; }
      else if (c === '\n' || c === '\r') { if (c === '\r' && text[i + 1] === '\n') i++; row.push(f); f = ''; if (row.some((x) => x !== '')) rows.push(row); row = []; }
      else f += c;
    }
    row.push(f); if (row.some((x) => x !== '')) rows.push(row);
    return rows;
  }
  const csvCell = (v) => { v = v == null ? '' : String(v); return /[",\n\r]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v; };
  const toCsv = (rows) => rows.map((r) => r.map(csvCell).join(',')).join('\r\n') + '\r\n';

  W.vc = { ITER, b64, unb64, create, unlock, rekey, enc, dec, newId, parseTotp, totp, genPassword, genPhrase, strength, sha1hex, parseCsv, toCsv };
})();
