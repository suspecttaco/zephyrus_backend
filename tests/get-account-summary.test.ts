import { Money } from "../src/domain/value-objects/money.js";
import { test } from "node:test";
import assert from "node:assert/strict";
import { GetAccountSummary } from "../src/application/use-cases/get-account-summary.js";
import { InstallmentPurchase } from "../src/domain/entities/installment-purchase.js";
import { AccountType, UserRole } from "../src/domain/enums.js";
import { NotFoundError } from "../src/domain/errors.js";
import { counting } from "./support/counting-repositories.js";
import { GLOBAL_ADMIN_ID, OWNER_ID, STRANGER_ID, ctx, installmentWorld } from "./support/installment-world.js";

async function summaryWorld() {
    const world = await installmentWorld();
    const accounts = counting(world.repos.accountRepository);
    const purchases = counting(world.repos.installmentPurchaseRepository);
    const useCase = new GetAccountSummary(accounts.repo, purchases.repo, world.repos.personalDebtRepository, world.now);
    const summary = (accountId: string, userId = OWNER_ID, role = UserRole.MEMBER) =>
        useCase.execute({ accountId, context: ctx(userId, role) });
    return { world, accounts, purchases, summary };
}

void test("R2: solo aparece la compra activa; liquidada y cancelada se omiten y la proxima ronda suma sus mensualidades", async () => {
    const { world, summary } = await summaryWorld();
    const card = await world.account(OWNER_ID);
    const active = await world.seedPurchase(card.id, { totalInstallments: 6, monthlyPaymentInCents: 1_000 });
    const settled = await world.seedPurchase(card.id, { totalInstallments: 1, monthlyPaymentInCents: 500 });
    const cancelled = await world.seedPurchase(card.id, { totalInstallments: 3, monthlyPaymentInCents: 700 });
    await world.pay(ctx(OWNER_ID), settled.id);
    await world.cancel(ctx(OWNER_ID), cancelled.id);
    await world.pay(ctx(OWNER_ID), active.id);

    const result = await summary(card.id);
    assert.deepEqual(
        result.pendingInstallments.map((row) => row.purchaseId),
        [active.id],
    );
    assert.deepEqual(result.pendingInstallments[0], {
        purchaseId: active.id,
        description: "Laptop",
        totalInstallments: 6,
        paidInstallments: 1,
        advancedInstallments: 0,
        remainingInstallments: 5,
        monthlyPaymentInCents: 1_000,
        partialPaidInCents: 0,
        nextChargeAmountInCents: 1_000,
        remainingDebtInCents: 5_000,
        startDate: active.startDate,
        nextChargeDate: "2027-01-15",
    });
    // La mensualidad del ciclo en curso ya se cargo con pagar: lo que traera el proximo corte es 0.
    assert.equal(result.nextInstallmentsTotalInCents, 0);
});

void test("R4: deuda total de la tarjeta es saldo mas deuda a plazos y pagar no la cambia", async () => {
    const { world, summary } = await summaryWorld();
    const card = await world.account(OWNER_ID);
    const purchase = await world.seedPurchase(card.id, { totalInstallments: 6, monthlyPaymentInCents: 1_000 });
    const before = await summary(card.id);
    assert.equal(before.balanceInCents, 0);
    assert.equal(before.installmentDebtInCents, 6_000);
    assert.equal(before.totalDebtInCents, 6_000);

    await world.pay(ctx(OWNER_ID), purchase.id);
    const paid = await summary(card.id);
    assert.equal(paid.balanceInCents, 1_000);
    assert.equal(paid.installmentDebtInCents, 5_000);
    assert.equal(paid.totalDebtInCents, 6_000);

    await world.advance(ctx(OWNER_ID), purchase.id, 2);
    const advanced = await summary(card.id);
    assert.equal(advanced.installmentDebtInCents, 3_000);
    assert.equal(advanced.totalDebtInCents, 6_000);
});

void test("R3: tarjeta sin compras, al limite y cuentas DEBIT/CASH", async () => {
    const { world, summary } = await summaryWorld();
    const card = await world.account(OWNER_ID, AccountType.CREDIT, 5_000);
    const empty = await summary(card.id);
    assert.equal(empty.creditLimitInCents, 5_000);
    assert.equal(empty.availableCreditInCents, 5_000);
    assert.equal(empty.cutOffDay, 15);
    assert.deepEqual(empty.pendingInstallments, []);
    assert.equal(empty.nextInstallmentsTotalInCents, 0);

    const purchase = await world.seedPurchase(card.id, { totalInstallments: 5, monthlyPaymentInCents: 1_000 });
    await world.advance(ctx(OWNER_ID), purchase.id, 5);
    const full = await summary(card.id);
    assert.equal(full.availableCreditInCents, 0);
    assert.equal(full.totalDebtInCents, 5_000);
    assert.deepEqual(full.pendingInstallments, []);

    for (const type of [AccountType.DEBIT, AccountType.CASH]) {
        const other = await world.account(OWNER_ID, type);
        const result = await summary(other.id);
        assert.equal(result.creditLimitInCents, null);
        assert.equal(result.availableCreditInCents, null);
        assert.equal(result.installmentDebtInCents, 0);
        assert.equal(result.totalDebtInCents, 0);
        assert.deepEqual(result.pendingInstallments, []);
    }
});

void test("R6: cuenta ajena, de admin global, inexistente o mal formada es NotFoundError sin leer compras", async () => {
    const { world, purchases, summary } = await summaryWorld();
    const card = await world.account(OWNER_ID);
    await world.seedPurchase(card.id);
    const attempts: [string, string, UserRole][] = [
        [card.id, STRANGER_ID, UserRole.MEMBER],
        [card.id, GLOBAL_ADMIN_ID, UserRole.HOUSEHOLD_ADMIN],
        [world.newId(), OWNER_ID, UserRole.MEMBER],
        ["no-es-uuid", OWNER_ID, UserRole.MEMBER],
    ];
    for (const [id, user, role] of attempts) {
        await assert.rejects(summary(id, user, role), NotFoundError);
    }
    assert.equal(purchases.calls.findByAccount, undefined);
    assert.equal((await summary(card.id)).pendingInstallments.length, 1);
    assert.equal(purchases.calls.findByAccount, 1);
});

void test("R8: el resumen no escribe ni bloquea", async () => {
    const { world, accounts, purchases, summary } = await summaryWorld();
    const card = await world.account(OWNER_ID);
    await world.seedPurchase(card.id);
    await summary(card.id);
    for (const calls of [accounts.calls, purchases.calls]) {
        for (const name of Object.keys(calls)) {
            assert.doesNotMatch(name, /^(save|delete|remove|lock|findByIdForUpdate|update)/);
        }
    }
    assert.deepEqual(Object.keys(accounts.calls), ["findById"]);
    assert.deepEqual(Object.keys(purchases.calls), ["findByAccount"]);
});

void test("R2: el orden es por fecha de alta y, con fechas iguales, por purchaseId", async () => {
    const { world, summary } = await summaryWorld();
    const card = await world.account(OWNER_ID);
    const created = [];
    for (let i = 0; i < 4; i += 1) created.push(await world.seedPurchase(card.id));
    const rows = (await summary(card.id)).pendingInstallments;
    const expected = [...created]
        .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime() || a.id.localeCompare(b.id))
        .map((purchase) => purchase.id);
    assert.deepEqual(
        rows.map((row) => row.purchaseId),
        expected,
    );
});

void test("R4: valores grandes suman sin perder precision y un desborde se rechaza", async () => {
    const { world, summary } = await summaryWorld();
    const card = await world.account(OWNER_ID, AccountType.CREDIT, Number.MAX_SAFE_INTEGER);
    const big = Math.floor(Number.MAX_SAFE_INTEGER / 4);
    await world.seedPurchase(card.id, { totalInstallments: 1, monthlyPaymentInCents: big });
    const result = await summary(card.id);
    assert.equal(result.installmentDebtInCents, big);
    assert.equal(result.totalDebtInCents, big);
    // Sin reserva: la reserva real jamas superaria el limite, pero el resumen debe rechazar sumas fuera de rango.
    for (let i = 0; i < 4; i += 1) {
        await world.repos.installmentPurchaseRepository.save(
            InstallmentPurchase.create({
                id: world.newId(),
                accountId: card.id,
                description: "Grande",
                totalAmountInCents: big,
                totalInstallments: 1,
                monthlyPaymentInCents: big,
            }),
        );
    }
    await assert.rejects(summary(card.id), /safe integer/);
});

void test("R11: el resumen trae nextCutOffDate y daysUntilCutOff con el reloj inyectado y null sin corte", async () => {
    const world = await installmentWorld();
    const now = new Date("2026-12-10T18:00:00Z");
    const useCase = new GetAccountSummary(
        world.repos.accountRepository,
        world.repos.installmentPurchaseRepository,
        world.repos.personalDebtRepository,
        () => now,
    );
    const summary = (accountId: string) => useCase.execute({ accountId, context: ctx(OWNER_ID) });
    const card = await world.account(OWNER_ID);
    assert.deepEqual(
        [(await summary(card.id)).nextCutOffDate, (await summary(card.id)).daysUntilCutOff],
        ["2026-12-15", 5],
    );
    const cash = await world.account(OWNER_ID, AccountType.CASH);
    const noCutOff = await summary(cash.id);
    assert.deepEqual([noCutOff.cutOffDay, noCutOff.nextCutOffDate, noCutOff.daysUntilCutOff], [null, null, null]);
});

void test("R11: el dia de corte de hoy da 0 dias y pasado el corte salta al mes siguiente", async () => {
    const world = await installmentWorld();
    const card = await world.account(OWNER_ID);
    const at = (iso: string) =>
        new GetAccountSummary(
            world.repos.accountRepository,
            world.repos.installmentPurchaseRepository,
            world.repos.personalDebtRepository,
            () => new Date(iso),
        );
    const onCutOff = await at("2026-12-15T18:00:00Z").execute({ accountId: card.id, context: ctx(OWNER_ID) });
    assert.deepEqual([onCutOff.nextCutOffDate, onCutOff.daysUntilCutOff], ["2026-12-15", 0]);
    const after = await at("2026-12-16T18:00:00Z").execute({ accountId: card.id, context: ctx(OWNER_ID) });
    assert.deepEqual([after.nextCutOffDate, after.daysUntilCutOff], ["2027-01-15", 30]);
});

void test("R8/R9: el resumen calcula plazo y fecha limite con reloj inyectado y devuelve null sin dias o sin corte", async () => {
    const world = await installmentWorld();
    const card = await world.account(OWNER_ID);
    const withDays = card.update({ name: card.name, paymentDueDays: 20 });
    await world.repos.accountRepository.save(withDays);
    const at = (iso: string) =>
        new GetAccountSummary(
            world.repos.accountRepository,
            world.repos.installmentPurchaseRepository,
            world.repos.personalDebtRepository,
            () => new Date(iso),
        );
    const read = async (iso: string) => {
        const result = await at(iso).execute({ accountId: card.id, context: ctx(OWNER_ID) });
        return [
            result.paymentDueDays,
            result.nextPaymentDueDate,
            result.currentPaymentDueDate,
            result.daysUntilPaymentDue,
        ];
    };
    assert.deepEqual(await read("2026-12-10T18:00:00Z"), [20, "2027-01-04", null, null]);
    assert.deepEqual(await read("2026-12-16T18:00:00Z"), [20, "2027-02-04", "2027-01-04", 19]);
    assert.deepEqual(await read("2027-01-04T18:00:00Z"), [20, "2027-02-04", "2027-01-04", 0]);
    assert.deepEqual(await read("2027-01-05T18:00:00Z"), [20, "2027-02-04", null, null]);
    const cash = await world.account(OWNER_ID, AccountType.CASH);
    const bare = await at("2026-12-16T18:00:00Z").execute({ accountId: cash.id, context: ctx(OWNER_ID) });
    assert.deepEqual(
        [bare.paymentDueDays, bare.nextPaymentDueDate, bare.currentPaymentDueDate, bare.daysUntilPaymentDue],
        [null, null, null, null],
    );
});

void test("R13: una compra sin cargar suma su mensualidad al proximo corte y el saldo a favor no se netea en la deuda total", async () => {
    const { world, summary } = await summaryWorld();
    const card = await world.account(OWNER_ID);
    const purchase = await world.seedPurchase(card.id, { totalInstallments: 6, monthlyPaymentInCents: 1_000 });
    assert.equal((await summary(card.id)).nextInstallmentsTotalInCents, 1_000);

    await world.pay(ctx(OWNER_ID), purchase.id);
    await world.cancel(ctx(OWNER_ID), purchase.id);
    const stored = await world.repos.accountRepository.findById(card.id);
    assert.ok(stored);
    stored.refund(Money.fromCents(4_000));
    await world.repos.accountRepository.save(stored);
    const favor = await summary(card.id);
    assert.deepEqual(
        [favor.balanceInCents, favor.balanceInFavorInCents, favor.installmentDebtInCents, favor.totalDebtInCents],
        [-4_000, 4_000, 0, 0],
    );
    assert.equal(favor.availableCreditInCents, favor.creditLimitInCents);
});
