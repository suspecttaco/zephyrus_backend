import { test } from "node:test";
import assert from "node:assert/strict";
import { civilToIso, parseCivilIso, type CivilDate } from "../src/domain/civil-date.js";
import { PurchaseCycle } from "../src/domain/enums.js";
import { statementCutOffFor, type StatementAccount } from "../src/domain/statement-cutoff.js";

const d = (iso: string): CivilDate => {
    const parsed = parseCivilIso(iso);
    if (!parsed) throw new Error(`bad date ${iso}`);
    return parsed;
};
const card = (cutOffDay: number, cycle: PurchaseCycle, paymentDueDays: number | null = 20): StatementAccount => ({
    cutOffDay,
    cutOffDayPurchaseCycle: cycle,
    paymentDueDays,
});
const cutOff = (account: StatementAccount, effective: string): string | null => {
    const cycle = statementCutOffFor(account, d(effective));
    return cycle === null ? null : civilToIso(cycle.cutOffDate);
};

void test("R9: el dia antes del corte cuenta al corte de ese mes", () => {
    assert.equal(cutOff(card(15, PurchaseCycle.NEXT), "2026-12-14"), "2026-12-15");
    assert.equal(cutOff(card(15, PurchaseCycle.CLOSING), "2026-12-14"), "2026-12-15");
});

void test("R9: el dia del corte depende del ciclo, NEXT pasa al siguiente y CLOSING al que cierra", () => {
    assert.equal(cutOff(card(15, PurchaseCycle.NEXT), "2026-12-15"), "2027-01-15");
    assert.equal(cutOff(card(15, PurchaseCycle.CLOSING), "2026-12-15"), "2026-12-15");
});

void test("R9: el dia siguiente al corte cuenta al corte del mes que sigue", () => {
    assert.equal(cutOff(card(15, PurchaseCycle.NEXT), "2026-12-16"), "2027-01-15");
    assert.equal(cutOff(card(15, PurchaseCycle.CLOSING), "2026-12-16"), "2027-01-15");
});

void test("R9: cruza de diciembre a enero y un corte 31 cae el ultimo dia de febrero", () => {
    assert.equal(cutOff(card(31, PurchaseCycle.NEXT), "2026-12-31"), "2027-01-31");
    assert.equal(cutOff(card(31, PurchaseCycle.NEXT), "2027-02-10"), "2027-02-28");
    assert.equal(cutOff(card(31, PurchaseCycle.CLOSING), "2027-02-28"), "2027-02-28");
    assert.equal(cutOff(card(31, PurchaseCycle.NEXT), "2028-02-10"), "2028-02-29");
});

void test("R9: la fecha limite es el corte mas paymentDueDays, o nula sin plazo", () => {
    const cycle = statementCutOffFor(card(15, PurchaseCycle.NEXT, 20), d("2026-12-16"));
    assert.equal(cycle && civilToIso(cycle.paymentDueDate ?? d("2000-01-01")), "2027-02-04");
    assert.equal(statementCutOffFor(card(15, PurchaseCycle.NEXT, null), d("2026-12-16"))?.paymentDueDate, null);
});

void test("R9: una cuenta sin corte no tiene ciclo", () => {
    assert.equal(
        statementCutOffFor({ cutOffDay: null, cutOffDayPurchaseCycle: null, paymentDueDays: null }, d("2026-12-16")),
        null,
    );
});

void test("R9: sin ciclo configurado se toma NEXT", () => {
    const account: StatementAccount = { cutOffDay: 15, cutOffDayPurchaseCycle: null, paymentDueDays: null };
    assert.equal(cutOff(account, "2026-12-15"), "2027-01-15");
});
