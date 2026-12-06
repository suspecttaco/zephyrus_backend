import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { DataSource } from "typeorm";
import { Expense } from "../../src/domain/entities/expense.js";
import { Group } from "../../src/domain/entities/group.js";
import { GroupMembership } from "../../src/domain/entities/group-membership.js";
import { GroupRole } from "../../src/domain/enums.js";
import { openParityApi, PARITY_IDS } from "../contracts/entities-http-parity.js";
import type { ParityApi } from "../contracts/entities-http-parity.js";
import { testFolio } from "../support/folio.js";
import { createPostgresBackend, openTestDataSource } from "./postgres-test-support.js";

let dataSource: DataSource;

before(async () => {
    dataSource = await openTestDataSource();
});

after(async () => {
    await dataSource.destroy();
});

const sorted = (replies: { status: number }[]): number[] => replies.map((reply) => reply.status).sort();

async function world(): Promise<{ api: ParityApi; groupId: string; expenseId: string; categoryId: string }> {
    const backend = await createPostgresBackend(dataSource);
    const api = await openParityApi(backend);
    const { repos } = backend;
    const group = Group.create({ id: randomUUID(), name: "Casa", createdBy: PARITY_IDS.ana });
    await repos.groupRepository.save(group);
    for (const [userId, role] of [
        [PARITY_IDS.ana, GroupRole.GROUP_ADMIN],
        [PARITY_IDS.beto, GroupRole.MEMBER],
        [PARITY_IDS.carla, GroupRole.MEMBER],
        [PARITY_IDS.lector, GroupRole.MEMBER],
    ] as const) {
        await repos.groupMembershipRepository.save(new GroupMembership({ groupId: group.id, userId, role }));
    }
    const categoryId = (await repos.expenseCategoryRepository.list({ page: 1, limit: 1 })).items[0].id;
    const expense = Expense.create({
        id: randomUUID(),
        groupId: group.id,
        folio: testFolio(),
        paidBy: PARITY_IDS.beto,
        categoryId,
        description: "Compra",
        amountInCents: 1_000,
    });
    await repos.expenseRepository.save(expense);
    return { api, groupId: group.id, expenseId: expense.id, categoryId };
}

const body = (groupId: string, debtorId: string, amountInCents: number, expenseId: string) => ({
    groupId,
    debtorId,
    concept: "x",
    amountInCents,
    source: { type: "EXPENSE", expenseId },
});

void test("R15: en Postgres dos altas que exceden la capacidad del gasto dan un 201 y un 409", async () => {
    const { api, groupId, expenseId } = await world();
    try {
        const replies = await Promise.all([
            api.call("POST", "/api/v1/deudas-hogar", "beto", body(groupId, PARITY_IDS.carla, 600, expenseId)),
            api.call("POST", "/api/v1/deudas-hogar", "beto", body(groupId, PARITY_IDS.lector, 600, expenseId)),
        ]);
        assert.deepEqual(sorted(replies), [201, 409]);
    } finally {
        await api.close();
    }
});

void test("R15: en Postgres dos cobros que exceden el saldo dan un 201 y un 409 y el saldo cruzado queda exacto", async () => {
    const { api, groupId, expenseId } = await world();
    try {
        const created = await api.call(
            "POST",
            "/api/v1/deudas-hogar",
            "beto",
            body(groupId, PARITY_IDS.carla, 500, expenseId),
        );
        assert.equal(created.status, 201);
        const id = String(created.raw.id);
        const replies = await Promise.all([
            api.call("POST", `/api/v1/deudas-hogar/${id}/cobros`, "beto", { amountInCents: 300 }),
            api.call("POST", `/api/v1/deudas-hogar/${id}/cobros`, "beto", { amountInCents: 300 }),
        ]);
        assert.deepEqual(sorted(replies), [201, 409]);
        const detail = await api.call("GET", `/api/v1/deudas-hogar/${id}`, "beto");
        assert.equal(detail.raw.collectedInCents, 300);
        const lines = await api.call("GET", `/api/v1/grupos/${groupId}/deudas`, "ana");
        assert.deepEqual(
            (lines.raw.data as { amountInCents: number }[]).map((row) => row.amountInCents),
            [200],
        );
    } finally {
        await api.close();
    }
});

void test("R15: en Postgres cobro y anulacion simultaneos dejan un solo ganador coherente con el saldo", async () => {
    const { api, groupId, expenseId } = await world();
    try {
        const created = await api.call(
            "POST",
            "/api/v1/deudas-hogar",
            "beto",
            body(groupId, PARITY_IDS.carla, 500, expenseId),
        );
        const id = String(created.raw.id);
        const [collected, cancelled] = await Promise.all([
            api.call("POST", `/api/v1/deudas-hogar/${id}/cobros`, "beto", { amountInCents: 100 }),
            api.call("POST", `/api/v1/deudas-hogar/${id}/anular`, "beto", {}),
        ]);
        assert.equal([collected.status, cancelled.status].filter((status) => status === 409).length, 1);
        const detail = (await api.call("GET", `/api/v1/deudas-hogar/${id}`, "beto")).raw;
        const lines = (await api.call("GET", `/api/v1/grupos/${groupId}/deudas`, "ana")).raw.data as {
            amountInCents: number;
        }[];
        if (detail.status === "CANCELLED") assert.deepEqual(lines, []);
        else
            assert.deepEqual(
                lines.map((row) => row.amountInCents),
                [400],
            );
    } finally {
        await api.close();
    }
});

void test("R16: en Postgres la misma Idempotency-Key en paralelo produce una sola deuda", async () => {
    const { api, groupId, expenseId } = await world();
    try {
        const headers = { "Idempotency-Key": "paralela-pg-1234" };
        const payload = body(groupId, PARITY_IDS.carla, 200, expenseId);
        const replies = await Promise.all(
            [1, 2, 3].map(() => api.call("POST", "/api/v1/deudas-hogar", "beto", payload, headers)),
        );
        assert.deepEqual(sorted(replies), [200, 200, 201]);
        const list = await api.call("GET", `/api/v1/deudas-hogar?grupo=${groupId}`, "beto");
        assert.equal(list.raw.total, 1);
    } finally {
        await api.close();
    }
});
