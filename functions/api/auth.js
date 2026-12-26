// functions/api/auth.js
// 账号注册、手机号登录、绑定手机号与个人云端档案同步（基于 EdgeOne Blob / KV，PBKDF2-SHA256 密码加盐哈希）
import { getStore } from '@edgeone/pages-blob';

const CORS_HEADERS = {
  'Content-Type': 'application/json; charset=utf-8',
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization',
  'Cache-Control': 'no-store'
};

function jsonResp(data, status = 200) {
  return new Response(JSON.stringify(data), { status, headers: CORS_HEADERS });
}

function getStorage(env) {
  const e = env || {};
  const kv = e.DREAM_KV || (typeof DREAM_KV !== 'undefined' ? DREAM_KV : null);
  if (kv) {
    return {
      provider: 'EdgeOne KV',
      async get(key) { return await kv.get(key); },
      async set(key, val) { await kv.put(key, String(val)); },
      async del(key) { if (typeof kv.delete === 'function') await kv.delete(key); else await kv.put(key, ''); }
    };
  }
  try {
    const blob = getStore('dream-store');
    if (blob && typeof blob.get === 'function' && typeof blob.set === 'function') {
      return {
        provider: 'EdgeOne Blob',
        async get(key) { return await blob.get(key, { consistency: 'strong' }); },
        async set(key, val) { await blob.set(key, String(val)); },
        async del(key) { if (typeof blob.delete === 'function') await blob.delete(key); else await blob.set(key, ''); }
      };
    }
  } catch {}
  return null;
}

function normalizePhone(raw) {
  return String(raw || '').replace(/[\s-]/g, '').trim();
}

function isValidChinaPhone(phone) {
  return /^1[3-9]\d{9}$/.test(phone);
}

function maskPhone(phone) {
  if (!phone || phone.length < 7) return phone || '';
  return `${phone.slice(0, 3)}****${phone.slice(-4)}`;
}

function bytesToHex(bytes) {
  return Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('');
}

function hexToBytes(hex) {
  const arr = new Uint8Array(hex.length / 2);
  for (let i = 0; i < arr.length; i++) arr[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return arr;
}

function randomHex(len = 16) {
  const buf = new Uint8Array(len);
  crypto.getRandomValues(buf);
  return bytesToHex(buf);
}

async function hashPassword(password, saltHex) {
  const enc = new TextEncoder();
  const keyMat = await crypto.subtle.importKey('raw', enc.encode(password), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', salt: hexToBytes(saltHex), iterations: 60000, hash: 'SHA-256' },
    keyMat,
    256
  );
  return bytesToHex(new Uint8Array(bits));
}

function sanitizeUser(u) {
  return {
    userId: u.userId,
    phone: u.phone,
    maskedPhone: maskPhone(u.phone),
    nickname: u.nickname || '拾月旅人',
    createdAt: u.createdAt
  };
}

function getArchiveRevision(archive) {
  if (!archive || typeof archive !== 'object') return 0;
  const rev = Number(archive._rev);
  return Number.isInteger(rev) && rev >= 0 ? rev : 1;
}

async function readJson(storage, key) {
  const raw = await storage.get(key);
  if (!raw) return null;
  try {
    return typeof raw === 'string' ? JSON.parse(raw) : raw;
  } catch {
    return null;
  }
}

async function resolveSession(storage, request, body) {
  const authHeader = request.headers.get('Authorization') || '';
  const bearer = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
  const token = (bearer || body?.token || '').trim();
  if (!token || !/^[a-f0-9]{32,128}$/i.test(token)) return null;
  const sess = await readJson(storage, `auth/sessions/${token}.json`);
  if (!sess || !sess.userId) return null;
  const user = await readJson(storage, `auth/users/${sess.userId}.json`);
  if (!user) return null;
  return { token, sess, user };
}

export async function onRequest({ request, env }) {
  if (request.method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: CORS_HEADERS });
  }
  if (request.method !== 'POST') {
    return jsonResp({ ok: false, code: 'METHOD_NOT_ALLOWED', error: '仅支持 POST 请求' }, 405);
  }

  const storage = getStorage(env);
  if (!storage) {
    return jsonResp({ ok: false, code: 'STORAGE_UNAVAILABLE', error: '云端存储尚未就绪，暂无法登录或同步云端档案。' }, 503);
  }

  let body;
  try {
    body = await request.json();
  } catch {
    return jsonResp({ ok: false, code: 'BAD_REQUEST', error: '请求体 JSON 格式错误' }, 400);
  }

  const action = body.action || '';

  try {
    // 1. 注册新账号（绑定手机号 + 设置密码）
    if (action === 'register') {
      const phone = normalizePhone(body.phone);
      const password = String(body.password || '');
      const nickname = String(body.nickname || '').trim().slice(0, 20) || '拾月旅人';

      if (!isValidChinaPhone(phone)) {
        return jsonResp({ ok: false, code: 'INVALID_PHONE', error: '请输入正确的 11 位中国大陆手机号' }, 400);
      }
      if (password.length < 6 || password.length > 64) {
        return jsonResp({ ok: false, code: 'INVALID_PASSWORD', error: '密码长度需为 6~64 位' }, 400);
      }

      const existingMap = await readJson(storage, `auth/phones/${phone}.json`);
      if (existingMap && existingMap.userId) {
        return jsonResp({ ok: false, code: 'PHONE_EXISTS', error: '该手机号已注册，请直接切换到「登录」' }, 409);
      }

      const userId = `u_${Date.now()}_${randomHex(4)}`;
      const salt = randomHex(16);
      const passHash = await hashPassword(password, salt);
      const userObj = {
        userId,
        phone,
        nickname,
        salt,
        passHash,
        createdAt: new Date().toISOString()
      };

      const token = randomHex(24);
      await storage.set(`auth/users/${userId}.json`, JSON.stringify(userObj));
      await storage.set(`auth/phones/${phone}.json`, JSON.stringify({ userId, phone }));
      await storage.set(`auth/sessions/${token}.json`, JSON.stringify({ userId, createdAt: new Date().toISOString() }));

      // 如果注册时携带了本机初始档案，顺便写入云端
      const nowIso = new Date().toISOString();
      let initRevision = 0;
      if (body.initialArchive && typeof body.initialArchive === 'object') {
        const archiveStr = JSON.stringify({ ...body.initialArchive, _rev: 1, syncedAt: nowIso });
        if (archiveStr.length < 2500000) {
          await storage.set(`auth/archives/${userId}.json`, archiveStr);
          initRevision = 1;
        }
      }

      return jsonResp({ ok: true, token, user: sanitizeUser(userObj), revision: initRevision, serverTime: nowIso });
    }

    // 2. 手机号 + 密码登录
    if (action === 'login') {
      const phone = normalizePhone(body.phone);
      const password = String(body.password || '');

      if (!isValidChinaPhone(phone)) {
        return jsonResp({ ok: false, code: 'INVALID_PHONE', error: '请输入正确的 11 位手机号' }, 400);
      }
      if (!password) {
        return jsonResp({ ok: false, code: 'EMPTY_PASSWORD', error: '请输入登录密码' }, 400);
      }

      const map = await readJson(storage, `auth/phones/${phone}.json`);
      if (!map || !map.userId) {
        return jsonResp({ ok: false, code: 'NOT_FOUND', error: '该手机号尚未注册，请先切换到「注册账号」' }, 404);
      }

      const userObj = await readJson(storage, `auth/users/${map.userId}.json`);
      if (!userObj) {
        return jsonResp({ ok: false, code: 'NOT_FOUND', error: '账号信息异常，请重新注册' }, 404);
      }

      const checkHash = await hashPassword(password, userObj.salt);
      if (checkHash !== userObj.passHash) {
        return jsonResp({ ok: false, code: 'WRONG_PASSWORD', error: '手机号或密码不正确，请检查后重试' }, 401);
      }

      const token = randomHex(24);
      const nowIso = new Date().toISOString();
      await storage.set(`auth/sessions/${token}.json`, JSON.stringify({ userId: userObj.userId, createdAt: nowIso }));
      const archive = await readJson(storage, `auth/archives/${userObj.userId}.json`);

      return jsonResp({
        ok: true,
        token,
        user: sanitizeUser(userObj),
        archive: archive || null,
        revision: getArchiveRevision(archive),
        serverTime: nowIso
      });
    }

    // 3. 校验会话并拉取云端档案
    if (action === 'me') {
      const resolved = await resolveSession(storage, request, body);
      if (!resolved) {
        return jsonResp({ ok: false, code: 'UNAUTHORIZED', error: '登录已失效，请重新登录' }, 401);
      }
      const archive = await readJson(storage, `auth/archives/${resolved.user.userId}.json`);
      return jsonResp({
        ok: true,
        user: sanitizeUser(resolved.user),
        archive: archive || null,
        revision: getArchiveRevision(archive),
        serverTime: new Date().toISOString()
      });
    }

    // 4. 保存云端档案（支持 baseRevision 乐观并发校验，防止旧端静默覆盖新端）
    if (action === 'sync_save') {
      const resolved = await resolveSession(storage, request, body);
      if (!resolved) {
        return jsonResp({ ok: false, code: 'UNAUTHORIZED', error: '请先登录后再保存云端档案' }, 401);
      }
      const archive = body.archive;
      if (!archive || typeof archive !== 'object') {
        return jsonResp({ ok: false, code: 'INVALID_ARCHIVE', error: '档案数据格式不正确' }, 400);
      }
      const archiveKey = `auth/archives/${resolved.user.userId}.json`;
      const current = await readJson(storage, archiveKey);
      const currentRev = getArchiveRevision(current);
      const nowIso = new Date().toISOString();

      if (body.baseRevision !== undefined && body.baseRevision !== null) {
        const baseRev = Number(body.baseRevision);
        if (!Number.isInteger(baseRev) || baseRev !== currentRev) {
          return jsonResp({
            ok: false,
            code: 'ARCHIVE_CONFLICT',
            error: '云端档案已被其他设备更新，请先合并最新云端版本后再同步',
            revision: currentRev,
            archive: current || null,
            serverTime: nowIso
          }, 409);
        }
      }

      const nextRev = currentRev + 1;
      const raw = JSON.stringify({ ...archive, _rev: nextRev, syncedAt: nowIso });
      if (raw.length > 3500000) {
        return jsonResp({ ok: false, code: 'ARCHIVE_TOO_LARGE', error: '档案体积超出单次同步上限，请清理部分大图后重试' }, 413);
      }
      await storage.set(archiveKey, raw);
      if (archive.profile?.nickname && archive.profile.nickname !== resolved.user.nickname) {
        resolved.user.nickname = String(archive.profile.nickname).slice(0, 20);
        await storage.set(`auth/users/${resolved.user.userId}.json`, JSON.stringify(resolved.user));
      }
      return jsonResp({ ok: true, revision: nextRev, syncedAt: nowIso, serverTime: nowIso });
    }

    // 5. 更换绑定手机号 / 修改密码
    if (action === 'bind_phone') {
      const resolved = await resolveSession(storage, request, body);
      if (!resolved) {
        return jsonResp({ ok: false, code: 'UNAUTHORIZED', error: '请先登录' }, 401);
      }
      const newPhone = normalizePhone(body.newPhone);
      const currentPassword = String(body.currentPassword || '');
      const newPassword = String(body.newPassword || '');

      const checkHash = await hashPassword(currentPassword, resolved.user.salt);
      if (checkHash !== resolved.user.passHash) {
        return jsonResp({ ok: false, code: 'WRONG_PASSWORD', error: '当前密码验证未通过' }, 401);
      }

      if (newPassword && (newPassword.length < 6 || newPassword.length > 64)) {
        return jsonResp({ ok: false, code: 'INVALID_PASSWORD', error: '新密码长度需为 6~64 位' }, 400);
      }
      const oldPhone = resolved.user.phone;
      if (newPhone && newPhone !== oldPhone) {
        if (!isValidChinaPhone(newPhone)) {
          return jsonResp({ ok: false, code: 'INVALID_PHONE', error: '新手机号格式不正确（需 11 位中国大陆手机号）' }, 400);
        }
        const conflict = await readJson(storage, `auth/phones/${newPhone}.json`);
        if (conflict && conflict.userId && conflict.userId !== resolved.user.userId) {
          return jsonResp({ ok: false, code: 'PHONE_EXISTS', error: '该新手机号已被其他账号绑定' }, 409);
        }
        await storage.del(`auth/phones/${oldPhone}.json`);
        await storage.set(`auth/phones/${newPhone}.json`, JSON.stringify({ userId: resolved.user.userId, phone: newPhone }));
        resolved.user.phone = newPhone;
      }

      if (newPassword) {
        const newSalt = randomHex(16);
        resolved.user.salt = newSalt;
        resolved.user.passHash = await hashPassword(newPassword, newSalt);
      }

      await storage.set(`auth/users/${resolved.user.userId}.json`, JSON.stringify(resolved.user));
      return jsonResp({ ok: true, user: sanitizeUser(resolved.user) });
    }

    // 6. 退出登录
    if (action === 'logout') {
      const resolved = await resolveSession(storage, request, body);
      if (resolved) {
        await storage.del(`auth/sessions/${resolved.token}.json`);
      }
      return jsonResp({ ok: true });
    }

    return jsonResp({ ok: false, code: 'UNKNOWN_ACTION', error: '不支持的账号操作' }, 400);
  } catch (err) {
    return jsonResp({ ok: false, code: 'AUTH_ERROR', error: `账号服务异常：${err.message}` }, 500);
  }
}
