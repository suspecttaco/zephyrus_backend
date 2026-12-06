import { test } from "node:test";
import assert from "node:assert/strict";
import { LOG_EVENTS, createLogger, formatLogLine } from "../src/application/logging/logger.js";
import type { LogLevel } from "../src/application/logging/logger.js";
import { runInRequestScope } from "../src/application/logging/request-scope.js";

const NOW = new Date("2026-12-01T10:20:30.000Z");

interface Sink {
    lines: { level: LogLevel; line: string }[];
    write: (level: LogLevel, line: string) => void;
}

function sink(): Sink {
    const lines: Sink["lines"] = [];
    return {
        lines,
        write: (level, line) => {
            lines.push({ level, line });
        },
    };
}

const parse = (line: string): Record<string, unknown> => JSON.parse(line) as Record<string, unknown>;

void test("cada línea es un JSON con at, level y event antes de los campos", () => {
    const out = sink();
    const logger = createLogger({ write: out.write, clock: () => NOW });
    logger.info("http_request", { method: "GET", status: 200 });
    assert.equal(out.lines.length, 1);
    assert.ok(!out.lines[0].line.includes("\n"));
    const entry = parse(out.lines[0].line);
    assert.deepEqual(Object.keys(entry), ["at", "level", "event", "method", "status"]);
    assert.equal(entry.at, "2026-12-01T10:20:30.000Z");
    assert.equal(entry.level, "info");
    assert.equal(entry.event, "http_request");
});

void test("los campos undefined no aparecen y los de cabecera no se pueden sobrescribir", () => {
    const out = sink();
    const logger = createLogger({ write: out.write, clock: () => NOW });
    logger.warn("http_request", { userId: undefined, status: 404, at: "falso", level: "debug", event: "otro" });
    const entry = parse(out.lines[0].line);
    assert.ok(!("userId" in entry));
    assert.equal(entry.at, "2026-12-01T10:20:30.000Z");
    assert.equal(entry.level, "warn");
    assert.equal(entry.event, "http_request");
    assert.ok(!out.lines[0].line.includes("undefined"));
});

void test("cada nivel se escribe por su método de console", () => {
    const methods = ["debug", "info", "warn", "error"] as const;
    const original = Object.fromEntries(methods.map((method) => [method, console[method].bind(console)]));
    const seen: string[] = [];
    for (const method of methods) {
        console[method] = (line: string): void => {
            seen.push(`${method}:${parse(line).level as string}`);
        };
    }
    try {
        const logger = createLogger({ level: "debug", clock: () => NOW });
        logger.debug("http_request");
        logger.info("http_request");
        logger.warn("http_request");
        logger.error("http_request");
    } finally {
        for (const method of methods) console[method] = original[method] as typeof console.log;
    }
    assert.deepEqual(seen, ["debug:debug", "info:info", "warn:warn", "error:error"]);
});

void test("el nivel descarta lo inferior y silent no emite nada", () => {
    const expected: Record<string, LogLevel[]> = {
        debug: ["debug", "info", "warn", "error"],
        info: ["info", "warn", "error"],
        warn: ["warn", "error"],
        error: ["error"],
        silent: [],
    };
    for (const [level, emitted] of Object.entries(expected)) {
        const out = sink();
        const logger = createLogger({ level: level as LogLevel | "silent", write: out.write });
        logger.debug("http_request");
        logger.info("http_request");
        logger.warn("http_request");
        logger.error("http_request");
        assert.deepEqual(
            out.lines.map((entry) => entry.level),
            emitted,
            level,
        );
    }
});

void test("sin nivel configurado el logger se comporta como info", () => {
    const out = sink();
    const logger = createLogger({ write: out.write });
    logger.debug("http_request");
    logger.info("http_request");
    assert.equal(out.lines.length, 1);
});

void test("dentro de una petición la línea lleva requestId y fuera no", () => {
    const out = sink();
    const logger = createLogger({ write: out.write, clock: () => NOW });
    logger.info("http_request");
    runInRequestScope({ requestId: "req-aaaa-0001" }, () => {
        logger.info("http_request", { requestId: "intento-de-falsificacion" });
    });
    assert.ok(!("requestId" in parse(out.lines[0].line)));
    const inside = parse(out.lines[1].line);
    assert.equal(inside.requestId, "req-aaaa-0001");
    assert.deepEqual(Object.keys(inside).slice(-1), ["requestId"]);
});

void test("withRequestId fija el id sin contexto y conserva nivel y redacción", () => {
    const out = sink();
    const logger = createLogger({ level: "warn", write: out.write, clock: () => NOW }).withRequestId("req-bbbb-0002");
    logger.info("http_request");
    logger.warn("http_request", { password: "x1y2z3" });
    assert.equal(out.lines.length, 1);
    const entry = parse(out.lines[0].line);
    assert.equal(entry.requestId, "req-bbbb-0002");
    assert.equal(entry.password, "[REDACTED]");
});

void test("el logger redacta antes de escribir sin depender del llamador", () => {
    const out = sink();
    createLogger({ write: out.write }).error("http_error", {
        message: "fallo en postgres://app:clave-db@host/db con Bearer abc.def.ghi",
        accessToken: "t0k3n",
    });
    assert.doesNotMatch(out.lines[0].line, /clave-db|abc\.def|t0k3n/);
});

void test("valores hostiles no lanzan: BigInt, ciclos y getters que lanzan", () => {
    const out = sink();
    const logger = createLogger({ write: out.write });
    const cyclic: Record<string, unknown> = {};
    cyclic.self = cyclic;
    const hostile = {
        get boom(): string {
            throw new Error("boom");
        },
    };
    assert.doesNotThrow(() => {
        logger.info("http_request", { big: 5n, cyclic, hostile });
    });
    assert.equal(out.lines.length, 1);
    assert.equal(parse(out.lines[0].line).big, "5");
});

void test("un sink que lanza no rompe al llamador y deja una línea log_failed solo con el evento y el nombre del error", () => {
    const lines: string[] = [];
    let calls = 0;
    const logger = createLogger({
        clock: () => NOW,
        write: (_level, line) => {
            calls += 1;
            if (calls === 1) throw new TypeError("sink roto con ana@example.test");
            lines.push(line);
        },
    });
    assert.doesNotThrow(() => {
        logger.info("http_request", { status: 200 });
    });
    assert.equal(lines.length, 1);
    const entry = parse(lines[0]);
    assert.equal(entry.event, "log_failed");
    assert.equal(entry.failedEvent, "http_request");
    assert.equal(entry.error, "TypeError");
    assert.doesNotMatch(lines[0], /ana@example/);
});

void test("un console que siempre lanza no propaga nada", () => {
    const original = { info: console.info, error: console.error };
    console.info = (): void => {
        throw new Error("console roto");
    };
    console.error = (): void => {
        throw new Error("console roto");
    };
    try {
        assert.doesNotThrow(() => {
            createLogger().info("http_request");
        });
    } finally {
        console.info = original.info;
        console.error = original.error;
    }
});

void test("formatLogLine produce la misma línea que el logger y aplica redacción y requestId del contexto", () => {
    const direct = parse(formatLogLine("warn", "token_revocation_unavailable", { operation: "check" }, NOW));
    assert.deepEqual(direct, {
        at: "2026-12-01T10:20:30.000Z",
        level: "warn",
        event: "token_revocation_unavailable",
        operation: "check",
    });
    const scoped = runInRequestScope({ requestId: "req-cccc-0003" }, () =>
        parse(formatLogLine("warn", "token_revocation_unavailable", { token: "abc" }, NOW)),
    );
    assert.equal(scoped.requestId, "req-cccc-0003");
    assert.equal(scoped.token, "[REDACTED]");
});

void test("la lista de eventos incluye los de la petición, la seguridad, la revocación y la degradación", () => {
    const original = [
        "access_denied",
        "http_error",
        "http_request",
        "log_failed",
        "role_changed",
        "security_audit_dropped",
        "security_audit_write_failed",
        "token_revocation_recovered",
        "token_revocation_unavailable",
    ];
    assert.deepEqual(LOG_EVENTS.filter((event) => original.includes(event)).sort(), original);
});
