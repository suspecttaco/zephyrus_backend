import { test } from "node:test";
import assert from "node:assert/strict";
import { AccountType } from "../src/domain/enums.js";
import { withEntities } from "./support/entities-support.js";
import type { Actor } from "./support/entities-support.js";
import { seedRichHousehold } from "./support/export-oracle.js";
import { addInstallment, addMovement } from "./support/report-facts.js";
import { reportsHttpWorld } from "./support/reports-http.js";
import type { ReportsHttpWorld } from "./support/reports-http.js";

const NOW = new Date("2026-11-24T18:00:00Z");
const SECRET_TEXT = ["Zafiro", "Cuenta Secreta", "Tarjeta Oculta"];
const SECRET_CENTS = [123_456_789, 424_242, 777_777, 876_543, 313_373];

const withWorld = (run: (w: ReportsHttpWorld) => Promise<void>) =>
    withEntities(async (app) => run(await reportsHttpWorld(app)), { now: () => NOW });

async function seedPersonalData(w: ReportsHttpWorld): Promise<void> {
    for (const [who, label] of [
        [w.ana, "Zafiro A"],
        [w.beto, "Zafiro B"],
        [w.adminGlobal, "Zafiro G"],
    ] as [Actor, string][]) {
        const debit = await w.account(who, { name: `Cuenta Secreta ${label}`, balanceInCents: 123_456_789 });
        await addMovement(w.app.repos, debit.id, { amountInCents: 424_242, date: new Date("2026-11-10T12:00:00Z") });
        await addMovement(w.app.repos, debit.id, { amountInCents: 777_777, date: new Date("2026-10-10T12:00:00Z") });
        const card = await w.account(who, {
            name: `Tarjeta Oculta ${label}`,
            type: AccountType.CREDIT,
            balanceInCents: 876_543,
            creditLimitInCents: 5_000_000,
        });
        await addInstallment(w.app.repos, card.id, { monthlyPaymentInCents: 313_373, totalInstallments: 6 });
    }
}

void test("R10: cuentas, saldos y movimientos personales no aparecen en el CSV de ningun solicitante", () =>
    withWorld(async (w) => {
        await seedRichHousehold(w);
        await seedPersonalData(w);
        assert.equal((await w.download("csv", w.adminGlobal)).status, 403);
        for (const who of [w.ana, w.beto, w.lector]) {
            const reply = await w.download("csv", who);
            assert.equal(reply.status, 200);
            const text = Buffer.from(reply.bytes).toString("utf8");
            for (const secret of SECRET_TEXT) assert.ok(!text.includes(secret), secret);
            for (const cents of SECRET_CENTS) {
                assert.ok(!text.includes(`${String(Math.trunc(cents / 100))}.${String(cents % 100).padStart(2, "0")}`));
            }
            assert.doesNotMatch(text, /@/);
        }
    }));

void test("R10: el CSV no cambia por los datos personales; sin correos ni id del hogar en nombre o contenido", () =>
    withWorld(async (w) => {
        await seedRichHousehold(w);
        const strip = (bytes: Uint8Array) =>
            Buffer.from(bytes)
                .toString("utf8")
                .replace(/^Generado,.*$/m, "");
        const before = await w.download("csv", w.beto);
        await seedPersonalData(w);
        const after = await w.download("csv", w.beto);
        assert.equal(strip(after.bytes), strip(before.bytes));
        assert.equal((await w.download("csv", w.adminGlobal)).status, 403);
        const disposition = after.headers.get("content-disposition") ?? "";
        assert.ok(!disposition.includes(w.group.id));
        const text = Buffer.from(after.bytes).toString("utf8");
        assert.ok(text.includes("Ana Pérez"));
        assert.ok(!text.includes(w.ana.user.email.toString()));
        assert.ok(!text.includes(w.group.id));
    }));

void test("R5: quien ya no es miembro se etiqueta como ex miembro y no se muestra su nombre", () =>
    withWorld(async (w) => {
        await seedRichHousehold(w);
        await w.app.repos.groupMembershipRepository.remove(w.group.id, w.lector.user.id);
        const text = Buffer.from((await w.download("csv", w.ana)).bytes).toString("utf8");
        assert.ok(text.includes(`Ex miembro (${w.lector.user.id.slice(0, 8)})`));
        assert.ok(!text.includes("Lía Ñandú"));
    }));
