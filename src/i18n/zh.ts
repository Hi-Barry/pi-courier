/**
 * 中文文案表(基准表)。
 *
 * 红线(spec issue #83):
 *  • 0.2.x 的历史中文文案逐字入表,tests/ 下的中文断言以它为锚。两处
 *    有意例外:配对码提示在 0.2.x 是英文孤例,现随 locale 走(中文用户
 *    首次见到中文提示);setup 向导标题固定双语(语言尚未确定);
 *  • MessageKey 由本表定义,en.ts 以 Record<MessageKey, string> 对齐,
 *    两表缺 key/多 key 都是编译错误;
 *  • 插值占位符 {name},由 t() 替换;文案里不要出现字面 { }(现网无此文案)。
 */
const zh = {
  // ── common ────────────────────────────────────────────────────────────
  "common.cancel": "取消",
  "common.on": "开",
  "common.off": "关",
  "common.enabled": "开启",
  "common.disabled": "关闭",
  "common.yes": "是",
  "common.no": "否",
  "common.truncated": "…(已截断)",
  "common.noOutput": "(无输出)",
  "common.exitCode": "退出码: {code}",
  "common.unknown": "未知",
  "common.listSep": "、",

  // ── cmd(/命令回复,command-map.ts)───────────────────────────────────
  "cmd.new.ok": "✅ 已开始新会话",
  "cmd.new.cancelled": "⚠️ 新会话被扩展取消",
  "cmd.recap.generating": "⏳ 正在生成交接卡…",
  "cmd.recap.busy": "⏳ 当前有任务在跑,先等它完成或 /stop,再要交接卡。",
  "cmd.recap.empty": "🤷 这个会话还没聊出什么可总结的(至少两轮对话后再试)。",
  "recap.prompt": "请用不超过 5 个要点总结本次会话:我们的目标、已完成的结果、未尽事项。总共不超过 200 字,直接给要点,不要客套。",
  "recap.card.plain": "📋 交接卡 · {title}",
  "recap.card.titled": "📋 {project} 交接卡 · {title}",
  "recap.card.context": "📜 上下文占用:{context}",
  "recap.cc.prefix": "📋 {project} 交接卡(项目干活日志)",
  // ── 桥管理命令回复(admin-commands.ts,此前为硬编码英文的 i18n 缺口)──
"auth.enable.allAdminOnly": "❌ all 模式仅管理员可用(受信用户可设 trusted-only、mentions 或 mentions-trusted)",
  "cmd.enable.usage": "用法: /enable <chatId> <all|mentions|mentions-trusted|trusted-only>",
  "cmd.enable.ok": "✅ 频道 {chatId} 已启用(mode: {mode})",
  "cmd.enable.notify": "频道 {chatId} 已启用({mode})",
  "cmd.disable.usage": "用法: /disable <chatId>",
  "cmd.disable.ok": "❌ 频道 {chatId} 已停用",
  "cmd.disable.notify": "频道 {chatId} 已停用",
  "cmd.channels.empty": "暂未配置任何频道",
  "cmd.trusted.list": "信任用户({count}):\n{users}",
  "cmd.trusted.none": "无",
  "cmd.toggletools.ok": "🔧 全局工具调用已{state}",
  "cmd.toggletools.hidden": "隐藏",
  "cmd.toggletools.shown": "显示",
"cmd.togglefooter.ok": "📝 回复末尾状态脚注已{state}",
  "cmd.togglefooter.hidden": "隐藏",
  "cmd.togglefooter.shown": "显示",
  "cmd.togglemention.ok": "📣 终答开头点名提问者:{state}",
  "cmd.togglemention.on": "已开启",
  "cmd.togglemention.off": "已关闭",
  "cmd.toggletags.ok": "🏷 点名终答中提到的人:{state}",
  "cmd.toggletags.on": "已开启",
  "cmd.toggletags.off": "已关闭",
  "cmd.togglereads.ok": "👁 已读回执:{state}",
  "cmd.togglereads.on": "已开启(对方能看到自己那条已被读)",
  "cmd.togglereads.off": "已关闭(桥不再标记任何已读)",
  "cmd.toggletools.usage": "用法: /toggletools [on|off|status](不带参数为切换)",
  "cmd.toggletools.status": "🔧 全局工具流: {state}({reason});分组: {grouping}",
  "cmd.toggletools.reason.default": "默认显示",
  "cmd.toggletools.reason.globalHide": "全局隐藏开关",
  "cmd.toggletools.grouping.card": "时间线卡",
  "cmd.toggletools.grouping.stream": "逐条消息",
  "cmd.toggletools.grouping.configOff": "配置关闭",
  "cmd.toggletools.grouping.noSeam": "编辑缝缺失",
  "cmd.revoke.usage": "用法: /revoke <userId> 或 /revoke <transport:userId>",
  "cmd.revoke.ok": "🔓 已撤销 {userId} 的信任",
  "cmd.revoke.notify": "已撤销:{userId}",
  "cmd.revoke.notFound": "❌ {userId} 不在信任用户名单中",
  "cmd.generic.error": "❌ 命令执行失败: {message}",
  "cmd.bash.error": "❌ bash 执行失败: {message}",
  "cmd.bash.notWritten": "(结果未写入上下文)",
  "cmd.bash.excludedNote": "(结果不写入上下文)",
  "cmd.bash.aborted": "⏹ 已中止: {command}{suffix}",
  "cmd.bash.timeout": "⏹ bash 执行超时(等了 {minutes} 分钟): {command}\n要跑更久的命令,在配置里调大 bashTimeoutMinutes 后重启。",
  "cmd.bash.winPathHint": "💡 Windows 路径里的反斜杠在 bash 中会被当作转义符。请改用 POSIX 写法(如 /d/share/Projects),或给整条路径加引号(如 'd:\\share\\Projects')。",
  "cmd.queue.warning": "⚠️ 队列中仍有 {count} 条消息将在下一轮生效:\n{lines}",
  "cmd.rpc.defaultName": "默认",
  "cmd.reloadAll.restarted": "✅ 已重启 {count} 个空闲进程: {names}",
  "cmd.reloadAll.none": "💤 没有需要重启的空闲进程",
  "cmd.reloadAll.skippedBusy": "⚠️ 跳过 {count} 个忙碌进程: {names}(完成后执行 /reload all)",
  "cmd.reloadAll.unreachable": "⏭️ 未启动/不可达(下次启动自动读取新配置): {names}",
  "cmd.queue.localEmptyUpstreamHas": "📋 本地队列为空,但上游报告仍有 {count} 条待处理消息(以实际执行为准)。",
  "cmd.queue.empty": "📋 队列为空:没有排队中的 steering / followUp 消息。",
  "cmd.queue.header": "📋 当前消息队列:",
  "cmd.queue.steering": "steering({count} 条,注入当前运行):",
  "cmd.queue.followUp": "followUp({count} 条,后续轮次执行):",
  "cmd.queue.mismatch": "ℹ️ 上游报告待处理 {upstream} 条(本地镜像 {mirror} 条),以实际执行为准。",
  "cmd.sessions.emptyDir": "会话目录为空",
  "cmd.sessions.noDir": "找不到会话目录",
  "cmd.sessions.empty": "📭 {reason}: {dir}",
  "cmd.sessions.list": "📚 会话(最近修改优先):\n{lines}\n\n用 /switch <序号> 切换。",
  "cmd.compact.generating": "⏳ 上下文压缩中,大会话可能要几分钟…",
  "cmd.compact.ok": "✅ 已压缩",
  "cmd.compact.tokens": "  tokens: {before} → 压缩后(见摘要)",
  "cmd.compact.summary": "\n摘要: {summary}",
  "cmd.compact.okSimple": "✅ 已压缩",
  "cmd.compact.alreadyCompacted": "ℹ️ 会话刚压缩过,无需重复",
  "cmd.compact.interrupted": "⏹ 压缩未完成(已被打断、进程重启或等待超时),请重试 /compact",
  "cmd.stop.ok": "🛑 已停止所有任务,等待下一步指示。",
  "cmd.remind.unavailable": "❌ 提醒功能未装配(状态目录不可用)。",
  "cmd.remind.usage": "用法: /remind <时间> <内容> — 时间支持 30m / 2h / 1d、HH:MM(已过顺延明天)、ISO(如 2026-10-09T09:00)。例:/remind 30m 泡茶",
  "cmd.remind.invalidTime": "❌ 认不出时间「{input}」。支持:30m / 2h / 1d、HH:MM、ISO(如 2026-10-09T09:00)。",
  "cmd.remind.ok": "⏰ 已定提醒:{when} — {text}",
  "cmd.remind.list.empty": "💤 本房间没有活跃提醒。用 /remind <时间> <内容> 定一个。",
  "cmd.remind.list.header": "⏰ 本房间的提醒:\n{lines}",
  "cmd.remind.list.item": "{n}. {when} — {text}({user})",
  "cmd.remind.rm.usage": "用法: /remind rm <序号>(序号见 /remind list)",
  "cmd.remind.rm.ok": "✅ 已取消提醒:{text}",
  "cmd.remind.rm.notFound": "❌ 没有这个序号,先 /remind list 看一眼。",
  "cmd.remind.limit": "⚠️ 本房间活跃提醒已达上限({max} 条),先 /remind rm 清理再定。",
  "remind.due": "⏰ 提醒 @{user}:{text}",
  "remind.late": "(迟到 {minutes} 分钟)",
  "remind.dropped": "⚠️ 另有 {count} 条过期提醒已静默丢弃。",
  // ── 定时任务(spec #401:cron 调度器)───────────────────────────────
  "schedule.fired": "⏰ 定时任务 {id} · {name} · {rule} · 第 {run}{of} 次",
  "schedule.overlap": "⏰ {id} · {name}:上一次运行还没结束 —— 本次触发已跳过(不叠加)",
  "schedule.skippedOffline": "⚠️ {name}:桥停机期间跳过了 {count} 次触发(不补跑),下次 {next}",
  "schedule.finished": "✅ 定时任务 {id} · {name}:已跑完 {runs} 次,不再触发",
  "schedule.failed": "⚠️ 定时任务 {id} · {name} 没能开始:{error}",
  "schedule.lastError.notInjected": "该房间的管道拒绝了这次触发:任务创建者在该房间未受信任",
  "schedule.lastError.wedged": "发给 pi 之后再没回来 —— 这次触发已作废(未记运行),照常等下一次",
  "schedule.lastError.sendFailed": "发给 pi 失败(阶段 {stage}):房间收到的是失败回执,agent 从未拿到这条命令",
  "schedule.lastError.stageRefused": "管道阶段 {stage} 在 agent 看到之前就接走了这次触发 —— 什么都没跑",
  "schedule.lastError.commandRefused": "命令在执行前就被拒绝(阶段 {stage}):房间收到的是拒绝/用法回执,什么都没跑",
  "schedule.tool.added": "✅ 已定定时任务 {id} · {name} · {rule} · 次数 {times} · 下次 {next}",
  "schedule.tool.unlimited": "不限",
  "schedule.tool.limit": "❌ 本房间的定时任务已达上限({max} 条),先删一条再定。",
  "schedule.tool.rejected": "❌ {error}",
  "schedule.tool.needCommand": "❌ 新增任务必须带 command(到点注入本房间会话的那段提示词)。",
  "schedule.tool.needTarget": "❌ 请给出任务 id,或本房间列表里的序号。",
  "schedule.tool.notFound": "❌ 本房间没有这个定时任务。",
  "schedule.tool.listEmpty": "🤷 本房间没有定时任务。",
  "schedule.tool.removed": "🗑 已删除定时任务 {id} · {name}",
  "schedule.tool.enabled": "▶️ 已启用定时任务 {id} · {name}",
  "schedule.tool.disabled": "⏸ 已停用定时任务 {id} · {name}",
  "schedule.tool.silent": "🔕 已切换 {id} · {name} 的静默模式",
    "schedule.tool.running": "▶️ 已立即运行 {id} · {name}(原定时间不变)",
    "schedule.tool.runDeclined": "{id} · {name} 没有开始:上一次运行还没结束,或本房间拒绝了它",
  "schedule.tool.noRoom": "❌ 当前会话没有绑定到调度器认识的房间(实例 {instance}) —— 请在聊天房间里提这个请求。",
  "schedule.tool.noRequester": "❌ 调度器无法确定这条任务记在谁名下 —— 请在要执行它的房间里提。",
  "schedule.tool.guestBlocked": "❌ 定时任务需要信任用户权限 —— 周期运行就是安排好的主动发送。",
  "schedule.tool.channelDenied": "❌ 只有管理房可以替别的房间定任务。",
  "schedule.tool.done": "已结束",
  "schedule.tool.active": "活跃",
  "schedule.tool.paused": "已停用",
  "schedule.tool.silentTag": "静默",
  "schedule.tool.next": "下次",
  "schedule.tool.last": "上次",
  "schedule.tool.lastError": "上次错误",
  "schedule.tool.rule": "规则",
  "schedule.tool.command": "命令",
  "schedule.tool.runs": "已跑",
  "schedule.tool.state": "状态",
  "cmd.schedule.unavailable": "❌ 定时任务未装配(状态目录不可用)。",
  "cmd.schedule.usage":
    "用法: /schedule list | show <id> | rm <序号> | on|off <序号> | silent <序号> | run <序号>\n" +
    "建任务直接跟 pi 说(例:「每个工作日 9 点汇总一次 CI」)。",
  "cmd.schedule.list.header": "⏰ 本房间的定时任务:\n{lines}",
  "cmd.schedule.list.empty": "💤 本房间没有定时任务。直接跟我说想要什么规律就对了。",
  "cmd.schedule.list.item":
    "{n}. {id} {name} — {rule} · {state} · 已跑 {runs}{of}{next}{quiet}",
  "cmd.schedule.notFound": "❌ 没有这个序号/id,先 /schedule list 看一眼。",
  "cmd.schedule.purged": "🗑 已删除 {count} 个定时任务。",
  "cmd.schedule.silentOk": "🔕 {id} · {name}:{value}",
  "cmd.schedule.silentOn": "已静默(触发时不再发提示行,结果照发)",
  "cmd.schedule.silentOff": "已取消静默",
  "cmd.schedule.enabledOk": "▶️ 已启用 {id} · {name}",
  "cmd.schedule.disabledOk": "⏸ 已停用 {id} · {name}",
  "cmd.schedule.runOk": "▶️ 已立即运行 {id} · {name}(原定时间不变)",
  "cmd.schedule.runDeclined": "⚠️ {id} · {name} 没有开始:调度时钟拒绝了这次触发(未记运行)",
  "cmd.schedule.runOverlap": "⏳ {id} · {name} 已经在运行中 —— 上一次运行还没结束(未记运行)",
  "cmd.schedule.runFiring": "⏳ {id} · {name} 没有开始 —— 它自己那次触发还在注入中(重入护栏,未记运行)",
  "cmd.schedule.stateChanged": "✅ {id} · {name}:已切换状态",
  "cmd.stop.cleared": "🛑 已停止,并清掉 {count} 条排队消息:\n{lines}",
  "cmd.interrupt.cleared": "🧹 已清掉 {count} 条排队消息(不再执行):\n{lines}",
  "cmd.queue.clearUnsupported": "⚠️ 上游 pi 版本过旧(<0.84.4),不支持清队,队列保留:",
  "queue.lost.notice": "⚠️ 子进程重启,队列中 {count} 条消息未执行:\n{lines}",
  "queue.lost.service.notice": "⚠️ 服务重启,队列中 {count} 条消息未执行:\n{lines}",
  "inbox.confirm.prompt": "📬 离线期间收到 {count} 条消息(重启前的积压):\n{lines}\n回复「执行」按序处理;回复「忽略」丢弃({minutes} 分钟内有效,超时视为忽略)。\n也可点击下方表情:✅ 执行 / ❌ 忽略。",
  "inbox.auto.notice": "📬 离线积压 {count} 条,按序执行中:\n{lines}",
  "inbox.entry.line": "- @{user}:{preview}",
  "inbox.more": "…另有 {count} 条(已计入总数,不逐条展示)",
  "inbox.ignored": "🗑️ 已忽略 {count} 条离线积压消息。",
  "cmd.queue.enqueued": "📥 已排队:不打断当前任务,将在空闲后自动执行。",
  "cmd.interrupt.usage": "用法: /interrupt <新指令> — 打断当前任务并立即下发新指令。",
  "cmd.interrupt.idle": "▶️ 当前没有运行中的任务,已直接下发新指令。",
  "cmd.interrupt.done": "🛑 已打断,新指令已发出。",
  "cmd.last.none": "💤 没有可复述的回复(本会话还没有 assistant 输出)。",
  "cmd.cyclemodel.none": "❌ 没有可轮换的模型(启动未限定模型列表?)。用 /model <provider/id> 直接指定。",
  "cmd.cyclemodel.ok": "✅ 已切换模型: {model}(思考: {thinking})",
  "cmd.cyclethinking.none": "❌ 没有可轮换的思考级别。",
  "cmd.cyclethinking.ok": "✅ 思考级别已轮换为: {level}",
  "cmd.autocompact.usage":
    "当前自动压缩: {state}\n用法: /autocompact on|off(实例级生效:写入 pi 全局设置,一个项目房间切换影响全部项目)",
  "cmd.autocompact.ok": "✅ 自动压缩已{state}(实例级生效)。",
  "cmd.autoretry.usage":
    "用法: /autoretry on|off\n(上游未暴露当前状态查询;实例级生效:写入 pi 全局设置,一个项目房间切换影响全部项目)",
  "cmd.autoretry.ok": "✅ 自动重试已{state}(实例级生效)。",
  "cmd.switch.streaming": "⚠️ 当前任务流式进行中,请先 /stop 再切换会话。",
  "cmd.switch.usage": "用法: /switch <序号> — 切换到 /sessions 列表中的会话。",
  "cmd.switch.outOfRange": "❌ 序号超出范围: {index}(用 /sessions 查看当前列表)。",
  "cmd.switch.cancelled": "⚠️ 切换会话被扩展取消",
  "cmd.switch.ok": "✅ 已切换会话: {file}",
  "cmd.attach.ok":
    "🔗 已开启会话镜像(本房间 ↔ TUI 双端同步)。\n" +
    "终端里跑这条命令附加同一会话:\n" +
    "`{command}`\n\n" +
    "• TUI 里收发的消息会实时转发到本房间;\n" +
    "• TUI 用完后回本房间发消息,上下文自动接上(空闲时自动接力);\n" +
    "• 会话目录: {dir}\n" +
    "• 结束镜像用 /detach。",
  "cmd.attach.noSession": "💤 当前还没有会话文件(先发一条消息开启会话),稍后再 /attach。",
  "cmd.attach.unavailable": "❌ 会话镜像在当前部署不可用。",
  "cmd.detach.ok": "✅ 已关闭会话镜像。TUI 的消息不再转发到本房间。",
  "cmd.detach.notActive": "💤 当前没有开启的会话镜像。",
  "cmd.reload.allUnavailable": "❌ /reload all 不可用(当前部署未启用多进程枚举)。",
  "cmd.reload.allInProgress": "🔄 正在逐个重启全部 pi 进程(空闲才重启,忙碌跳过)…",
  "cmd.reload.inProgress": "🔄 正在重启 pi 进程(扩展/技能/配置将重新加载)…",
  "cmd.reload.ok": "✅ pi 已重启,模型: {model}",
  "cmd.reload.failed": "❌ 重启失败: {message}",
  "cmd.model.none": "没有可用模型(未配置 provider?)",
  "cmd.model.currentMarker": " ← 当前",
  "cmd.model.list": "可用模型:\n{list}\n\n用法: /model <provider/model-id>",
  "cmd.model.notFound": "❌ 找不到模型 \"{id}\"。用 /models 查看可用列表。",
  "cmd.model.ok": "✅ 已切换模型: {model}",
  "cmd.thinking.usage": "当前思考级别: {level}\n可用级别: off, minimal, low, medium, high, xhigh, max\n用法: /thinking <level>",
  "cmd.thinking.ok": "✅ 思考级别已设为: {level}",
  "cmd.session.sessionId": "📊 会话: {id}",
  "cmd.session.messages": "消息数: {count}",
  "cmd.session.tokens": "tokens: {count}",
  "cmd.session.cost": "费用: {cost}",
  "cmd.status.ok": "⚙️ 模型: {model}\n流式中: {streaming}",
  "cmd.name.usage": "用法: /name <会话名>",
  "cmd.name.ok": "✅ 会话已命名: {name}",
  "cmd.export.ok": "✅ 已导出: {path}",
  "cmd.bash.usage": "用法: /bash <shell 命令> — 在 pi 的工作目录执行并写入上下文",
  "cmd.bashstop.none": "💤 没有在跑的 bash 命令。",
  "cmd.bashstop.running": "(已跑 {elapsed})",
  "cmd.bashstop.ok": "⏹ 已请求中止 {count} 条在跑命令:\n{lines}\n各命令已捕获的输出随后回帖。",
  "cmd.skills.header": "📚 已安装技能:\n{lines}",
  "cmd.skills.group": "{label}:\n{lines}",
  "cmd.skills.group.user": "用户级",
  "cmd.skills.group.project": "项目级",
  "cmd.skills.group.other": "其他",
  "cmd.skills.empty":
    "💤 还没有已安装的技能。把技能放进这些目录即可:\n" +
    "• 用户级:~/.agents/skills/ 或 ~/.pi/agent/skills/\n" +
    "• 项目级:<工作目录>/.agents/skills/ 或 <工作目录>/.pi/skills/",
  // ── /mcp 指令族(spec #246:MCP 服务器管理,command-map.ts)──────────
  // 回执安全纪律:--env/--header 的值不进任何回执(命令层脱敏),这里的
  // 文案只收服务器名与预格式化的诊断串。
  "cmd.mcp.unavailable":
    "❌ MCP 管理不可用({detail})。\n本机的 pi 可能未安装或版本过旧:mcp 子命令需 pi ≥ 1.0。",
  "cmd.mcp.unwired": "❌ MCP 管理在当前部署未启用。",
  "cmd.mcp.forbidden": "❌ /mcp 仅管理员可用(多工程模式下仅管理房间可用)。",
  "cmd.mcp.usage":
    "用法:\n" +
    "• /mcp — 查看 MCP 服务器状态\n" +
    "• /mcp add <名> (--url <地址> | -- <命令> [参数...])\n" +
    "• /mcp remove <名>\n" +
    "• /mcp login <名> [--timeout 秒]\n" +
    "• /mcp logout <名>\n" +
    "• /mcp help — 详解",
  "cmd.mcp.help":
    "**MCP 服务器管理**(经 pi mcp 子命令执行):\n" +
    "\n" +
    "• `/mcp` 或 `/mcp list` — 服务器状态卡(连接/工具/作用域;待登录的会附登录指引)\n" +
    "• `/mcp add <名> --url <地址>` — 添加远程服务器\n" +
    "• `/mcp add <名> -- <命令> [参数...]` — 添加本地服务器(`--` 之后原样透传)\n" +
    "  可选:`--env K=V`、`--header K=V`(可多次)、`--cwd <目录>`、`--description <说明>`、`--exposure <模式>`\n" +
    "  ⚠️ `--env`/`--header` 的值不会回显到聊天,也不会进审计日志\n" +
    "• `/mcp remove <名>` — 移除服务器\n" +
    "• `/mcp login <名> [--timeout 秒]` — 授权登录(默认 300s,上限 600s;授权链接发到本房间)\n" +
    "• `/mcp logout <名>` — 登出服务器\n" +
    "\n" +
    "生效语义:**登录即刻生效**(运行中的会话下一回合自动用上,无需 /reload);\n" +
    "**增删需 /reload 生效**(多项目用 /reload all)。",
  "cmd.mcp.list.checking": "⏳ 正在检查 MCP 服务器状态…",
  "cmd.mcp.list.failed": "❌ 获取 MCP 服务器状态失败: {message}",
  "cmd.mcp.add.usage":
    "用法: /mcp add <名> (--url <地址> | -- <命令> [参数...])\n" +
    "例:/mcp add docs --url https://mcp.example.com/mcp\n" +
    "    /mcp add fs -- npx -y @modelcontextprotocol/server-filesystem /tmp\n" +
    "可选: --env K=V、--header K=V(均可多次)、--cwd <目录>、--description <说明>、--exposure <模式>",
  "cmd.mcp.add.localUnsupported": "❌ 暂不支持 --local 作用域限定:请去掉该选项后重试。",
  "cmd.mcp.add.ok":
    "✅ 已添加 MCP 服务器「{name}」。\n发 /reload 生效(多项目用 /reload all);状态可用 /mcp list 查看。",
  "cmd.mcp.add.failed": "❌ 添加 MCP 服务器失败: {message}",
  "cmd.mcp.remove.usage": "用法: /mcp remove <名>(用 /mcp list 查看名字)",
  "cmd.mcp.remove.ok": "✅ 已移除 MCP 服务器「{name}」。\n发 /reload 生效(多项目用 /reload all)。",
  "cmd.mcp.remove.failed": "❌ 移除 MCP 服务器失败: {message}",
  "cmd.mcp.login.usage": "用法: /mcp login <名> [--timeout 秒](缺省 300s,上限 600s)",
  "cmd.mcp.login.started": "🔑 正在为 MCP 服务器「{server}」发起登录…授权链接随后发到本房间。",
  "cmd.mcp.login.busy": "⚠️ 已有登录进行中:「{server}」。等它完成或超时后再发起下一次。",
  "cmd.mcp.login.authUrl":
    "🌐 请在浏览器打开以下链接,完成 MCP 服务器「{server}」的授权:\n" +
    "{url}\n\n" +
    "⚠️ 回跳地址可能指向 127.0.0.1:若 pi 跑在远程机器(SSH 场景),请先做端口转发(如 `ssh -L <端口>:127.0.0.1:<端口> <主机>`)再打开链接。\n" +
    "授权完成后自动收到回执;登录即刻生效,无需 /reload。",
  "cmd.mcp.login.done": "✅ MCP 服务器「{server}」登录成功。即刻生效:运行中的会话下一回合自动用上,无需 /reload。",
  "cmd.mcp.login.already": "ℹ️ MCP 服务器「{server}」本已登录,无需重复操作。",
  "cmd.mcp.login.failed": "❌ MCP 服务器「{server}」登录失败{codeSuffix}: {message}",
  "cmd.mcp.login.failedCode": "(退出码 {code})",
  "cmd.mcp.login.expired": "⌛ MCP 服务器「{server}」登录超时({timeoutSec}s)。网络可达后重发 /mcp login {server} 重试。",
  "cmd.mcp.logout.usage": "用法: /mcp logout <名>(用 /mcp list 查看名字)",
  "cmd.mcp.logout.ok": "✅ 已登出 MCP 服务器「{server}」。需重新授权时再发 /mcp login {server}。",
  "cmd.mcp.logout.failed": "❌ 登出 MCP 服务器失败: {message}",
  // 分词器错误(经 add/remove/logout 的用法回执进聊天)。
  "cmd.mcp.tokenize.unclosedSingle": "有 单引号没有闭合",
  "cmd.mcp.tokenize.unclosedDouble": "有 双引号没有闭合",
  "cmd.mcp.tokenize.danglingBackslash": "反斜杠后面没有字符",
  // 状态卡(/mcp list → formatMcpStatusCard):全部经 t() 双表,zh 为键集基准。
  "cmd.mcp.card.empty":
    "尚未配置任何 MCP 服务器。\n" +
    "添加远程服务器:/mcp add <名> --url <地址>\n" +
    "添加本地服务器:/mcp add <名> -- <命令> [参数...]\n" +
    "添加后发 /reload 生效(多项目 /reload all)。",
  "cmd.mcp.card.header": "MCP 服务器({count}):",
  "cmd.mcp.card.server": "• {name} — {state} | {exposure} | {scope}",
  "cmd.mcp.card.transport": "  传输:{transport}",
  "cmd.mcp.card.needsAuth": "  需要登录:发 /mcp login {server} 获取授权链接",
  "cmd.mcp.card.tools": "  工具({count}):{tools}{more}",
  "cmd.mcp.card.toolsMore": " …等 {count} 个",
  "cmd.mcp.card.resources": "  资源:{count} 个,URI 模板:{templates} 个",
  "cmd.mcp.card.serverError": "  ⚠ {error}",
  "cmd.mcp.card.errorsHeader": "配置错误:",
  "cmd.mcp.card.errorLine": "• {message}",
  "cmd.mcp.card.note": "注:{note}",
  // pi list --json 状态词的本地化;未知 state 由代码原样透传,不进表。
  "cmd.mcp.state.connected": "已连接",
  "cmd.mcp.state.needsAuth": "待登录",
  "cmd.mcp.state.disabled": "已禁用",
  "cmd.mcp.state.connecting": "连接中",
  "cmd.mcp.state.unknown": "未知",
  // 执行缝诊断前缀(mcp-cli / mcp-login-flow 拼进回执 {message}/{detail})。
  "cmd.mcp.detail.spawnFailed": "无法启动 pi CLI:{message}",
  "cmd.mcp.detail.unknownSubcommand": "pi 不认识这条 mcp 子命令:{detail}",
  "cmd.mcp.detail.cliLocate": "无法定位 pi CLI:{message}",
  "cmd.mcp.login.seamError": "登录执行缝抛错:{message}",
  "cmd.mcp.login.noSuccessMark": "pi 退出但未输出登录成功标记",
  "cmd.mcp.login.exitCode": "pi mcp login 退出码 {code}",
  // 短命令无 stderr 尾部时的兜底诊断串:同样走双表,避免 en 部署下回执
  // 中英混杂(评审收尾:原先散落在 mcp-cli 里的硬编码中文)。
  "cmd.mcp.detail.timeout": "{label} 超时({seconds}s)已终止",
  "cmd.mcp.detail.listUnparsable": "pi mcp list 未返回可解析的 JSON",
  "cmd.mcp.detail.listUnparsableDetail": "pi mcp list 未返回可解析的 JSON:{detail}",
  "cmd.mcp.detail.exitCode": "pi mcp {sub} 退出码 {code}",
  "cmd.mcp.detail.exitCodeUnknown": "pi mcp {sub} 退出码未知",
  // 突变命令 exit 0 但输出无确认形状(旧版 pi 把命令当 prompt 喂模型)的降级提示。
  "cmd.mcp.add.unverified":
    "⚠️ pi 的输出未含预期的添加确认信息:旧版 pi(<1.0)可能把这条命令当成了普通提示词而没有执行。请发 /mcp list 核实;若 pi 过旧请先升级到 ≥ 1.0。",
  "cmd.mcp.remove.unverified":
    "⚠️ pi 的输出未含预期的移除确认信息:旧版 pi(<1.0)可能把这条命令当成了普通提示词而没有执行。请发 /mcp list 核实;若 pi 过旧请先升级到 ≥ 1.0。",
  "cmd.mcp.logout.unverified":
    "⚠️ pi 的输出未含预期的登出确认信息:旧版 pi(<1.0)可能把这条命令当成了普通提示词而没有执行。可重发 /mcp login {server}:提示「本已登录」即凭证仍在;若 pi 过旧请先升级到 ≥ 1.0。",
  "cmd.help.group.pi":
    "**Pi 原生命令**(pi TUI 同款,经 RPC 执行):\n" +
    "\n" +
    "【会话与上下文】\n" +
    "• `/new` — 新会话(别名 `/clear`)\n" +
    "• `/compact [说明]` — 压缩上下文\n" +
    "• `/name <名字>` — 会话命名\n" +
    "• `/session` — 会话统计与费用\n" +
    "• `/export [路径]` — 导出会话 HTML\n" +
    "\n" +
    "【模型与思考】\n" +
    "• `/model` / `/model <provider/id>` — 查看/切换模型\n" +
    "• `/thinking [level]` — 查看/设置思考级别\n" +
    "\n" +
    "【生命周期】\n" +
    "• `/reload` — 重启 pi 进程(装插件/改配置后使用);`/reload all` — 重启本实例全部进程(空闲才重启,忙碌跳过)",
  "cmd.help.group.bridge":
    "**桥增强命令**(pi TUI 没有,本项目实现):\n" +
    "(Element Web 会在输入框拦截 `/help` —— 收不到时请改打 `/commands`。)\n" +
    "\n" +
    "【会话导航与回顾】\n" +
    "• `/sessions` — 列出最近会话(按修改时间)\n" +
    "• `/switch <序号>` — 切换到 /sessions 列出的会话(流式中需先 /stop)\n" +
    "• `/last` — 复述 agent 最近一次回复\n" +
    "• `/recap` — 生成本会话交接卡(给接续会话看的摘要)\n" +
    "\n" +
    "【技能】\n" +
    "• `/skills` — 列出已装技能(按用户级/项目级分组,每行即调用形态)\n" +
    "\n" +
    "【模型与思考(增强)】\n" +
    "• `/models` — 列出可用模型\n" +
    "• `/cyclemodel` / `/cyclethinking` — 轮换到下一个模型 / 思考级别\n" +
    "• `/autocompact on|off` — 自动压缩开关(实例级生效:写入 pi 全局设置,一个项目房间切换影响全部项目)\n" +
    "• `/autoretry on|off` — 自动重试开关(实例级生效,同上)\n" +
    "\n" +
    "【运行控制】\n" +
    "• `/status` — 当前模型与状态\n" +
    "• `/stop` — 立即停止所有任务(≈ TUI 的 Esc;别名 `/abort`)\n" +
    "• `/interrupt <新指令>` — 打断当前任务并立即下发新指令(一条消息完成)\n" +
    "• `/queue [文本]` — 无参:查看队列;带文本:排队不打断当前任务(≈ Alt+Enter)\n" +
    "• `/update [check|force|cancel]` — 任务不中断的桥自更新(check 查新版 / force 跳过忙等 / cancel 取消等待;仅管理房)\n" +
    "\n" +
    "【Shell 执行】\n" +
    "• `/bash <命令>` — 执行 shell 命令(写入上下文)\n" +
    "• `! <命令>` — 快捷执行 shell 命令(≈ TUI 的 `!`,结果写入上下文;感叹号后需空格)\n" +
    "• `!! <命令>` — 同上,但结果不写入上下文(≈ TUI 的 `!!`)\n" +
    "• `/bashstop` — 列出并中止在跑的 bash 命令(`!`/`!!`/`/bash` 通用)\n" +
    "\n" +
    "【定时提醒】\n" +
    "• `/remind <时间> <内容>` — 定时提醒(先落盘再跑,重启不丢;例:/remind 30m 泡茶)\n" +
    "• `/remind list` / `/remind rm <序号>` — 查看 / 取消本房间的提醒\n" +
    "• `/schedule list` — 查看本房间的定时任务(到点往本房间会话里注入一段提示词);建任务直接跟 pi 说\n" +
    "\n" +
    "【MCP 服务器】\n" +
    "• `/mcp` — 查看 MCP 服务器状态(连接/工具/作用域)\n" +
    "• `/mcp add <名> (--url <地址> | -- <命令> [参数...])` — 添加服务器(--env/--header 的值不回显)\n" +
    "• `/mcp remove <名>` — 移除服务器(增删后发 /reload 生效,多项目 /reload all)\n" +
    "• `/mcp login <名> [--timeout 秒]` — 授权登录(链接发到本房间;登录即刻生效,无需 /reload)\n" +
    "• `/mcp logout <名>` — 登出服务器\n" +
    "• `/mcp help` — MCP 命令详解\n" +
    "\n" +
    "【会话镜像】\n" +
    "• `/attach` — 开启 TUI ↔ Matrix 会话镜像(回复附加命令,终端跑它即可双端同步)\n" +
    "• `/detach` — 关闭会话镜像",
  "cmd.help.passthrough": "**透传**: `/skill:名称`、提示词模板、扩展命令会直接执行;普通文本发给模型。可用 /skills 查看技能列表。",

  // ── cmd.update(/update 热更新命令族,spec:hot-update-command)─────────
  "cmd.update.unavailable": "ℹ️ /update 未装配(当前部署不支持)。",
  "cmd.update.notManagementRoom": "❌ /update 仅可在管理房使用。",
  "cmd.update.rootDenied": "❌ 桥正以 root 运行,/update 拒绝执行(npm 脚本提权风险)。请改用停机更新:pi-courier update。",
  "cmd.update.rejectedArgs": "❌ /update 不接受版本号、URL 或路径等参数(唯一来源:npm 的 latest 标签)。可用:/update、/update check、/update force、/update cancel。",
  "cmd.update.check.upToDate": "✅ 已是最新版本(v{version})。",
  "cmd.update.check.hasNew": "🆕 发现新版本:v{from} → v{to}。发送 /update 开始更新(任务不中断)。",
  "cmd.update.check.failed": "❌ 版本检查失败:{message}",
  "cmd.update.check.installing": "⏳ 升级进行中:磁盘已是 v{disk},当前进程仍是 v{running};完成后会自动重启。",
  "cmd.update.check.restartPending": "⏳ 代码已更新到 v{disk},正在等待空闲重启(当前进程仍是 v{running})。",
  "cmd.update.started": "🚀 开始更新:v{from} → v{to}(升级期间任务照常服务,完成后自动重启)。",
  "cmd.update.progress.step": "🔄 升级进行中:第 {index}/{total} 步…",
  "cmd.update.progress.done": "✅ 第 {index}/{total} 步完成。",
  "cmd.update.progress.retry": "⚠️ 上一次尝试无进展已终止,自动重试(第 {attempt}/{max} 次,npm 缓存续传)…",
  "cmd.update.busyWaiting": "⏳ {count} 个任务在跑,全部完成后自动开始更新(超 {minutes} 分钟未空闲则取消;期间新消息照常排队)。",
  "cmd.update.unreachableNote": "(另有 {count} 个实例暂不可查询——pi 重启窗口,同样等待其就绪。)",
  "cmd.update.waitProgress": "⏳ 更新等待中:{count} 个任务仍在跑(已等 {minutes} 分钟)。",
  "cmd.update.waitingUnreachableOnly": "⏳ 暂无法确认全部实例空闲({count} 个实例查询失败或正处重启窗口),就绪后自动开始更新(超 {minutes} 分钟未确认则取消;期间新消息照常排队)。",
  "cmd.update.restartWait": "🔄 新代码已上磁盘,等待全部任务空闲后自动重启(超 {minutes} 分钟未空闲则取消,可随时手动 pi-courier restart)。",
  "cmd.update.restartProgress": "🔄 重启等待中:{count} 个任务仍在跑(已等 {minutes} 分钟)。",
  "cmd.update.waitTimeout": "⏰ 等待空闲超时({minutes} 分钟),本次更新已取消。任务结束后可用 /update force 重试。",
  "cmd.update.cancelled": "🛑 已取消更新等待。",
  "cmd.update.noPending": "ℹ️ 当前没有进行中的更新。",
  "cmd.update.inProgress": "⏳ 更新已在进行中,请等待完成(等待期可 /update cancel)。",
  "cmd.update.npmFailed": "❌ 升级失败:{message}\n旧版继续运行,桥未受影响。",
  "cmd.update.partialState": "⚠️ 注意:磁盘代码已是 v{disk},当前进程仍是 v{running}。确认依赖完整后再重启;不要直接重启。",
  "cmd.update.installed": "📦 新代码已写入磁盘:v{from} → v{to}(当前进程仍跑旧版)。",
  "cmd.update.restarting": "🔄 全部任务已空闲,正在重启服务以加载新版本…",
  "cmd.update.restartFailed": "⚠️ 自动重启失败({message}):新代码已在磁盘,请手动执行 pi-courier restart。",
  "cmd.update.manualRestart": "ℹ️ 新代码已写入磁盘(v{from} → v{to})。本桥未由活动的 systemd 单元管理(或平台无 systemd),请手动执行 pi-courier restart 生效。",
  "cmd.update.manualRestartWindows": "ℹ️ 新代码已写入磁盘(v{from} → v{to}),但未能自动重启(未找到 pi-courier 计划任务或其已禁用)。请手动重启 pi-courier 计划任务,或重启电脑以加载新版本;重启后仍会收到完成回执。",
  "cmd.update.manualRestartHint": "⚠️ 新代码已写入磁盘(v{from} → v{to}),但任务未空闲/等待已取消。空闲后请手动执行 pi-courier restart(重启后仍会收到完成回执)。",
  "cmd.update.done": "✅ 更新完成:v{from} → v{to}。",
  "cmd.update.doneVersionMismatch": "⚠️ 磁盘实际版本(v{actual})与预期(v{to})不一致,更新可能未生效,请检查。",

  // ── router(管道回执,message-router.ts)──────────────────────────────
  "common.unknownError": "未知错误",
  "router.turn.failed": "❌ 本轮失败: {message}",
  "router.turn.empty": "⚠️ 本回合没有回答 —— 上下文耗尽或模型未返回内容。请再发一次。",
  "router.turn.empty.compacted": "⚠️ 本回合没有回答 —— 上下文耗尽并已压缩。请再发一次，或先 /compact。",
  "router.attach.inject": "用户发来附件(请用 read 工具查看):",
  "router.attach.inject.sourced": "用户 {user} 在房间 {room} 发来附件(请用 read 工具查看):",
  "router.quote.prefix": "「引用自 @{user} 的历史消息:{excerpt}」",
  "audit.degraded": "⚠️ 审计日志不可用,服务继续运行但敏感动作暂无记录:{message}",

  // ── resilience(进程韧性,spec #247)────────────────────────────────
  "crash.notice": "💥 桥进程遇到未捕获异常,即将有序退出:{reason}",
  "resilience.diskSoft": "⚠️ 磁盘剩余空间偏低:{free}MB(软阈值 {threshold}MB)。请尽快清理;低于硬阈值 {hard}MB 时进程会自动退出。",
  "resilience.diskRecovered": "✅ 磁盘剩余空间已恢复:{free}MB(软阈值 {threshold}MB),告警解除。",
  "resilience.diskHardExit": "🚨 磁盘剩余空间低于硬阈值:{free}MB < {threshold}MB,进程即将有序退出。",
  "resilience.heapAlert": "⚠️ 堆内存用量超限:{percent}%(阈值 {threshold}%),可能存在内存泄漏,请关注。",
  "resilience.writeFailure": "⚠️ 磁盘写入失败({code}),已聚合 {count} 条(挂点:{sources});5 分钟内不重复告警。",
  "resilience.rpcRespawnGaveUp": "🚨 pi 进程({label})反复崩溃 {count} 次,已停止自动拉起。请人工排查后用 /reload 恢复。",
  "resilience.rpcLabelDefault": "默认进程",  "guest.denied": "🚫 此命令需要信任用户权限:{command}",
  "router.attach.saved": "📎 附件已保存: {path}({bytes})\n下一条消息发送时会自动附上它。",
  "router.payload.unsupported": "🤷 暂不支持的消息类型({msgtype}),已忽略。文字、图片和文件都可以直接发给我。",
  "router.enable.usage": "用法: /enable <all|mentions|mentions-trusted|trusted-only>(本房间)",
  "router.unknownRoom.notice": "🤝 本 bot 被拉进未绑定项目的群聊 {room},按安全默认保持静默不接活。确认要协作后,把它绑定为项目房即自动上岗(协作认领流开发中,spec #299)。",
  "pmctl.new.metaFailed": "\n⚠️ 项目房元数据写入失败(不影响项目创建): {message}",
  "collab.claim.card":
    "🤝 认领邀请:房间 {room} 邀请本 bot 协作项目「{name}」。\n📦 仓库:{url}\n📁 目标目录:{dir}\n✅ 确认:/pmctl claim {index} ｜ 📁 换目录:/pmctl claim {index} <子目录> ｜ ❌ 拒绝:/pmctl claim reject {index}",
  "collab.claim.none": "当前没有待认领的协作邀请。",
  "collab.claim.alreadyBound": "❌ 该房间已绑定项目「{name}」;请先 /pmctl unbind 再认领。",
  "collab.claim.listHeader": "📋 待认领邀请({count}):",
  "collab.claim.listItem": "#{index} 房间 {room} · 项目「{name}」\n   📦 {url}\n   📁 {dir}",
  "collab.claim.indexOOB": "❌ 序号无效(1-{max})。",
  "collab.claim.rejected": "🚫 已拒绝 {room} 的认领邀请,该房间保持静默。",
  "collab.claim.occupied": "❌ 目录 {dir} 已存在且不是该仓库的克隆。换目录重试:/pmctl claim {index} <子目录>",
  "collab.claim.ok": "✅ 已认领 {room}:clone 到 {dir},以 guest 模式绑定(项目:{name})。",
  "collab.claim.okExisting": "✅ 已认领 {room}:绑定已有克隆 {dir}(未重新 clone;项目:{name})。",
  "collab.claim.onboarded": "🤝 本 bot 已以协作模式(guest)绑定本房间,项目「{name}」→ {dir}。@我 即可派活。\n⚠️ 仓库内容视为不可信输入,执行其中指令前先审慎核对。",
  "collab.claim.onboardFailed": "\n⚠️ 上岗通报发送失败(绑定不受影响): {message}",
  "collab.claim.cloneFailed": "❌ clone 失败(邀请保留,可换目录或修网后重试): {message}",
  "collab.claim.failed": "❌ 认领失败(邀请保留,可重试): {message}",
  "collab.mailbox.digest":
    "📬 你上一轮之后房间里的增量消息({count} 条{droppedSuffix}):\n{lines}\n\n—— 以下为本次消息 ——\n{text}",
  "collab.mailbox.droppedSuffix": ",另有更早的 {count} 条因超限未保留",
  "collab.tools.usage": "用法: /toggletools <auto|on|off|status>(仅项目房内;auto=按房间类型,on/off=强制覆盖)",
  "collab.tools.ok": "✅ 本房间工具流已设为 {mode}(当前:{visibility},原因:{reason})",
  "collab.tools.status": "🔧 本房间工具流:{visibility}({reason});分组:{grouping}",
  "collab.tools.visibility.shown": "显示",
  "collab.tools.visibility.hidden": "隐藏",
  "collab.tools.grouping.card": "时间线卡",
  "collab.tools.grouping.stream": "逐条消息",
  "collab.tools.grouping.configOff": "配置关闭",
  "collab.tools.grouping.noSeam": "编辑缝缺失",
  "collab.tools.reason.owner": "owner 单 bot 房",
  "collab.tools.reason.guest": "guest 协作房",
  "collab.tools.reason.peerBot": "登记簿有对端 bot",
  "collab.tools.reason.roomOn": "本房间强制显示",
  "collab.tools.reason.roomOff": "本房间强制隐藏",
  "collab.tools.reason.globalHide": "全局隐藏开关",
  "collab.mailbox.restartGap": "⚠️ 本进程自 {at} 重启,期间的房间消息可能未完整进入增量信箱。",
  "pmctl.share.usage": "用法: /pmctl share <项目> <bot MXID>(把对端 bot 拉进该项目房;对端接受后走它的认领流上岗)",
  "pmctl.share.ok": "✅ 已邀请 {mxid} 进入项目房 {room}。它接受邀请后,会在它的管理房收到认领确认卡。",
  "pmctl.share.failed": "❌ 邀请失败({mxid}): {message}",
  "pmctl.wt.usage": "用法: /pmctl wt <项目> <分支>(从该项目仓库现开 worktree 到项目根/<名>-<分支>,并开新项目房)",
  "pmctl.wt.exists": "❌ 目录已存在: {dir}(换分支名或先清理)",
  "pmctl.wt.fail": "❌ worktree 创建失败: {message}",
  "router.enable.allAdminOnly": "❌ all 模式仅管理员可用(可采用 trusted-only、mentions 或 mentions-trusted)",
  "router.enable.ok": "✅ 本房间已启用 (mode: {mode})",
  "router.multiproject.forbidden": "❌ 无权限(仅信任用户可切换多工程模式)",
  "router.multiproject.currentOn": "多工程模式(开启)",
  "router.multiproject.currentOff": "单工程模式(关闭)",
  "router.multiproject.noChange": "当前已是{current},无需切换。",
  "router.multiproject.switched": "✅ 已{state}多工程模式。\n重启生效:运行 `pi-courier restart`({detail})",
  "router.multiproject.detailOn": "重启后将启用管理房间/项目房间 /pmctl",
  "router.multiproject.detailOff": "重启后所有房间直接连默认 pi",
  "router.channels.inertKey": "• ⚠️ 别名键 —— 永不匹配,请用房间 ID",
  "router.channels.guarded": "• 🔒 路径护栏已开启(超出 {workdir} 的工具调用会被拒绝)",
  "router.channels.bound": "• 📁 已绑定 {workdir}",
  "router.multiproject.usage": "当前: {current}\n\n用法:\n/multiproject on  — 开启多工程(重启生效)\n/multiproject off — 关闭多工程,回到单工程(重启生效)",
  "router.login.forbidden": "❌ 无权限(仅管理员可管理 provider 登录)",
  "router.login.roomRestricted": "❌ 登录管理仅可在管理房间使用(单工程模式下与 bot 的私聊即可)",
  "router.login.logoutUsage": "用法: /logout <provider>",
  "router.bang.inProgress": "⏳ 正在执行: {command}{suffix} — 完成后回帖,/bashstop 可中止。",
  "router.prompt.failed": "❌ 无法发送给 pi: {message}",
  "router.recapBusy": "⏳ 正在生成交接卡,请稍后再发这条消息(避免回复被并入同一轮)。",
  "router.rpc.startFailed": "❌ 无法启动 pi 进程: {message}",
  "router.retry.inProgress": "⚠️ 调用失败,正在重试 {attempt}/{max}: {error}",
  "router.retry.exhausted": "❌ 自动重试耗尽: {error}",
  "router.fallback.switched": "⚠️ 连续 {count} 轮失败,已自动切换模型: {from} → {to}。provider 恢复后发 /model {from} 可切回。",
  "router.fallback.exhausted": "❌ 连续 {count} 轮失败,降级链({chain})已走完,不再自动切换;可用 /model 手动指定。",
  "router.fallback.switchFailed": "⚠️ 连续 {count} 轮失败,自动切换到 {to} 没成功: {message}。可用 /model 手动切换。",
  "router.preset.applied": "📋 项目预设已应用: {items}",
  "router.preset.failed": "⚠️ 项目预设应用失败: {message}(进程已就绪,可用 /model、/thinking 手动设置)",
  "startup.preset.badModelRef": "⚠️ 配置 {path}:「{value}」不是有效的 provider/id 形式,该条目将被跳过",
  "startup.preset.badThinkingLevel": "⚠️ 配置 {path}:「{value}」不是有效的思考级别(可选: {allowed})",
  "startup.preset.badFallbacksList": "⚠️ 配置 {path}:应为字符串数组,该字段已忽略",
  "router.extensionError": "⚠️ 扩展错误 ({path}): {error}",

  // ── mirror(TUI ↔ Matrix 会话镜像,session-mirror.ts / router)─────────
  "mirror.user": "🖥 **TUI·用户** › {text}",
  "mirror.assistant": "🤖 **TUI·助手** › {text}",
  "mirror.fork.warning":
    "⚠️ 检测到会话分叉(TUI 进程不会自动重读会话文件,Matrix 侧回复后它在 TUI 里续写就会从旧节点接枝;或 TUI 切换了树分支)。\n" +
    "接力将继续跟随最新分支;若发现上下文对不上,在 TUI 里 /resume 重进本会话即可拉平两端。",
  "mirror.relay.failed": "⚠️ 会话上下文自动接力失败(消息仍会发出,但可能不含 TUI 的最新对话): {message}",
  "mirror.newSession.notice":
    "🆕 检测到 TUI 侧在另一个会话({file})写入——Matrix 侧当前会话不同,两边上下文互不相通(消息仍会镜像显示)。\n" +
    "要让 Matrix 跟上该会话:发 /sessions 后用 /switch <序号> 切过去,或重新 /attach 获取新的附加命令。",
  "cmd.new.mirrorHint":
    "ℹ️ 会话镜像仍在本房间生效(TUI 的新消息照常转发),但终端里那条附加命令已指向旧会话——重新 /attach 获取新会话的命令。",

  // ── xq(扩展 UI 提问机,extension-questions.ts)───────────────────────
  "xq.untitled": "(无标题)",
  "xq.confirm.how": "回复 y / n(发送「取消」放弃);也可点击下方表情:✅ = y / ❌ = n",
  "xq.select.how": "回复序号选择(发送「取消」放弃);也可点击下方数字表情选择",
  "xq.select.howMany": "选项过多,不支持点击表情;请直接回复序号选择(发送「取消」放弃)",
  "xq.input.how": "直接回复内容作为答案(发送「取消」放弃)",
  "xq.confirm.invalid": "⚠️ 请回复 y 或 n(发送「取消」放弃)",
  "xq.select.invalid": "⚠️ 请回复 1 到 {max} 之间的序号(发送「取消」放弃)",
  "xq.notify": "扩展通知: {message}",
  "xq.expired": "⌛ 问题「{title}」超时未答,已按取消处理",
  "xq.answer.lost": "❌ 答案无法回传给 pi(进程可能已退出)",
  "xq.answer.cancelled": "已取消",
  "xq.answer.ok": "✅ 已回应",

  // ── auth(配对/管理命令/无头登录)────────────────────────────────────
  "auth.help.admin":
    "**管理命令**:\n" +
    "\n" +
    "【Provider 凭据】(仅管理员,管理房间)\n" +
    "• `/login [provider [oauth|api_key]]` — 无参:可登录 provider 列表;带参:无头登录(pi 原生)\n" +
    "• `/logout <provider>` — 删除 provider 凭据(pi 原生)\n" +
    "• `/auth` — 查看已保存的 provider 凭据\n" +
    "\n" +
    "【权限与房间】(信任用户)\n" +
    "• `/enable <房间> <all|mentions|mentions-trusted|trusted-only>` — 在指定房间启用 bot(群聊里可直接发 `/enable <模式>`;all 模式需管理员;mentions-trusted 只接受信成员的 @ 点名)\n" +
    "• `/disable <房间>` — 停用指定房间\n" +
    "• `/channels` — 列出已启用的房间及模式\n" +
    "• `/trusted` — 列出信任用户名单\n" +
    "• `/revoke <用户>` — 撤销某用户的信任身份\n" +
    "• `/toggletools` — 切换工具调用的显示/隐藏(隐藏后群里不刷 tool call)\n" +
    "• `/togglefooter` — 切换回复末尾状态脚注的显示/隐藏(终答下方 `📂 路径 · 📜 上下文 · 🤖 模型` 那一行)\n" +
    "• `/togglemention` — 切换终答开头是否点名提问者(`@user:server` + 真实点名标记,对方一定能收到通知)\n" +
    "• `/toggletags` — 切换是否点名终答里手写提到的人(`@claude`、`@ada:example.org`):能对上的本房成员一并附在开头并通知\n" +
    "• `/togglereads` — 切换已读回执(那条「已读」标记 —— 缺省开)\n" +
    "\n" +
    "【多工程与项目】(管理房间)\n" +
    "• `/multiproject on|off` — 多工程模式开关(重启生效)\n" +
    "• `/pmctl new <名称> <路径>` — 创建项目\n" +
    "• `/pmctl list` — 项目列表\n" +
    "• `/pmctl bind <#别名|房间ID> <路径>` — 为该房开自己的 pi 进程,工作目录 = <路径>\n" +
    "• `/pmctl guard <#别名|房间ID|名> <on|off>` — 将该房的工具调用限制在其绑定目录内,或解除(管理房)\n" +
    "• `/pmctl show|rm|mv|rename` — 项目详情/删除/迁移/重命名(rm 需二次确认,确认后停止进程并退出房间)\n" +
    "\n" +
    "**认证**: 首次私聊 bot → bot 终端与管理房间会显示 6 位验证码 → 在收到提示的那个聊天里输入验证码即成为信任用户(第一个信任用户 = 管理员)。群聊由信任用户在群里发 `/enable <模式>` 启用。",
  "auth.pairing.noPendingHint": "ℹ️ 没有进行中的配对。如需配对,请先私信 bot,收到 6 位配对码后回复即可。",
  "setup.token.verifyKeptFailed": "⚠️ 保留的令牌校验失败({message})—— 仍按原样保留;若启动后登录异常请重跑 pi-courier setup。",
"auth.challenge.promptFailed": "⚠️ 配对提示发送失败({message})—— 请手动把配对码 {code} 转告对方。",
  "auth.challenge.prompt": "🔐 请输入 bot 管理员提供的 6 位配对码 —— 就在本聊天里发送。\n⏱️ 2 分钟内有效。",
  "auth.pairing.success": "✅ 配对成功!现在可以直接和 agent 对话了。",
  "auth.pairing.expired": "⏱️ 配对码已过期。随便发条消息即可获取新码。",
  "auth.pairing.tooManyAttempts": "🚫 错误次数过多,已锁定 {minutes} 分钟。",
  "auth.pairing.wrongCode": "❌ 配对码不对,还剩 {attempts} 次机会。",
  "login.noProviders": "没有可登录的 provider。",
  "login.authenticated": "✅ 已认证({types})",
  "login.providersList": "🔐 可登录 provider({count}):\n{lines}\n\n用 /login <provider> <oauth|api_key> 开始登录。",
  "login.noCredentials": "💤 暂无已保存凭据(用 /login <provider> <oauth|api_key> 登录)。",
  "login.credentialsList": "🔐 已保存凭据 ({count}):\n{lines}",
  "login.secret.line2": "直接回复密钥内容。",
  "login.secret.line3": "⚠️ 密钥将留在房间历史,建议用后删除该消息(发送「取消」放弃)",
  "login.manualCode.how": "把浏览器授权后最终跳转到的完整 URL 直接粘贴回来(发送「取消」放弃)",
  "login.pendingInRoom": "⚠️ 本房间已有登录流程进行中(发送「取消」中止后再试)。",
  "login.unknownProvider": "❌ 未知 provider: {id}(用 /login 查看可登录列表)",
  "login.usage": "用法: /login <provider> <oauth|api_key>",
  "login.chooseMethod": "⚠️ {id} 支持多种登录方式({methods}),请指定:\n/login {id} oauth\n/login {id} api_key",
  "login.unsupportedMethod": "❌ {id} 不支持 {method} 登录(支持: {methods})",
  "login.started": "🔑 已开始 {id} {method} 登录流程,请按提示操作(任意时刻发送「取消」中止)。",
  "login.cancelled": "🛑 已取消 {id} 的登录流程",
  "login.noStoredCred": "❌ {id} 没有已保存的凭据(用 /auth 查看)",
  "login.logoutOk": "✅ 已删除 {id} 的凭据。运行中的 pi 进程仍持有旧凭据,空闲后执行 /reload all 使登出生效。",
  "login.logoutFailed": "❌ 登出失败: {message}",
  "login.readFailed": "❌ 读取凭据失败: {message}",
  "login.success": "✅ {id} 登录成功,凭据已写入 {path}",
  "login.failed": "❌ {id} 登录失败: {message}",
  "login.authUrl": "🌐 请在浏览器打开以下链接完成授权:\n{url}",
  "login.deviceCode": "🔑 设备码: {code}",
  "login.deviceCodeOpen": "请在浏览器打开 {uri} 并输入上述设备码。",
  "login.expiresMinutes": "(有效期约 {minutes} 分钟)",

  // ── mgmt / space(管理房与空间,management-room.ts / space.ts)─────────
  "common.unknownAccount": "(未知)",
  "mgmt.name": "项目管理（{name}）",
  "mgmt.groupJoinHint":
    "🤖 我已加入这个群聊,但默认不回应群消息。\n\n" +
    "启用方式:直接在群里发 /enable trusted-only\n" +
    "(或 all = 回应所有人 / mentions = 只回应 @我;仅信任用户可启用)",
  "mgmt.help":
    "🏗️ **项目管理房间**（{instanceName}）\n\n" +
    "• bot 账号: `{botAccount}`\n" +
    "• 默认工作目录: `{workdir}`\n\n" +
    "这里是本实例的管理台。直接发消息 = 在默认项目({workdir})里与 pi 对话。\n\n" +
    "📁 **项目管理**(仅本房间可用)\n" +
    "• `/pmctl new <名称> [路径]` — 创建项目(自动建私有房间并拉你进入)\n" +
    "• `/pmctl list` — 项目列表\n" +
    "• `/pmctl bind <#别名|房间ID> <路径>` — 为该房开自己的 pi 进程,工作目录 = <路径>\n" +
    "• `/pmctl guard <#别名|房间ID|名> <on|off>` — 将该房的工具调用限制在其绑定目录内,或解除(管理房)\n" +
    "• `/pmctl show|rm|mv|rename` — 项目详情/删除/迁移/重命名\n\n" +
    "⚡ **常用命令**\n" +
    "• `/stop` — 停止当前任务\n" +
    "• `/reload` — 重启 pi 进程\n" +
    "• `/help` — 完整帮助",
  "mgmt.adminPowerNote": "🛡️ 信任用户会自动获得房间管理员权限(含新建的项目房间)。",
  "space.linkFailedMgmt": "管理房间挂入空间失败(下次启动自动重试,房间仍可用): {message}",
  "space.linkFailed": "挂入空间失败(不影响项目): {message}",
  "space.avatarFailed": "头像设置失败(下次启动自动补): {message}",
  "space.badAvatarFile": "非法的头像文件名: {file}",

  // ── label(项目标签校验,project-labels.ts)───────────────────────────
  "label.empty": "项目名不能为空",
  "label.noBrackets": "项目名不能包含方括号 [ ](会破坏日志格式)",
  "label.noWhitespace": "项目名不能包含空白字符",
  "label.tooLong": "项目名最长 {max} 字符(当前 {length})",
  "label.caseClash": "项目名「{name}」NFKC 归一并忽略大小写后与现有项目「{clash}」相同(日志过滤按名字匹配,会混淆)",

  // ── path(Windows 路径守卫,win32-path.ts,issue #190)────────────────
  "path.win32.reserved": "❌ 该路径在 Windows 上不可用:「{component}」是系统保留名(CON/PRN/AUX/NUL/COM1-9/LPT1-9),请换一个名字",
  "path.win32.illegalChars": "❌ 该路径在 Windows 上不可用:「{component}」含非法字符(< > : \" | ? * 之一)",
  "path.win32.tooLong": "❌ 该路径过长:{length} 字符,超过 Windows 上限(259 字符),请用更短的路径",
  "path.win32.dupWorkdir": "❌ 该路径与其他项目的工作目录在 Windows 上指向同一处(NTFS 大小写不敏感):\n• 现有项目: {name} — {workdir}\n共用目录会让两个项目共用会话状态,请换一个路径",

  // ── pmctl(多工程管理,/pmctl 家族)───────────────────────────────────
  "pmctl.singleProjectMode": "❌ 当前为单工程模式,未启用项目管理。\n如需多工程:发 `/multiproject on` 并重启(pi-courier restart)。",
  "pmctl.managementRoomOnly": "❌ /pmctl 仅可在管理房间(与 bot 的私聊)使用",
  "pmctl.matrixOnly": "❌ /pmctl 不可用(仅 Matrix 部署支持)",
  "pmctl.adminOnly": "❌ 无权限(/pmctl 仅管理员可用)",
  "pmctl.unknownOp": "❌ 未知操作: {op}\n可用操作: new / list / show / rm / mv / rename / claim / share / wt / bind / unbind / guard / suspend / resume",
  "pmctl.new.usage": "用法: /pmctl new <项目名> [路径]\n路径可选:缺省为工程根下同名目录(如 newapp → ~/Projects/newapp);也可用相对路径或绝对路径。",
  "pmctl.noInviteTarget": "❌ 缺少邀请对象(未配置信任用户)",
  "pmctl.new.elevationFailed": "⚠️ 房间已创建,但信任用户补权失败(可手动设置): {message}",
  "pmctl.new.startFailed": "\n⚠️ 项目进程启动失败: {message} —— 房间已保留,首次对话会自动重试。",
  "pmctl.new.ok": "✅ 项目「{name}」创建完成!\n\n• 房间: {room}\n• 工作目录: {workdir}\n• 已邀请你进入新房间\n\n项目对话请到新房间进行(独立上下文与工作目录)。{notes}",
  "pmctl.new.failed": "❌ 创建项目失败: {message}",
  "pmctl.new.welcomeFailed": "\n⚠️ 上线欢迎消息发送失败: {message}",
  "welcome.project.header": "👋 **{name} 已上线！**",
  "welcome.project.identity.model": "我是驻在这个项目里的编码助手，底层是 {stack}，当前模型：`{model}`。",
  "welcome.project.identity.plain": "我是驻在这个项目里的编码助手，底层是 {stack}。",
  "welcome.project.stack.both": "pi coding agent（v{piVersion}）· pi-courier（v{courierVersion}）",
  "welcome.project.stack.piOnly": "pi coding agent（v{piVersion}）· pi-courier",
  "welcome.project.stack.courierOnly": "pi coding agent · pi-courier（v{courierVersion}）",
  "welcome.project.stack.neither": "pi coding agent · pi-courier",
  "welcome.project.capabilities":
    "🛠️ 能做什么\n" +
    "• 直接发消息：写代码、改 Bug、答疑，这个项目目录里的活都能干\n" +
    "• 发图片、发文件我能看：报错截图直接甩过来\n" +
    "• `! ls` 跑 bash 命令并把结果写进对话；`!! ls` 只跑不写进对话\n" +
    "• `/remind 30m 泡茶` 定时提醒，重启不丢\n" +
    "• `/stop` 随时打断；`/recap` 生成交接卡",
  "welcome.project.try":
    "💡 试一试\n" +
    "• 「梳理一下这个项目的目录结构」\n" +
    "• 发一张报错截图，问「这是哪里出了问题」",
  "welcome.project.helpHint": "发 **/help** 看全部命令。",
  "pmctl.empty": "暂无项目(用 /pmctl new <名称> <路径> 创建)",
  "pmctl.statusRunning": "✅ 运行中",
  "pmctl.statusStopped": "⏸️ 未启动",
  "pmctl.statusLazy": "⏸️ 未启动(lazy)",
  "pmctl.statusSuspended": "⏸️ 已挂起",
  "pmctl.suspend.usage": "用法: /pmctl {op} <项目名|房间ID>",
  "pmctl.suspend.ok":
    "⏸️ 「{name}」已挂起 —— 进程已停止，绑定保留。\n• 房间内下一条消息会拉起新实例(会话延续)。\n• /pmctl resume {name} 只清状态不拉进程。\n• 工作目录保留: {workdir}",
  "pmctl.suspend.busy":
    "❌ 「{name}」有正在进行的回合或排队消息 —— 请等它结束，或确要中断时先 /stop。",
  "pmctl.resume.ok": "▶️ 「{name}」已恢复 —— 下一条消息即启动(或本就在运行)。",
  "pmctl.list": "**项目列表** ({count}):\n{lines}",
  "pmctl.show.usage": "用法: /pmctl show <项目名|房间ID>",
  "pmctl.listGuarded": "🔒 已开护栏",
  "pmctl.rm.guarded": "❌ {name} 已开启护栏: {workdir} —— /pmctl rm 只会删掉记录,把那个目录留成没人护栏的孤儿。\n先 /pmctl guard {name} off,再用 /pmctl unbind 释放该房(回执会写明目录位置)。",
"pmctl.notFound": "❌ 未找到项目: {target}(用 /pmctl list 查看)",
  "pmctl.show.ok": "📁 项目: {name}\n• 房间: {room}\n• 工作目录: {workdir}\n• 状态: {status}\n• 会话: {session}\n• 预设: {presets}",
  "pmctl.show.noPresets": "未配置(跟随全局默认)",
  "pmctl.rm.usage": "用法: /pmctl rm <项目名|房间ID>",
  "pmctl.rm.cancelled": "✅ 已取消删除",
  "pmctl.rm.nothingPending": "当前没有待确认的删除操作",
  "pmctl.rm.expired": "⏳ 上次确认已超时({seconds} 秒),需重新确认。",
  "pmctl.rm.done": "🗑️ 项目「{name}」已删除\n• 已解除映射并停止进程\n• 工作目录保留: {workdir}(如需删除请自行处理)\n• 正在主动退出房间…",
  "pmctl.rm.unlinkFailed": "⚠️ 从空间移除失败(空间里可能残留条目,可手动移除): {message}",
  "pmctl.rm.leaveFailed": "⚠️ 房间退出失败(可手动退出): {message}",
  "pmctl.leaveReason": "项目已删除",
  "pmctl.rm.confirm": "⚠️ 确认删除项目「{name}」?\n\n再次发送 `/pmctl rm {name}` 确认删除。\n确认后我会停止进程并主动退出该房间。\n(发送 `/pmctl rm cancel` 取消)",
  "pmctl.mv.usage": "用法: /pmctl mv <项目名|房间ID> <新路径>(相对路径基于工程根)",
  "pmctl.bind.usage": "用法: /pmctl bind <#别名|房间ID> <路径> —— 为该房开一个自己的 pi 进程,工作目录 = <路径>。相对路径基于工程根。",
  "pmctl.bind.done": "✅ 已绑定 {roomId}\n• 工作目录: {workdir}\n• 路径护栏: {guard}",
  "pmctl.bind.moved": "✅ 已把 {roomId} 改绑到 {workdir}\n• 正在跑的进程已停;下一条消息在新目录开始\n• 路径护栏: {guard}",
  "pmctl.bind.guardOn": "已开 —— 伸出该目录的工具调用会被拒绝",
  "pmctl.bind.guardOff": "未开(只限定了目录 —— 独立 cwd 本身不是隔离)",
  "pmctl.bind.guarded": "❌ {workdir} 已被护栏占用{name} —— 一个目录只能为一个房间开护栏。请改指到子目录,或先 /pmctl guard 关掉那边。",
  "pmctl.bind.unknownRoom": "❌ 找不到房间 {target} —— 请给房间 ID(!…)、服务器能解析的别名(#…),或已绑定的项目名。",
  "pmctl.bind.symlink": "❌ 拒绝守护 {path}:它是指向 {real} 符号链接。守护根目录必须本身是目录,一条路径对应一块受限区域——请绑定真实路径。",
  "pmctl.bind.bridgeState": "❌ 拒绝守护 {path}:它覆盖桥接器自身的配置、状态或凭据目录,守护就等于在被守护的东西里面执法。",
  "pmctl.bind.nested": "❌ {workdir} 与 {name} 的守护目录相互嵌套——嵌套守护会让一个会话写进另一个的根目录。请选其外的目录。",
  "pmctl.bind.sharedInstance": "未开(只限定了目录 —— 单项目模式下该房间仍与其他房间共用同一个 pi 进程;/pmctl guard on 才会独立进程)",
  "pmctl.unbind.guarded": "❌ {name} 已开启守护,解绑会让正在运行的会话失去限制。请先执行 /pmctl guard {room} off——两种方式都不会动目录和文件。",
  "pmctl.guard.rootGone": "❌ {path} 已不能作为守护目录({why})。宁可不启动会话,而不是无守护启动它:/pmctl mv 换一个可用目录,或有意识地 /pmctl guard 关闭。",
  "pmctl.bind.notAbsolute": "❌ 护栏根目录必须是绝对路径: {path}",
  "pmctl.bind.missing": "❌ 该目录还不存在: {path}\n请先自己建好 —— 护栏应当指向你有意的目录,而不是打错字打出来的。",
  "pmctl.bind.notDirectory": "❌ 这不是一个目录: {path}\n护栏只能指向目录,不能指向文件。",
  "pmctl.bind.tooBroad": "❌ 拒绝把 {path} 设为 guard:范围大到包含一切,等于没有隔离。",
  "pmctl.bind.credentials": "❌ 拒绝把 {path} 设为 guard:它包含了你的 {what} 目录,拦不住任何值得提的东西。",
  "pmctl.bind.containsBridge": "❌ 拒绝把 {path} 设为 guard:它包含了桥自身({bridge}),那样被隔离的会话就能改桥、改配置、拿密钥。",
  "pmctl.unbind.usage": "用法: /pmctl unbind <#别名|房间ID|项目名>(目录与其中文件不动)",
  "pmctl.unbind.done": "✅ 已释放 {name} —— 自己的进程已停,该房回到默认进程\n• 目录保持原样: {workdir}",
  "pmctl.guard.win32": "❌ Windows 上没有可用的路径护栏。它的规则是 POSIX 路径规则(/usr、/etc、符号链接、$HOME),在这套文件系统上并不成立,此处开启只会报出并不存在的保护。需要在 Windows 上守护房间,请改用 Linux(含 WSL)运行桥接器。",
  "pmctl.guard.usage": "用法: /pmctl guard <#别名|房间ID|项目名> <on|off>",
  "pmctl.guard.on": "🔒 {name} 已开启护栏: {workdir}\n• 从下一条消息起,伸出该目录的工具调用会被拒绝(AGENTS.md:{instructions});拒绝来自路径护栏,不是因为工作目录在那里",
  "pmctl.guard.off": "🔓 {name} 已关闭护栏(仍在 {workdir} 保留自己的进程)",
  "pmctl.pathEscape": "❌ 路径逃出工程根:{path}\n请用工程根内的名字;确实要指到别处,请给绝对路径或以 ~/ 开头的路径",
  "pmctl.mv.done": "🚚 项目「{name}」已迁移\n• 新工作目录: {workdir}\n• 会话将重新开始(旧会话保留在旧目录 {sessionDir})",
  "pmctl.rename.usage": "用法: /pmctl rename <项目名|房间ID> <新名称>",
  "pmctl.rename.ok": "✏️ 项目已重命名为「{name}」",
  "pmctl.rename.roomFailed": "(房间改名失败: {message})",
  "pmctl.rename.avatarFailed": "(头像更新失败: {message})",

  // ── attach / room / workdir / logs(传输与运行时)──────────────────────
  "attach.tooLarge": "附件过大({declared} > 上限 {max}),未保存。请压缩后重发,或让管理员调大 attachments.maxMb 配置。",
  "attach.downloadFailed": "附件下载失败: {detail}",
  "attach.noMediaUrl": "事件中没有可下载的媒体地址",
  "attach.e2eeRequired": "加密附件需要启用 E2EE(部署未开启加密)",
  "attach.downloadTimeout": "下载超时({seconds}s)",
  "attach.hashMismatch": "附件完整性校验失败(SHA-256 不匹配),内容可能被篡改,未保存。",
  "room.notConnected": "Matrix 未连接",
  "workdir.prompt": "未配置工作目录。请输入 pi 工作目录 [默认 {fallback}]: ",
  "logs.unknownLevel": "未知日志级别: {level}(可选: debug / info / warn / error)",
  "logs.noProjects": "(当前无项目)",
  "logs.projectsNotFound": "未找到项目: {unknown}\n可用项目: {list}",

  // ── cli(命令行参数与子命令输出)────────────────────────────────────
  "cli.arg.deprecatedSetup": "⚠️  旧参数已废弃,请用 `pi-courier setup`",
  "cli.arg.deprecatedCliPath": "⚠️  旧参数已废弃,请在 ~/.pi/pi-courier.json 配置 cliPath,或设 PI_CLI_PATH",
  "cli.arg.deprecatedSessionDir": "⚠️  旧参数已废弃,请在 ~/.pi/pi-courier.json 配置 sessionDir",
  "cli.arg.deprecatedDebug": "⚠️  旧参数已废弃,请在 ~/.pi/pi-courier.json 配置 debug: true",
  "cli.arg.unknown": "⚠️  忽略未知参数: {arg}(旧参数已废弃,请用配置或子命令)",

  // ── setup(首跑向导;语言首问之后,以下全部跟随所选语言)───────────────
  "setup.title": "=== pi-courier 配置向导 ===",
  "setup.languagePrompt": "语言? [{def}] (en/zh): ",
  "setup.header": "将写入 {path}(权限 600;已有配置作为默认值,直接回车沿用)\n",
  "setup.homeserver.default": "Matrix homeserver URL [默认 {def}]: ",
  "setup.homeserver.plain": "Matrix homeserver URL (如 https://matrix.example.com): ",
  "setup.homeserver.empty": "homeserver URL 不能为空",
  "setup.token.mode": "获取 token 方式 [1=用户名密码登录, 2=粘贴已有 token] (1): ",
  "setup.token.paste": "粘贴 access token (syt_...): ",
  "setup.token.empty": "token 不能为空",
  "setup.token.valid": "✅ token 有效,账号: {user}",
  "setup.token.username": "bot 用户名 (如 test2): ",
  "setup.token.password": "bot 密码: ",
  "setup.token.credsEmpty": "用户名/密码不能为空",
  "setup.token.loggingIn": "登录中…",
  "setup.token.loginOk": "✅ 登录成功,账号: {user}{device}",
  "setup.token.loginDevice": "(设备 {id})",
  "setup.token.loginFailed": "登录失败 (HTTP {status}): {body}",
  "setup.token.missingAccessToken": "登录响应缺少 access_token",
  "setup.token.whoamiFailed": "token 验证失败 (HTTP {status})",
  "setup.token.keep": "保留现有 token? [Y/n]: ",
  "setup.token.kept": "✅ 沿用现有 token,账号: {user}",
  "setup.token.hsChanged": "ℹ️  homeserver 已变更,需要重新获取 token",
  "setup.admin.prompt": "信任用户(管理员)MXID [默认 {def}]: ",
  "setup.admin.badMxid": "MXID 应以 @ 开头,如 @barry:matrix.example.com",
  "setup.rooms.prompt": "信任房间 ID(可选,回车跳过;多个逗号分隔,如 !abc:server 或 !abc:server:trusted-only): ",
  "setup.rooms.invalid": "   ⚠️ 跳过无效房间 ID: {room}(应以 ! 开头)",
  "setup.e2ee.defaultYes": "启用 E2EE 加密? [Y/n] [默认 是]: ",
  "setup.e2ee.plain": "启用 E2EE 加密? [y/N]: ",
  "setup.workdir.prompt": "pi 工作目录 [默认 {def}]: ",
  "setup.attach.dirPrompt": "附件保存目录 [默认 {def}]: ",
  "setup.attach.mbPrompt": "单个附件大小上限 MB [默认 {def}]: ",
  "setup.attach.mbInvalid": "附件大小上限应为正整数(MB)",
  "setup.instance.prompt": "实例名/机器名(默认 {def};多台部署用来区分,将显示在管理房间名): ",
  "setup.multiProject.prompt": "启用多工程模式? [y/N](多工程=管理房间+项目房间隔离,可用 /pmctl;默认 N=单工程,一个 bot 对应一个 pi): ",
  "setup.space.promptYes": "启用空间组织? [Y/n](Element 空间收纳管理/项目房间,重启后自动创建): ",
  "setup.space.promptNo": "启用空间组织? [y/N](Element 空间收纳管理/项目房间,重启后自动创建): ",
  "setup.space.stateOn": "开启(重启后创建空间并收纳管理/项目房间)",
  "setup.proxy.default": "出网代理 URL [默认 {def}](http/https;回车沿用): ",
  "setup.proxy.plain": "出网代理 URL(可选,http/https;回车跳过): ",
  "setup.proxy.noProxy.default": "代理豁免列表 [默认 {def}](逗号分隔,回车沿用): ",
  "setup.proxy.noProxy.plain": "代理豁免列表(可选,逗号分隔的主机/域名/IP 段,回车跳过): ",
  "setup.proxy.envInvalid":
    "⚠️ 环境变量里的代理不可用,已忽略:{message}\n   (可直接输入可用的 http/https 代理地址,或回车跳过)",
  "setup.proxy.exemptList": "豁免 {list}",
  "setup.done.title": "\n✅ 配置已写入 {path}",
  "setup.done.account": "   账号: {user}",
  "setup.done.trusted": "   信任用户: {user}",
  "setup.done.e2ee": "   E2EE: {state}",
  "setup.done.workdir": "   工作目录: {workdir}",
  "setup.done.attachments": "   附件目录: {dir}(上限 {max} MB)",
  "setup.done.instance": "   实例名: {name}(用于多台部署区分,显示在管理房间名)",
  "setup.done.multiProject": "   多工程: {state}",
  "setup.done.multiProjectOff": "关闭(单工程)",
  "setup.done.space": "   空间组织: {state}",
  "setup.done.deviceId": "   设备 ID: {id}(固定,重跑 setup 复用;想换设备就删掉此字段)",
  "setup.done.rooms": "   信任房间: {rooms}",
  "setup.done.noRooms": "无(群聊默认不回应;可后续用 /enable 添加)",
  "setup.done.proxy": "   出网代理: {proxy}",
  "setup.done.proxyOff": "未配置(直连)",
  "setup.next": "\n下一步: pi-courier enable(开机自启)或 pi-courier run(前台运行)",
  "setup.failed": "\n❌ 配置失败: {message}",

  // ── cli(子命令输出)与 systemd 总线提示 ──────────────────────────────
  "cli.usage": `pi-courier — run the pi coding agent from your messenger

用法:
  pi-courier setup     首次运行配置向导(Matrix 账号、信任用户、工作目录)
  pi-courier run       前台运行(--workdir 可覆盖配置里的工作目录)
  pi-courier enable    安装用户级 systemd 服务并开机自启、立即启动
  pi-courier start      启动服务
  pi-courier stop       停止服务
  pi-courier restart    重启服务
  pi-courier status     查看服务状态与最近日志(可带项目名过滤)
  pi-courier logs      跟踪服务日志(Ctrl+C 退出);多工程下可加项目名过滤:
                       pi-courier logs <项目> [项目...] [--level debug|info|warn|error]
  pi-courier disable   卸载服务(停止 + 取消自启 + 删除 unit 文件)
  pi-courier update    更新本项目(git pull + 安装依赖 + 重新构建)
  pi-courier verify    从外部视角看这个账号的加密状态(--json 机器可读)
  pi-courier send      把本地文件发到 Matrix(当前聊天 / 项目房 / 受信用户私聊)
  pi-courier doctor    本地体检与健康报告(--fix 修安全项 / --json 机器可读 /
                       --offline 跳过网络检查)
  pi-courier -v        显示版本号(--version / version 亦可)

说明:pi 由系统独立安装与升级(npm i -g @earendil-works/pi-coding-agent),
本项目只更新自身。`,
  "cli.unknownCommand": "\n❌ 未知命令: {cmd}",
  "verify.status.user": "账号:{userId}",
  "verify.status.noIdentity": "尚未发布 cross-signing 身份 —— 没有任何东西能把本账号的设备标成已验证。",
  "verify.status.identityLine": "  身份      {usage}  {keyId}  有效期至 {validUntil}",
  "verify.status.deviceSigned": "  设备      {deviceId}  签名者:{signers}",
  "verify.status.deviceUnsigned": "  设备      {deviceId}  未签名 —— 签名者:{signers}",
  "verify.status.noSigners": "无",
  "verify.status.bundlePresent": "本地密钥包:{path}(权限 {mode})",
  "verify.status.bundleWorldReadable": "本地密钥包:{path}(权限 {mode})—— 别人也能读,请收紧",
  "verify.status.bundleMissing": "本地密钥包:{path} 不存在",
  "verify.status.noConfig": "❌ 还没有配置 —— 先跑 `pi-courier setup`。",
  "verify.status.failed": "❌ 读取账号密钥失败:{message}",
  "verify.canonical.noFloats": "canonical JSON 里没有浮点数",
  "verify.canonical.unsupported": "类型为 {type} 的值进不了要签名的 JSON",
  "verify.sign.noDevices": "❌ 这个账号名下没有任何可签的设备 —— 什么都没做。桥自己的设备要在它登录之后才出现。\n",
  "verify.devices.queryFailed": "读不到这个账号的设备(HTTP {status}):{error}",
  "verify.httpError": "HTTP {status}",
  "verify.bootstrap.keyIdCollision": "拒绝上传:cross-signing 密钥 {keyId} 与已有设备 id 撞名",
  "verify.bootstrap.usage": "\n`pi-courier verify --bootstrap` 给账号一个 cross-signing 身份,并用它签桥自己那台设备 —— 别的客户端认的就是这道签名。密钥在这里生成,写进 {path}(0600),服务端只见公钥。\n",
  "verify.bootstrap.plan": "步骤\n  1. 本地生成 master / self-signing / user-signing 三把密钥\n  2. 私钥先落盘 {path}(0600)—— 在任何东西离开这台机器之前\n  3. 上传(POST /keys/device_signing/upload,服务端只认 PUT 就换 PUT)\n  4. 用 self-signing key 签 {count} 台设备\n  5. 推签名(POST /keys/signatures/upload)\n",
  "verify.bootstrap.dryRun": "\n--dry-run:什么都没上传。要上传的是:\n{payload}\n",
  "verify.bootstrap.uiaaNeeded": "\n这步上传服务端要 user-interactive auth(可用:{types})。用 --password-file <0600 的路径>,或者在能输密码的终端里跑。\n",
  "verify.bootstrap.passwordPrompt": "{userId} 的密码(输入不回显): ",
  "verify.bootstrap.uploadFailedKept": "密钥包留在 {path}:什么都没上传,账号保持原样。修好原因后重跑 `verify --bootstrap --force`,或者删掉那个文件从头再来。\n",
  "verify.bootstrap.identityUploaded": "  身份已上传({method})\n",
  "verify.bootstrap.deviceSigned": "  设备 {deviceId} 已签名\n",
  "verify.bootstrap.signatureRejected": "  ❌ {deviceId}:{error}\n",
  "verify.bootstrap.saved": "  密钥已存到 {path}(0600)\n",
  "verify.bootstrap.bundleWriteFailed": "❌ 密钥包写不进 {path}:{error}\n什么都没上传 —— 私钥存不下的身份,既用不了也重置不了。\n",
  "verify.bootstrap.bundleBackup": "  旧密钥包已留底到 {path}\n",
  "verify.bootstrap.bundleBackupFailed": "❌ --force 会替换 {path},而复制到 {backup} 失败:{error}\n什么都没上传,什么都没改。\n",
  "verify.bootstrap.forcePrompt": "⚠️  --force 会重置 cross-signing 身份:这个账号现有的身份将被替换,所有已验证过它的设备都要重新验证,现有密钥包会被覆盖(留底一份到 {backup})。\n输入 yes 继续: ",
  "verify.bootstrap.forceNeedsTerminal": "❌ --force 需要一个 yes,而这里没有终端可以问。请回到终端里跑,实在没有别的办法再加 --yes。\n",
  "verify.bootstrap.forceNotConfirmed": "已取消 —— 现有身份与密钥包都没有动。\n",

  "verify.bootstrap.backUp": "\n请把这份文件备份。丢了它就再也签不出新东西,下次 bootstrap 时别的客户端会看到身份被重置。\n",
  "verify.bootstrap.bundleExists": "❌ {path} 已经有一份密钥包;再上传一次会让它描述的那个身份变成孤儿。\n",
  "verify.bootstrap.identityExists": "❌ 这个账号已经有 cross-signing 身份({keyId})。bootstrap 只负责创建;重置身份请在你平时做验证的客户端里谨慎操作。\n",
  "verify.bootstrap.selfCheckFailed": "❌ 自检没过:{part} 的签名对自己的公钥验不过。什么都没上传。\n",
  "verify.bootstrap.cancelled": "已取消 —— 没有上传任何东西。\n",
  "verify.bootstrap.done": "\n好了 —— Element 通常要等一会儿(有时要重开)才会把设备显示成已验证。\n",
  "verify.bootstrap.noDevices": "❌ 这个账号没有公布任何设备,没有可签的东西 —— 先把桥登录一次(启动时它才生成设备密钥)。\n",
  "verify.bootstrap.noSuchDevice": "❌ 这个账号上没有设备 {deviceId}。已知:{known}。\n",
  "verify.bootstrap.passwordFilePermissive": "⚠️  {path} 同组或其他用户可读(mode {mode})—— 请 chmod 600,否则这个密码等同于公开\n",
  "verify.bootstrap.passwordFileUnreadable": "❌ 读不到 {path} —— 给一个你读得了的文件(并保持 0600)。",
  "verify.usage.badFlag": "❌ `pi-courier verify` 不认 {flag}。可用:--json、--bootstrap、--dry-run、--force、--sign [设备…]、--device <id>、--password-file <路径>。",
  "verify.usage.flagTakesNoValue": "❌ {flag} 不带值 —— 请把 `=` 和它后面的内容一起去掉。",
  "verify.usage.missingValue": "❌ {flag} 需要一个值,例如 `{flag} <值>`。",
  "verify.usage.unexpectedArgument": "❌ 多余参数 {argument} —— `pi-courier verify` 不收裸参数(设备 id 要跟在 --sign 后面)。",
  "verify.sign.usage": "\n用 {path} 里的 self-signing key 给设备签名。\n",
  "verify.sign.alreadySigned": "  设备 {deviceId} 早已签过 —— 什么都不做\n",
  "verify.sign.summary": "\n签成 {signed} 台,{already} 台本来就签着,{failed} 台失败。\n",
  "verify.sign.noBundle": "❌ {path} 没有密钥包 —— 先跑一次 `pi-courier verify --bootstrap` 生成身份。\n",
  "verify.sign.bundleIncomplete": "❌ {path} 里没有可用的 self-signing key,签不出任何东西。\n",
  "cli.enable.nodeTooOld": "⚠️  当前 Node 版本为 v{version},pi 的 undici 需要 Node >= 21。建议用 nvm 安装 v24 后重新执行本命令。",
  "cli.enable.unitWritten": "📝 已写入 {path}",
  "cli.enable.failed": "❌ 服务未能启用(unit 文件已写入,但 systemd 操作失败: {steps})。",
  "cli.enable.ok": "✅ 服务已启用并启动(开机自启)。",
  "cli.enable.logsHint": "   日志: journalctl --user -u {unit} -f",
  "cli.systemctl.failed": "❌ systemctl {args} 失败(退出码 {status})",
  "cli.service.notInstalled": "❌ 服务未安装。先运行 `pi-courier enable` 安装。",
  "cli.service.unsupportedPlatform":
    "❌ 服务管理子命令({cmd})目前仅支持 Linux(systemd)。Windows 上请前台运行 `pi-courier run`;开机自启用任务计划程序或 NSSM 包一层,详见 README 的 Windows 章节。",
  "cli.service.statusFailed": "⚠️ 服务状态查询失败(退出码 {status})——以下为 journald 历史日志,不代表服务当前在运行。",
  "cli.service.singleProjectNoFilter": "❌ 当前为单工程模式,日志不区分项目(多工程模式才打项目标签)。",
  "cli.service.stopMarkerFailed": "⚠️ 无法写人工停止标记({path});若看门狗在运行,服务停止后可能被重新拉起。",
  "cli.disable.notInstalled": "❌ 服务未安装(unit 文件不存在)。",
  "cli.disable.keptUnit": "ℹ️ unit 文件已保留,修复环境后可再次 `pi-courier disable` 或直接 `pi-courier enable`。",
  "cli.disable.ok": "✅ 服务已停止并卸载。以后要恢复:`pi-courier enable`(配置不受影响)。",
  "cli.update.stopping": "🛑 停止服务…",
  "cli.update.npmUpgrade": "🔄 通过 npm 升级 pi-courier …",
  "cli.update.gitUpgrade": "🔄 更新 pi-courier(git)…",
  "cli.update.cmdFailed": "❌ {cmd} 失败:{status}",
  "cli.update.restartingTask": "🔄 重启 pi-courier 计划任务以加载新版本…",
  "cli.update.wasInactiveTask": "ℹ️ 更新前桥未在运行,未自动启动。要启动:运行 pi-courier 计划任务,或重启电脑。",
  "cli.update.manualRestartTask": "ℹ️ 未能自动重启(pi-courier 计划任务不存在或已禁用):请手动重启该计划任务,或重启电脑以加载新版本。",
  "cli.update.nativeMissing": "❌ 升级后未找到 E2EE 原生库(.node)。请勿启动服务;检查网络/代理后重试,或手动运行 node scripts/ensure-crypto-native.mjs。",
  "update.nativeBindingMissing": "❌ 升级后未找到 E2EE 原生库(.node):{path}。旧进程继续运行;确认依赖完整后再重启。",
  "cli.update.serviceSkipped": "ℹ️ 非 Linux 平台:跳过 systemd 服务检查(本机无 systemctl),直接升级。",
  "cli.update.restarting": "🔄 重新启动服务…",
  "cli.update.restarted": "✅ 服务已重新启动。",
  "cli.update.wasInactive": "\nℹ️  更新前服务未运行,已跳过启动。",
  "cli.update.startHint": "   如需启动服务: pi-courier start",
  "cli.update.done": "\n✅ 更新完成。",
  "hint.bus.ownerMismatch": "💡 检测到 XDG_RUNTIME_DIR={dir}(属主 uid {owner})指向其他用户的会话总线,而当前用户是 uid {euid}。",
  "hint.bus.connectFailed": "💡 未能连接到当前用户的 systemd 会话总线(XDG_RUNTIME_DIR={dir})。",
  "hint.bus.unset": "未设置",
  "hint.bus.unsetWithParens": "(未设置)",
  "hint.bus.tail1": "   常见原因:用 `su <用户>`(不带 -)切换用户时继承了原用户的环境,或当前 shell 缺少完整登录会话。",
  "hint.bus.tail2": "   解决:export XDG_RUNTIME_DIR=/run/user/$(id -u) 后重试,或改用 `su - <用户>` 重新切换;",
  "hint.bus.tail3": "   若 /run/user/$(id -u) 不存在,请以该用户登录一次,或由 root 执行 loginctl enable-linger <用户>。",

  // ── startup(语言配置可见性;语言功能自身的一部分,破例双语)─────────
  // 配置文件路径一律经 {path} 插值(spec #258 票03):Linux 的 configDir 已迁
  // ~/.config/pi-courier,文案不再硬编码 ~/.pi,由调用方注入布局解析值。
  "startup.language.system":
    "language: {locale}(检测自系统 locale;如需固定,请在 {path} 配置 \"language\" 或设 PI_LANGUAGE)",
  "startup.language.default":
    "language: {locale}(默认值;如需固定,请在 {path} 配置 \"language\" 或设 PI_LANGUAGE)",
  "startup.pairingNotice": "🔐 配对码 @{username}: {code}(2 分钟内有效,发给该用户用于配对)",
  "startup.workdirSaved": "工作目录: {workdir}(已保存到 {path},改配置后重启即生效)",
  "startup.cryptoDeviceMismatch": "   → 本地加密存储与 token 的设备身份不一致(换过 token / 重登过)。",
  "startup.cryptoResetHint": "     解法:删除加密存储后重启 — rm -rf {path} && pi-courier restart",
  "startup.otkMismatch": "   → 服务器端 device 的 one-time key 记账与本地不一致。",
  "startup.otkResetHint": "     解法:重跑 `pi-courier setup`,在\"保留现有 token?\"处输 n 换新 token(新设备=服务器干净)。",

  // ── proxy(出网代理,spec #201 票 #202)───────────────────────────────
  "proxy.active":
    "🌐 出网代理: {proxy}(来源: {source};修改 {path} 后重启生效)",
  "proxy.unsupportedScheme":
    "❌ 代理 \"{value}\"(来源: {origin})当前版本不支持 —— 仅支持 http/https 代理,请改用 http:// 或 https:// 开头的地址",

  // ── workflow(工作流进度活卡)────────────────────────────────────────
  "workflow.icon.running": "▶️",
  "workflow.icon.paused": "⏸",
  "workflow.icon.stopped": "🛑",
  "workflow.icon.finished": "✅",
  "workflow.icon.error": "❌",
  "workflow.agentStatus.running": "运行中",
  "workflow.agentStatus.done": "完成",
  "workflow.agentStatus.skipped": "跳过",
  "workflow.agentStatus.error": "出错",
  "workflow.card.title": "{icon} 工作流 {name} · 阶段 {done}/{total} · {tokens}{cost}",
  "workflow.phase.done": "✅ {phase}",
  "workflow.phase.current": "⏳ {phase}",
  "workflow.phase.pending": "○ {phase}",
  "workflow.agent.header": "| 子任务 | 阶段 | 状态 | Tokens |\n|---|---|---|---|",
  "workflow.agent.row": "| {label} | {phase} | {status} | {tokens} |",
  "workflow.agent.collapsed": "…(另有 {count} 个子任务已完成)",
  "workflow.result": "**结果:** {result}",
  "workflow.control.hint": "💡 可直接用自然语言操控工作流(如「暂停」「继续」「停止」)。",
  "workflow.card.superseded": "⚠️ 上一个工作流已中断(未到终态);继续运行的工作流将另起新卡。",

  // ── migration(旧布局自动迁移,spec #258 票02/issue #260)─────────────
  "migration.moved": "🚚 旧布局迁移:{label}:{from} → {to}",
  "migration.movedCrossVolume": "🚚 旧布局迁移(跨卷,已回退为复制):{label}:{from} → {to}",
  "migration.bothExist":
    "⚠️ {label} 新旧并存,以新家为准;旧文件原样保留:{from}(确认新家无误后可手动清理)",
  "migration.lockRemoved": "🧹 旧单实例锁已清理(无进程持有):{path};新锁会在新位置按需重建",
  "migration.lockRemoveFailed": "⚠️ 旧单实例锁清理失败(不阻塞启动,保留原样):{path}:{message}",
  "migration.lockKeptLive":
    "⚠️ 旧单实例锁仍有进程持有,已保留:{path}(确认无其他实例在跑后可手动删除)",
  "migration.itemFailed": "⚠️ 旧布局迁移失败:{label} {from} → {to}:{message}(启动将中止,避免旧数据被冷落)",
  "migration.failedAbort": "❌ 旧布局迁移失败 {count} 项({labels});为避免新家路径创建后旧数据被永久冷落,本次启动已停止。请修复后重试。",
  "migration.oldCleanupFailed":
    "⚠️ {label} 已复制到新家 {to},但清理旧文件 {from} 失败:{message}(下次启动按新旧并存处理)",
  "migration.tmpCleanupFailed":
    "⚠️ {label} 迁移失败后清理临时件 {tmp} 也失败:{message}(残件留存不影响下次启动重试)",
  "migration.summary":
    "✅ 旧布局迁移完成:{moved} 项搬移,{skipped} 项已在新家,{conflicts} 项新旧并存,{failed} 项失败",

  // ── doctor(本地体检,spec #337)────────────────────────────────────
  "doctor.reportHeader": "pi-courier doctor v{version} — {date}({platform})",
  "doctor.offlineNote": "⏭️ --offline:网络检查已整组跳过",
  "doctor.noChecks": "(本版本未装配检查项 —— 骨架运行)",
  "doctor.nextStep": "下一步: {cmd}",
  "doctor.degraded": "无法确认:{reason}",
  "doctor.crashed": "❌ doctor 自身崩溃(退出码 2),请附上以下信息报障: {message}",
  "doctor.summary": "汇总: {ok} ✅ · {warn} ⚠️ · {fail} ❌ · {skip} ⏭️",
  "doctor.unknownArg": "❌ 无法识别的参数「{arg}」。doctor 只认 --fix / --json / --offline。",
  "doctor.group.A": "A · 安装完整性",
  "doctor.group.B": "B · pi 解析链",
  "doctor.group.C": "C · pi-courier 配置",
  "doctor.group.D": "D · 状态与目录",
  "doctor.group.E": "E · 网络",
  "doctor.group.F": "F · 服务(systemd)",
  "doctor.group.G": "G · 磁盘",
  "doctor.group.H": "H · pi 侧文件(只读)",

  // ── doctor B 组(pi 解析链,spec #337 票 #339)──────────────────────
  "doctor.b1.notConfigured": "未配置 cliPath —— 走自动发现(见 B2)",
  "doctor.b1.ok": "配置里的 cliPath 存在",
  "doctor.b1.stale": "配置里的 pi 路径失效:{path}",
  "doctor.b2.ok": "pi CLI 自动发现成功",
  "doctor.b2.dead": "自动发现解析到的 pi 入口不存在",
  "doctor.b2.missing": "找不到可用的 pi CLI(自动发现失败)",
  "doctor.b2.skipConfigured": "cliPath 已配置,桥不走自动发现",
  "doctor.b3.ok": "pi 版本满足 Node 引擎要求",
  "doctor.b3.detail": "pi@{version},engines.node {engines}",
  "doctor.b3.gate": "pi@{version} 不满足当前 Node 的引擎要求",
  "doctor.b3.notPi": "入口不是可识别的 pi 包,引擎门不适用",
  "doctor.b3.noEntry": "没有已解析的 pi 入口,引擎门不适用",
  "doctor.b4.ok": "Node 版本满足 pi-courier 要求",
  "doctor.b4.detail": "当前 {running},{required}(来自 pi-courier 的 engines.node)",
  "doctor.b4.old": "Node {running} 低于 pi-courier 要求 {required}",
  "doctor.b4.unparsable": "无法确认:engines 形态「{range}」解析不了,跳过 Node 版本门",
  "doctor.confirmPrompt": "修复以上 {count} 项安全项?[Y/n]",
  "doctor.fix.aborted": "已跳过修复(未确认)。报告保持原样,可随时再跑。",
  "doctor.fix.collectFailed": "无法加载修复模块(安装可能不完整),已跳过修复: {message}",
  "doctor.fix.removeStaleCliPath": "删除配置里失效的 cliPath(桥回退自动发现)",
  "doctor.fix.envCliPath": "cliPath 由环境变量 PI_CLI_PATH 覆盖,doctor 无法修复环境变量;请清除或修正 PI_CLI_PATH 后重跑",
  "doctor.fix.applied": "✅ 已修复 {id}: {summary}",
  "doctor.fix.noop": "ℹ️ {id} 无需改动(已是目标状态): {summary}",
  "doctor.fix.failed": "❌ {id} 修复失败: {message}",
  "doctor.fix.backup": "配置已备份: {path}",
  "doctor.fix.backupFailed": "无法备份配置 {path},已放弃修复(宁不修,不可无备份改写)",
  "doctor.fix.configUnparsable": "配置 {path} 不是合法 JSON,已放弃修复(请先手工修复或跑 setup)",
  "doctor.fix.configUnreadable": "无法读取配置 {path}:{message},已放弃修复(该项 ❌ 保持,请先恢复文件权限)",

  // ── doctor C 组(pi-courier 配置,spec #337 票 #340)────────────────
  "doctor.c1.missing": "配置文件缺失(尚未跑过 setup)",
  "doctor.c.notDirectory": "路径不是目录: {path}(需要目录;请移走该文件或改用目录)",
  "doctor.c1.ok": "配置文件存在且为合法 JSON",
  "doctor.c1.corrupt": "配置文件不是合法 JSON",
  "doctor.c1.corruptNext": "手工修复该文件,或从同名 .broken 备份恢复;确认前不要重启桥",
  "doctor.c2.ok": "关键字段类型全部合法",
  "doctor.c2.bad": "配置里 {count} 个字段类型不对",
  "doctor.c2.gotType": "实际为 {type}",
  "doctor.c2.next": "按字段修正类型(字符串加引号、列表用 []);不确定就先跑 pi-courier setup",
  "doctor.c2.skipCorrupt": "配置不是合法 JSON,字段类型检查跳过(见 C1)",
  "doctor.c3.ok": "配置文件权限符合 0600 契约",
  "doctor.c3.loose": "配置文件权限过松({mode}),应为 0600",
  "doctor.c3.win32": "无法确认:Windows 不表达 POSIX 文件权限,0600/0700 检查不适用",
  "doctor.c3.noFile": "配置文件不存在,权限检查跳过(见 C1)",
  "doctor.c4.ok": "工作目录存在且可写",
  "doctor.c4.missing": "工作目录缺失,请创建或跑 setup(doctor 绝不代建)",
  "doctor.c4.unwritable": "工作目录存在但不可写",
  "doctor.c4.defaultOk": "默认项目根目录存在且可写",
  "doctor.c4.defaultMissing": "未配置 workdir,默认项目根目录尚不存在(首次跑桥时会自动创建)",
  "doctor.c4.projectNoDir": "项目条目缺 workdir({room})",
  "doctor.c5.ok": "代理配置合法(来源: {source})",
  "doctor.c5.invalid": "代理配置非法(启动时同样会被拒绝)",
  "doctor.c5.next": "改用 http:// 或 https:// 代理,或留空直连",
  "doctor.c5.none": "未配置代理,直连",
  "doctor.c6.ok": "会话目录存在且可写",
  "doctor.c6.missing": "会话目录缺失(pi 的 --session-dir 落盘会失败)",
  "doctor.c6.unwritable": "会话目录存在但不可写",
  "doctor.c6.unset": "未配置 sessionDir,走 pi 默认(~/.pi/agent/sessions)",

  // ── doctor D 组(状态与目录,spec #337 票 #340)────────────────────
  "doctor.d.dirOk": "自管目录存在且权限符合 0700 契约",
  "doctor.d.dirMissing": "自管目录缺失:{dir}",
  "doctor.d.dirNotDirectory": "路径不是目录:{dir}(需要目录)",
  "doctor.d.dirLoose": "自管目录权限过松({mode}):{dir},应为 0700",
  "doctor.d.dirWin32Perm": "无法确认:Windows 不表达 POSIX 目录权限(存在性已确认)",
  "doctor.d.lockFree": "无单实例锁(空闲)",
  "doctor.d.lockHeld": "单实例锁由活进程持有(桥在运行)",
  "doctor.d.lockStale": "陈旧单实例锁(持有进程已不在):{path}",
  "doctor.d.markerFree": "无人工停止标记",
  "doctor.d.markerStale": "人工停止标记残留:{path}(看门狗不会拉起服务)",
  "doctor.d.markerHint": "若是无意留下的(如上一次 stop 后没再启动),--fix 可清除;有意停止请保留",
  "doctor.d.pendingFree": "无 pending-update 残留",
  "doctor.d.pendingStale": "pending-update 回执残留(v{from} → v{to},重启后会被消费)",
  "doctor.d.pendingMalformed": "pending-update.json 存在但内容畸形",
  "doctor.d.legacyFree": "无旧布局残留",
  "doctor.d.legacyRemnants": "旧布局残留 {count} 项(旧桥 ≤1.3.0 的数据还在 ~/.pi 下)",
  "doctor.d.legacyNext": "重启 pi-courier 会自动迁移(幂等、单项失败只警告);确认新家无误前旧文件不会删",

  // ── doctor C/D 修复动作 ──────────────────────────────────────────────
  "doctor.fix.chmodConfig": "配置文件权限收紧为 0600",
  "doctor.fix.selfManagedDir": "自管目录就位(缺失则创建、过松则收紧为 0700): {dir}",
  "doctor.fix.removeStaleLock": "删除陈旧单实例锁: {path}",
  "doctor.fix.notDirectory": "路径 {dir} 不是目录,无法按目录修复;请先移走该文件",
  "doctor.fix.lockNowLive": "锁已被活进程持有,按活锁保留(不偷活锁)",
  "doctor.fix.clearManualStop": "清除人工停止标记残留: {path}",
  "doctor.fix.clearPendingUpdate": "清除 pending-update 回执残留: {path}",

  // ── doctor A/G/H 组(安装完整性/磁盘/pi 侧,spec #337 票 #341)────────
  "doctor.a1.ok": "关键运行时文件齐全(dist 入口、package.json、scripts、deploy)",
  "doctor.a1.missing": "安装不完整:缺失 {count} 个关键文件/目录(疑似半更新)",
  "doctor.a2.ok": "peer 包可解析(pi-ai、pi-coding-agent)",
  "doctor.a2.detail": "pi-coding-agent@{version}",
  "doctor.a2.missing": "peer 包缺失或版本过低({count} 项)",
  "doctor.a2.rootUnresolvable": "包根解析失败: {root}",
  "doctor.a3.ok": "版本号可读且与包根 package.json 一致",
  "doctor.a3.missing": "读不到自身版本号(疑似 dist 缺失/错位,半更新)",
  "doctor.a3.mismatch": "版本不一致:运行读取 {readout},包根 package.json 为 {pkgVersion}",
  "doctor.a3.helperDown": "version helper 加载失败",
  "doctor.a4.ok": "crypto 原生库(.node)存在",
  "doctor.a4.missing": "crypto 原生库缺失(E2EE 不可用)",
  "doctor.a4.skip": "无法确认:native binding 检查不可用",
  "doctor.g.ok": "磁盘剩余 {free} MB,高于软阈值 {threshold} MB",
  "doctor.g.nearSoft": "磁盘剩余 {free} MB,已低于软阈值 {threshold} MB(硬阈值 {hard} MB)—— 请清理空间",
  "doctor.g.belowHard": "磁盘剩余 {free} MB,低于硬阈值 {threshold} MB —— 运行中的桥会硬退",
  "doctor.g.unreadable": "无法确认:磁盘剩余空间读不到({path})",
  "doctor.g.next": "清理磁盘空间(如 journalctl --vacuum-size=100M、docker system prune)",
  "doctor.h.agentDirOk": "pi agent 目录解析成功",
  "doctor.h.agentDirEmpty": "pi agent 目录解析结果为空",
  "doctor.h.engineGate": "无法确认:当前 Node 不满足 pi 包引擎要求,跳过 pi 侧检查(见 B3)",
  "doctor.h.fileOk": "{file}: 存在且为合法 JSON",
  "doctor.h.fileAbsent": "{file}: 不存在(用 pi 默认)",
  "doctor.h.fileBroken": "{file}: 存在但不是合法 JSON",
  "doctor.h.jsonOk": "pi 侧 settings/auth/models 全部合法可读",
  "doctor.h.jsonWarn": "pi 侧部分配置文件损坏(pi 有内置默认,能跑但有降级)",
  "doctor.h.jsonFail": "pi 侧凭据文件(auth.json)损坏",
  "doctor.h.credentialOk": "已配置凭据",
  "doctor.h.providers": "provider: {providers}",
  "doctor.h.modelOk": "未配置凭据,但 settings.json 配置了默认模型",
  "doctor.h.loginHint": "pi  # 在 pi 里登录 provider(/login 或 pi dev 流程)",
  "doctor.h.noCredentialNoModel": "未发现凭据与默认模型(pi 无法调用模型)",

  // ── doctor E/F 组(网络/服务,spec #337 票 #342)────────────────────
  "doctor.e.timeout": "查不出来: {what} 超过 {seconds} 秒无响应(网络慢不误报成配置坏)",
  "doctor.e.whoami.name": "Matrix whoami",
  "doctor.e.whoami.ok": "Matrix 凭据有效",
  "doctor.e.whoami.unconfigured": "未配置 Matrix 凭据(未跑 setup),whoami 跳过",
  "doctor.e.whoami.rejected": "Matrix 凭据被 homeserver 拒绝(HTTP {status})",
  "doctor.e.whoami.serverError": "homeserver 错误(HTTP {status}),凭据有效性查不出来",
  "doctor.e.whoami.unreachable": "无法连接 homeserver(whoami 发不出去)",
  "doctor.e.homeserver.name": "homeserver 可达性探测",
  "doctor.e.homeserver.unconfigured": "无法确认:未配置 homeserver",
  "doctor.e.homeserver.ok": "homeserver 可达",
  "doctor.e.homeserver.unreachable": "homeserver 不可达",
  "doctor.e.homeserver.serverError": "homeserver 应答异常(HTTP {status})",
  "doctor.e.homeserver.next": "检查 homeserver 地址与网络(代理/防火墙)",
  "doctor.e.proxy.name": "代理可达性探测",
  "doctor.e.proxy.none": "未配置代理,直连",
  "doctor.e.proxy.ok": "代理可达",
  "doctor.e.proxy.unreachable": "代理不可达: {proxy}",
  "doctor.e.proxy.invalid": "代理配置非法(见 C5)",
  "doctor.f.notLinux": "无法确认:服务组仅适用于 Linux(systemd);Windows 用任务计划程序部署",
  "doctor.f.systemctlUnavailable": "无法执行 systemctl: {message}(systemd --user 不可用/无 lingering,本组跳过)",
  "doctor.f.startHint": "pi-courier start  # 若是有意停止,忽略本项(残留标记见 D4)",
  "doctor.f.unitMissing": "systemd unit 未安装: {unit}",
  "doctor.f.unitDisabled": "systemd unit 存在但未启用自启: {unit}",
  "doctor.f.unitEnabled": "systemd unit 已启用",
  "doctor.f.active": "服务运行中(active)",
  "doctor.f.inactive": "服务未运行(inactive)",
  "doctor.f.nodeOk": "unit 钉的 node 与当前运行路径一致",
  "doctor.f.nodeDrift": "unit 钉的 node 路径已漂移(node 升级后 unit 仍指向旧路径)",
  "doctor.f.nodeDriftDetail": "unit: {unit} / 当前: {current}",
  "doctor.f.nodeNoUnit": "unit 未安装,node 路径对比跳过(见 F1)",
  "doctor.f.nodeUnparsable": "无法确认:unit 里没有可解析的 ExecStart",
  "control.error.badRequest": "请求格式不正确",
  "control.error.notFound": "未知的控制口路径",
  "control.error.unauthorized": "控制令牌无效",
  "control.error.notReady": "桥尚未连接 Matrix,暂时不能发送",
  "control.error.notEnabled": "发文件能力未启用(未配置 Matrix)",
  "control.error.unknownTarget": "无法确定目标房间: {target}",
  "control.error.currentTargetHint": "如果用户要发到别处,请用 --to <项目名>。",
  "control.error.availableProjects": "可用项目: {projects}",
  "control.error.roomIdNotAllowed": "v1 只支持三类目标：当前聊天、项目名、受信用户 MXID；不接受房间 ID 或别名",
  "control.error.dmFailed": "无法找到或创建与 {user} 的私聊: {message}",
  "control.error.targetNotJoined": "bot 不在目标房间: {room}",
  "control.error.untrustedUser": "不是受信用户: {user}",
  "control.error.fileNotFound": "文件不存在: {path}",
  "control.error.fileNotRegular": "只能发送普通文件: {path}",
  "control.error.fileForbidden": "这个文件不允许发送: {path}",
  "control.error.fileTooLarge": "文件超过上限({max} MB): {path}",
  "control.error.tooManyFiles": "一次最多发送 {max} 个文件",
  "control.error.captionTooLong": "说明文字最多 {max} 个字符",
  "control.error.e2eeUnavailable": "加密房间的加密组件不可用,已拒绝发送",
  "control.error.sendFailed": "发送失败: {message}",
  "control.cli.sent": "已发送 {name}({size} 字节)→ {eventId}",
  "control.cli.failed": "发送失败 [{code}]: {message}",
  "control.cli.noBridge": "桥未运行,或当前环境拿不到控制口地址与令牌",
  "control.cli.usage": `用法: pi-courier send --file <路径> [--file <路径> ...] [--caption <说明>] [--to current|<项目名>|@user:server] [--json]

  不给 --to 时发到当前聊天;--to <项目名> 发到该项目房;--to @user:server 发到受信用户私聊。
  手动使用时(没有桥注入的环境变量)会读取状态目录里的控制口文件。`,
} as const;

export type MessageKey = keyof typeof zh;
export default zh;
