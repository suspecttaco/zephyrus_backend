import { test } from "node:test";
import { chargeNextOn } from "./support/charge-next-installment.js";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { errorCode, rows } from "./support/entities-support.js";
import type { Body } from "./support/entities-support.js";
import { INSTALLMENT_PURCHASES, withInstallmentWorld } from "./support/installment-http.js";
import type { InstallmentHttpWorld } from "./support/installment-http.js";

const day = (year: number, month: number, date: number) => ({ year, month, day: date });
const TWENTIETH = { now: () => new Date("2026-12-20T18:00:00Z") };

const ZERO_PAIR = { purchases: 0, cards: 0 };

// La maqueta de /movimientos: refrigerador 12 x 1,500 sin pagar en Mastercard Azul y equipo 10 x 500 con 2 cubiertas en Visa Oro.
async function mockup(world: InstallmentHttpWorld) {
    const azul = await world.namedCard(world.ana, "Mastercard Azul");
    const oro = await world.namedCard(world.ana, "Visa Oro");
    const fridge = await world.seedPlan(azul.id, {
        next: day(2026, 12, 29),
        at: 1,
        description: "Refrigerador",
        totalInstallments: 12,
        monthlyPaymentInCents: 150_000,
    });
    const computer = await world.seedPlan(oro.id, {
        next: day(2026, 12, 20),
        at: 2,
        description: "Equipo de computo",
        totalInstallments: 10,
        monthlyPaymentInCents: 50_000,
        paidInstallments: 2,
    });
    return { azul, oro, fridge, computer };
}

void test("N83 R11-R15: el resumen de la maqueta trae deuda, mes, proximo y siguiente cargo, avance y conteos", async () => {
    await withInstallmentWorld(async (world) => {
        const { azul, oro, fridge, computer } = await mockup(world);
        await world.seedPlan(oro.id, { next: null, state: "SETTLED", at: 3 });
        const reply = await world.summary(world.ana);
        assert.equal(reply.status, 200, JSON.stringify(reply.body));
        assert.equal(reply.headers.get("cache-control"), "no-store");
        assert.deepEqual(reply.body, {
            totalDebtInCents: 2_200_000,
            activePlans: 2,
            activeCards: 2,
            month: "2026-12",
            monthDueInCents: 200_000,
            monthPlans: 2,
            nextCharge: {
                purchaseId: computer.id,
                accountId: oro.id,
                accountName: "Visa Oro",
                description: "Equipo de computo",
                date: "2026-12-20",
                amountInCents: 50_000,
            },
            followingCharge: {
                purchaseId: fridge.id,
                accountId: azul.id,
                accountName: "Mastercard Azul",
                description: "Refrigerador",
                date: "2026-12-29",
                amountInCents: 150_000,
            },
            coveredInstallments: 2,
            totalInstallments: 22,
            counts: {
                active: { purchases: 2, cards: 2 },
                finished: { purchases: 1, cards: 1 },
                all: { purchases: 3, cards: 2 },
            },
        });
    }, TWENTIETH);
});

void test("N83 R13, R14: tras aplicar el cargo del dia 20 baja lo del mes, se mueve el proximo cargo y el avance sube", async () => {
    await withInstallmentWorld(async (world, app) => {
        const { fridge, computer } = await mockup(world);
        const stored = await app.repos.installmentPurchaseRepository.findById(computer.id);
        assert.ok(stored);
        chargeNextOn(stored);
        await app.repos.installmentPurchaseRepository.save(stored);
        const reply = await world.summary(world.ana);
        const body = reply.body as Body & { nextCharge: Body; followingCharge: Body };
        assert.equal(body.monthDueInCents, 150_000);
        assert.equal(body.monthPlans, 1);
        assert.equal(body.totalDebtInCents, 2_150_000);
        assert.equal(body.coveredInstallments, 3);
        assert.equal(body.nextCharge.purchaseId, fridge.id);
        assert.equal(body.followingCharge.purchaseId, computer.id);
        assert.equal(body.followingCharge.date, "2027-01-20");
    }, TWENTIETH);
});

void test("N83 R12, R14: la deuda coincide con la suma del listado paginado y el proximo cargo con su primer elemento por nextChargeDate", async () => {
    await withInstallmentWorld(async (world) => {
        await mockup(world);
        const extra = await world.namedCard(world.ana, "Extra");
        for (let index = 0; index < 5; index += 1) {
            await world.seedPlan(extra.id, {
                next: day(2027, 1, 3 + index),
                at: 10 + index,
                monthlyPaymentInCents: 700,
            });
        }
        const summary = (await world.summary(world.ana)).body as Body & { nextCharge: Body };
        let debt = 0;
        let seen = 0;
        for (let page = 1; page <= 4; page += 1) {
            const reply = await world.listAll(world.ana, `activa=true&limit=2&page=${String(page)}`);
            for (const row of rows(reply.body)) debt += Number(row.remainingDebtInCents);
            seen += rows(reply.body).length;
        }
        assert.equal(seen, 7);
        assert.equal(summary.totalDebtInCents, debt);
        const first = await world.listAll(world.ana, "activa=true&sortBy=nextChargeDate&order=asc&limit=1");
        assert.equal(rows(first.body)[0].id, summary.nextCharge.purchaseId);
    }, TWENTIETH);
});

void test("N83 R11: dos usuarios suman solo lo propio y el administrador global sin tarjetas recibe ceros y null", async () => {
    await withInstallmentWorld(async (world) => {
        await mockup(world);
        const theirs = await world.namedCard(world.beto, "De Beto");
        await world.seedPlan(theirs.id, { next: day(2026, 12, 21), monthlyPaymentInCents: 9_000, at: 5 });
        const beto = (await world.summary(world.beto)).body as Body & { nextCharge: Body };
        assert.equal(beto.activePlans, 1);
        assert.equal(beto.totalDebtInCents, 54_000);
        assert.equal(beto.nextCharge.accountName, "De Beto");
        const ana = await world.summary(world.ana);
        assert.equal(ana.body.activePlans, 2);
        assert.ok(!JSON.stringify(ana.body).includes(theirs.id));
        for (const who of [world.admin, world.lector]) {
            const reply = await world.summary(who);
            assert.equal(reply.status, 200);
            assert.deepEqual(reply.body, {
                totalDebtInCents: 0,
                activePlans: 0,
                activeCards: 0,
                month: "2026-12",
                monthDueInCents: 0,
                monthPlans: 0,
                nextCharge: null,
                followingCharge: null,
                coveredInstallments: 0,
                totalInstallments: 0,
                counts: { active: ZERO_PAIR, finished: ZERO_PAIR, all: ZERO_PAIR },
            });
        }
    }, TWENTIETH);
});

void test("N83 R13: el mes del resumen usa la zona del usuario, America/Mazatlan y America/Mexico_City difieren entre las 23:00 y las 24:00 del ultimo dia", async () => {
    await withInstallmentWorld(
        async (world, app) => {
            const card = await world.namedCard(world.ana, "Tarjeta");
            await world.seedPlan(card.id, { next: day(2027, 1, 10), at: 1, monthlyPaymentInCents: 4_000 });
            await world.seedPlan(card.id, { next: day(2026, 12, 28), at: 2, monthlyPaymentInCents: 1_000 });
            const mexico = (await world.summary(world.ana)).body;
            assert.equal(mexico.month, "2027-01");
            assert.equal(mexico.monthDueInCents, 5_000);
            assert.equal(mexico.monthPlans, 2);
            const preferences = await app.call(
                "PATCH",
                `/api/v1/usuarios/${world.ana.user.id}/preferencias`,
                world.ana,
                { timeZone: "America/Mazatlan" },
            );
            assert.equal(preferences.status, 200, JSON.stringify(preferences.body));
            const mazatlan = (await world.summary(world.ana)).body;
            assert.equal(mazatlan.month, "2026-12");
            assert.equal(mazatlan.monthDueInCents, 1_000);
            assert.equal(mazatlan.monthPlans, 1);
        },
        { now: () => new Date("2027-01-01T06:30:00Z") },
    );
});

void test("N83 R11: sin token 401, metodos distintos de GET y HEAD 405, cualquier consulta 400 y la ruta resumen no choca con :id", async () => {
    await withInstallmentWorld(async (world, app) => {
        await mockup(world);
        assert.equal((await world.summary(undefined)).status, 401);
        const post = await app.call("POST", `${INSTALLMENT_PURCHASES}/resumen`, world.ana, {});
        assert.equal(post.status, 405);
        assert.equal(post.headers.get("allow"), "GET, HEAD");
        for (const query of ["cuenta=3f0c1e66-1a5b-4a39-9a43-0c7d2f5e8b11", "zzExtra=1", "limit=5"]) {
            const reply = await world.summary(world.ana, query);
            assert.equal(reply.status, 400, query);
            assert.equal(errorCode(reply), "invalid_request", query);
        }
        assert.equal((await world.summary(world.ana)).status, 200);
        assert.equal((await world.get(world.ana, randomUUID())).status, 404);
        assert.equal((await world.get(world.ana, "no-es-uuid")).status, 404);
    }, TWENTIETH);
});
