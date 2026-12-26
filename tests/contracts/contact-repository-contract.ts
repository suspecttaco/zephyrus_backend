import { randomUUID } from "node:crypto";
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { Contact } from "../../src/domain/entities/contact.js";
import { UniqueConstraintViolationError } from "../../src/domain/errors.js";
import type { ContactSearchQuery } from "../../src/domain/repositories/contact-repository.js";
import { DEMO_USER_ID, OTHER_USER_ID } from "./fixtures.js";
import type { ContractBackend, ContractRepositories } from "./repository-contract.js";

const NOT_A_UUID = "not-a-uuid";
const PAGE = { page: 1, limit: 50 } as const;
const at = (minute: number): Date => new Date(Date.UTC(2026, 11, 1, 10, minute));

function newContact(
    overrides: Partial<{
        id: string;
        ownerUserId: string;
        name: string;
        email: string | null;
        minute: number;
    }> = {},
): Contact {
    return Contact.create({
        id: overrides.id ?? randomUUID(),
        ownerUserId: overrides.ownerUserId ?? DEMO_USER_ID,
        name: overrides.name ?? `Contacto ${randomUUID()}`,
        email: overrides.email ?? null,
        now: at(overrides.minute ?? 0),
    });
}

export function defineContactRepositoryContract(label: string, createBackend: () => Promise<ContractBackend>): void {
    void describe(`contact repository contract: ${label}`, () => {
        async function withRepos(body: (repos: ContractRepositories) => Promise<void>): Promise<void> {
            const backend = await createBackend();
            try {
                await body(backend.repos);
            } finally {
                await backend.dispose();
            }
        }

        const idsOf = async (repos: ContractRepositories, query: Partial<ContactSearchQuery>) =>
            (await repos.contactRepository.search({ ...PAGE, ownerUserId: DEMO_USER_ID, ...query })).items.map(
                (contact) => contact.id,
            );

        void test("R9: save y findById conservan todos los campos, incluido texto hostil y archivado", () =>
            withRepos(async (repos) => {
                const contact = newContact({
                    name: `O'Brien "x" ñ 日本 '); DROP TABLE contactos;--`,
                    email: "Ana.Perez@Example.COM",
                }).archive(at(3));
                await repos.contactRepository.save(contact);
                const found = await repos.contactRepository.findById(contact.id);
                assert.ok(found);
                assert.deepEqual(found.toProps(), contact.toProps());
                assert.equal(found.email?.toString(), "ana.perez@example.com");
                assert.equal((await repos.contactRepository.findById(contact.id.toUpperCase()))?.id, contact.id);
            }));

        void test("R9: un id inexistente o mal formado devuelve null y nada se encuentra", () =>
            withRepos(async (repos) => {
                assert.equal(await repos.contactRepository.findById(randomUUID()), null);
                assert.equal(await repos.contactRepository.findById(NOT_A_UUID), null);
                assert.equal(await repos.contactRepository.findByEmail(NOT_A_UUID, "a@b.co"), null);
                assert.equal(await repos.contactRepository.findActiveByNormalizedName(NOT_A_UUID, "ana"), null);
                assert.deepEqual(await repos.contactRepository.search({ ...PAGE, ownerUserId: NOT_A_UUID }), {
                    items: [],
                    total: 0,
                });
                assert.deepEqual(await repos.contactRepository.countByOwner(NOT_A_UUID), { active: 0, total: 0 });
                await repos.contactRepository.delete(NOT_A_UUID);
            }));

        void test("R3: findByEmail ignora mayusculas, incluye archivados y aisla por dueno", () =>
            withRepos(async (repos) => {
                const mine = newContact({ email: "ana@example.com" }).archive(at(1));
                await repos.contactRepository.save(mine);
                assert.equal((await repos.contactRepository.findByEmail(DEMO_USER_ID, "ANA@example.com"))?.id, mine.id);
                assert.equal(await repos.contactRepository.findByEmail(OTHER_USER_ID, "ana@example.com"), null);
                assert.equal(await repos.contactRepository.findByEmail(DEMO_USER_ID, "otra@example.com"), null);
            }));

        void test("R3: el correo es unico por dueno, activo o archivado, y dos contactos sin correo conviven", () =>
            withRepos(async (repos) => {
                const first = newContact({ email: "ana@example.com" }).archive(at(1));
                await repos.contactRepository.save(first);
                await assert.rejects(
                    () => repos.contactRepository.save(newContact({ email: "ANA@example.com" })),
                    UniqueConstraintViolationError,
                );
                await repos.contactRepository.save(
                    newContact({ ownerUserId: OTHER_USER_ID, email: "ana@example.com" }),
                );
                await repos.contactRepository.save(newContact());
                await repos.contactRepository.save(newContact());
                assert.equal((await repos.contactRepository.countByOwner(DEMO_USER_ID)).total, 3);
            }));

        void test("R3: el nombre normalizado es unico entre activos; archivar lo libera y reactivar choca", () =>
            withRepos(async (repos) => {
                const first = newContact({ name: "Ana  Lopez" });
                await repos.contactRepository.save(first);
                await assert.rejects(
                    () => repos.contactRepository.save(newContact({ name: " ana lopez " })),
                    UniqueConstraintViolationError,
                );
                await repos.contactRepository.save(newContact({ ownerUserId: OTHER_USER_ID, name: "Ana Lopez" }));

                const archived = first.archive(at(1));
                await repos.contactRepository.save(archived);
                const second = newContact({ name: "ANA LOPEZ" });
                await repos.contactRepository.save(second);
                await assert.rejects(
                    () => repos.contactRepository.save(archived.reactivate(at(2))),
                    UniqueConstraintViolationError,
                );
                assert.equal(
                    (await repos.contactRepository.findActiveByNormalizedName(DEMO_USER_ID, "ana lopez"))?.id,
                    second.id,
                );
            }));

        void test("R5: guardar de nuevo el mismo contacto actualiza sin chocar consigo mismo", () =>
            withRepos(async (repos) => {
                const contact = newContact({ name: "Ana", email: "ana@example.com" });
                await repos.contactRepository.save(contact);
                const renamed = contact.rename("Ana Maria", at(5)).changeEmail("nueva@example.com", at(5));
                await repos.contactRepository.save(renamed);
                await repos.contactRepository.save(renamed);
                const found = await repos.contactRepository.findById(contact.id);
                assert.ok(found);
                assert.equal(found.name, "Ana Maria");
                assert.equal(found.email?.toString(), "nueva@example.com");
                assert.equal(found.updatedAt.getTime(), at(5).getTime());
                assert.equal(found.createdAt.getTime(), at(0).getTime());
                assert.equal((await repos.contactRepository.countByOwner(DEMO_USER_ID)).total, 1);
            }));

        void test("R4: search aisla por dueno y filtra por estado", () =>
            withRepos(async (repos) => {
                const active = newContact({ minute: 1 });
                const archived = newContact({ minute: 2 }).archive(at(3));
                const foreign = newContact({ ownerUserId: OTHER_USER_ID, minute: 4 });
                for (const contact of [active, archived, foreign]) await repos.contactRepository.save(contact);
                assert.deepEqual((await idsOf(repos, {})).sort(), [active.id, archived.id].sort());
                assert.deepEqual(await idsOf(repos, { archived: false }), [active.id]);
                assert.deepEqual(await idsOf(repos, { archived: true }), [archived.id]);
                assert.deepEqual(await idsOf(repos, { ownerUserId: OTHER_USER_ID }), [foreign.id]);
            }));

        void test("R4: la busqueda por texto cubre nombre y correo, ignora mayusculas y trata % y _ como literales", () =>
            withRepos(async (repos) => {
                const ana = newContact({ name: "Ana Lopez", email: "ana@example.com", minute: 1 });
                const luis = newContact({ name: "Luis", email: "LUIS.ANA@corp.test", minute: 2 });
                const pct = newContact({ name: "100% real", minute: 3 });
                const under = newContact({ name: "a_b", minute: 4 });
                const plain = newContact({ name: "axb", minute: 5 });
                for (const contact of [ana, luis, pct, under, plain]) await repos.contactRepository.save(contact);
                const found = async (text: string) => (await idsOf(repos, { text })).sort();
                assert.deepEqual(await found("ANA"), [ana.id, luis.id].sort());
                assert.deepEqual(await found("lopez"), [ana.id]);
                assert.deepEqual(await found("corp.test"), [luis.id]);
                assert.deepEqual(await found("%"), [pct.id]);
                assert.deepEqual(await found("_"), [under.id]);
                assert.deepEqual(await found("a  lopez"), [ana.id]);
                assert.deepEqual(await found("zzz"), []);
            }));

        void test("N91: la busqueda ignora acentos en nombre y correo, distingue la ñ y respeta estado, comodines y total", () =>
            withRepos(async (repos) => {
                const jose = newContact({ name: "José Núñez", email: "pena@example.com" });
                const plain = newContact({ name: "Jose Perez", email: "josé.perez@example.com" }).archive(at(1));
                const decomposed = newContact({ name: "Raúl".normalize("NFD"), email: "peña@example.com" });
                const literal = newContact({ name: "Sofía 100%_ \\" });
                const foreign = newContact({ ownerUserId: OTHER_USER_ID, name: "José Ajeno" });
                for (const contact of [jose, plain, decomposed, literal, foreign]) {
                    await repos.contactRepository.save(contact);
                }
                const found = async (text: string) => (await idsOf(repos, { text })).sort();
                const both = [jose.id, plain.id].sort();
                for (const text of ["jose", "JÓSÉ", "josé".normalize("NFD")]) {
                    assert.deepEqual(await found(text), both, text);
                }
                assert.deepEqual(await found("raul"), [decomposed.id]);
                assert.deepEqual(await found("RAÚL"), [decomposed.id]);
                assert.deepEqual(await found("jose.perez@"), [plain.id]);
                assert.deepEqual(await found("nuñez"), [jose.id]);
                assert.deepEqual(await found("nunez"), []);
                assert.deepEqual(await found("peña@"), [decomposed.id]);
                assert.deepEqual(await found("pena@"), [jose.id]);
                assert.deepEqual(await found("jose   nuñez"), [jose.id]);
                for (const text of ["%", "_", "\\", "sofia 100%_"]) {
                    assert.deepEqual(await found(text), [literal.id], text);
                }
                assert.deepEqual(await idsOf(repos, { text: "jose", archived: false }), [jose.id]);
                assert.deepEqual(await idsOf(repos, { text: "jose", archived: true }), [plain.id]);
                assert.deepEqual(
                    await repos.contactRepository.search({ ...PAGE, ownerUserId: DEMO_USER_ID, text: "\u0301" }),
                    {
                        items: [],
                        total: 0,
                    },
                );
                const paged = await repos.contactRepository.search({
                    ownerUserId: DEMO_USER_ID,
                    text: "jose",
                    page: 2,
                    limit: 1,
                    sortBy: "name",
                    order: "asc",
                });
                assert.deepEqual([paged.items.map((contact) => contact.id), paged.total], [[jose.id], 2]);
            }));

        void test("R4: search ordena por nombre o creacion con desempate por id y pagina con el total", () =>
            withRepos(async (repos) => {
                const [low, high] = [randomUUID(), randomUUID()].sort();
                const b = newContact({ name: "b", minute: 1 });
                const a1 = newContact({ id: high, name: "a", minute: 2 }).archive(at(9));
                const a2 = newContact({ id: low, name: "a", minute: 2 });
                const c = newContact({ name: "c", minute: 3 });
                for (const contact of [b, a1, a2, c]) await repos.contactRepository.save(contact);

                assert.deepEqual(await idsOf(repos, {}), [a2.id, a1.id, b.id, c.id]);
                assert.deepEqual(await idsOf(repos, { sortBy: "name", order: "desc" }), [c.id, b.id, a1.id, a2.id]);
                assert.deepEqual(await idsOf(repos, { sortBy: "createdAt", order: "asc" }), [b.id, a2.id, a1.id, c.id]);
                assert.deepEqual(await idsOf(repos, { sortBy: "createdAt", order: "desc" }), [
                    c.id,
                    a1.id,
                    a2.id,
                    b.id,
                ]);

                const second = await repos.contactRepository.search({
                    ownerUserId: DEMO_USER_ID,
                    page: 2,
                    limit: 3,
                    sortBy: "name",
                    order: "asc",
                });
                assert.equal(second.total, 4);
                assert.deepEqual(
                    second.items.map((contact) => contact.id),
                    [c.id],
                );
                const beyond = await repos.contactRepository.search({ ownerUserId: DEMO_USER_ID, page: 5, limit: 3 });
                assert.deepEqual(beyond, { items: [], total: 4 });
            }));

        void test("R10: countByOwner separa activos y totales por dueno", () =>
            withRepos(async (repos) => {
                await repos.contactRepository.save(newContact());
                await repos.contactRepository.save(newContact());
                await repos.contactRepository.save(newContact().archive(at(1)));
                await repos.contactRepository.save(newContact({ ownerUserId: OTHER_USER_ID }));
                assert.deepEqual(await repos.contactRepository.countByOwner(DEMO_USER_ID), { active: 2, total: 3 });
                assert.deepEqual(await repos.contactRepository.countByOwner(OTHER_USER_ID), { active: 1, total: 1 });
                assert.deepEqual(await repos.contactRepository.countByOwner(randomUUID()), { active: 0, total: 0 });
            }));

        void test("R6: delete borra solo ese contacto y repetirlo no falla", () =>
            withRepos(async (repos) => {
                const gone = newContact();
                const kept = newContact();
                await repos.contactRepository.save(gone);
                await repos.contactRepository.save(kept);
                await repos.contactRepository.delete(gone.id);
                await repos.contactRepository.delete(gone.id);
                assert.equal(await repos.contactRepository.findById(gone.id), null);
                assert.equal((await repos.contactRepository.findById(kept.id))?.id, kept.id);
            }));

        void test("R10: lockOwner se resuelve dentro de una unidad de trabajo", () =>
            withRepos(async (repos) => {
                await repos.unitOfWork.run(async () => {
                    await repos.contactRepository.lockOwner(DEMO_USER_ID);
                    await repos.contactRepository.save(newContact());
                });
                assert.equal((await repos.contactRepository.countByOwner(DEMO_USER_ID)).total, 1);
            }));
    });
}
