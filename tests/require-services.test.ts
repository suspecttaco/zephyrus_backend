import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { layerOfFile, requiredServices } from "./support/require-services.js";

const ROOT = join(import.meta.dirname, "..");
const PRELOAD = join(ROOT, "tests", "support", "require-services.ts");
const DEAD = "127.0.0.1:1";

function runPreloaded(
    fileName: string,
    env: Record<string, string>,
): { code: number | null; stdout: string; stderr: string } {
    const dir = mkdtempSync(join(tmpdir(), "require-services-"));
    try {
        const file = join(dir, fileName);
        writeFileSync(file, 'console.log("FILE-RAN");\n');
        const result = spawnSync(process.execPath, ["--import", "tsx", "--import", PRELOAD, file], {
            cwd: ROOT,
            env: { PATH: process.env.PATH ?? "", ...env },
            encoding: "utf8",
        });
        return { code: result.status, stdout: result.stdout, stderr: result.stderr };
    } finally {
        rmSync(dir, { recursive: true, force: true });
    }
}

const UNREACHABLE = { TEST_DATABASE_URL: `postgres://u:p@${DEAD}/x_test`, TEST_REDIS_URL: `redis://${DEAD}` };

void test("R3: sin REQUIRE_SERVICES y con Postgres inalcanzable el archivo de integracion se omite con aviso y sale 0", () => {
    const result = runPreloaded("sample.itest.ts", UNREACHABLE);
    assert.equal(result.code, 0);
    assert.match(result.stderr, /SKIPPED sample\.itest\.ts: postgres \(127\.0\.0\.1:1\) unreachable/);
    assert.doesNotMatch(result.stdout, /FILE-RAN/);
});

void test("R3: con REQUIRE_SERVICES=1 y Postgres inalcanzable el archivo de integracion sale distinto de 0 sin ejecutarse", () => {
    const result = runPreloaded("sample.itest.ts", { ...UNREACHABLE, REQUIRE_SERVICES: "1" });
    assert.notEqual(result.code, 0);
    assert.match(
        result.stderr,
        /REQUIRE_SERVICES=1: postgres \(127\.0\.0\.1:1\), redis \(127\.0\.0\.1:1\) unreachable/,
    );
    assert.doesNotMatch(result.stdout, /FILE-RAN/);
});

void test("R3: el e2e omite sin la variable y falla con ella cuando falta Redis aunque Postgres responda", async () => {
    const fake = createServer();
    await new Promise<void>((resolve) => fake.listen(0, "127.0.0.1", resolve));
    try {
        const { port } = fake.address() as { port: number };
        const env = {
            TEST_DATABASE_URL: `postgres://u:p@127.0.0.1:${String(port)}/x_test`,
            TEST_REDIS_URL: `redis://${DEAD}`,
        };
        const skipped = await new Promise<ReturnType<typeof runPreloaded>>((resolve) => {
            setImmediate(() => {
                resolve(runPreloaded("flow.e2e.ts", env));
            });
        });
        assert.equal(skipped.code, 0);
        assert.match(skipped.stderr, /SKIPPED flow\.e2e\.ts: redis \(127\.0\.0\.1:1\) unreachable/);
        const required = runPreloaded("flow.e2e.ts", { ...env, REQUIRE_SERVICES: "1" });
        assert.notEqual(required.code, 0);
    } finally {
        fake.close();
    }
});

void test("R3: con los servicios alcanzables el archivo se ejecuta", async () => {
    const fake = createServer();
    await new Promise<void>((resolve) => fake.listen(0, "127.0.0.1", resolve));
    try {
        const { port } = fake.address() as { port: number };
        const env = {
            TEST_DATABASE_URL: `postgres://u:p@127.0.0.1:${String(port)}/x_test`,
            TEST_REDIS_URL: `redis://127.0.0.1:${String(port)}`,
            REQUIRE_SERVICES: "1",
        };
        const result = await new Promise<ReturnType<typeof runPreloaded>>((resolve) => {
            setImmediate(() => {
                resolve(runPreloaded("sample.itest.ts", env));
            });
        });
        assert.equal(result.code, 0);
        assert.match(result.stdout, /FILE-RAN/);
    } finally {
        fake.close();
    }
});

void test("R3: un archivo unit no exige servicios y el itest solo exige Redis con REQUIRE_SERVICES=1", () => {
    assert.equal(layerOfFile("tests/foo.test.ts"), "other");
    assert.deepEqual(requiredServices("other", {}), []);
    assert.deepEqual(
        requiredServices("integration", {}).map((service) => service.name),
        ["postgres"],
    );
    assert.deepEqual(
        requiredServices("integration", { REQUIRE_SERVICES: "1" }).map((service) => service.name),
        ["postgres", "redis"],
    );
    assert.deepEqual(
        requiredServices("e2e", {}).map((service) => service.name),
        ["postgres", "redis"],
    );
});
