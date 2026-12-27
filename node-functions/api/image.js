// node-functions/api/image.js
// Node.js 云函数服务端安全代理：火山方舟即梦同源生图（Seedream /images/generations）
// 使用 EdgeOne Node Cloud Function 运行（配合 edgeone.json cloudFunctions.nodejs.maxDuration=90），
// 避免边缘函数 15 秒出站 fetch 超时；密钥仅保存在服务端环境变量中。
import { getStore } from '@edgeone/pages-blob';

const CORS_HEADERS = {
  'Content-Type': 'application/json; charset=utf-8',
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type',
  'Cache-Control': 'no-store'
};

function jsonResp(data, status = 200) {
  return new Response(JSON.stringify(data), { status, headers: CORS_HEADERS });
}

// 兼容 Seedream 4.5 / 5.0 / 5.5 2K 分辨率规则（总像素落在 [3686400, 4624220] 且保持常见比例）
const SIZE_MAP = {
  '1:1': '2048x2048',
  '3:4': '1776x2368',
  '9:16': '1440x2560',
  '16:9': '2560x1440'
};

function getMergedEnv(env) {
  const procEnv = typeof process !== 'undefined' && process && process.env ? process.env : {};
  return { ...procEnv, ...(env || {}) };
}

function getTaskStorage(env) {
  const e = env || {};
  const kv = e.DREAM_KV || (typeof DREAM_KV !== 'undefined' ? DREAM_KV : null);
  if (kv) {
    return {
      async get(key) { return await kv.get(key); },
      async put(key, val) { await kv.put(key, String(val)); }
    };
  }
  try {
    const blob = getStore('dream-store');
    if (blob && typeof blob.get === 'function' && typeof blob.set === 'function') {
      return {
        async get(key) { return await blob.get(key, { consistency: 'strong' }); },
        async put(key, val) { await blob.set(key, String(val)); }
      };
    }
  } catch {}
  return null;
}

function sanitizeUpstreamMessage(rawText, parsed) {
  const fromJson = parsed?.error?.message || parsed?.message;
  if (fromJson) return String(fromJson).trim().slice(0, 220);
  const text = String(rawText || '').trim();
  if (!text) return '上游未返回详细说明';
  if (/<!doctype\s+html|<html[\s>]/i.test(text)) {
    return '上游网关返回超时或临时错误页面';
  }
  return text.replace(/\s+/g, ' ').slice(0, 180);
}

export async function onRequest(context) {
  const { request, env } = context || {};
  if (request.method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: CORS_HEADERS });
  }

  const e = getMergedEnv(env);
  const kv = getTaskStorage(e);

  // GET /api/image?proxyUrl=... ：同域安全代理火山方舟生图结果（解决 Canvas 分享卡片跨域与相册下载）
  if (request.method === 'GET') {
    const url = new URL(request.url);
    const proxyUrl = (url.searchParams.get('proxyUrl') || '').trim();
    if (proxyUrl) {
      let target;
      try {
        target = new URL(proxyUrl);
      } catch {
        return jsonResp({ ok: false, code: 'INVALID_URL', error: '图片地址格式无效' }, 400);
      }
      const host = target.hostname.toLowerCase();
      const allowed = target.protocol === 'https:' && (
        host.endsWith('.volces.com') ||
        host.endsWith('.volccdn.com') ||
        host.endsWith('.byteimg.com') ||
        host.endsWith('.ibytedtos.com')
      );
      if (!allowed) {
        return jsonResp({ ok: false, code: 'HOST_NOT_ALLOWED', error: '仅允许代理受信任的图片源域名' }, 403);
      }
      try {
        const imgRes = await fetch(target.toString());
        if (!imgRes.ok) {
          return jsonResp({ ok: false, code: 'IMAGE_FETCH_FAILED', error: `获取原图失败（HTTP ${imgRes.status}）` }, 502);
        }
        const ct = imgRes.headers.get('content-type') || 'image/jpeg';
        const buf = await imgRes.arrayBuffer();
        return new Response(buf, {
          status: 200,
          headers: {
            'Content-Type': ct,
            'Access-Control-Allow-Origin': '*',
            'Cache-Control': 'public, max-age=3600'
          }
        });
      } catch (err) {
        return jsonResp({ ok: false, code: 'PROXY_ERROR', error: `图片代理读取失败：${err.message}` }, 502);
      }
    }

    const taskId = (url.searchParams.get('taskId') || '').trim();
    if (!/^[a-zA-Z0-9_-]{1,64}$/.test(taskId)) {
      return jsonResp({ ok: false, code: 'INVALID_TASK_ID', error: '请提供有效的任务编号（taskId）' }, 400);
    }
    if (!kv) {
      return jsonResp({
        ok: false,
        code: 'STORAGE_NOT_BOUND',
        error: '尚未启用云端存储，无法跨请求查询历史任务记录。请查看本机已保存的封面。'
      }, 404);
    }
    try {
      const saved = await kv.get(`img_tasks/${taskId}.json`);
      if (!saved) {
        return jsonResp({ ok: false, code: 'TASK_NOT_FOUND', error: `未找到任务 ${taskId} 的记录（可能已过期或编号有误）` }, 404);
      }
      return jsonResp({ ok: true, task: typeof saved === 'string' ? JSON.parse(saved) : saved });
    } catch (err) {
      return jsonResp({ ok: false, code: 'STORAGE_ERROR', error: `查询任务失败：${err.message}` }, 500);
    }
  }

  if (request.method !== 'POST') {
    return jsonResp({ ok: false, code: 'METHOD_NOT_ALLOWED', error: '仅支持 GET/POST 请求' }, 405);
  }

  const apiKey = e.IMAGE_API_KEY || e.ARK_API_KEY || '';
  const baseUrl = (e.IMAGE_BASE_URL || 'https://ark.cn-beijing.volces.com/api/v3').replace(/\/+$/, '');
  const model = e.IMAGE_MODEL || '';

  if (!apiKey || !model) {
    return jsonResp({
      ok: false,
      code: 'NOT_CONFIGURED',
      error: '服务端尚未配置即梦/火山方舟生图参数。请在腾讯云 EdgeOne Pages 环境变量中设置 IMAGE_API_KEY（或 ARK_API_KEY）和 IMAGE_MODEL 后重新部署。'
    }, 503);
  }

  let body;
  try {
    body = await request.json();
  } catch {
    return jsonResp({ ok: false, code: 'BAD_REQUEST', error: '请求体 JSON 格式错误' }, 400);
  }

  if(!body||typeof body!=='object'||Array.isArray(body)||typeof body.prompt!=='string')return jsonResp({ok:false,code:'BAD_REQUEST',error:'请检查生图描述'},400);
  const prompt=body.prompt.trim();
  const aspectRatio=body.aspectRatio||'3:4';
  const refImageBase64=body.refImageBase64||'';
  const taskId=body.taskId||`dream_img_${Date.now()}_${Math.random().toString(36).slice(2,7)}`;
  if(typeof taskId!=='string'||!/^[a-zA-Z0-9_-]{1,64}$/.test(taskId))return jsonResp({ok:false,code:'INVALID_TASK_ID',error:'生图任务编号无效'},400);

  if (!prompt) {
    return jsonResp({ ok: false, code: 'EMPTY_PROMPT', error: '生图描述不能为空' }, 400);
  }

  // 校验参考图格式
  if (refImageBase64 && !/^data:image\/(jpeg|jpg|png|webp);base64,/i.test(refImageBase64)) {
    return jsonResp({ ok: false, code: 'INVALID_IMAGE_FORMAT', error: '参考图仅支持 JPG / PNG / WebP 格式。' }, 400);
  }

  // 防重复提交检查：同一 taskId 已成功则直接复用结果，避免网络抖动重复扣费
  if (!kv) return jsonResp({ok:false,code:'STORAGE_NOT_BOUND',taskId,error:'暂时无法保存任务记录，本次没有提交生图。请稍后再试。'},503);
  {
    try {
      const existingRaw = await kv.get(`img_tasks/${taskId}.json`);
      if (existingRaw) {
        const existing = typeof existingRaw === 'string' ? JSON.parse(existingRaw) : existingRaw;
        if (existing.status === 'succeeded' && existing.imageUrl) {
          return jsonResp({ ok: true, reused: true, task: existing });
        }
        if (existing.status==='running'||existing.status==='uncertain') {
          return jsonResp({ok:false,code:'TASK_IN_PROGRESS',taskId,error:'该任务结果尚未确认，请查询原任务，不要重复提交。'},409);
        }
        return jsonResp({ok:false,code:'TASK_ALREADY_RECORDED',taskId,error:existing.error||'原任务已结束，请查询原任务。'},409);
      }
      await kv.put(`img_tasks/${taskId}.json`, JSON.stringify({
        taskId,
        status: 'running',
        prompt,
        aspectRatio,
        model,
        createdAt: new Date().toISOString()
      }));
    } catch { return jsonResp({ok:false,code:'TASK_STORAGE_FAILED',taskId,error:'暂时无法登记任务，本次未提交生图，请稍后再试。'},503); }
  }

  const payload = {
    model,
    prompt,
    size: SIZE_MAP[aspectRatio] || '2K',
    response_format: 'url',
    watermark: false
  };

  if (refImageBase64) {
    payload.image = refImageBase64;
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 80000);

  try {
    const upstream = await fetch(`${baseUrl}/images/generations`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${apiKey}`
      },
      body: JSON.stringify(payload),
      signal: controller.signal
    });
    const rawText = await upstream.text();
    clearTimeout(timer);
    let parsed = null;
    try { parsed = JSON.parse(rawText); } catch {}

    if (!upstream.ok) {
      const msg = sanitizeUpstreamMessage(rawText, parsed);
      const errTask = { taskId, status: upstream.status>=500?'uncertain':'failed', prompt, model, error:msg, updatedAt:new Date().toISOString() };
      if (kv) { try { await kv.put(`img_tasks/${taskId}.json`, JSON.stringify(errTask)); } catch {} }

      if (/Safe Experience Mode|usage limit|has been paused/i.test(msg)) {
        return jsonResp({ ok: false, code: 'SAFE_MODE_LIMIT', taskId, error: `火山方舟模型 ${model} 已触发「安心体验模式」额度上限并暂停服务。请前往火山方舟控制台「开通管理」找到该模型，调高限额或关闭「安心体验模式」（确保账户有可用余额）后再试。` }, 429);
      }
      if (/not activated|has not activated/i.test(msg)) {
        return jsonResp({ ok: false, code: 'MODEL_NOT_ACTIVATED', taskId, error: `你的火山方舟账号尚未开通生图模型 ${model}。请前往火山方舟控制台「开通管理 / 模型广场」找到该模型点击「开通服务」后再重试。` }, 403);
      }
      if (upstream.status === 401 || upstream.status === 403) {
        return jsonResp({ ok: false, code: 'AUTH_ERROR', taskId, error: `即梦/方舟鉴权或权限失败（${upstream.status}）：${msg}` }, 502);
      }
      if (upstream.status === 402 || upstream.status === 429) {
        return jsonResp({ ok: false, code: 'QUOTA_EXCEEDED', taskId, error: '生图账户额度不足或请求过于频繁，请检查火山方舟配额。' }, 429);
      }
      if (upstream.status === 400) {
        return jsonResp({ ok: false, code: 'CONTENT_OR_PARAM_ERROR', taskId, error: `生图参数校验未通过或画面内容触发安全审核：${msg}` }, 400);
      }
      if (upstream.status === 504 || upstream.status === 524) {
        return jsonResp({ ok: false, code: 'UPSTREAM_TIMEOUT', taskId, error: '生图耗时较长导致云端等待超时，请稍后重试（或先用任务编号查询结果）。' }, 504);
      }
      return jsonResp({ ok: false, code: 'UPSTREAM_ERROR', taskId, error: `生图服务返回异常（${upstream.status}）：${msg}` }, 502);
    }

    const first = parsed?.data?.[0];
    const imageUrl = first?.url || (first?.b64_json ? `data:image/png;base64,${first.b64_json}` : '');
    if (typeof imageUrl!=='string'||!(/^(https:\/\/|data:image\/(png|jpeg|webp);base64,)/i.test(imageUrl))) {
      const msg='生图服务未返回有效图片；本次结果尚待确认，请先查原任务。';
      try{await kv.put(`img_tasks/${taskId}.json`,JSON.stringify({taskId,status:'uncertain',prompt,model,error:msg,updatedAt:new Date().toISOString()}))}catch{}
      return jsonResp({ok:false,code:'EMPTY_RESULT',taskId,error:msg},502);
    }

    const doneTask = {
      taskId,
      status: 'succeeded',
      prompt,
      aspectRatio,
      model,
      imageUrl,
      completedAt: new Date().toISOString()
    };
    if (kv) { try { await kv.put(`img_tasks/${taskId}.json`, JSON.stringify(doneTask)); } catch {} }

    return jsonResp({ ok: true, task: doneTask });
  } catch (err) {
    clearTimeout(timer);
    const msg=err.name==='AbortError'?'生图请求超时，结果尚待确认。请先查询原任务，避免重复扣费。':'生图连接中断，结果尚待确认，请先查询原任务。';
    try{await kv.put(`img_tasks/${taskId}.json`,JSON.stringify({taskId,status:'uncertain',prompt,model,error:msg,updatedAt:new Date().toISOString()}))}catch{}
    return jsonResp({ok:false,code:err.name==='AbortError'?'TIMEOUT':'NETWORK_ERROR',taskId,error:msg},err.name==='AbortError'?504:502);
  }
}
