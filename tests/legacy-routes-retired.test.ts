import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { startAuthedApp } from "./support/authed-app.js";

const ID = "11111111-1111-4111-8111-111111111111";
const NOT_FOUND = { error: { code: "not_found", message: "The requested resource was not found." } };

const RETIRED: [string, string][] = [
    ["GET", "/api/accounts"],
    ["POST", "/api/accounts"],
    ["GET", `/api/accounts/${ID}`],
    ["PUT", `/api/accounts/${ID}`],
    ["DELETE", `/api/accounts/${ID}`],
    ["GET", `/api/accounts/${ID}/movements`],
    ["POST", `/api/accounts/${ID}/movements`],
    ["GET", `/api/accounts/${ID}/movements/${ID}`],
    ["PUT", `/api/accounts/${ID}/movements/${ID}`],
    ["DELETE", `/api/accounts/${ID}/movements/${ID}`],
    ["POST", `/api/installment-purchases/${ID}/cancel`],
];

void test("R8: las once rutas heredadas y sus métodos no soportados responden 404 not_found con y sin token", async () => {
    const app = await startAuthedApp();
    try {
        const methods = ["GET", "POST", "PUT", "PATCH", "DELETE"];
        const paths = new Set(RETIRED.map(([, path]) => path));
        for (const [method, path] of RETIRED) {
            for (const token of [undefined, app.token]) {
                const response = await app.send(method, path, { token, body: method === "GET" ? undefined : {} });
                assert.equal(response.status, 404, `${method} ${path}`);
                assert.deepEqual(await response.json(), NOT_FOUND, `${method} ${path}`);
            }
        }
        for (const path of paths) {
            for (const method of methods) {
                const response = await app.send(method, path, {
                    token: app.token,
                    body: method === "GET" ? undefined : {},
                });
                assert.equal(response.status, 404, `${method} ${path}`);
                await response.arrayBuffer();
            }
        }
    } finally {
        await app.close();
    }
});

void test("R8: GET /api/health y GET /api/movements/export siguen públicas y sin cambios", async () => {
    const app = await startAuthedApp();
    try {
        const health = await app.send("GET", "/api/health");
        assert.equal(health.status, 200);
        assert.deepEqual(await health.json(), { status: "ok" });
        const garbage = await app.send("GET", "/api/health", { token: "basura" });
        assert.equal(garbage.status, 200);
        await garbage.arrayBuffer();
        const csv = await app.send("GET", "/api/movements/export");
        assert.equal(csv.status, 200);
        assert.match(csv.headers.get("content-type") ?? "", /text\/csv/);
        assert.match(csv.headers.get("content-disposition") ?? "", /movements\.csv/);
        assert.ok((await csv.text()).split("\n").length > 100);
        assert.equal((await app.send("POST", "/api/health")).status, 404);
    } finally {
        await app.close();
    }
});

void test("R8: ningún archivo de src usa demoContext y presentation no mantiene controladores o rutas legacy-*", () => {
    const root = join(import.meta.dirname, "..", "src");
    const files = (dir: string): string[] =>
        readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
            entry.isDirectory() ? files(join(dir, entry.name)) : [join(dir, entry.name)],
        );
    const all = files(root).filter((file) => /\.(ts|js)$/.test(file));
    assert.deepEqual(
        all.filter((file) => readFileSync(file, "utf8").includes("demoContext")),
        [],
    );
    assert.deepEqual(
        all
            .filter((file) => file.includes("/presentation/"))
            .map((file) => file.split("/").pop() ?? "")
            .filter((name) => name.startsWith("legacy-")),
        ["legacy-routes.ts"],
    );
});
