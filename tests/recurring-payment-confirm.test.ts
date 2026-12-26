import { test } from "node:test";
import assert from "node:assert/strict";
import type { DomainEventDraft, DomainEventRecorder } from "../src/application/domain-event-recorder.js";
import { noopDomainEventRecorder } from "../src/application/domain-event-recorder.js";
import { ConfirmRecurringPayment } from "../src/application/use-cases/recurring-payments/confirm-recurring-payment.js";
import { CreateRecurringPayment } from "../src/application/use-cases/recurring-payments/create-recurring-payment.js";
import type { RecurringPaymentInput } from "../src/application/use-cases/recurring-payments/create-recurring-payment.js";
import { RegisterMovement } from "../src/application/use-cases/register-movement.js";
import { civilToIso, parseCivilIso, type CivilDate } from "../src/domain/civil-date.js";
import { DomainEventType } from "../src/domain/domain-event-types.js";
import { Account } from "../src/domain/entities/account.js";
import { AccountType, MovementCategory, MovementType, PurchaseCycle, RecurringFrequency } from "../src/domain/enums.js";
import {
    BusinessConflictError,
    CreditLimitExceededError,
    DomainValidationError,
    NegativeBalanceError,
    NotFoundError,
} from "../src/domain/errors.js";
import { createMemoryRepositories } from "../src/infrastructure/memory/index.js";
import { paymentBody, withRecurringWorld } from "./support/recurring-payment-http.js";

const OWNER = "11111111-1111-4111-8111-111111111111";
const OTHER = "22222222-2222-4222-8222-222222222222";
const d = (iso: string): CivilDate => {
    const parsed = parseCivilIso(iso);
    if (!parsed) throw new Error(`bad date ${iso}`);
    return parsed;
};
// Mediodia en la zona de negocio (UTC-6): el dia civil no depende de cuando corra la prueba.
const at = (iso: string): Date => new Date(`${iso}T18:00:00.000Z`);

async function setup(nowIso = "2026-12-12", recorder?: DomainEventRecorder) {
    const repos = createMemoryRepositories({ seedCatalog: false });
    let clock = at(nowIso);
    const now = () => clock;
    const drafts: DomainEventDraft[] = [];
    const events: DomainEventRecorder = recorder ?? {
        record(draft) {
            drafts.push(draft);
            return noopDomainEventRecorder.record(draft);
        },
    };
    const card = Account.create({
        id: crypto.randomUUID(),
        userId: OWNER,
        name: "Tarjeta",
        type: AccountType.CREDIT,
        creditLimitInCents: 100_000,
        cutOffDay: 15,
        paymentDueDays: 20,
        cutOffDayPurchaseCycle: PurchaseCycle.NEXT,
    });
    const debit = Account.create({ id: crypto.randomUUID(), userId: OWNER, name: "Debito", type: AccountType.DEBIT });
    const foreign = Account.create({ id: crypto.randomUUID(), userId: OTHER, name: "Ajena", type: AccountType.DEBIT });
    for (const account of [card, debit, foreign]) await repos.accountRepository.save(account);
    const register = new RegisterMovement(repos.movementRepository, repos.accountRepository, repos.unitOfWork, events);
    await register.execute({
        accountId: debit.id,
        type: MovementType.INCOME,
        amountInCents: 500_000,
        description: "Saldo",
        context: { ownerUserId: OWNER },
        date: at("2026-12-01"),
    });
    const create = new CreateRecurringPayment(
        repos.recurringPaymentRepository,
        repos.accountRepository,
        repos.unitOfWork,
        events,
        now,
    );
    const confirm = new ConfirmRecurringPayment(
        repos.recurringPaymentRepository,
        repos.accountRepository,
        register,
        repos.unitOfWork,
        now,
    );
    const make = (extra: Partial<RecurringPaymentInput> = {}, owner = OWNER) =>
        create
            .execute({
                context: { ownerUserId: owner },
                payment: {
                    name: "Internet",
                    amountInCents: 59900,
                    frequency: RecurringFrequency.MONTHLY,
                    payDay: 12,
                    accountId: card.id,
                    category: MovementCategory.UTILITIES,
                    startDate: d("2026-10-01"),
                    processingDays: 4,
                    ...extra,
                },
            })
            .then((view) => view.payment);
    const run = (paymentId: string, extra: Partial<Parameters<typeof confirm.execute>[0]> = {}) =>
        confirm.execute({
            context: { ownerUserId: OWNER },
            paymentId,
            occurrenceDate: d("2026-12-12"),
            ...extra,
        });
    return {
        repos,
        drafts,
        card,
        debit,
        foreign,
        make,
        run,
        advance: (iso: string) => {
            clock = at(iso);
        },
    };
}

void test("R9: caso real, tarjeta con corte 15, pago el 12 y asiento el 16 queda IN_PROCESS y cuenta al corte de enero", async () => {
    const world = await setup();
    const payment = await world.make();
    const result = await world.run(payment.id);
    assert.deepEqual(result.posting, {
        status: "IN_PROCESS",
        paidDate: "2026-12-12",
        postedDate: "2026-12-16",
        statement: {
            cutOffDate: "2027-01-15",
            paymentDueDate: "2027-02-04",
            paidDateCutOffDate: "2026-12-15",
            shiftedToNextCycle: true,
        },
    });
    assert.deepEqual(result.movement.postedDate, d("2026-12-16"));
    assert.equal(result.movement.recurringPaymentId, payment.id);
    assert.deepEqual(result.movement.occurrenceDate, d("2026-12-12"));
    assert.equal(result.movement.type, MovementType.EXPENSE);
    assert.equal(result.movement.category, MovementCategory.UTILITIES);
    assert.equal(result.movement.accountId, world.card.id);
});

void test("R9: confirmar sin demora deja el asiento el dia del pago, POSTED y en el corte de diciembre", async () => {
    const world = await setup();
    const payment = await world.make({ processingDays: 0 });
    const result = await world.run(payment.id);
    assert.equal(result.movement.postedDate, null);
    assert.equal(result.posting.status, "POSTED");
    assert.equal(result.posting.postedDate, "2026-12-12");
    assert.equal(result.posting.statement?.cutOffDate, "2026-12-15");
    assert.equal(result.posting.statement.shiftedToNextCycle, false);
});

void test("R8: el postedDate del cuerpo reemplaza al calculado y null lo quita", async () => {
    const world = await setup();
    const payment = await world.make();
    const explicit = await world.run(payment.id, { postedDate: d("2026-12-14") });
    assert.equal(explicit.posting.statement?.cutOffDate, "2026-12-15");
    assert.equal(explicit.posting.statement.shiftedToNextCycle, false);
    assert.equal(explicit.posting.status, "IN_PROCESS");
    const world2 = await setup();
    const payment2 = await world2.make();
    const none = await world2.run(payment2.id, { postedDate: null });
    assert.equal(none.movement.postedDate, null);
    assert.equal(none.posting.status, "POSTED");
});

void test("R8: un postedDate anterior al pago o a mas de 30 dias es DomainValidationError y no crea nada", async () => {
    const world = await setup();
    const payment = await world.make();
    await assert.rejects(() => world.run(payment.id, { postedDate: d("2026-12-11") }), DomainValidationError);
    await assert.rejects(() => world.run(payment.id, { postedDate: d("2027-01-12") }), DomainValidationError);
    assert.equal((await world.repos.movementRepository.findByRecurringPayment(payment.id)).length, 0);
    await world.run(payment.id, { postedDate: d("2027-01-11") });
});

void test("R8: paidAt cerca de medianoche usa el dia civil de la zona de negocio para el asiento", async () => {
    const world = await setup();
    const payment = await world.make({ processingDays: 3 });
    const result = await world.run(payment.id, { paidAt: new Date("2026-12-13T05:30:00.000Z") });
    assert.equal(result.posting.paidDate, "2026-12-12");
    assert.equal(result.posting.postedDate, "2026-12-15");
});

void test("R7: saldo y disponible, DEBIT resta y CREDIT suma deuda y resta disponible", async () => {
    const world = await setup();
    const onCard = await world.make();
    const card = await world.run(onCard.id);
    assert.equal(card.account.currentBalance.amountInCents, 59900);
    assert.equal(card.account.availableCredit?.amountInCents, 100_000 - 59900);

    const onDebit = await world.make({ name: "Luz", accountId: world.debit.id, payDay: 12 });
    const debit = await world.run(onDebit.id, { amountInCents: 10_000 });
    assert.equal(debit.account.currentBalance.amountInCents, 490_000);
    assert.equal(debit.account.availableCredit, null);
    assert.equal(debit.movement.amount.amountInCents, 10_000);
});

void test("R7: monto distinto, descripcion por defecto y descripcion explicita", async () => {
    const world = await setup();
    const payment = await world.make({ name: "Agua", accountId: world.debit.id });
    const first = await world.run(payment.id, { amountInCents: 12_345 });
    assert.equal(first.movement.amount.amountInCents, 12_345);
    assert.equal(first.movement.description, "Agua");
    assert.equal((await world.repos.recurringPaymentRepository.findById(payment.id))?.amount.amountInCents, 59900);
    world.advance("2026-12-13");
    const second = await world.run(payment.id, { occurrenceDate: d("2027-01-12"), description: "Agua enero" });
    assert.equal(second.movement.description, "Agua enero");
    assert.equal(second.movement.amount.amountInCents, 59900);
});

void test("R7: una ocurrencia vencida se confirma y la proxima tambien; la lejana y las fechas fuera del calendario son 409", async () => {
    const world = await setup();
    const payment = await world.make({ accountId: world.debit.id });
    await world.run(payment.id, { occurrenceDate: d("2026-11-12") });
    await world.run(payment.id, { occurrenceDate: d("2026-12-12") });
    for (const occurrenceDate of [d("2027-01-12"), d("2026-12-13"), d("2026-09-12")]) {
        await assert.rejects(() => world.run(payment.id, { occurrenceDate }), BusinessConflictError);
    }
    assert.equal((await world.repos.movementRepository.findByRecurringPayment(payment.id)).length, 2);
});

void test("R7: antes del dia de pago la proxima ocurrencia futura se confirma por adelantado", async () => {
    const world = await setup("2026-12-05");
    const payment = await world.make({ accountId: world.debit.id });
    const early = await world.run(payment.id, { paidAt: at("2026-12-05") });
    assert.equal(civilToIso(early.movement.occurrenceDate ?? d("2000-01-01")), "2026-12-12");
    await assert.rejects(() => world.run(payment.id, { occurrenceDate: d("2027-01-12") }), BusinessConflictError);
});

void test("R12: confirmar dos veces la misma ocurrencia da 409 y deja saldo y movimientos como tras la primera", async () => {
    const world = await setup();
    const payment = await world.make();
    await world.run(payment.id);
    const balance = (await world.repos.accountRepository.findById(world.card.id))?.currentBalance.amountInCents;
    await assert.rejects(
        () => world.run(payment.id),
        (error: unknown) => error instanceof BusinessConflictError && error.message.includes("already confirmed"),
    );
    assert.equal((await world.repos.accountRepository.findById(world.card.id))?.currentBalance.amountInCents, balance);
    assert.equal((await world.repos.movementRepository.findByRecurringPayment(payment.id)).length, 1);
});

void test("R14: DEBIT sin saldo y CREDIT sobre el limite responden 409 sin crear movimiento ni vincular la ocurrencia", async () => {
    const world = await setup();
    const poor = await world.make({ accountId: world.debit.id });
    await assert.rejects(() => world.run(poor.id, { amountInCents: 600_000 }), NegativeBalanceError);
    const card = await world.make({ name: "Otro" });
    await assert.rejects(() => world.run(card.id, { amountInCents: 200_000 }), CreditLimitExceededError);
    for (const payment of [poor, card]) {
        assert.equal((await world.repos.movementRepository.findByRecurringPayment(payment.id)).length, 0);
    }
    const retry = await world.run(poor.id, { amountInCents: 1000 });
    assert.equal(retry.movement.amount.amountInCents, 1000);
});

void test("R7: el pago de otro usuario, uno inexistente y uno mal formado dan el mismo 404 y no crean movimientos", async () => {
    const world = await setup();
    const theirs = await world.make({ accountId: world.foreign.id }, OTHER);
    for (const paymentId of [theirs.id, crypto.randomUUID(), "no-es-uuid"]) {
        await assert.rejects(
            () => world.run(paymentId),
            (error: unknown) => error instanceof NotFoundError && error.message === "recurring payment not found",
        );
    }
    assert.equal((await world.repos.movementRepository.findByRecurringPayment(theirs.id)).length, 0);
});

void test("R7: la confirmacion emite un unico movement.created con los campos nuevos y ningun evento de pago", async () => {
    const world = await setup();
    const payment = await world.make();
    world.drafts.length = 0;
    const { movement } = await world.run(payment.id);
    assert.equal(world.drafts.length, 1);
    assert.equal(world.drafts[0].type, DomainEventType.MOVEMENT_CREATED);
    assert.equal(world.drafts[0].aggregateId, movement.id);
    assert.equal(world.drafts[0].after?.recurringPaymentId, payment.id);
    assert.equal(world.drafts[0].after.occurrenceDate, "2026-12-12");
    assert.equal(world.drafts[0].after.postedDate, "2026-12-16");
});

void test("R7: si el evento falla se revierte la confirmacion completa", async () => {
    const failing: DomainEventRecorder = {
        record(draft) {
            if (draft.type === DomainEventType.MOVEMENT_CREATED && draft.after?.recurringPaymentId) {
                return Promise.reject(new Error("evento caido"));
            }
            return noopDomainEventRecorder.record(draft);
        },
    };
    const world = await setup("2026-12-12", failing);
    const payment = await world.make();
    await assert.rejects(() => world.run(payment.id), /evento caido/);
    assert.equal((await world.repos.accountRepository.findById(world.card.id))?.currentBalance.amountInCents, 0);
    assert.equal((await world.repos.movementRepository.findByRecurringPayment(payment.id)).length, 0);
});

void test("R7: HTTP, el 201 trae la forma exacta {movement, posting, account} y el caso real con asiento posterior al corte", async () => {
    await withRecurringWorld(
        async (world) => {
            const cardId = await world.card(world.ana);
            const created = await world.payment(
                world.ana,
                paymentBody(cardId, { category: "UTILITIES", processingDays: 4, startDate: "2026-10-01" }),
            );
            const reply = await world.confirm(world.ana, String(created.id), { occurrenceDate: "2026-12-12" });
            assert.equal(reply.status, 201);
            assert.equal(reply.headers.get("cache-control"), "no-store");
            assert.deepEqual(Object.keys(reply.body).sort(), ["account", "movement", "posting"]);
            assert.deepEqual(Object.keys(reply.body.account as object).sort(), [
                "accountId",
                "availableCreditInCents",
                "balanceInCents",
            ]);
            assert.deepEqual(reply.body.account, {
                accountId: cardId,
                balanceInCents: 59900,
                availableCreditInCents: 1_000_000 - 59900,
            });
            const movement = reply.body.movement as Record<string, unknown>;
            assert.equal(movement.recurringPaymentId, created.id);
            assert.equal(movement.occurrenceDate, "2026-12-12");
            assert.equal(movement.postedDate, "2026-12-16");
            assert.equal(movement.type, "EXPENSE");
            assert.equal(movement.category, "UTILITIES");
            assert.equal(movement.description, "Internet");
            assert.equal(movement.amountInCents, 59900);
            assert.deepEqual(reply.body.posting, {
                status: "IN_PROCESS",
                paidDate: "2026-12-12",
                postedDate: "2026-12-16",
                statement: {
                    cutOffDate: "2027-01-15",
                    paymentDueDate: "2027-02-04",
                    paidDateCutOffDate: "2026-12-15",
                    shiftedToNextCycle: true,
                },
            });
        },
        {},
        at("2026-12-12"),
    );
});

void test("R7: HTTP, el cuerpo invalido es 400, la doble confirmacion 409 y la fecha ajena al calendario 409", async () => {
    await withRecurringWorld(
        async (world) => {
            const accountId = await world.account(world.ana);
            await world.fund(world.ana, accountId);
            const created = await world.payment(world.ana, paymentBody(accountId, { startDate: "2026-10-01" }));
            const id = String(created.id);
            for (const body of [
                {},
                { occurrenceDate: "2026-12-12", extra: 1 },
                { occurrenceDate: "2026-12-12", amountInCents: 0 },
                { occurrenceDate: "2026-12-12", postedDate: "2026-12-11" },
                { occurrenceDate: "2026-02-30" },
            ]) {
                assert.equal((await world.confirm(world.ana, id, body)).status, 400, JSON.stringify(body));
            }
            assert.equal((await world.confirm(world.ana, id, { occurrenceDate: "2026-12-13" })).status, 409);
            assert.equal((await world.confirm(world.ana, id, { occurrenceDate: "2027-01-12" })).status, 409);
            assert.equal((await world.confirm(world.ana, id, { occurrenceDate: "2026-12-12" })).status, 201);
            const again = await world.confirm(world.ana, id, { occurrenceDate: "2026-12-12" });
            assert.equal(again.status, 409);
            assert.equal(again.body.error !== undefined, true);
        },
        {},
        at("2026-12-12"),
    );
});

void test("R14: HTTP, una cuenta sin saldo responde 409 y la ocurrencia sigue sin confirmar", async () => {
    await withRecurringWorld(
        async (world, app) => {
            const accountId = await world.account(world.ana);
            const created = await world.payment(world.ana, paymentBody(accountId));
            const reply = await world.confirm(world.ana, String(created.id), { occurrenceDate: "2026-12-12" });
            assert.equal(reply.status, 409);
            const movements = await app.call("GET", `/api/v1/cuentas/${accountId}/movimientos`, world.ana);
            assert.equal(movements.body.total, 0);
            assert.equal((await world.get(world.ana, String(created.id))).body.nextDueDate, "2026-12-12");
        },
        {},
        at("2026-12-12"),
    );
});
