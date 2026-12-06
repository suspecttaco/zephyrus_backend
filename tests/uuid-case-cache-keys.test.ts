import { test } from "node:test";
import assert from "node:assert/strict";
import { GroupRole } from "../src/domain/enums.js";
import { withCachedApp } from "./support/cache-http-support.js";
import { VIEWS, viewPath } from "./support/group-view-support.js";

void test("R5: el id del hogar en mayusculas usa la misma clave de cache que en minusculas", async () => {
    await withCachedApp({ withOutcomes: true }, async (app) => {
        const ana = await app.actor();
        const group = await app.seedGroup(ana.user, [[(await app.actor()).user, GroupRole.MEMBER]]);
        for (const view of VIEWS) {
            const lower = viewPath(group.id, view);
            const upper = viewPath(group.id, view).replace(group.id, group.id.toUpperCase());
            assert.notEqual(upper, lower);
            assert.equal((await app.call("GET", lower, ana)).headers.get("x-cache"), "MISS", view);
            const hit = await app.call("GET", upper, ana);
            assert.equal(hit.status, 200, view);
            assert.equal(hit.headers.get("x-cache"), "HIT", view);
        }
    });
});
