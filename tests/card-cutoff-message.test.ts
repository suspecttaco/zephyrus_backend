import { test } from "node:test";
import assert from "node:assert/strict";
import { cardCutOffMessage } from "../src/domain/notification-message.js";

const base = { accountName: "Visa", cutOffDate: "2026-12-15", daysUntilCutOff: 3, balanceInCents: 125_000 };

void test("R10: sin dias para pagar el texto de N37 queda intacto", () => {
    const expected =
        "Tu tarjeta Visa corta el 15/12/2026 (en 3 días). Saldo usado: $1,250.00. Paga a tiempo para evitar intereses.";
    assert.equal(cardCutOffMessage(base), expected);
    assert.equal(cardCutOffMessage({ ...base, paymentDueDays: null, paymentDueDate: null }), expected);
});

void test("R10: con dias indica el plazo y la fecha limite, cruzando de anio", () => {
    assert.equal(
        cardCutOffMessage({ ...base, paymentDueDays: 20, paymentDueDate: "2027-01-04" }),
        "Tu tarjeta Visa corta el 15/12/2026 (en 3 días). Después del corte tendrás 20 días para pagar, hasta el 04/01/2027. Saldo usado: $1,250.00. Paga a tiempo para evitar intereses.",
    );
});

void test("R10: un solo dia usa el singular", () => {
    assert.match(
        cardCutOffMessage({ ...base, paymentDueDays: 1, paymentDueDate: "2026-12-16" }),
        /tendrás 1 día para pagar, hasta el 16\/12\/2026\./,
    );
});

void test("R10: nombre largo se trunca a 500 caracteres conservando el plazo", () => {
    const message = cardCutOffMessage({
        ...base,
        accountName: "N".repeat(900),
        paymentDueDays: 20,
        paymentDueDate: "2027-01-04",
    });
    assert.equal(message.length, 500);
    assert.ok(message.includes("…"));
    assert.ok(message.includes("tendrás 20 días para pagar, hasta el 04/01/2027."));
});

void test("R14: con mensualidades por cargar las menciona; en cero o ausentes el texto no cambia", () => {
    assert.equal(
        cardCutOffMessage({ ...base, installmentsInCents: 30_000 }),
        "Tu tarjeta Visa corta el 15/12/2026 (en 3 días). Saldo usado: $1,250.00. Mensualidades por cargar en este corte: $300.00. Paga a tiempo para evitar intereses.",
    );
    assert.equal(cardCutOffMessage({ ...base, installmentsInCents: 0 }), cardCutOffMessage(base));
});

void test("R14, R25: con plazo y mensualidades conserva ambos textos y un saldo a favor se muestra como usado cero", () => {
    const message = cardCutOffMessage({
        ...base,
        balanceInCents: -2_000,
        installmentsInCents: 1_500,
        paymentDueDays: 20,
        paymentDueDate: "2027-01-04",
    });
    assert.ok(message.includes("tendrás 20 días para pagar, hasta el 04/01/2027."));
    assert.ok(message.includes("Saldo usado: $0.00."));
    assert.ok(message.includes("Mensualidades por cargar en este corte: $15.00."));
});

void test("R14: nombre largo con mensualidades y plazo se trunca a 500 conservando ambas partes", () => {
    const message = cardCutOffMessage({
        ...base,
        accountName: "N".repeat(900),
        installmentsInCents: 1_500,
        paymentDueDays: 20,
        paymentDueDate: "2027-01-04",
    });
    assert.equal(message.length, 500);
    assert.ok(message.includes("tendrás 20 días para pagar"));
    assert.ok(message.includes("Mensualidades por cargar en este corte: $15.00."));
});
