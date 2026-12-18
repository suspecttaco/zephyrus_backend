import { test } from "node:test";
import assert from "node:assert/strict";
import { cycleOfMovement, effectiveDateOf } from "../src/application/statement-cycle.js";
import { civilToIso } from "../src/domain/civil-date.js";
import { AccountType } from "../src/domain/enums.js";

const card = { type: AccountType.CREDIT, cutOffDay: 15, cutOffDayPurchaseCycle: null, paymentDueDays: 20 };
const purchase = (iso: string) => ({ date: new Date(iso), postedDate: null, installmentPurchaseId: null });
const cycle = (iso: string, zone: string) => civilToIso(cycleOfMovement(card, purchase(iso), zone));
const day = (iso: string, zone: string) => civilToIso(effectiveDateOf(purchase(iso), zone));

void test("N81 R5: una compra a las 23:30 locales del dia 14 en UTC-7 cuenta en el ciclo que cierra el 15, no en el siguiente", () => {
    const instant = "2026-12-15T06:30:00Z";
    assert.equal(day(instant, "America/Mazatlan"), "2026-12-14");
    assert.equal(cycle(instant, "America/Mazatlan"), "2026-12-15");
    assert.equal(day(instant, "America/Phoenix"), "2026-12-14");
    assert.equal(cycle(instant, "America/Phoenix"), "2026-12-15");
    assert.equal(day(instant, "America/Mexico_City"), "2026-12-15");
    assert.equal(cycle(instant, "America/Mexico_City"), "2027-01-15");
});

void test("N81 R5: bordes 23:59 y 00:00 del dia de corte en cada zona", () => {
    const cases: [string, string, string][] = [
        ["America/Mexico_City", "2026-12-15T05:59:00Z", "2026-12-15"],
        ["America/Mexico_City", "2026-12-15T06:00:00Z", "2027-01-15"],
        ["America/Phoenix", "2026-12-15T06:59:00Z", "2026-12-15"],
        ["America/Phoenix", "2026-12-15T07:00:00Z", "2027-01-15"],
    ];
    for (const [zone, instant, expected] of cases) {
        assert.equal(cycle(instant, zone), expected, `${zone} ${instant}`);
    }
});

void test("N81 R7: con postedDate explicito la zona no interviene", () => {
    const posted = { date: new Date("2026-12-15T06:30:00Z"), postedDate: { year: 2026, month: 12, day: 20 } };
    const withLink = { ...posted, installmentPurchaseId: null };
    for (const zone of ["America/Mazatlan", "America/Mexico_City", "Pacific/Kiritimati"]) {
        assert.equal(civilToIso(effectiveDateOf(posted, zone)), "2026-12-20");
        assert.equal(civilToIso(cycleOfMovement(card, withLink, zone)), "2027-01-15");
    }
});
