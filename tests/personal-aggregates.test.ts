import { test } from "node:test";
import assert from "node:assert/strict";
import { DomainAggregate } from "../src/domain/domain-event-types.js";
import { AGGREGATE_SCOPE, PERSONAL_AGGREGATES, isPersonalAggregate } from "../src/domain/personal-aggregates.js";

void test("R3: cada DomainAggregate esta clasificado como personal o compartido", () => {
    assert.deepEqual(Object.keys(AGGREGATE_SCOPE).sort(), Object.values(DomainAggregate).sort());
    for (const scope of Object.values<string>(AGGREGATE_SCOPE)) assert.match(scope, /^(personal|shared)$/);
});

void test("R3: exactamente account, contact, movement, installment_purchase, personal_debt, household_debt y recurring_payment y user_preferences son personales", () => {
    assert.deepEqual([...PERSONAL_AGGREGATES].sort(), [
        "account",
        "contact",
        "household_debt",
        "installment_purchase",
        "movement",
        "personal_debt",
        "recurring_payment",
        "user_preferences",
    ]);
    for (const aggregate of Object.values(DomainAggregate)) {
        assert.equal(isPersonalAggregate(aggregate), PERSONAL_AGGREGATES.includes(aggregate));
    }
});

void test("R3: user, expense, participation, settlement, loan, investment y shopping_list son compartidos", () => {
    for (const aggregate of ["user", "expense", "participation", "settlement", "loan", "investment", "shopping_list"]) {
        assert.equal(isPersonalAggregate(aggregate), false, aggregate);
    }
});

void test("R3: una cadena fuera de DomainAggregate no es personal", () => {
    assert.equal(isPersonalAggregate("desconocido"), false);
});
