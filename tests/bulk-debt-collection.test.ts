import { randomUUID } from "node:crypto";
import { test } from "node:test";
import assert from "node:assert/strict";
import { GetContactReceivable } from "../src/application/use-cases/personal-debts/contact-receivable.js";
import { MemoryLoginAttemptStore } from "../src/application/memory-login-attempt-store.js";
import { fixedTimeZoneResolver } from "../src/application/time-zone-resolver.js";
import { WriteQuota } from "../src/application/write-quota.js";
import { DebtCollection } from "../src/domain/entities/debt-collection.js";
import { PersonalDebt } from "../src/domain/entities/personal-debt.js";
import { AccountType, PersonalDebtOrigin, UserRole } from "../src/domain/enums.js";
import { createMemoryRepositories } from "../src/infrastructure/memory/index.js";
import { seedWorld } from "./contracts/personal-debt-repository-contract.js";
import { DEMO_USER_ID } from "./contracts/fixtures.js";
import { bulkWorld, receivablePaths, rowsOf } from "./support/bulk-collection.js";
import type { BulkWorld } from "./support/bulk-collection.js";
import { errorCode } from "./support/entities-support.js";
import type { Body, EntitiesApp, Reply } from "./support/entities-support.js";
import { withDebtWorld } from "./support/personal-debt-http.js";
import type { DebtWorld } from "./support/personal-debt-http.js";

const STRANGER = "00000000-0000-4000-8000-000000000000";

const detailOf = (reply: Reply): Body => {
    assert.equal(reply.status, 409, JSON.stringify(reply.body));
    return (reply.body.error as { details: Body[] }).details[0];
};

const byId = (rows: Body[]): string[] => rows.map((row) => String(row.debtId ?? row.id));

async function footprint(app: EntitiesApp, w: DebtWorld, world: BulkWorld) {
    const debts = await app.repos.personalDebtRepository.findIdsByCreditor(w.ana.user.id);
    const collected = await Promise.all(
        debts.sort().map(async (id) => ({
            id,
            collected: (await app.repos.personalDebtRepository.findById(id))?.collectedInCents,
            rows: await app.repos.debtCollectionRepository.countByDebt(id),
        })),
    );
    const events = await app.repos.eventRepository.search({ page: 1, limit: 1, visibility: { kind: "all" } });
    return {
        collected,
        events: events.total,
        movements: (await w.movements(w.ana, world.debit)).length,
        balance: await w.balance(w.ana, world.debit),
    };
}

const eventCount = async (app: EntitiesApp, type: string): Promise<number> => {
    const page = await app.repos.eventRepository.search({ page: 1, limit: 100, visibility: { kind: "all" } });
    return page.items.filter((stored) => stored.event.type === type).length;
};

async function seedDebts(app: EntitiesApp, w: DebtWorld, world: BulkWorld, count: number): Promise<string[]> {
    const movement = await w.movement(w.ana, world.debit, { type: "EXPENSE", amountInCents: 1, description: "g" });
    const ids: string[] = [];
    for (let index = 0; index < count; index += 1) {
        const debt = PersonalDebt.create({
            id: randomUUID(),
            creditorUserId: w.ana.user.id,
            contactId: world.contact,
            concept: "Semilla",
            amountInCents: 10,
            origin: PersonalDebtOrigin.MOVEMENT,
            movementId: String(movement.id),
            creditorAccountId: world.debit,
            date: new Date(Date.UTC(2026, 0, 1, 0, index)),
        });
        await app.repos.personalDebtRepository.save(debt);
        ids.push(debt.id);
    }
    return ids;
}

void test("R1/R2/R3: la vista agrupa por cuenta, ordena, excluye lo ajeno y lo no activo y responde no-store", async () => {
    await withDebtWorld(async (w, app) => {
        const world = await bulkWorld(w);
        const leo = await w.contact(w.ana, "Leo");

        const empty = await w.call("GET", receivablePaths(world.contact).view, w.ana);
        assert.equal(empty.status, 200);
        assert.equal(empty.headers.get("cache-control"), "no-store");
        assert.deepEqual(
            { ...empty.body, snapshot: "" },
            {
                contactId: world.contact,
                contactName: "Eva",
                remainingInCents: 0,
                dueNowInCents: 0,
                count: 0,
                snapshot: "",
                maxDebtsPerCollection: 100,
                byAccount: [],
                debts: [],
            },
        );

        const newer = await world.debtFrom(world.debit, 200, 1);
        const older = await world.debtFrom(world.debit, 100, 5);
        const onCard = await world.debtFrom(world.card, 500, 3);
        const msi = await world.installmentDebt(1_000);
        const cancelled = await world.debtFrom(world.debit, 50);
        await w.ok(w.cancel(w.ana, cancelled), 200);
        const settled = await world.debtFrom(world.debit, 60);
        await w.ok(w.collect(w.ana, settled, { amountInCents: 60, accountId: world.debit }));
        await world.debtFrom(world.debit, 70, 1, leo);

        const overdue = await world.debtFrom(world.debit, 10, 2);
        const stored = await app.repos.personalDebtRepository.findById(overdue);
        assert.ok(stored);
        await app.repos.personalDebtRepository.save(stored.withDueDate({ year: 2025, month: 1, day: 1 }, new Date()));

        const view = await world.view();
        assert.equal(view.count, 5);
        assert.equal(view.remainingInCents, 1_810);
        const debts = rowsOf(view, "debts");
        assert.deepEqual(byId(debts), [overdue, older, onCard, newer, msi]);
        assert.deepEqual(
            debts.map((debt) => debt.overdue),
            [true, false, false, false, false],
        );
        assert.equal(debts[0].dueDate, "2025-01-01");
        assert.deepEqual(Object.keys(debts[0]).sort(), [
            "accountId",
            "concept",
            "date",
            "debtId",
            "dueDate",
            "dueNowInCents",
            "overdue",
            "remainingInCents",
        ]);
        const plan = debts.find((debt) => debt.debtId === msi);
        assert.ok(Number(plan?.dueNowInCents) < 1_000);
        assert.equal(view.dueNowInCents, 810 + Number(plan?.dueNowInCents));

        const accounts = rowsOf(view, "byAccount");
        assert.deepEqual(
            accounts.map((row) => [row.accountId, row.accountName, row.remainingInCents, row.count]),
            [
                [world.card, "Tarjeta", 1_500, 2],
                [world.debit, "Banco", 310, 3],
            ],
        );
        for (const field of ["remainingInCents", "dueNowInCents", "count"]) {
            assert.equal(
                accounts.reduce((sum, row) => sum + Number(row[field]), 0),
                view[field],
                field,
            );
        }
    });
});

void test("R2: overdue se calcula con la zona horaria del acreedor", async () => {
    const repos = createMemoryRepositories();
    const world = await seedWorld(repos);
    const movement = await world.expense();
    await repos.personalDebtRepository.save(world.debtOn(movement.id, { dueDate: { year: 2027, month: 1, day: 9 } }));
    const overdueIn = async (zone: string) => {
        const useCase = new GetContactReceivable(
            repos.personalDebtRepository,
            repos.contactRepository,
            repos.accountRepository,
            () => new Date("2027-01-10T03:00:00.000Z"),
            fixedTimeZoneResolver(zone),
        );
        const view = await useCase.execute({
            context: { ownerUserId: DEMO_USER_ID },
            contactId: world.contact.id,
        });
        return view.debts[0].overdue;
    };
    assert.equal(await overdueIn("America/Mexico_City"), false);
    assert.equal(await overdueIn("UTC"), true);
});

void test("R4: el snapshot es estable y cambia con saldo, alta o baja solo dentro de su alcance", async () => {
    await withDebtWorld(async (w) => {
        const world = await bulkWorld(w);
        const first = await world.debtFrom(world.debit, 100);
        await world.debtFrom(world.card, 200);
        const read = async () => {
            const view = await world.view();
            const accounts = rowsOf(view, "byAccount");
            const of = (id: string) => String(accounts.find((row) => row.accountId === id)?.snapshot);
            return { all: String(view.snapshot), debit: of(world.debit), card: of(world.card) };
        };
        const initial = await read();
        assert.match(initial.all, /^[0-9a-f]{64}$/);
        assert.deepEqual(await read(), initial);

        await w.ok(w.call("PATCH", `/api/v1/deudas-personales/${first}/vencimiento`, w.ana, { dueDate: null }), 200);
        assert.deepEqual(await read(), initial);

        await w.ok(w.collect(w.ana, first, { amountInCents: 1, accountId: world.debit }));
        const collected = await read();
        assert.notEqual(collected.all, initial.all);
        assert.notEqual(collected.debit, initial.debit);
        assert.equal(collected.card, initial.card);

        const extra = await world.debtFrom(world.card, 10);
        const added = await read();
        assert.notEqual(added.all, collected.all);
        assert.notEqual(added.card, collected.card);
        await w.ok(w.cancel(w.ana, extra), 200);
        assert.deepEqual(await read(), collected);
    });
});

void test("R5/R6: cobrar por cuenta crea un cobro y un INCOME por deuda, con eventos y sin tocar otras cuentas", async () => {
    await withDebtWorld(async (w, app) => {
        const world = await bulkWorld(w);
        const older = await world.debtFrom(world.card, 100, 5);
        const newer = await world.debtFrom(world.card, 200, 1);
        const untouched = await world.debtFrom(world.debit, 300, 9);
        const view = await world.view();
        const scope = rowsOf(view, "byAccount").find((row) => row.accountId === world.card);
        const balance = await w.balance(w.ana, world.other);
        const before = await eventCount(app, "personal_debt.collected");
        const movementsBefore = await eventCount(app, "movement.created");

        const reply = await world.send({
            accountId: world.other,
            amountInCents: 150,
            snapshot: scope?.snapshot,
            creditorAccountId: world.card,
            note: "Transferencia",
        });

        assert.equal(reply.status, 201, JSON.stringify(reply.body));
        assert.equal(reply.headers.get("cache-control"), "no-store");
        assert.equal(reply.headers.get("idempotent-replayed"), null);
        assert.equal(reply.body.accountId, world.other);
        assert.equal(reply.body.amountInCents, 150);
        const collections = rowsOf(reply.body, "collections");
        const debts = rowsOf(reply.body, "debts");
        assert.deepEqual(byId(collections), [older, newer].sort());
        assert.deepEqual(byId(debts), [older, newer].sort());
        const amounts = Object.fromEntries(collections.map((row) => [String(row.debtId), Number(row.amountInCents)]));
        assert.deepEqual(amounts, { [older]: 100, [newer]: 50 });
        assert.equal(debts.find((debt) => debt.id === older)?.status, "SETTLED");
        assert.equal(debts.find((debt) => debt.id === newer)?.remainingInCents, 150);
        assert.equal(await w.balance(w.ana, world.other), balance + 150);

        const incomes = (await w.movements(w.ana, world.other)).filter((row) =>
            collections.some((collection) => collection.movementId === row.id),
        );
        assert.equal(incomes.length, 2);
        assert.equal(
            incomes.reduce((sum, row) => sum + Number(row.amountInCents), 0),
            150,
        );
        for (const income of incomes) {
            assert.equal(income.type, "INCOME");
            assert.match(String(income.description), /^Cobro: Deuda \d+ \(Eva\)$/);
        }
        assert.ok(collections.every((row) => row.note === "Transferencia" && row.accountId === world.other));
        assert.equal(await eventCount(app, "personal_debt.collected"), before + 2);
        assert.equal(await eventCount(app, "personal_debt.settled"), 1);
        assert.equal(await eventCount(app, "movement.created"), movementsBefore + 2);
        assert.equal((await app.repos.personalDebtRepository.findById(untouched))?.collectedInCents, 0);
    });
});

void test("R7/R6: el exigible exacto no toca cuotas futuras y el saldo exacto liquida, con un cobro por deuda", async () => {
    await withDebtWorld(async (w) => {
        const world = await bulkWorld(w);
        const plain = await world.debtFrom(world.debit, 100);
        const msi = await world.installmentDebt(1_000);
        const first = await world.view();

        const due = await world.send({
            accountId: world.debit,
            amountInCents: first.dueNowInCents,
            snapshot: first.snapshot,
        });
        assert.equal(due.status, 201, JSON.stringify(due.body));
        const second = await world.view();
        assert.equal(second.dueNowInCents, 0);
        assert.equal(second.remainingInCents, Number(first.remainingInCents) - Number(first.dueNowInCents));

        const rest = await world.send({
            accountId: world.debit,
            amountInCents: second.remainingInCents,
            snapshot: second.snapshot,
        });
        assert.equal(rest.status, 201, JSON.stringify(rest.body));
        assert.deepEqual(byId(rowsOf(rest.body, "collections")), [msi]);
        assert.ok(rowsOf(rest.body, "debts").every((debt) => debt.status === "SETTLED"));
        assert.equal((await w.get(w.ana, plain)).body.status, "SETTLED");
        assert.equal((await world.view()).count, 0);

        const mixed = await world.installmentDebt(1_000);
        const owing = await world.debtFrom(world.debit, 100);
        const third = await world.view();
        const both = await world.send({
            accountId: world.debit,
            amountInCents: Number(third.dueNowInCents) + 300,
            snapshot: third.snapshot,
        });
        assert.equal(both.status, 201, JSON.stringify(both.body));
        assert.deepEqual(byId(rowsOf(both.body, "collections")), [mixed, owing].sort());
        assert.equal((await w.collections(w.ana, mixed)).body.total, 1);
    });
});

void test("R8/R10: el limite de 200 cobros en una deuda intermedia rechaza todo sin efectos", async () => {
    await withDebtWorld(async (w, app) => {
        const world = await bulkWorld(w);
        const ids = await seedDebts(app, w, world, 3);
        const middle = [...ids].sort()[1];
        for (let index = 0; index < 200; index += 1) {
            await app.repos.debtCollectionRepository.save(
                DebtCollection.create({ id: randomUUID(), debtId: middle, amountInCents: 1, accountId: world.debit }),
            );
        }
        const view = await world.view();
        const before = await footprint(app, w, world);
        const reply = await world.send(
            { accountId: world.debit, amountInCents: 30, snapshot: view.snapshot },
            { "Idempotency-Key": "lote-limite-1" },
        );
        assert.equal(errorCode(reply), "limit_reached");
        assert.equal(detailOf(reply).reason, "limit_reached");
        assert.deepEqual(await footprint(app, w, world), before);
    });
});

void test("R9/R10: conflictos con su razon y sin efectos, en el orden del diseño", async () => {
    await withDebtWorld(async (w, app) => {
        const world = await bulkWorld(w);
        const first = await world.debtFrom(world.debit, 100);
        const stale = await world.view();
        await w.ok(w.collect(w.ana, first, { amountInCents: 10, accountId: world.debit }));
        const view = await world.view();
        const leo = await w.contact(w.ana, "Leo");
        const before = await footprint(app, w, world);
        const body = { accountId: world.debit, amountInCents: 5, snapshot: view.snapshot };

        const changed = detailOf(await world.send({ ...body, snapshot: stale.snapshot, amountInCents: 9_999 }));
        assert.deepEqual([changed.field, changed.reason], ["snapshot", "debts_changed"]);

        const over = detailOf(await world.send({ ...body, amountInCents: 91 }));
        assert.deepEqual([over.field, over.reason], ["amountInCents", "amount_exceeds_balance"]);

        const nothing = await world.view(leo);
        const empty = detailOf(await world.send({ ...body, snapshot: nothing.snapshot }, undefined, leo));
        assert.deepEqual([empty.field, empty.reason], ["creditorAccountId", "nothing_to_collect"]);
        const scoped = detailOf(
            await world.send({ ...body, snapshot: nothing.snapshot, creditorAccountId: world.card }),
        );
        assert.equal(scoped.reason, "nothing_to_collect");
        assert.deepEqual(await footprint(app, w, world), before);
    });
});

void test("R10: mas de 100 deudas con dinero responde too_many_debts y 100 se admiten", async () => {
    await withDebtWorld(async (w, app) => {
        const world = await bulkWorld(w);
        await seedDebts(app, w, world, 101);
        const view = await world.view();
        const before = await footprint(app, w, world);
        const body = { accountId: world.debit, snapshot: view.snapshot };

        const over = detailOf(await world.send({ ...body, amountInCents: 1_001 }));
        assert.deepEqual([over.field, over.reason, over.limit], ["amountInCents", "too_many_debts", 100]);
        assert.deepEqual(await footprint(app, w, world), before);

        const most = await world.send({ ...body, amountInCents: 1_000 });
        assert.equal(most.status, 201, JSON.stringify(most.body));
        assert.equal(rowsOf(most.body, "collections").length, 100);
        assert.equal((await world.view()).count, 1);
    });
});

void test("R12: la repeticion devuelve lo mismo sin efectos; otro cuerpo u otro contacto, 409", async () => {
    await withDebtWorld(async (w, app) => {
        const world = await bulkWorld(w);
        const leo = await w.contact(w.ana, "Leo");
        const first = await world.debtFrom(world.debit, 100);
        const second = await world.debtFrom(world.card, 200);
        const view = await world.view();
        const key = { "Idempotency-Key": "lote-clave-0001" };
        // La misma clave en un cobro individual no interfiere con la del lote.
        await w.ok(w.collect(w.ana, first, { amountInCents: 10, accountId: world.debit }, key));
        const fresh = await world.view();
        assert.notEqual(fresh.snapshot, view.snapshot);
        const body = { accountId: world.debit, amountInCents: 290, snapshot: fresh.snapshot };

        const created = await world.send(body, key);
        assert.equal(created.status, 201, JSON.stringify(created.body));
        const after = await footprint(app, w, world);

        const replayed = await world.send(body, key);
        assert.equal(replayed.status, 200, JSON.stringify(replayed.body));
        assert.equal(replayed.headers.get("idempotent-replayed"), "true");
        assert.deepEqual(replayed.body, created.body);
        assert.deepEqual(byId(rowsOf(replayed.body, "debts")), [first, second].sort());

        const other = await world.send({ ...body, amountInCents: 289 }, key);
        assert.equal(other.status, 409);
        assert.equal(errorCode(other), "conflict");
        assert.equal((await world.send(body, key, leo)).status, 409);
        assert.deepEqual(await footprint(app, w, world), after);

        const single = await w.collect(w.ana, first, { amountInCents: 10, accountId: world.debit }, key);
        assert.equal(single.status, 200);
    });
});

void test("R11: entradas invalidas, ids ajenos, destino CREDIT, sesion, permiso y metodo", async () => {
    await withDebtWorld(async (w, app) => {
        const world = await bulkWorld(w);
        await world.debtFrom(world.debit, 100);
        const { snapshot } = await world.view();
        const theirs = await bulkWorld(w, w.beto);
        const body = { accountId: world.debit, amountInCents: 10, snapshot };
        const before = await footprint(app, w, world);
        const { view, collect } = receivablePaths(world.contact);

        for (const invalid of [
            {},
            { ...body, amountInCents: 0 },
            { ...body, snapshot: "abc" },
            { ...body, accountId: "x" },
            { ...body, creditorAccountId: "x" },
            { ...body, extra: true },
        ]) {
            assert.equal((await world.send(invalid)).status, 400, JSON.stringify(invalid));
        }
        assert.equal((await world.send(body, { "Idempotency-Key": "corta" })).status, 400);
        assert.equal((await world.send(body, { "Idempotency-Key": "bulk:clave-1234" })).status, 400);
        assert.equal((await w.call("GET", `${view}?x=1`, w.ana)).status, 400);
        assert.equal((await w.call("POST", `${collect}?x=1`, w.ana, body)).status, 400);

        const missing: Reply[] = [];
        for (const id of [STRANGER, theirs.contact, "no-es-uuid"]) {
            missing.push(await w.call("GET", receivablePaths(id).view, w.ana));
            missing.push(await world.send(body, undefined, id));
        }
        const admin = await w.call("GET", view, w.admin);
        missing.push(admin, await world.send(body, undefined, world.contact, w.admin));
        for (const reply of missing) assert.equal(reply.status, 404, JSON.stringify(reply.body));
        assert.deepEqual(missing[0].body, missing[2].body);

        for (const id of [STRANGER, theirs.debit]) {
            assert.equal((await world.send({ ...body, accountId: id })).status, 404);
            assert.equal((await world.send({ ...body, creditorAccountId: id })).status, 404);
        }
        assert.equal((await world.send({ ...body, accountId: world.card })).status, 422);

        assert.equal((await w.call("GET", view, undefined)).status, 401);
        assert.equal((await w.call("POST", collect, undefined, body)).status, 401);
        const reader = await app.actor(UserRole.READER);
        assert.equal((await world.send(body, undefined, world.contact, reader)).status, 403);

        const wrong = await w.call("GET", collect, w.ana);
        assert.equal(wrong.status, 405);
        assert.equal(wrong.headers.get("allow"), "POST");
        const write = await w.call("POST", view, w.ana, body);
        assert.equal(write.status, 405);
        assert.equal(write.headers.get("allow"), "GET, HEAD");
        assert.deepEqual(await footprint(app, w, world), before);
    });
});

void test("R11: sin ninguna cuenta DEBIT o CASH el destino CREDIT responde 422", async () => {
    await withDebtWorld(async (w) => {
        const card = await w.account(w.ana, AccountType.CREDIT);
        const contact = await w.contact(w.ana);
        const reply = await w.call("POST", receivablePaths(contact).collect, w.ana, {
            accountId: card,
            amountInCents: 1,
            snapshot: "0".repeat(64),
        });
        assert.equal(reply.status, 422);
    });
});

void test("R14: un cobro agrupado de varias deudas consume una sola escritura del cupo", async () => {
    const consumed: string[] = [];
    class CountingQuota extends WriteQuota {
        override consume(userId: string): Promise<number> {
            consumed.push(userId);
            return super.consume(userId);
        }
    }
    await withDebtWorld(
        async (w) => {
            const world = await bulkWorld(w);
            await world.debtFrom(world.debit, 100);
            await world.debtFrom(world.debit, 100);
            await world.debtFrom(world.card, 100);
            const view = await world.view();
            const before = consumed.length;
            const reply = await world.send({ accountId: world.debit, amountInCents: 300, snapshot: view.snapshot });
            assert.equal(reply.status, 201);
            assert.equal(consumed.length, before + 1);
        },
        { writeQuota: new CountingQuota(new MemoryLoginAttemptStore(), 1_000) },
    );
});
