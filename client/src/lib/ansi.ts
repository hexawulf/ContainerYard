/**
 * ANSI SGR parsing for log lines (B3/F3).
 *
 * Colour codes become CSS classes, never HTML: the parser returns plain text
 * segments plus a class name, and the viewer renders them as React text nodes,
 * so log content is escaped by construction — a line containing
 * `<img src=x onerror=alert(1)>` renders as literal text.
 *
 * Unknown or unsupported codes (256-color, RGB, cursor movement, invalid
 * parameters) are DROPPED: the escape sequence is removed and no class is
 * applied, so a log line can never inject arbitrary class names or markup.
 */
/* eslint-disable no-control-regex -- ANSI parsing must match the ESC control character */

export interface AnsiSegment {
  text: string;
  /** Class applied to this segment; undefined means "inherit". */
  className?: string;
}

/** ANSI color code -> theme-aware class (tokens proven for contrast in both themes). */
const FG_CLASS: Record<number, string> = {
  30: "text-muted-foreground", // black
  31: "log-error", // red
  32: "text-status-running", // green
  33: "log-warn", // yellow
  34: "log-info", // blue
  35: "log-debug", // magenta
  36: "text-status-info", // cyan
  37: "text-foreground", // white
  90: "text-muted-foreground", // bright black
  91: "log-error",
  92: "text-status-running",
  93: "log-warn",
  94: "log-info",
  95: "log-debug",
  96: "text-status-info",
  97: "text-foreground",
};

/** Longest line that is read and shown. Longer ones are cut, with a note at the end. */
const MAX_LINE = 16 * 1024;

export function cutLine(line: string): string {
  return line.length <= MAX_LINE ? line : `${line.slice(0, MAX_LINE)} … [line cut, ${line.length} characters]`;
}

/** Coloured pieces per line. Each one is an element on the page; the rest of the line keeps the last colour. */
const MAX_SEGMENTS = 500;

const SGR_PATTERN = /\x1b\[([0-9;]*)m/g;

/**
 * Drop non-SGR CSI/OSC escape sequences entirely (cursor movement etc.).
 * An OSC sequence ends with BEL or ESC \\. Its text cannot contain ESC, so the
 * search never reads the same characters twice.
 */
function withoutOtherEscapes(line: string): string {
  return cutLine(line).replace(/\x1b\[[0-9;?]*[a-zA-Z]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b[()][0-9A-B]/g, (m) =>
    m.endsWith("m") ? m : "",
  );
}

/**
 * Split one log line into text segments with classes. SGR sequences are
 * consumed; everything else (including other escape sequences) is kept as
 * literal text except CSI sequences that are not SGR, which are dropped too
 * so raw escape bytes never reach the screen.
 */
export function parseAnsiLine(line: string): AnsiSegment[] {
  const segments: AnsiSegment[] = [];
  let currentClass: string | undefined;
  let bold = false;
  let lastIndex = 0;

  const pushText = (text: string) => {
    if (!text) return;
    const className = [currentClass, bold ? "font-semibold" : undefined].filter(Boolean).join(" ") || undefined;
    if (className) {
      segments.push({ text, className });
    } else {
      segments.push({ text });
    }
  };

  const cleaned = withoutOtherEscapes(line);

  for (const match of Array.from(cleaned.matchAll(SGR_PATTERN))) {
    if (segments.length >= MAX_SEGMENTS) break;
    const index = match.index ?? 0;
    pushText(cleaned.slice(lastIndex, index));
    lastIndex = index + match[0].length;

    const params = match[1] === "" ? [0] : match[1].split(";").map((p: string) => (p === "" ? 0 : Number(p)));
    for (const code of params) {
      if (code === 0) {
        currentClass = undefined;
        bold = false;
      } else if (code === 1) {
        bold = true;
      } else if (code === 22) {
        bold = false;
      } else if (code === 39) {
        currentClass = undefined;
      } else if (FG_CLASS[code] !== undefined) {
        currentClass = FG_CLASS[code];
      }
      // Any other code (bg colors, 256-color/RGB extensions, underline...):
      // dropped — no class applied.
    }
  }
  pushText(cleaned.slice(lastIndex).replace(SGR_PATTERN, ""));

  return segments.length > 0 ? segments : [{ text: cleaned }];
}

/** Strip ANSI escape sequences from a line (for search, JSON detection, tests). */
export function stripAnsi(line: string): string {
  return withoutOtherEscapes(line).replace(SGR_PATTERN, "");
}

export type LogSeverity = "fatal" | "error" | "warn" | "info" | "debug" | "trace";

const SEVERITY_PATTERN =
  /\b(FATAL|ERROR|ERR|WARN|WARNING|INFO|INFORMATION|DEBUG|TRACE)\b/i;

const SEVERITY_CLASS: Record<LogSeverity, string> = {
  fatal: "log-fatal",
  error: "log-error",
  warn: "log-warn",
  info: "log-info",
  debug: "log-debug",
  trace: "text-muted-foreground",
};

/** Detect a severity keyword in a log line (after ANSI stripping). */
export function severityOf(line: string): LogSeverity | null {
  const match = stripAnsi(line).match(SEVERITY_PATTERN);
  if (!match) return null;
  const word = match[1].toUpperCase();
  if (word === "FATAL") return "fatal";
  if (word === "ERROR" || word === "ERR") return "error";
  if (word === "WARN" || word === "WARNING") return "warn";
  if (word === "INFO" || word === "INFORMATION") return "info";
  if (word === "DEBUG") return "debug";
  return "trace";
}

export function severityClass(severity: LogSeverity | null): string | undefined {
  return severity ? SEVERITY_CLASS[severity] : undefined;
}

export interface LogLine {
  raw: string;
  severity: LogSeverity | null;
  isJson: boolean;
}

/**
 * Reads log lines and remembers the result for as long as they are on the page.
 * A live log hands over the whole buffer with every new line, and only the new
 * ones are work.
 */
export function createLogReader(read: (raw: string) => LogLine = readLine) {
  let known = new Map<string, LogLine>();
  return (lines: readonly string[]): LogLine[] => {
    const next = new Map<string, LogLine>();
    const out = lines.map((raw) => {
      const line = next.get(raw) ?? known.get(raw) ?? read(raw);
      next.set(raw, line);
      return line;
    });
    known = next;
    return out;
  };
}

function readLine(raw: string): LogLine {
  return { raw, severity: severityOf(raw), isJson: tryParseJsonLine(raw) !== null };
}

/** Severity rank for filtering (lower = more severe). */
export const SEVERITY_RANK: Record<LogSeverity, number> = {
  fatal: 0,
  error: 1,
  warn: 2,
  info: 3,
  debug: 4,
  trace: 5,
};

/** Try to parse a log line body as JSON (after ANSI stripping and timestamp removal). */
export function tryParseJsonLine(line: string): unknown | null {
  const stripped = stripAnsi(line).trim();
  // Docker timestamps prefix: RFC3339Nano + space
  const body = stripped.replace(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z\s+/, "");
  const candidate = body.trim();
  if (!candidate.startsWith("{") && !candidate.startsWith("[")) return null;
  try {
    return JSON.parse(candidate);
  } catch {
    return null;
  }
}

const MAX_JSON_TEXT = 64 * 1024;

/** A parsed line for reading. Deep nesting would make the indents, and so the text, endless. */
export function prettyJson(value: unknown): string {
  const tooDeep = (v: unknown, depth: number): boolean =>
    typeof v === "object" && v !== null && (depth === 0 || Object.values(v).some((child) => tooDeep(child, depth - 1)));
  if (tooDeep(value, 50)) return "This line is nested too deeply to be shown as JSON.";
  const text = JSON.stringify(value, null, 2);
  return text.length <= MAX_JSON_TEXT ? text : `${text.slice(0, MAX_JSON_TEXT)}\n… [cut]`;
}
