import { after, before, test } from "node:test";
import { assertBodyUniformity } from "./support/bola-scenarios.js";
import { startRbacApp } from "./support/rbac-support.js";
import type { RbacApp } from "./support/rbac-support.js";

let app: RbacApp;

before(async () => {
    app = await startRbacApp();
});

after(async () => {
    await app.close();
});

void test("un id del cuerpo ajeno, inexistente o mal formado recibe la misma respuesta uniforme", async () => {
    await assertBodyUniformity(app);
});
