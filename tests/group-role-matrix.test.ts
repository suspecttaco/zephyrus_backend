import { test } from "node:test";
import assert from "node:assert/strict";
import { GroupRole } from "../src/domain/enums.js";
import { withEntities } from "./support/entities-support.js";
import type { Actor, EntitiesApp, Reply } from "./support/entities-support.js";

const { READER, MEMBER, GROUP_ADMIN } = GroupRole;

async function world(app: EntitiesApp, role: GroupRole) {
    const owner = await app.actor();
    const peer = await app.actor();
    const spare = await app.actor();
    const actor = await app.actor();
    const group = await app.seedGroup(owner.user, [
        [peer.user, MEMBER],
        [actor.user, role],
    ]);
    const categoryId = await app.firstCategoryId();
    const foreignExpense = await app.seedExpense({ group, paidBy: owner.user, amountInCents: 1000 });
    const ownExpense = await app.seedExpense({ group, paidBy: actor.user, amountInCents: 1000 });
    const foreignShare = await app.seedExpense({
        group,
        paidBy: owner.user,
        amountInCents: 1000,
        split: [[peer.user, 300]],
    });
    const ownShare = await app.seedExpense({
        group,
        paidBy: owner.user,
        amountInCents: 1000,
        split: [[actor.user, 300]],
    });
    const shareOf = async (expenseId: string) =>
        (await app.repos.expenseParticipationRepository.findByExpense(expenseId))[0].id;
    return {
        owner,
        peer,
        spare,
        actor,
        group,
        categoryId,
        foreignExpense,
        ownExpense,
        foreignShareId: await shareOf(foreignShare.id),
        ownShareId: await shareOf(ownShare.id),
        foreignSettlement: await app.seedSettlement({ group, from: owner.user, to: peer.user }),
        ownSettlement: await app.seedSettlement({ group, from: actor.user, to: peer.user }),
    };
}

type World = Awaited<ReturnType<typeof world>>;

interface Scenario {
    name: string;
    send: (app: EntitiesApp, w: World, who: Actor) => Promise<Reply>;
    expected: Record<GroupRole, number>;
}

const expense = (w: World, overrides: Record<string, unknown> = {}) => ({
    groupId: w.group.id,
    categoryId: w.categoryId,
    description: "x",
    amountInCents: 100,
    split: [{ userId: w.actor.user.id, amountInCents: 100 }],
    ...overrides,
});

const SCENARIOS: Scenario[] = [
    {
        name: "ver el hogar",
        send: (a, w, u) => a.call("GET", `/api/v1/grupohogares/${w.group.id}`, u),
        expected: { READER: 200, MEMBER: 200, GROUP_ADMIN: 200 },
    },
    {
        name: "editar el hogar",
        send: (a, w, u) => a.call("PATCH", `/api/v1/grupohogares/${w.group.id}`, u, { name: "N" }),
        expected: { READER: 403, MEMBER: 403, GROUP_ADMIN: 200 },
    },
    {
        name: "borrar el hogar",
        send: (a, w, u) => a.call("DELETE", `/api/v1/grupohogares/${w.group.id}`, u),
        expected: { READER: 403, MEMBER: 403, GROUP_ADMIN: 409 },
    },
    {
        name: "listar miembros",
        send: (a, w, u) => a.call("GET", `/api/v1/grupohogares/${w.group.id}/miembros`, u),
        expected: { READER: 200, MEMBER: 200, GROUP_ADMIN: 200 },
    },
    {
        name: "agregar un miembro",
        send: (a, w, u) =>
            a.call("POST", `/api/v1/grupohogares/${w.group.id}/miembros`, u, { userId: w.spare.user.id }),
        expected: { READER: 403, MEMBER: 403, GROUP_ADMIN: 201 },
    },
    {
        name: "cambiar el rol de un miembro",
        send: (a, w, u) =>
            a.call("PATCH", `/api/v1/grupohogares/${w.group.id}/miembros/${w.owner.user.id}`, u, { role: GROUP_ADMIN }),
        expected: { READER: 403, MEMBER: 403, GROUP_ADMIN: 200 },
    },
    {
        name: "quitar a otro miembro",
        send: (a, w, u) => a.call("DELETE", `/api/v1/grupohogares/${w.group.id}/miembros/${w.owner.user.id}`, u),
        expected: { READER: 403, MEMBER: 403, GROUP_ADMIN: 409 },
    },
    {
        name: "ver un gasto",
        send: (a, w, u) => a.call("GET", `/api/v1/gastos/${w.foreignExpense.id}`, u),
        expected: { READER: 200, MEMBER: 200, GROUP_ADMIN: 200 },
    },
    {
        name: "crear un gasto propio",
        send: (a, w, u) => a.call("POST", "/api/v1/gastos", u, expense(w)),
        expected: { READER: 403, MEMBER: 201, GROUP_ADMIN: 201 },
    },
    {
        name: "crear un gasto con otro pagador",
        send: (a, w, u) =>
            a.call(
                "POST",
                "/api/v1/gastos",
                u,
                expense(w, { paidBy: w.owner.user.id, split: [{ userId: w.owner.user.id, amountInCents: 100 }] }),
            ),
        expected: { READER: 403, MEMBER: 403, GROUP_ADMIN: 201 },
    },
    {
        name: "editar un gasto ajeno",
        send: (a, w, u) => a.call("PATCH", `/api/v1/gastos/${w.foreignExpense.id}`, u, { description: "y" }),
        expected: { READER: 403, MEMBER: 403, GROUP_ADMIN: 200 },
    },
    {
        name: "editar un gasto propio",
        send: (a, w, u) => a.call("PATCH", `/api/v1/gastos/${w.ownExpense.id}`, u, { description: "y" }),
        expected: { READER: 403, MEMBER: 200, GROUP_ADMIN: 200 },
    },
    {
        name: "borrar un gasto ajeno",
        send: (a, w, u) => a.call("DELETE", `/api/v1/gastos/${w.foreignExpense.id}`, u),
        expected: { READER: 403, MEMBER: 403, GROUP_ADMIN: 204 },
    },
    {
        name: "borrar un gasto propio",
        send: (a, w, u) => a.call("DELETE", `/api/v1/gastos/${w.ownExpense.id}`, u),
        expected: { READER: 403, MEMBER: 204, GROUP_ADMIN: 204 },
    },
    {
        name: "ver una participación",
        send: (a, w, u) => a.call("GET", `/api/v1/participaciongastos/${w.foreignShareId}`, u),
        expected: { READER: 200, MEMBER: 200, GROUP_ADMIN: 200 },
    },
    {
        name: "agregarse a un gasto ajeno",
        send: (a, w, u) =>
            a.call("POST", "/api/v1/participaciongastos", u, {
                expenseId: w.foreignExpense.id,
                userId: w.actor.user.id,
                amountInCents: 100,
            }),
        expected: { READER: 403, MEMBER: 201, GROUP_ADMIN: 201 },
    },
    {
        name: "asignar a otro en un gasto ajeno",
        send: (a, w, u) =>
            a.call("POST", "/api/v1/participaciongastos", u, {
                expenseId: w.foreignExpense.id,
                userId: w.peer.user.id,
                amountInCents: 100,
            }),
        expected: { READER: 403, MEMBER: 403, GROUP_ADMIN: 201 },
    },
    {
        name: "asignar a otro en un gasto propio",
        send: (a, w, u) =>
            a.call("POST", "/api/v1/participaciongastos", u, {
                expenseId: w.ownExpense.id,
                userId: w.peer.user.id,
                amountInCents: 100,
            }),
        expected: { READER: 403, MEMBER: 201, GROUP_ADMIN: 201 },
    },
    {
        name: "editar la participación de otro",
        send: (a, w, u) =>
            a.call("PATCH", `/api/v1/participaciongastos/${w.foreignShareId}`, u, { amountInCents: 200 }),
        expected: { READER: 403, MEMBER: 403, GROUP_ADMIN: 200 },
    },
    {
        name: "editar la participación propia",
        send: (a, w, u) => a.call("PATCH", `/api/v1/participaciongastos/${w.ownShareId}`, u, { amountInCents: 200 }),
        expected: { READER: 403, MEMBER: 200, GROUP_ADMIN: 200 },
    },
    {
        name: "borrar la participación de otro",
        send: (a, w, u) => a.call("DELETE", `/api/v1/participaciongastos/${w.foreignShareId}`, u),
        expected: { READER: 403, MEMBER: 403, GROUP_ADMIN: 204 },
    },
    {
        name: "borrar la participación propia",
        send: (a, w, u) => a.call("DELETE", `/api/v1/participaciongastos/${w.ownShareId}`, u),
        expected: { READER: 403, MEMBER: 204, GROUP_ADMIN: 204 },
    },
    {
        name: "ver una liquidación",
        send: (a, w, u) => a.call("GET", `/api/v1/liquidacionpagos/${w.foreignSettlement.id}`, u),
        expected: { READER: 200, MEMBER: 200, GROUP_ADMIN: 200 },
    },
    {
        name: "crear una liquidación como deudor",
        send: (a, w, u) =>
            a.call("POST", "/api/v1/liquidacionpagos", u, {
                groupId: w.group.id,
                fromUserId: w.actor.user.id,
                toUserId: w.peer.user.id,
                amountInCents: 5,
            }),
        expected: { READER: 403, MEMBER: 201, GROUP_ADMIN: 201 },
    },
    {
        name: "crear una liquidación de otro deudor",
        send: (a, w, u) =>
            a.call("POST", "/api/v1/liquidacionpagos", u, {
                groupId: w.group.id,
                fromUserId: w.peer.user.id,
                toUserId: w.actor.user.id,
                amountInCents: 5,
            }),
        expected: { READER: 403, MEMBER: 403, GROUP_ADMIN: 201 },
    },
    {
        name: "editar una liquidación ajena",
        send: (a, w, u) => a.call("PATCH", `/api/v1/liquidacionpagos/${w.foreignSettlement.id}`, u, { notes: "n" }),
        expected: { READER: 403, MEMBER: 403, GROUP_ADMIN: 200 },
    },
    {
        name: "editar una liquidación propia",
        send: (a, w, u) => a.call("PATCH", `/api/v1/liquidacionpagos/${w.ownSettlement.id}`, u, { notes: "n" }),
        expected: { READER: 403, MEMBER: 200, GROUP_ADMIN: 200 },
    },
    {
        name: "borrar una liquidación ajena",
        send: (a, w, u) => a.call("DELETE", `/api/v1/liquidacionpagos/${w.foreignSettlement.id}`, u),
        expected: { READER: 403, MEMBER: 403, GROUP_ADMIN: 204 },
    },
    {
        name: "borrar una liquidación propia",
        send: (a, w, u) => a.call("DELETE", `/api/v1/liquidacionpagos/${w.ownSettlement.id}`, u),
        expected: { READER: 403, MEMBER: 204, GROUP_ADMIN: 204 },
    },
];

for (const role of [READER, MEMBER, GROUP_ADMIN]) {
    void test(`matriz por rol de hogar ${role}: cada acción sobre cada recurso responde lo previsto`, async () => {
        await withEntities(async (app) => {
            const failures: string[] = [];
            for (const scenario of SCENARIOS) {
                const w = await world(app, role);
                const reply = await scenario.send(app, w, w.actor);
                if (reply.status !== scenario.expected[role]) {
                    failures.push(
                        `${scenario.name}: ${String(reply.status)} en lugar de ${String(scenario.expected[role])}`,
                    );
                }
            }
            assert.deepEqual(failures, []);
        });
    });
}
