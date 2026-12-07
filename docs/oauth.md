# 第三方登录（GitHub / Google OAuth）

CAI 支持 GitHub 和 Google OAuth 登录，同时保留邮箱密码登录。

## 品牌图标

登录按钮使用各平台官方标识，不使用通用图标替代：

- GitHub：官方 Octocat 单色标志，仅随主题使用黑色或白色，不改变形状和比例。
- Google：官方四色 “G” 标志，保持原始配色，并放置在白色圆形底上以保证深色主题下的对比度。
- 图标均为装饰元素，按钮文本提供完整的可访问名称。

## GitHub

### 创建 OAuth App

```text
GitHub → Settings → Developer settings → OAuth Apps → New OAuth App
```

回调地址：

生产环境：

```text
https://你的域名/api/auth/oauth/github/callback
```

本地开发：

```text
http://127.0.0.1:4000/api/auth/oauth/github/callback
```

### 配置

```env
GITHUB_CLIENT_ID=""
GITHUB_CLIENT_SECRET=""
GITHUB_OAUTH_REDIRECT_URI="http://127.0.0.1:4000/api/auth/oauth/github/callback"
```

## Google

### 创建 OAuth 客户端

打开 Google Cloud Console：

```text
APIs & Services → OAuth consent screen
APIs & Services → Credentials → Create credentials → OAuth client ID
```

应用类型选择：

```text
Web application
```

Authorized redirect URI：

生产环境：

```text
https://你的域名/api/auth/oauth/google/callback
```

本地开发：

```text
http://127.0.0.1:4000/api/auth/oauth/google/callback
```

### 配置

```env
GOOGLE_CLIENT_ID=""
GOOGLE_CLIENT_SECRET=""
GOOGLE_OAUTH_REDIRECT_URI="http://127.0.0.1:4000/api/auth/oauth/google/callback"
```

Google 使用 OpenID Connect 标准授权码流程，scope 为：

```text
openid email profile
```

## 通用规则

生产环境不填 `*_OAUTH_REDIRECT_URI` 时，默认使用：

```text
APP_PUBLIC_URL + /api/auth/oauth/{provider}/callback
```

修改配置后需要重启 API。

未配置 Client ID / Secret 时：

- `/api/auth/providers` 返回对应 provider 的 `false`
- 登录框不显示对应按钮
- 直接访问 OAuth 接口返回 `503`

## 登录流程

```text
用户点击 GitHub / Google 登录
  ↓
GET /api/auth/oauth/{provider}/start
  ↓ 设置 state Cookie，跳转第三方授权页
第三方授权页
  ↓
GET /api/auth/oauth/{provider}/callback?code=...&state=...
  ↓ 校验 state、交换 access token、读取用户和已验证邮箱
创建或登录本地账号
  ↓ 设置 HttpOnly 会话 Cookie
跳转回 APP_PUBLIC_URL
```

## 账号规则

- 第三方已验证邮箱是必需条件
- 第一次登录会自动创建本地账号
- 如果已存在同邮箱且已验证的本地账号，会绑定到该账号
- 如果同邮箱本地账号尚未验证，会拒绝自动绑定，避免账号接管
- 第三方账号会保存到 `OAuthAccount` 表
- 登录成功后仍使用 CAI 自己的 HttpOnly Cookie 会话，不把第三方 token 返回前端

## 账号绑定与解绑

登录后可以在账户面板的“登录方式”中：

- 查看 GitHub / Google 绑定状态
- 主动绑定 GitHub / Google
- 解绑 GitHub / Google

绑定流程会复用 OAuth 授权，但回调会校验当前登录会话，并把第三方账号绑定到当前 CAI 用户，而不是创建新账号。

解绑保护：

- 如果账号已经设置本地密码，或还有其他登录方式，可以正常解绑
- 如果被解绑的 provider 是账号唯一登录方式，会拒绝解绑
- 需要先在账户面板“设置密码”，或通过“忘记密码”设置本地密码，再解绑

相关接口：

```text
GET    /api/auth/oauth/accounts
GET    /api/auth/oauth/github/start?mode=link
GET    /api/auth/oauth/google/start?mode=link
DELETE /api/auth/oauth/github
DELETE /api/auth/oauth/google
```

## 密码与找回

第三方登录创建的账号默认没有本地密码。

可以在账户面板点击“设置密码”，设置后即可使用邮箱密码登录；也可以通过“忘记密码”设置本地密码。

## 安全措施

- `state` 随机生成并保存在 HttpOnly Cookie 中
- 回调严格校验 `state`
- 第三方 access token 只在服务端使用
- 只接受第三方验证过的邮箱
- Google 使用 OpenID Connect 标准用户信息接口
- OAuth 入口和回调有限流
- 登录、注册、绑定、解绑和失败都会写入认证审计日志
- 不记录第三方 access token

## 审计事件

- `oauth_login`：已有绑定账号登录
- `oauth_register`：首次第三方登录并创建账号
- `oauth_link`：登录或主动绑定第三方账号
- `oauth_unlink`：解绑第三方账号
- `oauth_error`：授权失败、state 失效、邮箱不可用等

## 当前限制

- 暂未提供微信、QQ、Apple 等 provider
- 本地开发需要 OAuth 回调地址与 `*_OAUTH_REDIRECT_URI` 完全一致
- 不同第三方平台的回调域名、审核要求和邮箱返回规则不同，需要分别配置
