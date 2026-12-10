// functions/api/community.js
// 梦友圈云端动态接口（中国大陆直连，基于腾讯云 EdgeOne KV `DREAM_KV`）

const CORS_HEADERS = {
  'Content-Type': 'application/json; charset=utf-8',
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type',
  'Cache-Control': 'no-store'
};

const POSTS_KEY = 'dream_circle_posts_v1';

const SEED_POSTS = [
  {
    id: 'seed_moon_1',
    authorName: '云端拾月',
    authorAvatar: '🌙',
    authorMotto: '把醒来前最后三秒留住',
    title: '漂浮在淡蓝海面上的玻璃车站',
    content: '站台没有铁轨，只有潮水拍打阶梯的声音。一列安静的白光列车驶过，车窗里映出很多熟悉的云朵。醒来后心里意外很轻。',
    emotions: ['宁静', '微惘'],
    cover: '',
    likes: 12,
    comments: [
      { id: 'c_seed_1', author: '白雾旅人', text: '很有蓝白梦核的画面感，像宫崎骏里的海上列车。', createdAt: '2026-12-08T22:15:00.000Z' }
    ],
    createdAt: '2026-12-08T21:30:00.000Z'
  },
  {
    id: 'seed_moon_2',
    authorName: '浅眠小鱼',
    authorAvatar: '🫧',
    authorMotto: '今晚早点睡',
    title: '在中学教学楼顶层看见双月',
    content: '风特别凉，天空是洗过的浅钴蓝色，两轮一明一暗的月亮挂在操场上空，大家都在安静抬头看，没有人说话。',
    emotions: ['释然', '怀旧'],
    cover: '',
    likes: 8,
    comments: [],
    createdAt: '2026-12-09T00:10:00.000Z'
  }
];

function jsonResp(data, status = 200) {
  return new Response(JSON.stringify(data), { status, headers: CORS_HEADERS });
}

async function readPosts(kv) {
  const raw = await kv.get(POSTS_KEY);
  if (!raw) {
    await kv.put(POSTS_KEY, JSON.stringify(SEED_POSTS));
    return SEED_POSTS;
  }
  try {
    const list = JSON.parse(raw);
    return Array.isArray(list) ? list : SEED_POSTS;
  } catch {
    return SEED_POSTS;
  }
}

export async function onRequest({ request, env }) {
  if (request.method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: CORS_HEADERS });
  }

  const e = env || {};
  const kv = e.DREAM_KV || (typeof DREAM_KV !== 'undefined' ? DREAM_KV : null);

  if (!kv) {
    return jsonResp({
      ok: false,
      code: 'KV_NOT_BOUND',
      cloudConnected: false,
      posts: SEED_POSTS,
      message: '尚未在 EdgeOne Pages 绑定 KV 命名空间（变量名 DREAM_KV），当前展示示例数据。'
    }, 200);
  }

  if (request.method === 'GET') {
    try {
      const posts = await readPosts(kv);
      return jsonResp({ ok: true, cloudConnected: true, posts });
    } catch (err) {
      return jsonResp({ ok: false, code: 'KV_READ_ERROR', error: `读取梦友圈失败：${err.message}` }, 500);
    }
  }

  if (request.method === 'POST') {
    let body;
    try {
      body = await request.json();
    } catch {
      return jsonResp({ ok: false, code: 'BAD_REQUEST', error: '请求体 JSON 格式错误' }, 400);
    }

    const action = body.action || 'create';
    try {
      const posts = await readPosts(kv);

      if (action === 'create') {
        const title = (body.title || '').trim().slice(0, 60);
        const content = (body.content || '').trim().slice(0, 800);
        if (!title || !content) {
          return jsonResp({ ok: false, code: 'EMPTY_FIELDS', error: '标题和梦境内容不能为空' }, 400);
        }
        const cover = typeof body.cover === 'string' && body.cover.length < 180000 ? body.cover : '';
        const newPost = {
          id: `post_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
          authorName: (body.authorName || '匿梦旅人').trim().slice(0, 20),
          authorAvatar: (body.authorAvatar || '🌙').slice(0, 80000),
          authorMotto: (body.authorMotto || '').trim().slice(0, 40),
          title,
          content,
          emotions: Array.isArray(body.emotions) ? body.emotions.slice(0, 4) : [],
          cover,
          likes: 0,
          comments: [],
          createdAt: new Date().toISOString()
        };
        const updated = [newPost, ...posts].slice(0, 60);
        await kv.put(POSTS_KEY, JSON.stringify(updated));
        return jsonResp({ ok: true, cloudConnected: true, post: newPost, posts: updated });
      }

      if (action === 'like') {
        const postId = body.postId;
        const delta = body.unlike ? -1 : 1;
        const target = posts.find(p => p.id === postId);
        if (!target) return jsonResp({ ok: false, code: 'NOT_FOUND', error: '未找到该帖子' }, 404);
        target.likes = Math.max(0, (target.likes || 0) + delta);
        await kv.put(POSTS_KEY, JSON.stringify(posts));
        return jsonResp({ ok: true, cloudConnected: true, likes: target.likes, posts });
      }

      if (action === 'comment') {
        const postId = body.postId;
        const text = (body.text || '').trim().slice(0, 240);
        if (!text) return jsonResp({ ok: false, code: 'EMPTY_COMMENT', error: '评论内容不能为空' }, 400);
        const target = posts.find(p => p.id === postId);
        if (!target) return jsonResp({ ok: false, code: 'NOT_FOUND', error: '未找到该帖子' }, 404);
        target.comments = target.comments || [];
        target.comments.push({
          id: `c_${Date.now()}`,
          author: (body.author || '匿梦旅人').trim().slice(0, 20),
          text,
          createdAt: new Date().toISOString()
        });
        await kv.put(POSTS_KEY, JSON.stringify(posts));
        return jsonResp({ ok: true, cloudConnected: true, posts });
      }

      return jsonResp({ ok: false, code: 'UNKNOWN_ACTION', error: '不支持的操作类型' }, 400);
    } catch (err) {
      return jsonResp({ ok: false, code: 'KV_WRITE_ERROR', error: `云端更新失败：${err.message}` }, 500);
    }
  }

  return jsonResp({ ok: false, code: 'METHOD_NOT_ALLOWED', error: '不支持的请求方法' }, 405);
}
