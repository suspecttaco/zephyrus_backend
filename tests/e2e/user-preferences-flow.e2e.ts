import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { connectTestDataSource } from "../integration/postgres-test-support.js";
import { contracted, dropQueueKeys, prepareDatabase, startRealServer } from "../support/e2e-flow.js";
import type { RealServer } from "../support/e2e-flow.js";
import { SEED_TEST_PASSWORD } from "../support/hasher-support.js";
import { PASSWORD } from "../support/live-api.js";

const API = "/api/v1";

let server: RealServer;

interface Person {
    id: string;
    token: string;
}

const run = randomUUID().slice(0, 8);
const people: { ana?: Person; beto?: Person; admin?: Person } = {};

const who = (name: keyof typeof people): Person => {
    const person = people[name];
    assert.ok(person, `${name} must be registered by an earlier step`);
    return person;
};

before(async () => {
    await prepareDatabase();
    server = await startRealServer();
});

after(async () => {
    await server.stop();
    await dropQueueKeys(server.queuePrefix);
});

const call = (person: Person | undefined, method: string, path: string, body?: unknown) =>
    contracted(server.base, method, path, person?.token, body);

async function register(name: string): Promise<Person> {
    const email = `${name}-${run}@example.test`;
    const created = await call(undefined, "POST", `${API}/auth/register`, { email, password: PASSWORD, name });
    assert.equal(created.status, 201);
    const login = await call(undefined, "POST", `${API}/auth/login`, { email, password: PASSWORD });
    assert.equal(login.status, 200);
    return { id: (created.body.user as { id: string }).id, token: String(login.body.accessToken) };
}

const mine = (name: "ana" | "beto") => `${API}/usuarios/${who(name).id}/preferencias`;

void test("E2E preferencias paso 1: las personas y el administrador sembrado", async () => {
    people.ana = await register("ana");
    people.beto = await register("beto");
    const login = await call(undefined, "POST", `${API}/auth/login`, {
        email: "admin@zephyrus.test",
        password: SEED_TEST_PASSWORD,
    });
    assert.equal(login.status, 200);
    people.admin = {
        id: (login.body.user as { id: string }).id,
        token: String(login.body.accessToken),
    };
});

void test("E2E preferencias paso 2: lectura inicial con defectos y catálogos completos", async () => {
    const initial = await call(who("ana"), "GET", mine("ana"));
    assert.equal(initial.status, 200);
    assert.deepEqual(initial.body, {
        userId: who("ana").id,
        currency: "MXN",
        theme: "LIGHT",
        locale: "es-MX",
        updatedAt: null,
    });
    const currencies = await call(who("beto"), "GET", `${API}/monedas`);
    assert.equal(currencies.status, 200);
    assert.equal((currencies.body.data as unknown[]).length, 15);
    const locales = await call(who("beto"), "GET", `${API}/locales`);
    assert.equal(locales.status, 200);
    assert.equal((locales.body.data as unknown[]).length, 7);
});

void test("E2E preferencias paso 3: PATCH de moneda, tema y locale, lectura posterior y reinicio con null", async () => {
    const saved = await call(who("ana"), "PATCH", mine("ana"), { currency: "USD", theme: "DARK", locale: "en-US" });
    assert.equal(saved.status, 200);
    assert.deepEqual([saved.body.currency, saved.body.theme, saved.body.locale], ["USD", "DARK", "en-US"]);
    assert.equal(typeof saved.body.updatedAt, "string");
    const reread = await call(who("ana"), "GET", mine("ana"));
    assert.deepEqual(reread.body, saved.body);

    const partial = await call(who("ana"), "PATCH", mine("ana"), { locale: null });
    assert.equal(partial.status, 200);
    assert.deepEqual([partial.body.currency, partial.body.locale], ["USD", "es-MX"]);

    const rejected = await call(who("ana"), "PATCH", mine("ana"), { locale: "fr-FR" });
    assert.equal(rejected.status, 400);
    const after = await call(who("ana"), "GET", mine("ana"));
    assert.deepEqual(after.body, partial.body);
});

void test("E2E preferencias paso 4: lo ajeno da 404, también al administrador, y la víctima queda intacta", async () => {
    const before = await call(who("ana"), "GET", mine("ana"));
    for (const person of [who("beto"), who("admin")]) {
        assert.equal((await call(person, "GET", mine("ana"))).status, 404);
        assert.equal((await call(person, "PATCH", mine("ana"), { theme: "LIGHT" })).status, 404);
    }
    assert.equal((await call(undefined, "GET", mine("ana"))).status, 401);
    assert.deepEqual((await call(who("ana"), "GET", mine("ana"))).body, before.body);
    assert.equal((await call(who("beto"), "GET", mine("beto"))).body.currency, "MXN");
});

void test("E2E preferencias paso 5: el evento está en la bitácora propia y no en la del administrador", async () => {
    const own = await call(who("ana"), "GET", `${API}/eventos?agregado=user_preferences`);
    assert.equal(own.status, 200);
    const events = own.body.data as { type: string; actorId: string }[];
    assert.equal(events.length, 2);
    assert.ok(events.every((event) => event.type === "user_preferences.updated" && event.actorId === who("ana").id));
    const viaAdmin = await call(who("admin"), "GET", `${API}/eventos?agregado=user_preferences`);
    assert.equal(viaAdmin.body.total, 0);
    const audit = await call(who("admin"), "GET", `${API}/audit-logs?entidad=user_preferences`);
    assert.equal(audit.body.total, 0);
});

void test("E2E preferencias paso 6: la baja del usuario borra la fila", async () => {
    const dataSource = await connectTestDataSource();
    try {
        const count = async (): Promise<number> =>
            (
                await dataSource.query<unknown[]>(`SELECT 1 FROM preferencias_usuario WHERE user_id = $1`, [
                    who("ana").id,
                ])
            ).length;
        assert.equal(await count(), 1);
        assert.equal((await call(who("admin"), "DELETE", `${API}/usuarios/${who("ana").id}`)).status, 204);
        assert.equal(await count(), 0);
    } finally {
        await dataSource.destroy();
    }
    assert.equal((await call(who("ana"), "GET", mine("ana"))).status, 401);
});
