import { test } from "node:test";
import assert from "node:assert/strict";
import { startEntitiesApp } from "./support/entities-support.js";
import type { Body } from "./support/entities-support.js";

void test("dos altas de hogar simultaneas sin cuerpo dan 400", async () => {
    const app = await startEntitiesApp();
    try {
        const password = "Clave-Centinela-1234";
        const email = "carrera-smoke@example.com";
        const registered = await app.send("POST", "/api/v1/auth/register", {
            body: { email, password, name: "Persona" },
        });
        assert.equal(registered.status, 201);
        const login = await app.send("POST", "/api/v1/auth/login", { body: { email, password } });
        const token = String(((await login.json()) as Body).accessToken);

        const replies = await Promise.all(
            Array.from({ length: 2 }, () => app.send("POST", "/api/v1/grupohogares", { token })),
        );
        assert.deepEqual(
            replies.map((reply) => reply.status),
            [400, 400],
        );
    } finally {
        await app.close();
    }
});
