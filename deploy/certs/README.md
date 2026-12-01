# TLS 证书目录

Nginx 从该目录读取：

- `fullchain.pem`
- `privkey.pem`

## 本地或测试环境

运行：

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File tools/generate-dev-cert.ps1
```

生成的是自签名证书，浏览器会提示不受信任，仅用于本地验证。

## 生产环境

使用 Let's Encrypt 或其他 CA 签发的证书，并把 `fullchain.pem` 和 `privkey.pem` 放到该目录。

证书文件不会提交到 Git。
