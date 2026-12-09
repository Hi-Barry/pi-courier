---
name: matrix-send-files
description: 用户要求把本地文件发到 Matrix（当前聊天、某个项目房或受信用户私聊）时使用。一次可以发多个文件，并带一句说明。
---

# matrix-send-files

当用户说「把 xxx 发给我」「发到 <项目> 项目房」「私聊发我」时，用桥提供的命令把文件交出去：

```bash
pi-courier send --file <路径> [--file <路径> ...] [--caption "<说明>"] [--to <项目名|@user:server>] [--json]
```

规则：

- 不给 `--to` = 发到当前聊天。
- `--to <项目名>` = 该项目房；项目名就是 `/pmctl status` 里显示的名字。
- `--to @user:server` = 受信用户的私聊；非受信用户会被拒绝。
- 一次最多 20 个文件；每个文件不超过部署配置的上限（默认 10MB）。要发目录请先打包。
- `~` 指桥的家目录；桥日志的绝对路径在环境变量 `PI_COURIER_LOG_PATH` 里。
- 失败时把 `--json` 输出里的 `error.message` 原样告诉用户，不要声称已经发送。
- 永远不要读取 `~/.pi/pi-courier.json`、`~/.pi/agent/auth.json` 或安装目录里的凭据；不要自己登录 Matrix，也不要 grep 安装包。
