import { test } from "node:test";
import assert from "node:assert/strict";
import { hashRefreshToken } from "../src/domain/refresh-token.js";
import { startRefreshApp } from "./support/refresh-http.js";
import { sessionWorld } from "./support/session-world.js";

void test("R6: dos renovaciones simultaneas del mismo token dan un 200 y un 409 y la familia queda intacta", async () => {
    const app = await startRefreshApp();
    try {
        const { body } = await app.signUp();
        const responses = await Promise.all([
            app.refresh({ refreshToken: body.refreshToken }),
            app.refresh({ refreshToken: body.refreshToken }),
        ]);
        assert.deepEqual(responses.map((response) => response.status).sort(), [200, 409]);
        const winner = responses.find((response) => response.status === 200);
        const session = (await winner?.json()) as { refreshToken: string };
        assert.equal((await app.refresh({ refreshToken: session.refreshToken })).status, 200);
    } finally {
        await app.close();
    }
});

void test("R6: diez renovaciones simultaneas dan exactamente un 200 y nueve 409, sin hijos duplicados", async () => {
    const app = await startRefreshApp();
    try {
        const { body } = await app.signUp();
        const responses = await Promise.all(
            Array.from({ length: 10 }, () => app.refresh({ refreshToken: body.refreshToken })),
        );
        const statuses = responses.map((response) => response.status);
        assert.equal(statuses.filter((status) => status === 200).length, 1);
        assert.equal(statuses.filter((status) => status === 409).length, 9);
        const user = await app.repos.userRepository.findByEmail("ana@example.com");
        assert.ok(user);
        assert.equal((await app.repos.refreshSessionRepository.activeFamilies(user.id, app.clock.now())).length, 1);
    } finally {
        await app.close();
    }
});

void test("R6: el 409 no cuenta como fallo del limite aunque se repita mas veces que el umbral", async () => {
    const app = await startRefreshApp({ rateLimit: { maxAttempts: 2, windowSeconds: 900 } });
    try {
        const { body } = await app.signUp();
        const first = await app.refresh({ refreshToken: body.refreshToken });
        assert.equal(first.status, 200);
        for (let attempt = 0; attempt < 5; attempt += 1) {
            assert.equal((await app.refresh({ refreshToken: body.refreshToken })).status, 409);
        }
    } finally {
        await app.close();
    }
});

void test("R6: pasada la gracia con el reloj inyectado la misma segunda presentacion es reuso", async () => {
    const app = await startRefreshApp({ config: { reuseGraceMs: 10_000 } });
    try {
        const { body } = await app.signUp();
        await app.refresh({ refreshToken: body.refreshToken });
        app.clock.advance(10);
        assert.equal((await app.refresh({ refreshToken: body.refreshToken })).status, 409);
        app.clock.advance(1);
        assert.equal((await app.refresh({ refreshToken: body.refreshToken })).status, 401);
    } finally {
        await app.close();
    }
});

void test("R6: a nivel de aplicacion diez rotaciones en paralelo emiten un solo hijo del mismo padre", async () => {
    const world = sessionWorld();
    const user = await world.addUser();
    const issued = await world.issuer.issue(user);
    const outcomes = await Promise.all(
        Array.from({ length: 10 }, () =>
            world.refresh.execute({ refreshToken: issued.refreshToken, ip: "203.0.113.5" }),
        ),
    );
    assert.equal(outcomes.filter((outcome) => outcome.kind === "ok").length, 1);
    assert.equal(outcomes.filter((outcome) => outcome.kind === "conflict").length, 9);
    const parent = await world.repos.refreshSessionRepository.findByHashForUpdate(
        hashRefreshToken(issued.refreshToken),
    );
    assert.ok(parent);
    const leaf = await world.repos.refreshSessionRepository.latestOfFamily(parent.familyId);
    assert.equal(leaf?.parentId, parent.id);
});
