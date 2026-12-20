import { randomUUID } from "node:crypto";
import { test } from "node:test";
import assert from "node:assert/strict";
import { ListCardCutoffs } from "../src/application/use-cases/list-card-cutoffs.js";
import { Account } from "../src/domain/entities/account.js";
import { InstallmentPurchase } from "../src/domain/entities/installment-purchase.js";
import { AccountType, MovementType, UserRole } from "../src/domain/enums.js";
import { Money } from "../src/domain/value-objects/money.js";
import { createMemoryRepositories } from "../src/infrastructure/memory/index.js";
import { ctx } from "./support/installment-world.js";

const ME = randomUUID();
const OTHER = randomUUID();
// 10 de abril de 2026, mediodia en Ciudad de Mexico.
const NOW = new Date("2026-04-10T18:00:00Z");

function setup() {
    const { accountRepository, installmentPurchaseRepository, movementRepository } = createMemoryRepositories({
        seedCatalog: false,
    });
    const make = async (
        userId: string,
        name: string,
        type: AccountType,
        cutOffDay: number | null,
        spent = 0,
        paymentDueDays?: number,
    ): Promise<Account> => {
        const account = Account.create({
            id: randomUUID(),
            userId,
            name,
            type,
            creditLimitInCents: type === AccountType.CREDIT ? 100_000 : undefined,
            cutOffDay,
            paymentDueDays,
        });
        if (spent > 0) account.applyMovement(MovementType.EXPENSE, Money.fromCents(spent));
        await accountRepository.save(account);
        return account;
    };
    return {
        accountRepository,
        installmentPurchaseRepository,
        movementRepository,
        make,
        useCase: new ListCardCutoffs(accountRepository, installmentPurchaseRepository, movementRepository, () => NOW),
    };
}

void test("R3: tarjeta con dia 31 en abril corta el 30 y la fila trae saldo y limite", async () => {
    const { make, useCase } = setup();
    const card = await make(ME, "Visa", AccountType.CREDIT, 31, 25_000);
    const rows = await useCase.execute({ context: ctx(ME) });
    assert.deepEqual(rows, [
        {
            accountId: card.id,
            name: "Visa",
            type: "CREDIT",
            cutOffDay: 31,
            nextCutOffDate: "2026-04-30",
            daysUntilCutOff: 20,
            balanceInCents: 25_000,
            creditLimitInCents: 100_000,
            availableCreditInCents: 75_000,
            installmentsDueAtCutOffInCents: 0,
            paymentDueDays: null,
            nextPaymentDueDate: null,
            currentPaymentDueDate: null,
            daysUntilPaymentDue: null,
            statementCutOffDate: "2026-03-31",
            statementDueDate: null,
            daysUntilStatementDue: null,
            statementBalanceInCents: 25_000,
            statementPaidInCents: 0,
            payableInCents: 25_000,
            unbilledInCents: 0,
        },
    ]);
});

void test("R7: tarjeta con dias para pagar trae proxima fecha limite y ventana vigente con el reloj inyectado", async () => {
    const { make, accountRepository, installmentPurchaseRepository, movementRepository } = setup();
    const card = await make(ME, "Visa", AccountType.CREDIT, 5, 0, 20);
    const at = (iso: string) =>
        new ListCardCutoffs(accountRepository, installmentPurchaseRepository, movementRepository, () => new Date(iso));
    const payment = async (iso: string) => {
        const [row] = await at(iso).execute({ context: ctx(ME) });
        return [row.paymentDueDays, row.nextPaymentDueDate, row.currentPaymentDueDate, row.daysUntilPaymentDue];
    };
    assert.equal(card.paymentDueDays, 20);
    assert.deepEqual(await payment("2026-04-10T18:00:00Z"), [20, "2026-05-25", "2026-04-25", 15]);
    assert.deepEqual(await payment("2026-04-25T18:00:00Z"), [20, "2026-05-25", "2026-04-25", 0]);
    assert.deepEqual(await payment("2026-04-26T18:00:00Z"), [20, "2026-05-25", null, null]);
    assert.deepEqual(await payment("2026-05-05T18:00:00Z"), [20, "2026-05-25", null, null]);
});

void test("R9: debito con corte y tarjeta sin dias devuelven los cuatro campos en null", async () => {
    const { make, useCase } = setup();
    await make(ME, "Nomina", AccountType.DEBIT, 5);
    await make(ME, "Tarjeta", AccountType.CREDIT, 5);
    for (const row of await useCase.execute({ context: ctx(ME) })) {
        assert.deepEqual(
            [row.paymentDueDays, row.nextPaymentDueDate, row.currentPaymentDueDate, row.daysUntilPaymentDue],
            [null, null, null, null],
        );
    }
});

void test("R7: el filtro dias sigue usando daysUntilCutOff aunque la ventana este abierta", async () => {
    const { make, useCase } = setup();
    await make(ME, "Visa", AccountType.CREDIT, 5, 0, 20);
    assert.deepEqual(await useCase.execute({ context: ctx(ME), withinDays: 3 }), []);
    assert.equal((await useCase.execute({ context: ctx(ME), withinDays: 30 })).length, 1);
});

void test("R3: una cuenta de debito con corte aparece y las cuentas sin corte no", async () => {
    const { make, useCase } = setup();
    const debit = await make(ME, "Nomina", AccountType.DEBIT, 5);
    await make(ME, "Efectivo", AccountType.CASH, null);
    await make(ME, "Tarjeta sin corte", AccountType.CREDIT, null);
    const rows = await useCase.execute({ context: ctx(ME) });
    assert.deepEqual(
        rows.map((row) => [row.accountId, row.nextCutOffDate, row.creditLimitInCents]),
        [[debit.id, "2026-05-05", null]],
    );
});

void test("R3: orden por fecha, luego nombre y luego id", async () => {
    const { make, useCase } = setup();
    const later = await make(ME, "A", AccountType.CREDIT, 20);
    const sameB = await make(ME, "B", AccountType.CREDIT, 12);
    const sameA = await make(ME, "A", AccountType.CREDIT, 12);
    const twin = await make(ME, "A", AccountType.CREDIT, 12);
    const rows = await useCase.execute({ context: ctx(ME) });
    const twins = [sameA.id, twin.id].sort();
    assert.deepEqual(
        rows.map((row) => row.accountId),
        [...twins, sameB.id, later.id],
    );
});

void test("R4: withinDays acepta el borde y descarta lo posterior", async () => {
    const { make, useCase } = setup();
    const today = await make(ME, "Hoy", AccountType.CREDIT, 10);
    const week = await make(ME, "Semana", AccountType.CREDIT, 17);
    await make(ME, "Despues", AccountType.CREDIT, 18);
    const ids = async (withinDays?: number) =>
        (await useCase.execute({ context: ctx(ME), withinDays })).map((row) => row.accountId);
    assert.deepEqual(await ids(0), [today.id]);
    assert.deepEqual(await ids(6), [today.id]);
    assert.deepEqual(await ids(7), [today.id, week.id]);
    assert.equal((await ids()).length, 3);
});

void test("R12: nunca devuelve cuentas ajenas, tampoco al administrador global ni al lector", async () => {
    const { make, useCase } = setup();
    const mine = await make(ME, "Mia", AccountType.CREDIT, 15);
    await make(OTHER, "Ajena", AccountType.CREDIT, 15);
    for (const role of [UserRole.MEMBER, UserRole.READER, UserRole.HOUSEHOLD_ADMIN]) {
        const rows = await useCase.execute({ context: ctx(ME, role) });
        assert.deepEqual(
            rows.map((row) => row.accountId),
            [mine.id],
            role,
        );
    }
    const admin = await useCase.execute({ context: ctx(randomUUID(), UserRole.HOUSEHOLD_ADMIN) });
    assert.deepEqual(admin, []);
});

void test("R10: installmentsDueAtCutOffInCents suma el monto del siguiente cargo, con la ultima parcial por lo que falta", async () => {
    const { make, useCase, installmentPurchaseRepository } = setup();
    const card = await make(ME, "Visa", AccountType.CREDIT, 15);
    const restore = (overrides: Partial<Parameters<typeof InstallmentPurchase.restore>[0]>): InstallmentPurchase =>
        InstallmentPurchase.restore({
            id: randomUUID(),
            accountId: card.id,
            description: "TV",
            totalAmount: Money.fromCents(3_000),
            totalInstallments: 10,
            paidInstallments: 0,
            advancedInstallments: 0,
            partialPaidInCents: 0,
            monthlyPayment: Money.fromCents(300),
            active: true,
            chargeDay: 15,
            nextChargeDate: { year: 2026, month: 4, day: 15 },
            startDate: new Date(),
            createdAt: new Date(),
            ...overrides,
        });
    await installmentPurchaseRepository.save(restore({ advancedInstallments: 8, partialPaidInCents: 200 }));
    await installmentPurchaseRepository.save(restore({ paidInstallments: 9, partialPaidInCents: 200 }));
    const [row] = await useCase.execute({ context: ctx(ME) });
    assert.equal(row.installmentsDueAtCutOffInCents, 300 + 100);
});
