import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { after, before, test } from "node:test";
import { buildOpenApiDocument } from "../src/presentation/openapi/openapi.js";
import { startRbacApp } from "./support/rbac-support.js";
import type { RbacApp } from "./support/rbac-support.js";

const DOCS_ALLOWED = [200, 301, 302];
const DOCS_JSON_ALLOWED = [200, 301, 302, 404];

let app: RbacApp;
before(async () => {
    app = await startRbacApp();
});
after(async () => {
    await app.close();
});

void test("R12: GET /api/docs answers 200 text/html without a token, within the e4.2 smoke set", async () => {
    const res = await app.send("GET", "/api/docs");
    assert.ok(DOCS_ALLOWED.includes(res.status));
    assert.equal(res.status, 200);
    assert.match(res.headers.get("content-type") ?? "", /^text\/html/);
    assert.equal(res.headers.get("cache-control"), "no-store");
    assert.doesNotMatch(await res.text(), /https?:\/\//);
});

void test("R13: GET /api/docs-json answers 200 with the serialized document and the package version", async () => {
    const res = await app.send("GET", "/api/docs-json");
    assert.ok(DOCS_JSON_ALLOWED.includes(res.status));
    assert.equal(res.status, 200);
    assert.match(res.headers.get("content-type") ?? "", /^application\/json/);
    assert.equal(await res.text(), JSON.stringify(buildOpenApiDocument()));
    const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as { version: string };
    assert.equal(buildOpenApiDocument().info.version, pkg.version);
});

void test("R13: HEAD is served and other methods answer 405 with Allow", async () => {
    for (const path of ["/api/docs", "/api/docs-json"]) {
        assert.equal((await app.send("HEAD", path)).status, 200, path);
        const denied = await app.send("POST", path);
        assert.equal(denied.status, 405, path);
        assert.equal(denied.headers.get("allow"), "GET, HEAD");
    }
});
