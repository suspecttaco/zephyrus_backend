import { test } from "node:test";
import assert from "node:assert/strict";
import { MovementType } from "../src/domain/enums.js";
import type { Body, Reply } from "./support/entities-support.js";
import { seedDebit, seedMovement, withCycleWorld } from "./support/statement-cycle-world.js";

const ALL = "/api/v1/movimientos";
const own = (accountId: string): string => `/api/v1/cuentas/${accountId}/movimientos`;
const descriptions = (reply: Reply): string[] => (reply.body.data as Body[]).map((row) => String(row.description));
const encode = encodeURIComponent;

const DESCRIPTIONS = [
    "Nómina diciembre",
    "NÓMINA extra",
    "Super Walmart",
    "super barrio",
    "100% real",
    "a_b",
    "axb",
    "C:\\dir",
    "O'Brien",
    "Ñandú",
];

async function seedCorpus(world: Parameters<Parameters<typeof withCycleWorld>[0]>[0]) {
    const { app, ana, beto } = world;
    const account = await seedDebit(app.repos, ana.user.id, "Debito");
    const other = await seedDebit(app.repos, ana.user.id, "Tarjeta");
    for (const [index, description] of DESCRIPTIONS.entries()) {
        await seedMovement(app.repos, {
            accountId: index % 2 === 0 ? account.id : other.id,
            description,
            cents: 100 + index,
            date: `2026-11-${String(index + 1).padStart(2, "0")}T18:00:00.000Z`,
        });
    }
    const victim = await seedDebit(app.repos, beto.user.id, "Ajena");
    await seedMovement(app.repos, {
        accountId: victim.id,
        description: "Super ajeno",
        date: "2026-11-05T18:00:00.000Z",
    });
    return { account, other };
}

void test("R1: q encuentra la subcadena sin distinguir mayúsculas, al inicio, medio y final, en ambos endpoints", async () => {
    await withCycleWorld(async (world) => {
        const { app, ana } = world;
        const { account } = await seedCorpus(world);
        for (const [q, expected] of [
            ["SUPER", ["super barrio", "Super Walmart"]],
            ["super w", ["Super Walmart"]],
            ["barrio", ["super barrio"]],
            ["rio", ["super barrio"]],
            ["nómina", ["NÓMINA extra", "Nómina diciembre"]],
            ["ñandú", ["Ñandú"]],
        ] as const) {
            const reply = await app.call("GET", `${ALL}?q=${encode(q)}`, ana);
            assert.equal(reply.status, 200, q);
            assert.deepEqual(descriptions(reply), expected, q);
            assert.equal(reply.body.total, expected.length, q);
            assert.equal(reply.body.totalPages, 1, q);
        }
        const scoped = await app.call("GET", `${own(account.id)}?q=nómina&sortBy=amountInCents&order=asc`, ana);
        assert.deepEqual(descriptions(scoped), ["Nómina diciembre"]);
        assert.equal(scoped.body.total, 1);
        assert.deepEqual(descriptions(await app.call("GET", `${ALL}?q=%20Walmart%20`, ana)), ["Super Walmart"]);
    });
});

void test("R1: sin resultados responde 200 con total 0; la ñ no equivale a n", async () => {
    await withCycleWorld(async (world) => {
        const { app, ana } = world;
        await seedCorpus(world);
        for (const q of ["zzz", "NANDU", "%CC%81"]) {
            const reply = await app.call("GET", `${ALL}?q=${q}`, ana);
            assert.equal(reply.status, 200, q);
            assert.deepEqual(reply.body, { data: [], page: 1, limit: 50, total: 0, totalPages: 0 }, q);
        }
    });
});

void test("R2: q ignora acentos en ambos endpoints y en totals, y devuelve la descripción intacta", async () => {
    await withCycleWorld(async (world) => {
        const { app, ana } = world;
        const { account } = await seedCorpus(world);
        for (const q of ["nomina", "NÓMINA", "nómina".normalize("NFD")]) {
            const reply = await app.call("GET", `${ALL}?q=${encode(q)}&includeTotals=true`, ana);
            assert.equal(reply.status, 200, q);
            assert.deepEqual(descriptions(reply), ["NÓMINA extra", "Nómina diciembre"], q);
            assert.equal(reply.body.total, 2, q);
            assert.equal(reply.body.totalPages, 1, q);
            const totals = reply.body.totals as Body;
            assert.equal(totals.expenseCount, 2, q);
            assert.equal(totals.expenseInCents, 201, q);
        }
        const scoped = await app.call("GET", `${own(account.id)}?q=nomina&includeTotals=true`, ana);
        assert.deepEqual(descriptions(scoped), ["Nómina diciembre"]);
        assert.equal((scoped.body.totals as Body).expenseInCents, 100);
        assert.deepEqual(descriptions(await app.call("GET", `${ALL}?q=walmárt`, ana)), ["Super Walmart"]);
        const enye = await app.call("GET", `${ALL}?q=${encode("ñandu")}`, ana);
        assert.deepEqual(descriptions(enye), ["Ñandú"]);
    });
});

void test("R3: % _ y la barra invertida se buscan como texto y ninguna entrada se interpreta como SQL", async () => {
    await withCycleWorld(async (world) => {
        const { app, ana } = world;
        await seedCorpus(world);
        for (const [q, expected] of [
            ["%", ["100% real"]],
            ["_", ["a_b"]],
            ["a_b", ["a_b"]],
            ["\\", ["C:\\dir"]],
            ["o'brien", ["O'Brien"]],
        ] as const) {
            const reply = await app.call("GET", `${ALL}?q=${encode(q)}`, ana);
            assert.equal(reply.status, 200, q);
            assert.deepEqual(descriptions(reply), expected, q);
        }
        const before = await app.call("GET", ALL, ana);
        for (const q of ["'; DROP TABLE movements; --", "' OR 1=1 --", '" OR ""="', "%' OR '1'='1"]) {
            const reply = await app.call("GET", `${ALL}?q=${encode(q)}`, ana);
            assert.equal(reply.status, 200, q);
            assert.deepEqual(reply.body.data, [], q);
            assert.equal(reply.body.total, 0, q);
        }
        assert.deepEqual((await app.call("GET", ALL, ana)).body, before.body);
        assert.equal(before.body.total, DESCRIPTIONS.length);
    });
});

void test("R1: q se combina con AND con type, category, from, to, accountIds y la paginación", async () => {
    await withCycleWorld(async (world) => {
        const { app, ana } = world;
        const { account, other } = await seedCorpus(world);
        await seedMovement(app.repos, {
            accountId: account.id,
            type: MovementType.INCOME,
            description: "Super reembolso",
            cents: 777,
            date: "2026-11-20T18:00:00.000Z",
        });
        const income = await app.call("GET", `${ALL}?q=super&type=INCOME`, ana);
        assert.deepEqual(descriptions(income), ["Super reembolso"]);
        const ranged = await app.call("GET", `${ALL}?q=super&from=2026-11-04T00:00:00Z&to=2026-11-20T00:00:00Z`, ana);
        assert.deepEqual(descriptions(ranged), ["super barrio"]);
        const scoped = await app.call("GET", `${ALL}?q=super&accountIds=${other.id}`, ana);
        assert.deepEqual(descriptions(scoped), ["super barrio"]);
        const paged = await app.call("GET", `${ALL}?q=super&limit=1&page=2&order=asc&sortBy=date`, ana);
        assert.deepEqual(descriptions(paged), ["super barrio"]);
        assert.equal(paged.body.total, 3);
        assert.equal(paged.body.totalPages, 3);
        const byAccount = await app.call("GET", `${own(account.id)}?q=super&type=INCOME`, ana);
        assert.deepEqual(descriptions(byAccount), ["Super reembolso"]);
        const none = await app.call("GET", `${own(other.id)}?q=super&type=INCOME`, ana);
        assert.equal(none.body.total, 0);
    });
});

void test("R2: un q inválido responde 400 con details sobre q, también en el listado por cuenta", async () => {
    await withCycleWorld(async (world) => {
        const { app, ana } = world;
        const { account } = await seedCorpus(world);
        for (const path of [ALL, own(account.id)]) {
            for (const q of ["", "%20%20", "a".repeat(101), "%00", "a%0Ab"]) {
                const reply = await app.call("GET", `${path}?q=${q}`, ana);
                assert.equal(reply.status, 400, `${path} ${q.slice(0, 8)}`);
                const error = reply.body.error as { details: { field: string }[] };
                assert.deepEqual(
                    error.details.map((detail) => detail.field),
                    ["q"],
                );
            }
            assert.equal((await app.call("GET", `${path}?q=a&q=b`, ana)).status, 400);
        }
    });
});

void test("R11: sin q ni includeTotals ambos listados conservan su cuerpo y sus claves", async () => {
    await withCycleWorld(async (world) => {
        const { app, ana } = world;
        const { account } = await seedCorpus(world);
        for (const path of [ALL, own(account.id)]) {
            const reply = await app.call("GET", path, ana);
            assert.equal(reply.status, 200);
            assert.deepEqual(Object.keys(reply.body).sort(), ["data", "limit", "page", "total", "totalPages"]);
        }
        assert.equal((await app.call("GET", ALL, ana)).body.total, DESCRIPTIONS.length);
    });
});
