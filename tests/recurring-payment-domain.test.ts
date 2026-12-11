import { test } from "node:test";
import assert from "node:assert/strict";
import { RecurringPayment, type RecurringPaymentFields } from "../src/domain/entities/recurring-payment.js";
import { MovementCategory, RecurringFrequency } from "../src/domain/enums.js";
import { DomainValidationError } from "../src/domain/errors.js";

const OWNER = "11111111-1111-4111-8111-111111111111";
const ID = "22222222-2222-4222-8222-222222222222";
const ACCOUNT = "33333333-3333-4333-8333-333333333333";
const T0 = new Date("2026-12-01T10:00:00.000Z");
const T1 = new Date("2026-12-02T10:00:00.000Z");

const fields = (extra: Partial<RecurringPaymentFields> = {}): RecurringPaymentFields => ({
    name: "Internet",
    amountInCents: 59900,
    frequency: RecurringFrequency.MONTHLY,
    payDay: 12,
    payMonth: null,
    startDate: { year: 2026, month: 12, day: 1 },
    accountId: ACCOUNT,
    category: MovementCategory.UTILITIES,
    processingDays: 0,
    ...extra,
});
const make = (extra: Partial<RecurringPaymentFields> = {}): RecurringPayment =>
    RecurringPayment.create({ id: ID, userId: OWNER, now: T0, ...fields(extra) });

void test("R1: create recorta el nombre, guarda centavos y fija ambas marcas de tiempo", () => {
    const payment = make({ name: "  Internet  " });
    assert.equal(payment.name, "Internet");
    assert.equal(payment.amount.amountInCents, 59900);
    assert.equal(payment.createdAt, T0);
    assert.equal(payment.updatedAt, T0);
});

void test("R1: el nombre acepta 1..200 caracteres", () => {
    assert.throws(() => make({ name: "   " }), DomainValidationError);
    assert.throws(() => make({ name: "a".repeat(201) }), DomainValidationError);
    assert.equal(make({ name: "a".repeat(200) }).name.length, 200);
});

void test("R1: el monto debe ser entero positivo", () => {
    assert.throws(() => make({ amountInCents: 0 }), DomainValidationError);
    assert.throws(() => make({ amountInCents: 10.5 }), DomainValidationError);
    assert.throws(() => make({ amountInCents: Number.MAX_SAFE_INTEGER + 1 }), DomainValidationError);
    assert.equal(make({ amountInCents: Number.MAX_SAFE_INTEGER }).amount.amountInCents, Number.MAX_SAFE_INTEGER);
});

void test("R1: el dia semanal va de 1 a 7 y el mensual de 1 a 31", () => {
    assert.throws(() => make({ frequency: RecurringFrequency.WEEKLY, payDay: 8 }), DomainValidationError);
    assert.throws(() => make({ frequency: RecurringFrequency.WEEKLY, payDay: 0 }), DomainValidationError);
    assert.equal(make({ frequency: RecurringFrequency.WEEKLY, payDay: 7 }).payDay, 7);
    assert.throws(() => make({ payDay: 32 }), DomainValidationError);
    assert.throws(() => make({ payDay: 0 }), DomainValidationError);
    assert.equal(make({ payDay: 31 }).payDay, 31);
});

void test("R1: payMonth es obligatorio y exclusivo de YEARLY, con un dia valido para el mes", () => {
    const yearly = { frequency: RecurringFrequency.YEARLY, payDay: 15 };
    assert.throws(() => make({ ...yearly, payMonth: null }), DomainValidationError);
    assert.throws(() => make({ ...yearly, payMonth: 13 }), DomainValidationError);
    assert.throws(() => make({ frequency: RecurringFrequency.YEARLY, payDay: 31, payMonth: 4 }), DomainValidationError);
    assert.equal(make({ frequency: RecurringFrequency.YEARLY, payDay: 29, payMonth: 2 }).payMonth, 2);
    assert.throws(() => make({ payMonth: 3 }), DomainValidationError);
    assert.throws(() => make({ frequency: RecurringFrequency.WEEKLY, payDay: 1, payMonth: 3 }), DomainValidationError);
});

void test("R1: processingDays admite 0..10 y la categoria debe ser del catalogo", () => {
    assert.throws(() => make({ processingDays: 11 }), DomainValidationError);
    assert.throws(() => make({ processingDays: -1 }), DomainValidationError);
    assert.throws(() => make({ processingDays: 1.5 }), DomainValidationError);
    assert.equal(make({ processingDays: 10 }).processingDays, 10);
    assert.throws(() => make({ category: "FOO" as never }), DomainValidationError);
    assert.equal(make({ category: null }).category, null);
});

void test("R1: startDate invalida se rechaza", () => {
    assert.throws(() => make({ startDate: { year: 2026, month: 2, day: 30 } }), DomainValidationError);
});

void test("R3: update reemplaza los campos, conserva id, dueno y alta, y mueve updatedAt", () => {
    const edited = make().update(fields({ name: "Fibra", amountInCents: 70000, payDay: 20 }), T1);
    assert.equal(edited.id, ID);
    assert.equal(edited.userId, OWNER);
    assert.equal(edited.createdAt, T0);
    assert.equal(edited.updatedAt, T1);
    assert.equal(edited.name, "Fibra");
    assert.equal(edited.amount.amountInCents, 70000);
    assert.throws(() => edited.update(fields({ payDay: 40 }), T1), DomainValidationError);
});

void test("R3: restore rechaza una actualizacion anterior al alta y schedule expone el calendario", () => {
    const payment = make();
    assert.throws(
        () => RecurringPayment.restore({ ...payment.toProps(), updatedAt: new Date(T0.getTime() - 1) }),
        DomainValidationError,
    );
    assert.deepEqual(payment.schedule, {
        frequency: RecurringFrequency.MONTHLY,
        payDay: 12,
        payMonth: null,
        startDate: { year: 2026, month: 12, day: 1 },
    });
});
