import fs from "node:fs";
import path from "node:path";

type Severity = "error" | "warn";

interface Diagnostic {
  file: string;
  line: number;
  severity: Severity;
  rule: string;
  message: string;
}

const DEFAULT_TARGETS = ["src/plugin", "plugins"];
const DETACHED_PREFIX_RE = /\b(?:void|setTimeout|setInterval)\s*\(?|\.\s*then\s*\(/;

function collectFiles(targets: string[]): string[] {
  const files: string[] = [];
  for (const target of targets) {
    const abs = path.resolve(target);
    if (!fs.existsSync(abs)) continue;
    const stat = fs.statSync(abs);
    if (stat.isFile()) {
      if (abs.endsWith(".ts") && !abs.endsWith(".d.ts")) files.push(abs);
      continue;
    }
    for (const entry of fs.readdirSync(abs, { withFileTypes: true })) {
      if (entry.isDirectory()) {
        files.push(...collectFiles([path.join(abs, entry.name)]));
      } else if (entry.isFile() && entry.name.endsWith(".ts") && !entry.name.endsWith(".d.ts")) {
        files.push(path.join(abs, entry.name));
      }
    }
  }
  return files.sort();
}

/** Blank out comments and quoted strings while keeping newlines so line numbers stay exact. */
function stripCommentsAndStrings(source: string): string {
  let out = "";
  let i = 0;
  while (i < source.length) {
    const ch = source[i];
    const next = source[i + 1];
    if (ch === "/" && next === "/") {
      out += "  ";
      i += 2;
      while (i < source.length && source[i] !== "\n") {
        out += " ";
        i++;
      }
      continue;
    }
    if (ch === "/" && next === "*") {
      out += "  ";
      i += 2;
      while (i < source.length && !(source[i] === "*" && source[i + 1] === "/")) {
        out += source[i] === "\n" ? "\n" : " ";
        i++;
      }
      if (i < source.length) {
        out += "  ";
        i += 2;
      }
      continue;
    }
    if (ch === "'" || ch === '"' || ch === "`") {
      const quote = ch;
      out += quote;
      i++;
      while (i < source.length && source[i] !== quote) {
        if (source[i] === "\\") {
          out += source[i + 1] === "\n" ? " \n" : "  ";
          i += 2;
          continue;
        }
        if (quote === "`" && source[i] === "$" && source[i + 1] === "{") {
          out += "${";
          i += 2;
          let depth = 1;
          while (i < source.length && depth > 0) {
            if (source[i] === "{") depth++;
            else if (source[i] === "}") depth--;
            out += source[i];
            i++;
          }
          continue;
        }
        out += source[i] === "\n" ? "\n" : " ";
        i++;
      }
      if (i < source.length) {
        out += quote;
        i++;
      }
      continue;
    }
    out += ch;
    i++;
  }
  return out;
}

function lineAt(text: string, index: number): number {
  let line = 1;
  for (let i = 0; i < index; i++) {
    if (text[i] === "\n") line++;
  }
  return line;
}

function firstMatchLine(text: string, re: RegExp): number | undefined {
  const m = re.exec(text);
  return m ? lineAt(text, m.index) : undefined;
}

function findNonEmptyCommandTasksLine(code: string): number | undefined {
  const re = /\bcommandTasks\s*=\s*\{([^}]*)\}/gs;
  for (const m of code.matchAll(re)) {
    if (m[1]?.trim()) return lineAt(code, m.index ?? 0);
  }
  return undefined;
}

/** Check whether a call at `index` sits directly inside void / timer / .then() context on the surrounding lines. */
function isDetachedMsgEdit(lines: string[], lineIndex: number): boolean {
  const line = lines[lineIndex];
  if (/\bvoid\s+(?:async\b|\(?[a-zA-Z_$]*\)?\s*=>|[\w$.]*\b(?:msg|statusMsg|statusMessage)\.edit)/.test(line)) {
    return true;
  }
  const start = Math.max(0, lineIndex - 4);
  const window = lines.slice(start, lineIndex + 1).join("\n");
  return /\b(?:setTimeout|setInterval)\s*\(/.test(window) || /\.\s*then\s*\(\s*(?:async\s*)?(?:\([^)]*\)|[a-zA-Z_$][\w$]*)\s*=>/.test(window);
}

/** Inspect one plugin source file for TeleBox command-response and cancellation rules. */
function checkFile(filePath: string): Diagnostic[] {
  const raw = fs.readFileSync(filePath, "utf8");
  const code = stripCommentsAndStrings(raw);
  const rel = path.relative(process.cwd(), filePath);
  const out: Diagnostic[] = [];

  const installLine = firstMatchLine(code, /\binstallMessageBehaviour\b/);
  if (installLine !== undefined) {
    out.push({
      file: rel,
      line: installLine,
      severity: "error",
      rule: "teleproto-message-behaviour",
      message: "teleproto 1.234+ 已移除 installMessageBehaviour()，请删除该导入与调用。",
    });
  }

  const commandTasksLine = findNonEmptyCommandTasksLine(code);
  if (commandTasksLine !== undefined && !/\bgetCommandSignal\b/.test(code)) {
    out.push({
      file: rel,
      line: commandTasksLine,
      severity: "error",
      rule: "missing-command-signal",
      message: "声明了 commandTasks，但文件内未读取 getCommandSignal() 来传递/检查取消信号。",
    });
  }

  for (const m of code.matchAll(/\breplyTo\s*:\s*msg\.id\b/g)) {
    out.push({
      file: rel,
      line: lineAt(code, m.index ?? 0),
      severity: "warn",
      rule: "deleted-command-reply-id",
      message: "原指令消息在派发时会删除，避免直接使用 replyTo: msg.id；请改用 msg.reply() 或 commandReplyTarget(msg)。",
    });
  }

  const lines = code.split("\n");
  let hasBufferedEdit = false;
  let hasMsgDelete = false;
  for (let idx = 0; idx < lines.length; idx++) {
    const line = lines[idx];
    if (/\b(?:msg|statusMsg|statusMessage)\.edit\s*\(/.test(line)) {
      hasBufferedEdit = true;
      if (DETACHED_PREFIX_RE.test(lines.slice(Math.max(0, idx - 4), idx + 1).join("\n")) && isDetachedMsgEdit(lines, idx)) {
        out.push({
          file: rel,
          line: idx + 1,
          severity: "warn",
          rule: "detached-msg-edit",
          message: "在定时器或未 await 的异步回调中调用 msg.edit() 可能无法在处理器返回后发出；流式更新请先 await msg.respond() 获取真实消息。",
        });
      }
    }
    if (/\b(?:msg|statusMsg|statusMessage)\.delete\s*\(/.test(line)) {
      hasMsgDelete = true;
    }
  }

  const sendFileLine = firstMatchLine(code, /\.sendFile\s*\(/);
  if (hasBufferedEdit && sendFileLine !== undefined && !hasMsgDelete) {
    out.push({
      file: rel,
      line: sendFileLine,
      severity: "warn",
      rule: "file-without-status-delete",
      message: "同时使用了 msg.edit() 与 sendFile()，若前置状态文本无需保留，请在发文件后调用 await msg.delete() 清空缓冲。",
    });
  }

  return out;
}

function main(): void {
  const args = process.argv.slice(2);
  const strict = args.includes("--strict");
  const targets = args.filter((arg) => arg !== "--strict");
  const files = collectFiles(targets.length > 0 ? targets : DEFAULT_TARGETS);

  const diagnostics = files.flatMap(checkFile);
  const errors = diagnostics.filter((d) => d.severity === "error");
  const warnings = diagnostics.filter((d) => d.severity === "warn");

  for (const d of diagnostics) {
    const tag = d.severity === "error" ? "ERROR" : "WARN ";
    console.log(`[${tag}] ${d.file}:${d.line} (${d.rule}) ${d.message}`);
  }

  console.log(`\nChecked ${files.length} plugin file(s): ${errors.length} error(s), ${warnings.length} warning(s).`);
  if (errors.length > 0 || (strict && warnings.length > 0)) {
    process.exitCode = 1;
  }
}

main();
