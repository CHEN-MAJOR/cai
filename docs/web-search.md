# 联网搜索与网页读取

开启输入框下方的“联网”后，CAI 可以：

- 读取用户消息中的网址
- 在配置了搜索服务后，自动搜索与问题相关的网页
- 把网页内容作为参考资料交给模型
- 在回答下方显示“联网来源”

## 没有搜索 Key 也能用

即使没有配置搜索服务，只要开启“联网”，消息中的网址也会被读取。

例如：

```text
请总结一下 https://example.com 的内容
```

系统会抓取该网页的正文，再让模型基于正文回答。

## 配置搜索服务

支持 Tavily、Serper、Brave：

### Tavily

```env
WEB_SEARCH_PROVIDER="tavily"
WEB_SEARCH_API_KEY="tvly-..."
WEB_SEARCH_MAX_RESULTS=5
```

### Serper

```env
WEB_SEARCH_PROVIDER="serper"
WEB_SEARCH_API_KEY="..."
WEB_SEARCH_MAX_RESULTS=5
```

### Brave

```env
WEB_SEARCH_PROVIDER="brave"
WEB_SEARCH_API_KEY="..."
WEB_SEARCH_MAX_RESULTS=5
```

未配置时，`GET /api/web/status` 会返回 `enabled: false`，界面仍可用来读取消息中的网址。

## 网页读取

单个网页最多读取约 1MB 原始内容，并截取前 `WEB_FETCH_MAX_CHARS` 个字符，默认 20,000。

每个问题最多读取 `WEB_FETCH_MAX_URLS` 个网址，默认 3 个。

## 安全限制

网页读取包含基础 SSRF 防护：

- 只允许 http / https
- 阻止 localhost、`.local`、`.internal`
- 阻止内网 IP 和本机地址
- 每次跳转都会重新校验目标地址
- 最多跟随 3 次重定向
- 限制响应大小和请求超时

这不能替代完整的网络隔离。如果开放给不受信任的用户，仍建议把服务放在受限网络或容器中。

## 局限性

- 搜索质量取决于所用的搜索服务
- 部分网站会阻止自动访问，可能读取失败
- 需要登录或依赖 JavaScript 渲染的页面可能无法获取正文
- 搜索结果和网页内容都属于外部数据，模型可能引用不准确
- 联网内容会消耗更多上下文 Token

## 接口

```text
GET  /api/web/status
POST /api/web/search   { "query": "...", "limit": 5 }
POST /api/web/fetch    { "url": "https://example.com" }
```

搜索和网页读取接口都有限流。
