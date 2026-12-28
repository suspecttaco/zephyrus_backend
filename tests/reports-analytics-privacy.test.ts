import { randomUUID } from "node:crypto";
import { test } from "node:test";
import assert from "node:assert/strict";
import { Movement } from "../src/domain/entities/movement.js";
import { AccountType, MovementCategory, MovementType } from "../src/domain/enums.js";
import { withEntities } from "./support/entities-support.js";
import type { Body } from "./support/entities-support.js";
import { reportsHttpWorld } from "./support/reports-http.js";

const NOW = new Date("2026-11-24T18:00:00Z");

void test("R9: la respuesta no contiene cuentas, saldos ni movimientos de nadie, tampoco para el administrador de hogar ni el global", async () => {
    await withEntities(
        async (app) => {
            const w = await reportsHttpWorld(app);
            await w.spend({ amountInCents: 4000, shares: [[w.beto, 2000]] });
            const secret = await w.account(w.beto, { name: "Cuenta secreta de beto", balanceInCents: 777_001 });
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
                    amountInCents: 31_337,
                    category: MovementCategory.ENTERTAINMENT,
                    description: "descripcion secreta",
                    date: new Date("2026-11-11T12:00:00Z"),
                }),
            );
            await w.account(w.ana, { name: "Cuenta de ana", balanceInCents: 987_654 });
            assert.equal((await w.get("analitica", w.adminGlobal, "")).status, 403);
            for (const who of [w.ana, w.lector, w.beto]) {
                const reply = await w.get("analitica", who, "");
                assert.equal(reply.status, 200);
                const text = JSON.stringify(reply.body);
                for (const forbidden of [
                    "Cuenta secreta de beto",
                    "Tarjeta secreta",
                    "Cuenta de ana",
                    "777001",
                    "31337",
                    "55555",
                    "99999",
                    "987654",
                    secret.id,
                    card.id,
                    "ENTERTAINMENT",
                    "descripcion secreta",
                    "personal",
                    "accounts",
                ]) {
                    assert.ok(!text.includes(forbidden), `(${who.user.id}) filtra ${forbidden}`);
                }
            }
        },
        { now: () => NOW },
    );
});

void test("R1/R9: la respuesta no tiene bloque personal y solo expone userId, sin nombres ni correos", async () => {
    await withEntities(
        async (app) => {
            const w = await reportsHttpWorld(app);
            await w.spend({ amountInCents: 1000, shares: [[w.beto, 500]] });
            await w.owes(w.beto, w.ana, 500);
            const data = (await w.get("analitica", w.lector, "")).body.data as Body;
            assert.equal("personal" in data, false);
            const text = JSON.stringify(data);
            assert.ok(!text.includes("@"));
            assert.ok(!/"(name|email|displayName)"/.test(text));
            const people = [
                ...(data.members as Body[]),
                ...((data.debts as Body).nodes as Body[]),
                ...((data.debts as Body).edges as Body[]),
            ];
            for (const person of people) {
                for (const key of Object.keys(person)) {
                    assert.ok(
                        key === "userId" ||
                            key === "debtorId" ||
                            key === "creditorId" ||
                            /InCents|Percent|ByMonth|expenseCount/.test(key),
                        key,
                    );
                }
            }
        },
        { now: () => NOW },
    );
});
