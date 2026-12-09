# 发版清单（pi-courier）

> 以 1.9.0 / 1.9.1 的实际流程为准。所有命令在仓库根执行。
> 铁律：`master` 只做发版合并；禁止 squash / rebase / force；保留完整历史与作者署名。

## 0. 前置检查

- `develop` CI 双平台绿；本地工作区干净。
- 决定版本号：修 Bug `patch`，向后兼容功能 `minor`，破坏性变更 `major`。
- 确认 npm 登录：`npm whoami`（当前发布账号 `barryfan2045`）。
- `git fetch --all --tags`；确认 `master` 与 `origin/master` 一致。

## 1. 合并 develop → master

```bash
git checkout master
git pull --ff-only
git merge --no-ff develop -m "发版合并 x.y.z:<一句话主题>"
```

- 用 merge commit，不要 squash。
- 合并信息写清本次发布的主要改动与相关 PR/issue。

## 2. 四门禁（原样跑）

```bash
npm run lint
npm run typecheck
npm run build
npm test
```

- 不要用管道吞退出码；任一条失败就停，回到 develop 修。
- 唯一例外：`tests/doctor.test.ts` 的已知本机动态 import 偶发失败。必须同时满足“CI 双平台绿”且“该用例单独复跑仍能复现为环境问题”，才记录后继续；其他失败一律阻塞发版。
- Windows 相关修复要等 CI 双平台绿再发。

## 3. 版本提交 + tag

```bash
npm version patch -m "发版 x.y.z:<一句话主题>"
# 或 minor / major
```

- `npm version` 会更新 `package.json` / `package-lock.json`、提交并打 annotated tag `vx.y.z`。
- 确认 tag 指向版本提交：`git tag --points-at HEAD`。

## 4. 推送

```bash
git push origin master
git push origin vx.y.z
```

- 推送 master 属于发版动作，必须已获得用户批准。

## 5. 发布到 npm

```bash
npm publish
```

- `prepare` 会重新 build；`postinstall` / `ensure-crypto-native.mjs` 的脚本行为见“常见坑”。
- 记录输出里的 `shasum` 与文件数，下一步要核对。

## 6. 校验 registry（CDN 有延迟）

`npm publish` 返回成功不代表立刻可拉取；1.9.0 / 1.9.1 都出现过几分钟的旧版本。

```bash
# 轮询直到版本可见（最多约 10 分钟）
for i in $(seq 1 60); do
  v=$(npm view pi-courier@x.y.z version 2>/dev/null)
  [ "$v" = "x.y.z" ] && break
  sleep 10
done

npm view pi-courier version dist-tags --json
npm view pi-courier@x.y.z dist.shasum dist.tarball --json
```

用 `npm pack` 验证 tarball 可拉取且哈希一致：

```bash
D=$(mktemp -d)
cd "$D"
npm pack pi-courier@x.y.z
sha1sum pi-courier-x.y.z.tgz   # 应等于 dist.shasum
```

## 7. develop 快进同步

```bash
git checkout develop
git merge --ff-only master
git push origin develop
```

- 发版提交必须进入 develop，避免下次发版重复版本号。

## 8. 收尾

- 关闭本次发布包含的 issue，评论里写 npm 版本、tag、shasum、升级命令。
- GitHub Release 默认不做；用户明确要求才创建。
- 记录任何发布期发现（npm 11 allow-scripts、registry 延迟等）到本文件或 issue。

## 9. 生产升级（可选，按用户授权）

1. **备份配置并记录哈希**：

   ```bash
   sha256sum ~/.config/pi-courier/pi-courier.json
   cp -p .../pi-courier.json .../pi-courier.json.bak-<版本>-<时间>
   ```

   Windows：`Copy-Item` + `Get-FileHash`（0600/ACL 按平台实际能力）。

2. **优先安装已校验的 tarball**，保证生产与发布产物是同一份字节：

   ```bash
   npm i -g /path/to/pi-courier-x.y.z.tgz --no-audit --no-fund
   ```

3. **npm 11 会拦依赖的 install scripts**：安装后检查 crypto 原生库，缺了就执行：

   ```bash
   node <prefix>/lib/node_modules/pi-courier/scripts/ensure-crypto-native.mjs
   ```

4. **重启服务**并确认日志：Matrix connected + E2EE enabled + pi RPC ready。
5. **回归**：把生产配置复制到临时 HOME 的**相同相对路径**，用这个临时 HOME 跑全量测试，并校验副本哈希不变；**绝不对生产文件直接跑测试**。
6. **备份去留问用户**；确认升级稳定后再删。

## 10. 常见坑

- **npm 11 allow-scripts**：`pi-courier`、`@matrix-org/matrix-sdk-crypto-nodejs` 的 postinstall 会被拦；用 `ensure-crypto-native.mjs` 从缓存恢复并校验 sha256。
- **Windows 安装超时/截断**：网络慢时 `npm i -g` 可能超时，留下 5.5MB 的截断 `.node`，启动报 `ERR_DLOPEN_FAILED: not a valid Win32 application`；重新跑 `ensure-crypto-native.mjs`，不要手动拷贝。
- **registry 旧版本**：按第 6 节轮询，不要因为 `npm view` 还是旧版就重复 publish。
- **Windows EPERM 清理失败**：旧进程占用旧原生库时 npm 会留下 `.pi-courier-*` 临时目录；先停进程再清理，确认不再被占用。
- **本地 `doctor.test.ts` 动态 import 偶发失败**：已记录为本机环境问题；先确认 CI 双平台绿、该用例单独复跑仍能复现，才记录继续，否则按门禁失败处理。
- **配置被测试改写**：见 `docs/TESTING.md`；先查夹具，不要直接改生产配置。

## 11. 相关文档

- 测试隔离与 CI 哨兵：`docs/TESTING.md`
- 配置写入守卫：`docs/specs/383-test-config-write-guard.md`
- 发布历史与版本演进：`docs/DEVELOPMENT.md` §15