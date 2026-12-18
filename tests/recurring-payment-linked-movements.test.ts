import { test } from "node:test";
import assert from "node:assert/strict";
import { ConfirmRecurringPayment } from "../src/application/use-cases/recurring-payments/confirm-recurring-payment.js";
import { CreateRecurringPayment } from "../src/application/use-cases/recurring-payments/create-recurring-payment.js";
import { DeleteMovement } from "../src/application/use-cases/delete-movement.js";
import { RegisterMovement } from "../src/application/use-cases/register-movement.js";
import { UpdateMovement } from "../src/application/use-cases/update-movement.js";
import { postingInfo } from "../src/application/posting-info.js";
import { parseCivilIso, type CivilDate } from "../src/domain/civil-date.js";
import { Account } from "../src/domain/entities/account.js";
import { AccountType, MovementCategory, MovementType, PurchaseCycle, RecurringFrequency } from "../src/domain/enums.js";
import { BusinessConflictError, DomainValidationError } from "../src/domain/errors.js";
import { createMemoryRepositories } from "../src/infrastructure/memory/index.js";
import { DEFAULT_TIME_ZONE } from "../src/domain/time-zone-catalog.js";

const OWNER = "11111111-1111-4111-8111-111111111111";
const context = { ownerUserId: OWNER };
const d = (iso: string): CivilDate => {
    const parsed = parseCivilIso(iso);
    if (!parsed) throw new Error(`bad date ${iso}`);
    return parsed;
};
const NOW = new Date("2026-12-12T18:00:00.000Z");

async function setup() {
    const repos = createMemoryRepositories({ seedCatalog: false });
    const card = Account.create({
        id: crypto.randomUUID(),
        userId: OWNER,
        name: "Tarjeta",
        type: AccountType.CREDIT,
        creditLimitInCents: 1_000_000,
        cutOffDay: 15,
        paymentDueDays: 20,
        cutOffDayPurchaseCycle: PurchaseCycle.NEXT,
    });
    await repos.accountRepository.save(card);
    const register = new RegisterMovement(repos.movementRepository, repos.accountRepository, repos.unitOfWork);
    const create = new CreateRecurringPayment(
        repos.recurringPaymentRepository,
        repos.accountRepository,
        repos.unitOfWork,
        undefined,
        () => NOW,
    );
    const confirm = new ConfirmRecurringPayment(
        repos.recurringPaymentRepository,
        repos.accountRepository,
        register,
        repos.unitOfWork,
        () => NOW,
    );
    const update = new UpdateMovement(
        repos.movementRepository,
        repos.accountRepository,
        repos.unitOfWork,
        undefined,
        repos.personalDebtRepository,
        repos.recurringPaymentRepository,
    );
    const remove = new DeleteMovement(
        repos.movementRepository,
        repos.accountRepository,
        repos.unitOfWork,
        undefined,
        repos.personalDebtRepository,
    );
    const { payment } = await create.execute({
        context,
        payment: {
            name: "Internet",
            amountInCents: 59900,
            frequency: RecurringFrequency.MONTHLY,
            payDay: 12,
            accountId: card.id,
            category: MovementCategory.UTILITIES,
            startDate: d("2026-10-01"),
            processingDays: 4,
        },
    });
    const confirmed = await confirm.execute({ context, paymentId: payment.id, occurrenceDate: d("2026-12-12") });
    const edit = (extra: Partial<Parameters<typeof update.execute>[0]["edit"]> = {}) =>
        update.execute({
            accountId: card.id,
            movementId: confirmed.movement.id,
            context,
            edit: {
                amountInCents: 59900,
                type: MovementType.EXPENSE,
                accountId: card.id,
                date: confirmed.movement.date,
                postedDate: d("2026-12-16"),
                category: MovementCategory.UTILITIES,
                description: "Internet",
                ...extra,
            },
        });
    return { repos, card, payment, confirmed, confirm, edit, remove };
}

void test("R11: editar el monto de un movimiento vinculado conserva el vinculo y ajusta el saldo", async () => {
    const world = await setup();
    const updated = await world.edit({ amountInCents: 61000 });
    assert.equal(updated.recurringPaymentId, world.payment.id);
    assert.deepEqual(updated.occurrenceDate, d("2026-12-12"));
    assert.equal(updated.amount.amountInCents, 61000);
    assert.equal((await world.repos.accountRepository.findById(world.card.id))?.currentBalance.amountInCents, 61000);
});

void test("R10: corregir postedDate por PUT mueve el ciclo derivado sin guardarlo; omitirlo lo deja en null", async () => {
    const world = await setup();
    const corrected = await world.edit({ postedDate: d("2026-12-14") });
    assert.deepEqual(corrected.postedDate, d("2026-12-14"));
    const posting = postingInfo(corrected, world.card, d("2026-12-20"), DEFAULT_TIME_ZONE);
    assert.equal(posting.statement?.cutOffDate, "2026-12-15");
    assert.equal(posting.statement.shiftedToNextCycle, false);
    const omitted = await world.edit({ postedDate: undefined });
    assert.equal(omitted.postedDate, null);
    assert.equal(omitted.recurringPaymentId, world.payment.id);
});

void test("R11: cambiar el tipo de un movimiento vinculado es 409 y nada cambia", async () => {
    const world = await setup();
    await assert.rejects(
        () => world.edit({ type: MovementType.INCOME }),
        (error: unknown) => error instanceof BusinessConflictError,
    );
    const stored = await world.repos.movementRepository.findById(world.confirmed.movement.id);
    assert.equal(stored?.type, MovementType.EXPENSE);
    assert.equal(stored.recurringPaymentId, world.payment.id);
    assert.equal((await world.repos.accountRepository.findById(world.card.id))?.currentBalance.amountInCents, 59900);
});

void test("R10: postedDate fuera de rango en la edicion es DomainValidationError", async () => {
    const world = await setup();
    await assert.rejects(() => world.edit({ postedDate: d("2026-12-11") }), DomainValidationError);
    await assert.rejects(() => world.edit({ postedDate: d("2027-02-01") }), DomainValidationError);
});

void test("R11: borrar el movimiento vinculado revierte el saldo y la misma ocurrencia se puede confirmar de nuevo", async () => {
    const world = await setup();
    await world.remove.execute({ accountId: world.card.id, movementId: world.confirmed.movement.id, context });
    assert.equal((await world.repos.accountRepository.findById(world.card.id))?.currentBalance.amountInCents, 0);
    assert.equal((await world.repos.movementRepository.findByRecurringPayment(world.payment.id)).length, 0);
    const again = await world.confirm.execute({
        context,
        paymentId: world.payment.id,
        occurrenceDate: d("2026-12-12"),
    });
    assert.notEqual(again.movement.id, world.confirmed.movement.id);
    assert.equal((await world.repos.accountRepository.findById(world.card.id))?.currentBalance.amountInCents, 59900);
});

void test("R4: tras borrar el pago el movimiento queda desvinculado y se puede editar como uno suelto", async () => {
    const world = await setup();
    await world.repos.unitOfWork.run(async () => {
        await world.repos.recurringPaymentRepository.delete(world.payment.id);
    });
    const updated = await world.edit({ type: MovementType.EXPENSE, amountInCents: 100 });
    assert.equal(updated.recurringPaymentId, null);
    assert.equal(updated.occurrenceDate, null);
});
