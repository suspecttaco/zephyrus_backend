import { test } from "node:test";
import assert from "node:assert/strict";
import { rows, withEntities } from "./support/entities-support.js";

void test("N76: crear un hogar, añadir por correo confirmado y ver nombres, rol y conteo", async () => {
    await withEntities(async (app) => {
        const ana = await app.actor(undefined, "ana@example.test");
        const beto = await app.actor(undefined, "beto@example.test");
        await app.repos.userRepository.save(beto.user.verifyEmail(new Date()));
        const created = await app.call("POST", "/api/v1/grupohogares", ana, { name: "Casa" });
        const path = `/api/v1/grupohogares/${String(created.body.id)}`;

        assert.equal((await app.call("POST", `${path}/miembros`, ana, { email: "beto@example.test" })).status, 201);

        const members = await app.call("GET", `${path}/miembros`, beto);
        assert.deepEqual(
            rows(members.body)
                .map((member) => member.email)
                .sort(),
            ["ana@example.test", "beto@example.test"],
        );
        const listed = await app.call("GET", "/api/v1/grupohogares", beto);
        assert.deepEqual(
            rows(listed.body).map((group) => [group.myRole, group.memberCount]),
            [["MEMBER", 2]],
        );
    });
});
