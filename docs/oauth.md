# 第三方登录（GitHub OAuth）

CAI 支持 GitHub OAuth 登录，同时保留邮箱密码登录。

## 创建 GitHub OAuth App

在 GitHub：

```text
Settings → Developer settings → OAuth Apps → New OAuth App
```

填写：

- Application name：`CAI`
- Homepage URL：你的站点地址
- Authorization callback URL：OAuth 回调地址

### 生产环境

```text
https://你的域名/api/auth/oauth/github/callback
```

### 本地开发

```text
http://127.0.0.1:4000/api/auth/oauth/github/callback
```

本地必须把 `GITHUB_OAUTH_REDIRECT_URI` 显式设置为上面的地址，并确保与 GitHub OAuth App 中完全一致。

## 配置

```env
GITHUB_CLIENT_ID=""
GITHUB_CLIENT_SECRET=""
GITHUB_OAUTH_REDIRECT_URI="http://127.0.0.1:4000/api/auth/oauth/github/callback"
```

生产环境不填 `GITHUB_OAUTH_REDIRECT_URI` 时，默认使用：

```text
APP_PUBLIC_URL + /api/auth/oauth/github/callback
```

修改配置后需要重启 API。

未配置 Client ID / Secret 时：

- `/api/auth/providers` 返回 `github: false`
- 登录框不显示 GitHub 按钮
- 直接访问 OAuth 接口返回 `503`

## 登录流程

```text
用户点击 GitHub 登录
  ↓
GET /api/auth/oauth/github/start
  ↓ 设置 state Cookie，跳转 GitHub
GitHub 授权页
  ↓
GET /api/auth/oauth/github/callback?code=...&state=...
  ↓ 校验 state、交换 access token、读取 GitHub 用户和邮箱
创建或登录本地账号
  ↓ 设置 HttpOnly 会话 Cookie
跳转回 APP_PUBLIC_URL
```

## 账号规则

- GitHub 已验证邮箱是必需条件
- 第一次登录会自动创建本地账号
- 如果已存在同邮箱且已验证的本地账号，会绑定到该账号
- 如果同邮箱本地账号尚未验证，会拒绝自动绑定，避免账号接管
- GitHub 账号会保存到 `OAuthAccount` 表
- 登录成功后仍使用 CAI 自己的 HttpOnly Cookie 会话，不把 GitHub token 返回前端

## 账号绑定与解绑

登录后可以在账户面板的“登录方式”中：

- 查看 GitHub 绑定状态
- 主动绑定 GitHub
- 解绑 GitHub

绑定流程会复用 OAuth 授权，但回调会校验当前登录会话，并把 GitHub 账号绑定到当前 CAI 用户，而不是创建新账号。

解绑保护：

- 如果账号已经设置本地密码，可以正常解绑
- 如果账号没有本地密码，且 GitHub 是唯一登录方式，会拒绝解绑
- 需要先通过“忘记密码”设置本地密码，再解绑 GitHub

相关接口：

```text
GET /api/auth/oauth/accounts
GET /api/auth/oauth/github/start?mode=link
DELETE /api/auth/oauth/github
```

## 密码与找回

GitHub 创建的账号没有本地密码。

可以通过“忘记密码”设置本地密码，之后即可使用邮箱密码登录。

## 安全措施

- `state` 随机生成并保存在 HttpOnly Cookie 中
- 回调严格校验 `state`
- GitHub access token 只在服务端使用
- 只接受 GitHub 验证过的邮箱
- OAuth 入口和回调有限流
- 登录、注册、绑定和失败都会写入认证审计日志
- 不记录 GitHub access token

## 审计事件

- `oauth_login`：已有绑定账号登录
- `oauth_register`：首次 GitHub 登录并创建账号
- `oauth_link`：登录或主动绑定 GitHub
- `oauth_unlink`：解绑 GitHub
- `oauth_error`：授权失败、state 失效、邮箱不可用等

## 当前限制

- 暂未提供 Google、微信、QQ、Apple 等 provider
- 本地开发需要 GitHub OAuth App 的回调地址与 `GITHUB_OAUTH_REDIRECT_URI` 完全一致
