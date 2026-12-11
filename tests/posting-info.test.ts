import { test } from "node:test";
import assert from "node:assert/strict";
import { parseCivilIso, type CivilDate } from "../src/domain/civil-date.js";
import { AccountType, PurchaseCycle } from "../src/domain/enums.js";
import { postingInfo, statementInfo } from "../src/application/posting-info.js";

const d = (iso: string): CivilDate => {
    const parsed = parseCivilIso(iso);
    if (!parsed) throw new Error(`bad date ${iso}`);
    return parsed;
};
const credit = {
    type: AccountType.CREDIT,
    cutOffDay: 15,
    cutOffDayPurchaseCycle: PurchaseCycle.NEXT,
    paymentDueDays: 20,
};
const debit = { type: AccountType.DEBIT, cutOffDay: null, cutOffDayPurchaseCycle: null, paymentDueDays: null };
// Mediodia en la zona de negocio (UTC-6): el dia civil no depende del reloj de quien corre la prueba.
const at = (iso: string): Date => new Date(`${iso}T18:00:00.000Z`);

void test("R9: caso real, pago el 12 y asiento el 16 es IN_PROCESS y cuenta al corte de enero", () => {
    const posting = postingInfo({ date: at("2026-12-12"), postedDate: d("2026-12-16") }, credit, d("2026-12-12"));
    assert.deepEqual(posting, {
        status: "IN_PROCESS",
        paidDate: "2026-12-12",
        postedDate: "2026-12-16",
        statement: {
            cutOffDate: "2027-01-15",
            paymentDueDate: "2027-02-04",
            paidDateCutOffDate: "2026-12-15",
            shiftedToNextCycle: true,
        },
    });
});

void test("R9: sin demora el asiento es el dia del pago, POSTED y cuenta al corte de diciembre", () => {
    const posting = postingInfo({ date: at("2026-12-12"), postedDate: null }, credit, d("2026-12-12"));
    assert.equal(posting.status, "POSTED");
    assert.equal(posting.postedDate, "2026-12-12");
    assert.equal(posting.statement?.cutOffDate, "2026-12-15");
    assert.equal(posting.statement.shiftedToNextCycle, false);
});

void test("R9: IN_PROCESS solo mientras postedDate es posterior a hoy", () => {
    const movement = { date: at("2026-12-12"), postedDate: d("2026-12-16") };
    assert.equal(postingInfo(movement, credit, d("2026-12-15")).status, "IN_PROCESS");
    assert.equal(postingInfo(movement, credit, d("2026-12-16")).status, "POSTED");
});

void test("R9: corregir el asiento antes del corte quita el desplazamiento", () => {
    const posting = postingInfo({ date: at("2026-12-12"), postedDate: d("2026-12-14") }, credit, d("2026-12-20"));
    assert.equal(posting.statement?.cutOffDate, "2026-12-15");
    assert.equal(posting.statement.shiftedToNextCycle, false);
});

void test("R9: una cuenta sin tarjeta o sin corte no tiene ciclo", () => {
    assert.equal(postingInfo({ date: at("2026-12-12"), postedDate: null }, debit, d("2026-12-12")).statement, null);
    assert.equal(statementInfo({ ...credit, cutOffDay: null }, d("2026-12-12"), d("2026-12-12")), null);
});

void test("R8: el dia civil de la fecha de pago sigue la zona de negocio cerca de medianoche", () => {
    const lateEvening = new Date("2026-12-13T05:30:00.000Z");
    assert.equal(postingInfo({ date: lateEvening, postedDate: null }, debit, d("2026-12-12")).paidDate, "2026-12-12");
});
