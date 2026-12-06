import { test } from "node:test";
import assert from "node:assert/strict";
import { DeleteGroup } from "../src/application/use-cases/groups/delete-group.js";
import { UserRole } from "../src/domain/enums.js";
import { BusinessConflictError } from "../src/domain/errors.js";
import { createMemoryRepositories } from "../src/infrastructure/memory/index.js";
import { DEMO_GROUP_ID, DEMO_USER_ID, seedFixtures } from "./contracts/fixtures.js";
import { errorCode } from "./support/entities-support.js";
import type { Body } from "./support/entities-support.js";
import { withHouseholdDebtWorld } from "./support/household-debt-http.js";
import type { HouseholdDebtWorld } from "./support/household-debt-http.js";

const expensePath = (id: unknown): string => `/api/v1/gastos/${String(id)}`;

async function debtOnExistingExpense(w: HouseholdDebtWorld, amountInCents = 600): Promise<Body> {
    const expense = await w.app.seedExpense({ group: w.group, paidBy: w.beto.user, amountInCents: 1_000 });
    return w.debt(w.beto, {
        groupId: w.group.id,
        debtorId: w.carla.user.id,
        concept: "x",
        amountInCents,
        source: { type: "EXPENSE", expenseId: expense.id },
    });
}

void test("R14: borrar un gasto con deudas ACTIVE, DISPUTED o SETTLED es 409; con la deuda anulada es 204", async () => {
    await withHouseholdDebtWorld(async (w, app) => {
        const debt = await w.debt();
        const path = expensePath(debt.expenseId);
        const blocked = await app.call("DELETE", path, w.beto);
        assert.equal(blocked.status, 409);
        assert.equal(errorCode(blocked), "conflict");
        await w.dispute(w.carla, String(debt.id));
        assert.equal((await app.call("DELETE", path, w.beto)).status, 409);
        await w.resolve(w.beto, String(debt.id), "KEEP");
        await w.collect(w.beto, String(debt.id), 3_000);
        assert.equal((await w.get(w.beto, String(debt.id))).body.status, "SETTLED");
        assert.equal((await app.call("DELETE", path, w.beto)).status, 409);
        assert.equal((await app.call("GET", path, w.beto)).status, 200);

        const other = await w.debt();
        assert.equal((await w.cancel(w.beto, String(other.id))).status, 200);
        assert.equal((await app.call("DELETE", expensePath(other.expenseId), w.beto)).status, 204);
    });
});

void test("R14: bajar el monto de un gasto por debajo de sus deudas es 409; igualarlas es 200", async () => {
    await withHouseholdDebtWorld(async (w, app) => {
        const debt = await w.debt();
        const path = expensePath(debt.expenseId);
        const patch = (amountInCents: number) =>
            app.call("PATCH", path, w.beto, {
                amountInCents,
                split: [{ userId: w.beto.user.id, amountInCents }],
            });
        assert.equal((await patch(2_999)).status, 409);
        assert.equal((await app.call("GET", path, w.beto)).body.amountInCents, 9_000);
        assert.equal((await patch(3_000)).status, 200);
        assert.equal((await app.call("GET", path, w.beto)).body.amountInCents, 3_000);
    });
});

void test("R14: reemplazar el reparto del gasto de modo que la capacidad quede negativa es 409", async () => {
    await withHouseholdDebtWorld(async (w, app) => {
        const debt = await w.debt();
        const path = expensePath(debt.expenseId);
        const split = (carla: number) => [
            { userId: w.carla.user.id, amountInCents: carla },
            { userId: w.beto.user.id, amountInCents: 9_000 - carla },
        ];
        assert.equal((await app.call("PATCH", path, w.beto, { split: split(6_001) })).status, 409);
        assert.equal((await app.call("PATCH", path, w.beto, { split: split(6_000) })).status, 200);
    });
});

void test("R14: crear o editar participaciones ajenas al pagador no puede invadir las deudas", async () => {
    await withHouseholdDebtWorld(async (w, app) => {
        const debt = await debtOnExistingExpense(w);
        const participation = (userId: string, amountInCents: number) =>
            app.call("POST", "/api/v1/participaciongastos", w.beto, {
                expenseId: debt.expenseId,
                userId,
                amountInCents,
            });
        assert.equal((await participation(w.dora.user.id, 401)).status, 409);
        const allowed = await participation(w.dora.user.id, 300);
        assert.equal(allowed.status, 201);
        const edit = (amountInCents: number) =>
            app.call("PATCH", `/api/v1/participaciongastos/${String(allowed.body.id)}`, w.beto, { amountInCents });
        assert.equal((await edit(401)).status, 409);
        assert.equal((await edit(400)).status, 200);
        const own = await participation(w.beto.user.id, 0 + 1);
        assert.equal(own.status, 201, "la participacion del pagador no consume capacidad");
    });
});

void test("R14: quitar a un miembro con deuda ACTIVE o DISPUTED es 409; con deuda saldada o anulada se permite", async () => {
    await withHouseholdDebtWorld(async (w, app) => {
        const debt = await w.debt();
        const remove = (who: typeof w.ana, member: typeof w.carla) =>
            app.call("DELETE", `/api/v1/grupohogares/${w.group.id}/miembros/${member.user.id}`, who);
        assert.equal((await remove(w.ana, w.carla)).status, 409);
        assert.equal((await remove(w.ana, w.beto)).status, 409);
        await w.dispute(w.carla, String(debt.id));
        assert.equal((await remove(w.ana, w.carla)).status, 409);
        assert.equal((await remove(w.carla, w.carla)).status, 409);
        await w.resolve(w.beto, String(debt.id), "KEEP");
        await w.collect(w.beto, String(debt.id), 3_000);
        assert.equal((await remove(w.ana, w.carla)).status, 204);

        const cancelled = await w.debt(w.beto, w.newExpenseBody({ debtorId: w.dora.user.id }));
        await w.cancel(w.beto, String(cancelled.id));
        assert.equal((await remove(w.ana, w.dora)).status, 204);
    });
});

void test("R14: borrar un hogar con deudas abiertas es 409 aunque ya no tenga gastos ni liquidaciones", async () => {
    const repos = createMemoryRepositories({ seedCatalog: false });
    await seedFixtures(repos);
    const build = (open: boolean) =>
        new DeleteGroup(
            repos.groupRepository,
            repos.groupMembershipRepository,
            repos.expenseRepository,
            repos.settlementRepository,
            repos.loanRepository,
            repos.unitOfWork,
            { existsOpenInGroup: () => Promise.resolve(open) },
        );
    const context = { ownerUserId: DEMO_USER_ID, role: UserRole.MEMBER };
    await assert.rejects(build(true).execute({ context, groupId: DEMO_GROUP_ID }), BusinessConflictError);
    assert.notEqual(await repos.groupRepository.findById(DEMO_GROUP_ID), null);
    await build(false).execute({ context, groupId: DEMO_GROUP_ID });
    assert.equal(await repos.groupRepository.findById(DEMO_GROUP_ID), null);
});

void test("R14: borrar un usuario acreedor o deudor de cualquier deuda es 409", async () => {
    await withHouseholdDebtWorld(async (w, app) => {
        const debt = await w.debt();
        const remove = (userId: string) => app.call("DELETE", `/api/v1/usuarios/${userId}`, w.admin);
        assert.equal((await remove(w.carla.user.id)).status, 409);
        assert.equal((await remove(w.beto.user.id)).status, 409);
        await w.cancel(w.beto, String(debt.id));
        assert.equal((await remove(w.carla.user.id)).status, 409);
        assert.equal((await remove(w.ajeno.user.id)).status, 204);
        assert.equal(w.admin.user.role, UserRole.HOUSEHOLD_ADMIN);
    });
});

void test("R17: el hogar admite 200 deudas abiertas y 100 por acreedor; las cerradas liberan lugar", async () => {
    await withHouseholdDebtWorld(async (w) => {
        const tiny = (debtorId: string) => w.newExpenseBody({ amountInCents: 1, debtorId }, { spentInCents: 1 });
        const ids: string[] = [];
        for (let index = 0; index < 100; index += 1) {
            const reply = await w.create(w.beto, tiny(w.carla.user.id));
            assert.equal(reply.status, 201, String(index));
            ids.push(String(reply.body.id));
        }
        assert.equal((await w.create(w.beto, tiny(w.carla.user.id))).status, 409);
        assert.equal((await w.cancel(w.beto, ids[0])).status, 200);
        assert.equal((await w.create(w.beto, tiny(w.carla.user.id))).status, 201);
        for (let index = 0; index < 100; index += 1) {
            assert.equal((await w.create(w.dora, tiny(w.carla.user.id))).status, 201, `dora ${String(index)}`);
        }
        const overHousehold = await w.create(w.carla, tiny(w.beto.user.id));
        assert.equal(overHousehold.status, 409);
        assert.equal(errorCode(overHousehold), "conflict");
        assert.equal((await w.cancel(w.beto, ids[1])).status, 200);
        assert.equal((await w.create(w.carla, tiny(w.beto.user.id))).status, 201);
    });
});
