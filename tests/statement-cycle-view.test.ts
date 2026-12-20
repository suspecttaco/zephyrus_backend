import { test } from "node:test";
import assert from "node:assert/strict";
import { MovementType, PurchaseCycle } from "../src/domain/enums.js";
import type { Body } from "./support/entities-support.js";
import {
    seedCard,
    seedDebit,
    seedInstallments,
    seedMovement,
    seedRecurring,
    withCycleWorld,
} from "./support/statement-cycle-world.js";

const cycle = (accountId: string, query = ""): string => `/api/v1/cuentas/${accountId}/ciclos${query}`;
const day = (year: number, month: number, dayOfMonth: number) => ({ year, month, day: dayOfMonth });
const asCycle = (body: Body) => body.cycle as Record<string, unknown>;
const items = (body: Body): Body[] => body.data as Body[];

void test("R8: forma exacta de la vista del ciclo actual con un movimiento, una mensualidad proyectada y los totales", async () => {
    await withCycleWorld(async ({ app, ana }) => {
        const card = await seedCard(app.repos, ana.user.id, { name: "Visa" });
        const purchase = await seedInstallments(app.repos, card, {
            total: 6,
            charged: 2,
            monthly: 1_500,
            today: day(2026, 10, 14),
            description: "Laptop",
        });
        const expense = await seedMovement(app.repos, {
            accountId: card.id,
            cents: 2_000,
            date: "2026-12-01T18:00:00.000Z",
            description: "Super",
        });
        const reply = await app.call("GET", cycle(card.id), ana);
        assert.equal(reply.status, 200);
        assert.equal(reply.headers.get("cache-control"), "no-store");
        assert.deepEqual(Object.keys(reply.body).sort(), [
            "accountId",
            "accountName",
            "cycle",
            "data",
            "limit",
            "next",
            "page",
            "previous",
            "projected",
            "total",
            "totalPages",
            "totals",
        ]);
        assert.equal(reply.body.accountId, card.id);
        assert.equal(reply.body.accountName, "Visa");
        assert.deepEqual(reply.body.cycle, {
            cutOffDate: "2026-12-15",
            startDate: "2026-11-15",
            endDate: "2026-12-14",
            paymentDueDate: "2027-01-04",
            status: "CURRENT",
        });
        assert.deepEqual(reply.body.previous, { cutOffDate: "2026-11-15" });
        assert.deepEqual(reply.body.next, { cutOffDate: "2027-01-15" });
        assert.deepEqual(reply.body.totals, {
            chargesInCents: 2_000,
            chargesCount: 1,
            creditsInCents: 0,
            creditsCount: 0,
            projectedInCents: 1_500,
            projectedCount: 1,
            cycleTotalInCents: 3_500,
            owedFromChargesInCents: 0,
            owedFromProjectedInCents: 0,
            owedToMeInCents: 0,
            ownShareInCents: 3_500,
            statementBalanceInCents: null,
            statementPaidInCents: null,
            payableInCents: null,
        });
        assert.deepEqual(reply.body.projected, [
            {
                kind: "INSTALLMENT",
                sourceId: purchase.id,
                description: "Laptop",
                date: "2026-12-15",
                amountInCents: 1_500,
                installmentNumber: 3,
                totalInstallments: 6,
                occurrenceStatus: null,
                owedToMeInCents: 0,
                projected: true,
            },
        ]);
        assert.deepEqual([reply.body.page, reply.body.limit, reply.body.total, reply.body.totalPages], [1, 50, 1, 1]);
        assert.deepEqual(items(reply.body), [
            {
                id: expense.id,
                accountId: card.id,
                accountName: "Visa",
                destinationAccountId: null,
                destinationAccountName: null,
                type: "EXPENSE",
                amountInCents: 2_000,
                category: null,
                description: "Super",
                date: "2026-12-01T18:00:00.000Z",
                createdAt: expense.createdAt.toISOString(),
                postedDate: null,
                recurringPaymentId: null,
                occurrenceDate: null,
                receivable: [],
                reimbursement: null,
                cashLoan: null,
                posting: {
                    status: "POSTED",
                    paidDate: "2026-12-01",
                    postedDate: "2026-12-01",
                    statement: {
                        cutOffDate: "2026-12-15",
                        paymentDueDate: "2027-01-04",
                        paidDateCutOffDate: "2026-12-15",
                        shiftedToNextCycle: false,
                    },
                },
            },
        ]);
    });
});

void test("R8 R9: con CLOSING el ciclo cubre (corte anterior, corte] y el abono de otra cuenta cuenta como credito", async () => {
    await withCycleWorld(async ({ app, ana }) => {
        const card = await seedCard(app.repos, ana.user.id, { cycle: PurchaseCycle.CLOSING });
        const debit = await seedDebit(app.repos, ana.user.id, "Nomina");
        const onCutOff = await seedMovement(app.repos, { accountId: card.id, date: "2026-12-15T18:00:00.000Z" });
        await seedMovement(app.repos, { accountId: card.id, date: "2026-12-16T18:00:00.000Z" });
        await seedMovement(app.repos, { accountId: card.id, date: "2026-11-15T18:00:00.000Z" });
        const payment = await seedMovement(app.repos, {
            accountId: debit.id,
            destinationAccountId: card.id,
            type: MovementType.TRANSFER,
            cents: 400,
            date: "2026-12-10T18:00:00.000Z",
        });
        const reply = await app.call("GET", cycle(card.id), ana);
        assert.deepEqual(asCycle(reply.body).startDate, "2026-11-16");
        assert.deepEqual(asCycle(reply.body).endDate, "2026-12-15");
        assert.deepEqual(
            items(reply.body)
                .map((row) => row.id)
                .sort(),
            [onCutOff.id, payment.id].sort(),
        );
        const abono = items(reply.body).find((row) => row.id === payment.id);
        assert.ok(abono);
        assert.deepEqual([abono.accountName, abono.destinationAccountName], ["Nomina", "Tarjeta"]);
        assert.equal((reply.body.totals as Body).creditsInCents, 400);
        assert.equal((reply.body.totals as Body).chargesInCents, 1_000);
    });
});

void test("R9 R10: el caso real de N62 aparece como movimiento real del ciclo de enero y no como proyectado", async () => {
    await withCycleWorld(async ({ app, ana }) => {
        const card = await seedCard(app.repos, ana.user.id);
        const internet = await seedRecurring(app.repos, {
            userId: ana.user.id,
            accountId: card.id,
            payDay: 12,
            processingDays: 4,
            startDate: day(2026, 12, 1),
        });
        const real = await seedMovement(app.repos, {
            accountId: card.id,
            date: "2026-12-12T18:00:00.000Z",
            postedDate: day(2026, 12, 16),
            cents: 59_900,
            recurring: { paymentId: internet.id, occurrenceDate: day(2026, 12, 12) },
        });
        const january = await app.call("GET", cycle(card.id, "?cutOffDate=2027-01-15"), ana);
        assert.deepEqual(january.body.projected, []);
        assert.deepEqual(
            items(january.body).map((row) => row.id),
            [real.id],
        );
        const posting = items(january.body)[0].posting as Body;
        assert.equal(posting.status, "IN_PROCESS");
        assert.deepEqual(posting.statement, {
            cutOffDate: "2027-01-15",
            paymentDueDate: "2027-02-04",
            paidDateCutOffDate: "2026-12-15",
            shiftedToNextCycle: true,
        });
        const december = await app.call("GET", cycle(card.id), ana);
        assert.deepEqual(december.body.data, []);
        assert.deepEqual(december.body.projected, []);
    });
});

void test("R12: la pagina 2 pagina solo los reales y no cambia totals ni projected", async () => {
    await withCycleWorld(async ({ app, ana }) => {
        const card = await seedCard(app.repos, ana.user.id);
        for (let index = 0; index < 5; index += 1) {
            await seedMovement(app.repos, {
                accountId: card.id,
                cents: 100 * (index + 1),
                date: `2026-11-${String(20 + index)}T18:00:00.000Z`,
            });
        }
        await seedInstallments(app.repos, card, { total: 6, charged: 2, today: day(2026, 10, 14) });
        const first = await app.call("GET", cycle(card.id, "?page=1&limit=2"), ana);
        const second = await app.call("GET", cycle(card.id, "?page=2&limit=2"), ana);
        const third = await app.call("GET", cycle(card.id, "?page=3&limit=2"), ana);
        assert.deepEqual(
            [first, second, third].map((reply) => items(reply.body).length),
            [2, 2, 1],
        );
        assert.deepEqual(
            [first, second, third].map((reply) => [reply.body.total, reply.body.totalPages]),
            [
                [5, 3],
                [5, 3],
                [5, 3],
            ],
        );
        assert.deepEqual(second.body.totals, first.body.totals);
        assert.deepEqual(second.body.projected, first.body.projected);
        assert.deepEqual(
            items(first.body).map((row) => row.date),
            ["2026-11-24T18:00:00.000Z", "2026-11-23T18:00:00.000Z"],
        );
        const empty = await app.call("GET", cycle(card.id, "?page=9&limit=2"), ana);
        assert.deepEqual(empty.body.data, []);
        assert.equal(empty.body.total, 5);
    });
});

void test("R11: recorrer next desde el primer ciclo hasta el ultimo y volver con previous visita 37 ciclos contiguos", async () => {
    await withCycleWorld(async ({ app, ana }) => {
        const card = await seedCard(app.repos, ana.user.id);
        const forward: string[] = [];
        let cursor: string | null = "2024-12-15";
        let lastEnd = "";
        while (cursor !== null) {
            const reply = await app.call("GET", cycle(card.id, `?cutOffDate=${cursor}`), ana);
            assert.equal(reply.status, 200, cursor);
            const current = asCycle(reply.body);
            assert.equal(current.cutOffDate, cursor);
            if (forward.length === 0) assert.equal(reply.body.previous, null);
            if (lastEnd !== "") {
                const gap =
                    new Date(`${String(current.startDate)}T00:00:00Z`).getTime() -
                    new Date(`${lastEnd}T00:00:00Z`).getTime();
                assert.equal(gap, 86_400_000, cursor);
            }
            lastEnd = String(current.endDate);
            forward.push(cursor);
            cursor = reply.body.next === null ? null : String((reply.body.next as Body).cutOffDate);
        }
        assert.equal(forward.length, 37);
        assert.equal(forward[0], "2024-12-15");
        assert.equal(forward[36], "2027-12-15");
        const backward: string[] = [];
        let back: string | null = forward[36];
        while (back !== null) {
            const reply = await app.call("GET", cycle(card.id, `?cutOffDate=${back}`), ana);
            backward.push(back);
            back = reply.body.previous === null ? null : String((reply.body.previous as Body).cutOffDate);
        }
        assert.deepEqual(backward, [...forward].reverse());
        const statuses = new Set<string>();
        for (const cutOff of ["2026-11-15", "2026-12-15", "2027-01-15"]) {
            statuses.add(
                String(asCycle((await app.call("GET", cycle(card.id, `?cutOffDate=${cutOff}`), ana)).body).status),
            );
        }
        assert.deepEqual([...statuses], ["CLOSED", "CURRENT", "FUTURE"]);
    });
});

void test("R11: fuera de la ventana, un dia que no es corte y una fecha inexistente responden 400 con detalle en cutOffDate", async () => {
    await withCycleWorld(async ({ app, ana }) => {
        const card = await seedCard(app.repos, ana.user.id);
        for (const query of [
            "?cutOffDate=2024-11-15",
            "?cutOffDate=2028-01-15",
            "?cutOffDate=2026-12-14",
            "?cutOffDate=2026-02-30",
        ]) {
            const reply = await app.call("GET", cycle(card.id, query), ana);
            assert.equal(reply.status, 400, query);
            const details = (reply.body.error as { details: { field: string }[] }).details;
            assert.equal(details[0].field, "cutOffDate", query);
        }
        assert.equal((await app.call("GET", cycle(card.id, "?cutOffDate=2024-12-15"), ana)).status, 200);
        assert.equal((await app.call("GET", cycle(card.id, "?cutOffDate=2027-12-15"), ana)).status, 200);
    });
});

void test("R16: la vista no escribe, no emite eventos ni cambia saldos", async () => {
    await withCycleWorld(async ({ app, ana }) => {
        const card = await seedCard(app.repos, ana.user.id);
        await seedMovement(app.repos, { accountId: card.id, date: "2026-12-01T18:00:00.000Z" });
        const eventsBefore = (await app.repos.eventRepository.readAfter(0, 100)).length;
        const movementsBefore = await app.repos.movementRepository.findByAccount(card.id);
        const balanceBefore = (await app.repos.accountRepository.findById(card.id))?.currentBalance.amountInCents;
        for (let index = 0; index < 3; index += 1)
            assert.equal((await app.call("GET", cycle(card.id), ana)).status, 200);
        assert.equal((await app.repos.eventRepository.readAfter(0, 100)).length, eventsBefore);
        assert.deepEqual(await app.repos.movementRepository.findByAccount(card.id), movementsBefore);
        assert.equal(
            (await app.repos.accountRepository.findById(card.id))?.currentBalance.amountInCents,
            balanceBefore,
        );
    });
});
