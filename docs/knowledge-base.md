# 知识库 / RAG

知识库让 CAI 可以基于用户自己的资料回答问题，而不是只依赖模型本身的知识。

## 使用方式

1. 在输入框下方点击“知识库”
2. 新建一个知识库
3. 上传文件或直接粘贴文本
4. 选择“使用”该知识库
5. 正常提问

回答完成后，消息下方会出现“参考资料”，可以展开查看检索到的原文片段。

## 支持的文件

- PDF
- DOCX
- XLSX
- TXT
- Markdown
- CSV
- JSON
- LOG

单个文件最大 10MB，提取文本最多 500,000 字符。

## 检索方式

支持关键词检索和语义检索，并自动混排：

### 关键词检索
- 中文按二元词切分
- 英文和数字按单词切分
- 根据词频和文档频率计算相关度
- 不需要额外服务，作为默认回退方案

### 语义检索（可选）
配置 Embedding 后：

- 上传或添加资料时生成向量
- 提问时生成查询向量
- 使用余弦相似度计算语义相关度
- 与关键词分数混合排序，同时保留精确匹配能力

配置示例（Gemini）：

```env
EMBEDDING_PROVIDER="gemini"
EMBEDDING_MODEL="gemini-embedding-001"
EMBEDDING_DIMENSIONS=768
EMBEDDING_MAX_CHUNKS=600
```

也可以使用 OpenAI 兼容服务：

```env
EMBEDDING_PROVIDER="openai-compatible"
EMBEDDING_BASE_URL="https://api.openai.com/v1"
EMBEDDING_API_KEY="sk-..."
EMBEDDING_MODEL="text-embedding-3-small"
EMBEDDING_DIMENSIONS=768
```

未配置 Embedding 时会自动使用关键词检索。

已有知识库可以在详情中点击“重建语义索引”，为尚未向量化的片段补齐向量。

## 上下文注入

检索到的片段会作为参考资料加入系统提示词，要求模型优先依据资料回答，并在回答中使用 `[1]`、`[2]` 这样的编号引用。

参考资料会保存在助手消息的 `citations` 字段中，刷新页面后仍然可以查看。

## 局限性

- 关键词检索不理解同义词和语义相近表达，语义检索可以缓解，但仍不是万能
- 语义向量默认只覆盖每个知识库前 600 个片段，其余片段仍可通过关键词命中；可用 `EMBEDDING_MAX_CHUNKS` 调整
- 使用 Embedding 会额外消耗对应服务的额度
- 资料很多时，检索会遍历知识库片段；建议按主题拆分知识库
- 扫描版 PDF 如果没有文字层，无法提取内容
- 关键词检索最多读取 5,000 个片段参与匹配
- 模型不一定会完全遵守引用要求，引用块展示的是系统实际检索到的资料

## 数据位置

- 知识库、文档和片段保存在 MySQL
- 上传的原始文件保存在 `apps/api/uploads/knowledge`
- 删除知识库或文档时会同步删除对应文件和片段
