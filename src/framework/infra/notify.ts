import { execFile } from "node:child_process";

/** Best-effort desktop notification on macOS; silent elsewhere and on failure. */
export function notify(title: string, message: string): Promise<void> {
  if (process.platform !== "darwin") return Promise.resolve();
  const esc = (s: string) => s.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
  return new Promise((resolve) => {
    execFile("osascript", ["-e", `display notification "${esc(message)}" with title "${esc(title)}"`], () => resolve());
  });
}
