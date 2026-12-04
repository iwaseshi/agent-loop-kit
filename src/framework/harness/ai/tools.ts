import fs from "node:fs";
import path from "node:path";

// Wall: the read-only tools the harness gives to models that have none of their
// own (OpenAI, Gemini, compatible endpoints). Every path is resolved, symlinks
// included, and must stay inside one of the allowed folders; anything else is
// refused and reported as a denial. There is no tool that writes, runs commands
// or reaches the network.

export interface ToolDef {
  name: string;
  description: string;
  /** JSON Schema of the arguments (an object). */
  parameters: Record<string, unknown>;
}

export interface ToolOutcome {
  content: string;
  /** Set when the wall refused the call. */
  denied?: string;
}

const SKIP_DIRS = new Set([".git", "node_modules", "dist", "build", ".cache", ".venv", "__pycache__"]);
const MAX_READ_BYTES = 200_000;
const MAX_READ_LINES = 2_000;
const MAX_LIST = 500;
const MAX_GREP_MATCHES = 200;
const MAX_GREP_FILE_BYTES = 1_000_000;

export const READ_TOOLS: ToolDef[] = [
  {
    name: "list_files",
    description: "List files under a folder (relative paths). Skips .git, node_modules and build folders.",
    parameters: {
      type: "object",
      properties: {
        path: { type: "string", description: "Folder to list. Relative paths are relative to the working folder. Default: the working folder." },
        recursive: { type: "boolean", description: "Include sub-folders. Default false." },
      },
    },
  },
  {
    name: "read_file",
    description: "Read a text file. Returns numbered lines.",
    parameters: {
      type: "object",
      properties: {
        path: { type: "string", description: "File to read. Relative paths are relative to the working folder." },
        offset: { type: "integer", description: "First line to return, from 1. Default 1." },
        limit: { type: "integer", description: `Number of lines. Default and maximum ${MAX_READ_LINES}.` },
      },
      required: ["path"],
    },
  },
  {
    name: "grep",
    description: "Search file contents with a JavaScript regular expression. Returns path:line: text for each match.",
    parameters: {
      type: "object",
      properties: {
        pattern: { type: "string", description: "Regular expression." },
        path: { type: "string", description: "Folder or file to search. Default: the working folder." },
        ignoreCase: { type: "boolean", description: "Default false." },
      },
      required: ["pattern"],
    },
  },
];

/** The allowed folders, resolved once (symlinks included). */
export function confine(dirs: string[]) {
  const roots = dirs.map((d) => fs.realpathSync(path.resolve(d)));
  const inside = (p: string) => roots.some((r) => p === r || p.startsWith(r + path.sep));

  /** Real path of `p` if it is inside an allowed folder, else null. */
  const resolve = (p: string | undefined): string | null => {
    const abs = path.resolve(roots[0], p ?? ".");
    let real: string;
    try {
      real = fs.realpathSync(abs); // follows symlinks: a link pointing outside is outside
    } catch {
      real = abs; // does not exist; still refuse if it would be outside
    }
    return inside(abs) && inside(real) ? real : null;
  };
  return { roots, resolve, inside };
}

/** Visits regular files under dir. Symlinks are not followed, so a walk never leaves the folder. Stops when onFile returns false. */
function walk(dir: string, onFile: (file: string) => boolean): boolean {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory() && !SKIP_DIRS.has(e.name)) {
      if (!walk(p, onFile)) return false;
    } else if (e.isFile() && !onFile(p)) return false;
  }
  return true;
}

const isBinary = (buf: Buffer) => buf.subarray(0, 8000).includes(0);

/** Runs one tool call inside the wall. Never throws: errors go back to the model as text. */
export function runReadTool(dirs: string[], name: string, args: Record<string, unknown>): ToolOutcome {
  const { roots, resolve } = confine(dirs);
  const rel = (p: string) => {
    const root = roots.find((r) => p === r || p.startsWith(r + path.sep)) ?? roots[0];
    return root === roots[0] ? path.relative(root, p) || "." : p;
  };
  const target = resolve(typeof args.path === "string" ? args.path : undefined);
  if (!target) {
    const why = `outside the allowed folders (${roots.join(", ")})`;
    return { content: `Refused: ${String(args.path)} is ${why}. You can only read inside those folders.`, denied: why };
  }
  try {
    switch (name) {
      case "list_files": {
        if (!fs.statSync(target).isDirectory()) return { content: `${rel(target)} is not a folder` };
        const out: string[] = [];
        if (args.recursive) {
          walk(target, (f) => {
            out.push(rel(f));
            return out.length < MAX_LIST;
          });
        } else {
          for (const e of fs.readdirSync(target, { withFileTypes: true })) out.push(rel(path.join(target, e.name)) + (e.isDirectory() ? "/" : ""));
        }
        return { content: out.slice(0, MAX_LIST).join("\n") + (out.length >= MAX_LIST ? `\n(stopped at ${MAX_LIST} entries)` : "") || "(empty)" };
      }
      case "read_file": {
        if (!fs.statSync(target).isFile()) return { content: `${rel(target)} is not a file` };
        const buf = fs.readFileSync(target);
        if (isBinary(buf)) return { content: `${rel(target)} looks like a binary file` };
        const lines = buf.subarray(0, MAX_READ_BYTES).toString("utf8").split("\n");
        const from = Math.max(1, Number(args.offset) || 1);
        const count = Math.min(MAX_READ_LINES, Math.max(1, Number(args.limit) || MAX_READ_LINES));
        const shown = lines.slice(from - 1, from - 1 + count).map((l, i) => `${from + i}\t${l}`);
        const more = from - 1 + count < lines.length || buf.length > MAX_READ_BYTES ? `\n(more lines after ${from + shown.length - 1}; use offset)` : "";
        return { content: shown.join("\n") + more };
      }
      case "grep": {
        let re: RegExp;
        try {
          re = new RegExp(String(args.pattern), args.ignoreCase ? "i" : "");
        } catch (e) {
          return { content: `invalid pattern: ${(e as Error).message}` };
        }
        const out: string[] = [];
        const search = (file: string) => {
          if (fs.statSync(file).size > MAX_GREP_FILE_BYTES) return true;
          const buf = fs.readFileSync(file);
          if (isBinary(buf)) return true;
          buf
            .toString("utf8")
            .split("\n")
            .forEach((line, i) => {
              if (out.length < MAX_GREP_MATCHES && re.test(line)) out.push(`${rel(file)}:${i + 1}: ${line.slice(0, 300)}`);
            });
          return out.length < MAX_GREP_MATCHES;
        };
        if (fs.statSync(target).isDirectory()) walk(target, search);
        else search(target);
        return { content: out.join("\n") + (out.length >= MAX_GREP_MATCHES ? `\n(stopped at ${MAX_GREP_MATCHES} matches)` : "") || "(no matches)" };
      }
      default:
        return { content: `unknown tool ${name}`, denied: "unknown tool" };
    }
  } catch (e) {
    return { content: `error: ${(e as Error).message}` };
  }
}
