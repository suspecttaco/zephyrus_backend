import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { CARD_CUTOFF_JOB } from "../src/application/card-cutoff-job.js";
import { fixedTimeZoneResolver } from "../src/application/time-zone-resolver.js";
import { createCardCutoffReminderHandler } from "../src/application/use-cases/notifications/process-card-cutoff-reminder.js";
import { AccountType, PurchaseCycle } from "../src/domain/enums.js";
import type { Actor, Body, EntitiesApp, Reply } from "./support/entities-support.js";
import { INSTALLMENT_PURCHASES } from "./support/installment-http.js";
import { withPostingDateWorld, type PostingDateWorld } from "./support/posting-date-http.js";

const DEBTS = "/api/v1/deudas-personales";

function editing(world: PostingDateWorld, app: EntitiesApp) {
    const edit = (id: string, body: unknown, who: Actor = world.ana) =>
        app.call("PATCH", `${INSTALLMENT_PURCHASES}/${id}`, who, body);
    const simulate = (id: string, body: unknown) =>
        app.call("POST", `${INSTALLMENT_PURCHASES}/${id}/simular`, world.ana, body);
    const edited = async (id: string, body: unknown): Promise<Body> => {
        const simulated = await simulate(id, body);
        const reply = await edit(id, body);
        assert.equal(reply.status, 200, JSON.stringify(reply.body));
        assert.deepEqual(simulated.body, reply.body);
        return reply.body;
    };
    const ok = async (reply: Promise<Reply>, status = 201): Promise<Body> => {
        const done = await reply;
        assert.equal(done.status, status, JSON.stringify(done.body));
        return done.body;
    };
    const stored = async (id: string): Promise<Body> => (await world.get(world.ana, id)).body;
    // Compra con `charged` mensualidades ya cargadas, cada una en su fecha.
    const bought = async (
        accountId: string,
        total: number,
        installments: number,
        charged: number,
        on = "2026-10-20",
    ): Promise<string> => {
        const created = await world.at(on, () =>
            world.purchase(accountId, {
                totalAmountInCents: total,
                totalInstallments: installments,
                monthlyPaymentInCents: Math.ceil(total / installments),
            }),
        );
        const id = String(created.id);
        for (let paid = Number(created.paidInstallments); paid < charged; paid += 1) await world.chargeNext(id);
        return id;
    };
    const amounts = async (accountId: string) =>
        (await world.charges(accountId))
            .filter((movement) => movement.installmentNumber !== null)
            .map((movement) => movement.amount.amountInCents);
    const share = async (purchaseId: string, amountInCents: number): Promise<string> => {
        const contact = await ok(
            app.call("POST", "/api/v1/contactos", world.ana, { name: `C ${randomUUID().slice(0, 8)}` }),
        );
        const debt = await ok(
            app.call("POST", DEBTS, world.ana, {
                contactId: contact.id,
                concept: "Parte",
                amountInCents,
                source: { type: "INSTALLMENT_PURCHASE", installmentPurchaseId: purchaseId },
            }),
        );
        return String(debt.id);
    };
    const cash = () => ok(app.call("POST", "/api/v1/cuentas", world.ana, { name: "Efectivo", type: AccountType.CASH }));
    const debt = async (id: string): Promise<Body> => (await app.call("GET", `${DEBTS}/${id}`, world.ana)).body;
    return { edit, simulate, edited, ok, stored, bought, amounts, share, cash, debt };
}

const withEditing = (
    run: (world: PostingDateWorld & ReturnType<typeof editing>, app: EntitiesApp) => Promise<void>,
): Promise<void> => withPostingDateWorld((world, app) => run({ ...world, ...editing(world, app) }, app));

const detailOf = (body: Body) => (body as { error: { code: string; details: Body[] } }).error;

void test("N102 R3, R9, R10: cambiar el total reexpresa los cargos en su fecha sin tocar movimientos ni fechas", () =>
    withEditing(async (world) => {
        const card = await world.cycleCard();
        const id = await world.bought(card.id, 12_000, 12, 3);
        const before = await world.charges(card.id);
        assert.deepEqual(await world.money(card.id), [3_000, 9_000]);

        const result = await world.edited(id, { totalAmountInCents: 9_000 });
        assert.deepEqual(result.changes, {
            adjusted: [
                { installmentNumber: 1, date: "2026-10-20", fromInCents: 1_000, toInCents: 750 },
                { installmentNumber: 2, date: "2026-11-18", fromInCents: 1_000, toInCents: 750 },
                { installmentNumber: 3, date: "2026-12-18", fromInCents: 1_000, toInCents: 750 },
            ],
            removed: [],
            created: [],
        });
        assert.equal(result.cardDebtChangeInCents, -3_000);
        assert.equal(result.availableCreditInCents, 1_000_000 - 9_000);
        assert.deepEqual(await world.money(card.id), [2_250, 6_750]);
        const after = await world.charges(card.id);
        assert.deepEqual(
            after.map((row) => [row.id, row.date, row.installmentNumber]),
            before.map((row) => [row.id, row.date, row.installmentNumber]),
        );
        const stored = await world.stored(id);
        assert.deepEqual(
            [stored.totalAmountInCents, stored.monthlyPaymentInCents, stored.paidInstallments, stored.nextChargeDate],
            [9_000, 750, 3, "2027-01-18"],
        );
    }));

void test("N102 R9, R11: cambiar los meses reescribe k/n y por debajo de lo cargado elimina los sobrantes", () =>
    withEditing(async (world) => {
        const card = await world.cycleCard();
        const id = await world.bought(card.id, 12_000, 12, 3);
        await world.edited(id, { totalInstallments: 6 });
        assert.deepEqual(await world.money(card.id), [6_000, 6_000]);
        assert.deepEqual(
            (await world.charges(card.id)).map((row) => row.description),
            [1, 2, 3].map((k) => `Cargo de mensualidad ${String(k)}/6: Laptop`),
        );

        const third = (await world.charges(card.id))[2];
        const result = await world.edited(id, { totalInstallments: 2 });
        assert.deepEqual((result.changes as Body).removed, [
            { installmentNumber: 3, amountInCents: 2_000, date: "2026-12-18" },
        ]);
        assert.deepEqual(await world.amounts(card.id), [6_000, 6_000]);
        assert.deepEqual(await world.money(card.id), [12_000, 0]);
        const stored = await world.stored(id);
        assert.deepEqual([stored.status, stored.paidInstallments, stored.nextChargeDate], ["SETTLED", 2, null]);
        const [updated] = (await world.events())
            .filter((e) => e.event.type === "installment_purchase.updated")
            .slice(-1);
        assert.equal((updated.event.payload.removed as Body[])[0].movementId, third.id);
    }));

void test("N102 R10, R12: los adelantos conservan su dinero, liquidan si cubren el total y 409 si lo rebasan", () =>
    withEditing(async (world) => {
        const card = await world.cycleCard();
        const id = await world.bought(card.id, 12_000, 12, 3);
        await world.ok(world.advance(world.ana, id, { count: 2 }), 200);
        await world.edited(id, { totalAmountInCents: 9_000 });
        assert.deepEqual(await world.money(card.id), [4_250, 4_750]);
        let stored = await world.stored(id);
        assert.deepEqual([stored.advancedInstallments, stored.partialPaidInCents], [2, 500]);

        await world.edited(id, { totalAmountInCents: 12_000 });
        await world.ok(world.advance(world.ana, id, { count: 3 }), 200);
        assert.deepEqual(await world.money(card.id), [8_000, 4_000]);
        await world.edited(id, { totalAmountInCents: 6_400 });
        assert.deepEqual(await world.amounts(card.id), [534, 534, 340]);
        assert.deepEqual(await world.money(card.id), [6_408, 0]);
        stored = await world.stored(id);
        assert.deepEqual([stored.status, stored.advancedInstallments, stored.partialPaidInCents], ["SETTLED", 9, 0]);

        const rows = await world.charges(card.id);
        for (const send of [world.edit, world.simulate]) {
            const reply = await send(id, { totalAmountInCents: 6_000 });
            assert.equal(reply.status, 409);
            assert.deepEqual(detailOf(reply.body).details[0].reason, "advances_exceed_total");
            assert.equal(detailOf(reply.body).details[0].minimumTotalInCents, 6_001);
        }
        assert.deepEqual(await world.charges(card.id), rows);

        await world.edited(id, { totalAmountInCents: 12_000 });
        assert.deepEqual(await world.amounts(card.id), [1_000, 1_000, 1_000]);
        assert.deepEqual(await world.money(card.id), [8_000, 4_000]);
        stored = await world.stored(id);
        assert.deepEqual([stored.status, stored.nextChargeDate], ["ACTIVE", "2027-01-18"]);
    }));

void test("N102 R13, R16, R21: una liquidada que vuelve a tener meses carga las vencidas con su fecha", () =>
    withEditing(async (world) => {
        const card = await world.cycleCard();
        const id = await world.bought(card.id, 2_000, 2, 2, "2026-09-20");
        assert.equal((await world.stored(id)).status, "SETTLED");

        const result = await world.edited(id, { totalAmountInCents: 6_000, totalInstallments: 6 });
        assert.deepEqual((result.changes as Body).created, [
            { installmentNumber: 3, amountInCents: 1_000, date: "2026-11-18" },
            { installmentNumber: 4, amountInCents: 1_000, date: "2026-12-18" },
        ]);
        assert.deepEqual((result.changes as Body).adjusted, []);
        assert.deepEqual(result.warnings, ["CLOSED_STATEMENT_CHANGED"]);
        assert.deepEqual(await world.money(card.id), [4_000, 2_000]);
        const stored = await world.stored(id);
        assert.deepEqual([stored.status, stored.paidInstallments, stored.nextChargeDate], ["ACTIVE", 4, "2027-01-18"]);
        const types = (await world.events()).map((entry) => entry.event.type).slice(-3);
        assert.deepEqual(types, [
            "installment_purchase.updated",
            "installment_purchase.charged",
            "installment_purchase.charged",
        ]);
    }));

void test("N102 R13, R18: corte CLOSING, dia 31 y tarjeta sin corte reanudan el calendario", () =>
    withEditing(async (world) => {
        const closing = await world.cycleCard(world.ana, PurchaseCycle.CLOSING);
        const first = await world.bought(closing.id, 2_000, 2, 2, "2026-10-20");
        await world.edited(first, { totalAmountInCents: 3_000, totalInstallments: 3 });
        assert.deepEqual(await world.money(closing.id), [3_000, 0]);
        assert.equal((await world.stored(first)).status, "SETTLED");

        const endOfMonth = await world.cycleCard(world.ana, PurchaseCycle.NEXT, 31);
        const second = await world.bought(endOfMonth.id, 2_000, 2, 2, "2026-10-31");
        await world.edited(second, { totalAmountInCents: 3_000, totalInstallments: 3 });
        assert.equal((await world.stored(second)).nextChargeDate, "2026-12-31");
        assert.deepEqual(await world.money(endOfMonth.id), [2_000, 1_000]);

        const plain = await world.cycleCard(world.ana, PurchaseCycle.NEXT, null);
        const third = await world.bought(plain.id, 6_000, 6, 0, "2026-12-01");
        const pending = await world.stored(third);
        await world.edited(third, { totalAmountInCents: 9_000 });
        assert.deepEqual(await world.money(plain.id), [0, 9_000]);
        assert.equal((await world.stored(third)).nextChargeDate, pending.nextChargeDate);

        const settled = await world.bought(plain.id, 500, 1, 0, "2026-08-10");
        await world.chargeNext(settled);
        const result = await world.edited(settled, { totalAmountInCents: 3_000, totalInstallments: 6 });
        assert.deepEqual(
            ((result.changes as Body).created as Body[]).map((charge) => charge.date),
            ["2026-10-10", "2026-11-10", "2026-12-10"],
        );
        assert.equal((await world.stored(settled)).nextChargeDate, "2027-01-10");
        assert.deepEqual(result.warnings, []);
    }));

void test("N102 R14: el aumento que no cabe responde credit_limit_exceeded sin escribir y reducir se admite", () =>
    withEditing(async (world) => {
        const card = await world.cycleCard();
        const id = await world.bought(card.id, 600_000, 6, 3, "2026-10-20");
        for (const send of [world.edit, world.simulate]) {
            const reply = await send(id, { totalAmountInCents: 1_200_000 });
            assert.equal(reply.status, 409);
            assert.equal(detailOf(reply.body).code, "credit_limit_exceeded");
            assert.equal(detailOf(reply.body).details[0].availableInCents, 400_000);
        }
        assert.deepEqual(await world.money(card.id), [300_000, 300_000]);
        await world.edited(id, { totalAmountInCents: 60_000 });
        assert.deepEqual(await world.money(card.id), [30_000, 30_000]);
    }));

void test("N102 R15, R17: una cancelada o con cargos no identificables admite texto pero no importes", () =>
    withEditing(async (world, app) => {
        const card = await world.cycleCard();
        const cancelled = await world.bought(card.id, 6_000, 6, 2);
        await world.ok(world.cancel(world.ana, cancelled), 200);
        const broken = await world.bought(card.id, 6_000, 6, 2);
        const lost = (await world.charges(card.id)).find(
            (row) => row.installmentPurchaseId === broken && row.installmentNumber === 1,
        );
        assert.ok(lost);
        await app.repos.movementRepository.delete(lost.id);
        const money = await world.money(card.id);

        for (const [id, message] of [
            [cancelled, "the purchase is cancelled"],
            [broken, "the charged installments cannot be identified"],
        ]) {
            for (const send of [world.edit, world.simulate]) {
                const reply = await send(id, { totalInstallments: 3 });
                assert.equal(reply.status, 409, JSON.stringify(reply.body));
                assert.deepEqual(detailOf(reply.body).details, [{ field: "installmentPurchase", message }]);
            }
            await world.edited(id, { description: "Mac", totalInstallments: 6 });
        }
        assert.deepEqual(await world.money(card.id), money);
    }));

void test("N102 R19, R20: las deudas reciben las cuotas nuevas y su suma no rebasa el total", () =>
    withEditing(async (world) => {
        await world.cash();
        const card = await world.cycleCard();
        const id = await world.bought(card.id, 12_000, 12, 3);
        const first = await world.share(id, 6_000);
        const second = await world.share(id, 4_000);
        await world.ok(world.app.call("POST", `${DEBTS}/${first}/cobros`, world.ana, { amountInCents: 2_000 }));
        const collected = await world.debt(first);

        const blocked = await world.edit(id, { totalAmountInCents: 8_000 });
        assert.equal(blocked.status, 409);
        assert.equal(detailOf(blocked.body).details[0].reason, "debts_exceed_total");
        const simulated = await world.simulate(id, { totalAmountInCents: 8_000 });
        assert.equal(simulated.status, 200);
        assert.equal(simulated.body.debtExcessInCents, 2_000);
        assert.equal((simulated.body.debts as Body[]).length, 2);
        assert.equal((await world.stored(id)).totalAmountInCents, 12_000);

        const below = await world.edit(id, {
            totalAmountInCents: 8_000,
            debtAmounts: [{ debtId: first, amountInCents: 1_999 }],
        });
        assert.equal(below.status, 409);
        assert.equal(detailOf(below.body).details[0].reason, "amount_below_collected");
        assert.equal(detailOf(below.body).details[0].debtId, first);
        const foreign = await world.edit(id, {
            totalAmountInCents: 8_000,
            debtAmounts: [{ debtId: randomUUID(), amountInCents: 100 }],
        });
        assert.equal(foreign.status, 422);
        assert.equal(detailOf(foreign.body).details[0].field, "debtAmounts");

        const result = await world.edited(id, {
            totalAmountInCents: 8_000,
            totalInstallments: 4,
            debtAmounts: [
                { debtId: first, amountInCents: 2_000 },
                { debtId: second, amountInCents: 3_000 },
            ],
        });
        const byId = new Map((result.debts as Body[]).map((entry) => [entry.debtId, entry]));
        assert.deepEqual(
            [byId.get(first), byId.get(second)].map((e) => [e?.status, e?.fromInCents, e?.toInCents]),
            [
                ["SETTLED", 6_000, 2_000],
                ["ACTIVE", 4_000, 3_000],
            ],
        );
        const settled = await world.debt(first);
        assert.equal(settled.collectedInCents, collected.collectedInCents);
        assert.equal((settled.installments as Body[]).length, 4);
        const active = await world.debt(second);
        assert.deepEqual(
            (active.installments as Body[]).map((item) => [item.amountInCents, item.due]),
            [
                [750, true],
                [750, true],
                [750, true],
                [750, false],
            ],
        );
        const types = (await world.events()).map((entry) => entry.event.type);
        assert.ok(types.includes("personal_debt.settled"));
        assert.equal(types.filter((type) => type === "personal_debt.installments_synced").length >= 2, true);
        await world.chargeNext(id);
        await world.ok(world.advance(world.ana, await world.bought(card.id, 600, 3, 1), { count: 1 }), 200);

        const rejected = await world.edit(id, {
            totalInstallments: 5,
            debtAmounts: [{ debtId: first, amountInCents: 2_500 }],
        });
        assert.equal(rejected.status, 422);
    }));

void test("N102 R21, R22: aviso de estado pagado y cifras derivadas de los datos nuevos", () =>
    withEditing(async (world) => {
        const cash = await world.cash();
        await world.ok(
            world.app.call("POST", `/api/v1/cuentas/${String(cash.id)}/movimientos`, world.ana, {
                type: "INCOME",
                amountInCents: 100_000,
                description: "Saldo",
            }),
        );
        const card = await world.cycleCard();
        const id = await world.bought(card.id, 12_000, 12, 3);
        await world.ok(
            world.app.call("POST", `/api/v1/cuentas/${card.id}/pagos`, world.ana, {
                sourceAccountId: cash.id,
                amountInCents: 2_000,
            }),
        );
        const report = async (month: string) =>
            JSON.stringify((await world.app.call("GET", `/api/v1/reportes/mensual?mes=${month}`, world.ana)).body);

        const result = await world.edited(id, { totalAmountInCents: 6_000 });
        assert.deepEqual(result.warnings, ["CLOSED_STATEMENT_CHANGED", "PAID_STATEMENT_CHANGED"]);
        assert.equal(result.balanceInFavorInCents, 500);
        const account = (await world.account(world.ana, card.id)).body;
        assert.equal(account.balanceInCents, -500);
        assert.equal(account.installmentReservedInCents, 4_500);
        const summary = (await world.summary(world.ana)).body;
        assert.equal(summary.totalDebtInCents, 4_500);
        assert.match(await report("2026-11"), /"totalExpensesInCents":500,/);

        await world.ok(world.cancel(world.ana, id), 200);
        assert.deepEqual(await world.money(card.id), [-2_000, 0]);
    }));

void test("N102 R1, R2: sin cambios no escribe y la forma de los importes y deudas se valida por campo", () =>
    withEditing(async (world) => {
        const card = await world.cycleCard();
        const id = await world.bought(card.id, 6_000, 6, 1);
        const events = (await world.events()).length;
        const same = await world.edited(id, { totalAmountInCents: 6_000, totalInstallments: 6 });
        assert.deepEqual(same.changes, { adjusted: [], removed: [], created: [] });
        assert.equal((await world.events()).length, events);
        const debtId = randomUUID();
        for (const body of [
            { totalAmountInCents: 0 },
            { totalAmountInCents: 1.5 },
            { totalInstallments: 0 },
            { totalInstallments: 121 },
            { debtAmounts: [{ debtId, amountInCents: 1 }] },
            { totalInstallments: 3, debtAmounts: [] },
            { totalInstallments: 3, debtAmounts: [{ debtId, amountInCents: 0 }] },
            {
                totalInstallments: 3,
                debtAmounts: [
                    { debtId, amountInCents: 1 },
                    { debtId, amountInCents: 2 },
                ],
            },
        ]) {
            for (const send of [world.edit, world.simulate]) {
                assert.equal((await send(id, body)).status, 400, JSON.stringify(body));
            }
        }
    }));

void test("N102 R5, R8: la simulacion del alta admite una categoria y una predeterminada en uso no se archiva", () =>
    withEditing(async (world) => {
        const card = await world.cycleCard();
        const preview = await world.previewNew(world.ana, card.id, { category: "RENT" });
        assert.equal(preview.status, 200, JSON.stringify(preview.body));
        assert.equal(preview.body.paidInstallments, 1);
        await world.purchase(card.id, { category: "RENT" });
        const blocked = await world.app.call("DELETE", "/api/v1/categorias/RENT", world.ana);
        assert.equal(blocked.status, 409);
        assert.equal(detailOf(blocked.body).details[0].reason, "category_in_use");
        assert.equal(detailOf(blocked.body).details[0].count, 1);
    }));

void test("N102 R7: reactivar con la categoria archivada responde 422 por campo en edicion, asiento y simulaciones", () =>
    withEditing(async (world, app) => {
        const card = await world.cycleCard();
        const category = await world.ok(app.call("POST", "/api/v1/categorias", world.ana, { name: "Mascotas" }));
        const id = String(
            (
                await world.purchase(card.id, {
                    totalInstallments: 1,
                    monthlyPaymentInCents: 6_000,
                    category: category.id,
                })
            ).id,
        );
        const gone = await app.call("DELETE", `/api/v1/categorias/${String(category.id)}`, world.ana);
        assert.equal(gone.status, 204);
        const rows = await world.charges(card.id);
        const postedDate = "2026-12-30";
        for (const reply of [
            await world.edit(id, { totalInstallments: 6 }),
            await world.simulate(id, { totalInstallments: 6 }),
            await world.change(world.ana, id, { postedDate }),
            await world.preview(world.ana, id, { postedDate }),
        ]) {
            assert.equal(reply.status, 422, JSON.stringify(reply.body));
            const [detail] = detailOf(reply.body).details;
            assert.deepEqual([detail.field, detail.reason], ["category", "category_archived"]);
        }
        assert.deepEqual(await world.charges(card.id), rows);
        await world.edited(id, { category: "RENT" });
        await world.changed(id, postedDate);
        assert.equal((await world.stored(id)).status, "ACTIVE");
    }));

void test("N102 R22: tablero, tu parte, estado por pagar, ciclos, cortes, proyeccion y aviso de corte salen de los datos nuevos", () =>
    withEditing(async (world, app) => {
        await world.cash();
        const card = await world.cycleCard();
        const id = await world.bought(card.id, 12_000, 12, 3);
        const debtId = await world.share(id, 6_000);
        await world.edited(id, { totalAmountInCents: 6_000, debtAmounts: [{ debtId, amountInCents: 3_000 }] });
        const read = async (path: string): Promise<Body> => {
            const reply = await app.call("GET", path, world.ana);
            assert.equal(reply.status, 200, JSON.stringify(reply.body));
            return reply.body;
        };
        const pick = (body: Body, ...keys: string[]) => keys.map((key) => body[key]);
        const share = ["owedToMeInCents", "ownShareInCents"];

        const board = (await read("/api/v1/tablero")) as { owes: { cards: Body[] }; upcoming: { items: Body[] } };
        const [owed] = board.owes.cards;
        assert.deepEqual(
            pick(owed, "usedCreditInCents", "installmentDebtInCents", "totalDebtInCents", ...share),
            [1_500, 4_500, 6_000, 3_000, 3_000],
        );
        assert.deepEqual(
            pick(owed, "statementBalanceInCents", "payableInCents", "unbilledInCents"),
            [1_000, 1_000, 500],
        );
        assert.deepEqual(
            board.upcoming.items.map((item) => pick(item, "kind", "amountInCents", "dueDate")),
            [
                ["CARD_PAYMENT", 1_000, "2026-12-28"],
                ["INSTALLMENT", 500, "2027-01-18"],
            ],
        );

        const summary = await read(`/api/v1/cuentas/${card.id}/resumen`);
        assert.deepEqual(
            pick(summary, "totalDebtInCents", "nextInstallmentsTotalInCents", ...share),
            [6_000, 500, 3_000, 3_000],
        );

        const cycle = async (query = "") =>
            (await read(`/api/v1/cuentas/${card.id}/ciclos${query}`)) as { totals: Body; projected: Body[] };
        const current = (await cycle()).totals;
        assert.deepEqual(pick(current, "chargesInCents", "cycleTotalInCents", ...share), [500, 500, 250, 250]);
        const closed = (await cycle("?cutOffDate=2026-12-18")).totals;
        assert.deepEqual(
            pick(closed, "chargesInCents", "statementBalanceInCents", "payableInCents"),
            [500, 1_000, 1_000],
        );
        const next = await cycle("?cutOffDate=2027-02-18");
        assert.deepEqual(
            next.projected.map((item) => item.amountInCents),
            [500],
        );
        assert.equal(next.totals.projectedInCents, 500);

        const [cutOff] = (await read("/api/v1/cuentas/cortes")) as unknown as Body[];
        assert.deepEqual(
            pick(cutOff, "balanceInCents", "installmentsDueAtCutOffInCents", "payableInCents"),
            [1_500, 500, 1_000],
        );

        // El cargo del día del corte abre el ciclo siguiente: el aviso solo lleva el saldo ya reexpresado.
        const reminder = createCardCutoffReminderHandler({
            accounts: app.repos.accountRepository,
            notifications: app.repos.notificationRepository,
            purchases: app.repos.installmentPurchaseRepository,
            preferences: app.repos.userPreferencesRepository,
            zones: fixedTimeZoneResolver(),
            now: () => new Date("2027-01-16T18:00:00Z"),
        });
        await reminder({
            id: "job",
            name: CARD_CUTOFF_JOB,
            data: { accountId: card.id, cutOffDate: "2027-01-18" },
            attempt: 1,
            maxAttempts: 1,
            enqueuedAt: new Date("2027-01-16T18:00:00Z"),
        });
        const inbox = await app.repos.notificationRepository.search({ userId: world.ana.user.id, page: 1, limit: 5 });
        assert.deepEqual(
            inbox.items.map((item) => item.amountInCents),
            [1_500],
        );
    }));
