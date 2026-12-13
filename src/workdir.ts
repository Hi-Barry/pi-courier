/**
 * First-run workdir resolution.
 *
 * Priority: CLI --workdir > config.workdir > interactive prompt (TTY only,
 * silent default otherwise) > ~/Projects. The resolved value is persisted
 * through the injected ConfigStore — `store.update` writes the disk AND the
 * in-memory copy in one step, so `/pmctl` relative-path resolution and the
 * management-room help text see the right directory immediately, without a
 * restart. This module deliberately depends on nothing heavier than the
 * config store so it stays unit-testable.
 */

import * as readline from "node:readline";
import type { ConfigStore } from "./config.js";
import { defaultProjectsRoot } from "./config.js";
import { t } from "./i18n/index.js";

export type WorkdirPrompt = () => Promise<string | undefined>;

/** Interactive prompt; undefined outside a TTY (silent default, as under
 *  systemd where no terminal answers). */
async function promptWorkdir(fallback: string): Promise<string | undefined> {
  if (!process.stdin.isTTY) return undefined;
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  try {
    const answer = await new Promise<string>((resolve) => {
      let settled = false;
      const done = (value: string): void => {
        if (settled) return;
        settled = true;
        resolve(value);
      };
      rl.question(t("workdir.prompt", { fallback }), (a) => done(a.trim()));
      // Ctrl-D/EOF closes readline without invoking the question callback; the
      // promise must settle or the first run hangs forever.
      rl.once("close", () => done(""));
    });
    return answer || undefined;
  } finally {
    rl.close();
  }
}

export async function resolveWorkdir(
  cliWorkdir: string | undefined,
  store: ConfigStore,
  prompt?: WorkdirPrompt,
  /** Called after the store persist, so the module itself stays log-free. */
  onPersist?: (workdir: string) => void
): Promise<string> {
  if (cliWorkdir) return cliWorkdir;

  const configWorkdir = store.get().workdir;
  if (configWorkdir) return configWorkdir;

  const fallback = defaultProjectsRoot();
  let workdir = fallback;

  const ask = prompt ?? (() => promptWorkdir(fallback));
  const answer = await ask();
  if (answer) workdir = answer;

  store.update({ workdir });
  onPersist?.(workdir);
  return workdir;
}
