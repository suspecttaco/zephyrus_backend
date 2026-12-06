import { test } from "node:test";
import assert from "node:assert/strict";
import { civilToIso, daysBetween, type CivilDate } from "../src/domain/civil-date.js";
import { PurchaseCycle } from "../src/domain/enums.js";
import { firstChargeDate, nextChargeDateAfter } from "../src/domain/installment-schedule.js";

const d = (year: number, month: number, day: number): CivilDate => ({ year, month, day });
const iso = (date: CivilDate): string => civilToIso(date);

void test("R4: corte 13 con NEXT: compra el 11, 13 y 14", () => {
    assert.equal(iso(firstChargeDate(13, d(2026, 12, 11), PurchaseCycle.NEXT)), "2026-12-13");
    assert.equal(iso(firstChargeDate(13, d(2026, 12, 13), PurchaseCycle.NEXT)), "2027-01-13");
    assert.equal(iso(firstChargeDate(13, d(2026, 12, 14), PurchaseCycle.NEXT)), "2027-01-13");
});

void test("R4/R24: corte 13 con CLOSING: compra el 11, 13 y 14", () => {
    assert.equal(iso(firstChargeDate(13, d(2026, 12, 11), PurchaseCycle.CLOSING)), "2026-12-13");
    assert.equal(iso(firstChargeDate(13, d(2026, 12, 13), PurchaseCycle.CLOSING)), "2026-12-13");
    assert.equal(iso(firstChargeDate(13, d(2026, 12, 14), PurchaseCycle.CLOSING)), "2027-01-13");
});

void test("R4: cruce de anio y siguientes cargos estrictamente posteriores", () => {
    assert.equal(iso(firstChargeDate(5, d(2026, 12, 20), PurchaseCycle.NEXT)), "2027-01-05");
    assert.equal(iso(nextChargeDateAfter(13, d(2026, 12, 13))), "2027-01-13");
    assert.equal(iso(nextChargeDateAfter(5, d(2027, 1, 5))), "2027-02-05");
});

void test("R4: corte 31 y 30 en febrero (bisiesto y no) y abril", () => {
    assert.equal(iso(firstChargeDate(31, d(2027, 2, 10), PurchaseCycle.NEXT)), "2027-02-28");
    assert.equal(iso(firstChargeDate(31, d(2028, 2, 10), PurchaseCycle.NEXT)), "2028-02-29");
    assert.equal(iso(firstChargeDate(30, d(2027, 2, 10), PurchaseCycle.NEXT)), "2027-02-28");
    assert.equal(iso(firstChargeDate(30, d(2028, 2, 10), PurchaseCycle.NEXT)), "2028-02-29");
    assert.equal(iso(firstChargeDate(31, d(2027, 2, 28), PurchaseCycle.NEXT)), "2027-03-31");
    assert.equal(iso(firstChargeDate(31, d(2027, 2, 28), PurchaseCycle.CLOSING)), "2027-02-28");
    assert.equal(iso(firstChargeDate(31, d(2026, 4, 30), PurchaseCycle.NEXT)), "2026-05-31");
    assert.equal(iso(firstChargeDate(31, d(2026, 4, 15), PurchaseCycle.NEXT)), "2026-04-30");
});

void test("R4: doce cargos con corte 31 no arrastran el dia al mes siguiente", () => {
    const expected = [
        "2027-01-31",
        "2027-02-28",
        "2027-03-31",
        "2027-04-30",
        "2027-05-31",
        "2027-06-30",
        "2027-07-31",
        "2027-08-31",
        "2027-09-30",
        "2027-10-31",
        "2027-11-30",
        "2027-12-31",
    ];
    const seen: string[] = [];
    let date = firstChargeDate(31, d(2026, 12, 31), PurchaseCycle.NEXT);
    for (let index = 0; index < 12; index += 1) {
        seen.push(iso(date));
        date = nextChargeDateAfter(31, date);
    }
    assert.deepEqual(seen, expected);
});

void test("R4: propiedad sobre 8 anios, 31 dias de alta y dias de corte 1..31", () => {
    let combinations = 0;
    for (let year = 2024; year < 2032; year += 1) {
        for (let month = 1; month <= 12; month += 1) {
            const length = new Date(Date.UTC(year, month, 0)).getUTCDate();
            for (let day = 1; day <= Math.min(length, 31); day += 1) {
                const purchase = d(year, month, day);
                for (let cutOff = 1; cutOff <= 31; cutOff += 1) {
                    const next = firstChargeDate(cutOff, purchase, PurchaseCycle.NEXT);
                    const closing = firstChargeDate(cutOff, purchase, PurchaseCycle.CLOSING);
                    assert.ok(daysBetween(purchase, next) > 0, `NEXT ${iso(purchase)} corte ${String(cutOff)}`);
                    assert.ok(daysBetween(purchase, closing) >= 0, `CLOSING ${iso(purchase)} corte ${String(cutOff)}`);
                    const gap = daysBetween(next, nextChargeDateAfter(cutOff, next));
                    assert.ok(
                        gap >= 28 && gap <= 31,
                        `brecha ${String(gap)} tras ${iso(next)} corte ${String(cutOff)}`,
                    );
                    combinations += 1;
                }
            }
        }
    }
    assert.ok(combinations > 90_000);
});
