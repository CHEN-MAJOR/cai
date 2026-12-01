# 运维与安全

## 接口限流

默认按来源 IP 限流：

- 全站：300 次/分钟
- 注册：5 次/分钟
- 登录：10 次/分钟
- 聊天：30 次/分钟
- 上传附件：20 次/分钟
- 模型连接测试：10 次/分钟
- 知识库上传：20 次/分钟
- 知识库添加文本：30 次/分钟
- 知识库重建索引：5 次/分钟
- 知识库搜索：60 次/分钟
- 联网搜索：20 次/分钟
- 网页读取：20 次/分钟

健康检查接口不受限流影响。超过限制时返回 `429`。

如果部署在 Nginx 或其他反向代理后面，需要在 Fastify 中开启 `trustProxy`，否则所有请求会被识别为代理的 IP。对应配置：

```env
TRUST_PROXY=true
```

## 上传校验

附件上传会同时检查：

- 扩展名是否在支持列表内
- PDF 是否以 `%PDF-` 开头
- DOCX / XLSX 是否为 ZIP 容器
- 文本文件是否为有效 UTF-8，且不包含二进制空字符
- JSON 文件是否能正常解析
- 文件大小是否超过 10MB

即使文件通过校验，解析失败时仍会返回 `422`。

## 用量统计与周额度

页面顶部和侧栏提供“用量统计”面板，数据来自：

```text
GET /api/usage
```

统计当前用户本周和全部的：

- 会话数、活跃会话数
- 消息数、提问数、AI 回复数
- 输入 / 输出 / 总 Token
- 每日用量
- 模型分布

可以在 `apps/api/.env` 设置每周 Token 软额度：

```env
WEEKLY_TOKEN_QUOTA=1000000
```

`0` 表示不限制。设置为正数后，面板会显示已用百分比和剩余 Token。

## 数据库备份

项目提供 PowerShell 备份脚本，备份内容包括：

- MySQL 数据库
- `apps/api/uploads` 附件和知识库原始文件目录

执行：

```powershell
npm run db:backup
```

输出目录示例：

```text
backups/
└─ cai-20261201-120000/
   ├─ cai.sql
   └─ uploads/
```

`backups/` 已加入 `.gitignore`，不会提交到 GitHub。

建议至少每天备份一次，并定期把备份复制到另一台机器或对象存储。

## 数据库恢复

恢复会覆盖当前数据库，请先停止应用。

```powershell
npm run db:restore -- -BackupDir backups/cai-20261201-120000
```

确认时输入 `YES`。如果备份目录中存在 `uploads`，附件和知识库原始文件也会恢复。

## 自动化测试

运行全部测试：

```powershell
npm test
```

分别运行：

```powershell
npm run test -w @cai/api
npm run test -w @cai/web
```

说明：

- API 测试需要 MySQL 可用
- API 测试使用独立测试用户，并在结束后清理
- Web 测试不依赖浏览器
- 测试不会调用真实模型；Mock 模型覆盖推理、内容和 Token 统计

## CI

仓库包含 GitHub Actions：

```text
.github/workflows/ci.yml
```

每次推送 `main` 或创建 Pull Request 时会：

1. 启动 MySQL 8.4
2. 安装依赖
3. 生成 Prisma Client
4. 应用数据库迁移
5. 构建前后端
6. 运行测试

CI 使用 `AI_PROVIDER=mock`，不会消耗真实模型额度。

## 仍然需要注意

- 访客身份依赖客户端 `x-user-id`，不适合直接作为公网多租户服务
- 限流按 IP 生效，共享网络下的用户会共用额度
- 数据库和附件仍需自行做好异地备份
- 如果开放公网访问，建议增加 HTTPS、反向代理、防火墙和更严格的账号权限
