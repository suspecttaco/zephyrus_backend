import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { noopDomainEventRecorder } from "../../src/application/domain-event-recorder.js";
import type { RequestContext } from "../../src/application/request-context.js";
import { ArchiveContact } from "../../src/application/use-cases/contacts/archive-contact.js";
import { MAX_ACTIVE_CONTACTS } from "../../src/application/use-cases/contacts/contact-rules.js";
import { CreateContact } from "../../src/application/use-cases/contacts/create-contact.js";
import { RestoreContact } from "../../src/application/use-cases/contacts/restore-contact.js";
import { Contact } from "../../src/domain/entities/contact.js";
import { BusinessConflictError } from "../../src/domain/errors.js";
import { DEMO_USER_ID, OTHER_USER_ID } from "./fixtures.js";
import type { ContractBackend, ContractRepositories } from "./repository-contract.js";

const ctx = (ownerUserId: string): RequestContext => ({ ownerUserId });

const fulfilled = <T>(results: PromiseSettledResult<T>[]): T[] =>
    results.flatMap((result) => (result.status === "fulfilled" ? [result.value] : []));

const rejected = (results: PromiseSettledResult<unknown>[]): unknown[] =>
    results.flatMap((result): unknown[] => (result.status === "rejected" ? [result.reason as unknown] : []));

// El perdedor de una carrera debe recibir un conflicto de negocio (409), nunca un error de la base: la
// serialización tiene que venir del bloqueo del dueño y no de los índices únicos.
function assertOnlyConflicts(results: PromiseSettledResult<unknown>[]): void {
    for (const failure of rejected(results)) assert.ok(failure instanceof BusinessConflictError, String(failure));
}

function useCases(repos: ContractRepositories) {
    const args = [repos.contactRepository, repos.unitOfWork, noopDomainEventRecorder] as const;
    return {
        create: new CreateContact(...args),
        archive: new ArchiveContact(...args),
        restore: new RestoreContact(...args),
    };
}

// Los escenarios solo afirman invariantes que no dependen del orden de llegada.
export function defineContactConcurrencyScenarios(label: string, createBackend: () => Promise<ContractBackend>): void {
    void describe(`contact concurrency: ${label}`, () => {
        async function withRepos(body: (repos: ContractRepositories) => Promise<void>): Promise<void> {
            const backend = await createBackend();
            try {
                await body(backend.repos);
            } finally {
                await backend.dispose();
            }
        }

        void test("R3: diez altas simultaneas con el mismo correo dan exactamente un exito", () =>
            withRepos(async (repos) => {
                const { create } = useCases(repos);
                const results = await Promise.allSettled(
                    Array.from({ length: 10 }, (_, index) =>
                        create.execute({
                            context: ctx(DEMO_USER_ID),
                            name: `Ana ${String(index)}`,
                            email: "ana@example.com",
                        }),
                    ),
                );
                assert.equal(fulfilled(results).length, 1);
                assertOnlyConflicts(results);
                assert.deepEqual(await repos.contactRepository.countByOwner(DEMO_USER_ID), { active: 1, total: 1 });
            }));

        void test("R3: diez altas simultaneas con el mismo nombre dan exactamente un exito", () =>
            withRepos(async (repos) => {
                const { create } = useCases(repos);
                const results = await Promise.allSettled(
                    Array.from({ length: 10 }, (_, index) =>
                        create.execute({ context: ctx(DEMO_USER_ID), name: index % 2 === 0 ? "Ana" : " ANA " }),
                    ),
                );
                assert.equal(fulfilled(results).length, 1);
                assertOnlyConflicts(results);
                assert.equal((await repos.contactRepository.countByOwner(DEMO_USER_ID)).total, 1);
            }));

        void test("R3: dos duenos pueden crear el mismo nombre y correo a la vez", () =>
            withRepos(async (repos) => {
                const { create } = useCases(repos);
                const results = await Promise.allSettled(
                    [DEMO_USER_ID, OTHER_USER_ID].map((owner) =>
                        create.execute({ context: ctx(owner), name: "Ana", email: "ana@example.com" }),
                    ),
                );
                assert.equal(fulfilled(results).length, 2);
                assert.equal((await repos.contactRepository.countByOwner(OTHER_USER_ID)).total, 1);
            }));

        void test("R10: con 195 activos, diez altas simultaneas aceptan exactamente cinco y nunca pasan de 200", () =>
            withRepos(async (repos) => {
                const { create } = useCases(repos);
                for (let index = 0; index < MAX_ACTIVE_CONTACTS - 5; index += 1) {
                    await repos.contactRepository.save(
                        Contact.create({
                            id: crypto.randomUUID(),
                            ownerUserId: DEMO_USER_ID,
                            name: `Seed ${String(index)}`,
                        }),
                    );
                }
                const results = await Promise.allSettled(
                    Array.from({ length: 10 }, (_, index) =>
                        create.execute({ context: ctx(DEMO_USER_ID), name: `Nuevo ${String(index)}` }),
                    ),
                );
                assert.equal(fulfilled(results).length, 5);
                assertOnlyConflicts(results);
                assert.deepEqual(await repos.contactRepository.countByOwner(DEMO_USER_ID), {
                    active: MAX_ACTIVE_CONTACTS,
                    total: MAX_ACTIVE_CONTACTS,
                });
            }));

        void test("R6: archivar o restaurar el mismo contacto a la vez da un exito y el resto conflictos", () =>
            withRepos(async (repos) => {
                const { create, archive, restore } = useCases(repos);
                const contact = await create.execute({ context: ctx(DEMO_USER_ID), name: "Ana" });
                const archived = await Promise.allSettled(
                    Array.from({ length: 5 }, () =>
                        archive.execute({ contactId: contact.id, context: ctx(DEMO_USER_ID) }),
                    ),
                );
                assert.equal(fulfilled(archived).length, 1);
                assertOnlyConflicts(archived);
                assert.equal((await repos.contactRepository.findById(contact.id))?.isArchived, true);

                const restored = await Promise.allSettled(
                    Array.from({ length: 5 }, () =>
                        restore.execute({ contactId: contact.id, context: ctx(DEMO_USER_ID) }),
                    ),
                );
                assert.equal(fulfilled(restored).length, 1);
                assertOnlyConflicts(restored);
                assert.equal((await repos.contactRepository.findById(contact.id))?.isArchived, false);
            }));

        void test("R3: restaurar y crear a la vez el mismo nombre deja exactamente un contacto activo", () =>
            withRepos(async (repos) => {
                const { create, archive, restore } = useCases(repos);
                const old = await create.execute({ context: ctx(DEMO_USER_ID), name: "Ana" });
                await archive.execute({ contactId: old.id, context: ctx(DEMO_USER_ID) });
                const results = await Promise.allSettled([
                    restore.execute({ contactId: old.id, context: ctx(DEMO_USER_ID) }),
                    create.execute({ context: ctx(DEMO_USER_ID), name: "Ana" }),
                ]);
                assert.equal(fulfilled(results).length, 1);
                assertOnlyConflicts(results);
                const active = await repos.contactRepository.search({
                    ownerUserId: DEMO_USER_ID,
                    page: 1,
                    limit: 10,
                    archived: false,
                });
                assert.equal(active.total, 1);
            }));
    });
}
