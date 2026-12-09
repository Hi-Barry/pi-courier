# Spec:pi → pi-courier 发文件接口(matrix-send-files)

> 来源:2026-12-09 对话。真机现象:用户说「将文件单独通过 matrix 发给我」,agent 执行了 10+ 条探索命令(读环境变量找凭据、grep 安装目录的 dist、读 `~/.pi/pi-courier.json`),最后自己写 Node 脚本直连 Matrix 才发出去。慢、版本一变就坏、还绕过了 E2EE 设备语义。
>
> 结论先行:根因不是「agent 不知道怎么做」,而是**桥没有给 pi 一个正规的出站发文件接口**。本规格补这个接口,skill 只负责教 agent 怎么用。

## Problem Statement

桥部署后,用户在聊天里让 pi 发文件(一个或多个、发到当前聊天/某个项目房/私聊),pi 没有任何官方通道,只能逆向安装包、读取 Matrix 凭据、自建客户端。用户看到的是:一个简单指令要跑十几条命令才完成;换版本可能失败;第二次登录会多出一个 E2EE 设备,破坏现有 verify/设备签名链路;而且 agent 被引导去翻凭据,行为本身是错的。

用户要的不是「给这条回复挂一个附件」,而是一个通用出口:**用户指令决定发什么、发几个、发到哪;pi 负责执行;pi-courier 负责用桥上活着的 Matrix 连接把文件送到。**

## Solution

提供一条三段式出站通道:

```
pi(CLI 调用) → 运行中的 pi-courier(本机控制口 + 策略校验) → Matrix(现有加密客户端)
```

1. **桥内控制口**:只监听 `127.0.0.1`,每次桥启动生成随机 token;只接受本机、带 token 的请求。
2. **`pi-courier send` CLI**:pi(或运维人员)用它提交「文件列表 + 可选说明 + 目标」。目标默认当前聊天。
3. **桥内发送器**:复用桥已经连接的 Matrix 客户端发送 `m.file`;加密房间使用加密附件(`encryptMedia`),明文房间用普通 `url`;走现有每房间发送队列,顺序与回复一致。
4. **随包 skill**:桥启动 pi 时用 `--skill <包内路径>` 注入;skill 把用户的话翻译成 CLI 参数,并明确禁止读凭据/逆向安装目录。

支持的目标(v1,用户拍板):

- 当前聊天(默认);
- **项目名**寻址的项目房;
- **受信用户**的 DM(按 MXID,仅限 `auth.trustedUsers`)。

文件范围(v1,用户拍板):会话工作目录 + 桥的家目录(`~`),但带敏感文件拒绝名单(凭据、密钥、桥配置、pi agent 目录等)。多文件逐条发送。

## User Stories

1. 作为 Matrix 用户,我想对 pi 说「把 dist/app.zip 发给我」,文件就出现在当前聊天,这样我不用教它任何命令。
2. 作为用户,我想一次说「把 a.zip、b.log 和报告.md 都发我」,三个文件都到,不用重复指令。
3. 作为用户,我想给这一批文件配一句说明,这样我一眼知道它们是什么。
4. 作为用户,我想说「发到 pi-courier 项目房」,文件进那个项目房间。
5. 作为用户,我想说「私聊发给我」,文件进我和 bot 的 DM。
6. 作为用户,我想直接发 `~` 下的文件(桥日志、文档),不用先复制到项目目录。
7. 作为用户,我想在加密房间里收到加密附件,和普通 Matrix 客户端一致。
8. 作为用户,我想文件不存在/太大/被禁止时立刻收到明确原因,而不是一句「发了」却什么都没到。
9. 作为用户,我想 agent 在失败时如实说失败,不谎报成功。
10. 作为用户,我想一批文件的数量有合理上限,不希望 agent 一次刷几百条消息。
11. 作为用户,我想文件名、大小、类型在客户端正确显示。
12. 作为用户,我想多个文件按我指定的顺序到达。
13. 作为用户,我想 Windows 部署和 Linux 部署行为一致。
14. 作为 pi agent,我想有一个 skill 告诉我什么时候、用什么命令,这样我不用 grep 安装目录。
15. 作为 pi agent,我想命令失败时返回结构化错误(`--json`),这样我能准确转述给用户。
16. 作为 pi agent(护栏房),我想同样的命令能用,不被 guard 的 `$HOME`/环境白名单挡住。
17. 作为运维者,我想控制口只监听本机,并且 token 每次启动随机。
18. 作为运维者,我想 token 和文件内容不落日志。
19. 作为运维者,我想桥没跑时 CLI 给出「桥未运行」的明确提示,而不是连接超时。
20. 作为运维者,我想每次发送在审计日志里留下目标、数量、结果。
21. 作为维护者,我想接口带版本(`/v1`),以后加别的 Matrix 动作不破坏兼容。
22. 作为维护者,我想 Matrix 发送只在桥里实现一次,E2EE 语义不分叉。
23. 作为维护者,我想发送走既有的每房间发送队列,文件与回复的顺序稳定。
24. 作为维护者,我想单项目模式和多项目模式都能正确判定「当前房间」。
25. 作为维护者,我想目标、路径、大小这些策略只在桥侧判定一处,CLI 只负责传输。

## Implementation Decisions

### 1. 控制口

- 桥启动并完成 Matrix 连接后,启动一个本地 HTTP 服务:绑定 `127.0.0.1`、端口 `0`(系统分配),不对外网卡监听。
- 路由:
  - `GET /v1/health` → `{ ok, ready, version, pid }`;`ready` 表示 Matrix 已连接。
  - `POST /v1/send-files` → 发送一批文件。
- 鉴权:`Authorization: Bearer <token>`。token 每次桥启动用 32 字节随机数生成;比较用常量时间;缺失/错误一律 401,不回显期望值。
- 发现:
  - 桥把 `{ url, token, pid, startedAt, version }` 写入 `stateDir/control.json`,权限 `0600`;优雅退出时删除(尽力而为)。
  - 每个 pi 子进程通过环境变量 `PI_COURIER_CONTROL_URL` / `PI_COURIER_CONTROL_TOKEN` 拿到**本进程专属**的 token(见第 2 节)。护栏房走 `PiRpcOptions.env`,在 guard「清空继承项」之后合并 —— 不扩展 `GUARD_ENV_KEYS`;测试钉住合并顺序,而不是只测变量存在。
  - CLI 优先用环境变量;没有时读 `control.json`,并先探测 `/v1/health`(残留文件可能指向本机另一个进程的端口,不能把 token 发给它);两者都没有 → 本地化错误「桥未运行」。
- 控制口启动失败(端口不可用等)只告警,不阻断桥启动;此时 `send` 返回「发送能力未启用」。
- 未配置 Matrix 时不起控制口;`send` 返回「未启用」。

### 2. 会话身份与「当前房间」

- 每个 pi 子进程(默认 RPC 与每个项目 RPC)在桥侧注册一枚独立 token,映射到会话上下文:`{ workdir, fixedRoomId? }`。
  - 多项目模式:项目 RPC 固定属于一个房间,`fixedRoomId` 即该房间。
  - 单项目模式:默认 RPC 被多个房间共享,没有固定房间;桥在把一条消息交给 pi **之前**把「本回合房间」写到该 RPC 的会话上下文,回合结束后清空。
- `to` 缺省或为 `"current"` 时,用 token 对应的会话上下文解析:有固定房间用固定房间;否则用本回合房间;两者都没有 → 400 `unknown_target`(提示用 `--to <项目名>`)。
- 控制口不接受客户端自报房间;房间只能由桥侧上下文或目标解析得出。

### 3. 请求/响应契约(v1)

请求体(JSON):

```
{
  "files": ["<path>", "..."],   // 必填,1..20 个
  "caption": "<text>",          // 可选,<= 4000 字符
  "to": "current" | "<项目名>" | "@user:server"  // 可选,默认 current
}
```

成功(HTTP 200):

```
{
  "ok": true,
  "captionEventId": "<event id>" | null,
  "sent": [{ "file": "<原样输入>", "path": "<解析后的绝对路径>", "name": "<文件名>", "size": 123, "eventId": "<event id>" }]
}
```

失败:

- 400 `bad_request` / `unknown_target` / `untrusted_user` / `target_not_joined` / `file_not_found` / `file_not_regular` / `file_forbidden` / `too_many_files` / `file_too_large` / `caption_too_long`;
- 401 `unauthorized`;
- 413 由 `file_too_large` 表达(不单开状态码);
- 502 `send_failed` / `e2ee_unavailable`,响应体带 `sent` 已成功清单与 `failed` 的文件;
- 所有错误体统一 `{ ok: false, error: { code, message, file? } }`;`message` 已本地化。

发送语义:

- 先发 caption(如果提供)一条普通文本;再对每个文件发一条 `m.file`。
- 同一房间的 caption 与文件走现有 per-room FIFO 发送队列,保证顺序。
- 发送顺序 = 请求里的文件顺序;中途失败立即停止,返回已发送清单与失败文件。不做自动重试(避免重复投递)。
- 每个文件一条消息(Matrix 没有多附件消息)。

### 4. 目标解析

- `current`:见第 2 节;解析结果必须是 bot 已加入的房间。
- 项目名:用与 `/pmctl`、日志过滤同一套 `normalizeLabelKey(projectLabelOf(entry))` 匹配 `projects` 映射;未知/歧义 → 400,错误里列出可用项目名(截断到合理长度)。只允许 bot 已加入的房间。
- `@user:server`:必须匹配信任账本(`matrix:` 命名空间,复用现有 `matchesTrustedEntry` 语义);未受信 → 400 `untrusted_user`。目标房间通过与 bot 的 DM 解析(SDK 的 DM 映射,必要时创建;创建时优先加密),解析出的房间必须已加入。
- 显式房间 ID(`!...`)与别名一律拒绝:错误文案说明 v1 只支持「当前房 / 项目房 / 受信用户 DM」三类目标。

### 5. 文件解析与允许范围

- 路径在**桥进程**里解析(不在 pi 进程里),保证判定口径唯一:
  - 以 `~` / `~/`(Windows 也认 `~\`)开头 → 展开为桥进程的家目录;
  - 相对路径 → 相对该会话的工作目录(多项目=项目 workdir;单项目=默认 workdir);
  - 绝对路径原样。
- 先 `realpath`(跟随符号链接),再判允许根:解析后的真实路径必须位于「会话工作目录」或「桥的家目录」之下;逃逸 → `file_forbidden`。护栏会话只有工作目录:`~` 与桥家目录对它一律拒绝(路径围栏不能只围一半)。
- 拒绝名单(命中任一 → `file_forbidden`):
  - 桥配置 `pi-courier.json`(含 Matrix token);
  - pi agent 目录(`~/.pi/agent/` 整个目录:auth.json、sessions、extensions 等);
  - `matrix-store.json`、`matrix-crypto/` 数据目录;
  - `stateDir` 下除 `logs/` 以外的内容(保留桥日志可发,其余状态文件不开放);
  - `~/.ssh`、`~/.gnupg`、`~/.aws`、`~/.kube`;
  - 基名黑名单:`.env*`、`*.pem`、`*.key`、`*.p12`、`*.pfx`、`*.kdbx`、`id_*`、`.netrc`、`.git-credentials`、`credentials`、`auth.json`。
- 只允许普通文件:目录、设备、socket → `file_not_regular`(要发目录请 agent 自己打包)。
- 每个文件 ≤ `attachmentsMaxBytes`(现有 `attachments.maxMb`,默认 10MB);每批 ≤ 20 个文件。
- MIME 用内置小映射(常见扩展名)判定,未知回退 `application/octet-stream`;不新增依赖。

### 6. 发送实现

- Matrix transport 增加「发送文件」原语,与文本发送共用 per-room FIFO 与「未连接」错误语义。
- 内容形状:
  - `msgtype: "m.file"`,`body`/`filename` = 文件基名,`info: { mimetype, size }`;
  - 明文房间:`url` = 上传后的 mxc;
  - 加密房间:用桥的 crypto 客户端 `encryptMedia` 加密字节,上传密文,内容放 `file`(含 key/iv/hashes);房间是否加密由 crypto 客户端判定。
- 加密房间但 crypto 不可用 → 拒绝 `e2ee_unavailable`;绝不把明文附件塞进加密房。
- 不生成缩略图;图片也按 `m.file` 发(v1),避免引入缩略图管线。

### 7. CLI

```
pi-courier send --file <path> [--file <path> ...] [--caption <text>]
                [--to current|<项目名>|@user:server] [--json]
```

- `--file` 可重复,至少 1 个;不做 shell 展开(路径原样传桥侧解析)。
- `--json`:机器可读结果(成功/失败都打印到 stdout),不含 token。
- 退出码:`0` 全部成功;`2` 用法错误;`1` 其余失败(桥未运行、鉴权、策略、发送)。
- 人类可读输出:每个文件一行「已发送 <name> (<size>) → <event id>」;失败时给出 code 与 message,并列出已发送部分。
- 帮助与错误文案走 i18n 双表(zh 为键集基准),`cli.usage` 增加 `send` 条目。
- CLI 不读取、不打印 token;错误里也不出现完整 token。

### 8. skill

- 包内新增 `skills/matrix-send-files/SKILL.md`,`package.json` 的 `files` 加入 `skills/`。
- 复用既有发现链:调度器扩展已经在每个 pi 子进程上通过 `resources_discover` 贡献包内 `skills/` 目录,护栏房的只读允许列表也已经包含它。因此只新增 `skills/matrix-send-files/SKILL.md`,不额外加 `--skill` —— 同一个目录被两条发现链重复加载没有收益。
- skill 内容固定五块:
  1. 何时用:用户要求发文件到当前聊天/项目房/受信用户私聊;
  2. 唯一命令:`pi-courier send --file ...`,默认当前聊天,`--to` 用项目名或 MXID;
  3. 限制:≤20 个、每文件 ≤10MB、目录先打包;`~` = 桥家目录,桥日志用 `PI_COURIER_LOG_PATH`(桥注入的绝对路径);
  4. 失败处理:把 `--json` 的 `error.message` 如实转述,不谎报成功;
  5. 禁止:不读 `pi-courier.json`/`auth.json`、不 grep 安装目录、不自行登录 Matrix。
- 不新增 `--append-system-prompt`;依赖 pi 的 `--skill` 发现机制。若实测发现模型不主动加载,再补一行 append(留作后续)。

### 9. 运维与审计

- 每次发送请求写一条审计事件:`file.send`,含目标类别(不落敏感路径列表也可,按现有审计脱敏习惯)、文件数、总字节、结果。复用现有 audit-log 落盘。
- 控制口只记 info 级「启动/停止/端口」;不记 token、不记文件内容。
- 桥关闭时:关闭 HTTP 服务、删除 `control.json`(尽力而为)、等待在途请求结束(设上限)。

### 10. 兼容与降级

- 单项目/多项目模式都支持;未配置 Matrix → `send` 返回「未启用」;护栏房只影响环境与文件读取,不影响控制口。
- Windows:HTTP 与路径逻辑跨平台;路径比较复用现有 win32 等价款;护栏本身仍是 POSIX-only(既有决策)。
- 控制口与 CLI 版本同源(同一 npm 包);不做跨版本协商,`/v1` 只保证同版本内稳定。

## Testing Decisions

好的测试只验证外部行为:给定请求与假世界,断言发送了哪些消息、返回什么错误;不测内部函数调用顺序;不连真 Matrix。

接缝(由高到低,共 3 个新接缝):

1. **发送请求处理器**(最高接缝):输入 `{files, caption, to}` + 注入的 `{resolveTarget, resolveFile, sendText, sendFile, audit}`;覆盖目标解析、路径策略、大小/数量、caption 顺序、多文件顺序、中途失败、加密校验的拒绝分支。
2. **CLI `send` 命令**:注入 `{fetch, env, stateFile, stdout/stderr}`;覆盖参数解析、环境优先于状态文件、桥未运行的提示、退出码、`--json` 输出、token 不出现在输出里。
3. **HTTP 外壳冒烟**:真实 `127.0.0.1` 临时端口 + 假处理器;覆盖只绑回环、401(缺失/错误 token)、404、非法 JSON、健康检查。

既有代码的测试:

- Matrix 发送原语:用现有 `matrix-fakes` 覆盖 `m.file` 内容形状、加密房走 `encryptMedia`、明文房走 `url`、per-room FIFO 顺序、未连接错误。
- guard:覆盖控制环境变量在护栏 spawn 后仍存在、skill 目录进入只读允许列表。
- i18n:新键在 zh/en 双表齐全。

先例(现有测试):

- CLI 参数解析:`tests/verify-cli-flags.test.ts`;
- 注入执行缝:`tests/mcp-cli.test.ts`;
- 路径策略:`tests/pmctl-path-resolver.test.ts`、`tests/guard-rules.test.ts`;
- Matrix 发送:`tests/matrix.test.ts`、`tests/matrix-roomops.test.ts`、`tests/matrix-fakes.ts`;
- 文案双表:`tests/i18n.test.ts`。

## Out of Scope

- 任意房间 ID / 房间别名 / 非受信用户(显式拒绝,不是遗漏)。
- 除「发文件」外的其他 Matrix 动作(reaction、改名、邀请等);`/v1` 已为以后留版本位。
- 图片缩略图、内联预览(v1 图片也按 `m.file` 发)。
- 目录打包/压缩、断点续传、进度条、跨桥重启的发送队列。
- 入站附件方向(用户发文件给 bot)的任何改动。
- 多 transport(Telegram 等)。
- 每会话独立 token 的强化隔离(v1 已是每进程 token;若以后要按房间限权再加)。

## Further Notes

- **为什么不让 pi 自己登录 Matrix**:加密房间发送需要活的 megolm 会话;另起进程要么拿不到会话,要么多出一个设备,破坏现有 verify/设备签名链路。桥是唯一持有活客户端的进程,所以发送必须在桥内完成。
- **为什么 token 是每进程的**:单项目模式下默认 RPC 被多个房间共享,`current` 无法靠环境变量表达;每进程 token + 桥侧回合上下文是唯一能正确判定「当前房间」的方式。
- **为什么沿用 `resources_discover` 而不是 `pi --skill`**:调度器扩展已经在每个实例上贡献包内 `skills/` 目录,护栏房的只读允许列表也已包含它;再加 `--skill` 只会让同一目录被两条发现链重复加载,没有收益。
- **旧行为的处置**:截图里「读凭据 + grep 安装目录 + 自建客户端」在新 skill 中被明确禁止;若 agent 仍这样做,属于 skill 未被加载或模型未遵守,按缺陷修,而不是把旧路径文档化。
- **Issue**:#393(https://github.com/Hi-Barry/pi-courier/issues/393);PR 里引用同一个编号。
