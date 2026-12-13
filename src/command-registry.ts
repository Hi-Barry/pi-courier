/**
 * 命令登记表(架构候选3):**受限命令**的策略位——访客禁用与敏感审计面
 * ——集中一处,router 的审计接线与 guest-policy 的裁决都由此派生,新增
 * 命令登记一次。纯数据 + 纯函数、零 import:auth 与 rpc 两侧都能安全依赖
 * (command-map 因引用 admin-commands 与 auth 相连,当年 guest-policy 只好
 * 复制正则靠快照钉等价——本模块落地后创可贴退役)。
 *
 * 语义备忘:
 *  - 本表只登记需要「blocked」的命令;/abort=/stop 这类别名各自成条
 *    (裁决按输入词命中,回执礼貌)。未登记的命令默认放行——放行侧是
 *    文档化语义、无判定逻辑,只读命令清单见下方 GUEST_READ_ONLY_DOC。
 *    加新命令先问:访客碰它会不会影响共享状态?会就登记 blocked。
 *  - auditEvent 只记「命令本身即敏感动作」的面(/bash /bashstop /reload);
 *    清队等由命令层按真实语义上报的走 router 的 audit 缝,不经本表。
 *    handled=false 的未识别斜杠不落账(规则归 router 的 slashCommands 阶段)。
 *  - 审计事件名的词汇表归 audit-log 的 AUDIT_EVENTS;本表存字符串,由测试
 *    钉住「表内事件名 ∈ AUDIT_EVENTS 值集」,防止两处漂移。
 */

/** 加新命令三步(#358 统一登记点):
 *  1. 在下方登记表落一条(name/guest/auditEvent/stage)—— 访客档与审计面
 *     在此声明,管线归属(stage)也在此声明;
 *  2. 处理器写在该 stage 的归属地:pmctl/login 族在 rpc/command-dispatch.ts,
 *     会话命令族在 command-map 的 case,管理面在 admin-commands;
 *  3. i18n 双表加文案(zh 为键集基准),契约测试(command-registry-stages)
 *     会钉 stage 与真实管线一致。
 */

/** bang 触发规则(与 pi TUI 的 !/!! 同源):1~2 个全/半角感叹号 + 空白 +
 *  非空命令。单一持有:command-map 的 parseBangCommand 与 guest-policy 的
 *  裁决都从这里取。 */
export const BANG_COMMAND = /^([!！]{1,2})\s+(\S.*)$/;

/** /pmctl 前缀(单一持有:访客裁决按前缀拦整族 —— 审计工程批 票19)。 */
export const PMCTL_COMMAND = "/pmctl";

/** 管线命令族的阶段名(封闭联合;契约测试钉住与真实管线一致,#358)。 */
export type CommandPipelineStage =
  | "pmctl"
  | "login"
  | "adminCommands"
  | "groupEnable"
  | "roomToolsToggle"
  | "multiproject"
  | "slashCommands";

export interface CommandPolicy {
  /** 主名(小写含斜杠)。 */
  name: string;
  /** 访客档:blocked = 桥侧硬拦;未列出的命令默认放行。 */
  guest?: "blocked";
  /** 命令经 slashCommands 落账的审计事件名;缺省不落账。 */
  auditEvent?: string;
  /** 管线归属(#358):这条命令由哪个阶段认领。双归属(如 /enable 群内走
   *  groupEnable、DM 走 adminCommands;/toggletools 项目房走 roomToolsToggle、
   *  DM 走 adminCommands)标注 preAuth 主路径,注释说明双面。 */
  stage?: CommandPipelineStage;
}

/** 登记表主数据。条目顺序按域分组(与 #120 票面清单同序),判定用查表。 */
export const COMMAND_REGISTRY: readonly CommandPolicy[] = [
  // shell 执行(访客禁 + 敏感审计)
  { name: "/bash", guest: "blocked", auditEvent: "bash.exec", stage: "slashCommands" },
  { name: "/bashstop", guest: "blocked", auditEvent: "bash.stop", stage: "slashCommands" },
  // 项目管理(访客禁;/pmctl 前缀族由裁决函数按前缀拦,不入表)
  { name: "/pmctl", guest: "blocked", stage: "pmctl" },
  { name: "/newproject", guest: "blocked", stage: "pmctl" },
  { name: "/projects", guest: "blocked", stage: "pmctl" },
  // 认证(访客禁)
  { name: "/login", guest: "blocked", stage: "login" },
  { name: "/logout", guest: "blocked", stage: "login" },
  { name: "/auth", guest: "blocked", stage: "login" },
  // 生命周期(访客禁;reload 另是敏感审计面;/update 是桥自更新的敏感审计面)
  { name: "/reload", guest: "blocked", auditEvent: "reload", stage: "slashCommands" },
  { name: "/update", guest: "blocked", auditEvent: "update", stage: "slashCommands" },
  { name: "/stop", guest: "blocked", stage: "slashCommands" },
  { name: "/abort", guest: "blocked", stage: "slashCommands" },
  { name: "/interrupt", guest: "blocked", stage: "slashCommands" },
  { name: "/enable", guest: "blocked", stage: "groupEnable" },
  { name: "/disable", guest: "blocked", stage: "adminCommands" },
  { name: "/switch", guest: "blocked", stage: "slashCommands" },
  { name: "/multiproject", guest: "blocked", stage: "multiproject" },
  // 名单与显示(访客禁)
  { name: "/trusted", guest: "blocked", stage: "adminCommands" },
  { name: "/revoke", guest: "blocked", stage: "adminCommands" },
  { name: "/toggletools", guest: "blocked", stage: "roomToolsToggle" },
  // 全局显示偏好(DM 管理面):项目房内无覆盖 —— 脚注只挂终答,逐房开关
  // 没有意义(与 hideToolCalls 的房级覆盖不同)。
  { name: "/togglefooter", guest: "blocked", stage: "adminCommands" },
  // 同样是全局显示/通知偏好(spec #364):它改变的是「谁被通知」,所以
  // 访客一样硬拦 —— 别人不能替房间打开对他的点名。
  { name: "/togglemention", guest: "blocked", stage: "adminCommands" },
  // 同一开关的另一半:它把答案里点到的人真的 @ 出去(spec mention-handles.md)。
  // 未登记的命令对访客是放行的,所以漏一行就等于给访客开了点名。
  { name: "/toggletags", guest: "blocked", stage: "adminCommands" },
  // 已读回执同属这一族(spec:read-receipts.md):它说的是「谁的消息被读了」,
  // 同样轮不到访客来定。
  { name: "/togglereads", guest: "blocked", stage: "adminCommands" },
  // 主动外发(访客禁)
  { name: "/remind", guest: "blocked", stage: "slashCommands" },
  // 导出会话(访客禁:路径由调用方给,pi 侧直接 writeFileSync —— 访客不得
  // 借它覆盖任意可写文件,也不得把会话内容写到 guard 根之外)。
  { name: "/export", guest: "blocked", stage: "slashCommands" },
  // 定时任务(spec #401,访客禁:一次触发就是以创建者身份往房间会话里
  // 注入一段提示词 —— 比 /remind 重得多,访客不得代房间定节奏)。
  { name: "/schedule", guest: "blocked", stage: "slashCommands" },
  // MCP 服务器管理(spec #246,访客禁:配 MCP = 给 agent 加工具/外发通道,
  // add 还能带 --env 密钥)。审计不经本表 —— 事件按真实结果由命令层经
  // ctx.audit 缝上报(mcp.add/remove/login/logout),这里只拦访客。
  { name: "/mcp", guest: "blocked", stage: "slashCommands" },
  // 会话镜像(访客禁:动共享会话)
  { name: "/attach", guest: "blocked", stage: "slashCommands" },
  { name: "/detach", guest: "blocked", stage: "slashCommands" },
  // 会话与代理状态(访客禁:全部动共享会话/代理运行状态,#156 按表头
  // 既定登记规则补齐;这些命令由 pi 会话侧消费,桥只拦访客)
  { name: "/new", guest: "blocked", stage: "slashCommands" },
  { name: "/clear", guest: "blocked", stage: "slashCommands" },
  { name: "/compact", guest: "blocked", stage: "slashCommands" },
  { name: "/model", guest: "blocked", stage: "slashCommands" },
  { name: "/thinking", guest: "blocked", stage: "slashCommands" },
  { name: "/cyclemodel", guest: "blocked", stage: "slashCommands" },
  { name: "/cyclethinking", guest: "blocked", stage: "slashCommands" },
  { name: "/autocompact", guest: "blocked", stage: "slashCommands" },
  { name: "/autoretry", guest: "blocked", stage: "slashCommands" },
  { name: "/name", guest: "blocked", stage: "slashCommands" },
];

/** 只读命令清单(纯文档,无判定语义:未登记命令一律默认放行)。快照测试
 *  钉住;/find(#118)与 /recap(#122)这类只读命令落地即在此列。 */
export const GUEST_READ_ONLY_DOC: readonly string[] = [
  "/help",
  // Aliases for the same listing: Element Web intercepts `/help` in its composer,
  // so a room cannot always reach it by that name.
  "/commands",
  "/pi-help",
  "/status",
  "/cost",
  "/models",
  "/sessions",
  "/last",
  "/queue",
  "/find",
  "/recap",
];

/** 查表:命令主名(小写含斜杠)→ 策略位;未登记返回 undefined(默认放行、
 *  不审计)。入参自防御归一化(去空白 + 小写):本函数是访客黑名单的
 *  判定底座,调用方忘记归一化也不能变成 fail-open 面。 */
export function commandPolicy(name: string): CommandPolicy | undefined {
  const normalized = name.trim().toLowerCase();
  return COMMAND_REGISTRY.find((c) => c.name === normalized);
}
