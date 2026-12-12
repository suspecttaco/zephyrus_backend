import { test } from "node:test";
import assert from "node:assert/strict";
import { UserRole } from "../src/domain/enums.js";
import { withEntities } from "./support/entities-support.js";

const MACHINE_PREFIX = "/api/v1/liquidacionpagos/1/";
const ALLOWED = [200, 400, 401, 403, 404, 422];
const STATE_BODY = { estado: "CONFIRMADO" };

interface TransitionLine {
    method: "PATCH";
    path: string;
    body: Record<string, string>;
}

const LINES: readonly TransitionLine[] = [
    { method: "PATCH", path: `${MACHINE_PREFIX}estado`, body: STATE_BODY },
    ...["calculada_pendiente", "notificada", "pagada_en_revision", "verificada_liquidada", "anulada"].map(
        (suffix): TransitionLine => ({ method: "PATCH", path: `${MACHINE_PREFIX}${suffix}`, body: {} }),
    ),
];

void test("R16: sin token cada linea responde 401, tambien con su cuerpo", async () => {
    await withEntities(async (app) => {
        for (const line of LINES) {
            assert.equal((await app.call(line.method, line.path, undefined, line.body)).status, 401, line.path);
        }
    });
});

void test("R16: el rol lector global recibe 403 en las seis rutas de transicion", async () => {
    await withEntities(async (app) => {
        const reader = await app.actor(UserRole.READER);
        assert.equal(LINES.length, 6);
        for (const line of LINES) {
            assert.equal((await app.call(line.method, line.path, reader, line.body)).status, 403, line.path);
        }
    });
});

void test("R16: miembro y administrador global responden dentro del conjunto esperado, sin 5xx ni 405", async () => {
    await withEntities(async (app) => {
        const member = await app.actor(UserRole.MEMBER);
        const admin = await app.actor(UserRole.HOUSEHOLD_ADMIN);
        for (const line of LINES) {
            for (const [name, who] of [
                ["miembro", member],
                ["administrador", admin],
            ] as const) {
                const status = (await app.call(line.method, line.path, who, line.body)).status;
                assert.ok(ALLOWED.includes(status), `${name} ${line.path}: ${String(status)}`);
                assert.ok(status < 500 && status !== 405, `${name} ${line.path}: ${String(status)}`);
            }
        }
    });
});

void test("R16: el id 1 da 403 al miembro y 404 al administrador global en las cinco transiciones", async () => {
    await withEntities(async (app) => {
        const member = await app.actor(UserRole.MEMBER);
        const admin = await app.actor(UserRole.HOUSEHOLD_ADMIN);
        for (const line of LINES.filter((entry) => !entry.path.endsWith("/estado"))) {
            assert.equal((await app.call(line.method, line.path, member, line.body)).status, 403, line.path);
            assert.equal((await app.call(line.method, line.path, admin, line.body)).status, 404, line.path);
        }
    });
});

void test("R16/R18: PATCH /liquidacionpagos/1/estado con { estado: CONFIRMADO } da 401 anonimo, 403 lector y 400 a miembro y administrador", async () => {
    const line = LINES.find((entry) => entry.path.endsWith("/estado"));
    assert.ok(line);
    await withEntities(async (app) => {
        const reader = await app.actor(UserRole.READER);
        const member = await app.actor(UserRole.MEMBER);
        const admin = await app.actor(UserRole.HOUSEHOLD_ADMIN);
        const status = async (who?: typeof member) => (await app.call(line.method, line.path, who, line.body)).status;
        assert.equal(await status(undefined), 401);
        assert.equal(await status(reader), 403);
        assert.equal(await status(member), 400);
        assert.equal(await status(admin), 400);
        const valid = { estado: "NOTIFIED" };
        assert.equal((await app.call(line.method, line.path, member, valid)).status, 403);
        assert.equal((await app.call(line.method, line.path, admin, valid)).status, 404);
    });
});
