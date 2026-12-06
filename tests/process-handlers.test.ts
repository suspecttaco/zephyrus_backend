import { test } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { createLogger } from "../src/application/logging/logger.js";
import type { Logger } from "../src/application/logging/logger.js";
import { installProcessHandlers } from "../src/infrastructure/process-handlers.js";

interface Entry {
    level: string;
    event: string;
    errorName?: string;
    message?: string;
}

function build(options: { closing?: boolean; logger?: Logger } = {}) {
    const target = new EventEmitter();
    const lines: Entry[] = [];
    const shutdownCalls: [string, number | undefined][] = [];
    const exits: number[] = [];
    let closing = options.closing ?? false;
    const shutdown = Object.assign(
        (signal: string, code?: number) => {
            shutdownCalls.push([signal, code]);
            closing = true;
            return Promise.resolve();
        },
        { inProgress: () => closing },
    );
    const uninstall = installProcessHandlers({
        target,
        logger:
            options.logger ??
            createLogger({
                write: (level, line) => lines.push({ ...(JSON.parse(line) as Omit<Entry, "level">), level }),
            }),
        shutdown,
        exit: (code) => exits.push(code),
    });
    return { target, lines, shutdownCalls, exits, uninstall };
}

void test("R8: la primera excepcion no capturada registra una linea sin pila e inicia el cierre con codigo 1", () => {
    const { target, lines, shutdownCalls, exits } = build();
    target.emit("uncaughtException", new TypeError("fallo en https://u:SECRETSENTINEL@h/x"));
    assert.equal(lines.length, 1);
    assert.equal(lines[0].level, "error");
    assert.equal(lines[0].event, "process_uncaught_exception");
    assert.equal(lines[0].errorName, "TypeError");
    assert.ok(!JSON.stringify(lines[0]).includes("SECRETSENTINEL"));
    assert.ok(!("stack" in lines[0]));
    assert.deepEqual(shutdownCalls, [["process_uncaught_exception", 1]]);
    assert.deepEqual(exits, []);
});

void test("R8: el rechazo no manejado usa su propio evento y trunca el mensaje a 200 caracteres", () => {
    const { target, lines, shutdownCalls } = build();
    target.emit("unhandledRejection", new Error("x".repeat(500)));
    assert.equal(lines[0].event, "process_unhandled_rejection");
    assert.ok((lines[0].message ?? "").length <= 203);
    assert.deepEqual(shutdownCalls, [["process_unhandled_rejection", 1]]);
});

void test("R8: un segundo fallo, o un fallo con el cierre ya en marcha, registra y sale con 1 sin cierre duplicado", () => {
    const second = build();
    second.target.emit("uncaughtException", new Error("uno"));
    second.target.emit("unhandledRejection", new Error("dos"));
    assert.equal(second.lines.length, 2);
    assert.equal(second.shutdownCalls.length, 1);
    assert.deepEqual(second.exits, [1]);

    const duringSignal = build({ closing: true });
    duringSignal.target.emit("uncaughtException", new Error("durante SIGTERM"));
    assert.equal(duringSignal.lines.length, 1);
    assert.equal(duringSignal.shutdownCalls.length, 0);
    assert.deepEqual(duringSignal.exits, [1]);
});

void test("R8: un valor que no es Error no se lee ni se serializa", () => {
    const { target, lines } = build();
    const hostile = {
        toString: () => {
            throw new Error("no debe llamarse");
        },
        secret: "VALORSENTINEL",
    };
    target.emit("unhandledRejection", hostile);
    target.emit("unhandledRejection", "cadena-centinela");
    assert.equal(lines[0].errorName, "NonError");
    assert.ok(!("message" in lines[0]));
    assert.ok(!JSON.stringify(lines).includes("VALORSENTINEL"));
    assert.ok(!JSON.stringify(lines).includes("cadena-centinela"));
});

void test("R8: un logger que falla no impide la salida con codigo 1", () => {
    const broken = {
        error: () => {
            throw new Error("logger roto");
        },
    } as unknown as Logger;
    const { target, exits } = build({ closing: true, logger: broken });
    target.emit("uncaughtException", new Error("x"));
    assert.deepEqual(exits, [1]);
});

void test("R8: si el cierre rechaza se sale con 1 y la desinstalacion quita los dos manejadores", async () => {
    const target = new EventEmitter();
    const exits: number[] = [];
    const uninstall = installProcessHandlers({
        target,
        logger: createLogger({ write: () => undefined }),
        shutdown: Object.assign(() => Promise.reject(new Error("falla")), { inProgress: () => false }),
        exit: (code) => exits.push(code),
    });
    target.emit("uncaughtException", new Error("x"));
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual(exits, [1]);
    uninstall();
    assert.equal(target.listenerCount("uncaughtException"), 0);
    assert.equal(target.listenerCount("unhandledRejection"), 0);
});
