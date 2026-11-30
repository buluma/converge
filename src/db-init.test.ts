// @vitest-environment node

import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";

it("pushes the SQLite schema on both initial setup and repeat runs", () => {
  const directory = mkdtempSync(join(tmpdir(), "converge-db-init-"));
  const argsLog = join(directory, "prisma-args");
  const root = fileURLToPath(new URL("..", import.meta.url));

  try {
    writeFileSync(join(directory, "prisma"), `#!/bin/sh
printf '%s\\n' "$@" >> "$PRISMA_ARGS_LOG"
for arg do
  if [ "$arg" = "--skip-generate" ]; then
    echo "unknown or unexpected option: $arg" >&2
    exit 1
  fi
done
`, { mode: 0o700 });

    // Resolve Prisma from PATH so bunx cannot prefer the installed CLI.
    writeFileSync(join(directory, "bunx"), '#!/bin/sh\nexec "$@"\n', { mode: 0o700 });

    const runInit = () => spawnSync("sh", ["scripts/db-init.sh"], {
      cwd: root,
      env: {
        ...process.env,
        DATABASE_URL: `file:${join(directory, "db", "dev.db")}`,
        PATH: [directory, process.env.PATH].join(delimiter),
        PRISMA_ARGS_LOG: argsLog,
        PRISMA_SCHEMA_PATH: "",
      },
      encoding: "utf8",
    });

    const first = runInit();
    expect(first.status, first.error?.message ?? first.stderr).toBe(0);

    const second = runInit();
    expect(second.status, second.error?.message ?? second.stderr).toBe(0);

    const pushArgs = ["db", "push", "--accept-data-loss", "--schema=prisma/schema.dev.sqlite.prisma"];
    expect(readFileSync(argsLog, "utf8").trimEnd().split("\n")).toEqual([...pushArgs, ...pushArgs]);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
