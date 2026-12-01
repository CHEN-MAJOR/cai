# 模型配置与供应商兼容

项目通过 OpenAI 兼容协议接入模型。以下供应商已内置预设，只需要配置 API Key：

- OpenAI
- DeepSeek
- 通义千问（DashScope OpenAI 兼容模式）
- Kimi（Moonshot）
- Google Gemini（OpenAI 兼容端点）
- 任意自定义 OpenAI 兼容服务

配置了哪些供应商的 Key，页面顶部就会出现哪些模型选项。每个会话会记住自己使用的模型，切换模型后下一次发送就会生效。

## 快速配置

编辑 `apps/api/.env`（或仓库根 `.env`，`apps/api/.env` 优先级更高）。

### DeepSeek

```env
AI_PROVIDER=deepseek
DEEPSEEK_API_KEY="sk-..."
DEEPSEEK_MODELS="deepseek-chat,deepseek-reasoner"
```

默认 Base URL：`https://api.deepseek.com/v1`

### 通义千问 Qwen

```env
AI_PROVIDER=qwen
QWEN_API_KEY="sk-..."
QWEN_MODELS="qwen-plus,qwen-max,qwen-turbo"
```

默认 Base URL：`https://dashscope.aliyuncs.com/compatible-mode/v1`

### Kimi

```env
AI_PROVIDER=kimi
KIMI_API_KEY="sk-..."
KIMI_MODELS="kimi-latest,moonshot-v1-32k,moonshot-v1-128k"
```

默认 Base URL：`https://api.moonshot.cn/v1`

### OpenAI

```env
AI_PROVIDER=openai
OPENAI_API_KEY="sk-..."
OPENAI_MODELS="gpt-4o-mini,gpt-4o"
```

默认 Base URL：`https://api.openai.com/v1`

### Google Gemini

Gemini 必须使用 OpenAI 兼容端点：

```env
AI_PROVIDER=gemini
GEMINI_API_KEY="..."
GEMINI_MODELS="gemini-2.5-flash,gemini-3.6-flash,gemini-pro-latest"
GEMINI_BASE_URL="https://generativelanguage.googleapis.com/v1beta/openai"
```

### 同时启用多个供应商

可以同时配置多个 Key。`AI_PROVIDER` 只决定默认选中哪个供应商：

```env
AI_PROVIDER=deepseek
DEEPSEEK_API_KEY="..."
QWEN_API_KEY="..."
KIMI_API_KEY="..."
```

配置完成后重启 API，页面顶部会出现 DeepSeek、通义千问、Kimi 三组模型。

## 自定义 OpenAI 兼容服务

```env
AI_PROVIDER=openai-compatible
AI_BASE_URL="https://your-gateway.example.com/v1"
AI_API_KEY="your_api_key"
AI_MODELS="model-a,model-b"
```

## 更多供应商

下面这些供应商同样使用 OpenAI 兼容接口，配置 Key 后会自动出现在模型选择器中。模型名可以按控制台提供的值通过 `*_MODELS` 覆盖。

### Anthropic Claude

```env
AI_PROVIDER=claude
ANTHROPIC_API_KEY="sk-ant-..."
ANTHROPIC_MODELS="claude-sonnet-4-5,claude-haiku-4-5,claude-opus-4-1"
ANTHROPIC_BASE_URL="https://api.anthropic.com/v1"
```

### xAI Grok

```env
AI_PROVIDER=grok
XAI_API_KEY="xai-..."
XAI_MODELS="grok-4,grok-4-fast,grok-3-mini"
XAI_BASE_URL="https://api.x.ai/v1"
```

### 智谱 GLM

```env
AI_PROVIDER=zhipu
ZHIPU_API_KEY="..."
ZHIPU_MODELS="glm-4.6,glm-4.5,glm-4-flash"
ZHIPU_BASE_URL="https://open.bigmodel.cn/api/paas/v4"
```

### MiniMax

```env
AI_PROVIDER=minimax
MINIMAX_API_KEY="..."
MINIMAX_MODELS="MiniMax-M2,MiniMax-Text-01"
MINIMAX_BASE_URL="https://api.minimax.chat/v1"
```

### 豆包 · 火山方舟

```env
AI_PROVIDER=doubao
DOUBAO_API_KEY="..."
DOUBAO_MODELS="doubao-seed-1-6-250615"
DOUBAO_BASE_URL="https://ark.cn-beijing.volces.com/api/v3"
```

模型名通常使用火山方舟控制台里的模型 ID 或 Endpoint ID，请以控制台为准。

### 腾讯混元

```env
AI_PROVIDER=hunyuan
HUNYUAN_API_KEY="..."
HUNYUAN_MODELS="hunyuan-t1-latest,hunyuan-turbos-latest,hunyuan-lite"
HUNYUAN_BASE_URL="https://api.hunyuan.cloud.tencent.com/v1"
```

### 硅基流动

```env
AI_PROVIDER=siliconflow
SILICONFLOW_API_KEY="..."
SILICONFLOW_MODELS="deepseek-ai/DeepSeek-V3,Qwen/Qwen2.5-72B-Instruct"
SILICONFLOW_BASE_URL="https://api.siliconflow.cn/v1"
```

### OpenRouter

OpenRouter 可以用一个 Key 访问 Claude、Grok、DeepSeek 等多种模型：

```env
AI_PROVIDER=openrouter
OPENROUTER_API_KEY="sk-or-..."
OPENROUTER_MODELS="anthropic/claude-sonnet-4.5,x-ai/grok-4,deepseek/deepseek-chat"
OPENROUTER_BASE_URL="https://openrouter.ai/api/v1"
```

## 变量说明

- `AI_PROVIDER`：默认供应商，取值 `mock`、`openai`、`openai-compatible`、`deepseek`、`qwen`、`kimi`、`gemini`、`claude`、`grok`、`zhipu`、`minimax`、`doubao`、`hunyuan`、`siliconflow`、`openrouter`、`custom`
- `*_API_KEY`：对应供应商的密钥
- `*_MODELS`：覆盖默认模型列表，逗号分隔
- `*_BASE_URL`：覆盖默认接口地址，适合代理或私有网关
- `AI_MODEL` / `AI_BASE_URL` / `AI_API_KEY`：旧的全局配置，仍兼容 `openai`、`gemini` 和自定义服务
- `AI_MODELS`：自定义服务的模型列表

没有配置任何真实供应商时，会使用 `mock` 本地模拟模型。

## 代理

如果访问模型接口需要代理：

```env
HTTPS_PROXY="http://127.0.0.1:7897"
HTTP_PROXY="http://127.0.0.1:7897"
```

请确保代理端口确实在监听。修改 `.env` 后需要重启 API，`tsx watch` 不会监听 `.env` 变化。

## 验证

启动后端后查看模型目录：

```bash
curl http://localhost:4000/api/ai/models
```

返回的 `models` 就是页面模型选择器的数据源，`defaultSelection` 是默认模型。

测试流式聊天：

```bash
curl -N -H "Content-Type: application/json" -X POST \
  -d '{"message":"你好，介绍一下你自己","provider":"deepseek","model":"deepseek-chat"}' \
  http://localhost:4000/api/chat/stream
```

看到 `message_delta` 和 `message_done` 事件说明调用成功。

## 常见问题

- 返回 400：供应商或模型未配置。先检查 `/api/ai/models` 返回的列表。
- 返回 401/403：API Key 错误或没有模型权限。
- 返回 404：Base URL 或模型名不正确。
- 连接超时：检查代理端口，或先用 `curl` 直接访问对应 Base URL。
- 页面没有模型选择器：没有任何真实供应商配置成功，或 `/api/ai/models` 请求失败。

## 模型能力

### 推理过程

DeepSeek Reasoner 等返回 `reasoning_content` 的模型，会把思考过程保存在消息中，并在回答上方显示可折叠的“思考过程”。

### Token 用量

后端会请求供应商返回 usage，并保存：

- `promptTokens`
- `completionTokens`
- `totalTokens`

是否返回取决于供应商和模型。未返回时页面不会显示 Token 统计。

### 模型参数

模型下拉菜单底部可以调整：

- 温度：0 - 2
- 最大输出：0 表示使用供应商默认值

参数保存在浏览器本地，并随下一次聊天请求发送。推理模型会忽略温度参数。

### 连接测试

模型下拉菜单提供“测试当前模型连接”，会使用当前供应商和模型发送一次最小请求，并显示延迟或错误信息。对应接口：

```bash
curl -X POST -H "Content-Type: application/json" \
  -d '{"provider":"deepseek","model":"deepseek-chat"}' \
  http://localhost:4000/api/ai/test
```
