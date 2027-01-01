import { redact } from "./redact.js";
import { currentRequestId } from "./request-scope.js";

export type LogLevel = "debug" | "info" | "warn" | "error";
export type LogThreshold = LogLevel | "silent";

export const LOG_EVENTS = [
    "http_request",
    "http_error",
    "access_denied",
    "role_changed",
    "token_revocation_unavailable",
    "token_revocation_recovered",
    "security_audit_dropped",
    "security_audit_write_failed",
    "log_failed",
    "server_started",
    "server_stopping",
    "server_closed",
    "server_listen_failed",
    "server_startup_failed",
    "server_warning",
    "shutdown_step_failed",
    "embedded_worker_failed",
    "worker_started",
    "worker_refused",
    "worker_startup_failed",
    "domain_event_handler_failed",
    "after_commit_hook_failed",
    "transaction_retry",
    "rollback_failed",
    "projection_failed",
    "realtime_warning",
    "observer_failed",
    "notification_enqueue_failed",
    "payment_reminder_skipped",
    "reconcile_swept",
    "reconcile_sweep_failed",
    "redis_unavailable",
    "redis_recovered",
    "cache_fallback",
    "login_store_fallback",
    "queue_worker_warning",
    "queue_runtime_warning",
    "process_uncaught_exception",
    "process_unhandled_rejection",
    "health_database_down",
    "health_database_recovered",
    "my_share_not_reconciled",
    "mail_sent",
    "mail_send_failed",
    "mail_auth_failed",
    "mail_check_failed",
    "mail_daily_cap_reached",
    "mail_skipped_reserved_domain",
    "mail_enqueue_failed",
    "account_email_throttled",
    "google_sign_in_failed",
    "data_retention_swept",
    "data_retention_failed",
    "release_note_changed",
    "release_note_notification_failed",
] as const;

export type LogEvent = (typeof LOG_EVENTS)[number];
export type LogFields = Record<string, unknown>;

export interface Logger {
    debug(event: LogEvent, fields?: LogFields): void;
    info(event: LogEvent, fields?: LogFields): void;
    warn(event: LogEvent, fields?: LogFields): void;
    error(event: LogEvent, fields?: LogFields): void;
    withRequestId(id: string): Logger;
}

export interface LoggerOptions {
    level?: LogThreshold;
    clock?: () => Date;
    write?: (level: LogLevel, line: string) => void;
}

const RANK: Record<LogLevel, number> = { debug: 0, info: 1, warn: 2, error: 3 };
const RESERVED = new Set(["at", "level", "event", "requestId"]);

// console[...] se resuelve en cada llamada para que las sustituciones hechas por las pruebas sigan funcionando.
const consoleWrite = (level: LogLevel, line: string): void => {
    console[level](line);
};

export const writeLogLine = consoleWrite;

export function formatLogLine(
    level: LogLevel,
    event: LogEvent,
    fields: LogFields,
    now: Date,
    requestId: string | undefined = currentRequestId(),
): string {
    const safe = redact(fields) as LogFields;
    const context: LogFields = {};
    for (const [key, value] of Object.entries(safe)) if (!RESERVED.has(key)) context[key] = value;
    return JSON.stringify({ at: now.toISOString(), level, event, ...context, ...(requestId && { requestId }) });
}

function build(
    thresholdOf: () => LogThreshold,
    clock: () => Date,
    write: (level: LogLevel, line: string) => void,
    fixedRequestId?: string,
): Logger {
    const emit = (level: LogLevel, event: LogEvent, fields: LogFields = {}): void => {
        try {
            const threshold = thresholdOf();
            if (threshold === "silent" || RANK[level] < RANK[threshold]) return;
            write(level, formatLogLine(level, event, fields, clock(), fixedRequestId ?? currentRequestId()));
        } catch (failure) {
            try {
                const name = failure instanceof Error ? failure.constructor.name : "UnknownError";
                write("error", formatLogLine("error", "log_failed", { failedEvent: event, error: name }, clock()));
            } catch {
                return;
            }
        }
    };
    return {
        debug: (event, fields) => {
            emit("debug", event, fields);
        },
        info: (event, fields) => {
            emit("info", event, fields);
        },
        warn: (event, fields) => {
            emit("warn", event, fields);
        },
        error: (event, fields) => {
            emit("error", event, fields);
        },
        withRequestId: (id) => build(thresholdOf, clock, write, id),
    };
}

export function createLogger(options: LoggerOptions = {}): Logger {
    const level = options.level ?? "info";
    return build(() => level, options.clock ?? (() => new Date()), options.write ?? consoleWrite);
}

// Los modulos con un punto de inyeccion de texto reciben la linea JSON ya formateada; sin sink usan el logger global.
export function lineLogger(sink: ((line: string) => void) | undefined, clock?: () => Date): Logger {
    if (!sink) return log;
    return build(
        () => "debug",
        clock ?? (() => new Date()),
        (_level, line) => {
            sink(line);
        },
    );
}

let configuredLevel: LogThreshold = "info";

export const log: Logger = build(
    () => configuredLevel,
    () => new Date(),
    consoleWrite,
);

export function configureLogging(options: { level: LogThreshold }): void {
    configuredLevel = options.level;
}
