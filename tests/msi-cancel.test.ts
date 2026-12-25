// CancelInstallmentPurchase y su ruta POST /installment-purchases/:id/cancel (modelo de reembolso): la cancelacion
// libera la reserva, no borra ni edita los cargos ya hechos y abona lo cargado con un movimiento de reembolso.
import { ChargeNextInstallment } from "./support/charge-next-installment.js";
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import {
    startTestApp,
    startTestAppWith,
    createMemoryRepositories,
    seedAccount,
    seedInstallmentPurchase,
    FailOnAccountSaveRepository,
    readJson,
} from "./helpers.js";
import { AdvanceInstallments } from "../src/application/use-cases/advance-installments.js";
import { RegisterMovement } from "../src/application/use-cases/register-movement.js";
import { AccountType, MovementType } from "../src/domain/enums.js";
import { demoContext } from "./support/demo-context.js";

let ctx: Awaited<ReturnType<typeof startTestApp>>;

before(async () => {
    ctx = await startTestApp();
});

after(async () => {
    await ctx.close();
});

const DAY_MS = 86_400_000;

// Cada llamada a payer.execute avanza el reloj 35 dias: la mensualidad del ciclo siguiente ya es pagable.
function payerWithClock(repos: typeof ctx.repos): ChargeNextInstallment {
    let clock = Date.now();
    return new ChargeNextInstallment(
        repos.installmentPurchaseRepository,
        repos.movementRepository,
        repos.accountRepository,
        undefined,
        undefined,
        () => {
            clock += 35 * DAY_MS;
            return new Date(clock);
        },
    );
}

async function createCard(limitInCents = 500_000): Promise<{ id: string }> {
    const response = await ctx.api(`/accounts`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name: "MSI tarjeta", type: "CREDIT", creditLimitInCents: limitInCents, cutOffDay: 15 }),
    });
    assert.equal(response.status, 201);
    return (await response.json()) as { id: string };
}

async function account(id: string): Promise<Record<string, unknown>> {
    return readJson(await ctx.api(`/accounts/${id}`));
}

async function movementsOf(id: string): Promise<Record<string, unknown>[]> {
    const page = (await (await ctx.api(`/accounts/${id}/movements?limit=100`)).json()) as {
        data: Record<string, unknown>[];
    };
    return page.data;
}

const cancelRoute = (id: string): string => `/installment-purchases/${id}/cancel`;

void test("R9: cancelar sin cargos no crea movimiento, libera la reserva y devuelve el disponible original", async () => {
    const card = await createCard();
    const purchase = await seedInstallmentPurchase(ctx.repos, {
        accountId: card.id,
        description: "sin cargos",
        totalAmountInCents: 120000,
        totalInstallments: 12,
        monthlyPaymentInCents: 10000,
    });
    assert.equal((await account(card.id)).availableCreditInCents, 380_000);

    const cancel = await ctx.api(cancelRoute(purchase.id), { method: "POST" });
    assert.equal(cancel.status, 200);
    const cancelled = await readJson(cancel);
    assert.deepEqual([cancelled.active, cancelled.status, cancelled.nextChargeDate], [false, "CANCELLED", null]);
    assert.deepEqual((await movementsOf(card.id)).length, 0);
    const after = await account(card.id);
    assert.deepEqual(
        [after.balanceInCents, after.installmentReservedInCents, after.availableCreditInCents],
        [0, 0, 500_000],
    );
});

void test("R9: con 2 cargos y 1 adelanto los cargos quedan intactos y se agrega un reembolso por 3 mensualidades", async () => {
    const card = await createCard();
    const purchase = await seedInstallmentPurchase(ctx.repos, {
        accountId: card.id,
        description: "compra anulable",
        totalAmountInCents: 120000,
        totalInstallments: 12,
        monthlyPaymentInCents: 10000,
    });
    const payer = payerWithClock(ctx.repos);
    await payer.execute({ purchaseId: purchase.id });
    await payer.execute({ purchaseId: purchase.id });
    await new AdvanceInstallments(
        ctx.repos.installmentPurchaseRepository,
        ctx.repos.movementRepository,
        ctx.repos.accountRepository,
    ).execute({ purchaseId: purchase.id, count: 1 });

    const charged = await account(card.id);
    assert.deepEqual([charged.balanceInCents, charged.installmentReservedInCents], [30_000, 90_000]);
    const chargeIds = (await movementsOf(card.id)).map((movement) => movement.id).sort();
    assert.equal(chargeIds.length, 3);

    const cancel = await ctx.api(cancelRoute(purchase.id), { method: "POST" });
    assert.equal(cancel.status, 200);
    const cancelled = await readJson(cancel);
    assert.deepEqual(
        [cancelled.paidInstallments, cancelled.advancedInstallments, cancelled.remainingInstallments],
        [2, 1, 9],
    );

    const movements = await movementsOf(card.id);
    assert.equal(movements.length, 4);
    for (const id of chargeIds)
        assert.ok(
            movements.some((movement) => movement.id === id),
            "cargo conservado",
        );
    const refund = movements.find((movement) => movement.type === "INCOME");
    assert.ok(refund);
    assert.equal(refund.amountInCents, 30_000);
    assert.equal(refund.description, "Reembolso: compra anulable");

    const after = await account(card.id);
    assert.deepEqual(
        [after.balanceInCents, after.installmentReservedInCents, after.availableCreditInCents],
        [0, 0, 500_000],
    );
});

async function seedTenPayments(card: { id: string }, description: string) {
    return seedInstallmentPurchase(ctx.repos, {
        accountId: card.id,
        description,
        totalAmountInCents: 3_000,
        totalInstallments: 10,
        monthlyPaymentInCents: 300,
    });
}

const advancer = (): AdvanceInstallments =>
    new AdvanceInstallments(
        ctx.repos.installmentPurchaseRepository,
        ctx.repos.movementRepository,
        ctx.repos.accountRepository,
    );

void test("R8: adelanto por monto de 2600 y cancelar reembolsa 2600, libera 400 y deja el saldo previo", async () => {
    const card = await createCard();
    const purchase = await seedTenPayments(card, "adelanto y cancelar");
    await advancer().execute({ purchaseId: purchase.id, amountInCents: 2_600 });
    const charged = await account(card.id);
    assert.deepEqual([charged.balanceInCents, charged.installmentReservedInCents], [2_600, 400]);

    const cancel = await ctx.api(cancelRoute(purchase.id), { method: "POST" });
    assert.equal(cancel.status, 200);
    const cancelled = await readJson(cancel);
    assert.deepEqual(
        [cancelled.status, cancelled.partialPaidInCents, cancelled.remainingDebtInCents],
        ["CANCELLED", 200, 400],
    );
    const refund = (await movementsOf(card.id)).find((movement) => movement.type === "INCOME");
    assert.equal(refund?.amountInCents, 2_600);
    const after = await account(card.id);
    assert.deepEqual(
        [after.balanceInCents, after.installmentReservedInCents, after.availableCreditInCents],
        [0, 0, 500_000],
    );
});

void test("R8: cargo mas abono parcial y cancelar reembolsa m * cargadas + p", async () => {
    const card = await createCard();
    const purchase = await seedTenPayments(card, "cargo y abono");
    await advancer().execute({ purchaseId: purchase.id, amountInCents: 250 });
    await payerWithClock(ctx.repos).execute({ purchaseId: purchase.id });
    const charged = await account(card.id);
    assert.deepEqual([charged.balanceInCents, charged.installmentReservedInCents], [550, 2_450]);

    assert.equal((await ctx.api(cancelRoute(purchase.id), { method: "POST" })).status, 200);
    const refund = (await movementsOf(card.id)).find((movement) => movement.type === "INCOME");
    assert.equal(refund?.amountInCents, 550);
    const after = await account(card.id);
    assert.deepEqual([after.balanceInCents, after.installmentReservedInCents], [0, 0]);
});

void test("R8: un abono parcial sin ningun cargo completo tambien se reembolsa", async () => {
    const card = await createCard();
    const purchase = await seedTenPayments(card, "solo abono");
    await advancer().execute({ purchaseId: purchase.id, amountInCents: 100 });
    assert.equal((await ctx.api(cancelRoute(purchase.id), { method: "POST" })).status, 200);
    const refund = (await movementsOf(card.id)).find((movement) => movement.type === "INCOME");
    assert.equal(refund?.amountInCents, 100);
    assert.equal((await account(card.id)).balanceInCents, 0);
});

void test("R9, R25: un reembolso mayor que la deuda deja saldo a favor y el disponible no pasa del limite", async () => {
    const card = await createCard();
    const purchase = await seedInstallmentPurchase(ctx.repos, {
        accountId: card.id,
        description: "pagada y abonada",
        totalAmountInCents: 120000,
        totalInstallments: 12,
        monthlyPaymentInCents: 10000,
    });
    const payer = payerWithClock(ctx.repos);
    await payer.execute({ purchaseId: purchase.id });
    await payer.execute({ purchaseId: purchase.id });
    const payment = await ctx.api(`/accounts/${card.id}/movements`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ type: "INCOME", amountInCents: 20_000, description: "pago de la tarjeta" }),
    });
    assert.equal(payment.status, 201);
    assert.equal((await account(card.id)).balanceInCents, 0);

    assert.equal((await ctx.api(cancelRoute(purchase.id), { method: "POST" })).status, 200);
    const after = await account(card.id);
    assert.deepEqual(
        [after.balanceInCents, after.installmentReservedInCents, after.availableCreditInCents],
        [-20_000, 0, 500_000],
    );
    const spend = await ctx.api(`/accounts/${card.id}/movements`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ type: "EXPENSE", amountInCents: 30_000, description: "gasto con saldo a favor" }),
    });
    assert.equal(spend.status, 201);
    const consumed = await account(card.id);
    assert.deepEqual([consumed.balanceInCents, consumed.availableCreditInCents], [10_000, 490_000]);
});

void test("R9, R12: cancelar una compra liquidada o ya cancelada es 409; inexistente y ajena son 404 sin cambios", async () => {
    const card = await createCard();
    const settled = await seedInstallmentPurchase(ctx.repos, {
        accountId: card.id,
        description: "liquidada",
        totalAmountInCents: 20000,
        totalInstallments: 2,
        monthlyPaymentInCents: 10000,
    });
    await new AdvanceInstallments(
        ctx.repos.installmentPurchaseRepository,
        ctx.repos.movementRepository,
        ctx.repos.accountRepository,
    ).execute({ purchaseId: settled.id, count: 2 });
    const beforeSettled = await account(card.id);
    assert.equal((await ctx.api(cancelRoute(settled.id), { method: "POST" })).status, 409);
    assert.deepEqual(await account(card.id), beforeSettled);
    assert.equal((await movementsOf(card.id)).length, 1);

    const purchase = await seedInstallmentPurchase(ctx.repos, {
        accountId: card.id,
        description: "a cancelar dos veces",
        totalAmountInCents: 120000,
        totalInstallments: 12,
        monthlyPaymentInCents: 10000,
    });
    assert.equal((await ctx.api(cancelRoute(purchase.id), { method: "POST" })).status, 200);
    const afterFirst = await account(card.id);
    assert.equal((await ctx.api(cancelRoute(purchase.id), { method: "POST" })).status, 409);
    assert.deepEqual(await account(card.id), afterFirst);

    const missing = await ctx.api(cancelRoute("00000000-0000-4000-8000-000000000000"), { method: "POST" });
    assert.equal(missing.status, 404);

    const foreignCard = await seedAccount(ctx.repos, {
        userId: "otro-usuario",
        name: "Ajena MSI",
        type: AccountType.CREDIT,
        creditLimitInCents: 500_000,
    });
    const foreignPurchase = await seedInstallmentPurchase(ctx.repos, {
        accountId: foreignCard.id,
        description: "compra ajena",
        totalAmountInCents: 120000,
        totalInstallments: 12,
        monthlyPaymentInCents: 10000,
    });
    assert.equal((await ctx.api(cancelRoute(foreignPurchase.id), { method: "POST" })).status, 404);
    assert.equal((await ctx.repos.installmentPurchaseRepository.findById(foreignPurchase.id))?.isActive, true);
    const foreignAfter = await ctx.repos.accountRepository.findById(foreignCard.id);
    assert.equal(foreignAfter?.installmentReserved.amountInCents, 120_000);
});

void test("R9: si la reserva almacenada es menor que lo que falta la cancelacion falla con 500 y no cambia nada", async () => {
    const repos = createMemoryRepositories();
    const card = await seedAccount(repos, {
        name: "Reserva corrupta",
        type: AccountType.CREDIT,
        creditLimitInCents: 500_000,
    });
    const purchase = await seedInstallmentPurchase(repos, {
        accountId: card.id,
        description: "reserva corrupta",
        totalAmountInCents: 120000,
        totalInstallments: 12,
        monthlyPaymentInCents: 10000,
    });
    const stored = await repos.accountRepository.findById(card.id);
    stored?.releaseReserve(stored.installmentReserved);
    if (stored) await repos.accountRepository.save(stored);

    const app = await startTestAppWith(repos);
    try {
        const cancel = await app.api(cancelRoute(purchase.id), { method: "POST" });
        assert.equal(cancel.status, 500);
        assert.equal((await repos.installmentPurchaseRepository.findById(purchase.id))?.isActive, true);
        assert.equal((await repos.movementRepository.findByAccount(card.id)).length, 0);
    } finally {
        await app.close();
    }
});

void test("fallo inyectado durante la cancelacion conserva el estado previo: compra activa, reserva y sin reembolso", async () => {
    const repos = createMemoryRepositories();
    const card = await seedAccount(repos, { name: "MSI fallo", type: AccountType.CREDIT, creditLimitInCents: 500_000 });
    const register = new RegisterMovement(repos.movementRepository, repos.accountRepository);
    await register.execute({
        accountId: card.id,
        type: MovementType.EXPENSE,
        amountInCents: 10_000,
        description: "gasto previo",
        context: demoContext(),
    });
    const purchase = await seedInstallmentPurchase(repos, {
        accountId: card.id,
        description: "compra con fallo",
        totalAmountInCents: 120000,
        totalInstallments: 12,
        monthlyPaymentInCents: 10000,
    });
    await new ChargeNextInstallment(
        repos.installmentPurchaseRepository,
        repos.movementRepository,
        repos.accountRepository,
    ).execute({ purchaseId: purchase.id });

    const failing = await startTestAppWith(repos, {
        accountRepository: new FailOnAccountSaveRepository(repos.accountRepository, card.id),
    });
    try {
        const cancel = await failing.api(cancelRoute(purchase.id), { method: "POST" });
        assert.equal(cancel.status, 500);

        const after = await repos.installmentPurchaseRepository.findById(purchase.id);
        assert.ok(after, "la compra sigue existiendo");
        assert.equal(after.isActive, true);
        assert.equal(after.paidInstallments, 1);
        const movements = await repos.movementRepository.findByAccount(card.id);
        assert.equal(movements.length, 2, "ni se borro un cargo ni quedo un reembolso a medias");
        const stored = await repos.accountRepository.findById(card.id);
        assert.deepEqual(
            [stored?.currentBalance.amountInCents, stored?.installmentReserved.amountInCents],
            [20_000, 110_000],
        );
    } finally {
        await failing.close();
    }
});
