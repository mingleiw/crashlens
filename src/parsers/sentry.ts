import { failure, frame, type FailureLanguage, type ParsedFailure } from "../failure.js";
import { isRecord } from "../result.js";

const PLATFORM: Readonly<Record<string, FailureLanguage>> = { python: "python", node: "node", javascript: "node" };

/**
 * A Sentry event as JSON (an exported event, or the API's event payload):
 * the last exception in `exception.values`, its frames most recent first, and
 * each frame's `vars` as its locals.
 */
export function parseSentry(text: string): ParsedFailure | null {
  const trimmed = text.trim();
  if (!trimmed.startsWith("{") || !trimmed.includes('"exception"')) return null;
  let event: unknown;
  try {
    event = JSON.parse(trimmed);
  } catch {
    return null;
  }
  if (!isRecord(event)) return null;
  const platform = typeof event["platform"] === "string" ? event["platform"] : "";
  const language = Object.hasOwn(PLATFORM, platform) ? PLATFORM[platform] : undefined;
  const exceptionContainer = event["exception"];
  const values =
    isRecord(exceptionContainer) && Array.isArray(exceptionContainer["values"]) ? exceptionContainer["values"] : null;
  const exception = values?.at(-1);
  if (language === undefined || !isRecord(exception)) return null;
  const stacktrace = exception["stacktrace"];
  if (stacktrace !== undefined && stacktrace !== null && !isRecord(stacktrace)) return null;
  const rawFrames = isRecord(stacktrace) ? stacktrace["frames"] : undefined;
  if (rawFrames !== undefined && rawFrames !== null && !Array.isArray(rawFrames)) return null;
  const frames = (rawFrames ?? [])
    .filter(isRecord)
    .map((f) => {
      const vars = f["vars"];
      const absPath = typeof f["abs_path"] === "string" ? f["abs_path"] : null;
      const filename = typeof f["filename"] === "string" ? f["filename"] : null;
      return frame({
        function: typeof f["function"] === "string" ? f["function"] : "<anonymous>",
        file: absPath ?? filename,
        line: typeof f["lineno"] === "number" ? f["lineno"] : null,
        column: typeof f["colno"] === "number" ? f["colno"] : null,
        own: f["in_app"] !== false,
        code: typeof f["context_line"] === "string" ? f["context_line"].trim() : null,
        ...(isRecord(vars)
          ? {
              locals: Object.fromEntries(
                Object.entries(vars).map(([k, v]) => [k, typeof v === "string" ? v : JSON.stringify(v)]),
              ),
            }
          : {}),
      });
    })
    .reverse();
  return failure({
    language,
    header: "exception",
    errorType: typeof exception["type"] === "string" ? exception["type"] : "Error",
    message: typeof exception["value"] === "string" ? exception["value"] : "",
    frames,
    start: 0,
  });
}
