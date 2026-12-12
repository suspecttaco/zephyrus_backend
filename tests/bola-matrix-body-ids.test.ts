import { after, before, test } from "node:test";
import { assertBodyIds } from "./support/bola-scenarios.js";
import { startRbacApp } from "./support/rbac-support.js";
import type { RbacApp } from "./support/rbac-support.js";

let app: RbacApp;

before(async () => {
    app = await startRbacApp();
});

after(async () => {
    await app.close();
});

void test("los ids del cuerpo se validan contra el actor antes que contra la existencia", async () => {
    await assertBodyIds(app);
});
