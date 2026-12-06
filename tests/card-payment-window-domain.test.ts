import { test } from "node:test";
import assert from "node:assert/strict";
import { paymentWindow } from "../src/domain/card-cutoff.js";
import { addDays, civilToIso, daysBetween, parseCivilIso, type CivilDate } from "../src/domain/civil-date.js";
import { DomainValidationError } from "../src/domain/errors.js";

function window(cutOffDay: number, days: number, today: string) {
    const parsed = parseCivilIso(today);
    assert.ok(parsed);
    return paymentWindow(cutOffDay, days, parsed);
}

void test("R6: corte 15 con 20 dias, antes, en y despues del corte", () => {
    assert.deepEqual(window(15, 20, "2026-12-14"), {
        currentCutOffDate: "2026-11-15",
        currentPaymentDueDate: null,
        daysUntilPaymentDue: null,
        nextCutOffDate: "2026-12-15",
        nextPaymentDueDate: "2027-01-04",
    });
    assert.equal(window(15, 20, "2026-12-15").daysUntilPaymentDue, null);
    assert.deepEqual(window(15, 20, "2026-12-16"), {
        currentCutOffDate: "2026-12-15",
        currentPaymentDueDate: "2027-01-04",
        daysUntilPaymentDue: 19,
        nextCutOffDate: "2027-01-15",
        nextPaymentDueDate: "2027-02-04",
    });
});

void test("R6: ultimo dia de la ventana vale 0 y el siguiente la cierra", () => {
    const last = window(15, 20, "2027-01-04");
    assert.equal(last.daysUntilPaymentDue, 0);
    assert.equal(last.currentPaymentDueDate, "2027-01-04");
    const closed = window(15, 20, "2027-01-05");
    assert.equal(closed.daysUntilPaymentDue, null);
    assert.equal(closed.currentPaymentDueDate, null);
});

void test("R6: cruce de anio hacia atras y hacia adelante", () => {
    const january = window(15, 20, "2027-01-03");
    assert.equal(january.currentCutOffDate, "2026-12-15");
    assert.equal(january.daysUntilPaymentDue, 1);
    const early = window(20, 5, "2027-01-10");
    assert.equal(early.currentCutOffDate, "2026-12-20");
    assert.equal(early.currentPaymentDueDate, null);
    assert.equal(early.daysUntilPaymentDue, null);
});

void test("R6: corte 31 en meses cortos y febrero bisiesto", () => {
    const april = window(31, 10, "2026-05-02");
    assert.equal(april.currentCutOffDate, "2026-04-30");
    assert.equal(april.currentPaymentDueDate, "2026-05-10");
    assert.equal(april.daysUntilPaymentDue, 8);
    assert.equal(window(31, 10, "2028-03-02").currentCutOffDate, "2028-02-29");
    assert.equal(window(31, 10, "2028-03-02").currentPaymentDueDate, "2028-03-10");
    assert.equal(window(31, 10, "2026-03-02").currentCutOffDate, "2026-02-28");
    assert.equal(window(31, 10, "2026-03-02").currentPaymentDueDate, "2026-03-10");
});

void test("R6: D=28 con corte 31 de enero vence el 28 de febrero, dia del corte siguiente", () => {
    const wnd = window(31, 28, "2026-02-28");
    assert.equal(wnd.currentCutOffDate, "2026-01-31");
    assert.equal(wnd.currentPaymentDueDate, "2026-02-28");
    assert.equal(wnd.daysUntilPaymentDue, 0);
    assert.equal(wnd.nextCutOffDate, "2026-02-28");
    const feb = window(28, 28, "2026-03-28");
    assert.equal(feb.currentCutOffDate, "2026-02-28");
    assert.equal(feb.currentPaymentDueDate, "2026-03-28");
    assert.equal(feb.daysUntilPaymentDue, 0);
});

void test("R6: D=1 solo esta abierta el dia siguiente al corte", () => {
    assert.equal(window(15, 1, "2026-12-15").daysUntilPaymentDue, null);
    assert.equal(window(15, 1, "2026-12-16").daysUntilPaymentDue, 0);
    assert.equal(window(15, 1, "2026-12-17").daysUntilPaymentDue, null);
});

void test("R6: addDays cruza mes, anio y bisiesto", () => {
    assert.equal(civilToIso(addDays({ year: 2026, month: 12, day: 31 }, 1)), "2027-01-01");
    assert.equal(civilToIso(addDays({ year: 2028, month: 2, day: 28 }, 1)), "2028-02-29");
    assert.equal(civilToIso(addDays({ year: 2026, month: 3, day: 1 }, -1)), "2026-02-28");
});

void test("R6: fuera de rango se rechaza", () => {
    for (const bad of [0, 29, 1.5, Number.NaN]) {
        assert.throws(() => window(15, bad, "2026-12-10"), DomainValidationError);
    }
});

void test("R6: propiedad sobre 8 anios x 31 dias x D 1..28", () => {
    for (let year = 2024; year < 2032; year += 1) {
        for (let cutOffDay = 1; cutOffDay <= 31; cutOffDay += 1) {
            for (let days = 1; days <= 28; days += 1) {
                for (const month of [1, 2, 3, 7, 12]) {
                    const today: CivilDate = { year, month, day: Math.min(cutOffDay, 28) };
                    const wnd = paymentWindow(cutOffDay, days, today);
                    if (wnd.daysUntilPaymentDue !== null) {
                        assert.ok(wnd.daysUntilPaymentDue >= 0 && wnd.daysUntilPaymentDue <= days - 1);
                        assert.ok(wnd.currentPaymentDueDate !== null);
                        const due = parseCivilIso(wnd.currentPaymentDueDate);
                        assert.ok(due);
                        assert.equal(daysBetween(today, due), wnd.daysUntilPaymentDue);
                    } else {
                        assert.equal(wnd.currentPaymentDueDate, null);
                    }
                    const nextCut = parseCivilIso(wnd.nextCutOffDate);
                    assert.ok(nextCut);
                    assert.equal(wnd.nextPaymentDueDate, civilToIso(addDays(nextCut, days)));
                }
            }
        }
    }
});

void test("R6: a lo sumo una ventana abierta cada dia del calendario", () => {
    const start: CivilDate = { year: 2026, month: 1, day: 1 };
    for (let offset = 0; offset < 800; offset += 1) {
        const today = addDays(start, offset);
        for (const cutOffDay of [1, 15, 28, 29, 30, 31]) {
            const wnd = paymentWindow(cutOffDay, 28, today);
            const next = parseCivilIso(wnd.nextCutOffDate);
            const current = parseCivilIso(wnd.currentPaymentDueDate ?? wnd.nextCutOffDate);
            assert.ok(next && current);
            if (wnd.currentPaymentDueDate !== null) {
                assert.ok(daysBetween(current, next) >= 0, "el limite vigente no pasa del corte siguiente");
            }
        }
    }
});
