# CAI 设计系统

本文件定义 CAI 前端的统一视觉与交互规范。新增页面、组件和样式时应优先复用现有令牌和模式，避免重新引入散落的魔法数字。

## 1. 设计令牌

统一定义在 `apps/web/src/styles/base.scss` 的 `:root`，暗色主题在 `:root[data-theme="dark"]` 中覆盖。

### 字体

| 令牌 | 用途 |
| --- | --- |
| `--font-ui` | 全站界面字体栈 |
| `--font-mono` | 代码、模型标识、技术信息 |
| `--text-2xs` | 极少量辅助信息 |
| `--text-xs` | 辅助说明 |
| `--text-sm` | 次级正文 |
| `--text-base` | 常规界面文字 |
| `--text-md` | 主要内容、消息正文 |
| `--text-lg` | 区块标题 |
| `--text-xl` | 页面级标题 |
| `--text-2xl` | 重点展示标题 |

正文最小字号不应低于 11px，常规可读内容应保持在 13px 以上。

### 间距与圆角

- 间距使用 4px 基准：`--space-1` 到 `--space-6`
- 圆角统一使用：`--radius-xs`、`--radius-sm`、`--radius-md`、`--radius-lg`、`--radius-xl`、`--radius-pill`
- 不再新增 7px、9px、11px 等零散圆角

### 控件高度

- `--control-sm`：30px，紧凑工具按钮
- `--control-md`：36px，常规按钮
- `--control-lg`：42px，主要表单和主操作

### 语义色

| 令牌 | 用途 |
| --- | --- |
| `--success` / `--success-strong` / `--success-soft` | 成功、在线、已启用 |
| `--warning` / `--warning-strong` / `--warning-soft` | 警告、待处理、未验证 |
| `--danger` / `--danger-strong` / `--danger-soft` | 错误、删除、离线 |
| `--accent` / `--accent-strong` / `--accent-soft` | 品牌主色和主操作 |

暗色主题必须使用语义令牌，不应直接写死浅色背景（例如 `#fff0ec`、`#edf8f3`）。

## 2. 可访问性

- 所有可交互元素必须支持键盘焦点，统一使用 2px 主色焦点环
- 正文和辅助文字满足 WCAG AA 对比度要求
- 图标按钮必须提供 `aria-label` 或可见文本
- 装饰性图标使用 `aria-hidden="true"`
- 危险操作必须二次确认
- 支持 `prefers-reduced-motion`
- 支持 `forced-colors` 高对比度模式

## 3. 弹窗与抽屉

| 类型 | 宽度 |
| --- | --- |
| 账号表单弹窗 | 480px |
| 删除确认弹窗 | 460px |
| 用量统计 | 720px |
| 知识库抽屉 | 900px |
| 工作区资料库 | 700px |
| 个性化设置 | 430px |
| 命令中心 | 700px |

规范：

- 弹窗最大高度为视口高度减去安全边距，内容区内部滚动
- 移动端宽度不超过 `100vw - 24px` 或全宽抽屉
- 遮罩统一使用 `--overlay` 和 `--overlay-blur`
- 主弹窗统一使用 `--shadow-lg`
- 关闭按钮保持 32–36px 点击区域并提供可访问名称

## 4. 响应式断点

- `760px`：侧栏转为抽屉、聊天头部精简
- `620px`：命令中心转为底部弹层
- `560px`：输入区工具按钮转为图标模式
- `520px`：账号弹窗、设置和模型菜单进入紧凑模式
- `420px`：用量统计隐藏非关键图表信息

## 5. 交互状态

- Hover：仅改变颜色、边框或背景，不做大幅位移
- Focus：统一焦点环，不依赖颜色单独表达
- Disabled：降低透明度并显示 `not-allowed`
- Loading：按钮内显示旋转图标并禁用重复提交
- 错误：优先在操作上下文中展示，不只依赖颜色

## 6. 样式落地顺序

1. `base.scss`：令牌、布局和基础组件
2. 组件 SCSS：组件私有样式
3. `design-system.scss`：全局可访问性、语义色和统一交互兜底

组件内不要重复定义全局语义色和焦点样式。

## 7. SCSS 工程规范

- 全站样式统一使用 `.scss`
- 全局可复用 mixin 放在 `styles/_mixins.scss`
- 组件样式与组件同名，放在组件目录内
- 优先使用 CSS 自定义属性承载主题令牌，SCSS 用于 mixin、嵌套和编译期逻辑
- 新增样式必须复用现有令牌，避免继续堆叠独立魔法数字
- 使用 `@use` 引入 SCSS 模块，不使用已废弃的 `@import`
