import { test } from "node:test";
import assert from "node:assert/strict";
import {
    confirmRecurringPaymentSchema,
    occurrencesQuerySchema,
    recurringPaymentListQuerySchema,
    recurringPaymentSchema,
} from "../src/presentation/schemas/recurring-payment-schemas.js";

const ACCOUNT = "33333333-3333-4333-8333-333333333333";
const base = { name: "Internet", amountInCents: 59900, frequency: "MONTHLY", payDay: 12, accountId: ACCOUNT };
const ok = (input: unknown) => recurringPaymentSchema.safeParse(input).success;

void test("R1: el cuerpo minimo es valido y el nombre se recorta", () => {
    const parsed = recurringPaymentSchema.parse({ ...base, name: "  Internet  " });
    assert.equal(parsed.name, "Internet");
    assert.equal(parsed.startDate, undefined);
});

void test("R1: es estricto: un campo desconocido, incluido el vinculo de movimientos, se rechaza", () => {
    assert.equal(ok({ ...base, recurringPaymentId: ACCOUNT }), false);
    assert.equal(ok({ ...base, extra: 1 }), false);
});

void test("R1: el monto es entero de 1 a MAX_SAFE_INTEGER", () => {
    for (const amountInCents of [0, -1, 1.5, "10", Number.MAX_SAFE_INTEGER + 1]) {
        assert.equal(ok({ ...base, amountInCents }), false, String(amountInCents));
    }
    assert.equal(ok({ ...base, amountInCents: Number.MAX_SAFE_INTEGER }), true);
});

void test("R1: el nombre acepta de 1 a 200 caracteres", () => {
    assert.equal(ok({ ...base, name: " " }), false);
    assert.equal(ok({ ...base, name: "a".repeat(201) }), false);
    assert.equal(ok({ ...base, name: "a".repeat(200) }), true);
});

void test("R1: el dia semanal va de 1 a 7, el mensual y el anual de 1 a 31", () => {
    assert.equal(ok({ ...base, frequency: "WEEKLY", payDay: 7 }), true);
    assert.equal(ok({ ...base, frequency: "WEEKLY", payDay: 8 }), false);
    assert.equal(ok({ ...base, payDay: 31 }), true);
    assert.equal(ok({ ...base, payDay: 32 }), false);
    assert.equal(ok({ ...base, payDay: 0 }), false);
    assert.equal(ok({ ...base, payDay: 1.5 }), false);
});

void test("R1: payMonth es obligatorio y solo para YEARLY, con un dia valido para el mes", () => {
    const yearly = { ...base, frequency: "YEARLY" };
    assert.equal(ok({ ...yearly, payDay: 15 }), false);
    assert.equal(ok({ ...yearly, payDay: 15, payMonth: 3 }), true);
    assert.equal(ok({ ...yearly, payDay: 29, payMonth: 2 }), true);
    assert.equal(ok({ ...yearly, payDay: 30, payMonth: 2 }), false);
    assert.equal(ok({ ...yearly, payDay: 31, payMonth: 4 }), false);
    assert.equal(ok({ ...yearly, payDay: 15, payMonth: 13 }), false);
    assert.equal(ok({ ...base, payMonth: 3 }), false);
    assert.equal(ok({ ...base, payMonth: null }), true);
    assert.equal(ok({ ...base, frequency: "WEEKLY", payDay: 1, payMonth: 3 }), false);
});

void test("R1: startDate es una fecha civil real y processingDays va de 0 a 10", () => {
    assert.equal(ok({ ...base, startDate: "2026-12-01" }), true);
    assert.equal(ok({ ...base, startDate: "2026-02-30" }), false);
    assert.equal(ok({ ...base, startDate: "2026-12-01T00:00:00Z" }), false);
    assert.equal(ok({ ...base, processingDays: 10 }), true);
    assert.equal(ok({ ...base, processingDays: 11 }), false);
    assert.equal(ok({ ...base, processingDays: -1 }), false);
});

void test("R1: category admite el catalogo o null y la cuenta mal formada pasa como cadena para dar 404", () => {
    assert.equal(ok({ ...base, category: "UTILITIES" }), true);
    assert.equal(ok({ ...base, category: null }), true);
    assert.equal(ok({ ...base, category: "FOO" }), false);
    assert.equal(ok({ ...base, accountId: "no-es-uuid" }), true);
    assert.equal(ok({ ...base, accountId: "" }), false);
});

void test("R7: la confirmacion exige occurrenceDate civil y admite el resto opcional", () => {
    const parse = (input: unknown) => confirmRecurringPaymentSchema.safeParse(input);
    assert.equal(parse({ occurrenceDate: "2026-12-12" }).success, true);
    assert.equal(parse({}).success, false);
    assert.equal(parse({ occurrenceDate: "2026-12-12", extra: 1 }).success, false);
    assert.equal(parse({ occurrenceDate: "2026-12-12", paidAt: "2026-12-12" }).success, false);
    assert.equal(parse({ occurrenceDate: "2026-12-12", paidAt: "2026-12-12T10:00:00-06:00" }).success, true);
    assert.equal(parse({ occurrenceDate: "2026-12-12", postedDate: null }).success, true);
    assert.equal(parse({ occurrenceDate: "2026-12-12", postedDate: "2026-12-16", amountInCents: 5 }).success, true);
    assert.equal(parse({ occurrenceDate: "2026-12-12", amountInCents: 0 }).success, false);
    assert.equal(parse({ occurrenceDate: "2026-12-12", description: " " }).success, false);
    assert.equal(parse({ occurrenceDate: "2026-12-12", description: "x".repeat(1001) }).success, false);
});

void test("R2: la consulta del listado es estricta y acota el orden y el limite", () => {
    const parse = (input: unknown) => recurringPaymentListQuerySchema.safeParse(input);
    assert.equal(parse({}).success, true);
    assert.equal(parse({ sortBy: "amountInCents", order: "desc", limit: "100" }).success, true);
    assert.equal(parse({ sortBy: "payDay" }).success, false);
    assert.equal(parse({ limit: "101" }).success, false);
    assert.equal(parse({ frequency: "DAILY" }).success, false);
    assert.equal(parse({ foo: "1" }).success, false);
});

void test("R6: ocurrencias exige from < to y como maximo 366 dias", () => {
    const parse = (input: unknown) => occurrencesQuerySchema.safeParse(input);
    assert.equal(parse({ from: "2026-12-01", to: "2027-01-01" }).success, true);
    assert.equal(parse({ from: "2026-12-01", to: "2026-12-01" }).success, false);
    assert.equal(parse({ from: "2026-12-02", to: "2026-12-01" }).success, false);
    assert.equal(parse({ from: "2026-01-01", to: "2027-01-02" }).success, true);
    assert.equal(parse({ from: "2026-01-01", to: "2027-01-03" }).success, false);
    assert.equal(parse({ from: "2026-12-01" }).success, false);
    assert.equal(parse({ from: "2026-12-01", to: "2027-01-01", foo: "x" }).success, false);
});
