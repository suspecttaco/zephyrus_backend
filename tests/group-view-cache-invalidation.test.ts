import { test } from "node:test";
import assert from "node:assert/strict";
import { GroupRole, UserRole } from "../src/domain/enums.js";
import { withCachedApp } from "./support/cache-http-support.js";
import type { CachedApp } from "./support/cache-http-support.js";
import type { Body } from "./support/entities-support.js";
import { directViews, httpViews } from "./support/group-view-support.js";
import { joinByInvitation } from "./support/invitations.js";

async function world(app: CachedApp) {
    const ana = await app.actor();
    const beto = await app.actor();
    const carla = await app.actor();
    const admin = await app.actor(UserRole.SYSTEM_ADMIN);
    const group = await app.seedGroup(ana.user, [[beto.user, GroupRole.MEMBER]]);
    const other = await app.seedGroup(beto.user, [[ana.user, GroupRole.MEMBER]]);
    const categoryId = await app.firstCategoryId();
    const expense = async (description: string, amountInCents = 1000) => {
        const reply = await app.call("POST", "/api/v1/gastos", ana, {
            groupId: group.id,
            categoryId,
            description,
            amountInCents,
            split: [
                { userId: ana.user.id, amountInCents: amountInCents / 2 },
                { userId: beto.user.id, amountInCents: amountInCents / 2 },
            ],
        });
        assert.equal(reply.status, 201, JSON.stringify(reply.body));
        return String(reply.body.id);
    };
    const loan = async (amountInCents = 800) => {
        const reply = await app.call("POST", "/api/v1/prestamos", ana, {
            groupId: group.id,
            lenderId: ana.user.id,
            borrowerId: beto.user.id,
            amountInCents,
            description: "Prestamo",
        });
        assert.equal(reply.status, 201, JSON.stringify(reply.body));
        return String(reply.body.id);
    };
    const warm = async () => {
        await httpViews(app, group.id, ana);
        await httpViews(app, group.id, ana);
    };
    return { ana, beto, carla, admin, group, other, categoryId, expense, loan, warm };
}

// Calienta las cuatro vistas, ejecuta la escritura y exige que la lectura siguiente coincida con el calculo directo.
async function assertFresh(
    app: CachedApp,
    label: string,
    context: Awaited<ReturnType<typeof world>>,
    write: () => Promise<unknown>,
    options: { changes?: boolean } = {},
): Promise<void> {
    await context.warm();
    const before = await directViews(app, context.group.id);
    await write();
    const direct = await directViews(app, context.group.id);
    if (options.changes !== false)
        assert.notDeepEqual(direct, before, `${label}: la escritura debia cambiar alguna vista`);
    assert.deepEqual(await httpViews(app, context.group.id, context.ana), direct, label);
}

const ok = (status: number, reply: { status: number; body: Body }): void => {
    assert.equal(reply.status, status, JSON.stringify(reply.body));
};

void test("R7: tras crear, editar y borrar un gasto las cuatro vistas son frescas", async () => {
    await withCachedApp({}, async (app) => {
        const w = await world(app);
        let id = "";
        await assertFresh(app, "crear gasto", w, async () => {
            id = await w.expense("Despensa", 1000);
        });
        await assertFresh(app, "editar gasto", w, async () => {
            ok(
                200,
                await app.call("PATCH", `/api/v1/gastos/${id}`, w.ana, {
                    description: "Renombrado",
                    split: [
                        { userId: w.ana.user.id, amountInCents: 300 },
                        { userId: w.beto.user.id, amountInCents: 700 },
                    ],
                }),
            );
        });
        await assertFresh(app, "borrar gasto", w, async () => {
            ok(204, await app.call("DELETE", `/api/v1/gastos/${id}`, w.ana));
        });
    });
});

void test("R7: tras agregar, editar y borrar una participacion las vistas son frescas", async () => {
    await withCachedApp({}, async (app) => {
        const w = await world(app);
        const expense = await app.seedExpense({ group: w.group, paidBy: w.ana.user, amountInCents: 1000 });
        let shareId = "";
        await assertFresh(app, "crear participacion", w, async () => {
            const reply = await app.call("POST", "/api/v1/participaciongastos", w.ana, {
                expenseId: expense.id,
                userId: w.beto.user.id,
                amountInCents: 400,
            });
            ok(201, reply);
            shareId = String(reply.body.id);
        });
        await assertFresh(app, "editar participacion", w, async () => {
            ok(200, await app.call("PATCH", `/api/v1/participaciongastos/${shareId}`, w.ana, { amountInCents: 600 }));
        });
        await assertFresh(app, "borrar participacion", w, async () => {
            ok(204, await app.call("DELETE", `/api/v1/participaciongastos/${shareId}`, w.ana));
        });
    });
});

void test("R7: tras una liquidacion y tras saldar una deuda las vistas son frescas", async () => {
    await withCachedApp({}, async (app) => {
        const w = await world(app);
        await w.expense("Despensa", 1000);
        const body = (amountInCents: number) => ({
            groupId: w.group.id,
            fromUserId: w.beto.user.id,
            toUserId: w.ana.user.id,
            amountInCents,
        });
        await assertFresh(app, "saldar", w, async () => {
            ok(201, await app.call("POST", "/api/v1/liquidaciones/saldar", w.beto, body(100)));
        });
        await assertFresh(
            app,
            "crear liquidacion",
            w,
            async () => {
                ok(201, await app.call("POST", "/api/v1/liquidaciones", w.beto, body(50)));
            },
            { changes: false },
        );
    });
});

void test("R7: tras un prestamo, un abono y su liquidacion las vistas son frescas", async () => {
    await withCachedApp({}, async (app) => {
        const w = await world(app);
        let loanId = "";
        await assertFresh(app, "prestamo", w, async () => {
            loanId = await w.loan(800);
        });
        await assertFresh(app, "abono", w, async () => {
            ok(201, await app.call("POST", `/api/v1/prestamos/${loanId}/abonos`, w.beto, { amountInCents: 300 }));
        });
        await assertFresh(
            app,
            "liquidar prestamo",
            w,
            async () => {
                ok(200, await app.call("POST", `/api/v1/prestamos/${loanId}/liquidar`, w.ana, {}));
            },
            { changes: false },
        );
    });
});

void test("R7: tras el alta y la baja de un miembro las vistas son frescas", async () => {
    await withCachedApp({}, async (app) => {
        const w = await world(app);
        await assertFresh(app, "alta de miembro", w, async () => {
            await joinByInvitation(
                (path, body) => app.call("POST", path, w.ana, body),
                (path, body) => app.call("POST", path, w.carla, body),
                w.group.id,
            );
        });
        await assertFresh(app, "baja de miembro", w, async () => {
            ok(204, await app.call("DELETE", `/api/v1/grupohogares/${w.group.id}/miembros/${w.carla.user.id}`, w.ana));
        });
    });
});

void test("R7: tras la baja del hogar sus vistas dejan de existir (404 a sus miembros)", async () => {
    await withCachedApp({}, async (app) => {
        const w = await world(app);
        await w.warm();
        ok(204, await app.call("DELETE", `/api/v1/grupohogares/${w.group.id}`, w.ana));
        for (const view of ["balance", "balances", "deudas", "libreta"]) {
            const reply = await app.call("GET", `/api/v1/grupos/${w.group.id}/${view}`, w.ana);
            assert.equal(reply.status, 404, view);
        }
    });
});

void test("R7: escribir en un hogar no invalida el de otro", async () => {
    await withCachedApp({}, async (app) => {
        const w = await world(app);
        await httpViews(app, w.other.id, w.beto);
        const loads = app.crossBalances.calls.findByGroup;
        await w.expense("Solo del primer hogar");
        await httpViews(app, w.other.id, w.beto);
        assert.equal(app.crossBalances.calls.findByGroup, loads);
    });
});

void test("R8: un gasto cuya transaccion revierte no deja datos sin confirmar en las vistas", async () => {
    let fail = false;
    await withCachedApp(
        {
            overrides: {
                eventSinks: [{ onRecorded: () => (fail ? Promise.reject(new Error("sink roto")) : Promise.resolve()) }],
            },
        },
        async (app) => {
            const w = await world(app);
            await w.expense("Confirmado");
            await w.warm();
            const before = await httpViews(app, w.group.id, w.ana);
            fail = true;
            const original = console.error;
            console.error = () => undefined;
            try {
                const reply = await app.call("POST", "/api/v1/gastos", w.ana, {
                    groupId: w.group.id,
                    categoryId: w.categoryId,
                    description: "Revertido",
                    amountInCents: 4000,
                    split: [{ userId: w.ana.user.id, amountInCents: 4000 }],
                });
                assert.equal(reply.status, 500);
            } finally {
                console.error = original;
                fail = false;
            }
            const after = await httpViews(app, w.group.id, w.ana);
            assert.deepEqual(after, before);
            assert.deepEqual(after, await directViews(app, w.group.id));
        },
    );
});

void test("R7: la carrera entre una lectura lenta y una escritura no deja la vista vieja", async () => {
    await withCachedApp({}, async (app) => {
        const w = await world(app);
        await w.expense("Inicial", 1000);
        let release: () => void = () => undefined;
        const gate = new Promise<void>((resolve) => {
            release = resolve;
        });
        const state = { blocked: false };
        app.expenses.intercept(async (method) => {
            if (method !== "listByGroup" || state.blocked) return;
            state.blocked = true;
            await gate;
        });
        const slow = app.call("GET", `/api/v1/grupos/${w.group.id}/libreta?limit=100`, w.ana);
        while (!state.blocked) await new Promise<void>((resolve) => setTimeout(resolve, 5));
        await w.expense("Durante la lectura", 2000);
        release();
        assert.equal((await slow).status, 200);
        const after = await httpViews(app, w.group.id, w.ana);
        assert.deepEqual(after, await directViews(app, w.group.id));
        assert.equal((after.libreta as unknown[]).length, 2);
    });
});
