/**
 * 群聊房间的启用模式(房间授权门的唯一开关;解析与判定的家见
 * `src/auth/challenge-auth.ts`)。四档语义互相独立,新增一档只需改那里:
 * - `all`:所有成员的任何消息;
 * - `mentions`:只接被 @ 的消息(任何成员,含陌生人);
 * - `mentions-trusted`:只接「被 @ 且来自受信成员」的消息 —— 即 mentions 与
 *   trusted-only 的交集:公共频道里陌生人 @ 不动,自己人也要 @ 才动;
 * - `trusted-only`:只接收信成员的消息(不必被 @)。
 */
export type ChannelMode = "all" | "mentions" | "mentions-trusted" | "trusted-only";

/**
 * Saved attachment reference (issue #66 票1): the transport has already
 * downloaded the bytes to disk before the message enters the router —
 * the path is absolute and readable by the pi subprocess.
 */
export interface MessageAttachment {
  /** Absolute path of the saved file */
  path: string;
  /** Sanitized original filename (hash prefix + safe body) */
  filename: string;
  /** Size in bytes */
  bytes: number;
}

/**
 * 消息载荷判别联合(spec #72 票1/C3):一份消息只可能是四种之一,互斥由构造
 * 保证——不再依赖"这些可选字段不能同时出现"的注释约定。
 */
export type MessagePayload =
  /** 普通文本(含引用摘录——只有文本消息才携带对更早消息的回复语境) */
  | { kind: "text"; text: string; quoted?: { username: string; excerpt: string } }
  /** 附件已落盘,路径待 router 注入下一条 prompt */
  | { kind: "media"; saved: MessageAttachment[] }
  /** 附件处理失败(下载/解密/超限),reason 已是可直接回执的文案 */
  | { kind: "mediaError"; reason: string }
  /** 有 body 但不认识的非文本类型(如 m.location),礼貌提示路径 */
  | { kind: "unsupported"; msgtype: string };

/**
 * External message received from a messenger transport
 */
export interface ExternalMessage {
  /** Unique chat/channel identifier */
  chatId: string;
  /** Transport type (telegram, whatsapp, etc) */
  transport: string;
  /** Sender username */
  username: string;
  /** Sender user ID */
  userId: string;
  /** Message timestamp */
  timestamp: Date;
  /** Unique message identifier */
  messageId: string;
  /** Is this a group/channel message? */
  isGroupChat: boolean;
  /** Was the bot mentioned? (for group chats) */
  wasMentioned?: boolean;
  /**
   * 离线积压标记(issue #113 离线收件箱):true = 本条来自重启/断线窗口的
   * 同步回放,且台账确认从未受理过。router 据此缓冲并征询,不直接执行。
   * 只在 transport 的积压路径上置位;实时消息与「执行」后的再注入都不带。
   */
  replayed?: boolean;
  /** 载荷(spec #72 票1/C3):文本、附件、附件失败或不支持类型,四选一 */
  payload: MessagePayload;
  /**
   * 机器发起标记(spec #401):"schedule" = 定时任务到点注入。
   *
   * 它走的是与人类消息**完全相同**的授权段 —— 消息带的是创建者的
   * userId/username,所以一个任务永远超不过提出它的人(没有授权旁路)。
   * 存在的理由:让需要被 @ 才触发的房间模式能认出「这房间自己要的
   * 这次运行」,也让审计能把它记成机器发起而不是有人打了字。
   */
  origin?: "schedule";
}

/**
 * Configuration for pi-courier
 */
export interface MsgBridgeConfig {
  matrix?: {
    homeserverUrl: string;
    accessToken: string;
    encryption?: boolean;
  };
  /**
   * 离线收件箱(issue #113):重启/断线窗口里收到的、台账确认没处理过的
   * 消息怎么办。
   * - "confirm"(默认):按房间汇总发征询,回「执行」按序处理 /「忽略」丢弃;
   * - "auto":启动收敛后发一条告知,随即按序执行;
   * - "off":行为与 0.4.0 逐字节一致(stale 一律丢弃,不查台账不征询)。
   */
  inbox?: {
    mode?: "confirm" | "auto" | "off";
  };
  /** 交接卡(issue #122):/new 前自动 TL;DR。onNew 默认关 —— 自动出卡是
   *  一次真实模型调用,成本敏感用户零成本升级路径就是不开它。 */
  recap?: {
    onNew?: boolean;
  };
  auth?: {
    trustedUsers?: string[];
    /** 访客档(issue #120):能对话、碰不了危险命令。MXID,格式与
     *  trustedUsers 同;v1 手编配置 + 重启生效(与 projects 字段同策略)。 */
    guestUsers?: string[];
    adminUserId?: string;
    channels?: Record<string, { enabled: boolean; mode: ChannelMode }>;
  };
  hideToolCalls?: boolean;
  /**
   * 回复末尾状态脚注(status-footer):缺省开启 —— 终答末尾附一行
   * 「📂 工作目录 · 📜 上下文占用 · 🤖 模型·思考等级」。true = 整段不附
   * (工具循环中间消息本就不挂,此处只影响终答);取数与拼接口径不变,
   * 只是不再出站拼接。
   */
  hideStatusFooter?: boolean;
  /**
   * 终答点名提问人(mentionAsker,spec #364):缺省关。开启后每条终答的
   * 首片行首附提问人的 `@user:server`,并带 MSC3089 `m.mentions.user_ids`
   * —— 后者才是客户端发通知的依据。多房共用一个 pi 会话时,点名的始终是
   * 本回合的提问者(replyTarget.userId)。
   */
  mentionAsker?: boolean;
  /**
   * Outgoing handle matching (mentionHandles, docs/specs/mention-handles.md):
   * default off. When on, the bridge scans a final answer for hand-written
   * handles (`@claude`, `@ada:example.org`) outside code, matches each against
   * the members of the room the answer goes to, and prepends every person it
   * recognised as `@user:server` — beside the asker mention, in the same first
   * chunk, with the same MSC3089 `m.mentions.user_ids`. A handle that matches
   * nobody, or matches two people, is left as plain text.
   */
  mentionHandles?: boolean;
  /**
   * 已读回执(readReceipts,docs/specs/read-receipts.md):**缺省开**。开启后
   * 桥在受理一条消息(过了授权门、真的要看它)时把本房读序标到那条事件,
   * 发送方的客户端因此显示「已读」—— 与 typing 同族:一个说「它在动」,
   * 一个说它看到了哪条。false = 从不发回执(房间里的读序不再动)。
   */
  readReceipts?: boolean;
  /**
   * 空回合提示(notifyEmptyTurn,spec #364 后续):**缺省开**。一个回合没有产出
   * 任何文本(上下文耗尽、模型只出思考)时,房间默认什么都看不见 —— 与「被忽略」
   * 无法区分,提问者只好以为桥死了。开启后发一行提示。false = 恢复静默。
   * 用户主动 /stop 的回合永远静默,与本开关无关。
   */
  notifyEmptyTurn?: boolean;
  /**
   * 工具循环中间回合聚合(issue #235):默认开启 —— 中间回合不再逐条刷屏,
   * 而是聚合进同一张「工作中」的活卡持续就地刷新(Matrix MSC2676 消息编辑),
   * 终答回合仍是独立新消息。false = 完全旁路,与旧版逐条发送逐字节一致。
   */
  aggregateToolTurns?: boolean;
  /**
   * 工作流进度活卡:默认开启 —— dwf 进度快照聚合进一张活卡就地刷新;
   * false = 完全旁路,不消费 dwf 进度事件。
   */
  workflowProgressCard?: boolean;
  /** 活卡就地编辑节流间隔(毫秒,默认 3000)。 */
  workflowProgressCardThrottleMs?: number;
  autoConnect?: boolean;
  showWidget?: boolean;
  debug?: boolean;
  /** pi 的工作目录(pi 子进程的 cwd;`--workdir` 参数优先) */
  workdir?: string;
  /**
   * 实例名/机器名(可选):用于区分多台部署。默认取 os.hostname()。
   * 管理房间名与首聊说明会带上它,方便跨机识别"哪个账号/哪台机器"。
   */
  instanceName?: string;
  /**
   * 多工程模式(默认 false = 单工程简单模式)。
   * - false:一个账号 ↔ 一个 pi;所有房间直接连默认 workdir,不做管理房间/项目房间,/pmctl 不可用。
   * - true:启用多项目(管理房间、项目房间隔离、/pmctl、实例名)。
   * 用 /multiproject on|off 切换(改配置,重启生效)。
   */
  multiProject?: boolean;
  /** pi 会话存储目录(对应 pi 的 --session-dir) */
  sessionDir?: string;
  /** 显式指定 pi 的 cli.js 路径(默认:PI_CLI_PATH → which pi → 本地 node_modules) */
  cliPath?: string;
  /** 日志级别:debug | info | warn | error(默认 info;`pi-courier logs --level debug` 可查看全量) */
  logLevel?: string;
  /**
   * 固定设备 ID(仅密码登录适用):重跑 setup 时复用同一个设备,
   * 避免换 token 后设备身份变化导致 M_BAD_JSON / 历史密钥丢失。
   * 由 setup 生成并持久化;删除此字段可重新生成(新设备身份)。
   */
  deviceId?: string;
  /**
   * 多项目映射:房间 ID → 项目配置(名称 + 工作目录)。
   * 每个映射的房间独立跑一个 pi 进程(独立 cwd/会话/bash 环境)。
   * 未映射的私聊(DM/管理房间)走默认 workdir。
   */
  projects?: Record<string, ProjectConfig>;
  /**
   * 模型降级链(issue #121):连续 N 轮 turn 彻底失败(pi auto-retry 耗尽后
   * 仍 error,默认 2)时按序自动切换的备用模型,`provider/id` 形式(与
   * /model 参数同语法)。空/缺省 = 功能关,行为与旧版逐字节一致。
   * 项目房可用 projects[].fallbacks 覆盖全局链(项目链优先)。
   */
  modelFallbacks?: string[];
  /**
   * 已初始化为"项目管理"房间的 DM 房间 ID 列表(幂等标记,
   * 避免重启后重复改名/重复发送使用说明)。
   */
  managementRooms?: string[];
  /**
   * 协作模式配置(spec #299):多 bot 跨部署协作的安全默认与簿记。
   */
  collab?: {
    /**
     * 兼容开关:多项目模式下未映射群聊回落默认项目(1.6.x 旧行为)。
     * 默认 false = 陌生群不接活,并向管理房发一次认领提示(票02)。
     * 升级说明须写明此项(1.6.x 依赖"拉 bot 进任意群即接活"的部署打开它)。
     */
    allowUnknownRoomFallback?: boolean;
    /** 已发过认领提示的陌生房间(同房不重复刷,spec #299 票02)。 */
    unknownNotifiedRooms?: string[];
    /** 已拒绝认领的「房间|仓库地址」键(任务3 场景测试:拒绝后同房同 URL
     *  不再发卡;URL 后补/变更(mv 重探)则允许重新发卡)。 */
    claimRejectedKeys?: string[];
    /** 待认领的协作邀请(spec #299 票04):管理房确认卡背后的持久簿记,
     *  重启不丢 —— /pmctl claim 按 index 确认/拒绝。 */
    pendingClaims?: PendingClaim[];
  };
  /**
   * 空间套(风景)版本簿记(spec #84 分套记账):落后于 space-identity.ts 的
   * AVATAR_SET_VERSION.space 时,启动自愈把空间套管辖的房间一次性无条件
   * 刷成新图(此后恢复"只补缺不覆盖")。缺省视为未迁移——含只带旧
   * avatarPoolVersion 的 0.1.49 及更早部署。
   */
  spaceAvatarVersion?: number;
  /**
   * 房间套(小屋,含管理房间专属图)版本簿记:语义同 spaceAvatarVersion,
   * 管辖范围为项目房间与管理房间。
   */
  roomAvatarVersion?: number;
  /**
   * agent 套(bot 账号 profile 头像)版本簿记(spec #84 分套记账):落后于
   * space-identity.ts 的 AVATAR_SET_VERSION.agent 时,启动自愈无条件设置
   * bot 头像(不论当前头像是谁设的),成功后记账,此后恢复"只补缺不覆盖"。
   * 缺省视为未迁移。
   */
  agentAvatarVersion?: number;
  /**
   * 自定义空间头像的图片路径(spec #84 v5 用户覆盖):配置后启动自愈按
   * 「配置即期望状态」维护空间头像——图片内容(sha256)或房间当前头像与
   * 簿记不符时重新上传覆盖,而非「只补缺」。缺省 = 走内置图池。
   * 路径支持 ~ 展开与相对 ~/.pi/ 的相对路径;格式按扩展名识别
   * (png/jpg/jpeg/webp/gif)。文件缺失/上传失败时 warn 并回落内置图池逻辑。
   */
  spaceAvatar?: string;
  /** 自定义 bot 头像的图片路径:语义同 spaceAvatar,作用于 bot 账号
   * profile 头像(本字段配置后无条件维护,盖过 agent 套的「只补缺」)。 */
  botAvatar?: string;
  /**
   * 自定义头像簿记:空间头像最近一次上传的内容指纹与 mxc URL。
   * 内部字段,由启动自愈维护,勿手编。
   */
  spaceAvatarRef?: AvatarCustomRef;
  /** 自定义头像簿记:bot profile 头像的指纹与 mxc URL。内部字段,勿手编。 */
  botAvatarRef?: AvatarCustomRef;
  /**
   * 自定义头像簿记:项目房间 roomId → 最近一次上传的指纹与 mxc URL。
   * 内部字段,由启动自愈维护,勿手编;仅对配置了 projects[].avatar 的房间记账。
   */
  roomAvatarRefs?: Record<string, AvatarCustomRef>;
  /**
   * Element 空间(Space)组织视图——把本实例创建的房间收纳进一个私有空间,
   * 便于在 Element 中管理。空间本身仍是展示层;信任用户的房间权限
   * (自动管理员,见 #42)由统一补权负责,与是否挂入空间无关。
   */
  space?: SpaceConfig;
  /**
   * 信任用户自动管理员(#42)的提权簿记:曾被实际从低于管理员提升为
   * PL 100 的命名空间用户 ID(去重)。后续撤销/降权(票3)以它圈定范围。
   * 注意:旧特例(/pmctl new 仅提升发起人)时代产生的管理员不在簿记,
   * 这是文档写明的存量包袱。
   */
  powerElevatedUsers?: string[];
  /**
   * 扩展 UI 提问(issue #54)的兜底超时(分钟,默认 10)。扩展经 RPC 发起的
   * confirm/select/input/editor 悬置超过该时长后,courier 代答 cancelled
   * 并在房间通知。上游对 select/confirm/input 可能自带更短 timeout(二者
   * 不冲突);editor 上游无超时,此项是唯一保证。不进 setup 向导。
   */
  extensionUiTimeoutMinutes?: number;
  /**
   * 界面语言(issue #83):zh | en。缺省时回落链接管:PI_LANGUAGE 环境变量
   * > 本字段 > 系统 locale(LC_ALL > LC_MESSAGES > LANG,zh* → zh) > en。
   * setup 向导首问并写入;运行中不热切换,重启生效。
   */
  language?: "zh" | "en";
  /**
   * bash 回帖输出截断上限(字符;`!`/`!!`//`/bash` 共用,默认 30000)。
   * Matrix 单事件硬上限 64KB,配置值超过 65536 按 65536 钳制 —— 再大回帖
   * 也会被 homeserver 拒。非正数/非有限数视为缺省。不进 setup 向导,
   * 手编配置 + 重启生效(与 extensionUiTimeoutMinutes 同策略)。
   */
  bashOutputLimit?: number;
  /**
   * 工具调用行里每个参数值的展示上限(字符,默认 100,硬顶 500)。
   * 超过硬顶按 500 使用(超限值被忽略);小于 1、非有限数回落默认,大于
   * 等于 1 的小数向下取整。逐条回复与聚合活卡共用同一上限。不进 setup
   * 向导,手编配置 + 重启生效(与 bashOutputLimit 同策略)。
   */
  toolCallArgLimit?: number;
  /**
   * `!`/`!!`//`/bash` 的执行等待上限(分钟,默认 10)。走自管应答通道
   * (spec #218 票 #220):不经上游 send() 的 30s 写死超时,长命令(构建/
   * 安装/长测试)不再被误报失败。到点后命令被放弃并报超时(含已等待时长)。
   * 非正数/非有限数/亚分钟小数(<1,floor 后成 0ms 立即假超时)视为缺省。
   * 不进 setup 向导,手编配置 + 重启生效。
   */
  bashTimeoutMinutes?: number;
  /**
   * Matrix 附件输入(issue #66):媒体事件的下载落盘配置。
   * directory 缺省 ~/.pi/pi-courier/attachments;maxMb 缺省 10。
   */
  attachments?: {
    /** 附件保存根目录(绝对路径;按房间分子目录) */
    directory?: string;
    /** 单个附件大小上限(MB) */
    maxMb?: number;
  };
  /**
   * 出网代理(spec #201 票 #202):代理 URL,当前版本仅支持
   * http:// 与 https:// 形态。配置优先:未填写时回落认标准环境变量
   * (HTTPS_PROXY/https_proxy、HTTP_PROXY/http_proxy,大小写均认)。
   * 优先级与 scheme 校验统一由 src/proxy.ts 的 resolveProxySettings 解释,
   * 手编错误(如 socks5://)在启动解析时即报错停下(双语提示)。
   */
  proxy?: string;
  /**
   * 出网代理豁免列表(spec #201 票 #202):不经代理直连的目标(主机名、
   * 域名后缀、IP/网段),透传给各消费方(request / undici)按各自惯例
   * 解释,桥不做自己的匹配逻辑。仅在代理生效时有意义;未填写即无豁免
   * (以配置为准,不回落环境变量 NO_PROXY)。
   */
  noProxy?: string[];
  /**
   * 进程韧性配置段(spec #247 票02):心跳、水位、拉起等自愈参数。每条
   * 默认值单点解释在 config.ts 派生函数族,缺省/非法值回落默认,手编配置
   * + 重启生效(与 bashTimeoutMinutes 同策略)。看门狗侧的「多久算死」
   * 过期秒刻意不在本段 —— 单点归属看门狗脚本常量(spec #247 L2 决策,
   * 文档与脚本注释互指换算关系)。
   */
  resilience?: {
    /**
     * 心跳写入间隔(秒,默认 30):桥内周期自检 tick 的节拍,也是看门狗
     * 过期秒的换算基线(默认 180 秒 = 6 × 30)。非正数/非有限数视为缺省。
     */
    heartbeatIntervalSeconds?: number;
    /**
     * 磁盘软阈值(MB,默认 2048):剩余空间跌破发恰好一条告警(状态翻转
     * 去重,回升发恢复)。恒被钳在硬阈值之上(手编倒挂时按硬阈值 +1)。
     */
    diskSoftMb?: number;
    /**
     * 磁盘硬阈值(MB,默认 512):低于即退出 —— 启动期只写死因日志即退
     * (先行于一切网络接线,不发管理房留言);运行期沿「留言 + 非零码
     * 优雅退出」链。非正数/非有限数视为缺省。
     */
    diskHardMb?: number;
    /**
     * 堆告警百分比(默认 80):heapUsed 占堆上限比例超限发一条告警
     * (状态翻转去重)。钳制到 [1, 100]。
     */
    heapAlertPercent?: number;
    /**
     * pi RPC 子进程自动拉起上限(默认 5,spec #247 票05):连续意外崩溃
     * 达上限后停止自动拉起并向管理房告警,人工 /reload 成功后清零重新
     * 武装。非正数/非有限数视为缺省。
     */
    rpcRespawnLimit?: number;
  };
}

/**
 * 项目条目(issue #119):workdir 之外,项目可记住自己的运行时默认值。
 * 预设只在进程(懒)启动/重启握手完成后应用一次 —— "开机默认,不是锁定",
 * 此后的 /model、/thinking 手动切换不受干扰,直到下一次重启回到预设。
 */
/** 自定义头像簿记条目:最近一次上传的内容指纹(sha256,hex)与 mxc URL。 */
export interface AvatarCustomRef {
  sha256: string;
  mxc: string;
}

export interface ProjectConfig {
  name?: string;
  workdir: string;
  /** 每房会话目录(spec #299 票01):绑定事件(/pmctl new、mv)时解析并
   *  持久化的绝对路径;缺省 = 旧条目,spawn 走键序启发式回退。 */
  sessionDir?: string;
  /** 房间绑定模式(spec #299 票04):guest = 经认领流绑定(客座,仅 @触发
   *  —— 触发面在票05 落地);缺省 = owner(自建,行为与 1.6.x 一致)。 */
  mode?: "owner" | "guest";
  /**
   * Path guard on this room's own pi instance (docs/specs/path-guard.md).
   * true = the instance loads the guard extension with this workdir as its
   * root, so tool calls reaching outside are refused, AND the workdir belongs
   * to this room alone: no second guarded room may bind the same directory.
   * Absent/false = an ordinary project binding (shared directories allowed,
   * no guard). Setting it restarts the instance — the root is fixed at spawn.
   */
  guard?: boolean;
  /** 房间级工具流三态(spec #299 票06):auto=按房间类型(owner 开、guest
   *  关)/ on|off=强制覆盖;缺省 auto。/toggletools <auto|on|off> 在项目房内切换。 */
  showToolCalls?: "auto" | "on" | "off";
  /** 预设模型,`provider/id`(与 /model 参数同语法;裸 id 按可用模型列表解析) */
  model?: string;
  /** 预设思考级别:off|minimal|low|medium|high|xhigh|max(缺省回落全局现状) */
  thinkingLevel?: string;
  /** 项目降级链(issue #121):覆盖全局 modelFallbacks;条目须为 `provider/id` */
  fallbacks?: string[];
  /** 自定义项目房间头像的图片路径(语义同 spaceAvatar,仅本房间生效)。 */
  avatar?: string;
}

/** 待认领的协作邀请条目(spec #299 票04):一张管理房确认卡对应一条。 */
export interface PendingClaim {
  /** 发出邀请的 Matrix 房间(认领成功后即绑定为 guest 项目房)。 */
  roomId: string;
  /** 房间元数据里的仓库地址(卡片展示 + clone 依据;必有值)。 */
  url: string;
  /** 元数据里的项目名。 */
  projectName: string;
  /** 邀请落簿时间(ms)。 */
  at: number;
}

/** @see MsgBridgeConfig.space */
export interface SpaceConfig {
  /** 启用开关(仅多项目模式生效;由 setup 写入)。 */
  enabled?: boolean;
  /** 已创建空间的房间 ID(幂等标记;缺省 = 尚未创建,启动时懒创建,
   *  失败降级为无空间模式并在下次启动重试)。 */
  roomId?: string;
  /** 已向其发出过空间邀请的命名空间用户 ID(含已拒绝者)——
   *  每人只邀请一次,不重复打扰;未入列的信任用户由启动自愈补邀。 */
  invitedUsers?: string[];
  /** 已向其发出过管理房间邀请的命名空间用户 ID(含已拒绝者)——与
   *  invitedUsers 同构:每人只邀请一次;未入列的信任用户由启动自愈补邀。
   *  仅空间模式使用;降级模式的认养管理 DM 不向任何人发邀请。 */
  managementInvitedUsers?: string[];
}

/**
 * Where a reply goes: which chat, over which transport (message I/O), and
 * who prompted. RoomBindings attach one of these per pi process.
 */
export interface ReplyTarget {
  chatId: string;
  transport: string;
  username: string;
  /**
   * 提问人在传输层的稳定身份(Matrix = MXID,`@user:server`)。点名终答
   * (spec #364)用它发起 `m.mentions`,所以这里存的是**原始 ID**,不带
   * 认证层的 `matrix:` 前缀。可选:没有可点名身份的传输就不点名。
   */
  userId?: string;
}

/**
 * 出站消息的可选附加项,经 `sendReply` 透传给 transport。目前只有点名一项;
 * 没有附加项时调用方一律不传(现有调用点逐字节不变)。
 */
export interface SendOptions {
  /** MSC3089 结构化点名名单(Matrix = MXID 列表)—— 通知的依据就在这里,
   *  正文里的 `@user:server` 只是给人看的那一半。 */
  mentionUserIds?: string[];
}

/**
 * Transport connection status
 */
export interface TransportStatus {
  type: string;
  connected: boolean;
  error?: string;
}
