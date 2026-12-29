import { test } from "node:test";
import assert from "node:assert/strict";
import { rows, withEntities } from "./support/entities-support.js";
import { joinByInvitation } from "./support/invitations.js";

void test("N76: crear un hogar, invitar y ver nombres, rol y conteo", async () => {
    await withEntities(async (app) => {
        const ana = await app.actor(undefined, "ana@example.test");
        const beto = await app.actor(undefined, "beto@example.test");
        const created = await app.call("POST", "/api/v1/grupohogares", ana, { name: "Casa" });
        const path = `/api/v1/grupohogares/${String(created.body.id)}`;

        await joinByInvitation(
            (url, body) => app.call("POST", url, ana, body),
            (url, body) => app.call("POST", url, beto, body),
            String(created.body.id),
        );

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
