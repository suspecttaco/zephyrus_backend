import { test } from "node:test";
import assert from "node:assert/strict";
import { AccountType, MovementCategory, MovementType, UserRole } from "../src/domain/enums.js";
import { errorCode, withEntities } from "./support/entities-support.js";
import type { Actor, Body, EntitiesApp, Reply } from "./support/entities-support.js";
import { reportsHttpWorld } from "./support/reports-http.js";
import { addAccount, addMovement } from "./support/report-facts.js";

const NOW = new Date("2026-11-24T18:00:00Z");
const CLOCK = { now: () => NOW };
const BALANCE = "/api/v1/reportes/personal/balance";
const DISTRIBUTION = "/api/v1/reportes/personal/distribucion-gastos";
const EMPTY = { totalInCents: 0, byAccount: [], byCategory: [] };

const data = (reply: Reply): Body => reply.body.data as Body;
const query = (path: string, search: string): string => (search === "" ? path : `${path}?${search}`);

async function seedOwn(app: EntitiesApp, who: Actor) {
    const debit = await addAccount(app.repos, { userId: who.user.id, name: "Nomina", balanceInCents: 10_000 });
    const card = await addAccount(app.repos, { userId: who.user.id, name: "Visa", type: AccountType.CREDIT });
    await addMovement(app.repos, debit.id, { type: MovementType.INCOME, amountInCents: 20_000 });
    await addMovement(app.repos, debit.id, { amountInCents: 1_500, category: MovementCategory.GROCERIES });
    await addMovement(app.repos, card.id, { amountInCents: 500 });
    return { debit, card };
}

void test("R1/R3/R8/R11/R14: ambas rutas traen el mismo personal que las del hogar, sin grupo y con no-store", async () => {
    await withEntities(async (app) => {
        const w = await reportsHttpWorld(app);
        await seedOwn(app, w.ana);
        await seedOwn(app, w.beto);
        const balance = await app.call("GET", BALANCE, w.ana);
        assert.equal(balance.status, 200);
        assert.equal(balance.headers.get("cache-control"), "no-store");
        assert.deepEqual(Object.keys(data(balance)).sort(), ["asOf", "personal"]);
        assert.ok(!Number.isNaN(Date.parse(String(data(balance).asOf))));
        assert.deepEqual(data(balance).personal, data(await w.get("balance", w.ana)).personal);
        assert.equal((data(balance).personal as Body).assetsInCents, 10_000);

        const spent = await app.call("GET", `${DISTRIBUTION}?mes=2026-11`, w.ana);
        assert.equal(spent.status, 200);
        assert.equal(spent.headers.get("cache-control"), "no-store");
        assert.deepEqual(Object.keys(data(spent)).sort(), ["period", "personal"]);
        const scoped = data(await w.get("distribucion-gastos", w.ana));
        assert.deepEqual(data(spent).period, scoped.period);
        assert.deepEqual(data(spent).personal, scoped.personal);
        assert.equal((data(spent).personal as Body).totalInCents, 2_000);
    }, CLOCK);
});

void test("R7/R8/R9: sin hogar, para lector y administrador del sistema, cada quien ve solo lo suyo", async () => {
    await withEntities(async (app) => {
        const owner = await app.actor();
        await seedOwn(app, owner);
        const own = await app.call("GET", DISTRIBUTION, owner);
        assert.equal(own.status, 200);
        assert.equal((data(own).personal as Body).totalInCents, 2_000);
        for (const role of [UserRole.MEMBER, UserRole.READER, UserRole.SYSTEM_ADMIN]) {
            const other = await app.actor(role);
            const balance = await app.call("GET", BALANCE, other);
            assert.equal(balance.status, 200, role);
            assert.deepEqual((data(balance).personal as Body).accounts, [], role);
            const spent = await app.call("GET", DISTRIBUTION, other);
            assert.equal(spent.status, 200, role);
            assert.deepEqual(data(spent).personal, EMPTY, role);
        }
    }, CLOCK);
});

void test("R4: mes, rango y ausencia de ambos se resuelven en la zona del usuario", async () => {
    await withEntities(async (app) => {
        const ana = await app.actor();
        const periodOf = async (search: string): Promise<unknown> => {
            const reply = await app.call("GET", query(DISTRIBUTION, search), ana);
            assert.equal(reply.status, 200, search);
            return data(reply).period;
        };
        const november = { from: "2026-11-01T06:00:00.000Z", to: "2026-12-01T06:00:00.000Z" };
        assert.deepEqual(await periodOf(""), november);
        assert.deepEqual(await periodOf("mes=2026-11"), november);
        assert.deepEqual(await periodOf("mes=11"), november);
        const range = "from=2026-10-01T00:00:00Z&to=2026-10-15T00:00:00Z";
        assert.deepEqual(await periodOf(range), {
            from: "2026-10-01T00:00:00.000Z",
            to: "2026-10-15T00:00:00.000Z",
        });
        const preferences = `/api/v1/usuarios/${ana.user.id}/preferencias`;
        const saved = await app.call("PATCH", preferences, ana, {
            currency: "MXN",
            locale: "es-MX",
            timeZone: "Asia/Tokyo",
        });
        assert.equal(saved.status, 200, JSON.stringify(saved.body));
        assert.deepEqual(await periodOf("mes=2026-11"), {
            from: "2026-10-31T15:00:00.000Z",
            to: "2026-11-30T15:00:00.000Z",
        });
    }, CLOCK);
});

void test("R2/R5: cualquier parametro no admitido o periodo invalido responde 400 con el campo", async () => {
    await withEntities(async (app) => {
        const ana = await app.actor();
        const rejected = async (path: string, field: string): Promise<void> => {
            const reply = await app.call("GET", path, ana);
            assert.equal(reply.status, 400, path);
            assert.equal(errorCode(reply), "invalid_request", path);
            const { details } = reply.body.error as { details: { field: string }[] };
            assert.ok(
                details.some((detail) => detail.field === field),
                `${path}: ${JSON.stringify(details)}`,
            );
        };
        for (const [search, field] of [
            [`grupo=${crypto.randomUUID()}`, "grupo"],
            ["mes=2026-11", "mes"],
            ["from=2026-11-01T00:00:00Z", "from"],
            ["to=2026-11-01T00:00:00Z", "to"],
            ["userId=x", "userId"],
        ]) {
            await rejected(`${BALANCE}?${search}`, field);
        }
        const from = "from=2026-01-01T00:00:00Z";
        for (const [search, field] of [
            [`mes=2026-11&${from}&to=2026-02-01T00:00:00Z`, "mes"],
            [from, "from"],
            ["to=2026-02-01T00:00:00Z", "from"],
            [`${from}&to=2026-01-01T00:00:00Z`, "from"],
            [`${from}&to=2027-02-01T00:00:00Z`, "to"],
            ["mes=2026-13", "mes"],
            ["from=ayer&to=hoy", "from"],
            [`grupo=${crypto.randomUUID()}`, "grupo"],
            ["userId=x", "userId"],
        ]) {
            await rejected(`${DISTRIBUTION}?${search}`, field);
        }
    }, CLOCK);
});

void test("R6: sobre el tope de hechos la distribucion responde 422 y el balance sigue en 200", async () => {
    await withEntities(
        async (app) => {
            const ana = await app.actor();
            await seedOwn(app, ana);
            const heavy = await app.call("GET", DISTRIBUTION, ana);
            assert.equal(heavy.status, 422);
            assert.equal(errorCode(heavy), "unprocessable_entity");
            assert.equal(heavy.body.data, undefined);
            assert.equal((await app.call("GET", BALANCE, ana)).status, 200);
        },
        { ...CLOCK, reportMaxFacts: 1 },
    );
});

void test("R10/R12: sin sesion 401 antes de validar; GET y HEAD se admiten y lo demas es 405", async () => {
    await withEntities(async (app) => {
        const ana = await app.actor();
        for (const path of [BALANCE, DISTRIBUTION]) {
            assert.equal((await app.call("GET", `${path}?grupo=x`)).status, 401, path);
            const head = await app.send("HEAD", path, { token: ana.token });
            assert.equal(head.status, 200, path);
            for (const method of ["POST", "PUT", "PATCH", "DELETE"]) {
                const reply = await app.send(method, path, { token: ana.token });
                await reply.arrayBuffer();
                assert.equal(reply.status, 405, `${method} ${path}`);
                assert.equal(reply.headers.get("allow"), "GET, HEAD", `${method} ${path}`);
            }
        }
    }, CLOCK);
});
