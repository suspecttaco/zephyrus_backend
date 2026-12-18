import { test } from "node:test";
import assert from "node:assert/strict";
import { GetAccountSummary } from "../src/application/use-cases/get-account-summary.js";
import { RegisterMovement } from "../src/application/use-cases/register-movement.js";
import { MovementType } from "../src/domain/enums.js";
import { OWNER_ID, ctx, installmentWorld } from "./support/installment-world.js";

const LIMIT = 100_000;

void test("R13, R25: limite = disponible + max(saldo, 0) + deuda a plazos tras cada operacion, incluidos el reembolso y el saldo a favor", async () => {
    const world = await installmentWorld();
    const summary = new GetAccountSummary(
        world.repos.accountRepository,
        world.repos.installmentPurchaseRepository,
        world.repos.personalDebtRepository,
        world.now,
    );
    const register = new RegisterMovement(world.repos.movementRepository, world.repos.accountRepository);
    const card = await world.account(OWNER_ID, undefined, LIMIT);

    const check = async (step: string): Promise<void> => {
        const view = await summary.execute({ accountId: card.id, context: ctx(OWNER_ID) });
        assert.equal(
            (view.availableCreditInCents ?? Number.NaN) +
                Math.max(view.balanceInCents, 0) +
                view.installmentDebtInCents,
            LIMIT,
            step,
        );
        assert.equal(view.totalDebtInCents, Math.max(view.balanceInCents, 0) + view.installmentDebtInCents, step);
        assert.equal(view.balanceInFavorInCents, Math.max(-view.balanceInCents, 0), step);
        assert.ok(view.totalDebtInCents >= 0, step);
    };
    const move = (type: MovementType, amountInCents: number) =>
        register.execute({ accountId: card.id, type, amountInCents, description: "mov", context: ctx(OWNER_ID) });

    await check("inicio");
    const purchase = await world.create(ctx(OWNER_ID), card.id, {
        totalAmountInCents: 12_000,
        totalInstallments: 6,
        monthlyPaymentInCents: 2_000,
    });
    await check("alta");
    await world.charge(purchase.id, 1, new Date("2026-12-16T18:00:00Z"));
    await check("cargo automatico");
    await world.advance(ctx(OWNER_ID), purchase.id, 2);
    await check("adelantar");
    await move(MovementType.EXPENSE, 10_000);
    await check("gasto");
    await move(MovementType.INCOME, 30_000);
    await check("abono mayor que la deuda");
    assert.ok((await summary.execute({ accountId: card.id, context: ctx(OWNER_ID) })).balanceInFavorInCents > 0);
    await world.cancel(ctx(OWNER_ID), purchase.id);
    await check("cancelar con reembolso");
    await move(MovementType.EXPENSE, 5_000);
    await check("gasto que consume el saldo a favor");
});

void test("R7, R10: con adelanto por monto, cargo de la ultima parcial y cancelar la reserva sigue siendo la deuda y el resumen lo refleja", async () => {
    const world = await installmentWorld();
    const summary = new GetAccountSummary(
        world.repos.accountRepository,
        world.repos.installmentPurchaseRepository,
        world.repos.personalDebtRepository,
        world.now,
    );
    const card = await world.account(OWNER_ID, undefined, LIMIT);
    const view = () => summary.execute({ accountId: card.id, context: ctx(OWNER_ID) });
    const reserved = async () =>
        (await world.repos.accountRepository.findById(card.id))?.installmentReserved.amountInCents;

    const purchase = await world.create(ctx(OWNER_ID), card.id, {
        totalAmountInCents: 3_000,
        totalInstallments: 10,
        monthlyPaymentInCents: 300,
    });
    await world.advance(ctx(OWNER_ID), purchase.id, { amountInCents: 2_600 });
    let current = await view();
    assert.deepEqual([current.installmentDebtInCents, await reserved()], [400, 400]);
    assert.deepEqual(
        [current.nextInstallmentsTotalInCents, current.pendingInstallments[0].partialPaidInCents],
        [300, 200],
    );
    assert.equal(current.pendingInstallments[0].nextChargeAmountInCents, 300);
    assert.equal(current.pendingInstallments[0].remainingDebtInCents, 400);
    assert.equal((current.availableCreditInCents ?? Number.NaN) + Math.max(current.balanceInCents, 0) + 400, LIMIT);

    await world.charge(purchase.id, 1, new Date("2026-12-16T18:00:00Z"));
    world.setNow(new Date("2026-12-20T18:00:00Z"));
    current = await view();
    assert.deepEqual([current.installmentDebtInCents, await reserved()], [100, 100]);
    assert.equal(current.nextInstallmentsTotalInCents, 100);
    assert.equal(current.pendingInstallments[0].nextChargeAmountInCents, 100);

    await world.cancel(ctx(OWNER_ID), purchase.id);
    current = await view();
    assert.deepEqual([current.installmentDebtInCents, await reserved(), current.balanceInCents], [0, 0, 0]);
    assert.equal(current.availableCreditInCents, LIMIT);
});
