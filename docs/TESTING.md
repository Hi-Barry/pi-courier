# 测试指南（pi-courier）

> 面向贡献者。CI 定义在 `.github/workflows/ci.yml`；本文件只写“测试怎么隔离、怎么排查”。
> 背景事故：v1.9.0 的 `router-livecard` 夹具漏传内存 store，一次 `vitest run` 覆盖了真实
> `~/.config/pi-courier/pi-courier.json`；详见 `docs/specs/383-test-config-write-guard.md`。

## 1. 常用命令

```bash
npm test                                  # 全量（CI 用这一条）
npx vitest run tests/router-livecard.test.ts   # 单文件
npm run lint                              # biome check src/
npm run typecheck                         # tsc --noEmit + tsconfig.test.json
npm run build                             # clean-dist + tsc
```

宣称“全绿”前必须原样跑 `package.json` 里的四条命令，不要用管道吃掉退出码。

## 2. 配置与文件隔离（最重要）

**铁律：测试绝不写真实 `configPath`。**

安全写法，按优先级：

1. **用 `makeRouterFixture()` 的默认 store**：它已经是内存 store。只有需要断言 store 内容时才显式传 `store`，且必须自己给内存 persist。
2. **自己建内存 store**：`new ConfigStore(initial, () => {})`。
3. **确实要验证落盘**：先把布局钉进临时目录，再写：

```ts
const layout = resolveLayout({ platform: process.platform, homedir: tmpDir, env: {} });
config.setRuntimeLayoutForTests(layout, tmpDir);
```

危险写法（v1.9.0 事故的根源）：

```ts
// 默认 persist = 真实 saveConfig；一旦 update() 就写真实配置
const store = new ConfigStore({ workflowProgressCardThrottleMs: 1 });
store.update({ aggregateToolTurns: false });
```

### 运行时守卫

`src/config.ts` 的 `assertConfigWriteAllowed()` 会在 Vitest 进程里拦截“未钉布局且命中进程原本配置路径”的写入：

- `saveConfig()` 直接抛错；
- `ConfigStore.update()` 对“未注入 persist”的 store 先抛错，不会被容错分支吞成 warn。

看到 `Refusing to write the real user config from a test` 时，**修夹具**（补 `() => {}` 或钉布局），不要为了消错把真实路径 pin 到测试里。

### `vi.doMock("os")` 在 CI 不可靠

GitHub runner 上，`vi.doMock("os")` / `vi.doMock("node:os")` 对 `src/config` 内部 import 不生效，`os.homedir()` 仍读真实 HOME。历史上有 5 个测试因此一直在写 runner 的 `/home/runner/.config`。

需要临时家目录的测试，统一用 `setRuntimeLayoutForTests(...)` 显式钉布局；只在“不会触发 config 写入”的模块上用 os mock。

## 3. CI 配置哨兵

CI 在 `npm test` 前后执行：

```bash
node scripts/ci-config-sentinel.mjs seed    # 写哨兵到真实 configPath
npm test
node scripts/ci-config-sentinel.mjs verify  # 校验字节未变
```

- `verify` 用 `if: always()`，测试失败时也会给出哨兵结论。
- 本地验证必须用一次性 HOME（脚本拒绝覆盖已存在的真实配置）：

```bash
V=$(mktemp -d)
HOME=$V node scripts/ci-config-sentinel.mjs seed
HOME=$V npm test
HOME=$V node scripts/ci-config-sentinel.mjs verify
```

- 哨兵失败只输出路径/大小/哈希，不打印配置内容（避免公开 CI 日志泄漏凭据）。
- 哨兵测试本身在 `tests/ci-config-sentinel.test.ts`。

## 4. 测试布局与约定

- `tests/setup.ts` 把 i18n 锚到 `zh`；断言值以 zh 表为准。
- `tests/helpers.ts`：router/fixture/project manager 等共享桩；新增共享夹具放这里。
- Windows 无法表达 POSIX 权限语义的用例用 `it.skipIf(process.platform === "win32")`。
- 属性测试用 `fast-check`（见 `tests/router-livecard.test.ts` 的随机序列用例）。
- 纯函数优先直接测；需要 mock 时选最高层的缝（Router/MatrixClient/execFile），不要 mock 内部实现细节。

## 5. 失败排查

| 现象 | 先查什么 |
| --- | --- |
| `Refusing to write the real user config from a test` | 哪个测试构造了默认 persist 的 `ConfigStore` 并调了 `update()`；补 `() => {}` 或钉临时布局 |
| CI 哨兵 `FAIL config file changed` | 同上；本地用一次性 HOME 复跑，定位写入者 |
| CI Windows 红、Linux 绿 | 是否断言 POSIX mode、路径分隔符、`vi.doMock('os')` |
| 本地 `doctor.test.ts` 动态 import 偶发失败 | 已知本机环境问题，与配置写入无关；先确认该用例单独复跑是否稳定 |

## 6. 相关文档

- 事故与守卫：`docs/specs/383-test-config-write-guard.md`
- 本次加固：`docs/specs/retro-test-env-hardening.md`
- 发版：`docs/RELEASE.md`
- 历史测试记录：`docs/DEVELOPMENT.md` §5.3