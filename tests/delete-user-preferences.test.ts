import { test } from "node:test";
import assert from "node:assert/strict";
import { erasureFor } from "./support/account-erasure-support.js";
import { DeleteUser } from "../src/application/use-cases/users/delete-user.js";
import { UpdateUserPreferences } from "../src/application/use-cases/preferences/update-user-preferences.js";
import { Account } from "../src/domain/entities/account.js";
import { AccountType, UserRole } from "../src/domain/enums.js";
import { createMemoryRepositories } from "../src/infrastructure/memory/index.js";
import { makeUser } from "./support/auth-support.js";

async function setup() {
    const repos = createMemoryRepositories({ seedCatalog: false });
    const admin = makeUser({ role: UserRole.HOUSEHOLD_ADMIN });
    const target = makeUser({ role: UserRole.MEMBER });
    await repos.userRepository.save(admin);
    await repos.userRepository.save(target);
    const remove = new DeleteUser(erasureFor(repos));
    const update = new UpdateUserPreferences(repos.userPreferencesRepository, repos.unitOfWork);
    const saveFor = (userId: string) =>
        update.execute({
            context: { ownerUserId: userId, role: UserRole.MEMBER },
            userId,
            changes: { currency: "USD", theme: "DARK", palette: "MARINO" },
        });
    return { repos, admin, target, remove, saveFor };
}

void test("R13, N94 R10: dar de baja al usuario borra su fila de preferencias, paleta incluida, y no la deja recrear con el mismo id", async () => {
    const { repos, admin, target, remove, saveFor } = await setup();
    await saveFor(target.id);
    assert.deepEqual((await repos.userPreferencesRepository.findByUser(target.id)).explicit, {
        currency: "USD",
        theme: "DARK",
        palette: "MARINO",
    });
    await remove.execute({ context: { ownerUserId: admin.id, role: admin.role }, userId: target.id });
    assert.equal((await repos.userRepository.findById(target.id))?.isDeleted(), true);
    const after = await repos.userPreferencesRepository.findByUser(target.id);
    assert.deepEqual(after.explicit, {});
    assert.equal(after.updatedAt, null);
    assert.equal(await repos.userPreferencesRepository.lockForUpdate(target.id), null);
});

void test("R13: las preferencias no cuentan como referencia que bloquee la baja, y otro usuario conserva las suyas", async () => {
    const { repos, admin, target, remove, saveFor } = await setup();
    await saveFor(target.id);
    await saveFor(admin.id);
    await remove.execute({ context: { ownerUserId: admin.id, role: admin.role }, userId: target.id });
    assert.deepEqual((await repos.userPreferencesRepository.findByUser(admin.id)).explicit, {
        currency: "USD",
        theme: "DARK",
        palette: "MARINO",
    });
});

void test("R22: una cuenta propia ya no bloquea la baja y se borra junto con las preferencias", async () => {
    const { repos, admin, target, remove, saveFor } = await setup();
    await saveFor(target.id);
    await repos.accountRepository.save(
        Account.create({ id: crypto.randomUUID(), userId: target.id, name: "Cuenta", type: AccountType.DEBIT }),
    );
    await remove.execute({ context: { ownerUserId: admin.id, role: admin.role }, userId: target.id });
    assert.deepEqual(await repos.accountRepository.findByUser(target.id), []);
    assert.deepEqual((await repos.userPreferencesRepository.findByUser(target.id)).explicit, {});
});
