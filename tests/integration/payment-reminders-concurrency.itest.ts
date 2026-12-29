import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import type { DataSource } from "typeorm";
import { todayIn } from "../../src/application/business-date.js";
import { civilToIso } from "../../src/domain/civil-date.js";
import { Group } from "../../src/domain/entities/group.js";
import { GroupMembership } from "../../src/domain/entities/group-membership.js";
import { GroupRole } from "../../src/domain/enums.js";
import { DEFAULT_TIME_ZONE } from "../../src/domain/time-zone-catalog.js";
import { openParityApi, PARITY_IDS } from "../contracts/entities-http-parity.js";
import { remindUser, reminderDeps } from "../support/payment-reminders.js";
import { createPostgresBackend, openTestDataSource } from "./postgres-test-support.js";

let dataSource: DataSource;

before(async () => {
    dataSource = await openTestDataSource();
});

after(async () => {
    await dataSource.destroy();
});

async function world() {
    const backend = await createPostgresBackend(dataSource);
    const api = await openParityApi(backend);
    const { repos } = backend;
    const group = Group.create({ id: randomUUID(), name: "Casa", createdBy: PARITY_IDS.ana });
    await repos.groupRepository.save(group);
    for (const [userId, role] of [
        [PARITY_IDS.ana, GroupRole.GROUP_ADMIN],
        [PARITY_IDS.beto, GroupRole.MEMBER],
        [PARITY_IDS.carla, GroupRole.MEMBER],
    ] as const) {
        await repos.groupMembershipRepository.save(new GroupMembership({ groupId: group.id, userId, role }));
    }
    const categoryId = (await repos.expenseCategoryRepository.list({ page: 1, limit: 1 })).items[0].id;
    const today = civilToIso(todayIn(new Date(), DEFAULT_TIME_ZONE));
    const created = await api.call("POST", "/api/v1/deudas-hogar", "beto", {
        groupId: group.id,
        debtorId: PARITY_IDS.carla,
        concept: "Super",
        amountInCents: 500,
        source: { type: "NEW_EXPENSE", categoryId, description: "Super", spentInCents: 900 },
        dueDate: today,
    });
    assert.equal(created.status, 201, JSON.stringify(created.body));
    return { api, repos, today, debtId: String(created.raw.id) };
}

function gate() {
    let open: () => void = () => undefined;
    const promise = new Promise<void>((resolve) => {
        open = resolve;
    });
    return { promise, open };
}

async function lockWaiters(): Promise<number> {
    const [{ total }] = await dataSource.query<{ total: string }[]>(
        `SELECT count(*) AS total FROM pg_stat_activity
         WHERE datname = current_database() AND wait_event_type = 'Lock'`,
    );
    return Number(total);
}

void test("N65 R14, R16: el barrido y un cobro de la misma deuda del hogar no se interbloquean", async () => {
    const { api, repos, debtId } = await world();
    try {
        const notifications = repos.notificationRepository;
        const original = notifications.createMany.bind(notifications);
        const held = gate();
        const release = gate();
        let inserts = 0;
        // El barrido se detiene con sus bloqueos tomados; el cobro arranca y avanza hasta chocar con ellos.
        notifications.createMany = async (batch) => {
            inserts += 1;
            if (inserts === 1) {
                held.open();
                await release.promise;
            }
            return original(batch);
        };
        const sweep = remindUser(reminderDeps(repos), { userId: PARITY_IDS.carla });
        await held.promise;
        const collection = api.call("POST", `/api/v1/deudas-hogar/${debtId}/cobros`, "beto", { amountInCents: 100 });
        for (let tries = 0; tries < 200 && (await lockWaiters()) === 0; tries += 1) await sleep(10);
        assert.ok((await lockWaiters()) > 0, "el cobro debe estar esperando");
        release.open();
        const [outcome, reply] = await Promise.all([sweep, collection]);
        notifications.createMany = original;
        assert.deepEqual(outcome, { outcome: "ack" });
        assert.equal(reply.status, 201, JSON.stringify(reply.body));
        // Un interbloqueo se reintentaría solo: se delata por una inserción de más.
        assert.equal(inserts, 2);
    } finally {
        await api.close();
    }
});

void test("N65 R12: cambiar la fecha a la vez que se salda no pierde el cobro", async () => {
    const { api, repos, today, debtId } = await world();
    try {
        const path = `/api/v1/deudas-hogar/${debtId}`;
        const [patched, collected] = await Promise.all([
            api.call("PATCH", `${path}/vencimiento`, "beto", { dueDate: null }),
            api.call("POST", `${path}/cobros`, "beto", { amountInCents: 500 }),
        ]);
        assert.equal(collected.status, 201, JSON.stringify(collected.body));
        assert.ok([200, 409].includes(patched.status), JSON.stringify(patched.body));
        const stored = await repos.householdDebtRepository.findById(debtId);
        assert.equal(stored?.status, "SETTLED");
        assert.equal(stored.collectedInCents, 500);
        assert.equal(
            stored.dueDate === null ? null : civilToIso(stored.dueDate),
            patched.status === 200 ? null : today,
        );
    } finally {
        await api.close();
    }
});

void test("N65 R12: en una deuda personal, fecha y cobro simultáneos quedan ambos", async () => {
    const { api, repos, today } = await world();
    try {
        const id = async (path: string, body: unknown) => {
            const reply = await api.call("POST", `/api/v1/${path}`, "beto", body);
            assert.equal(reply.status, 201, JSON.stringify(reply.body));
            return String(reply.raw.id);
        };
        const accountId = await id("cuentas", { name: "Banco", type: "DEBIT" });
        const contactId = await id("contactos", { name: "Primo" });
        await id(`cuentas/${accountId}/movimientos`, { type: "INCOME", amountInCents: 900, description: "saldo" });
        const debtId = await id("deudas-personales", {
            contactId,
            concept: "Cena",
            amountInCents: 500,
            source: { type: "NEW_EXPENSE", accountId, spentInCents: 500, description: "Cena" },
        });
        const path = `/api/v1/deudas-personales/${debtId}`;
        const [patched, collected] = await Promise.all([
            api.call("PATCH", `${path}/vencimiento`, "beto", { dueDate: today }),
            api.call("POST", `${path}/cobros`, "beto", { amountInCents: 200, accountId }),
        ]);
        assert.equal(patched.status, 200, JSON.stringify(patched.body));
        assert.equal(collected.status, 201, JSON.stringify(collected.body));
        const stored = await repos.personalDebtRepository.findById(debtId);
        assert.equal(stored?.collectedInCents, 200);
        assert.equal(stored.dueDate === null ? null : civilToIso(stored.dueDate), today);
    } finally {
        await api.close();
    }
});
