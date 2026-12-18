import { test } from "node:test";
import assert from "node:assert/strict";
import { parseCivilIso, type CivilDate } from "../src/domain/civil-date.js";
import { Movement } from "../src/domain/entities/movement.js";
import { MovementType } from "../src/domain/enums.js";
import { DomainValidationError } from "../src/domain/errors.js";
import { assertPostedDateRange, defaultPostedDate } from "../src/application/posting-info.js";
import { DEFAULT_TIME_ZONE } from "../src/domain/time-zone-catalog.js";

const d = (iso: string): CivilDate => {
    const parsed = parseCivilIso(iso);
    if (!parsed) throw new Error(`bad date ${iso}`);
    return parsed;
};
const ID = "11111111-1111-4111-8111-111111111111";
const ACCOUNT = "22222222-2222-4222-8222-222222222222";
const OTHER = "33333333-3333-4333-8333-333333333333";
const PAYMENT = "44444444-4444-4444-8444-444444444444";
const PAID = new Date("2026-12-12T18:00:00.000Z");

const make = (extra: Partial<Parameters<typeof Movement.create>[0]> = {}): Movement =>
    Movement.create({
        id: ID,
        accountId: ACCOUNT,
        type: MovementType.EXPENSE,
        amountInCents: 1000,
        description: "x",
        date: PAID,
        ...extra,
    });

void test("R8: el rango acepta igual, +1 y +30 dias y rechaza +31 y -1", () => {
    assert.doesNotThrow(() => {
        assertPostedDateRange(PAID, d("2026-12-12"), DEFAULT_TIME_ZONE);
    });
    assert.doesNotThrow(() => {
        assertPostedDateRange(PAID, d("2026-12-13"), DEFAULT_TIME_ZONE);
    });
    assert.doesNotThrow(() => {
        assertPostedDateRange(PAID, d("2027-01-11"), DEFAULT_TIME_ZONE);
    });
    assert.throws(() => {
        assertPostedDateRange(PAID, d("2027-01-12"), DEFAULT_TIME_ZONE);
    }, DomainValidationError);
    assert.throws(() => {
        assertPostedDateRange(PAID, d("2026-12-11"), DEFAULT_TIME_ZONE);
    }, DomainValidationError);
});

void test("R8: null o ausente no se valida", () => {
    assert.doesNotThrow(() => {
        assertPostedDateRange(PAID, null, DEFAULT_TIME_ZONE);
    });
    assert.doesNotThrow(() => {
        assertPostedDateRange(PAID, undefined, DEFAULT_TIME_ZONE);
    });
});

void test("R8: el dia de pago cerca de medianoche usa la zona de negocio", () => {
    const lateEvening = new Date("2026-12-13T05:30:00.000Z");
    assert.doesNotThrow(() => {
        assertPostedDateRange(lateEvening, d("2026-12-12"), DEFAULT_TIME_ZONE);
    });
    assert.throws(() => {
        assertPostedDateRange(lateEvening, d("2026-12-11"), DEFAULT_TIME_ZONE);
    }, DomainValidationError);
    assert.deepEqual(defaultPostedDate(lateEvening, 3, DEFAULT_TIME_ZONE), d("2026-12-15"));
});

void test("R8: sin demora el asiento por defecto es nulo", () => {
    assert.equal(defaultPostedDate(PAID, 0, DEFAULT_TIME_ZONE), null);
    assert.deepEqual(defaultPostedDate(PAID, 4, DEFAULT_TIME_ZONE), d("2026-12-16"));
});

void test("R10: una transferencia no admite postedDate; ingreso y egreso si", () => {
    assert.throws(
        () => make({ type: MovementType.TRANSFER, destinationAccountId: OTHER, postedDate: d("2026-12-13") }),
        DomainValidationError,
    );
    assert.deepEqual(make({ postedDate: d("2026-12-13") }).postedDate, d("2026-12-13"));
    assert.deepEqual(make({ type: MovementType.INCOME, postedDate: d("2026-12-13") }).postedDate, d("2026-12-13"));
});

void test("R11: el vinculo exige ambos campos y solo vale en egresos", () => {
    assert.throws(() => make({ recurringPaymentId: PAYMENT }), DomainValidationError);
    assert.throws(() => make({ occurrenceDate: d("2026-12-12") }), DomainValidationError);
    assert.throws(
        () => make({ type: MovementType.INCOME, recurringPaymentId: PAYMENT, occurrenceDate: d("2026-12-12") }),
        DomainValidationError,
    );
    const linked = make({ recurringPaymentId: PAYMENT, occurrenceDate: d("2026-12-12") });
    assert.equal(linked.recurringPaymentId, PAYMENT);
    assert.deepEqual(linked.occurrenceDate, d("2026-12-12"));
});

void test("R22: sin los campos nuevos create y restore los dejan en null", () => {
    const movement = make();
    assert.equal(movement.postedDate, null);
    assert.equal(movement.recurringPaymentId, null);
    assert.equal(movement.occurrenceDate, null);
    const restored = Movement.restore({
        id: ID,
        accountId: ACCOUNT,
        destinationAccountId: null,
        type: MovementType.EXPENSE,
        amount: movement.amount,
        category: null,
        description: "x",
        date: PAID,
        createdAt: PAID,
        installmentPurchaseId: null,
    });
    assert.equal(restored.postedDate, null);
    assert.equal(restored.recurringPaymentId, null);
});
