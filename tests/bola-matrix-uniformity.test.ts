import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { assertUniformity } from "./support/bola-scenarios.js";
import { startRbacApp } from "./support/rbac-support.js";
import type { RbacApp } from "./support/rbac-support.js";

let app: RbacApp;

before(async () => {
    app = await startRbacApp();
});

after(async () => {
    await app.close();
});

void test("un ajeno recibe lo mismo con un id existente, inexistente, mal formado o en mayusculas", async () => {
    const comparisons = await assertUniformity(app);
    assert.ok(comparisons > 1200, `solo ${String(comparisons)} comparaciones`);
});
