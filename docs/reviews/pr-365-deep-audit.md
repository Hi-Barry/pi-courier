# PR #365 深度审计报告

> 审计对象：GitHub PR #365（Hi-Barry/pi-courier，分支 `feat/bridge-batch-2026-11`）
> PR HEAD：`856db5c`；基线：`develop` `b241034`（merge-base 即 develop HEAD，落后 0 提交）
> 规模：60 文件，+6052 / −113，27 commits，四组功能
> 审计日期：2026-11-30
> 结论：**不能按现状合并**。建议拆成 4 个 PR 分批合；`jail`（频道目录 jail）与 `verify` 必须先修复本报告列出的 P0/P1。

---

## 1. 审计方法

| 步骤 | 做法 |
|---|---|
| 静态审计 | 按 `codereview-agent` 技能把 60 个改动文件切成 7 桶，7 个只读子代理并行逐文件审读，JSONL 写入 `codereview-progress/done-bucket-*.txt` |
| 高危复核 | 主会话对最严重的 P0/P1 逐条用 `dist/` 产物或真实 CLI/真实 pi 复现，只保留复现成功的结论 |
| 动态验证 | PR 分支与 develop 基线各跑一遍全量测试（低并发，排除超时噪音） |
| CLI 端到端 | 本地假 homeserver + 临时 XDG 目录，跑 `verify` / `--bootstrap` / `--sign` / `--dry-run`，不接触真实 Matrix 账号 |
| 真实 pi | 用 pi 1.x 的 `--mode rpc -e dist/jail/guard.js --no-approve` 加载护栏，确认扩展生效 |
| CI 分析 | 对比 PR 的 windows-latest 失败与 develop 最近一次 CI 的失败集合 |
| 不可逆操作 | 全量扫描 PR 新增代码里的写盘/删除/配置迁移/进程终止，逐个确认保护条件 |

审计覆盖：60/60 文件，无遗漏、无重复（`codereview-progress/pr-files.txt` 与 `assigned.txt` 逐行比对）。

---

## 2. 量化验证结果

| 项目 | 结果 |
|---|---|
| `npm run lint` | ✅ 通过（115 files） |
| `npm run typecheck` | ✅ 通过（src + tests 两个 tsconfig） |
| `npm run build` | ✅ 通过 |
| PR 全量测试（`--maxWorkers=2`） | ✅ 128 files / **2166 passed** / 4 skipped / **0 failed** |
| develop 基线（补 build 后，`--maxWorkers=2`） | ✅ 121 files / **2010 passed** / 4 skipped / **0 failed** |
| 测试增量 | +7 文件 / +156 用例，0 失败（无回归） |
| i18n 键集 | zh 807 = en 807，占位符 0 差异 |
| CI Ubuntu | ✅ pass |
| CI Windows | ❌ fail：12 用例（4 个存量 + 8 个本 PR 新增，见 §5.10） |
| 真实 pi 加载护栏 | ✅ `[pi-courier jail] guarding … (home …)` |
| `verify --json` / `--dry-run` | ✅ 正常；dry-run 不写任何文件 |
| `verify --bootstrap --force` | ✅ 上传、签设备、落盘 0600 |
| 上传成功后落盘失败 | ❌ 复现：身份已发布、无密钥文件（见 §3.5） |

> 说明：默认并发跑 PR 测试时出现过 6 个 5 秒超时；单独复跑该 3 个文件 153 用例全过，低并发全量也全过，属机器负载噪音，不是代码缺陷。

---

## 3. P0（安全 / 数据丢失，必须修）

### 3.1 jail：`@` 与 `file://` 路径写法让护栏与 pi 解析不一致 → 任意宿主写/读

- 位置：`src/jail/rules.ts:99-121`（`resolveCandidate` 只处理 `~`/`$HOME`/绝对/相对），`src/jail/guard.ts:74`。
- pi 的真实解析：`node_modules/@earendil-works/pi-coding-agent/dist/utils/paths.js:59-81` 会剥掉前导 `@`、把 `file://` 转绝对路径；内置工具全走 `resolveToCwd(..., {stripAtPrefix:true})`（`write.js:31`、`edit.js:94`、`read.js` 同源）。
- 实测（`dist/jail/rules.js`）：

```
write {path:"@/home/barry/.ssh/authorized_keys"}      => 护栏 checked /srv/jail/room/@/home/...（放行）
write {path:"file:///home/barry/.ssh/authorized_keys"} => 护栏 checked /srv/jail/room/file:/home/...（放行）
pi resolveToCwd 同一输入                              => /home/barry/.ssh/authorized_keys
```

- 后果：jail 内可用 `write`/`edit` 直接写宿主任意可写路径（`~/.ssh/authorized_keys`、`~/.bashrc`、`<agent>/extensions/evil.ts` → 宿主 pi 下次启动执行），`read` 也可读任意文件。四个内置工具形同无护栏。
- 修复：判定前按 pi 的同一套规则归一化（`@`、`file://`、`~`、Unicode 空格、win32 盘符），或直接复用 `normalizePath`/`resolveToCwd` 后用真实路径判定；补 `@`/`file://` 回归测试。

### 3.2 jail：bash 永远按"读者"判定，重定向/rm/cp/tee 可写只读 allow 与 system 路径

- 位置：`src/jail/guard.ts:74`（`writing = toolName !== "bash" && toolName !== "read"`），`src/jail/rules.ts:283-285`（只有 `writing` 才校验 `isWritable`）。
- 实测：

```
echo pwn > <agentDir>/auth.json                  => 放行
rm -rf <agentDir>/extensions                     => 放行
echo hi >> /etc/resolv.conf                      => 放行
```

- allow 列表正是宿主 pi 的 agent 目录（`src/jail/spawn.ts:66-70`），含 `auth.json`、`settings.json`、`extensions/`。宿主 pi 下次启动会加载 `extensions/`，`auth.json` 的 `key` 还支持 `!command` 形式并会被执行（pi `docs/providers.md:73`）。
- 后果：jail 内可安装宿主会执行的代码、覆盖模型凭据，等于宿主代码执行；直接违背 `docs/specs/channel-jail.md` 中"agent 目录必须只读、否则可安装宿主会加载的代码"的核心理由。
- 修复：对 shell 区分读/写位置——重定向目标与 `rm/cp/mv/tee/chmod/ln/install/sed -i/dd/touch/mkdir` 等写形态的路径必须 `isWritable`；或对 bash 命中 allow/system 时一律按写位置拒绝。补 bash 写 allow 目录的反例测试。

### 3.3 jail：子进程继承桥完整环境变量，`bash env` 可泄露 Matrix access token

- 位置：`src/rpc/pi-rpc.ts:434-462` 只覆写 5 个键；上游 `RpcClient` 用 `{...process.env, ...options.env}` 合成子进程环境（`node_modules/@earendil-works/pi-coding-agent/dist/modes/rpc/rpc-client.js:44`）。
- 部署面：`deploy/pi-courier.service:19` 使用 `EnvironmentFile=-/etc/pi-bridge.env`，同文件第 15 行注明可放 `PI_MATRIX_ACCESS_TOKEN`；`src/config.ts:134-137` 也会读它。
- 实测：`bash env` 无路径 token → 放行；`cat $PI_CODING_AGENT_DIR/auth.json` 也无 token → 放行（`$PI_...` 不在 bash 扫描器识别的变量里）。
- 后果：任何能驱动模型的房间成员（含 guest，经提示注入）执行 `env` 即可拿到 bot 的 Matrix access token，完全接管账号；同时可拿到 `PI_CODING_AGENT_DIR` 直指宿主凭据。与 spec 以"`/proc/<pid>/environ` 有 token"为由排除 `/proc` 的理由自相矛盾。
- 修复：jail 子进程改为显式 allowlist 环境（PATH/HOME/TERM/LANG/代理），剥离桥的 token 与 provider 密钥；至少不要透传 `PI_MATRIX_ACCESS_TOKEN`。文档明确 env 隔离边界。

### 3.4 jail：先词法折叠 `..` 再 realpath，symlink + `..` 可逃出 jail

- 位置：`src/jail/rules.ts:115-139`：`resolveCandidate` 先 `path.resolve(cwd, text)`（把 `usr/../etc` 词法折叠成 `etc`），再 `realish`；而内核解析先跟随 symlink 再应用 `..`。
- 实测（真实文件系统）：

```
ln -s /usr <root>/usr            # bash "ln -s /usr usr" 被放行
护栏判定 "usr/../etc/hostname"   => <root>/etc/hostname（allowed）
内核实际读 root/usr/../etc/hostname => /etc/hostname（内容 "debian"）
read 工具判定                     => checked [<root>/etc/hostname]（放行）
```

- 后果：jail 内可先 `ln -s /usr usr`（`/usr` 在 system 只读名单，放行），再用 `usr/../<任意绝对路径>` 读整个文件系统；与 `write`/`edit` 组合即为任意写。symlink 防护完全失效。
- 修复：不要在判定前做词法 `..` 折叠。先展开 `~`/`$HOME`/`@`/`file://`，把**原始字符串**（相对路径用字符串拼接，不用 `path.resolve/join`）交给"最长存在前缀 realpath"的解析器，让内核语义决定 `..`；无法安全判定时拒绝。补 symlink+`..` 回归测试。

### 3.5 verify：身份上传、设备签名之后才落盘密钥 → 中断即永久丢失身份（PR 描述与实现相反）

- 位置：`src/verify/bootstrap-runner.ts:102` 上传身份 → `121-138` 逐台签设备 → `140` 才 `saveKeyBundle`；中间无 `try/finally`、无 SIGINT 处理。
- PR 描述第 4 节称 "the key file is written 0600 *before* the keys exist — an interrupted run must not leave an identity without a backup"；代码里没有任何上传前写占位/密钥的语句。`docs/specs/verify-device.md:79-83` 也把落盘列为第 5 步（签名之后），与 PR 描述互相矛盾。
- 实测（假 homeserver + 只读 state 目录）：

```
身份已上传(POST)
设备 PICOURIERTEST01 已签名
[pi-courier] fatal: EACCES ... cross-signing.json.tmp
bundle exists? NO
```

- 后果：上传成功后的任一时刻 Ctrl-C / 崩溃 / 磁盘满 / EACCES 都会让账号已发布身份没有私钥；下次 `--bootstrap` 因"身份已存在"拒绝，唯一出路 `--force` 会**重置身份**（旧 MSK 永久丢失、所有验证失效、非首次上传需 UIA 密码）。
- 修复：生成并通过自检后**先落盘密钥，再上传**（保证"绝不发布没有本地备份的身份"）；上传失败时保留文件并输出明确恢复指引（或提供只用现有包的 `--retry-upload`）。同步修正 PR 描述与 spec 顺序。

---

## 4. P1（必须修 / 必须在合并前拍板）

### 4.1 verify `--force` 静默重置身份并覆盖唯一密钥包，无确认、无备份

- `src/verify/bootstrap-runner.ts:46-56`：`--force` 同时跳过"本地包已存在"和"账号已有身份"两道拒绝；`140` 直接 rename 覆盖旧包。
- 全仓没有 `--force` 的专门文案（i18n 只在 flag 列表出现）；README 只说 "overrides"。与拒绝文案"重置身份请在你平时验证的客户端里做"自相矛盾。
- 建议：`--force` 二次确认或改名 `--reset-identity`；覆盖前把旧包另存 0600 `.bak`；输出列出将失效的验证。补测试。

### 4.2 verify `--sign=ID` / `--bootstrap=1` 通过校验却不触发动作，静默打印只读报告

- `src/verify/cli-flags.ts:18-20` 按 `arg.split("=")[0]` 认为 `--sign=ABC` 已知；`src/cli.ts:417/422` 却用 `args.includes("--sign")` 精确匹配 → false → 落到只读分支 exit 0。
- 实测：`verify --sign=PICOURIERTEST01` 打印账号报告、exit 0，**没有签名**；`--bootstrap=1` 同理不上传。
- 这正是 spec 明确要防的"看起来像签过了"故障。建议统一按 `name=value` 解析（所有 flag），`--sign=` 至少报用法错误；补 dispatch 级测试。

### 4.3 `/pmctl mv` 对 guarded 房间完全跳过 jail 目录规则，可把 jail 根挪到 `/`、`~/.ssh` 或不存在目录

- `src/rpc/pmctl-controller.ts:778` 的 `mv` 只做 `resolveProjectPath` + `win32WorkdirError`，随后 `updateProjectWorkdir`；`src/rpc/project-manager.ts:380` 保留 `...entry`（含 `guard:true`），下次 spawn 以新 workdir 为根。
- `bind`/`guard` 会跑 `jailPathProblem`（`pmctl-controller.ts:600/676/749`），`mv` 不跑；`bind` 的注释还明确"已 guard 的房间改绑别处不得把 jail 根偷渡到未检查的目录"。
- 后果：一次 `/pmctl mv` 即可把 🔒 房间根移到 `/`（`under(root)` 恒真、`isWritable` 恒真，jail 等于不存在）、`~/.ssh`（读写全部私钥）或尚不存在的目录（spawn 会 `mkdirSync` 创建，绕过"必须已存在"）。也可与另一 guarded 房间共用目录，绕过"一目录一 jail"。
- 修复：`mv` 在目标 `guard:true` 时执行与 bind 相同的目录规则 + 一目录一 guarded 规则（realpath 后比较）；补反例测试。

### 4.4 `/enable|/disable #alias` 把未绑定的 `resolveRoomId` 当回调传入，生产环境别名解析恒为 null

- `src/rpc/message-router.ts:960`：`normalizeChannelArgument(text, roomOps.resolveRoomId)` 直接取原型方法引用；`MatrixRoomOps.resolveRoomId` 依赖 `this.client`（`src/transports/matrix-rooms.ts:238-241`），取消绑定后异常被自身 catch 吞掉返回 null。
- 实测：未绑定调用 → `null`；绑定/箭头调用 → `!resolved:server`；`normalizeChannelArgument("/enable #alias:server all", 未绑定)` → 原样返回。
- 后果：真实部署里 `/enable #alias:server <mode>` 仍把别名写进 `auth.channels`，房间永远匹配不到、继续 disabled，回执却称成功——正是本 PR 声称修掉的 phantom alias key 问题。启动迁移（`standalone.ts:740`）与 `/pmctl` 都用了箭头，所以只有命令面坏；测试夹具用箭头 `vi.fn`（`tests/router-projects.test.ts:100`）掩盖了它。
- 修复：传 `(alias) => roomOps!.resolveRoomId!(alias)` 或绑定方法；补一条用真 `MatrixRoomOps` + 假 client 穿过 router 的集成测试。

### 4.5 jail allow 包含整个 agent 目录，guest 可读宿主 provider 凭据

- `src/jail/spawn.ts:66-70` 把 `piAgentDir()` 整个目录放进 allow；`src/jail/rules.ts:145` 对 allow 一律放行。
- pi 文档：`<agent-dir>/auth.json` = API keys 与 OAuth 凭据（`docs/configuration.md:17`），`mcp-auth.json` 存 MCP token（`docs/mcp.md:119`）。
- 同一个 allow 还包含 `<agent-dir>/sessions/`（宿主 pi 的历史会话转录，可能含其它房间/项目的对话）、`extensions/`（宿主加载的扩展）与 `settings.json`。
- 后果：被 jail 的不可信房间成员通过 `read` 工具即可拿到宿主模型 API key/OAuth token/MCP token，并读取其它房间的会话历史；在 guest 场景等于把宿主密钥与历史交给访客。
- 修复：只 allow 工具真正需要的子路径（`skills/`、`AGENTS.md`、按需 `settings.json`），排除 `auth.json`、`mcp-auth.json`、`extensions/`；或提供只读副本。注意 pi 自身仍能读 auth.json（护栏只拦工具调用）。

### 4.6 guarded 房间的附件读不到（附件目录不在 allow）

- 附件默认落 `dataDir/attachments`（`src/paths.ts:123`、`src/config.ts:447-448`）；router 把绝对路径塞进 prompt 让模型用 `read` 查看（`src/rpc/message-router.ts:307-315`）；`jailSpawnOptions` 的 allow 只有 `[agentDir, ~/.agents]`（`src/jail/spawn.ts:66-70`）。
- 实测：`read` 该附件路径 → `outside the jail` 拒绝。
- 后果：guarded 房间收到图片/文件后模型读不到，附件功能在 jail 房间静默失效。
- 修复：把该房间附件子目录（或 attachments 根，只读）加入 allow，或把附件复制进 jail 根；补 guarded 房间附件读取测试。

### 4.7 jail 根规则不防桥的 config/state/data 目录 → 可读到 access token

- `src/rpc/pmctl-controller.ts:729-752` 的 `jailPathProblem` 只检查 `/`、`$HOME`、`~/.ssh`、`~/.pi`、`store.workdir`；Linux 配置在 `~/.config/pi-courier/pi-courier.json`（含 `matrix.accessToken`），state/data 在 `~/.local/state|share/pi-courier`。
- 复刻判定（目录真实存在时）：`~/.config`、`~/.config/pi-courier`、`~/.local/state/pi-courier`、`~/.local/share/pi-courier` 全部 `ALLOWED`；`/etc` 也允许。
- 后果：管理员一次 `bind` 到 `~/.config` 的失误即让该房间可读/写桥配置（含 access token）；state 目录含 audit 日志与其他 jail 的 home，data 目录含 matrix crypto store 与附件。
- 修复：把 `runtimeLayout().configDir/stateDir/dataDir` 与 `piAgentDir()`（realpath 后）纳入双向敏感目录检查；拒绝文件路径（`statSync().isDirectory()`）；考虑拒绝 `/etc`、`/usr`、`/var`、`/root`、`/boot`、`/proc`、`/sys` 等宽根。
- 注意：spawn 层也不复核手编 config 的 `guard:true`（`src/rpc/project-manager.ts:219`），同样的根可绕过命令层直接生效；建议 spawn 时复用同一判据（fail-closed）。

### 4.8 DM `/enable` 缺 `all` 的管理员门（文档宣称不变量，实际不成立）

- `src/auth/admin-commands.ts:114` 只要求 `isTrustedUser`；`/enable` 分支（171-184）对 `all` 无 `isAdminUser` 检查。管理员检查只在群内路径 `src/rpc/message-router.ts:1069`。
- 实测：信任非管理员在 DM 发 `/enable !room:server all` → handled，`channels = {"!room:server":{enabled:true,mode:"all"}}`。
- 说明：这是改动前就存在的缺口，但本 PR 的 spec/README/帮助文案把它写成"all 仅管理员"，且本 PR 重写了该命令面，应在拆分版里补门或改宣称。
- 修复：`/enable` 分支补 `mode === "all" && !auth.isAdminUser(...)` 拒绝（复用 `router.enable.allAdminOnly`），补非管理员 DM 用例；或明确 DM 由信任用户全权管理并改文档。

### 4.9 `/toggletags` 漏登记 `COMMAND_REGISTRY`：访客不被拦、不落审计

- `src/command-registry.ts:88-96` 有 `/togglefooter`、`/togglemention`、`/togglereads`，唯独没有 `/toggletags`；`guestCommandVerdict` 对未登记命令放行（`src/auth/guest-policy.ts:34-38`），消息随后落到 `rpc.prompt(trimmed)`（`src/rpc/command-map.ts:1614-1621`）。
- README 中英均把 `/toggletags` 列进"访客不能 + 必进审计"（`README.md:534`、`README.zh-CN.md:531`）；`docs/DEVELOPMENT.md` 管理命令列表也漏了它。
- 命令本身仍被 adminCommands 的信任门挡住，所以是拦截/审计/文档缺口，不是提权。
- 修复：登记 `{ name: "/toggletags", guest: "blocked", stage: "adminCommands" }`，同步 guest-policy 快照、README、DEVELOPMENT 与帮助测试。

### 4.10 `mentionAsker` 点的是"最新提问者"，不是本回合的提问者

- `src/rpc/message-router.ts:1895` 的 `asker` 取自 `target.userId`；`target` 是 `bindings.get(rpc)?.replyTarget`（1676），而每条被处理的消息都会在 `roomRpc()` 解析时 `bindReplyTarget(... userId: msg.userId)` 覆盖绑定（1649-1653，注释也承认共享 rpc 跟随最新 prompter）。
- 后果：多人房里 A 发起任务、B 中途发任意被受理的消息或命令，绑定即改成 B；A 的任务终答会给 B 挂 `@`——真正提问者漏通知，后发言者收到无关通知。spec `docs/specs/asker-mention.md:31-32` 明确要求"不是上一条消息的人"。
- 修复：在 prompt/turn 开始时记录本回合提问者（按 rpc+turn 绑定），dispatch 用它；补双发送者测试。若设计上就是"最新 prompter"，则改 spec/README。

### 4.11 `HANDLE_RE` 在中文/全角标点/引号/Markdown 强调下漏采或截断 MXID

- `src/mentions/handles.ts:30` 的前后边界只含 ASCII 空白/部分符号。
- 实测：`请@ada看一下`、`辛苦，@ada 看下`、`ping @ada。`、`**@ada**`、`请 @ada看下` 全部 `[]`；`cc @ada:example.org，谢谢` → `["ada:example"]`（全角逗号不在尾界，server 段在 `.` 处回溯截断）。
- 后果：项目主要的中文语境下 mentionHandles 静默失效；截断后的 handle 若恰好命中某个成员 MXID，会误点名错人。
- 修复：前界改为"前一字符不能是邮箱 localpart 字符"（负向后顾），尾界放宽到任意非 localpart/server 字符；补全角标点、Markdown 分隔符与表驱动测试。

### 4.12 单工程模式下未 guard 的 `/pmctl bind` 不产生独立进程/独立 cwd，但回执与 README 宣称会产生

- `src/rpc/project-manager.ts:133` 只有 `entry && (multiProject || entry.guard)` 才走 `getProjectRpc`；单工程 + `guard:false` 仍返回共享 `defaultRpc`（作者自己的 `tests/project-manager.test.ts:89-93` 钉死）。
- 但 `pmctl.bind.guardOff` 文案写"只限定了目录 —— 独立 cwd 本身不是隔离"（`src/i18n/zh.ts:663`），usage/帮助写"为该房开自己的 pi 进程，工作目录 = <路径>"，README 中英同口径（`README.md:593`）；单工程 bind 测试还断言了该文案（`tests/pmctl-controller.test.ts:1119-1125`）。
- 后果：运营者按回执/README 以为频道已限定在 `<path>`（只是没开护栏），实际仍跑在桥默认工作目录。这是最危险的"看起来隔离、实际没有"。
- 修复：最小改法是回执/usage/README 明确"单工程模式需 `guard on` 才生效，在此之前走共享进程与默认 cwd"；若产品本意是 bind 即独立，则把路由条件改成 `entry` 即权威（需评估资源开销），并改测试。

### 4.13 Windows CI 实际是红的（PR 改动的测试带 POSIX 假设）

- PR 的 windows-latest job 失败 12 用例 / 5 文件；其中 **4 个是 develop 存量**（`tests/doctor-fix.test.ts` 的 0600 权限语义），**8 个是本 PR 新增**：
  - `tests/jail-rules.test.ts:170`：`startsWith("/state/jails/")`（Windows 是 `\`）；
  - `tests/jail-spawn.test.ts:66`：正则 `/jail\/guard\.(js|ts)$/`；
  - `tests/jail-spawn.test.ts:83`：硬编码 `/home/you/...` session dir；
  - `tests/jail-spawn.test.ts:109`：`startsWith("/state/jails/")`；
  - `tests/jail-spawn.test.ts:114`：`piAgentDir() === "/home/you/.pi/agent"`；
  - `tests/verify-bootstrap.test.ts:195/322`、`tests/verify-cross-signing.test.ts:151`：0600 断言（Windows mode 438 = 0o666）。
- 与用户拍板的 "jail 声明 POSIX-only" 对齐：jail 测试 `skipIf(win32)` 或用 `path.join`；verify 的 0600 断言按仓库既有惯例 `it.skipIf(process.platform === "win32")`；文档写明 Windows 上 jail 不生效、verify 的 0600 依赖 NTFS ACL。
- PR 描述"npm test 全绿"只对 Linux 成立，需按 CI 实况改写。

---

## 5. P2（应在拆分版顺手修）

### 5.1 jail

| 发现 | 位置 | 说明 |
|---|---|---|
| `~barry` / `{a,b}` 展开绕过 bash 扫描 | `src/jail/rules.ts:183-190` | `pathsInCommand` 只认 `~`/`~/`；`cat ~barry/.ssh/id_rsa`、`cat {/home/barry,/etc}/...` → `checked:[]` 放行（已实测） |
| 未知/MCP 工具漏数组、嵌套对象、相对穿越 | `src/jail/rules.ts:269-274` | `{paths:["/etc/passwd"]}`、`{file:"foo/../../etc/passwd"}`、`{opts:{file:"/etc/passwd"}}` 全放行（已实测） |
| grep/find/ls 被当写工具 | `src/jail/guard.ts:74` | `ls` agent skills、`grep` 证书目录被误拒；建议 `read/grep/find/ls/glob` 归读者 |
| powershell 未特判 | `src/jail/rules.ts:269`、pi `types.d.ts:903` | Windows 官方支持，但 guard 只特判 bash；POSIX-only 声明后应在 win32 禁止 guard 并文档标注 |
| jailHome 截断碰撞 | `src/jail/rules.ts:79-82` | `!a-b:server` 与 `!ab:server` 同 home；建议完整 roomId 哈希 |
| policy 根未 realpath | `src/jail/guard.ts:28-42` | root/home/allow 用 `path.resolve`，候选却 realpath；symlink 绑定目录时 jail 全员误拒；bind 的 `sameWorkdir/inside` 也可被 symlink 绕过 |
| `on()` 缺失时 fail-open | `src/jail/guard.ts:61-65` | 只写 stderr，不回报桥；guarded 房间仍显示 🔒 实际无约束。建议上报管理房或 fail-closed |
| bind 只检查 exists 不检查 directory | `src/rpc/pmctl-controller.ts:729-752` | 指向文件路径会通过，spawn ENOTDIR；补 `statSync().isDirectory()` |
| bind 目录规则无条件套到未 guard 绑定 | `src/rpc/pmctl-controller.ts:600` | 普通绑定到包含桥 workdir 的目录会被拒；确认产品意图并写进 spec/README |
| 测试盲区 | `tests/jail-*.test.ts` | 28 个 jail 测试全绿但上述逃逸全无锚点；guard 单测加载 `dist/jail/guard.js` 而非 src |

### 5.2 verify

| 发现 | 位置 | 说明 |
|---|---|---|
| canonical JSON 按 UTF-16 code unit 排序、不拒浮点 | `src/verify/cross-signing.ts:71-80` | 当前键全 ASCII，风险潜伏；按码点排序并恢复浮点校验 |
| 报告"已验证"只凭签名条目存在，不验签 | `src/verify/cross-signing.ts:131` | `verifyEd25519` 只在自检用；建议用已发布 SSK 公钥验签 |
| 顶层身份文档缺 `usage` 直接 TypeError | `src/verify/cross-signing.ts:157` | 已实测崩溃；加 `Array.isArray` |
| `fetchOwnDevices` 不查 HTTP 状态 | `src/verify/bootstrap.ts:297-305` | 401/403/500 被当"没有设备"；加 `response.ok` |
| `--sign` 空账号 `0===0` 静默 exit 1 | `src/verify/bootstrap-runner.ts:246-249` | 无任何输出；显式 warn + 调整条件 |
| 405 无 error 字段时不换 PUT | `src/verify/bootstrap.ts:211-248` | `errorOf` 返回本地化 "HTTP 405" 非空，`text===''` 分支不可达；404/405 一律回退或按 errcode |
| UIA flows 被拍平 | `src/verify/bootstrap.ts:171-175,197-203` | 密码可能塞进非 password 的 `auth.type`；按 flow 选含 password 的 flow |
| `--password-file` 不校验权限 | `src/verify/bootstrap-runner.ts:153-160` | 0644 密码文件照用 |
| 固定 `.tmp` 无锁、无 fsync、目录权限不收紧 | `src/verify/cross-signing.ts:205-211` | 并发互踩、旧 0644 tmp、掉电风险；唯一名 + fchmod 后 rename + fsync |
| `--device`/`--password-file` 缺值静默 | `src/cli.ts:451-456` | `--device --force` 把开关当值；结构化解析 |
| 写分支无 try/catch | `src/cli.ts:417-435` | 网络失败走英文 `fatal`；复用 verify.status.failed |
| 未知 flag 校验晚于配置检查；`--help` 被当未知 | `src/cli.ts:404-414` | 未配置机器上先报 setup；先解析 flags |
| 设备签名全失败时跳过"请备份"警告 | `src/verify/bootstrap-runner.ts:140-144` | 警告移到 saved 之后 |
| 撞名检查只用过滤后的设备 | `src/verify/bootstrap-runner.ts:59-74` | 应使用全量设备 id |
| runBootstrap 不过滤混入 device_keys 的身份密钥 | `src/verify/bootstrap-runner.ts:58-66` | 与 runSignDevices:245 不一致 |

### 5.3 消息面 / router / mentions

| 发现 | 位置 | 说明 |
|---|---|---|
| 中文/引号/全角标点后的 `@handle` 提取不到（见 §4.11） | `src/mentions/handles.ts:30` | 已实测；升级为 P1 |
| 成员查询超时把空列表缓存 60 秒 | `src/mentions/outbound.ts:58-67` | 一次 2s 超时导致该房 60s 不点名；超时不入正常缓存（catch 分支已不缓存） |
| 30 分钟硬上限按 `turn_start` 重置 | `src/rpc/message-router.ts:728,745,757,1749` | 长单回合 >30 分钟会在仍在工作时被发 `typing=false`；工具循环多回合每轮重置上限，永远不封顶——与 spec"纯兜底、正常回合不受影响"不符 |
| 会话重启停心跳时误停所有房间且不发 `typing=false` | `src/rpc/message-router.ts:1694-1697` | 多工程下重启 A 项目会停掉 B 项目在途房间的心跳；spec 要求除 turn_end 外主动发 false |
| 空回合提示绕过 dispatch，不带 `m.mentions` | `src/rpc/message-router.ts:1806-1813` | `mentionAsker` 开时空回合提示也不点名；建议复用 asker 计算 |
| `router.turn.empty.compacted` 是死键 | `src/i18n/zh.ts:397` | 全仓无引用；spec 明确不做原因区分 |
| 代码剥离漏双反引号/未闭合围栏/缩进代码 | `src/mentions/handles.ts:34-35` | ` ``@ada`` `、未闭合围栏、`    @ada` 会被当正文；用 CommonMark code span 规则 |
| 成员缓存只增不删、`forget` 无生产调用 | `src/mentions/outbound.ts:49,102-105` | 长生命周期桥按房间常驻成员列表；加 LRU/离开房间清理 |
| 加密房 `m.mentions` 服务端推送不可见 | `src/transports/matrix.ts:288` | 规范要求密文内；服务端无法据其评估 mention 推送，手机推送可能退化；在 spec/README 标注 E2EE 限制并真机确认 |
| `markRead` 不排序，并发回执可能让已读位置回退 | `src/transports/matrix.ts:397-404` | 每房独立 receipt 链或单调守卫（needs-check） |
| `resolveRoomId` 对任何非 `#` 输入原样返回 | `src/transports/matrix-rooms.ts:239` | 接口契约说"id passes through"；改为只透传 `!` |
| `sanitizeMentionUserIds` server 段偏松 | `src/transports/matrix.ts:724` | `@a:b@c`、`@a:b:` 可通过；按 server-name 语法收紧、去重、剔自 |
| `listRoomMembers`/`resolveRoomId` 吞错无日志 | `src/transports/matrix-rooms.ts:230-245` | SDK 先打 ERROR 再 reject，适配器零诊断；预期 miss 用 suppressLogLines，其余 debug |
| 测试夹具缺 `resolveRoom`、新方法零测试 | `tests/matrix-fakes.ts:20` | `as unknown as MatrixClientPort` 掩盖类型缺口 |
| MSC 编号错误 | `src/transports/matrix-client.ts:49` 等 | `m.mentions` 是 MSC3952，不是 MSC3089；同步 spec/测试注释 |
| read-receipts spec 写 PUT，实际 POST | `docs/specs/read-receipts.md:13-14` | 改成 Matrix 1.7 的 `POST /receipt/m.read/{eventId}` |

### 5.4 auth / 模式 / 配置迁移

| 发现 | 位置 | 说明 |
|---|---|---|
| 大写 `/ENABLE #alias` 绕过规范化 | `src/rpc/message-router.ts:959` | 守卫大小写敏感，adminCommands 却 `toLowerCase()`；改 `/i` 并补测试 |
| 启动迁移无迁移前备份 | `src/auth/channel-keys.ts:81-89`、`src/standalone.ts:739-748` | 冲突分支删除别名条目，仅日志留痕；代码回滚不能恢复配置。建议迁移前备份/快照 + 管理房回执 |
| setup 模式后缀拼错被当房间键 | `src/setup.ts:306-316` | `!r:s:mention-trusted`、`:All` 静默存死键；明确警告/拒绝 |
| "CHANNEL_MODES 唯一登记表，新增一档只改一处"不成立 | `src/i18n/zh.ts:39,414,511`、`en.ts` 等 6 处 | 用法/帮助文案仍硬编码模式清单；要么生成，要么改措辞 |
| `shouldRespondByMode` 不存在 | `docs/specs/...:49`、`docs/DEVELOPMENT.md:225` | 实际落点是 `checkAuthorization` switch |
| 迁移与消息注册未排序 | `src/standalone.ts:706` vs `739` | spec 称"before any message is routed"，实际 onMessage 已注册；迁移窗口内消息可能被静默丢弃（needs-check） |
| 测试夹具仍手写三段 mode 联合 | `tests/router-projects.test.ts:31` 等 6 处 | 统一 `import type { ChannelMode }` |

### 5.5 pmctl / 持久化

| 发现 | 位置 | 说明 |
|---|---|---|
| 父子目录可被两个 guarded 房同时占用 | `src/rpc/pmctl-controller.ts:114-124,681-687` | 冲突检查只做 `sameWorkdir` 相等；`/srv` 与 `/srv/b` 同为 guarded 时互相越界 |
| `sameWorkdir`/`inside` 不 realpath、大小写不敏感 FS 可绕过 | `src/rpc/pmctl-controller.ts:114-124` | macOS APFS 上 `/users/x` 与 `/Users/x` 判不同；与 §5.1 realpath 条同根源 |
| `/pmctl unbind` 不检查 guard，绕过 rm 的 guarded 拒绝 | `src/rpc/pmctl-controller.ts:637-653` | 一条 unbind 即可停实例、删记录、留下无护栏目录——与 rm 被拒的后果相同；应拒绝并指向 guard off |
| 单工程 guarded 房 `isProjectRoom` 仍 false | `src/rpc/project-manager.ts:148-152` | 回复绑定不 pin、迟到事件可能丢 target；重启队列快照按 isProjectRoom 过滤，guarded 单工程房的"未执行"报告被跳过 |
| `setProjectGuard` 不比较目标值 | `src/rpc/project-manager.ts:357-378` | `guard off` 一个本未 guard 的项目、或重复 `guard on`，都会停掉在跑进程 |
| `bridgeRoot` 取自 `store.workdir ?? process.cwd()` | `src/rpc/pmctl-controller.ts:731,749` | 与启动时 `--workdir` 解析出的实际共享 cwd 不同源；`--workdir` 部署下"包含桥自身"保护错目录 |
| bind 标签不跑 `validateProjectLabel` | `src/rpc/pmctl-controller.ts:619-624` | `/a/src` 与 `/b/src` 都叫 `src`，按名 `/pmctl guard src` 可能命中另一个项目 |
| `/pmctl rm` guarded 预检不解析别名 | `src/rpc/pmctl-controller.ts:523-529` | `/pmctl rm #alias` 回"找不到"而不是 guarded 拒绝；不会误删，但口径不一致 |
| bind 目录规则无条件套到未 guard 绑定 | `src/rpc/pmctl-controller.ts:600` | 普通绑定到包含桥 workdir 的目录会被拒；确认产品意图并写进 spec/README |
| 单工程 bind 测试把错误文案钉成期望 | `tests/pmctl-controller.test.ts:1119-1125` | 修文案/实现时测试会红；guard off "keeps the instance" 也未验证 |
| `/update` 只有 adminRoom 门，无 isAdmin 门 | `src/rpc/command-map.ts:1417-1424`、`src/update/updater.ts:319` | 单工程任意 trusted 非 admin 的 DM 可触发桥自更新/重启；pre-existing，但与本次 /pmctl 对齐 /login 的口径不一致 |

### 5.6 文档与规格一致性

| 发现 | 位置 | 说明 |
|---|---|---|
| 中文 README 缺 empty-turn/notifyEmptyTurn 整段 | `README.zh-CN.md:314-315` | 英文 `README.md:316` 有；违反项目"中英双表同步"底线 |
| 中文 README 缺 jail 安全细节 | `README.zh-CN.md:596` | 英文 `README.md:599` 的 `--no-approve`、bridge-owned HOME、只读例外、路径解析/blocked 日志未译；英文缺中文的 bind 回执提示 |
| `/status`/`/model` 拿不到脚注数字 | `README.md:312` | 两个命令都不输出 cwd/上下文占用；文档承诺不成立 |
| pill 的展示名不会被剥除 | `README.md:527` | `stripBotMention` 只处理 MXID 与 `@localpart`；Element pill body 只有展示名时会原样进 prompt |
| `--device` 配 `--sign` 被静默忽略 | `README.md:734`、`src/cli.ts:417-433` | README 说 `--device` 只签一台；`--sign --device ABC` 实际签全部设备 |
| `--sign` 退出码文档不实 | `docs/specs/verify-device.md:96` | 无包/包不完整/设备全不存在也 exit 1，不只是"推送失败" |
| jail 根"必须绝对路径"与实际相对解析冲突 | `README.md:597`、`src/rpc/pmctl-controller.ts:265-277` | bind 接受相对路径并按项目根解析；文档/帮助自相矛盾 |
| DEVELOPMENT 漏 `/toggletags`、`十分后` 应为 `十秒后` | `docs/DEVELOPMENT.md:848,223` | 清单与实现不一致；TTL 数字写错 |
| spec 交叉引用错误 | `docs/specs/mention-handles.md:4`、`asker-mention.md:11,85` | 引用不存在的 `364-asker-mention.md`；m.mentions 读侧误指 #363（typing） |
| spec 标题仍用 #362/#363，与本仓库既有 PR 号冲突 | `status-footer-toggle.md:1`、`typing-heartbeat.md:1` | 改名理由正是这两个号已被占用，但标题未改 |
| 9 份新 spec 偏离 `<issue号>-<短名>.md` 命名 | `docs/specs/*` | 作者有意（cd8c961），但未在 AGENTS.md 记录例外；需维护者拍板 |
| `channel-jail.md` 自相矛盾 | `docs/specs/channel-jail.md:44-45 vs 144-145` | 先说 `/enable` 仍有 alias bug，后说写时已修复；应注明"修复前/后" |
| `channel-jail.md` 测试计数不准 | `docs/specs/channel-jail.md:162,164` | channel-keys 8→9、jail-rules 17→18 |

---

## 6. 文档承诺 vs 实现（需要作者改口或改代码）

| 文档承诺 | 实际 |
|---|---|
| `channel-jail.md`："Writes go to the root and the jail home only" | bash 重定向/rm 可写 allow/system 路径（§3.2） |
| `channel-jail.md`："an extension cannot be installed for the host pi to load later" | bash 可写 `<agent>/extensions/`；`@`/`file://` 可任意写（§3.1/3.2） |
| `channel-jail.md`：`~/.ssh`/`~/.pi`、凭据目录受保护 | `~barry` 绕过、整个 agent 目录可读、config/state/data 根可绑（§3.3/4.5/4.7） |
| PR 描述：密钥在上传前 0600 落盘 | 代码在上传/签名之后才落盘（§3.5） |
| README：`/pmctl bind` 为该房开自己的 pi 进程 | 单工程模式未 guard 时 `getRpcForRoom` 仍走共享实例（作者自己的测试钉住了共享行为）；回执却称"已绑定/工作目录=X"；`guard off` 文案"keeps its own instance"也不成立 |
| README/帮助："all 仅管理员" | DM `/enable <room> all` 信任用户即可（§4.8） |
| README/DEVELOPMENT：访客不能 `/toggletags` | 未登记，访客不被拦、不落审计（§4.9） |
| `asker-mention.md`/types.ts：点名"本回合的提问者" | 实际点的是 `ReplyTarget` 的最新 prompter；多人房 B 中途发言后，A 的任务终答 @ B（§4.10） |
| `typing-heartbeat.md`：会话重启停拍并主动发 `typing=false` | 重启钩子停所有房间的心跳且不发 false；多工程下会影响其它项目（§5.3） |
| `room-mode-mentions-trusted.md`/DEVELOPMENT："新增一档只改一处" | 6 条 i18n + 双 README + setup 文案硬编码 |
| README：Windows 自 1.0.0 正式支持 | jail 无 powershell/盘符处理；PR 新增测试在 Windows 红；未声明 jail POSIX-only |
| `read-receipts.md`：`PUT .../readreceipt/...` | Matrix 1.7/SDK 是 `POST /receipt/m.read/{eventId}` |
| README：`/status` 与 `/model` 能给出脚注数字 | 两者都不输出 cwd/上下文占用（`src/rpc/command-map.ts:1431-1518`） |
| README：pill 的"mention itself is stripped" | `stripBotMention` 只处理 MXID/`@localpart`；Element pill body 只有展示名时原样进 prompt |
| README：`--device <id>` 只签一台 | `--sign --device ABC` 中 `--device` 被忽略，实际签全部设备 |
| README：jail 根必须绝对路径 | bind 接受相对路径并按项目根解析（`src/rpc/pmctl-controller.ts:265-277`） |
| 中英 README 双表同步 | 中文缺 empty-turn 整段（`README.md:316`）与 jail 安全细节（`README.md:599`） |
| `verify-device.md`：`--sign` 只在推送失败时非零 | 无包/包不完整/设备全不存在也 exit 1 |
| spec 交叉引用/标题/计数 | `mention-handles.md:4` 引用不存在的 `364-asker-mention.md`；`asker-mention.md:11,85` 误指 #363；`status-footer-toggle.md:1`/`typing-heartbeat.md:1` 标题仍写 #362/#363；`channel-jail.md:162,164` 测试计数 8→9、17→18 |
| 9 份新 spec 命名 `docs/specs/<issue号>-<短名>.md` | 全部无编号；作者有意（cd8c961），但未在 AGENTS.md 记录例外 |

---

## 7. 不可逆操作与持久化副作用清单

| 操作 | 位置 | 触发方式 | 可逆性 | 结论/要求 |
|---|---|---|---|---|
| 启动时改写 `auth.channels` 别名键 | `src/standalone.ts:739-748` + `src/auth/channel-keys.ts` | **每次启动自动**（有别名键时） | ❌ 代码回滚不能恢复被删/改的配置 | 迁移前备份 config；冲突删除的条目要留持久记录；首次升级前人工备份 |
| 上传 cross-signing 身份 | `src/verify/bootstrap.ts:216-241` | 操作者显式 `verify --bootstrap` | 服务端状态，重置需重新验证 | 保持显式；加确认/文档；不要自动化 |
| 覆盖本地密钥包 | `src/verify/cross-signing.ts:205-211` | `--force` / 第二次 bootstrap | ❌ 旧私钥被 rename 覆盖 | 加 `.bak` + 二次确认；或改 `--reset-identity` |
| 写 `jail/AGENTS.md` | `src/rpc/pmctl-controller.ts:1078` | `guard on` | ✅ 只在不存在时写，不覆盖 | 保持；补"unwritable"回执测试 |
| 新开关落盘（footer/mention/tags/receipt/empty） | `src/rpc/message-router.ts:1005-1012` | 命令显式翻转 | ✅ 原子写 + 0600 | 已确认安全 |
| 停 pi 子进程 | `project-manager.ts`（guard/mv/rm） | 命令显式 | ✅ 不删目录/文件 | 已确认安全 |
| 删除文件/目录 | — | — | — | **PR 无任何 fs 删除操作**（`rmSync`/`unlinkSync` 仅在既有 config 临时文件清理） |
| 依赖/脚本/部署改动 | — | — | — | **package.json/lock/scripts/deploy/CI 均未改动**；无新增依赖 |

---

## 8. 拆分与合并路线（对应用户拍板：拆 4 个 PR 分批合）

### 8.1 事实：作者的 4 个拆分 PR 是线性堆叠，不是独立分支

- fork PR #1 `feat/mentions-and-turn-fixes`，base `master`（当前 master == develop == `b241034`）；
- #2 `feat/room-mode-mentions-trusted`，base = #1；
- #3 `feat/channel-jail`，base = #2；
- #4 `feat/verify-cli`，base = #3，HEAD = `856db5c`（与本 PR 相同）。
- 四个分支目前都是 CLOSED，作者需重开；按顺序合完等于本 PR。

### 8.2 推荐顺序

1. **#1 消息面三项**（mentions/receipts/turn visibility）：修 §4.9-4.11（registry、asker 绑定、中文 handle）与 §5.3（缓存、重启停拍、空回合提示等）；CI 绿后合。
2. **#2 mentions-trusted**：低风险；补 §4.8/§5.4 的 DM `all` 门与文档，CI 绿后合。
3. **#4 verify**：需要作者先从 #3 栈上 rebase 到 #2/develop（verify 与 jail 代码不相交，只共享 README/i18n），修 §3.5、§4.1、§4.2 后再合；这样 jail 可以最后慢慢修。
4. **#3 channel jail**：修 §3.1-3.4、§4.3-4.7、§5.1、§5.5 后合；这是最后一块，也是唯一需要"安全返工"的一块。

如果作者不愿意重排 #4，则按栈顺序 `#1 → #2 → #3 → #4`；但 #3 未修完前不能合，等于 #4 也一起等。

### 8.3 每个 PR 的合并前门禁

- `npm run lint` / `npm run typecheck` / `npm run build` 原样命令全绿（管道不吃退出码）。
- `npx vitest run --maxWorkers=2` 全绿（避免并行超时误判）。
- CI Ubuntu + Windows 全绿（Windows 按 POSIX-only 策略 skip/修断言）。
- 本报告对应 PR 的 P0/P1 已修；对应 P2 至少登记为后续票。
- 合并前在 PR 描述中按事实改写"全绿/安全承诺"。

### 8.4 每个拆分 PR 的最小必修清单

**#1 消息面**
- §4.9 `/toggletags` 登记 + 访客快照 + README/DEVELOPMENT。
- §4.10 把 asker 绑定到本回合（不是最新 prompter）+ 双发送者测试。
- §4.11 HANDLE_RE 中文/全角/Markdown + 截断 MXID；补表驱动测试。
- §5.3 成员超时缓存、重启停拍（含 typing=false、按 rpc 过滤）、空回合提示点名、死键、代码剥离、缓存淘汰。
- 中文 README 补 empty-turn 整段；Windows 相关测试按平台门控。
- 运维拍板：`readReceipts` / `notifyEmptyTurn` 缺省开是否接受。

**#2 mentions-trusted**
- §4.8 DM `/enable all` 补 admin 门（或改文档）。
- §5.4 `/ENABLE` 大小写规范化；"新增一档只改一处"措辞改成"校验单点"。
- 补 `/toggletags` 与 DM all 的测试；setup 模式后缀非法值告警。

**#4 verify**
- §3.5 先落盘密钥再上传；失败分支显式告警。
- §4.1 `--force` 二次确认/`.bak`/专属文案。
- §4.2 `--sign=ID` / `--bootstrap=1` 结构化解析，禁止静默 no-op。
- §5.2 fetchOwnDevices 状态码、空账号 --sign、405 回退、UIA flows、tmp/fsync、Windows 0600 断言。
- README/spec 改写 `--force`、`--sign` 退出码、`--device` 组合。

**#3 jail（安全返工）**
- §3.1 `@`/`file://`/`~`/Unicode 归一化与 pi 同源。
- §3.2 bash 写位置判定（重定向 + 写命令）。
- §3.3 jail 子进程环境 allowlist（剥离 Matrix token/provider 密钥）。
- §3.4 realpath 先于 `..`；symlink+`..` 反例。
- §4.3 `mv` 重校验；§4.5 allow 收窄（只 skills/AGENTS.md）；§4.6 附件只读 allow；§4.7 XDG config/state/data 根。
- §5.1 `~user`/brace、未知工具递归、grep/find/ls、powershell→POSIX-only、jailHome 哈希、root realpath、on() fail-closed、bind 目录校验。
- §5.5 父子 guarded 根、unbind guard 门、isProjectRoom/pin/快照、setProjectGuard 短路、bridgeRoot 同源、bind 标签唯一。
- 文档写明 jail 仅 POSIX；win32 测试 skipIf；补 §3 每条 P0 的反例测试。

---

## 9. 部署与回滚手册

### 9.1 每次合并前的生产备份（生产部署机）

1. `cp -a ~/.config/pi-courier/pi-courier.json ~/.config/pi-courier/pi-courier.json.bak-$(date +%F-%H%M)`（0600 保持）。
2. 若已跑过 verify：备份 `~/.local/state/pi-courier/cross-signing.json`。
3. 备份/记录 `~/.local/state/pi-courier/` 下的 audit 日志（供迁移前后对比）。
4. 记录当前版本：`pi-courier -v`。

### 9.2 逐步上线

| 步骤 | 操作 | 观察点 |
|---|---|---|
| 合 #1 | 正常 update/重启 | `/help`/`/commands` 可用；发一条消息看"已读"；`/togglefooter` 关/开；空回合提示（可用异常模型制造一次）；默认 `readReceipts`/`notifyEmptyTurn` 均为开，若不想立刻生效，先手写 `readReceipts:false`、`notifyEmptyTurn:false` |
| 合 #2 | 重启 | 测试房：受信用户 @bot 触发；陌生人 @bot 不触发；受信用户不 @ 不触发；Element 点名牌（m.mentions）等价 @ |
| 合 #4 | 重启 | `pi-courier verify` 与 Element 安全页对照；`verify --json`；不要在生产 bot 账号上贸然 `--bootstrap`（会改 E2EE 身份） |
| 合 #3 | **先备份 config**，再重启 | 启动后 `diff` config 备份 vs 当前（别名迁移）；`/channels` 看 🔒/bound；在 scratch jail 房验证：`cat /etc/ssh/ssh_config` 应被拒、`echo x > <agent>/...` 应被拒（修复后）、附件可读（修复后）、`env` 不含 token（修复后） |

### 9.3 回滚

- 代码：对每个合并提交 `git revert -m 1 <merge-sha>`（或回退到上一个 release tag），重新 build/重启。
- **配置**：别名迁移不是代码回滚能撤销的——必须用 §9.1 的备份还原 `auth.channels`。
- verify：`--force` 之后的身份重置不可逆；只能靠备份 `cross-signing.json` 与客户端重新验证；因此上线前强制备份。
- jail：回滚代码即可移除护栏；已写入 jail 目录的 `AGENTS.md` 不会自动删除（无害，人工决定）。

---

## 10. 逐组 go / no-go

| 组 | 结论 | 理由 |
|---|---|---|
| #1 消息面 | **有条件 go** | 无 P0；需修中文 handle/截断、`/toggletags` 登记、asker 绑定、markRead 排序、重启停拍、E2EE mention 文档；默认开行为需运维确认 |
| #2 mentions-trusted | **有条件 go** | 逻辑正确、测试充分；需修 DM `all` 门/文档与大小写别名规范化；低风险 |
| #4 verify | **hold** | P0 密钥落盘顺序、P1 `--force` 重置、P1 `--sign=ID` 静默 no-op、`--sign --device` 被忽略、Windows 测试红；修完可合 |
| #3 jail | **no-go（现状）** | 4 个 P0 逃逸（@/file://、bash 写、env 泄露、symlink+..）直接击穿"护栏"承诺；另有 mv/XDG/附件/凭据等 P1；需安全返工 + 大量反例测试 |

---

## 11. 审计覆盖与原始发现量

- 7 桶 / 60 文件全部审读完成；原始 finding 共 **111 条**（B01 17、B02 22、B03 14、B04 12、B05 9、B06 13、B07 24）。
- 其中同一根因在多个桶重复出现（jail 只读目录、XDG 根、mv 绕过、单工程 bind、`/toggletags`、Windows 权限），正文已按根因归并；归并后主结论为 **P0 ×5 / P1 ×13 / P2 ×40+**。
- 审计原始 JSONL：`/tmp/pr365-review/codereview-progress/done-bucket-*.txt`（临时工作树，不提交 git）；本报告是可长期保留的汇总。
- 最严重的 P0/P1 均已由主会话用 `dist/` 产物、真实 CLI（假 homeserver）或真实 pi 复现；未复现的猜测已剔除（见附录 C）。

---

## 附录 A：证据命令（可复现）

```bash
# 1) @ / file:// 逃逸
node --input-type=module -e 'import {decideToolCall} from "./dist/jail/rules.js"; ...'

# 2) bash 写 allow/system
node --input-type=module -e '... decideToolCall("bash",{command:"echo pwn > <agent>/auth.json"},...)'

# 3) symlink + ..
ln -s /usr /tmp/pr365-sym2/jail/usr
node --input-type=module -e '... resolveCandidate("usr/../etc/hostname",...)'

# 4) 环境变量继承
grep -n EnvironmentFile deploy/pi-courier.service
grep -n "process.env" node_modules/@earendil-works/pi-coding-agent/dist/modes/rpc/rpc-client.js

# 5) verify 落盘窗口
XDG_STATE_HOME=<只读目录> node dist/cli.js verify --bootstrap --force

# 6) --sign=ID 静默
node dist/cli.js verify --sign=PICOURIERTEST01   # 只打印报告，exit 0

# 7) 别名 this 丢失
node --input-type=module -e '... MatrixRoomOps.prototype.resolveRoomId.call(undefined,"#a:s")'

# 8) 测试/门禁
npm run lint && npm run typecheck && npm run build
npx vitest run --maxWorkers=2
```

## 附录 B：审计桶覆盖

| 桶 | 文件数 | 主题 | 结果 |
|---|---|---|---|
| 01 | 9 | jail 核心 + guard 测试 + types/pi-rpc/config | 17 条（P0×4 / P1×6 / P2×7） |
| 02 | 8 | verify 四个模块 + CLI/setup | 22 条（P0×1 / P1×3 / P2×18） |
| 03 | 9 | message-router / mentions / 相关测试 | 14 条（P1×2 / P2×12） |
| 04 | 9 | auth / 模式 / channel-keys / i18n / setup | 12 条（P1×2 / P2×10） |
| 05 | 6 | transports 端口 / matrix / 测试夹具 | 9 条（P1×1 / P2×8） |
| 06 | 8 | project-manager / pmctl / 持久化 / channel-jail spec | 13 条（P1×3 / P2×10） |
| 07 | 11 | 8 份 spec + README ×2 + DEVELOPMENT | 24 条（P1×8 / P2×16） |

## 附录 C：确认没问题的关键点（disproven 摘录）

- 未 guard 房间 spawn 参数与改动前一致（`--continue --session-dir ...`，无 jail env）。
- `-e` / `--no-approve` 是 pi 合法 flag；guard 以包内绝对路径加载；`{block:true,reason}` 与 pi 事件结果形状一致。
- `$HOME`/`${HOME}`/`~/` 展开到 jail home 而非真实 home。
- `pathsInCommand` 能抓 `-C ../x`、`--file=/abs`、引号内绝对路径、重定向目标、`$(...)` 内绝对路径。
- `under()` 不会把 `/tmp/jail-evil` 误判为 `/tmp/jail` 子目录。
- `PATH_KEYS` 键名与 pi 内置工具 schema 一致（read/write/edit/grep/find/ls 都是 `path`）。
- jailPathProblem 对 `/`、`$HOME`、`~/.ssh`、`~/.pi`、包含桥 workdir 的根都会拒绝。
- 一目录一 guarded 房间语义与测试一致；guarded 房间单工程模式也拿独立进程。
- Ed25519 PKCS8/SPKI 前缀、cross-signing `ed25519:公钥本身` 命名、签名剔 `signatures/unsigned`、密码不进 argv/日志/返回值。
- keys/query 顶层身份键与混入 device_keys 的旧形状都能读；devices 未被误分类。
- 无 opts 时 `sendMessage` 与旧版逐字节一致；`m.mentions` 只在名单非空时条件展开。
- 端口签名与 SDK 0.8.0 一致（`sendReadReceipt`/`resolveRoom`/`getJoinedRoomMembers`）。
- `sendReply` opts 无丢失/重复；asker+handles 去重正确。
- i18n zh/en 键集 807=807，占位符 0 差异。
- PR 无文件删除、无依赖/脚本/部署/CI 改动。
