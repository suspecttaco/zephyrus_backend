import { test } from "node:test";
import assert from "node:assert/strict";
import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import type { AuthenticatedContext } from "../src/application/request-context.js";
import { directUnitOfWork } from "../src/application/unit-of-work.js";
import type { UnitOfWork } from "../src/application/unit-of-work.js";
import { ChangeUserRole } from "../src/application/use-cases/change-user-role.js";
import { GetUser } from "../src/application/use-cases/get-user.js";
import { ListUsers } from "../src/application/use-cases/list-users.js";
import type { User } from "../src/domain/entities/user.js";
import { UserRole } from "../src/domain/enums.js";
import { BusinessConflictError, ForbiddenError, NotFoundError, UnauthenticatedError } from "../src/domain/errors.js";
import type { IUserRepository } from "../src/domain/repositories/user-repository.js";
import { createMemoryRepositories } from "../src/infrastructure/memory/index.js";
import { InMemoryUserRepository } from "../src/infrastructure/memory/in-memory-user-repository.js";
import { MemoryUnitOfWork } from "../src/infrastructure/memory/memory-unit-of-work.js";
import { makeUser } from "./support/auth-support.js";

const { SYSTEM_ADMIN, MEMBER, READER } = UserRole;
const ROLES = Object.values(UserRole);

function noHouseholds() {
    const repos = createMemoryRepositories();
    return { groups: repos.groupRepository, memberships: repos.groupMembershipRepository };
}

function contextOf(user: User): AuthenticatedContext {
    return { ownerUserId: user.id, role: user.role };
}

function setup() {
    const repository = new InMemoryUserRepository();
    const unitOfWork = new MemoryUnitOfWork([repository]);
    const add = async (role: UserRole): Promise<User> => {
        const user = makeUser({ role });
        await repository.save(user);
        return user;
    };
    return { repository, unitOfWork, add, useCase: new ChangeUserRole(repository, unitOfWork, noHouseholds()) };
}

for (const from of ROLES) {
    for (const to of ROLES) {
        if (from === to) continue;
        void test(`un administrador cambia a un usuario de ${from} a ${to} y queda guardado`, async () => {
            const { repository, add, useCase } = setup();
            const actor = await add(SYSTEM_ADMIN);
            await add(SYSTEM_ADMIN);
            const target = await add(from);
            const result = await useCase.execute({ context: contextOf(actor), userId: target.id, role: to });
            assert.equal(result.changed, true);
            assert.equal(result.previousRole, from);
            assert.equal(result.user.role, to);
            assert.equal((await repository.findById(target.id))?.role, to);
        });
    }
}

void test("asignar el rol que el usuario ya tiene es idempotente y no guarda", async () => {
    const { repository, add, useCase } = setup();
    const actor = await add(SYSTEM_ADMIN);
    const target = await add(MEMBER);
    let saves = 0;
    const original = repository.save.bind(repository);
    repository.save = (user) => {
        saves += 1;
        return original(user);
    };
    const result = await useCase.execute({ context: contextOf(actor), userId: target.id, role: MEMBER });
    assert.deepEqual([result.changed, result.previousRole, result.user.role], [false, MEMBER, MEMBER]);
    assert.equal(saves, 0);
});

void test("un administrador no puede cambiar su propio rol, tampoco con el id en mayúsculas", async () => {
    const { repository, add, useCase } = setup();
    const actor = await add(SYSTEM_ADMIN);
    await add(SYSTEM_ADMIN);
    for (const userId of [actor.id, actor.id.toUpperCase()]) {
        await assert.rejects(
            useCase.execute({ context: contextOf(actor), userId, role: READER }),
            BusinessConflictError,
        );
    }
    assert.equal((await repository.findById(actor.id))?.role, SYSTEM_ADMIN);
});

void test("el último administrador no puede degradarse ni a sí mismo", async () => {
    const { repository, add, useCase } = setup();
    const only = await add(SYSTEM_ADMIN);
    await add(MEMBER);
    await assert.rejects(
        useCase.execute({ context: contextOf(only), userId: only.id, role: MEMBER }),
        BusinessConflictError,
    );
    assert.deepEqual(await repository.lockIdsByRole(SYSTEM_ADMIN), [only.id]);
});

void test("degradar a un administrador cuando el bloqueo solo ve a uno se rechaza con conflicto", async () => {
    const { repository, add, unitOfWork } = setup();
    const actor = await add(SYSTEM_ADMIN);
    const target = await add(SYSTEM_ADMIN);
    const staleLock: IUserRepository = Object.create(repository) as IUserRepository;
    staleLock.lockIdsByRole = () => Promise.resolve([target.id]);
    await assert.rejects(
        new ChangeUserRole(staleLock, unitOfWork, noHouseholds()).execute({
            context: contextOf(actor),
            userId: target.id,
            role: MEMBER,
        }),
        BusinessConflictError,
    );
    assert.equal((await repository.findById(target.id))?.role, SYSTEM_ADMIN);
});

void test("degradar a un administrador cuando hay dos funciona", async () => {
    const { repository, add, useCase } = setup();
    const actor = await add(SYSTEM_ADMIN);
    const target = await add(SYSTEM_ADMIN);
    await useCase.execute({ context: contextOf(actor), userId: target.id, role: READER });
    assert.equal((await repository.findById(target.id))?.role, READER);
});

void test("un solicitante degradado entre authenticate y el caso de uso recibe 403", async () => {
    const { repository, add, useCase } = setup();
    const actor = await add(SYSTEM_ADMIN);
    const target = await add(MEMBER);
    const staleContext = contextOf(actor);
    await repository.save(actor.withRole(MEMBER));
    await assert.rejects(useCase.execute({ context: staleContext, userId: target.id, role: READER }), ForbiddenError);
    assert.equal((await repository.findById(target.id))?.role, MEMBER);
});

void test("un solicitante borrado entre authenticate y el caso de uso recibe UnauthenticatedError", async () => {
    const { add, useCase } = setup();
    const target = await add(MEMBER);
    await assert.rejects(
        useCase.execute({
            context: { ownerUserId: randomUUID(), role: SYSTEM_ADMIN },
            userId: target.id,
            role: READER,
        }),
        UnauthenticatedError,
    );
});

void test("Miembro y Lector reciben ForbiddenError antes de cualquier consulta", async () => {
    const { add, useCase } = setup();
    const target = await add(MEMBER);
    for (const role of [MEMBER, READER]) {
        await assert.rejects(
            useCase.execute({ context: { ownerUserId: randomUUID(), role }, userId: "no-uuid", role: READER }),
            ForbiddenError,
        );
        await assert.rejects(
            useCase.execute({ context: { ownerUserId: randomUUID(), role }, userId: target.id, role: READER }),
            ForbiddenError,
        );
    }
});

void test("un usuario inexistente o un id que no es UUID dan NotFoundError", async () => {
    const { add, useCase } = setup();
    const actor = await add(SYSTEM_ADMIN);
    for (const userId of [randomUUID(), "1", ""]) {
        await assert.rejects(useCase.execute({ context: contextOf(actor), userId, role: READER }), NotFoundError);
    }
});

void test("si guardar falla el cambio de rol se revierte", async () => {
    const { repository, add, useCase } = setup();
    const actor = await add(SYSTEM_ADMIN);
    const target = await add(MEMBER);
    const original = repository.save.bind(repository);
    repository.save = async (user) => {
        await original(user);
        throw new Error("disk full");
    };
    await assert.rejects(useCase.execute({ context: contextOf(actor), userId: target.id, role: READER }), /disk full/);
    repository.save = original;
    assert.equal((await repository.findById(target.id))?.role, MEMBER);
});

// Emula FOR UPDATE: el bloqueo de lockIdsByRole se mantiene hasta que termina la unidad de trabajo de su dueño.
function lockingHarness(options: { serialize: boolean }) {
    const repository = new InMemoryUserRepository();
    const owner = new AsyncLocalStorage<{ release: () => void }>();
    let tail: Promise<void> = Promise.resolve();

    const locking: IUserRepository = Object.create(repository) as IUserRepository;
    locking.lockIdsByRole = async (role) => {
        if (options.serialize) {
            const previous = tail;
            let release!: () => void;
            tail = new Promise<void>((resolve) => {
                release = resolve;
            });
            const store = owner.getStore();
            if (store) store.release = release;
            await previous;
        } else {
            await Promise.resolve();
        }
        return repository.lockIdsByRole(role);
    };

    const unitOfWork: UnitOfWork = {
        run: (operation) => {
            const store = { release: () => undefined };
            return owner.run(store, async () => {
                try {
                    return await directUnitOfWork.run(operation);
                } finally {
                    store.release();
                }
            });
        },
    };
    return { repository, useCase: new ChangeUserRole(locking, unitOfWork, noHouseholds()) };
}

async function twoAdminsDemoteEachOther(serialize: boolean) {
    const { repository, useCase } = lockingHarness({ serialize });
    const first = makeUser({ role: SYSTEM_ADMIN });
    const second = makeUser({ role: SYSTEM_ADMIN });
    await repository.save(first);
    await repository.save(second);
    const outcomes = await Promise.allSettled([
        useCase.execute({ context: contextOf(first), userId: second.id, role: MEMBER }),
        useCase.execute({ context: contextOf(second), userId: first.id, role: MEMBER }),
    ]);
    return { outcomes, admins: await repository.lockIdsByRole(SYSTEM_ADMIN) };
}

void test("dos administradores que se degradan a la vez con bloqueo dejan exactamente uno", async () => {
    const { outcomes, admins } = await twoAdminsDemoteEachOther(true);
    assert.deepEqual(outcomes.map((outcome) => outcome.status).sort(), ["fulfilled", "rejected"]);
    const reasons = outcomes.flatMap((outcome) => (outcome.status === "rejected" ? [outcome.reason as unknown] : []));
    assert.equal(reasons.length, 1);
    assert.ok(reasons[0] instanceof ForbiddenError || reasons[0] instanceof BusinessConflictError);
    assert.equal(admins.length, 1);
});

void test("sin bloqueo la misma carrera deja cero administradores, lo que demuestra que la prueba detecta el fallo", async () => {
    const { outcomes, admins } = await twoAdminsDemoteEachOther(false);
    assert.deepEqual(
        outcomes.map((outcome) => outcome.status),
        ["fulfilled", "fulfilled"],
    );
    assert.equal(admins.length, 0);
});

void test("la unidad de trabajo en memoria serializa las operaciones concurrentes y la carrera termina con un administrador", async () => {
    const repository = new InMemoryUserRepository();
    const useCase = new ChangeUserRole(repository, new MemoryUnitOfWork([repository]), noHouseholds());
    const first = makeUser({ role: SYSTEM_ADMIN });
    const second = makeUser({ role: SYSTEM_ADMIN });
    await repository.save(first);
    await repository.save(second);
    const outcomes = await Promise.allSettled([
        useCase.execute({ context: contextOf(first), userId: second.id, role: MEMBER }),
        useCase.execute({ context: contextOf(second), userId: first.id, role: MEMBER }),
    ]);
    assert.deepEqual(outcomes.map((outcome) => outcome.status).sort(), ["fulfilled", "rejected"]);
    assert.equal((await repository.lockIdsByRole(SYSTEM_ADMIN)).length, 1);
});

void test("GetUser devuelve el propio perfil con cualquier rol y el de otro solo al administrador", async () => {
    const { repository, add } = setup();
    const getUser = new GetUser(repository);
    const admin = await add(SYSTEM_ADMIN);
    const member = await add(MEMBER);
    const reader = await add(READER);
    for (const user of [admin, member, reader]) {
        assert.equal((await getUser.execute({ context: contextOf(user), userId: user.id })).id, user.id);
        assert.equal((await getUser.execute({ context: contextOf(user), userId: user.id.toUpperCase() })).id, user.id);
    }
    assert.equal((await getUser.execute({ context: contextOf(admin), userId: reader.id })).id, reader.id);
});

void test("GetUser niega a Miembro y Lector el perfil ajeno exista o no y avisa NotFound al administrador", async () => {
    const { repository, add } = setup();
    const getUser = new GetUser(repository);
    const admin = await add(SYSTEM_ADMIN);
    const member = await add(MEMBER);
    const reader = await add(READER);
    for (const caller of [member, reader]) {
        for (const userId of [admin.id, randomUUID(), "1"]) {
            await assert.rejects(getUser.execute({ context: contextOf(caller), userId }), ForbiddenError);
        }
    }
    for (const userId of [randomUUID(), "1"]) {
        await assert.rejects(getUser.execute({ context: contextOf(admin), userId }), NotFoundError);
    }
});

void test("ListUsers solo permite listar al administrador", async () => {
    const { repository, add } = setup();
    const listUsers = new ListUsers(repository);
    const admin = await add(SYSTEM_ADMIN);
    const member = await add(MEMBER);
    const reader = await add(READER);
    const query = { page: 1, limit: 10, sortBy: "createdAt", order: "desc" } as const;
    assert.equal((await listUsers.execute({ context: contextOf(admin), query })).total, 3);
    for (const caller of [member, reader]) {
        await assert.rejects(listUsers.execute({ context: contextOf(caller), query }), ForbiddenError);
    }
});
