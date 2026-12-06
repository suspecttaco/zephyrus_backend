import { test } from "node:test";
import assert from "node:assert/strict";
import { aggregateMonthly } from "../src/application/use-cases/reports/monthly-aggregation.js";
import type { MonthlyAccount } from "../src/application/use-cases/reports/monthly-aggregation.js";
import { personShares } from "../src/application/use-cases/reports/person-shares.js";
import { AccountType, MovementCategory, MovementType } from "../src/domain/enums.js";
import { DomainValidationError } from "../src/domain/errors.js";
import type { MonthlyMovementFact } from "../src/domain/repositories/report-data-repository.js";

const DEBIT: MonthlyAccount = { id: "a1", name: "Nomina", type: AccountType.DEBIT };
const CASH: MonthlyAccount = { id: "a2", name: "Efectivo", type: AccountType.CASH };
const CARD: MonthlyAccount = { id: "a3", name: "Visa", type: AccountType.CREDIT };
const CARD_B: MonthlyAccount = { id: "a4", name: "Amex", type: AccountType.CREDIT };
const IDLE: MonthlyAccount = { id: "a5", name: "Ahorro", type: AccountType.DEBIT };
const ACCOUNTS = [DEBIT, CASH, CARD, CARD_B, IDLE];

let seq = 0;
function fact(
    type: MovementType,
    accountId: string,
    amountInCents: number,
    extra: Partial<MonthlyMovementFact> = {},
): MonthlyMovementFact {
    seq += 1;
    return {
        id: `m${String(seq)}`,
        accountId,
        destinationAccountId: null,
        type,
        category: null,
        amountInCents,
        ...extra,
    };
}

void test("R3: ingresos y gastos suman solo INCOME y EXPENSE; transferencias, abonos y entre propias no suman", () => {
    const result = aggregateMonthly({
        accounts: ACCOUNTS,
        facts: [
            fact(MovementType.INCOME, DEBIT.id, 100_000),
            fact(MovementType.EXPENSE, DEBIT.id, 3_000, { category: MovementCategory.GROCERIES }),
            fact(MovementType.TRANSFER, DEBIT.id, 40_000, { destinationAccountId: CASH.id }),
            fact(MovementType.TRANSFER, DEBIT.id, 5_000, { destinationAccountId: CARD.id }),
            fact(MovementType.EXPENSE, CARD.id, 800, { category: MovementCategory.GROCERIES }),
        ],
    });
    assert.equal(result.totalIncomeInCents, 100_000);
    assert.equal(result.totalExpensesInCents, 3_800);
});

void test("R4: byCategory ordena por total descendente, desempata por nombre y manda lo sin categoria a OTHER", () => {
    const result = aggregateMonthly({
        accounts: ACCOUNTS,
        facts: [
            fact(MovementType.EXPENSE, DEBIT.id, 500, { category: MovementCategory.TRANSPORT }),
            fact(MovementType.EXPENSE, CASH.id, 500, { category: MovementCategory.RENT }),
            fact(MovementType.EXPENSE, DEBIT.id, 900),
            fact(MovementType.EXPENSE, DEBIT.id, 100, { category: MovementCategory.RENT }),
            fact(MovementType.INCOME, DEBIT.id, 7_000, { category: MovementCategory.RENT }),
        ],
    });
    assert.deepEqual(result.byCategory, [
        { category: "OTHER", totalInCents: 900 },
        { category: MovementCategory.RENT, totalInCents: 600 },
        { category: MovementCategory.TRANSPORT, totalInCents: 500 },
    ]);
    assert.equal(
        result.byCategory.reduce((sum, row) => sum + row.totalInCents, 0),
        result.totalExpensesInCents,
    );
});

void test("R5: byAccount lista solo cuentas con actividad, ordenadas por nombre, y suma igual a los totales", () => {
    const result = aggregateMonthly({
        accounts: ACCOUNTS,
        facts: [
            fact(MovementType.INCOME, DEBIT.id, 10_000),
            fact(MovementType.EXPENSE, DEBIT.id, 1_000),
            fact(MovementType.EXPENSE, CARD.id, 2_000),
            fact(MovementType.EXPENSE, CASH.id, 300),
            fact(MovementType.TRANSFER, IDLE.id, 50, { destinationAccountId: DEBIT.id }),
        ],
    });
    assert.deepEqual(result.byAccount, [
        {
            accountId: CASH.id,
            name: "Efectivo",
            type: AccountType.CASH,
            incomeInCents: 0,
            expensesInCents: 300,
            reimbursementsInCents: 0,
            cashLoansInCents: 0,
            loanRepaymentsInCents: 0,
        },
        {
            accountId: DEBIT.id,
            name: "Nomina",
            type: AccountType.DEBIT,
            incomeInCents: 10_000,
            expensesInCents: 1_000,
            reimbursementsInCents: 0,
            cashLoansInCents: 0,
            loanRepaymentsInCents: 0,
        },
        {
            accountId: CARD.id,
            name: "Visa",
            type: AccountType.CREDIT,
            incomeInCents: 0,
            expensesInCents: 2_000,
            reimbursementsInCents: 0,
            cashLoansInCents: 0,
            loanRepaymentsInCents: 0,
        },
    ]);
    assert.equal(
        result.byAccount.reduce((sum, row) => sum + row.incomeInCents, 0),
        result.totalIncomeInCents,
    );
    assert.equal(
        result.byAccount.reduce((sum, row) => sum + row.expensesInCents, 0),
        result.totalExpensesInCents,
    );
});

void test("R7: un abono es una transferencia hacia una tarjeta propia; hacia debito o desde una tarjeta no lo es", () => {
    const result = aggregateMonthly({
        accounts: ACCOUNTS,
        facts: [
            fact(MovementType.TRANSFER, DEBIT.id, 5_000, { destinationAccountId: CARD.id }),
            fact(MovementType.TRANSFER, CASH.id, 1_500, { destinationAccountId: CARD.id }),
            fact(MovementType.TRANSFER, DEBIT.id, 700, { destinationAccountId: CARD_B.id }),
            fact(MovementType.TRANSFER, DEBIT.id, 9_000, { destinationAccountId: CASH.id }),
            fact(MovementType.TRANSFER, CARD.id, 400, { destinationAccountId: DEBIT.id }),
            fact(MovementType.TRANSFER, "ajena", 123, { destinationAccountId: "tarjeta-ajena" }),
        ],
    });
    assert.deepEqual(result.cardPayments, [
        { accountId: CARD_B.id, name: "Amex", totalInCents: 700, count: 1 },
        { accountId: CARD.id, name: "Visa", totalInCents: 6_500, count: 2 },
    ]);
    assert.deepEqual(result.byAccount, []);
});

void test("R3/R8: los gastos de tarjeta, incluida la mensualidad a plazos, se acumulan por tarjeta; un INCOME sobre tarjeta es ingreso", () => {
    const result = aggregateMonthly({
        accounts: ACCOUNTS,
        facts: [
            fact(MovementType.EXPENSE, CARD.id, 1_000, { category: MovementCategory.ENTERTAINMENT }),
            fact(MovementType.EXPENSE, CARD.id, 250),
            fact(MovementType.EXPENSE, CARD_B.id, 75),
            fact(MovementType.EXPENSE, DEBIT.id, 10),
            fact(MovementType.INCOME, CARD.id, 60),
        ],
    });
    assert.deepEqual(
        [...result.cardCharges],
        [
            [CARD.id, 1_250],
            [CARD_B.id, 75],
        ],
    );
    assert.equal(result.totalIncomeInCents, 60);
    assert.equal(result.totalExpensesInCents, 1_335);
});

void test("R3: un movimiento de una cuenta no propia no se cuenta aunque llegue en los hechos", () => {
    const result = aggregateMonthly({
        accounts: [DEBIT],
        facts: [fact(MovementType.EXPENSE, "otra", 500), fact(MovementType.INCOME, "otra", 900)],
    });
    assert.equal(result.totalIncomeInCents, 0);
    assert.equal(result.totalExpensesInCents, 0);
    assert.deepEqual(result.byCategory, []);
});

void test("R3: sin hechos todo es cero y vacio", () => {
    const result = aggregateMonthly({ accounts: ACCOUNTS, facts: [] });
    assert.deepEqual(result, {
        totalIncomeInCents: 0,
        totalExpensesInCents: 0,
        reimbursementsInCents: 0,
        cashLoansInCents: 0,
        loanRepaymentsInCents: 0,
        byCategory: [],
        byAccount: [],
        cardPayments: [],
        cardCharges: new Map(),
    });
});

void test("R3: una suma fuera del rango de enteros seguros es un error de dominio", () => {
    assert.throws(
        () =>
            aggregateMonthly({
                accounts: [DEBIT],
                facts: [
                    fact(MovementType.INCOME, DEBIT.id, Number.MAX_SAFE_INTEGER),
                    fact(MovementType.INCOME, DEBIT.id, 2),
                ],
            }),
        DomainValidationError,
    );
});

void test("R6: personShares suma lo pagado completo y la parte no asignada al pagador, ordenado por userId", () => {
    const expenses = [
        { id: "e1", categoryId: "c", paidBy: "u2", amountInCents: 4_000, date: new Date(0) },
        { id: "e2", categoryId: "c", paidBy: "u1", amountInCents: 900, date: new Date(0) },
    ];
    const shares = [
        { expenseId: "e1", userId: "u1", amountInCents: 1_000 },
        { expenseId: "e1", userId: "u3", amountInCents: 500 },
        { expenseId: "fuera", userId: "u9", amountInCents: 77 },
    ];
    assert.deepEqual(personShares(expenses, shares), [
        { userId: "u1", paidInCents: 900, owedInCents: 1_900 },
        { userId: "u2", paidInCents: 4_000, owedInCents: 2_500 },
        { userId: "u3", paidInCents: 0, owedInCents: 500 },
    ]);
});
