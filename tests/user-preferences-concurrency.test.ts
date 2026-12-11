import { test } from "node:test";
import assert from "node:assert/strict";
import { DeleteUser } from "../src/application/use-cases/users/delete-user.js";
import { UpdateUserPreferences } from "../src/application/use-cases/preferences/update-user-preferences.js";
import { UserRole } from "../src/domain/enums.js";
import { NotFoundError } from "../src/domain/errors.js";
import { createMemoryRepositories } from "../src/infrastructure/memory/index.js";
import { makeUser } from "./support/auth-support.js";
import { withPreferencesWorld } from "./support/user-preferences-http.js";

void test("R14: dos PATCH simultáneos de claves distintas sin fila previa conservan ambos cambios", async () => {
    await withPreferencesWorld(async (world) => {
        const id = world.ana.user.id;
        const [a, b, c] = await Promise.all([
            world.patch(world.ana, id, { currency: "USD" }),
            world.patch(world.ana, id, { theme: "DARK" }),
            world.patch(world.ana, id, { locale: "en-US" }),
        ]);
        assert.deepEqual([a.status, b.status, c.status], [200, 200, 200]);
        const final = (await world.mine(world.ana)).body;
        assert.equal(final.currency, "USD");
        assert.equal(final.theme, "DARK");
        assert.equal(final.locale, "en-US");
    });
});

void test("R14: con fila previa, PATCH simultáneos de claves distintas tampoco pierden actualizaciones y dejan un evento por cambio", async () => {
    await withPreferencesWorld(async (world, app) => {
        await world.set(world.ana, { currency: "EUR" });
        world.advance(1000);
        const id = world.ana.user.id;
        const replies = await Promise.all([
            world.patch(world.ana, id, { theme: "SYSTEM" }),
            world.patch(world.ana, id, { locale: "pt-BR" }),
        ]);
        assert.deepEqual(
            replies.map((reply) => reply.status),
            [200, 200],
        );
        const final = (await world.mine(world.ana)).body;
        assert.deepEqual([final.currency, final.theme, final.locale], ["EUR", "SYSTEM", "pt-BR"]);
        assert.equal((await app.repos.eventRepository.readAfter(0, 100)).length, 3);
    });
});

void test("R14: un PATCH concurrente con la baja del usuario termina en 200 con borrado completo o en 404, sin fila huérfana", async () => {
    for (let round = 0; round < 10; round += 1) {
        const repos = createMemoryRepositories({ seedCatalog: false });
        const admin = makeUser({ role: UserRole.HOUSEHOLD_ADMIN });
        const target = makeUser({ role: UserRole.MEMBER });
        await repos.userRepository.save(admin);
        await repos.userRepository.save(target);
        const update = new UpdateUserPreferences(repos.userPreferencesRepository, repos.unitOfWork);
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
                preferences: repos.userPreferencesRepository,
            },
            repos.unitOfWork,
        );
        const patch = update.execute({
            context: { ownerUserId: target.id, role: target.role },
            userId: target.id,
            changes: { currency: "USD" },
        });
        const deletion = remove.execute({ context: { ownerUserId: admin.id, role: admin.role }, userId: target.id });
        const [patched, deleted] = await Promise.allSettled([patch, deletion]);
        assert.equal(deleted.status, "fulfilled");
        if (patched.status === "rejected") assert.ok(patched.reason instanceof NotFoundError);
        assert.equal(await repos.userRepository.findById(target.id), null);
        assert.deepEqual((await repos.userPreferencesRepository.findByUser(target.id)).explicit, {});
    }
});
