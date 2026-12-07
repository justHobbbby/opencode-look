# `look` 插件需求规格说明书（Requirements Specification）

> 文档版本：2026-12-04  
> 适用源码：`opencode-look/look.ts`（当前工作树，1941 行；包版本 `0.2.1`）  
> 文档性质：描述**当前已实现且被测试约束的行为**，不是路线图或愿望清单。  
> 关键约定：`MUST` / `SHALL` 为强制需求；`SHOULD` 为建议但当前实现已满足；标注「已知限制/候选硬化项」的内容**不是需求**，而是当前实现的已知不完美之处。

## 0. 文档目的与使用说明

本文件供**另一个 AI 做独立源码复审**使用。复审目标是判断 `look.ts` 是否满足本文列出的需求，而不是重新设计产品。复审时应将 `look.ts` 全文一并提供给复审 AI；本文件不内联源码。本文与 README、兼容性报告的分工如下：

- `REQUIREMENTS.md`（本文件）：规范性需求、边界语义、验收标准、测试追溯。
- `README.md`：面向用户的使用说明。
- `opencode-2.0-compat-report.md`：历史兼容性事实、运行时验证记录、已知限制来源。

### 0.1 复审 AI 的执行方法

对每条需求执行以下步骤，并在复审报告中逐条记录：

1. 依据「实现位置」列定位 `look.ts` 的符号与行号（行号可能随源码漂移，应以符号名为准）。
2. 判断实现是否满足需求，标记为 `Satisfied` / `Violated` / `Unclear` / `Not implemented`。
3. 若为 `Violated` 或 `Unclear`，引用具体源码行，说明偏差，并给出**最小修复建议**（不要求重构）。
4. 对照「需求 → 测试追溯矩阵」，确认该需求是否有测试约束；测试缺失不应自动判为违规，但应标注 `Untested`。
5. 对「已知限制/候选硬化项」只做风险提示，不按需求违规处理。

### 0.2 状态标记

| 标记 | 含义 |
|---|---|
| `Satisfied` | 源码行为与需求一致，且有测试或可静态验证的证据。 |
| `Violated` | 源码行为与需求冲突。 |
| `Unclear` | 源码路径存在歧义、依赖宿主未文档化行为，或证据不足。 |
| `Not implemented` | 需求描述的能力不存在。 |
| `Untested` | 实现存在，但没有对应自动化测试。 |

### 0.3 当前验证状态（上下文，非需求）

截至本任务，在仓库根目录执行 `npm test` 的结果为：

- 单元测试 **101/101 PASS**（`node --experimental-strip-types --test test/unit/*.test.ts`）。
- 安装布局测试 **PASS**（`test/install-layout.test.sh`）。
- `test/unit/fail-closed.test.ts` 贡献 **22** 个用例：`N1–N6`（6）、`A1–A12`（12）、`B1`/`B4`（2）、2 个 known-limitation 用例。
- 当前验证环境 Node 为 **v22.22.2**。

该状态仅说明测试通过，不替代逐条需求复审。

## 1. 范围 / 非目标

### 1.1 范围内

`look` 是一个单文件 OpenCode 插件，向 agent 暴露一个显式视觉工具：

- 读取**一个本地图片文件**，Base64 编码为 `data:` URL。
- 通过 **OpenAI 兼容的 `/chat/completions`** 接口发送给视觉模型。
- 把模型返回的**纯文本描述**返回给 agent。
- 支持 OpenCode v1（插件工厂 + tuple options）与 v2（`Plugin.define` + 目录包 `ctx.options`）两种加载形态。
- 支持 host 模式（`provider/model`）与 direct 模式（自定义 `baseUrl` / legacy env-only）。
- 对协议、图片能力、凭据来源、远端发送做安全门控与错误返回。

### 1.2 非目标（明确的非需求）

以下能力**当前不存在，也不应被复审为缺陷**：

- 不支持原生 Anthropic / Google / Gemini / Bedrock / Vertex 协议；只支持 OpenAI 兼容 chat completions。
- 不自动继承当前 agent/session 的模型；模型必须由 tool arg、插件选项或 `LOOK_MODEL` 显式给出。
- 不存在 `remotePolicy` 配置项，也不存在 `LOOK_TRUST_REMOTE_ENDPOINT` 环境变量；没有插件级 fail-closed 远端策略。
- 不做视频、PDF、OCR、自动关键帧提取；一次调用只处理一张图片。
- 不做图片持久化、缓存或上传队列。
- 不做热重载；配置变更需重启 OpenCode。
- 不修改宿主 `opencode.json` / `opencode.jsonc`。

## 2. 术语

| 术语 | 含义 |
|---|---|
| plugin options | 传给插件的配置对象。v1 为插件 tuple 的第二个元素；v2 为目录包条目的 `options`。 |
| host mode | 模型引用为 `provider/model`，通过宿主 provider 目录解析 base URL、凭据、wire model ID、协议与图片能力。 |
| direct mode | 不走宿主目录；`baseUrl` 来自插件选项或 `LOOK_API_BASE_URL`，模型按原样作为 wire model。 |
| legacy env-only | 无插件 `model` 且无 tool `model`，仅由 `LOOK_MODEL` 提供模型；即使含 `/` 也整体作为 wire model，并进入 direct mode。 |
| provider / model | 宿主目录中的 provider ID 与 model ID。`parseModelRef` 在**第一个** `/` 处切分；`modelID` 可继续包含 `/`。 |
| wire model ID | 实际写入请求体 `model` 字段的值；可能来自 `model.api.id`、`modelID` 或原样字符串。 |
| origin | URL 的 `scheme://host:port`。scheme 或 port 变化都视为不同 origin。 |
| credential kinds | `key` / `oauth` / `none` / `external`。`external` 表示宿主使用外部凭据源，`look` 无法读取。 |
| endpoint | 解析后的发送目标：providerID、modelID、baseUrl、apiKey、credentialKind、protocol、imageCapable、source、hostCredential。 |
| protocol hint | 宿主 provider/model 的包名或 npm 名称，用于判断是否 OpenAI 兼容。 |
| reasoning mode | `effort`（发送 `reasoning_effort`）/ `none-disabled`（DeepSeek 发送 `thinking.disabled`）/ `none-omitted`（两者都不发送）。 |
| omission memo | 记录某 host/provider/model 曾拒绝某 reasoning 字段，后续请求直接省略。 |
| loopback | `localhost`、`127.0.0.1`、`::1`、`[::1]`、`0.0.0.0`。 |
| TOCTOU | stat 预检查与 readFile 之间的文件变化窗口；当前实现通过读取后再次检查大小来缓解。 |

## 3. 功能需求

> 说明：下表「实现位置」均指当前 `look.ts`。行号用于快速定位，复审时应同时核对符号名（如 `resolveSettings`、`runLook`）。

### 3.1 Tool interface（`R-TOOL-*`）

| ID | 需求 | 实现位置 |
|---|---|---|
| R-TOOL-01 | 工具 MUST 接受 `path`（必填字符串）、`prompt`（可选字符串）、`model`（可选字符串）三个参数。 | `look.ts:1770-1776`（v1）、`look.ts:1837-1843`（v2） |
| R-TOOL-02 | 在 plugin options 解析成功之后，`path` 缺失/非字符串/去空白为空 MUST 返回 `look: invalid path argument`，且不得读取文件或发起网络请求。 | `look.ts:1616-1622` |
| R-TOOL-03 | `model` 参数存在但非字符串时 MUST 返回 `look: config error: invalid-option: ...`；空字符串 MUST 视为未提供。 | `look.ts:542-549` |
| R-TOOL-04 | `prompt` 参数为非空字符串时 MUST 优先于插件 `defaultPrompt`、环境变量与内置提示；非字符串或空字符串在 settings 层被忽略并回退。 | `look.ts:597-602` |
| R-TOOL-05 | 一次调用 MUST 只处理一张图片；v1 `execute` 返回 `string` 或 `{ title, output, metadata }`；v2 `execute` 返回 `{ output: { text }, content, metadata }`。 | `look.ts:1696-1710`、`look.ts:1866-1871` |

### 3.2 Image pipeline（`R-IMG-*`）

| ID | 需求 | 实现位置 |
|---|---|---|
| R-IMG-01 | 路径解析 MUST 支持：绝对路径原样使用；以 `~` 开头时拼接到 `homedir()`；其他相对路径相对 `context.directory`，其次 `context.worktree`，最后 `process.cwd()`；结果 MUST `normalize`。 | `look.ts:259-270` |
| R-IMG-02 | 发送前 MUST 对解析后的路径执行 `stat`；失败返回 `look: file not found: <path>`；非普通文件返回 `look: not a file: <path>`。 | `look.ts:1626-1635` |
| R-IMG-03 | 读取前 MUST 用 `stat.size` 做大小预检查；超过 `maxImageBytes` 返回 `look: image too large (...)`。 | `look.ts:1637-1639` |
| R-IMG-04 | MIME MUST 由扩展名决定（大小写不敏感）：`.png`、`.jpg`/`.jpeg`、`.gif`、`.webp`、`.bmp`、`.svg`；其他扩展名 MUST 返回 `look: unsupported image type '<ext>'; supported: png jpg jpeg gif webp bmp svg`。 | `look.ts:272-290`、`look.ts:1641-1645` |
| R-IMG-05 | 读取文件后 MUST 再次检查实际字节数是否超过 `maxImageBytes`，作为 TOCTOU 缓解；超限返回同 IMG-03 错误。 | `look.ts:1647-1650` |
| R-IMG-06 | 读取后 MUST 按扩展名对应 MIME 校验 magic bytes；不匹配返回 `look: file content does not match its <ext> extension (expected <mime>)`。 | `look.ts:292-311`、`look.ts:1651-1653` |
| R-IMG-07 | 通过校验后 MUST 生成 `data:<mime>;base64,<data>`，且图片字节只用于本次请求，不持久化。 | `look.ts:1654` |

### 3.3 Model reference semantics（`R-MODEL-*`）

| ID | 需求 | 实现位置 |
|---|---|---|
| R-MODEL-01 | `parseModelRef` MUST 在第一个 `/` 处切分；首字符为 `/`、末尾为 `/`、或没有 `/` 时返回 `undefined`；`modelID` 可包含后续 `/`。 | `look.ts:488-493` |
| R-MODEL-02 | 除 R-MODEL-03 的 legacy env-only 外，当模型能解析为 `provider/model` 时 MUST 进入 host mode，并保留 `modelRef`。 | `look.ts:561-581` |
| R-MODEL-03 | legacy env-only 条件为「无插件 `model` 且无 tool `model`」；此时 MUST 进入 direct mode，把整个 `LOOK_MODEL` 值作为 wire model，即使其中含 `/`。 | `look.ts:562-569` |
| R-MODEL-04 | 模型不能解析为 `provider/model` 时：若插件 `baseUrl` 已配置，或未配置插件 `model`，MUST 进入 direct mode；否则 MUST 返回 `model-invalid`。 | `look.ts:570-581` |
| R-MODEL-05 | 裸插件 `model` 且无 `baseUrl` MUST 返回 `model-invalid`（错误信息要求 `provider/model`）。 | `look.ts:574-578` |
| R-MODEL-06 | host mode 下若缺少 `modelRef` MUST 返回 `model-invalid`。 | `look.ts:1237-1242` |
| R-MODEL-07 | 插件 MUST NOT 自动读取或继承当前 session/agent 的模型。 | `look.ts` 全文无 session 模型读取；对照 `README.md:176-182` |

### 3.4 配置来源与硬优先级（`R-CFG-*`）

配置来源包括：tool 参数、plugin options、环境变量、内置默认值。以下优先级为硬契约，**高优先级值存在时不得被低优先级覆盖**：

| 设置 | 高 → 低 |
|---|---|
| `model` | tool arg `model` > plugin `model` > `LOOK_MODEL` > error |
| `baseUrl` | plugin `baseUrl` > host-resolved > `LOOK_API_BASE_URL` > error |
| `apiKey` | plugin `apiKey` > host credential > `LOOK_API_KEY` > `""`（仅 loopback 允许空） |
| `reasoningEffort` | plugin > `LOOK_REASONING_EFFORT` > `"low"` |
| `prompt` | tool arg `prompt` > plugin `defaultPrompt` > `LOOK_DEFAULT_PROMPT` > built-in |
| `maxImageBytes` / `timeoutMs` | plugin option > env > default |

| ID | 需求 | 实现位置 |
|---|---|---|
| R-CFG-01 | `normalizeOptions` MUST 接受 `undefined`/`null` 为空配置、接受普通对象；数组或其他类型 MUST 返回 `invalid-option`。 | `look.ts:417-486` |
| R-CFG-02 | 模型 MUST 按上表解析；全部缺失时返回 `model-missing`。 | `look.ts:551-559` |
| R-CFG-03 | `baseUrl` MUST 按上表解析；direct 或 host 模式缺失时返回 `base-url-missing`。 | `look.ts:1196-1205`、`look.ts:1266-1276` |
| R-CFG-04 | `apiKey` MUST 按上表解析；非 loopback 且最终为空时返回 `credential-missing`。 | `look.ts:1207-1213`、`look.ts:1292-1305` |
| R-CFG-05 | `reasoningEffort` MUST 只接受 `none\|low\|high\|max`，默认 `low`；非法值 MUST 返回 `invalid-option`，错误信息包含允许值。 | `look.ts:513-527`、`look.ts:456-464` |
| R-CFG-06 | `prompt` MUST 按上表回退；内置提示以 `Describe this image` 开头。 | `look.ts:155-156`、`look.ts:597-602` |
| R-CFG-07 | `maxImageBytes` / `timeoutMs` MUST 只接受正数（数字或非空数字字符串），并向下取整；默认分别为 `10485760` 与 `120000`。 | `look.ts:403-415`、`look.ts:473-483`、`look.ts:586-595` |
| R-CFG-08 | `allowUnknownProtocol` MUST 为布尔值，默认 `false`；`null` 视为未提供；其他类型返回 `invalid-option`。 | `look.ts:466-471` |
| R-CFG-09 | 支持的 ENV MUST 包括 `LOOK_API_BASE_URL`、`LOOK_API_KEY`、`LOOK_MODEL`、`LOOK_DEFAULT_PROMPT`、`LOOK_REASONING_EFFORT`、`LOOK_MAX_IMAGE_BYTES`、`LOOK_TIMEOUT_MS`。 | `look.ts:20-27`、`look.ts:533-616` |
| R-CFG-10 | 配置错误 MUST 在**工具执行期**以 `look: config error: <code>: <message>` 返回，而不是在插件加载期抛出。 | `look.ts:226-233`、`look.ts:1616-1618` |

### 3.5 Fail-closed 与边界语义（`R-FC-*`）

| ID | 需求 | 实现位置 |
|---|---|---|
| R-FC-01 | 高优先级 `model` 存在但无法解析（provider/model 不存在）时 MUST 返回 `provider-not-found` / `model-not-found`，**不得**回退到环境变量或其他模型。 | `look.ts:1232-1261`、`look.ts:1250-1256` |
| R-FC-02 | 插件 `baseUrl` 存在但非法时 MUST 返回 `base-url-missing`，不得回退到 host 或 `LOOK_API_BASE_URL`。 | `look.ts:1266-1276` |
| R-FC-03 | 插件 `apiKey` 类型非法时 MUST 返回 `invalid-option`；非空但错误的值 MUST 被原样使用，不得被 host/env key 静默替换。 | `look.ts:442-447`、`look.ts:1292-1298` |
| R-FC-04 | 插件 `reasoningEffort` 非法时 MUST 返回 `invalid-option`，不得回退到 `LOOK_REASONING_EFFORT`。 | `look.ts:456-464`、`look.ts:583-584` |
| R-FC-05 | 插件 `maxImageBytes` / `timeoutMs` 非法时 MUST 返回 `invalid-option`，不得回退到环境变量或默认值。 | `look.ts:473-483` |
| R-FC-06 | 空字符串边界：`model`、`baseUrl`、`apiKey`、`defaultPrompt` 的空字符串 MUST 视为未提供；`reasoningEffort: ""` MUST 返回 `invalid-option`。 | `look.ts:428-464`、`look.ts:513-527` |
| R-FC-07 | `null` 对所有已声明选项 MUST 视为未提供（`allowUnknownProtocol`、`maxImageBytes`、`timeoutMs`、`reasoningEffort` 等）。 | `look.ts:428-483`、`look.ts:456-471` |
| R-FC-08 | 任何配置错误 MUST 在发起 HTTP 请求前返回；对应 `fetch` 调用次数 MUST 为 0。 | `look.ts:1616-1661`、`look.ts:1683` |
| R-FC-09 | `tool arg model` MUST 优先于插件/环境模型，即使该 arg 后续解析失败；不得因失败而改用低优先级模型。 | `look.ts:542-559` |

### 3.6 Host resolution 与 origin binding（`R-HOST-*`）

| ID | 需求 | 实现位置 |
|---|---|---|
| R-HOST-01 | v1 MUST 通过 `client.provider.list()` 读取宿主 provider 目录，并对同一 client 缓存目录（TTL 300s）。 | `look.ts:845-855`、`look.ts:160-162` |
| R-HOST-02 | v2 MUST 通过 `ctx.model.list()` / `ctx.provider.list()` 读取目录，接受 `{location,data}`、`data.items`、`data.all`、`items`、`all` 与裸数组；对 `ctx` 缓存 model/provider（300s）与 credential（60s）。 | `look.ts:937-980`、`look.ts:964-966` |
| R-HOST-03 | host 解析 MUST 只读取：base URL/path、credential、wire model ID、协议包名、`capabilities.input.image`；MUST NOT 读取宿主 variants 或 reasoning 设置。 | `look.ts:887-912`、`look.ts:1065-1125` |
| R-HOST-04 | v1 base URL MUST 按 `model.api.url` > `model.baseURL` > `provider.options.baseURL` / `baseUrl` > `provider.baseURL` 回退。 | `look.ts:897-904` |
| R-HOST-05 | v2 base URL MUST 按 `model.settings.baseURL` / `baseUrl` > `model.baseURL` > `provider.settings.baseURL` / `baseUrl` 回退。 | `look.ts:1104-1110` |
| R-HOST-06 | v1 adapter 凭据 MUST 为 `apiKey = firstNonEmpty(hostKey, firstNonEmpty(plugin apiKey, LOOK_API_KEY))`，其中 `hostKey = provider.key`；`hostCredential` MUST 表示 `hostKey` 是否非空；`credentialKind` 为 `key` 或 `none`。最终 endpoint resolver MUST 再按 `firstNonEmpty(plugin apiKey, hostKey, LOOK_API_KEY)` 解析（origin 不同时先清空 hostKey），即有效优先级为 **plugin `apiKey` > 宿主凭据（受 origin binding 约束）> `LOOK_API_KEY`**，与 R-CFG-04 一致。 | `look.ts:887-906`、`look.ts:1292-1298` |
| R-HOST-07 | v2 凭据 MUST 支持 `key`、`oauth`（取 access token）、`none`、`external`；`external` MUST 返回 `credential-external`；无 integration 或 integration 未提供 key 时，可回退到 `model.settings.apiKey` / `provider.settings.apiKey`，再回退 plugin/env key。最终 endpoint resolver 仍 MUST 按 plugin `apiKey` > 宿主凭据 > `LOOK_API_KEY` 解析（与 R-CFG-04 一致），宿主凭据不得覆盖 plugin key。 | `look.ts:982-1013`、`look.ts:1065-1102` |
| R-HOST-08 | origin binding：只要 endpoint 标记为 host credential（`hostCredential !== false`，含 `undefined`），且最终 origin 与宿主 origin 不同或任一 origin 未知，MUST 丢弃宿主 key，改为 plugin key 或 env key；scheme/port 变化均算不同 origin。 | `look.ts:1278-1298` |
| R-HOST-09 | provider/model 不存在时 MUST 分别返回 `provider-not-found` / `model-not-found`；宿主目录不可读时 MUST 返回 `config-error`。 | `look.ts:863-885`、`look.ts:1027-1062` |
| R-HOST-10 | 缓存 MUST 按宿主对象隔离（WeakMap），并提供测试用 `resetLookCaches`；负缓存 TTL 为 15s。 | `look.ts:622-699` |

### 3.7 Protocol 与图片能力门控（`R-PROTO-*`）

| ID | 需求 | 实现位置 |
|---|---|---|
| R-PROTO-01 | 协议分类 MUST 先匹配不兼容 hints（`anthropic`、`google`、`gemini`、`vertex`、`bedrock`、`amazon-bedrock`），再匹配兼容 hints；均不命中为 `unknown`。 | `look.ts:185-210`、`look.ts:710-719` |
| R-PROTO-02 | host mode 下不兼容协议 MUST 返回 `unsupported-protocol`。 | `look.ts:1307-1313` |
| R-PROTO-03 | host mode 下 `unknown` 协议 MUST 在 `allowUnknownProtocol !== true` 时返回 `unsupported-protocol`；设为 `true` 后允许尝试。 | `look.ts:1314-1319` |
| R-PROTO-04 | `imageCapable === false` MUST 返回 `not-image-capable`；`true` 或 `"unknown"` MUST 允许尝试。 | `look.ts:1321-1326` |
| R-PROTO-05 | direct mode MUST 跳过协议与图片能力门控，endpoint 的 `protocol` 为 `"unknown"`、`imageCapable` 为 `"unknown"`。 | `look.ts:1215-1229` |

### 3.8 Reasoning 语义（`R-REASON-*`）

| ID | 需求 | 实现位置 |
|---|---|---|
| R-REASON-01 | `low` / `high` / `max` MUST 发送顶层 `reasoning_effort`，且不发送 `thinking`。 | `look.ts:1184-1189`、`look.ts:1416-1418` |
| R-REASON-02 | DeepSeek 判定：host mode 下 `providerID.toLowerCase() === "deepseek"`；direct mode 下 hostname 为 `api.deepseek.com` 或 `*.deepseek.com`。 | `look.ts:1164-1170` |
| R-REASON-03 | `none` + DeepSeek MUST 发送 `{"thinking":{"type":"disabled"}}`，且不发送 `reasoning_effort`；metadata mode 为 `none-disabled`。 | `look.ts:1173-1182`、`look.ts:1419-1421` |
| R-REASON-04 | `none` + 非 DeepSeek MUST 两个字段都不发送；metadata mode 为 `none-omitted`；这是 best-effort，后端默认仍可能思考。 | `look.ts:1182`、`look.ts:1416-1421` |
| R-REASON-05 | 仅当「第 0 次尝试、确实发送了 reasoning 字段、plan 不是 `none-omitted`、HTTP status 为 400 或 422、响应体匹配 reasoning/thinking/effort/unsupported/unknown/invalid/parameter」时 MUST 重试，且**恰好一次**。 | `look.ts:1440`、`look.ts:1540-1557` |
| R-REASON-06 | 重试时 MUST 移除对应字段：effort 模式移除 `reasoning_effort`；DeepSeek none 模式移除 `thinking`；并把省略结果 memoize。 | `look.ts:1550-1556` |
| R-REASON-07 | memoization MUST 以 `host\|providerID\|modelID` 为键，并按字段分别记录；后续同键请求 MUST 从第一次请求起就省略该字段。 | `look.ts:1345-1379`、`look.ts:1487-1492` |
| R-REASON-08 | DeepSeek none 的重试 MUST 只 memoize `thinking`，不得连带 memoize `reasoning_effort`。 | `look.ts:1552-1554`；`transport.test.ts:358-393` |
| R-REASON-09 | 认证（401/403）、not-found（404）、rate-limit（429）、server（5xx）、timeout、abort、非 reasoning 响应体、以及 `none-omitted` 请求 MUST NOT 触发重试。 | `look.ts:1540-1559`、`look.ts:1512-1536` |

### 3.9 远端发送确认（`R-REMOTE-*`）

| ID | 需求 | 实现位置 |
|---|---|---|
| R-REMOTE-01 | 远端定义 MUST 为「合法 http(s) URL 且非 loopback」；loopback MUST NOT 触发确认。 | `look.ts:313-346`、`look.ts:770-772` |
| R-REMOTE-02 | v1 MUST 通过 `context.ask` 发起确认，payload 为 `{ permission: "look", patterns: [baseUrl], always: [baseUrl], metadata: { file } }`；是否真正弹窗取决于宿主 permission 规则；无 `ask` 时 MUST 放行；`ask` 抛错或拒绝时 MUST 返回 `look: user denied sending this image to a remote endpoint`，且不发起 fetch。 | `look.ts:915-929`、`look.ts:1663-1676` |
| R-REMOTE-03 | v2 仅当 `ctx.permission.assert` 存在**且** `toolContext.sessionID` 为字符串时 MUST 调用；API 缺失或 sessionID 缺失时 MUST 跳过确认并放行；`assert` 抛错时 MUST 拒绝发送。 | `look.ts:1128-1156` |
| R-REMOTE-04 | `confirmRemote` 依赖注入缺失或宿主 adapter 未提供该函数时，runLook MUST 放行（保持当前无缝体验）。 | `look.ts:1663-1676` |
| R-REMOTE-05 | 插件 MUST NOT 实现 `remotePolicy`、`LOOK_TRUST_REMOTE_ENDPOINT` 或插件级 fail-closed 远端策略。 | 全文无该配置；对照 `opencode-2.0-compat-report.md:480-485` |

当前实际体验（非需求，运行时事实）：v1 在用户 permission 配置为通配 allow / auto-approve 时表现为无缝；v2.0.27 因无 `permission.assert` 也不弹确认。证据：`opencode-2.0-compat-report.md:480-485`。

### 3.10 Transport（`R-TRANSPORT-*`）

| ID | 需求 | 实现位置 |
|---|---|---|
| R-TRANSPORT-01 | 请求 MUST `POST` 到 `<baseUrl 去掉末尾斜杠>/chat/completions`，`Content-Type: application/json`。 | `look.ts:1398`、`look.ts:1423-1427` |
| R-TRANSPORT-02 | 仅当 `apiKey` 非空时 MUST 发送 `Authorization: Bearer <key>`；空 key MUST 不发送该头。 | `look.ts:1399-1401` |
| R-TRANSPORT-03 | 请求体 MUST 包含 `model`（wire model ID）与一条 user 消息，内容顺序为 `image_url` 后接 `text`。 | `look.ts:1403-1414` |
| R-TRANSPORT-04 | 超时 MUST 使用 `AbortSignal.timeout(timeoutMs)`；若调用方提供 `AbortSignal`，MUST 用 `AbortSignal.any` 合并。 | `look.ts:1495-1498` |
| R-TRANSPORT-05 | 响应 MUST 解析 `choices[0].message.content`，支持字符串或由 `.text` 组成的数组；JSON 解析失败或文本为空 MUST 返回 `invalid-response`。 | `look.ts:1562-1579`、`look.ts:353-365` |
| R-TRANSPORT-06 | API 错误 MUST 解析 `error.message` / `error` 字符串，截断到 300 字符，并脱敏 API key 与 URL userinfo。 | `look.ts:1442-1471`、`look.ts:348-351` |

### 3.11 错误语义与脱敏（`R-ERR-*`）

| ID | 需求 | 实现位置 |
|---|---|---|
| R-ERR-01 | 配置错误 MUST 使用统一前缀 `look: config error: <code>: <message>`；稳定错误码 MUST 来自 `LookErrorCode` 联合类型。 | `look.ts:50-64`、`look.ts:226-233` |
| R-ERR-02 | 插件模块顶层加载 MUST NOT 因探测 `@opencode/plugin` 失败而抛错；选项校验 MUST 延迟到工具执行期。 | `look.ts:1896-1908`、`look.ts:1616-1618` |
| R-ERR-03 | API/网络错误 MUST 对 endpoint `apiKey` 做脱敏（长度 ≥ 4 的密钥替换为 `[redacted]`），并额外脱敏 URL 中的 userinfo。 | `look.ts:384-393`、`look.ts:1464-1470`、`look.ts:1531-1535` |
| R-ERR-04 | 超时、abort、网络错误 MUST 分别返回 `look: timed out after <ms>ms`、`look: aborted`、`look: network error: ...`。 | `look.ts:1520-1536` |
| R-ERR-05 | `runLook` 的兜底异常 MUST 返回 `look: error: <message>`；AbortError 特判为 `look: aborted`；该路径只做 URL userinfo 脱敏（不持有 endpoint key，见第 5 节风险）。 | `look.ts:1711-1715` |
| R-ERR-06 | 常规 API/网络/配置错误信息 MUST NOT 包含图片字节、data URL 或凭据；网络/API 错误中的 key MUST 被替换（兜底异常路径的残余风险见第 5 节）。 | `look.ts:1464-1470`、`look.ts:1534` |

稳定错误码（`LookErrorCode`，`look.ts:50-64`）：

| Code | 触发条件 |
|---|---|
| `invalid-option` | 插件选项/工具参数类型或值非法（含非法 `reasoningEffort`、非正数 limits）。 |
| `config-error` | 宿主目录不可读、adapter 抛错、host mode 缺少可用 adapter。 |
| `model-missing` | tool arg、插件、`LOOK_MODEL` 均未提供模型。 |
| `model-invalid` | host mode 缺少 `provider/model`，或裸模型在要求引用的场景下使用。 |
| `provider-not-found` | 宿主目录中找不到 provider。 |
| `model-not-found` | 指定 provider 下找不到 model。 |
| `base-url-missing` | 无可用 base URL，或 base URL 不是合法 http(s) URL。 |
| `credential-missing` | 非 loopback endpoint 最终没有可用凭据。 |
| `credential-external` | 宿主 provider 使用 `external` 凭据源。 |
| `unsupported-protocol` | 不兼容协议，或 unknown 协议未允许。 |
| `not-image-capable` | 宿主能力明确报告 `input.image === false`。 |
| `remote-denied` | 已声明但当前未由任何代码路径返回（见第 5 节）。 |
| `transport-error` | 网络错误、超时、abort、API 非 2xx、重试后仍失败。 |
| `invalid-response` | 响应不是合法 JSON，或没有可提取的文本。 |

### 3.12 Metadata 契约（`R-META-*`）

| ID | 需求 | 实现位置 |
|---|---|---|
| R-META-01 | 成功结果的 metadata MUST 只包含：`provider`、`model`、`protocol`、`credentialKind`、`source`、`reasoning.requested`、`reasoning.mode`、`reasoning.sent`、`reasoning.fallback`。 | `look.ts:1696-1710` |
| R-META-02 | metadata MUST NOT 包含凭据、图片数据、data URL、宿主 reasoning 状态或任何额外字段。 | `look.ts:1699-1709`；`transport.test.ts:316-356` |
| R-META-03 | v1 MUST 返回 `title: "Look"` 与 `output`；v2 MUST 把文本同时放入 `output.text` 与 `content`，并透传 metadata。 | `look.ts:1696-1698`、`look.ts:1866-1871` |

### 3.13 插件打包与加载（`R-PKG-*`）

| ID | 需求 | 实现位置 |
|---|---|---|
| R-PKG-01 | 实现 MUST 保持单一物理文件 `look.ts`，同时服务 v1 与 v2。 | `look.ts` 全文；`opencode-2.0-compat-report.md:363` |
| R-PKG-02 | v1 运行时导出面 MUST 只有 `default` 与 `look`；内部 API MUST 挂在导出的 `__test` 属性上，不得新增函数型命名导出。 | `look.ts:1913-1941`；`exports.test.ts:10-48` |
| R-PKG-03 | v2 MUST 使用 `Plugin.define({ id: "look", setup })`；`id` MUST 为 `"look"`。 | `look.ts:1822-1825` |
| R-PKG-04 | 模块启动 MUST 动态 `import("@opencode/plugin")`，仅当 `Plugin.define` 为函数时走 v2，否则回退 v1 工厂。 | `look.ts:1896-1908` |
| R-PKG-05 | v1 MUST 从插件 tuple 的第二个参数读取 options；v2 MUST 从 `ctx.options` 读取 options。 | `look.ts:1753-1757`、`look.ts:1831` |
| R-PKG-06 | v2 MUST 通过目录包 `<config-root>/look/{index.ts,package.json}` 承载 options；单独自动发现的 `plugins/look.ts` 拿不到 options，不得作为 v2 主配置。 | `README.md:99-119`、`scripts/install.sh:72-97` |
| R-PKG-07 | v1 MUST 注入系统指令 `LOOK_SYSTEM_INSTRUCTION`，且同一数组内只注入一次；v2 MUST 在 `ctx.session.hook("context")` 中注入 `{ type: "text", text }`，且只注入一次。 | `look.ts:164-165`、`look.ts:1796-1801`、`look.ts:1876-1887` |
| R-PKG-08 | v2 工具 input MUST 使用宿主 Schema（默认动态 `import("effect")`，失败时回退本地 schema）；v1 工具 args MUST 使用 zod（动态导入，失败时回退本地 shim）。 | `look.ts:1722-1742`、`look.ts:1758-1766`、`look.ts:1814-1820`、`look.ts:1826-1843` |

### 3.14 安装布局（`R-INSTALL-*`）

| ID | 需求 | 实现位置 |
|---|---|---|
| R-INSTALL-01 | `scripts/install.sh` MUST 写入 `<config-root>/look/index.ts` 与 `<config-root>/look/package.json`；`index.ts` MUST 与仓库 `look.ts` 字节一致。 | `scripts/install.sh:72-97`；`test/install-layout.test.sh:53-59` |
| R-INSTALL-02 | 生成的 `package.json` MUST 包含 `name: "opencode-look"`、`type: "module"`、`main: "./index.ts"`、`exports: "./index.ts"`；version MUST 取自仓库 `package.json`，缺失时回退 `0.2.1`。 | `scripts/install.sh:44-47`、`scripts/install.sh:89-97` |
| R-INSTALL-03 | 安装器 MUST 备份已存在的 `look/index.ts` 与 `look/package.json` 为 `.bak-<timestamp>`（冲突时追加序号），并把 legacy `plugins/look.ts` 归档为 `.disabled-<timestamp>`；MUST NOT 删除用户文件。 | `scripts/install.sh:51-85` |
| R-INSTALL-04 | 安装器 MUST 幂等；重复运行后不得改变 `index.ts` 内容，且 MUST 产生新的备份。 | `scripts/install.sh:62-87`；`test/install-layout.test.sh:61-71` |
| R-INSTALL-05 | 安装器 MUST NOT 自动编辑 `opencode.json` / `opencode.jsonc`；MUST 打印 v1 与 v2 配置片段及「不要保留自动发现副本」警告。 | `scripts/install.sh:108-137` |
| R-INSTALL-06 | 安装器 MUST 支持含空格的 config root；参数多于一个时 MUST 以退出码 2 报错；`-h`/`--help` MUST 打印用法。 | `scripts/install.sh:19-29`、`scripts/install.sh:40-42`；`test/install-layout.test.sh:77-88` |

## 4. 非功能需求

| ID | 需求 | 实现位置 / 证据 |
|---|---|---|
| NFR-SEC-01 | 凭据 MUST 只在内存中用于请求头；MUST NOT 写入磁盘、metadata、错误信息或日志。 | `look.ts:1399-1401`、`look.ts:1464-1470`、`look.ts:1699-1709` |
| NFR-SEC-02 | 宿主凭据 MUST 受 origin binding 约束；不同 origin 或未知 origin MUST 丢弃宿主 key。 | `look.ts:1278-1298`；`endpoint.test.ts:153-190`、`endpoint.test.ts:342-385` |
| NFR-SEC-03 | API/网络错误 MUST 做密钥脱敏；错误详情 MUST 截断到 300 字符。 | `look.ts:384-393`、`look.ts:348-351`、`look.ts:1464-1470` |
| NFR-DET-01 | 配置解析 MUST 是确定性的纯函数（不读网络）；相同输入 MUST 产生相同 settings。 | `look.ts:533-616` |
| NFR-DET-02 | 配置非法时 MUST NOT 发起网络请求；远端被拒绝时 MUST NOT 发起网络请求。 | `look.ts:1616-1676`；`fail-closed.test.ts`、`transport.test.ts:290-314` |
| NFR-COMPAT-01 | 必须兼容 OpenCode v1（已测 1.19.x）与 v2.0.27；v1 运行时导出面是硬约束。 | `opencode-2.0-compat-report.md:14-29`、`opencode-2.0-compat-report.md:443-471` |
| NFR-COMPAT-02 | 测试脚本使用 `node --experimental-strip-types`；`package.json` 未声明 `engines`。当前验证环境为 Node v22.22.2；精确最低 Node 版本未文档化（见第 9 节）。 | `package.json:17-21`、`look.ts:1495-1498` |
| NFR-REL-01 | 插件加载不得因无效 options 失败；无效 options MUST 在工具执行期返回配置错误。 | `look.ts:1753-1803`、`look.ts:1822-1890`；`entry.test.ts:44-63`、`entry.test.ts:179-196` |
| NFR-TEST-01 | 内部纯函数 MUST 通过 `default.__test` 暴露，便于单元测试；不得增加运行时命名导出。 | `look.ts:1913-1938`；`exports.test.ts` |

## 5. 已知边界与限制（非需求）

以下内容为**当前实现的已知不完美/未验证项**，复审 AI 应作为风险记录，而不是需求违规：

- **v2.0.27 无 `permission.assert`**：因此 v2 在该版本上不弹确认，远端发送表现为无缝；2.3+ 是否暴露该 API 未做运行时验证。证据：`opencode-2.0-compat-report.md:471`、`:480-485`。
- **v1.18.35 未复测，1.19.6 本轮未复测**：最近一次 look 运行时验证使用的是 1.19.5；当前机器已安装 1.19.6，但本轮未在 1.19.6 上重新运行 look 运行时验证。证据：`opencode-2.0-compat-report.md:447`。
- **非 DeepSeek 的 `none` 是 best-effort**：只保证不发送 reasoning 字段，不保证后端不思考。证据：`look.ts:1182`、`README.md:155-160`。
- **同一 config root 同时使用 v1 `plugin` 与 v2 `plugins` 键未测试**：可能重复加载。证据：`opencode-2.0-compat-report.md:495`。
- **原生 Anthropic / Google / Bedrock / Vertex 不支持**：会返回 `unsupported-protocol`。证据：`look.ts:203-210`。
- **未知 option key 被静默忽略**：`normalizeOptions` 只读取已知键；拼写错误不会报错。候选硬化项。证据：`look.ts:417-486`；`fail-closed.test.ts:584-592`。
- **非法数字 ENV 回退默认值，而非法 `LOOK_REASONING_EFFORT` 报错**：存在不一致。`LOOK_MAX_IMAGE_BYTES=abc` / `LOOK_TIMEOUT_MS=abc` 回退默认；`LOOK_REASONING_EFFORT=medium` 返回 `invalid-option`。候选硬化项。证据：`look.ts:495-527`；`fail-closed.test.ts:596-609`。
- **`remote-denied` 错误码已声明但当前未使用**：远端拒绝返回的是普通字符串 `look: user denied sending this image to a remote endpoint`，而非 `config error`。候选一致性改进。证据：`look.ts:62`、`look.ts:1673`。
- **兜底异常路径只脱敏 URL userinfo**：`runLook` 的 catch 使用空的 secrets 列表，无法替换恰好出现在意外异常消息中的 endpoint key；正常 transport/API 错误路径已脱敏。候选硬化项。证据：`look.ts:1711-1715`。
- **SVG magic 校验较宽松**：任何以 `<?xml` 开头的文件都会通过 `image/svg+xml` 校验，不验证根元素是否为 `<svg>`。证据：`look.ts:304-307`。
- **`~user` 形式不展开**：只处理以 `~` 开头的路径并拼接到 `homedir()`；`~other/...` 会得到错误路径。证据：`look.ts:263-264`。
- **direct mode 不做协议/图片能力门控**：`protocol` 固定 `unknown`、`imageCapable` 固定 `unknown`；这是设计选择，不是遗漏。证据：`look.ts:1215-1229`。
- **`prompt` 非字符串在 settings 层被忽略**：宿主 schema 通常会先拒绝；直接调用 `runLook` 时可能回退到默认提示。证据：`look.ts:597-602`。
- **目录/凭据缓存有 TTL**：v1 catalog 300s、v2 credential 60s、负缓存 15s；宿主配置变更可能不会立即反映。证据：`look.ts:160-162`、`look.ts:622-699`。
- **无热重载**：插件在启动时加载，修改后需重启 OpenCode。证据：`README.md:78`、`:260`。

## 6. 验收标准

| ID | 可观察的验收标准 |
|---|---|
| AC-01 | 配置一个宿主可解析且 image-capable 的视觉模型（例如 `ollama/qwen2.5vl:7b`）后调用 `look(path)`，返回文本描述与 metadata，且 metadata 的 `reasoning.mode` 与请求字段一致。 |
| AC-02 | 缺失文件返回 `look: file not found: <abs path>`；目录返回 `look: not a file: <abs path>`；无网络请求。 |
| AC-03 | 伪造 `.png`（内容非 PNG）返回 `look: file content does not match its .png extension (expected image/png)`；无网络请求。 |
| AC-04 | 非法扩展名返回 `look: unsupported image type '<ext>'; supported: png jpg jpeg gif webp bmp svg`。 |
| AC-05 | 超过 `maxImageBytes` 返回 `look: image too large (...)`；stat 预检查与读取后复检都生效。 |
| AC-06 | 插件 `reasoningEffort: "medium"` 时插件正常加载，工具执行返回 `look: config error: invalid-option: ...`，且 `fetch` 调用次数为 0。 |
| AC-07 | 插件 `model` 指向不存在的 provider/model 时返回 `look: config error: provider-not-found\|model-not-found: ...`，不回退到 `LOOK_MODEL`，且无 fetch。 |
| AC-08 | host credential 与最终 base URL origin 不同（含 scheme/port 变化）时，请求不包含宿主 key；无替代 key 时返回 `credential-missing`。 |
| AC-09 | `reasoningEffort: "none"` + DeepSeek 请求体只含 `thinking: {type:"disabled"}`，不含 `reasoning_effort`；非 DeepSeek 两者都不含。 |
| AC-10 | 首次 reasoning 请求被 400/422 且响应体匹配 reasoning 相关关键词时，恰好发生 2 次请求，第二次不含对应字段；后续同键请求从第一次起就不含该字段。 |
| AC-11 | v1 远端 `ask` 被拒绝时返回 `look: user denied sending this image to a remote endpoint`，且无 fetch。 |
| AC-12 | `npm test` 通过：101/101 单元测试 + 安装布局测试 PASS；运行时导出仅 `default`、`look`。 |
| AC-13 | 安装器重复运行后 `index.ts` 与仓库 `look.ts` 一致，旧 `plugins/look.ts` 被归档，且未修改宿主配置文件。 |

## 7. 需求 → 测试追溯矩阵

| 需求组 | 主要测试文件 / 用例 | 覆盖说明 |
|---|---|---|
| `R-TOOL-*` | `entry.test.ts:20-42`（v1 工具注册与执行）、`entry.test.ts:147-177`（v2 工具注册与映射）、`config.test.ts:7-22`（tool arg model 优先级） | 路径参数错误、非文件、扩展名错误等无直接单元用例，见运行时证据。 |
| `R-IMG-*` | `entry.test.ts`、`transport.test.ts` 使用 `withTempPng` 的 happy path；`test/unit/helpers.ts:6-19` | **覆盖缺口**：缺失文件、目录、超限、magic mismatch、SVG 未直接单测；运行时证据见 `opencode-2.0-compat-report.md:259-267`、`:296-299`。 |
| `R-MODEL-*` | `config.test.ts:149-209`（`parseModelRef`、mode selection）、`fail-closed.test.ts:264-272`（A3）、`:378-390`（A9） | 覆盖 first-slash、legacy env-only、bare model、baseUrl 组合。 |
| `R-CFG-*` | `config.test.ts` 全部；`fail-closed.test.ts:43-179`（N1–N6） | 优先级、默认值、非法类型、env 回退均有覆盖。 |
| `R-FC-*` | `fail-closed.test.ts:186-479`（A1–A12）、`:485-580`（B1/B4）、`:584-609`（known limitations） | fail-closed 主证据；未知 key 与非法数字 ENV 作为已知限制记录。 |
| `R-HOST-*` | `host-v1.test.ts`、`host-v2.test.ts`、`endpoint.test.ts:88-202`、`:295-385` | v1/v2 目录形状、凭据类型、origin binding、loopback、缓存（v1 catalog 一次）均有覆盖。 |
| `R-PROTO-*` | `endpoint.test.ts:28-75` | 兼容/不兼容/unknown、`allowUnknownProtocol`、`imageCapable === false` 均覆盖。 |
| `R-REASON-*` | `endpoint.test.ts:247-293`（plan）、`transport.test.ts:28-247`（请求体、重试、memo） | 覆盖 DeepSeek/non-DeepSeek none、400/422 重试、字段级 memo、非重试状态。 |
| `R-REMOTE-*` | `host-v1.test.ts:192-221`（ask payload/denial）、`host-v2.test.ts:168-237`（assert 存在/缺失/拒绝）、`transport.test.ts:290-314`（denial 无 fetch） | 覆盖 v1/v2 确认路径；`permission.assert` 在 2.0.27 缺失属运行时事实。 |
| `R-TRANSPORT-*` | `transport.test.ts:28-268`、`:270-288`、`:316-356` | 请求体、auth 头、URL、脱敏、metadata 有覆盖；响应数组 content 解析无独立用例。 |
| `R-ERR-*` | `entry.test.ts:44-63`、`:179-196`；`fail-closed.test.ts`；`transport.test.ts:270-288` | 配置错误执行期返回、加载不失败、脱敏均有覆盖。 |
| `R-META-*` | `transport.test.ts:316-356` | 精确键集合与无密钥泄漏。 |
| `R-PKG-*` | `exports.test.ts:10-48`、`entry.test.ts:20-42`、`:147-177`、`:110-121` | 导出面、`__test`、v1/v2 注册、系统指令注入。 |
| `R-INSTALL-*` | `test/install-layout.test.sh:51-90` | 首次安装、幂等/备份、示例 JSON、含空格路径。 |
| `NFR-*` | 组合：`fail-closed.test.ts`（无 fetch）、`transport.test.ts`（脱敏/拒绝）、`exports.test.ts`（导出面） | Node 版本未由测试断言。 |

**覆盖缺口汇总（建议复审 AI 标注 `Untested`，不直接判违规）**：文件系统错误分支、图片超限、magic mismatch、timeout、abort、invalid JSON、空文本响应、响应 content 数组、`resetLookCaches` 的 TTL 行为、`~user` 路径。运行时证据可参考兼容性报告，但不属于自动化单测。

## 8. 给复审 AI 的检查清单

按高风险顺序检查：

1. **Fail-closed**：高优先级配置存在但非法时，是否可能静默回退到低优先级？重点看 `resolveSettings`、`resolveDirectEndpoint`、`resolveHostEndpoint`，以及 `fail-closed.test.ts` 的 A1–A12。
2. **Origin binding**：宿主 key 是否可能被发送到不同 origin？重点检查 `hostCredential !== false` 的语义、未知 origin 的处理、`settings.apiKey` / env key 的覆盖顺序，以及 scheme/port 变化。
3. **Secret redaction**：API 错误体、网络错误、兜底异常是否可能泄漏 key？检查 `redactSecrets`、`apiError`、`sendChat` 的 catch 分支、`runLook` 的兜底分支。
4. **v1 export shape**：是否有新增函数型命名导出？`Object.keys(module)` 必须只有 `default`、`look`；内部 API 只能在 `default.__test`。
5. **Retry loop**：是否存在无限重试或对非 reasoning 错误重试？必须是 `attempt < 2` 且仅第 0 次、仅 400/422、仅响应体匹配、仅确实发送了字段。
6. **Memoization**：键是否包含 host/provider/model？DeepSeek none 是否只 memoize `thinking`？是否可能污染其他字段或其他 endpoint？
7. **TOCTOU / 图片校验**：`stat` 预检查与 `readFile` 后复检是否都存在？magic bytes 是否按 MIME 正确校验？SVG 宽松校验是否被接受为已知风险？
8. **Mode selection**：`provider/model`、bare model、legacy env-only、plugin `baseUrl` 的组合是否与 R-MODEL 一致？特别是 bare tool arg 与 plugin model 的组合。
9. **Protocol / capability gating**：direct mode 是否故意跳过门控？host mode 的 incompatible/unknown/`imageCapable === false` 是否都被拒绝？
10. **Remote confirmation**：v1 `context.ask` payload 是否与测试一致？v2 是否只在 API 与 sessionID 都存在时调用？缺失时是否放行（当前设计）？
11. **Metadata contract**：是否只暴露允许字段？是否意外包含 endpoint、key、data URL、宿主 reasoning 状态？
12. **Plugin load safety**：无效 options 是否延迟到执行期？模块顶层是否可能因缺失依赖抛错？

## 9. 未能从源码/文档确定的事项

- **精确最低 Node 版本**：`package.json` 未声明 `engines`；测试脚本使用 `--experimental-strip-types`，当前验证环境为 Node v22.22.2。源码还使用 `AbortSignal.any`（Node 20.3+）与 `AbortSignal.timeout`（Node 17.3+），但项目未文档化正式下限。
- **v2 2.3+ 的 `permission.assert` 运行时行为**：代码按 API 存在性探测，但仅 v2.0.27 做过运行时验证；2.3+ 未验证。
- **v1.18.35 / 1.19.6 行为**：历史报告显示 1.18.35 曾测过；最近一次 look 运行时验证使用 1.19.5；当前机器已安装 1.19.6，但本轮未在 1.19.6 上重新运行 look 运行时验证。
- **同一 config root 同时使用 `plugin` 与 `plugins` 键**：文档明确标注未测试，源码也无法阻止重复加载。
- **非 DeepSeek `none` 的后端默认思考行为**：取决于第三方后端，插件只能保证不发送字段，无法保证关闭。
- **宿主缓存失效时机**：`look` 只按自身 TTL 缓存目录/凭据，宿主内部配置变更是否即时反映未文档化。
