import { test } from "node:test";
import assert from "node:assert/strict";
import { aggregateOf } from "../src/domain/domain-event-types.js";
import { Investment } from "../src/domain/entities/investment.js";
import { InvestmentContributionRecord } from "../src/domain/entities/investment-contribution-record.js";
import { InvestmentReturnRecord } from "../src/domain/entities/investment-return-record.js";
import { InvestmentStatus } from "../src/domain/enums.js";
import { DomainValidationError, InvestmentNotActiveError } from "../src/domain/errors.js";

const GROUP = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const ADMIN = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const NOW = new Date("2026-12-02T10:00:00.000Z");
const LATER = new Date("2026-12-03T10:00:00.000Z");

function newInvestment(overrides: { name?: string; expectedReturn?: number | null } = {}): Investment {
    return Investment.create({
        id: "dddddddd-dddd-4ddd-8ddd-dddddddddddd",
        groupId: GROUP,
        name: overrides.name ?? "Fondo",
        expectedReturn: overrides.expectedReturn,
        createdBy: ADMIN,
        now: NOW,
    });
}

void test("R1: create deja la inversion ACTIVE con totales en cero y createdBy", () => {
    const investment = newInvestment({ name: "  Fondo  ", expectedReturn: 12.34 });
    assert.equal(investment.name, "Fondo");
    assert.equal(investment.currentStatus, InvestmentStatus.ACTIVE);
    assert.equal(investment.investedAmount.amountInCents, 0);
    assert.equal(investment.totalReturn, 0);
    assert.equal(investment.expectedReturn, 12.34);
    assert.equal(investment.createdBy, ADMIN);
    assert.equal(investment.date.getTime(), NOW.getTime());
    assert.equal(newInvestment().expectedReturn, null);
});

void test("R3: nombre vacio o de mas de 120 caracteres se rechaza", () => {
    assert.throws(() => newInvestment({ name: "   " }), DomainValidationError);
    assert.throws(() => newInvestment({ name: "x".repeat(121) }), DomainValidationError);
    assert.equal(newInvestment({ name: "x".repeat(120) }).name.length, 120);
});

void test("R3: expectedReturn fuera de rango o con 3 decimales se rechaza; 0, 1000 y 1.1 valen", () => {
    for (const bad of [-0.01, 1000.01, 1.005, Number.NaN, Number.POSITIVE_INFINITY]) {
        assert.throws(() => newInvestment({ expectedReturn: bad }), DomainValidationError, String(bad));
    }
    for (const good of [0, 1000, 1.1, 0.07]) {
        assert.equal(newInvestment({ expectedReturn: good }).expectedReturn, good);
    }
});

void test("R5: registerContribution suma al invertido y actualiza updatedAt", () => {
    const investment = newInvestment();
    investment.registerContribution(ADMIN, 1500, LATER);
    assert.equal(investment.updatedAt.getTime(), LATER.getTime());
    investment.registerContribution(ADMIN, 500);
    assert.equal(investment.investedAmount.amountInCents, 2000);
});

void test("R5: aporte <= 0, decimal o inseguro se rechaza sin cambiar el total", () => {
    const investment = newInvestment();
    for (const bad of [0, -1, 1.5, Number.MAX_SAFE_INTEGER + 2]) {
        assert.throws(
            () => {
                investment.registerContribution(ADMIN, bad);
            },
            DomainValidationError,
            String(bad),
        );
    }
    assert.equal(investment.investedAmount.amountInCents, 0);
});

void test("R6, R10: aportes y rendimientos sobre LIQUIDATED lanzan InvestmentNotActiveError", () => {
    const investment = newInvestment();
    investment.liquidate();
    assert.throws(() => {
        investment.registerContribution(ADMIN, 100);
    }, InvestmentNotActiveError);
    assert.throws(() => {
        investment.registerReturn(100);
    }, InvestmentNotActiveError);
    assert.equal(investment.investedAmount.amountInCents, 0);
    assert.equal(investment.totalReturn, 0);
});

void test("R9: registerReturn acumula ganancias y perdidas con signo", () => {
    const investment = newInvestment();
    investment.registerReturn(1000, LATER);
    assert.equal(investment.updatedAt.getTime(), LATER.getTime());
    investment.registerReturn(-2500);
    assert.equal(investment.totalReturn, -1500);
});

void test("R9: rendimiento 0, decimal o acumulado inseguro se rechaza", () => {
    const investment = newInvestment();
    assert.throws(() => {
        investment.registerReturn(0);
    }, DomainValidationError);
    assert.throws(() => {
        investment.registerReturn(0.5);
    }, DomainValidationError);
    investment.registerReturn(Number.MAX_SAFE_INTEGER);
    assert.throws(() => {
        investment.registerReturn(1);
    }, DomainValidationError);
    assert.equal(investment.totalReturn, Number.MAX_SAFE_INTEGER);
});

void test("R13: restore reconstruye una inversion coherente y rechaza la incoherente", () => {
    const props = newInvestment().toProps();
    const restored = Investment.restore({ ...props, investedInCents: 700, totalReturnInCents: -50 });
    assert.equal(restored.investedAmount.amountInCents, 700);
    assert.equal(restored.totalReturn, -50);
    assert.throws(() => Investment.restore({ ...props, investedInCents: -1 }), DomainValidationError);
    assert.throws(() => Investment.restore({ ...props, name: "" }), DomainValidationError);
    assert.throws(() => Investment.restore({ ...props, expectedReturn: 1001 }), DomainValidationError);
    assert.throws(
        () => Investment.restore({ ...props, status: "OTHER" as unknown as InvestmentStatus }),
        DomainValidationError,
    );
});

void test("R5, R9: los registros de aporte y rendimiento validan el monto", () => {
    const base = {
        id: "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee",
        investmentId: "dddddddd-dddd-4ddd-8ddd-dddddddddddd",
        groupId: GROUP,
    };
    assert.throws(
        () => InvestmentContributionRecord.create({ ...base, userId: ADMIN, amountInCents: 0 }),
        DomainValidationError,
    );
    assert.equal(
        InvestmentContributionRecord.create({ ...base, userId: ADMIN, amountInCents: 5 }).amount.amountInCents,
        5,
    );
    assert.throws(
        () => InvestmentReturnRecord.create({ ...base, amountInCents: 0, description: null, registeredBy: ADMIN }),
        DomainValidationError,
    );
    assert.equal(
        InvestmentReturnRecord.create({ ...base, amountInCents: -5, description: null, registeredBy: ADMIN })
            .amountInCents,
        -5,
    );
});

void test("R14: investment.* pertenece al agregado investment", () => {
    assert.equal(aggregateOf("investment.created"), "investment");
    assert.equal(aggregateOf("investment.contribution_registered"), "investment");
    assert.equal(aggregateOf("investment.return_registered"), "investment");
});

void test("R21: registerContribution conserva su firma heredada (usuario, monto)", () => {
    const investment = newInvestment();
    investment.registerContribution(ADMIN, 100);
    assert.equal(investment.investedAmount.amountInCents, 100);
});
