import { test } from "node:test";
import assert from "node:assert/strict";
import { AccountType, MovementCategory, MovementType } from "../src/domain/enums.js";
import { Movement } from "../src/domain/entities/movement.js";
import { randomUUID } from "node:crypto";
import { withEntities } from "./support/entities-support.js";
import type { Body } from "./support/entities-support.js";
import { REPORT_PATHS, reportsHttpWorld } from "./support/reports-http.js";

const SECRET_NAME = "Cuenta secreta de beto";
const SECRET_BALANCE = 777_001;
const SECRET_SPEND = 31_337;
const OWN_NAME = "Cuenta de ana";

void test("R6: ninguna respuesta contiene cuentas, saldos ni movimientos ajenos, ni la del administrador de hogar ni la del global", async () => {
    await withEntities(async (app) => {
        const w = await reportsHttpWorld(app);
        await w.spend({ amountInCents: 4000, shares: [[w.beto, 2000]] });
        await w.budget({ limitAmountInCents: 5000 });
        const secret = await w.account(w.beto, { name: SECRET_NAME, balanceInCents: SECRET_BALANCE });
        const card = await w.account(w.beto, {
            name: "Tarjeta secreta",
            type: AccountType.CREDIT,
            balanceInCents: 55_555,
            creditLimitInCents: 99_999,
        });
        await app.repos.movementRepository.save(
            Movement.create({
                id: randomUUID(),
                accountId: secret.id,
                type: MovementType.EXPENSE,
                amountInCents: SECRET_SPEND,
                category: MovementCategory.ENTERTAINMENT,
                description: "descripcion secreta",
                date: new Date("2026-11-11T12:00:00Z"),
            }),
        );
        await w.account(w.ana, { name: OWN_NAME, balanceInCents: 1234 });

        assert.equal((await w.get("balance", w.adminGlobal)).status, 403);
        for (const who of [w.ana, w.lector]) {
            for (const report of REPORT_PATHS) {
                const reply = await w.get(report, who);
                assert.equal(reply.status, 200);
                const text = JSON.stringify(reply.body);
                for (const forbidden of [
                    SECRET_NAME,
                    "Tarjeta secreta",
                    String(SECRET_BALANCE),
                    String(SECRET_SPEND),
                    "55555",
                    "99999",
                    secret.id,
                    card.id,
                    "ENTERTAINMENT",
                    "descripcion secreta",
                ]) {
                    assert.ok(!text.includes(forbidden), `${report} (${who.user.id}) filtra ${forbidden}`);
                }
            }
        }

        const own = await w.get("balance", w.ana);
        const personal = (own.body.data as Body).personal as Body;
        assert.deepEqual(
            (personal.accounts as Body[]).map((account) => account.name),
            [OWN_NAME],
        );
        assert.equal(personal.assetsInCents, 1234);
    });
});

void test("R6: los bloques household solo exponen userId, sin nombres ni correos", async () => {
    await withEntities(async (app) => {
        const w = await reportsHttpWorld(app);
        await w.spend({ amountInCents: 1000, shares: [[w.beto, 500]] });
        await w.owes(w.beto, w.ana, 500);
        for (const report of ["balance", "distribucion-gastos"]) {
            const reply = await w.get(report, w.lector);
            const household = (reply.body.data as Body).household as Body;
            const text = JSON.stringify(household);
            assert.ok(!text.includes("@"), report);
            assert.ok(!/"(name|email|displayName)"/.test(text), report);
            const people = (household.members ?? household.byPerson) as Body[];
            for (const person of people) {
                assert.ok(
                    Object.keys(person).every((key) => key === "userId" || key.endsWith("InCents")),
                    report,
                );
            }
        }
    });
});
