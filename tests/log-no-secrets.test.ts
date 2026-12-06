import { test } from "node:test";
import assert from "node:assert/strict";
import { InMemoryAccountRepository } from "../src/infrastructure/memory/in-memory-account-repository.js";
import { LEAKY_MESSAGE, SENTINELS, captureSentinelRun } from "./support/log-sentinels.js";
import { startAuthTestApp } from "./support/auth-app-support.js";
import { spawnTs } from "./support/process-helpers.js";

class LeakyAccountRepository extends InMemoryAccountRepository {
    override findById(_id: string): never {
        throw new Error(LEAKY_MESSAGE);
    }
}

const runSentinelJourney = () =>
    captureSentinelRun(() =>
        startAuthTestApp({ overrides: { requestLogging: true, accountRepository: new LeakyAccountRepository() } }),
    );

void test("un recorrido completo no deja ningún centinela, token ni contraseña en las líneas de consola", async () => {
    const { output, accessToken } = await runSentinelJourney();
    const lines = output.split("\n").filter((line) => line.startsWith("{"));
    assert.ok(lines.length >= 10, `líneas capturadas: ${String(lines.length)}`);
    for (const [name, sentinel] of Object.entries(SENTINELS)) {
        assert.ok(!output.includes(sentinel), name);
    }
    assert.ok(!output.includes(accessToken), "accessToken");
    assert.ok(!output.includes(accessToken.split(".")[1]), "carga útil del token");
    assert.doesNotMatch(output, /authorization|set-cookie|Bearer /i);
});

void test("el recorrido sí deja las líneas esperadas: peticiones, el error 5xx y la denegación sin datos personales", async () => {
    const { output } = await runSentinelJourney();
    const entries = output
        .split("\n")
        .filter((line) => line.startsWith("{"))
        .map((line) => JSON.parse(line) as Record<string, unknown>);
    const events = new Set(entries.map((entry) => entry.event));
    assert.ok(events.has("http_request"));
    assert.ok(events.has("http_error"));
    const failure = entries.find((entry) => entry.event === "http_error");
    assert.ok(failure);
    assert.equal(failure.errorName, "Error");
    assert.match(String(failure.message), /no conecta/);
    for (const entry of entries) assert.ok(["debug", "info", "warn", "error"].includes(String(entry.level)));
});

void test("un arranque con secreto débil y Redis caído y su apagado dejan solo líneas JSON sin secretos ni URL", async () => {
    const weakSecret = "SECRETSENTINEL-weak";
    const server = spawnTs("src/server.ts", [], {
        PERSISTENCE_DRIVER: "memory",
        PORT: "0",
        JWT_SECRET: weakSecret,
        REDIS_URL: "redis://user:PASSWORDSENTINEL@127.0.0.1:1",
    });
    try {
        await server.waitForOutput(/"event":"server_started"/);
        await new Promise((resolve) => setTimeout(resolve, 1500));
        server.child.kill("SIGTERM");
        assert.equal((await server.exited).code, 0);
    } finally {
        server.child.kill("SIGKILL");
    }
    const output = `${server.output()}\n${server.errorOutput()}`;
    const entries = output
        .split("\n")
        .filter((line) => line.startsWith("{"))
        .map((line) => JSON.parse(line) as Record<string, unknown>);
    const events = entries.map((entry) => entry.event);
    for (const event of ["server_warning", "redis_unavailable", "server_started", "server_stopping", "server_closed"]) {
        assert.ok(events.includes(event), event);
    }
    assert.ok(!output.includes(weakSecret));
    assert.ok(!output.includes("PASSWORDSENTINEL"));
    assert.ok(!output.includes("127.0.0.1:1"));
    const stray = output
        .split("\n")
        .filter(
            (line) =>
                line.trim() !== "" &&
                !line.startsWith("{") &&
                !line.startsWith("(node:") &&
                !line.startsWith("(Use `node"),
        );
    assert.deepEqual(stray, []);
});
