import { randomUUID } from "node:crypto";
import { test } from "node:test";
import assert from "node:assert/strict";
import { UserRole } from "../src/domain/enums.js";
import { errorCode } from "./support/entities-support.js";
import type { Body } from "./support/entities-support.js";
import { withProjection } from "./support/projection.js";
import { summaryWorld } from "./support/summary-world.js";

const path = (groupId: string) => `/api/v1/grupos/${groupId}/resumen`;

void test("R12: un miembro y un lector ven el resumen de su hogar y solo el de su hogar", async () => {
    await withProjection(async (app, runner) => {
        const mine = await summaryWorld(app);
        const other = await summaryWorld(app);
        await mine.spend(mine.carla, 1000);
        await other.spend(other.carla, 7000);
        await runner.idle();
        for (const who of [mine.ana, mine.beto, mine.lector]) {
            const reply = await app.call("GET", path(mine.group.id), who);
            assert.equal(reply.status, 200);
            const data = reply.body.data as Body;
            assert.equal(data.groupId, mine.group.id);
            assert.equal((data.expenses as Body).totalInCents, 1000);
            assert.equal((await app.call("GET", path(other.group.id), who)).status, 403);
        }
        const theirs = await app.call("GET", path(other.group.id), other.ana);
        assert.equal(((theirs.body.data as Body).expenses as Body).totalInCents, 7000);
    });
});

void test("R12: el administrador global ve cualquier hogar existente y 404 si no existe", async () => {
    await withProjection(async (app, runner) => {
        const first = await summaryWorld(app);
        const second = await summaryWorld(app);
        await first.spend(first.carla, 400);
        await second.spend(second.carla, 800);
        await runner.idle();
        const totalOf = async (groupId: string): Promise<unknown> => {
            const reply = await app.call("GET", path(groupId), first.adminGlobal);
            assert.equal(reply.status, 200);
            return ((reply.body.data as Body).expenses as Body).totalInCents;
        };
        assert.equal(await totalOf(first.group.id), 400);
        assert.equal(await totalOf(second.group.id), 800);
        const missing = await app.call("GET", path(randomUUID()), first.adminGlobal);
        assert.equal(missing.status, 404);
        assert.equal(errorCode(missing), "not_found");
    });
});

void test("R12: un id inexistente o mal formado es 403 para un miembro y 404 para el administrador", async () => {
    await withProjection(async (app) => {
        const w = await summaryWorld(app);
        for (const id of [randomUUID(), "no-es-uuid", "123"]) {
            assert.equal((await app.call("GET", path(id), w.ana)).status, 403, id);
            assert.equal((await app.call("GET", path(id), w.adminGlobal)).status, 404, id);
        }
    });
});

void test("R12: quien deja el hogar pierde el acceso en la siguiente peticion", async () => {
    await withProjection(async (app, runner) => {
        const w = await summaryWorld(app);
        await w.spend(w.carla, 400);
        await runner.idle();
        assert.equal((await app.call("GET", path(w.group.id), w.lector)).status, 200);
        const removal = await app.call(
            "DELETE",
            `/api/v1/grupohogares/${w.group.id}/miembros/${w.lector.user.id}`,
            w.ana,
        );
        assert.equal(removal.status, 204);
        assert.equal((await app.call("GET", path(w.group.id), w.lector)).status, 403);
    });
});

void test("R12: el cuerpo del 403 es el mismo exista o no el hogar y no lleva datos ni existencia", async () => {
    await withProjection(async (app, runner) => {
        const w = await summaryWorld(app);
        await w.spend(w.carla, 4321);
        await runner.idle();
        const real = await app.call("GET", path(w.group.id), w.ajeno);
        const phantom = await app.call("GET", path(randomUUID()), w.ajeno);
        assert.equal(real.status, 403);
        assert.deepEqual(real.body, phantom.body);
        assert.equal(errorCode(real), "forbidden");
        assert.doesNotMatch(JSON.stringify(real.body), /4321|expenses|groupId|consistency|data/);
    });
});

void test("R12: un administrador global sin ser miembro ve el resumen y un lector global solo el de su hogar", async () => {
    await withProjection(async (app, runner) => {
        const w = await summaryWorld(app);
        await w.spend(w.carla, 400);
        await runner.idle();
        assert.equal((await app.call("GET", path(w.group.id), w.adminGlobal)).status, 200);
        assert.equal(w.lectorGlobal.user.role, UserRole.READER);
        assert.equal((await app.call("GET", path(w.group.id), w.lectorGlobal)).status, 403);
    });
});
