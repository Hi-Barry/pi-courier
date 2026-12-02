# PR #365 拆分 PR 验收清单

> 用途：作者按拆分 PR 返工时，逐项核对；全部满足才进入合并评审。
> 事实前提：作者 fork 里的 #1～#4 目前是**线性堆叠**（#1 base master==develop，#2 base #1，#3 base #2，#4 base #3，HEAD 都是 `856db5c`），四个都是 CLOSED，需要作者重开。
> 合并顺序建议：`#1 消息面 → #2 mentions-trusted → #4 verify（先从 jail 栈上 rebase）→ #3 jail（最后）`。
> 总原则：**不合并 6000 行整包**；每个拆分 PR 单独验收、单独合、单独回滚。

---

## 通用验收门禁（每个 PR 都必须满足）

- [ ] `npm run lint` 原样命令通过（管道不吃退出码）
- [ ] `npm run typecheck` 通过（src + tests 两个 tsconfig）
- [ ] `npm run build` 通过
- [ ] `npx vitest run --maxWorkers=2` 全绿（避免并行超时噪音）
- [ ] CI `ubuntu-latest` 绿
- [ ] CI `windows-latest` 绿（jail 相关按 POSIX-only `skipIf(win32)`；verify 0600 断言按仓库既有惯例 skip）
- [ ] PR 描述按实际改写：不再出现"全绿""只读""安全"等与代码不符的表述
- [ ] 新增行为有对应测试；关闭开关时"逐字节旧行为"的承诺有断言
- [ ] 生产升级前备份 config（涉及启动迁移/verify 身份时强制）

---

## PR #1 — 消息面三项（mentions / receipts / turn visibility）

对应报告：§4.9、§4.10、§4.11、§5.3、§5.6（中文 README）、§4.13（Windows）

### 必须修

- [ ] `/toggletags` 登记进 `COMMAND_REGISTRY`：`{ name: "/toggletags", guest: "blocked", stage: "adminCommands" }`
- [ ] 补 `tests/guest-policy.test.ts` 快照；补一条 router 级"访客 /toggletags 被拒 + guest.denied 审计"用例
- [ ] `README.md` / `README.zh-CN.md` / `docs/DEVELOPMENT.md` 命令清单补 `/toggletags`
- [ ] `mentionAsker` 改为"本回合提问者"：在 prompt/turn 开始时捕获，而不是 dispatch 时读会变的 `ReplyTarget`
- [ ] 补双发送者测试：A 发起任务、B 中途发言，终答仍 @ A
- [ ] `HANDLE_RE` 重写边界：前界不允许邮箱 localpart 字符，尾界接受全角标点/Markdown；修复 MXID 截断（`@ada:example.org，` 不得变成 `ada:example`）
- [ ] 补表驱动测试：`请@ada看一下`、`辛苦，@ada 看下`、`ping @ada。`、`**@ada**`、`cc @ada:example.org，谢谢`、`` ``@ada`` ``
- [ ] 成员查询超时不再把空列表缓存 60 秒（只缓存成功结果）
- [ ] 会话重启只停本 rpc 的心跳，并主动发 `typing=false`
- [ ] 空回合提示复用 asker 计算，带 `m.mentions`（或在 spec/README 明确不点名）
- [ ] 30 分钟心跳上限口径写清：按房间还是按回合；修复"长单回合 30 分钟被误停 / 多回合永不封顶"
- [ ] 删除 `router.turn.empty.compacted` 死键（或接上判定并改 spec）
- [ ] 代码剥离支持多反引号 code span、未闭合围栏到 EOF、缩进代码块
- [ ] 中文 README 补 empty-turn/`notifyEmptyTurn` 整段
- [ ] Windows 相关测试按平台门控或改用 `path.join`

### 应该修（可登记后续票）

- [ ] `markRead` 每房独立 receipt 链或单调守卫，避免已读位置回退
- [ ] 加密房 `m.mentions` 的服务端推送限制写进 `asker-mention.md`/README（不要改成明文）
- [ ] `sanitizeMentionUserIds` 按 Matrix user ID 语法收紧
- [ ] 成员缓存加淘汰/LRU，离开房间时 `forget`
- [ ] `/status`、`/model` 文档承诺与实现对齐

### 测试锚点

- [ ] `tests/mention-handles.test.ts` 覆盖中文/全角/Markdown/截断
- [ ] `tests/router-projects.test.ts` 覆盖双发送者 asker、长文分片只首片带 mentions
- [ ] `tests/router-collab-gate.test.ts` 覆盖重启停拍 + `typing=false`、30 分钟边界
- [ ] `tests/error-visibility.test.ts` 的 mid-loop 反例设 `hideToolCalls:true`，真正走到 `pendingTools` 守卫

### 上线注意

- [ ] 生产 config 先写 `readReceipts:false`、`notifyEmptyTurn:false`，观察后再打开
- [ ] 升级后验证：`/commands`、`/togglefooter`、已读回执、一条普通消息回复

---

## PR #2 — `mentions-trusted`

对应报告：§4.8、§5.4

### 必须修

- [ ] DM `/enable <room> all` 补 `isAdminUser` 门（复用 `router.enable.allAdminOnly`），并补 auth-engine 用例
      - 或者：明确"DM 由信任用户全权管理"，同步改 spec/README/帮助文案
- [ ] 别名规范化守卫改大小写不敏感（`/^\/(enable|disable)(\s|$)/i`），补 `/ENABLE #alias`、`/Disable #alias` 测试
- [ ] setup 模式后缀拼错/大小写不符时给明确警告并拒绝（不要静默当房间键）
- [ ] spec/DEVELOPMENT 的"新增一档只改一处"改为"校验单点，文案需同步"（6 条 i18n 仍硬编码模式清单）
- [ ] 测试夹具统一 `import type { ChannelMode }`，不再手写三段联合

### 测试锚点

- [ ] 群内：陌生人 @ 不动、受信不 @ 不动、受信 @ 动
- [ ] DM：非管理员 `/enable ... all` 被拒
- [ ] Element 点名牌（`m.mentions`）与手打 MXID 等价
- [ ] setup 含冒号 room id 与四档 mode 解析

### 上线注意

- [ ] 用测试房验证：受信/陌生/未点名三种消息的行为
- [ ] 检查 `m.mentions` pill 在 Element 里正常显示

---

## PR #4 — `verify`（先从 #3 栈上 rebase 到 develop）

对应报告：§3.5、§4.1、§4.2、§5.2、§5.6

### 必须修（按优先级）

- [ ] **先落盘密钥再上传**：生成 → 自检 → `saveKeyBundle` → 上传 → 签设备
- [ ] 落盘失败时输出"身份未上传/身份已上传但密钥未保存"的明确状态与恢复指引
- [ ] `--force` 二次确认（或改名 `--reset-identity`）+ 旧包 `0600` `.bak` + 专属告警
- [ ] CLI 统一按 `name=value` 解析：`--sign=ID`、`--bootstrap=1`、`--force=1` 不得静默降级为只读报告
- [ ] `--sign=` 报用法错误；`--device`/`--password-file` 缺值报用法错误
- [ ] `fetchOwnDevices` 检查 `response.ok`，区分"查询失败"与"没有设备"
- [ ] `--sign` 空账号显式警告，不走 `0===0` 静默 exit 1
- [ ] 405 无 error 字段也尝试 PUT（或按 errcode 判断）
- [ ] UIA 按 flow 选择含 `m.login.password` 的流程；没有则明确不支持
- [ ] `writeKeyBundle`：唯一临时名 + fchmod 后 rename + fsync 文件/目录；已存在目录显式收紧/告警
- [ ] `--password-file` 在 POSIX 上检查权限（066/004 拒绝或强警告）
- [ ] Windows 0600 断言 `skipIf(win32)`；`keyBundleStatus` 在 win32 报告"权限模型不适用"
- [ ] spec/README 改写 `--force`、`--sign` 退出码、`--device` 与 `--sign` 组合

### 应该修

- [ ] canonical JSON 按码点排序、拒绝浮点
- [ ] 报告"已验证"时用 SSK 公钥验签，不只凭签名条目存在
- [ ] `readKeyQuery` 对缺 `usage` 的顶层文档不崩
- [ ] 撞名检查用全量设备 id（不受 `--device` 过滤影响）
- [ ] `runBootstrap` 与 `runSignDevices` 共用"只认 device_id 条目"的过滤

### 测试锚点

- [ ] 上传成功后落盘失败（注入 `saveKeyBundle` 抛错）→ 状态可见、恢复指引存在
- [ ] `--force` 遇已有身份：确认/备份/告警
- [ ] 空账号 `--sign`、`--sign=X`、`--bootstrap=1`
- [ ] 405 裸响应换 PUT、UIA flows、密码文件权限
- [ ] Windows skip 用例

### 上线注意

- [ ] **不要**在生产 bot 账号上随便跑 `--bootstrap`；先备份 `cross-signing.json`
- [ ] 先跑 `verify`（只读）与 Element 安全页对照
- [ ] 若跑 bootstrap：确认身份后果、记录旧包位置、通知房间

---

## PR #3 — `channel jail`（安全返工，最后合）

对应报告：§3.1-3.4、§4.3-4.7、§4.12、§5.1、§5.5、§5.6

### 阻断项（每条都要有反例测试）

- [ ] `@`/`file://` 路径与 pi 同源归一化；`write`/`edit`/`read` 不再逃逸
- [ ] bash 区分读/写位置：重定向目标与 `rm/cp/mv/tee/chmod/ln/install/sed -i/dd/touch/mkdir` 的路径必须 `isWritable`
- [ ] jail 子进程环境 allowlist：剥离 `PI_MATRIX_ACCESS_TOKEN`，不把桥/provider 密钥交给 `env`
- [ ] symlink + `..`：判定前不做词法折叠，按内核语义 realpath；`ln -s /usr usr` + `usr/../…` 必须被拒
- [ ] `~user` 与 brace 展开：至少 `~user` 按真实家目录判定；brace 明确记为限制或拒绝
- [ ] 未知/MCP 工具递归扫描字符串值（数组/嵌套对象/相对穿越/win32 盘符）
- [ ] `/pmctl mv` 对 guarded 项目跑与 bind/guard 相同的目录规则 + 一目录一 jail
- [ ] allow 收窄：只 `skills/`、`AGENTS.md`（按需 `settings.json`）；排除 `auth.json`、`mcp-auth.json`、`sessions/`、`extensions/`
- [ ] guarded 房间能读附件（附件目录只读 allow 或复制进 jail）
- [ ] `jailPathProblem` 覆盖 `runtimeLayout().configDir/stateDir/dataDir` 与 `piAgentDir()`（realpath、双向 overlap）；拒绝非目录路径
- [ ] 单工程未 guard 的 bind：回执/README 明确"guard on 后生效"，或让 binding 即权威
- [ ] `unbind` 在 guard:on 时拒绝（或二次确认），与 `rm` 同口径
- [ ] 父子 guarded 根、符号链接根、大小写不敏感文件系统：canonicalPath 后比较，拒绝重叠
- [ ] spawn 层复核 `guard:true` 的 workdir（手编配置不能造"假 jail"）
- [ ] 子进程 `PI_CODING_AGENT_DIR` 暴露问题：至少配合 allow 收窄 + 变量扫描，确保 `cat $PI_CODING_AGENT_DIR/auth.json` 被拒
- [ ] 明确声明 jail 仅 POSIX；win32 上 `guard on` 拒绝或明确"不提供保护"；jail 测试 `skipIf(win32)`
- [ ] 文档修正：`channel-jail.md` 的"writes to root/home only""cannot install extension""config/token protected"等承诺要与实现一致
- [ ] 测试补：bash 写 allow、`@`/`file://`、symlink+`..`、`~user`、未知工具数组/嵌套、mv 到 `/`/`~/.ssh`、附件、XDG 根、父子根

### 应该修

- [ ] `jailHomeFor` 用完整 roomId 哈希，避免截断碰撞
- [ ] policy 的 root/home/allow 捕获时 realpath；bind 的 `sameWorkdir/inside` 同源
- [ ] `grep/find/ls` 归为读工具
- [ ] `on()` 缺失时 fail-closed 或上报管理房
- [ ] `setProjectGuard` 状态未变不停进程
- [ ] `bind` 标签走 `validateProjectLabel`，避免重名
- [ ] `rm` guarded 预检解析别名
- [ ] `bridgeRoot` 与启动 `--workdir` 同源
- [ ] `isProjectRoom` 对 guarded 单工程房返回 true（pin/队列快照）
- [ ] 文档写明护栏是"路径形态识别器"，不是 OS 边界；恶意参与者仍需容器

### 测试锚点

- [ ] 上述每条阻断项至少一个反例测试，且这些测试在修复前应当是红的（先证明洞存在）
- [ ] 真实 pi 加载 guard 的 e2e 冒烟
- [ ] `tests/jail-*` 在 win32 跳过，Linux 全绿

### 上线注意

- [ ] **先备份 config**（启动别名迁移无备份）
- [ ] 只在 scratch 房间/临时目录试 jail；验证：`cat /etc/ssh/ssh_config` 被拒、`echo > <agent>/…` 被拒、附件可读、`env` 不含 token
- [ ] 观察 `[pi-courier jail] blocked …` 日志与 `/pmctl list` 的 🔒
- [ ] 回滚：revert 合并提交 + 还原 config 备份；jail 目录里的 `AGENTS.md` 人工决定是否保留

---

## 作者完成后的处理流程（我们这边）

1. 先看作者是否**重开四个 PR 并逐项勾选**；没勾的项不进入评审。
2. 对每个 PR：
   - [ ] 重新跑 lint/typecheck/build + `vitest --maxWorkers=2`
   - [ ] 看 CI Ubuntu + Windows 全绿
   - [ ] 用自己的复现脚本重放 P0/P1（`@`/`file://`、bash 写 allow、env token、symlink+..、verify 落盘失败、`--sign=ID`、mv、this 丢失、XDG 根）
   - [ ] 抽查新增测试是否真的会在修复前变红
3. 全部通过才合；按 `#1 → #2 → #4 → #3` 顺序，每个合完做一次生产冒烟。
4. 如果作者只改了一部分：先合已满足的 PR，未满足的继续 hold；**不要用"整包 PR 已更新"替代逐项验收**。

## 如果作者不按建议做

- [ ] 不在本周期合并 jail；把 #1/#2 作为独立价值先合（如果它们修完）
- [ ] verify 单独 hold，直到三个致命项修完
- [ ] 在 PR 里明确记录拒收原因与复现证据，避免"看起来只是评审意见"
