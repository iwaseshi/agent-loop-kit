import { execFile } from "node:child_process";

export class CommandError extends Error {
  constructor(
    public cmd: string,
    public stderr: string,
    public code: number | null,
  ) {
    super(`${cmd} failed (exit ${code}): ${stderr.trim().slice(0, 500)}`);
  }
}

/** Runs a command without a shell (no string interpolation into a shell). Fails loudly. */
export function run(cmd: string, args: string[], opts: { cwd?: string; timeoutMs?: number } = {}): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(
      cmd,
      args,
      { cwd: opts.cwd, timeout: opts.timeoutMs ?? 120_000, maxBuffer: 64 * 1024 * 1024 },
      (err, stdout, stderr) => {
        if (err) {
          const code = typeof (err as any).code === "number" ? (err as any).code : null;
          reject(new CommandError(`${cmd} ${args.join(" ")}`, String(stderr || err.message), code));
        } else resolve(String(stdout));
      },
    );
  });
}

export const git = (cwd: string, args: string[]) => run("git", args, { cwd });
