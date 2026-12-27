// functions/api/health.js
// 检测服务端配置状态（严格不暴露任何密钥值）
import { getStore } from '@edgeone/pages-blob';

const CORS_HEADERS = {
  'Content-Type': 'application/json; charset=utf-8',
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type',
  'Cache-Control': 'no-store'
};

export async function onRequest({ request, env }) {
  if (request.method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: CORS_HEADERS });
  }

  const e = env || {};
  const llmKey = e.LLM_API_KEY || e.ARK_API_KEY || '';
  const llmBase = e.LLM_BASE_URL || 'https://ark.cn-beijing.volces.com/api/v3';
  const llmModel = e.LLM_MODEL || '';

  const imgKey = e.IMAGE_API_KEY || e.ARK_API_KEY || '';
  const imgBase = e.IMAGE_BASE_URL || 'https://ark.cn-beijing.volces.com/api/v3';
  const imgModel = e.IMAGE_MODEL || '';

  const musicUrl = e.MUSIC_API_URL || '';
  const kv = e.DREAM_KV || (typeof DREAM_KV !== 'undefined' ? DREAM_KV : null);
  let hasBlob = false;
  if (!kv) {
    try {
      const b = getStore('dream-store');
      hasBlob = Boolean(b && typeof b.get === 'function');
    } catch {}
  }
  const hasCloudStorage = Boolean(kv || hasBlob);

  let llmProvider = '国产大模型（OpenAI兼容）';
  if (llmBase.includes('volces.com')) llmProvider = '火山方舟（豆包 / DeepSeek）';
  else if (llmBase.includes('deepseek.com')) llmProvider = 'DeepSeek 官方接口';
  else if (llmBase.includes('dashscope.aliyuncs.com')) llmProvider = '阿里云百炼（通义千问）';
  else if (llmBase.includes('bigmodel.cn')) llmProvider = '智谱开放平台（GLM）';

  const status = {
    ok: true,
    region: 'cn-mainland-ready',
    serverTime: new Date().toISOString(),
    services: {
      llm: {
        configured: Boolean(llmKey && llmModel),
        provider: llmProvider,
        model: llmModel ? llmModel : '未设置 LLM_MODEL',
        missing: [
          !llmKey ? 'LLM_API_KEY（或 ARK_API_KEY）' : null,
          !llmModel ? 'LLM_MODEL' : null
        ].filter(Boolean)
      },
      image: {
        configured: Boolean(imgKey && imgModel),
        provider: imgBase.includes('volces.com') ? '火山方舟即梦同源（Seedream）' : '自定义国产图像代理',
        model: imgModel ? imgModel : '未设置 IMAGE_MODEL',
        missing: [
          !imgKey ? 'IMAGE_API_KEY（或 ARK_API_KEY）' : null,
          !imgModel ? 'IMAGE_MODEL' : null
        ].filter(Boolean)
      },
      music: {
        configured: Boolean(musicUrl || (llmKey && llmModel)),
        mode: musicUrl ? 'external_audio_api' : 'llm_score_synth',
        provider: musicUrl ? '外部 AI 音乐服务代理' : `${llmProvider} 编曲 + 本地柔和合成器`
      },
      tts: {
        configured: Boolean(e.TTS_API_KEY && e.TTS_API_URL) || e.TTS_DISABLED !== '1',
        provider: (e.TTS_API_KEY && e.TTS_API_URL) ? '云端自然语音合成代理' : (e.TTS_DISABLED === '1' ? '本机中文自然语音合成' : '月光 · 云端普通话')
      },
      community: {
        configured: hasCloudStorage,
        provider: kv ? 'EdgeOne KV 云端同步' : hasBlob ? 'EdgeOne Blob 云端同步' : '本机体验模式'
      }
    }
  };

  return new Response(JSON.stringify(status), { status: 200, headers: CORS_HEADERS });
}
