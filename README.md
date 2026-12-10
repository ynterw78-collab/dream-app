# 美梦成真 Dream · 中国大陆完整功能部署指南

本部署包专为中国大陆手机用户打造：**零海外 CDN、零 Gemini、零 Firebase**，前后端一体化部署至 **腾讯云 EdgeOne Pages**，即可获得中国大陆高速直连的 HTTPS 手机访问链接。

## 目录结构

```text
dream-app-china/
├── index.html                   # 蓝白梦核移动端单文件网页（零外链，手机秒开）
├── edgeone.json                 # 路由与安全头配置
├── dev-server.mjs               # 本地预览与 API 模拟服务器（仅本地开发用）
├── .env.example                 # 环境变量模板（切勿提交真实 .env）
├── README.md                    # 本部署指南
└── functions/
    └── api/
        ├── health.js            # 服务状态检测（绝不暴露密钥）
        ├── chat.js              # 多视角解梦 / 睡前聊一聊 / AI 梦境助眠编曲代理
        ├── image.js             # 火山方舟即梦同源（Seedream）生图与任务查询代理
        └── community.js         # 梦友圈云端互通接口（基于 EdgeOne KV）
```

## 本地预览

```bash
cp .env.example .env   # 可选：填入你的国产模型 API Key 测试真实 AI
node dev-server.mjs    # 默认启动在 http://127.0.0.1:8788
```

## 推荐一键方案：火山方舟（一个账号同时打通对话大模型 + 即梦生图）

1. 访问火山方舟控制台（https://console.volcengine.com/ark），完成登录与实名认证。
2. 在「API Key 管理」中创建一个 `ARK_API_KEY`。
3. 在「模型广场 / 在线推理」中开通以下两个模型并记下它们的 Model ID（或接入点 ID `ep-xxx`）：
   - **对话大模型**（如豆包 `doubao-seed-1-6-...` 或方舟托管的 `deepseek-v3-...`）
   - **即梦同源生图模型**（如 `doubao-seedream-4-5-251128` 或控制台当前最新 Seedream 模型 ID）

> 注：如果对话想单独用 DeepSeek 官方或阿里云百炼（通义千问），只需把 `LLM_BASE_URL`、`LLM_API_KEY`、`LLM_MODEL` 改成对应平台的值即可。

## 腾讯云 EdgeOne Pages 部署步骤

1. 打开 https://pages.edgeone.ai 并登录腾讯云账号。
2. 新建项目：推荐使用「通过 Git 仓库（Gitee / GitHub）导入」（或使用 EdgeOne CLI `edgeone pages deploy`），因为 EdgeOne Pages 只有在检测到完整项目目录（含 `functions/` 目录）时才会自动启用后端代理函数。
3. 构建命令留空，输出目录填 `.`（当前根目录）。
4. 在项目的 **设置 → 环境变量（Environment Variables）** 中填入以下变量（密钥仅存于云端，前端完全不可见）：

| 变量名 | 必填 | 示例值 / 说明 |
| --- | --- | --- |
| `ARK_API_KEY` | 是 | 火山方舟 API Key（同时供给对话与即梦生图） |
| `LLM_BASE_URL` | 否 | 默认 `https://ark.cn-beijing.volces.com/api/v3`（DeepSeek 填 `https://api.deepseek.com/v1`，阿里云百炼填 `https://dashscope.aliyuncs.com/compatible-mode/v1`） |
| `LLM_API_KEY` | 否 | 若对话与生图使用不同平台，单独填对话 Key；同用火山方舟则留空 |
| `LLM_MODEL` | 是 | 火山方舟对话模型 ID / 接入点 ID（或 `deepseek-chat` / `qwen-plus`） |
| `IMAGE_BASE_URL` | 否 | 默认 `https://ark.cn-beijing.volces.com/api/v3` |
| `IMAGE_API_KEY` | 否 | 若单独配置生图 Key 时填写；同用火山方舟则留空 |
| `IMAGE_MODEL` | 是 | 火山方舟即梦同源 Seedream 模型 ID（从控制台复制最新值） |

5. **开启云端梦友圈与生图任务持久化**：在 EdgeOne Pages 控制台 **KV 存储** 中创建一个命名空间，并绑定到本项目，变量名填写 `DREAM_KV`。
6. 点击 **重新部署（Redeploy）** 使环境变量与 KV 生效。
7. 手机打开分配的 `https://xxx.edgeone.app` 链接，点击右上角状态胶囊或进入「我的」，确认三项服务均显示绿色 **已连通 / 云端同步** 即可使用全部功能。
