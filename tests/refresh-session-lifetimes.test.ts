import { test } from "node:test";
import assert from "node:assert/strict";
import { readJson } from "./helpers.js";
import { startRefreshApp } from "./support/refresh-http.js";

const DAY = 86_400;

void test("R4: el dia 6 renueva y la ventana deslizante vuelve a ser de 7 dias", async () => {
    const app = await startRefreshApp();
    try {
        const { body } = await app.signUp();
        app.clock.advance(6 * DAY);
        const response = await app.refresh({ refreshToken: body.refreshToken });
        assert.equal(response.status, 200);
        assert.equal((await readJson(response)).refreshExpiresIn, 7 * DAY);
    } finally {
        await app.close();
    }
});

void test("R4: el dia 8 sin uso el token esta vencido, responde 401 y no emite nada", async () => {
    const app = await startRefreshApp();
    try {
        const { body } = await app.signUp();
        app.clock.advance(8 * DAY);
        const response = await app.refresh({ refreshToken: body.refreshToken });
        assert.equal(response.status, 401);
        assert.equal(response.headers.get("www-authenticate"), "Bearer");
        const user = await app.repos.userRepository.findByEmail("ana@example.com");
        assert.ok(user);
        assert.equal((await app.repos.refreshSessionRepository.activeFamilies(user.id, app.clock.now())).length, 0);
    } finally {
        await app.close();
    }
});

void test("R4: el vencimiento exacto de 7 dias ya no sirve y un segundo antes si", async () => {
    const app = await startRefreshApp();
    try {
        const first = await app.signUp();
        app.clock.advance(7 * DAY - 1);
        const okResponse = await app.refresh({ refreshToken: first.body.refreshToken });
        assert.equal(okResponse.status, 200);
        const rotated = await readJson(okResponse);
        app.clock.advance(7 * DAY);
        assert.equal((await app.refresh({ refreshToken: rotated.refreshToken })).status, 401);
    } finally {
        await app.close();
    }
});

void test("R4: usando el token cada 6 dias se llega al dia 30, el ultimo token queda capado al tope y luego 401", async () => {
    const app = await startRefreshApp();
    try {
        const { body } = await app.signUp();
        let token = body.refreshToken as string;
        for (let day = 6; day <= 24; day += 6) {
            app.clock.advance(6 * DAY);
            const response = await app.refresh({ refreshToken: token });
            assert.equal(response.status, 200, `dia ${String(day)}`);
            const session = await readJson(response);
            assert.equal(session.refreshExpiresIn, Math.min(7, 30 - day) * DAY, `dia ${String(day)}`);
            token = session.refreshToken as string;
        }
        app.clock.advance(5 * DAY);
        const capped = await app.refresh({ refreshToken: token });
        assert.equal(capped.status, 200);
        const last = await readJson(capped);
        assert.equal(last.refreshExpiresIn, DAY);
        app.clock.advance(DAY);
        assert.equal((await app.refresh({ refreshToken: last.refreshToken })).status, 401);
    } finally {
        await app.close();
    }
});

void test("R4: las duraciones configuradas rigen la ventana y el access token conserva su vida", async () => {
    const app = await startRefreshApp({ config: { idleTtlMs: 3_600_000, absoluteTtlMs: 7_200_000 } });
    try {
        const { body } = await app.signUp();
        assert.equal(body.refreshExpiresIn, 3600);
        assert.equal(body.expiresIn, 900);
        app.clock.advance(3000);
        const renewed = await readJson(await app.refresh({ refreshToken: body.refreshToken }));
        assert.equal(renewed.refreshExpiresIn, 3600);
        assert.equal(renewed.expiresIn, 900);
        app.clock.advance(3500);
        const capped = await readJson(await app.refresh({ refreshToken: renewed.refreshToken }));
        assert.equal(capped.refreshExpiresIn, 700);
    } finally {
        await app.close();
    }
});
