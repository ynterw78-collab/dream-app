// node-functions/api/tts.js
// 可选云端自然语音合成代理（OpenAI 兼容 / 自定义中文 TTS 接口）
// 未配置 TTS_API_URL / TTS_API_KEY 时返回 503，前端无缝降级为浏览器本机中文自然语音合成（0 额外费用）

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type',
  'Cache-Control': 'no-store'
};

function jsonResp(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', ...CORS_HEADERS }
  });
}

function getMergedEnv(env) {
  const procEnv = typeof process !== 'undefined' && process && process.env ? process.env : {};
  return { ...procEnv, ...(env || {}) };
}

export async function onRequest(context) {
  const { request, env } = context || {};
  if (request.method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: CORS_HEADERS });
  }
  if (request.method !== 'POST') {
    return jsonResp({ ok: false, code: 'METHOD_NOT_ALLOWED', error: '仅支持 POST 请求' }, 405);
  }

  const e = getMergedEnv(env);
  const apiUrl = (e.TTS_API_URL || '').trim();
  const apiKey = (e.TTS_API_KEY || '').trim();
  const model = (e.TTS_MODEL || 'tts-1').trim();
  const voice = (e.TTS_VOICE || 'alloy').trim();

  if (!apiUrl || !apiKey) {
    return jsonResp({
      ok: false,
      code: 'NOT_CONFIGURED',
      error: '未配置云端 TTS 语音合成服务，将自动使用浏览器中文自然音色。'
    }, 503);
  }

  let body;
  try {
    body = await request.json();
  } catch {
    return jsonResp({ ok: false, code: 'BAD_REQUEST', error: '请求体 JSON 格式错误' }, 400);
  }

  const text = typeof body?.text === 'string' ? body.text.trim() : '';
  if (!text || text.length > 800) {
    return jsonResp({ ok: false, code: 'INVALID_TEXT', error: '语音合成文本长度需在 1~800 字之间' }, 400);
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 30000);
  try {
    const upstream = await fetch(apiUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${apiKey}`
      },
      body: JSON.stringify({
        model,
        voice,
        input: text,
        response_format: 'mp3'
      }),
      signal: controller.signal
    });
    clearTimeout(timer);
    if (!upstream.ok) {
      return jsonResp({ ok: false, code: 'UPSTREAM_ERROR', error: `语音合成服务异常（HTTP ${upstream.status}）` }, 502);
    }
    const contentType = upstream.headers.get('content-type') || 'audio/mpeg';
    const audioBuf = await upstream.arrayBuffer();
    return new Response(audioBuf, {
      status: 200,
      headers: { 'Content-Type': contentType, ...CORS_HEADERS }
    });
  } catch (err) {
    clearTimeout(timer);
    if (err?.name === 'AbortError') {
      return jsonResp({ ok: false, code: 'TIMEOUT', error: '语音合成超时' }, 504);
    }
    return jsonResp({ ok: false, code: 'NETWORK_ERROR', error: '语音合成网络连接失败' }, 502);
  }
}
