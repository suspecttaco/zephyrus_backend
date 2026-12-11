import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import type { DataSource } from "typeorm";
import { UpdateUserPreferences } from "../../src/application/use-cases/preferences/update-user-preferences.js";
import { DeleteUser } from "../../src/application/use-cases/users/delete-user.js";
import { User } from "../../src/domain/entities/user.js";
import { UserRole } from "../../src/domain/enums.js";
import { NotFoundError } from "../../src/domain/errors.js";
import { DEMO_USER_ID } from "../contracts/fixtures.js";
import { createPostgresBackend, openTestDataSource } from "./postgres-test-support.js";

let dataSource: DataSource;

before(async () => {
    dataSource = await openTestDataSource();
});

after(async () => {
    await dataSource.destroy();
});

const T0 = new Date("2026-12-10T18:00:00.000Z");
const memberContext = { ownerUserId: DEMO_USER_ID, role: UserRole.MEMBER };

async function fresh() {
    const { repos } = await createPostgresBackend(dataSource);
    const update = new UpdateUserPreferences(repos.userPreferencesRepository, repos.unitOfWork, undefined, () => T0);
    return { repos, update };
}

void test("R14: PATCH simultáneos de claves distintas sin fila previa conservan todos los cambios", async () => {
    for (let round = 0; round < 5; round += 1) {
        const { repos, update } = await fresh();
        await Promise.all([
            update.execute({ context: memberContext, userId: DEMO_USER_ID, changes: { currency: "USD" } }),
            update.execute({ context: memberContext, userId: DEMO_USER_ID, changes: { theme: "DARK" } }),
            update.execute({ context: memberContext, userId: DEMO_USER_ID, changes: { locale: "en-US" } }),
        ]);
        assert.deepEqual((await repos.userPreferencesRepository.findByUser(DEMO_USER_ID)).explicit, {
            currency: "USD",
            theme: "DARK",
            locale: "en-US",
        });
    }
});

void test("R14: con fila previa los PATCH simultáneos tampoco pierden actualizaciones", async () => {
    const { repos, update } = await fresh();
    await update.execute({ context: memberContext, userId: DEMO_USER_ID, changes: { currency: "EUR" } });
    await Promise.all([
        update.execute({ context: memberContext, userId: DEMO_USER_ID, changes: { theme: "SYSTEM" } }),
        update.execute({ context: memberContext, userId: DEMO_USER_ID, changes: { locale: "pt-BR" } }),
    ]);
    assert.deepEqual((await repos.userPreferencesRepository.findByUser(DEMO_USER_ID)).explicit, {
        currency: "EUR",
        theme: "SYSTEM",
        locale: "pt-BR",
    });
});

void test("R14: un PATCH concurrente con la baja del usuario termina en 200 con borrado completo o en 404, sin fila huérfana", async () => {
    for (let round = 0; round < 8; round += 1) {
        const { repos, update } = await fresh();
        const admin = User.create({
            id: "33333333-3333-4333-8333-333333333333",
            email: "admin@example.test",
            passwordHash: "opaque-hash",
            name: "Admin",
            role: UserRole.HOUSEHOLD_ADMIN,
        });
        await repos.userRepository.save(admin);
        const remove = new DeleteUser(
            {
                users: repos.userRepository,
                accounts: repos.accountRepository,
                contacts: repos.contactRepository,
                groups: repos.groupRepository,
                memberships: repos.groupMembershipRepository,
                expenses: repos.expenseRepository,
                participations: repos.expenseParticipationRepository,
                settlements: repos.settlementRepository,
                sessions: repos.refreshSessionRepository,
                preferences: repos.userPreferencesRepository,
            },
            repos.unitOfWork,
        );
        await dataSource.query(`DELETE FROM miembros_grupo`);
        await dataSource.query(`DELETE FROM grupos_hogar`);
        const [patched, deleted] = await Promise.allSettled([
            update.execute({ context: memberContext, userId: DEMO_USER_ID, changes: { currency: "USD" } }),
            remove.execute({ context: { ownerUserId: admin.id, role: admin.role }, userId: DEMO_USER_ID }),
        ]);
        assert.equal(deleted.status, "fulfilled", JSON.stringify(deleted));
        if (patched.status === "rejected") assert.ok(patched.reason instanceof NotFoundError, String(patched.reason));
        const orphans = await dataSource.query<unknown[]>(`SELECT 1 FROM preferencias_usuario WHERE user_id = $1`, [
            DEMO_USER_ID,
        ]);
        assert.equal(orphans.length, 0);
        assert.equal(await repos.userRepository.findById(DEMO_USER_ID), null);
    }
});
