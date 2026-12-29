import { test } from "node:test";
import assert from "node:assert/strict";
import { startNotificationsApp } from "./support/notifications-support.js";
import { liveCall, registerLive } from "./support/live-api.js";
import { joinByInvitation } from "./support/invitations.js";

void test("R16: flujo extremo a extremo por HTTP real: repartir cada tipo, balances, deudas, saldar y relectura", async () => {
    const app = await startNotificationsApp();
    try {
        const base = app.baseURL;
        const ana = await registerLive(base, "ana");
        const beto = await registerLive(base, "beto");
        const carla = await registerLive(base, "carla");
        const group = await liveCall(base, "POST", "/api/v1/grupohogares", ana.token, { name: "Casa" });
        assert.equal(group.status, 201);
        const groupId = String(group.body.id);
        for (const member of [beto, carla]) {
            await joinByInvitation(
                (path, body) => liveCall(base, "POST", path, ana.token, body),
                (path, body) => liveCall(base, "POST", path, member.token, body),
                groupId,
            );
        }
        const categoryId = await app.firstCategoryId();
        const repartir = (token: string, body: Record<string, unknown>) =>
            liveCall(base, "POST", "/api/v1/gastos/repartir", token, {
                groupId,
                categoryId,
                description: "Gasto",
                ...body,
            });
        const nets = async () => {
            const reply = await liveCall(base, "GET", `/api/v1/grupos/${groupId}/balances`, beto.token);
            assert.equal(reply.status, 200);
            return Object.fromEntries(
                (reply.body.data as { userId: string; netInCents: number }[]).map((entry) => [
                    entry.userId,
                    entry.netInCents,
                ]),
            );
        };

        const everyone = [ana, beto, carla];
        const equal = await repartir(ana.token, {
            amountInCents: 100,
            splitType: "equal",
            participants: everyone.map((user) => ({ userId: user.id })),
        });
        assert.equal(equal.status, 201);
        assert.deepEqual(
            (equal.body.participations as { amountInCents: number }[]).map((share) => share.amountInCents),
            [34, 33, 33],
        );
        const percentage = await repartir(beto.token, {
            amountInCents: 90,
            splitType: "percentage",
            participants: [
                { userId: ana.id, basisPoints: 2500 },
                { userId: carla.id, basisPoints: 7500 },
            ],
        });
        assert.equal(percentage.status, 201);
        const shares = await repartir(carla.token, {
            amountInCents: 10,
            splitType: "shares",
            participants: [
                { userId: ana.id, shares: 2 },
                { userId: beto.id, shares: 1 },
                { userId: carla.id, shares: 1 },
            ],
        });
        assert.equal(shares.status, 201);
        const exact = await repartir(ana.token, {
            amountInCents: 50,
            splitType: "exact",
            participants: [
                { userId: beto.id, amountInCents: 20 },
                { userId: carla.id, amountInCents: 30 },
            ],
        });
        assert.equal(exact.status, 201);

        const before = await nets();
        assert.equal(
            Object.values(before).reduce((acc, value) => acc + value, 0),
            0,
        );
        const plan = await liveCall(base, "GET", `/api/v1/grupos/${groupId}/deudas`, carla.token);
        assert.equal(plan.status, 200);
        const payments = plan.body.data as { debtorId: string; creditorId: string; amountInCents: number }[];
        assert.ok(payments.length <= 2);
        const applied = { ...before };
        for (const payment of payments) {
            applied[payment.debtorId] += payment.amountInCents;
            applied[payment.creditorId] -= payment.amountInCents;
        }
        assert.ok(Object.values(applied).every((value) => value === 0));

        const direct = await liveCall(base, "GET", `/api/v1/grupos/${groupId}/balance`, ana.token);
        const debtToAna = (direct.body.data as { debtorId: string; creditorId: string; amountInCents: number }[]).find(
            (debt) => debt.creditorId === ana.id,
        );
        assert.ok(debtToAna);
        const settled = await liveCall(base, "POST", "/api/v1/liquidaciones/saldar", ana.token, {
            groupId,
            fromUserId: debtToAna.debtorId,
            toUserId: ana.id,
            amountInCents: debtToAna.amountInCents,
        });
        assert.equal(settled.status, 201);
        const after = await nets();
        assert.equal(after[ana.id], before[ana.id] - debtToAna.amountInCents);
        assert.equal(
            Object.values(after).reduce((acc, value) => acc + value, 0),
            0,
        );
        assert.equal((await liveCall(base, "GET", `/api/v1/grupos/${groupId}/deudas`)).status, 401);
    } finally {
        await app.close();
    }
});
