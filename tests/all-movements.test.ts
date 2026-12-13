import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { AccountType, MovementCategory, MovementType } from "../src/domain/enums.js";
import type { Body } from "./support/entities-support.js";
import { withDebtWorld } from "./support/personal-debt-http.js";
import { seedDebit, seedMovement, withCycleWorld } from "./support/statement-cycle-world.js";

const ALL = "/api/v1/movimientos";
const ITEM_KEYS = [
    "accountId",
    "accountName",
    "amountInCents",
    "cashLoan",
    "category",
    "createdAt",
    "date",
    "description",
    "destinationAccountId",
    "destinationAccountName",
    "id",
    "occurrenceDate",
    "postedDate",
    "receivable",
    "recurringPaymentId",
    "reimbursement",
    "type",
];
const PAGE_KEYS = ["data", "limit", "page", "total", "totalPages"];

const rows = (body: Body): Body[] => body.data as Body[];
const ids = (body: Body): string[] => rows(body).map((row) => String(row.id));

void test("R1 R4: forma exacta del envelope y del item, no-store, limites por omision 50 y vacio sin cuentas", async () => {
    await withCycleWorld(async ({ app, ana, beto }) => {
        const empty = await app.call("GET", ALL, beto);
        assert.equal(empty.status, 200);
        assert.equal(empty.headers.get("cache-control"), "no-store");
        assert.deepEqual(empty.body, { data: [], page: 1, limit: 50, total: 0, totalPages: 0 });

        const account = await seedDebit(app.repos, ana.user.id, "Nomina");
        const movement = await seedMovement(app.repos, {
            accountId: account.id,
            cents: 1_234,
            date: "2026-12-01T18:00:00.000Z",
            description: "Super",
        });
        const reply = await app.call("GET", ALL, ana);
        assert.deepEqual(Object.keys(reply.body).sort(), PAGE_KEYS);
        assert.equal(reply.body.total, 1);
        assert.equal(reply.body.totalPages, 1);
        assert.deepEqual(Object.keys(rows(reply.body)[0]).sort(), ITEM_KEYS);
        assert.deepEqual(rows(reply.body)[0], {
            id: movement.id,
            accountId: account.id,
            accountName: "Nomina",
            destinationAccountId: null,
            destinationAccountName: null,
            type: "EXPENSE",
            amountInCents: 1_234,
            category: null,
            description: "Super",
            date: "2026-12-01T18:00:00.000Z",
            createdAt: movement.createdAt.toISOString(),
            postedDate: null,
            recurringPaymentId: null,
            occurrenceDate: null,
            receivable: [],
            reimbursement: null,
            cashLoan: null,
        });
    });
});

void test("R1: lista las cuentas de todos los usuarios solo del solicitante y accountIds acota el alcance", async () => {
    await withCycleWorld(async ({ app, ana, beto }) => {
        const first = await seedDebit(app.repos, ana.user.id, "Primera");
        const second = await seedDebit(app.repos, ana.user.id, "Segunda");
        const theirs = await seedDebit(app.repos, beto.user.id, "Ajena");
        const a = await seedMovement(app.repos, { accountId: first.id, date: "2026-12-01T18:00:00.000Z" });
        const b = await seedMovement(app.repos, { accountId: second.id, date: "2026-12-02T18:00:00.000Z" });
        const c = await seedMovement(app.repos, { accountId: theirs.id, date: "2026-12-03T18:00:00.000Z" });

        const everything = await app.call("GET", ALL, ana);
        assert.deepEqual(ids(everything.body), [b.id, a.id]);
        assert.equal(everything.body.total, 2);
        const one = await app.call("GET", `${ALL}?accountIds=${first.id}`, ana);
        assert.deepEqual(ids(one.body), [a.id]);
        const both = await app.call("GET", `${ALL}?accountIds=${second.id.toUpperCase()},${first.id}`, ana);
        assert.deepEqual(ids(both.body), [b.id, a.id]);
        assert.deepEqual(ids((await app.call("GET", ALL, beto)).body), [c.id]);
        assert.deepEqual(ids((await app.call("GET", `${ALL}?accountIds=${theirs.id}`, beto)).body), [c.id]);
    });
});

void test("R2: una transferencia aparece una sola vez con los nombres vigentes, con y sin accountIds", async () => {
    await withCycleWorld(async ({ app, ana }) => {
        const source = await seedDebit(app.repos, ana.user.id, "Origen");
        const target = await seedDebit(app.repos, ana.user.id, "Destino");
        const transfer = await seedMovement(app.repos, {
            accountId: source.id,
            destinationAccountId: target.id,
            type: MovementType.TRANSFER,
            date: "2026-12-01T18:00:00.000Z",
        });
        const asserted = (body: Body): void => {
            assert.deepEqual(ids(body), [transfer.id]);
            assert.equal(rows(body)[0].accountName, "Origen");
            assert.equal(rows(body)[0].destinationAccountName, "Destino");
            assert.equal(rows(body)[0].destinationAccountId, target.id);
        };
        asserted((await app.call("GET", ALL, ana)).body);
        asserted((await app.call("GET", `${ALL}?accountIds=${source.id},${target.id}`, ana)).body);
        asserted((await app.call("GET", `${ALL}?accountIds=${target.id}`, ana)).body);
        asserted((await app.call("GET", `${ALL}?accountIds=${source.id}`, ana)).body);

        const renamed = await app.call("PUT", `/api/v1/accounts/${target.id}`, ana, { name: "Ahorro", type: "DEBIT" });
        assert.equal(renamed.status, 200);
        const after = await app.call("GET", ALL, ana);
        assert.equal(rows(after.body)[0].destinationAccountName, "Ahorro");
        assert.equal(rows(after.body)[0].accountName, "Origen");
    });
});

void test("R2: el item coincide con el del listado por cuenta mas los dos nombres", async () => {
    await withCycleWorld(async ({ app, ana }) => {
        const account = await seedDebit(app.repos, ana.user.id, "Cuenta");
        await seedMovement(app.repos, { accountId: account.id, date: "2026-12-01T18:00:00.000Z", cents: 77 });
        const byAccount = rows((await app.call("GET", `/api/v1/accounts/${account.id}/movements`, ana)).body)[0];
        const global = rows((await app.call("GET", ALL, ana)).body)[0];
        const { accountName, destinationAccountName, ...shared } = global;
        assert.equal(accountName, "Cuenta");
        assert.equal(destinationAccountName, null);
        assert.deepEqual(shared, byAccount);
    });
});

void test("R2: las marcas de deuda personal viajan en el listado global", async () => {
    await withDebtWorld(async (w) => {
        const debit = await w.account(w.ana, AccountType.DEBIT, 1_000);
        const contact = await w.contact(w.ana);
        const created = await w.create(w.ana, {
            contactId: contact,
            concept: "Tacos",
            amountInCents: 200,
            source: {
                type: "NEW_EXPENSE",
                accountId: debit,
                spentInCents: 600,
                category: "GROCERIES",
                description: "Comida",
            },
        });
        assert.equal(created.status, 201);
        const listed = await w.call("GET", ALL, w.ana);
        const food = rows(listed.body).find((row) => row.description === "Comida");
        assert.ok(food);
        assert.deepEqual(
            (food.receivable as Body[]).map((entry) => entry.remainingInCents),
            [200],
        );
        assert.equal(food.cashLoan, null);
    });
});

void test("R5: type, category, from y to filtran con AND y los limites de from y to son incluido y excluido", async () => {
    await withCycleWorld(async ({ app, ana }) => {
        const account = await seedDebit(app.repos, ana.user.id);
        const food = await seedMovement(app.repos, { accountId: account.id, date: "2026-12-01T00:00:00.000Z" });
        const income = await seedMovement(app.repos, {
            accountId: account.id,
            date: "2026-12-02T00:00:00.000Z",
            type: MovementType.INCOME,
        });
        const late = await seedMovement(app.repos, { accountId: account.id, date: "2026-12-03T00:00:00.000Z" });
        const query = async (qs: string): Promise<string[]> =>
            ids((await app.call("GET", `${ALL}?${qs}&order=asc`, ana)).body);
        assert.deepEqual(await query("type=INCOME"), [income.id]);
        assert.deepEqual(await query("type=EXPENSE"), [food.id, late.id]);
        assert.deepEqual(await query("category=GROCERIES"), []);
        assert.deepEqual(await query("from=2026-12-02T00:00:00.000Z"), [income.id, late.id]);
        assert.deepEqual(await query("to=2026-12-02T00:00:00.000Z"), [food.id]);
        assert.deepEqual(await query("from=2026-12-01T00:00:00.000Z&to=2026-12-03T00:00:00.000Z"), [
            food.id,
            income.id,
        ]);
        assert.deepEqual(await query("type=EXPENSE&from=2026-12-02T00:00:00.000Z"), [late.id]);
        const cinema = await seedMovement(app.repos, {
            accountId: account.id,
            date: "2026-12-04T00:00:00.000Z",
            category: MovementCategory.ENTERTAINMENT,
        });
        assert.deepEqual(await query("category=ENTERTAINMENT"), [cinema.id]);
    });
});

void test("R3: con 30 movimientos de la misma fecha, recorrer las paginas con limit 7 no repite ni omite en ningun orden", async () => {
    await withCycleWorld(async ({ app, ana }) => {
        const first = await seedDebit(app.repos, ana.user.id, "A");
        const second = await seedDebit(app.repos, ana.user.id, "B");
        const inserted: string[] = [];
        for (let index = 0; index < 30; index += 1) {
            const movement = await seedMovement(app.repos, {
                accountId: index % 2 === 0 ? first.id : second.id,
                date: "2026-12-01T18:00:00.000Z",
                cents: 100 + (index % 3),
            });
            inserted.push(movement.id);
        }
        const walk = async (qs: string): Promise<string[]> => {
            const seen: string[] = [];
            for (let page = 1; page <= 5; page += 1) {
                const reply = await app.call("GET", `${ALL}?limit=7&page=${String(page)}&${qs}`, ana);
                assert.equal(reply.status, 200);
                assert.equal(reply.body.total, 30);
                assert.equal(reply.body.totalPages, 5);
                seen.push(...ids(reply.body));
            }
            return seen;
        };
        assert.deepEqual(await walk("sortBy=date&order=asc"), inserted);
        assert.deepEqual(await walk("sortBy=date&order=desc"), [...inserted].reverse());
        const byAmount = await walk("sortBy=amountInCents&order=asc");
        assert.equal(new Set(byAmount).size, 30);
        assert.deepEqual(byAmount, [
            ...inserted.filter((_, index) => index % 3 === 0),
            ...inserted.filter((_, index) => index % 3 === 1),
            ...inserted.filter((_, index) => index % 3 === 2),
        ]);
        const byAmountDesc = await walk("sortBy=amountInCents&order=desc");
        assert.deepEqual(byAmountDesc, [
            ...inserted.filter((_, index) => index % 3 === 2).reverse(),
            ...inserted.filter((_, index) => index % 3 === 1).reverse(),
            ...inserted.filter((_, index) => index % 3 === 0).reverse(),
        ]);
    });
});

void test("R4: una pagina fuera de rango responde 200 vacia con el total; limit 200 se admite y 201 o la ventana dan 400", async () => {
    await withCycleWorld(async ({ app, ana }) => {
        const account = await seedDebit(app.repos, ana.user.id);
        for (let index = 0; index < 3; index += 1) {
            await seedMovement(app.repos, { accountId: account.id, date: "2026-12-01T18:00:00.000Z" });
        }
        const beyond = await app.call("GET", `${ALL}?page=9&limit=2`, ana);
        assert.equal(beyond.status, 200);
        assert.deepEqual(beyond.body, { data: [], page: 9, limit: 2, total: 3, totalPages: 2 });
        assert.equal((await app.call("GET", `${ALL}?limit=200`, ana)).status, 200);
        const tooMany = await app.call("GET", `${ALL}?limit=201`, ana);
        assert.equal(tooMany.status, 400);
        const window = await app.call("GET", `${ALL}?page=102&limit=200`, ana);
        assert.equal(window.status, 400);
        assert.deepEqual((window.body.error as Body).details, [
            { field: "page", message: "The page window cannot exceed 20000 rows; narrow with from and to." },
        ]);
        assert.equal((await app.call("GET", `${ALL}?page=101&limit=200`, ana)).status, 200);
        assert.equal(
            (await app.call("GET", `${ALL}?from=2026-12-02T00:00:00Z&to=2026-12-01T00:00:00Z`, ana)).status,
            400,
        );
        assert.equal((await app.call("GET", `${ALL}?search=x`, ana)).status, 400);
        assert.equal(
            (await app.call("GET", `${ALL}?accountIds=${randomUUID()},${randomUUID()}&accountIds=x`, ana)).status,
            400,
        );
    });
});

void test("R16: el listado no escribe, no emite eventos ni cambia saldos", async () => {
    await withCycleWorld(async ({ app, ana }) => {
        const account = await seedDebit(app.repos, ana.user.id);
        await seedMovement(app.repos, { accountId: account.id, date: "2026-12-01T18:00:00.000Z" });
        const eventsBefore = (await app.repos.eventRepository.readAfter(0, 100)).length;
        const movementsBefore = await app.repos.movementRepository.findByAccount(account.id);
        const balanceBefore = (await app.repos.accountRepository.findById(account.id))?.currentBalance.amountInCents;
        for (let index = 0; index < 3; index += 1) assert.equal((await app.call("GET", ALL, ana)).status, 200);
        assert.equal((await app.repos.eventRepository.readAfter(0, 100)).length, eventsBefore);
        assert.deepEqual(await app.repos.movementRepository.findByAccount(account.id), movementsBefore);
        assert.equal(
            (await app.repos.accountRepository.findById(account.id))?.currentBalance.amountInCents,
            balanceBefore,
        );
    });
});
