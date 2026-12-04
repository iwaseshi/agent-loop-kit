import fs from "node:fs";
import path from "node:path";
import type { LoopHome } from "../infra/home.js";

// Single-instance lock per loop: two copies of the same loop would do every
// piece of work twice. Different loops have different locks, so they can run
// side by side. A lock left by a crashed process is detected and replaced.

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "EPERM";
  }
}

export const lockFile = (home: LoopHome) => path.join(home.stateDir, "loop.lock");

/** Takes the loop's lock or throws if another live process holds it. Returns the release function. */
export function acquireLock(home: LoopHome): () => void {
  const file = lockFile(home);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      fs.writeFileSync(file, String(process.pid), { flag: "wx" });
      return () => fs.rmSync(file, { force: true });
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
      const pid = Number(fs.readFileSync(file, "utf8"));
      if (pid && alive(pid)) throw new Error(`loop "${home.name}" is already running (pid ${pid}); lock: ${file}`);
      fs.rmSync(file, { force: true }); // stale lock from a crashed process
    }
  }
  throw new Error(`could not acquire ${file}`);
}
