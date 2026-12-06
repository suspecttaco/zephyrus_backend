import { test } from "node:test";
import assert from "node:assert/strict";
import { rows } from "./support/entities-support.js";
import { withContactWorld } from "./support/contact-http.js";

void test("R16: el flujo completo de la agenda de contactos sobre el servidor real en memoria", async () => {
    await withContactWorld(async (world) => {
        const withMail = await world.create(world.ana, { name: "  Luis Perez ", email: "Luis@Example.com" });
        assert.equal(withMail.status, 201);
        assert.deepEqual(Object.keys(withMail.body).sort(), [
            "archived",
            "archivedAt",
            "createdAt",
            "email",
            "id",
            "name",
            "updatedAt",
        ]);
        assert.equal(withMail.body.name, "Luis Perez");
        assert.equal(withMail.body.email, "luis@example.com");
        const id = String(withMail.body.id);

        const withoutMail = await world.create(world.ana, { name: "Marta" });
        assert.equal(withoutMail.status, 201);
        assert.equal(withoutMail.body.email, null);

        assert.equal((await world.create(world.ana, { name: "luis perez" })).status, 409);
        assert.equal((await world.create(world.ana, { name: "Otro", email: "LUIS@example.com" })).status, 409);
        assert.equal((await world.create(world.ana, { name: "" })).status, 400);

        const listed = await world.list(world.ana);
        assert.deepEqual(
            [listed.status, listed.body.total, rows(listed.body).map((row) => row.name)],
            [200, 2, ["Luis Perez", "Marta"]],
        );
        assert.equal((await world.list(world.ana, "buscar=example.com")).body.total, 1);

        const renamed = await world.patch(world.ana, id, { name: "Luis P.", email: null });
        assert.deepEqual([renamed.status, renamed.body.name, renamed.body.email], [200, "Luis P.", null]);

        const archived = await world.archive(world.ana, id);
        assert.deepEqual([archived.status, archived.body.archived], [200, true]);
        assert.equal((await world.archive(world.ana, id)).status, 409);
        assert.equal((await world.patch(world.ana, id, { name: "Nuevo" })).status, 409);
        assert.equal((await world.list(world.ana)).body.total, 1);
        assert.equal((await world.list(world.ana, "estado=ARCHIVED")).body.total, 1);

        const restored = await world.restore(world.ana, id);
        assert.deepEqual([restored.status, restored.body.archived], [200, false]);
        assert.equal((await world.restore(world.ana, id)).status, 409);

        assert.equal((await world.get(world.beto, id)).status, 404);
        assert.equal((await world.patch(world.beto, id, { name: "Hack" })).status, 404);
        assert.equal((await world.remove(world.beto, id)).status, 404);
        assert.equal((await world.get(world.admin, id)).status, 404);
        assert.equal((await world.list(world.beto)).body.total, 0);
        assert.equal((await world.get(world.ana, "no-es-uuid")).status, 404);
        assert.equal((await world.list(undefined)).status, 401);
        assert.equal((await world.create(world.lectorGlobal, { name: "X" })).status, 403);

        assert.equal((await world.remove(world.ana, id)).status, 204);
        assert.equal((await world.get(world.ana, id)).status, 404);
        assert.equal((await world.list(world.ana)).body.total, 1);
    });
});
