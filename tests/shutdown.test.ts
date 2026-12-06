import { test } from "node:test";
import assert from "node:assert/strict";
import { createLogger } from "../src/application/logging/logger.js";
import { createShutdown, type ShutdownOptions } from "../src/infrastructure/shutdown.js";

function build(overrides: Partial<ShutdownOptions> = {}) {
    const events: string[] = [];
    const shutdown = createShutdown({
        label: "t",
        forcedExitMs: 60_000,
        steps: ["http", "worker", "queue", "redis", "persistence"].map((name) => ({
            name,
            run: () => {
                events.push(name);
                return Promise.resolve();
            },
        })),
        logger: createLogger({
            write: (_level, line) => {
                const entry = JSON.parse(line) as { event: string; signal?: string; step?: string; error?: string };
                events.push(
                    entry.event === "server_stopping"
                        ? `stopping:${entry.signal ?? ""}`
                        : `${entry.event}:${entry.step ?? ""}:${entry.error ?? ""}`,
                );
            },
        }),
        exit: (code) => events.push(`exit:${String(code)}`),
        describe: () => "failure",
        ...overrides,
    });
    return { events, shutdown };
}

void test("R11: el cierre sigue el orden HTTP, worker, cola, redis y persistencia y sale con 0", async () => {
    const { events, shutdown } = build();
    await shutdown("SIGTERM");
    assert.deepEqual(events.slice(1), ["http", "worker", "queue", "redis", "persistence", "exit:0"]);
    assert.equal(events[0], "stopping:SIGTERM");
});

void test("R11: un segundo SIGTERM no reinicia el cierre", async () => {
    const { events, shutdown } = build();
    const first = shutdown("SIGTERM");
    const second = shutdown("SIGTERM");
    await Promise.all([first, second]);
    await shutdown("SIGINT");
    assert.equal(events.filter((event) => event === "worker").length, 1);
    assert.equal(events.filter((event) => event.startsWith("exit:")).length, 1);
});

void test("R11: un paso que falla se informa sin el mensaje crudo, los demas se ejecutan y sale con 1", async () => {
    const { events, shutdown } = build({
        steps: [
            { name: "worker", run: () => Promise.reject(new Error("redis://u:SECRETSENTINEL@h")) },
            {
                name: "queue",
                run: () => {
                    events.push("queue");
                    return Promise.resolve();
                },
            },
        ],
    });
    await shutdown("SIGTERM");
    assert.ok(events.includes("queue"));
    assert.ok(events.includes("shutdown_step_failed:worker:failure"));
    assert.ok(events.every((event) => !event.includes("SECRETSENTINEL")));
    assert.equal(events.at(-1), "exit:1");
});

void test("R11: el codigo inicial se conserva y el tope forzado sale con 1 si un paso se cuelga", async () => {
    const { events, shutdown } = build({
        forcedExitMs: 30,
        steps: [{ name: "hung", run: () => new Promise(() => undefined) }],
    });
    void shutdown("SIGTERM", 0);
    await new Promise((resolve) => setTimeout(resolve, 120));
    assert.equal(events.at(-1), "exit:1");
    const ok = build();
    await ok.shutdown("listen failure", 1);
    assert.equal(ok.events.at(-1), "exit:1");
});
