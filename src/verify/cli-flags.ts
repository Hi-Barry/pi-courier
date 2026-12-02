/**
 * `pi-courier verify` 的参数判定(spec:verify-device.md)。
 *
 * 单拎出来只为一条理由:cli.ts 一被 import 就跑 main(),测试进不去。而被静默
 * 忽略的选项比报错更坏 —— 有人敲 `--sign` 时它还只是「读一遍报告」,看上去
 * 像是执行了签名 —— 所以每个 `--…` 都要被真正解析:认识、带对值、并被消费。
 */

/**
 * 布尔开关 → 它们要写的字段。
 *
 * 这是一张表而不是 `name.slice(2)`:后者把 `--dry-run` 写进 `args["dry-run"]`,
 * `args.dryRun` 保持 false,于是 `verify --bootstrap --dry-run` 做的是**真的**
 * bootstrap —— 文档写着「什么都不上传」,账号却把身份发布出去了。表加
 * `satisfies` 之后,一个映射不到已声明字段的开关在编译期就过不去。
 */
const VERIFY_BOOLEAN_FLAGS = {
  "--json": "json",
  "--bootstrap": "bootstrap",
  "--dry-run": "dryRun",
  "--force": "force",
  "--yes": "yes",
  "--sign": "sign"
} as const satisfies Record<string, keyof VerifyArgs>;
/** `--sign` 特殊:它还要吞掉后面的设备 id。 */
const SIGN_FLAG = "--sign";
/** 带值的选项:值可以为空吗?都不行 —— 空值就是打漏了。 */
const VERIFY_VALUE_FLAGS = new Set(["--device", "--password-file"]);

export interface VerifyArgs {
  json: boolean;
  bootstrap: boolean;
  dryRun: boolean;
  force: boolean;
  /** `--yes`:无人值守地承认 `--force` 的后果。 */
  yes: boolean;
  sign: boolean;
  /** `--sign` 后面的设备 id(位置参数,到下一个 `--…` 为止)。 */
  deviceIds: string[];
  device: string | null;
  passwordFile: string | null;
}

export type VerifyParse = { ok: true; args: VerifyArgs } | { ok: false; error: VerifyUsageError };

export type VerifyUsageError =
  | { key: "verify.usage.badFlag"; flag: string }
  | { key: "verify.usage.flagTakesNoValue"; flag: string }
  | { key: "verify.usage.missingValue"; flag: string }
  | { key: "verify.usage.unexpectedArgument"; argument: string };

/**
 * Parse the whole argument vector.
 *
 * Every flag is either a boolean or a value flag, and both mistakes are errors:
 * `--bootstrap=1` used to pass validation and then do nothing, because the
 * dispatcher tested `args.includes("--bootstrap")`, and `--sign=ID` was
 * recognised by name while the device id was dropped on the floor.
 */
export function parseVerifyArgs(argv: string[]): VerifyParse {
  const args: VerifyArgs = {
    json: false,
    bootstrap: false,
    dryRun: false,
    force: false,
    yes: false,
    sign: false,
    deviceIds: [],
    device: null,
    passwordFile: null
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]!;
    if (!arg.startsWith("--")) {
      // A bare word is only ever a device id, and `--sign` already swallowed
      // those when it was seen, so anything reaching here was not asked for.
      return { ok: false, error: { key: "verify.usage.unexpectedArgument", argument: arg } };
    }
    const eq = arg.indexOf("=");
    const name = eq < 0 ? arg : arg.slice(0, eq);
    const inline = eq < 0 ? null : arg.slice(eq + 1);
    const booleanKey: keyof VerifyArgs | undefined = VERIFY_BOOLEAN_FLAGS[name as keyof typeof VERIFY_BOOLEAN_FLAGS];
    if (booleanKey !== undefined) {
      if (inline !== null) return { ok: false, error: { key: "verify.usage.flagTakesNoValue", flag: name } };
      if (name === SIGN_FLAG) {
        args.sign = true;
        // Device ids are positional, so they belong to `--sign` until the next
        // flag arrives.
        while (i + 1 < argv.length && !argv[i + 1]!.startsWith("--")) args.deviceIds.push(argv[++i]!);
        continue;
      }
      // 布尔开关的值类型都是 boolean,所以这一处窄化是这张表唯一需要的。
      (args[booleanKey] as boolean) = true;
      continue;
    }
    if (VERIFY_VALUE_FLAGS.has(name)) {
      const value = inline !== null && inline !== "" ? inline : argv[i + 1] && !argv[i + 1]!.startsWith("--") ? argv[++i]! : null;
      if (value === null) return { ok: false, error: { key: "verify.usage.missingValue", flag: name } };
      if (name === "--device") args.device = value;
      else args.passwordFile = value;
      continue;
    }
    return { ok: false, error: { key: "verify.usage.badFlag", flag: name } };
  }
  return { ok: true, args };
}

/** True when `--sign` was asked for. Kept for the dispatcher's readability. */
export function wantsSign(args: VerifyArgs): boolean {
  return args.sign;
}
