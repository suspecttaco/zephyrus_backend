import { test } from "node:test";
import assert from "node:assert/strict";
import { noContactUsage } from "../src/application/contact-usage.js";
import type { ContactUsage } from "../src/application/contact-usage.js";
import type { DomainEventDraft, DomainEventRecorder } from "../src/application/domain-event-recorder.js";
import { noopDomainEventRecorder } from "../src/application/domain-event-recorder.js";
import type { RequestContext } from "../src/application/request-context.js";
import { ArchiveContact } from "../src/application/use-cases/contacts/archive-contact.js";
import { MAX_ACTIVE_CONTACTS, MAX_TOTAL_CONTACTS } from "../src/application/use-cases/contacts/contact-rules.js";
import { CreateContact } from "../src/application/use-cases/contacts/create-contact.js";
import { DeleteContact } from "../src/application/use-cases/contacts/delete-contact.js";
import { GetContact } from "../src/application/use-cases/contacts/get-contact.js";
import { ListContacts } from "../src/application/use-cases/contacts/list-contacts.js";
import { RestoreContact } from "../src/application/use-cases/contacts/restore-contact.js";
import { UpdateContact } from "../src/application/use-cases/contacts/update-contact.js";
import { DomainEventType } from "../src/domain/domain-event-types.js";
import { Contact } from "../src/domain/entities/contact.js";
import { BusinessConflictError, DomainValidationError, NotFoundError } from "../src/domain/errors.js";
import type { IContactRepository } from "../src/domain/repositories/contact-repository.js";
import { createMemoryRepositories } from "../src/infrastructure/memory/index.js";

const OWNER = "11111111-1111-4111-8111-111111111111";
const OTHER = "22222222-2222-4222-8222-222222222222";
const ctx = (ownerUserId = OWNER): RequestContext => ({ ownerUserId });

function setup(usage: ContactUsage = noContactUsage) {
    const repos = createMemoryRepositories({ seedCatalog: false });
    const log: string[] = [];
    const drafts: DomainEventDraft[] = [];
    const contacts: IContactRepository = new Proxy(repos.contactRepository, {
        get(target, property: keyof IContactRepository) {
            const value = target[property].bind(target) as (...args: unknown[]) => unknown;
            return (...args: unknown[]) => {
                log.push(property);
                return value(...args);
            };
        },
    });
    const events: DomainEventRecorder = {
        record(draft) {
            log.push("event");
            drafts.push(draft);
            return noopDomainEventRecorder.record(draft);
        },
    };
    const uow = repos.unitOfWork;
    return {
        repos,
        log,
        drafts,
        create: new CreateContact(contacts, uow, events),
        update: new UpdateContact(contacts, uow, events, usage),
        archive: new ArchiveContact(contacts, uow, events, usage),
        restore: new RestoreContact(contacts, uow, events),
        remove: new DeleteContact(contacts, uow, events, usage),
        get: new GetContact(contacts),
        list: new ListContacts(contacts),
    };
}

const busyUsage: ContactUsage = {
    hasOpenDebts: () => Promise.resolve(true),
    hasAnyDebt: () => Promise.resolve(true),
};

async function seed(repos: ReturnType<typeof setup>["repos"], owner: string, count: number): Promise<void> {
    for (let index = 0; index < count; index += 1) {
        await repos.contactRepository.save(
            Contact.create({ id: crypto.randomUUID(), ownerUserId: owner, name: `Seed ${String(index)}` }),
        );
    }
}

void test("R1: CreateContact guarda el contacto activo, con correo normalizado, y emite contact.created", async () => {
    const { create, repos, drafts } = setup();
    const contact = await create.execute({ context: ctx(), name: " Ana ", email: "ANA@Example.com" });
    assert.equal(contact.name, "Ana");
    assert.equal(contact.email?.toString(), "ana@example.com");
    assert.equal((await repos.contactRepository.findById(contact.id))?.ownerUserId, OWNER);
    assert.equal(drafts.length, 1);
    assert.equal(drafts[0].type, DomainEventType.CONTACT_CREATED);
    assert.equal(drafts[0].aggregateId, contact.id);
    assert.equal(drafts[0].groupId, null);
    assert.deepEqual(drafts[0].after, { id: contact.id, name: "Ana", archived: false });
});

void test("R1: nombre invalido o correo invalido lanza DomainValidationError y no guarda ni emite", async () => {
    const { create, repos, drafts } = setup();
    await assert.rejects(() => create.execute({ context: ctx(), name: "  " }), DomainValidationError);
    await assert.rejects(() => create.execute({ context: ctx(), name: "Ana", email: "x" }), DomainValidationError);
    assert.deepEqual(await repos.contactRepository.countByOwner(OWNER), { active: 0, total: 0 });
    assert.equal(drafts.length, 0);
});

void test("R2: un contacto sin correo o con correo null se guarda sin correo", async () => {
    const { create } = setup();
    assert.equal((await create.execute({ context: ctx(), name: "Uno" })).email, null);
    assert.equal((await create.execute({ context: ctx(), name: "Dos", email: null })).email, null);
});

void test("R3: correo repetido (con otra capitalizacion, activo o archivado) y nombre activo repetido son conflicto", async () => {
    const { create, archive } = setup();
    const ana = await create.execute({ context: ctx(), name: "Ana Lopez", email: "ana@example.com" });
    await assert.rejects(
        () => create.execute({ context: ctx(), name: "Otra", email: "ANA@example.com" }),
        BusinessConflictError,
    );
    await assert.rejects(() => create.execute({ context: ctx(), name: "  ana   LOPEZ " }), BusinessConflictError);
    await archive.execute({ contactId: ana.id, context: ctx() });
    await assert.rejects(
        () => create.execute({ context: ctx(), name: "Otra", email: "ana@example.com" }),
        BusinessConflictError,
    );
    assert.equal((await create.execute({ context: ctx(), name: "Ana Lopez" })).name, "Ana Lopez");
});

void test("R3: otro dueno puede repetir correo y nombre", async () => {
    const { create } = setup();
    await create.execute({ context: ctx(), name: "Ana", email: "ana@example.com" });
    const copy = await create.execute({ context: ctx(OTHER), name: "Ana", email: "ana@example.com" });
    assert.equal(copy.ownerUserId, OTHER);
});

void test("R10: el limite de 200 activos permite el 200 y rechaza el 201 sin emitir", async () => {
    const { create, repos, drafts } = setup();
    await seed(repos, OWNER, MAX_ACTIVE_CONTACTS - 1);
    await create.execute({ context: ctx(), name: "Ultimo" });
    assert.equal((await repos.contactRepository.countByOwner(OWNER)).active, MAX_ACTIVE_CONTACTS);
    await assert.rejects(() => create.execute({ context: ctx(), name: "Sobra" }), BusinessConflictError);
    assert.equal(drafts.length, 1);
    await create.execute({ context: ctx(OTHER), name: "De otro" });
});

void test("R10: el limite de 1000 totales cuenta los archivados", async () => {
    const { create, repos } = setup();
    for (let index = 0; index < MAX_TOTAL_CONTACTS; index += 1) {
        await repos.contactRepository.save(
            Contact.create({ id: crypto.randomUUID(), ownerUserId: OWNER, name: `Hist ${String(index)}` }).archive(),
        );
    }
    await assert.rejects(() => create.execute({ context: ctx(), name: "Nuevo" }), BusinessConflictError);
});

void test("R10: CreateContact bloquea al dueno antes de contar y emite el evento al final", async () => {
    const { create, log } = setup();
    await create.execute({ context: ctx(), name: "Ana", email: "ana@example.com" });
    assert.deepEqual(log, ["lockOwner", "countByOwner", "findByEmail", "findActiveByNormalizedName", "save", "event"]);
});

void test("R12: si el evento falla se revierte el alta", async () => {
    const repos = createMemoryRepositories({ seedCatalog: false });
    const failing: DomainEventRecorder = { record: () => Promise.reject(new Error("evento caido")) };
    const create = new CreateContact(repos.contactRepository, repos.unitOfWork, failing);
    await assert.rejects(() => create.execute({ context: ctx(), name: "Ana" }), /evento caido/);
    assert.deepEqual(await repos.contactRepository.countByOwner(OWNER), { active: 0, total: 0 });
});

void test("R5: UpdateContact cambia nombre y correo, quita el correo con null y emite antes y despues", async () => {
    const { create, update, drafts } = setup();
    const ana = await create.execute({ context: ctx(), name: "Ana", email: "ana@example.com" });
    const renamed = await update.execute({
        contactId: ana.id,
        context: ctx(),
        changes: { name: "Ana Maria", email: "Nueva@Example.com" },
    });
    assert.equal(renamed.name, "Ana Maria");
    assert.equal(renamed.email?.toString(), "nueva@example.com");
    const renameEvent = drafts.at(-1);
    assert.equal(renameEvent?.type, DomainEventType.CONTACT_UPDATED);
    assert.deepEqual(renameEvent.before, { id: ana.id, name: "Ana", archived: false });
    assert.deepEqual(renameEvent.after, { id: ana.id, name: "Ana Maria", archived: false });
    const cleared = await update.execute({ contactId: ana.id, context: ctx(), changes: { email: null } });
    assert.equal(cleared.email, null);
    assert.equal(cleared.name, "Ana Maria");
    assert.equal(drafts.length, 3);
    assert.equal(drafts[2].type, DomainEventType.CONTACT_UPDATED);
});

void test("R5: UpdateContact rechaza duplicados con otro contacto pero acepta conservar el propio valor", async () => {
    const { create, update } = setup();
    await create.execute({ context: ctx(), name: "Luis", email: "luis@example.com" });
    const ana = await create.execute({ context: ctx(), name: "Ana", email: "ana@example.com" });
    await assert.rejects(
        () => update.execute({ contactId: ana.id, context: ctx(), changes: { email: "LUIS@example.com" } }),
        BusinessConflictError,
    );
    await assert.rejects(
        () => update.execute({ contactId: ana.id, context: ctx(), changes: { name: "luis" } }),
        BusinessConflictError,
    );
    const same = await update.execute({
        contactId: ana.id,
        context: ctx(),
        changes: { name: "ANA", email: "ana@example.com" },
    });
    assert.equal(same.name, "ANA");
});

void test("R5: editar un contacto archivado es conflicto", async () => {
    const { create, archive, update } = setup();
    const ana = await create.execute({ context: ctx(), name: "Ana" });
    await archive.execute({ contactId: ana.id, context: ctx() });
    await assert.rejects(
        () => update.execute({ contactId: ana.id, context: ctx(), changes: { name: "Otra" } }),
        BusinessConflictError,
    );
});

void test("R5: con deudas abiertas cambiar o quitar el correo es conflicto, pero el nombre y el mismo correo proceden", async () => {
    const { create, repos } = setup();
    const ana = await create.execute({ context: ctx(), name: "Ana", email: "ana@example.com" });
    const busy = new UpdateContact(repos.contactRepository, repos.unitOfWork, noopDomainEventRecorder, busyUsage);
    for (const email of ["otro@example.com", null]) {
        await assert.rejects(
            () => busy.execute({ contactId: ana.id, context: ctx(), changes: { email } }),
            BusinessConflictError,
        );
    }
    assert.equal((await repos.contactRepository.findById(ana.id))?.email?.toString(), "ana@example.com");
    const renamed = await busy.execute({ contactId: ana.id, context: ctx(), changes: { name: "Ana Maria" } });
    assert.equal(renamed.name, "Ana Maria");
    const same = await busy.execute({ contactId: ana.id, context: ctx(), changes: { email: "ANA@example.com" } });
    assert.equal(same.email?.toString(), "ana@example.com");
});

void test("R6: ArchiveContact archiva, emite contact.archived y repetir la accion es conflicto", async () => {
    const { create, archive, drafts } = setup();
    const ana = await create.execute({ context: ctx(), name: "Ana" });
    const archived = await archive.execute({ contactId: ana.id, context: ctx() });
    assert.equal(archived.isArchived, true);
    assert.equal(drafts.at(-1)?.type, DomainEventType.CONTACT_ARCHIVED);
    assert.deepEqual(drafts.at(-1)?.after, { id: ana.id, name: "Ana", archived: true });
    await assert.rejects(() => archive.execute({ contactId: ana.id, context: ctx() }), BusinessConflictError);
});

void test("R6: con deudas abiertas archivar es conflicto y el contacto sigue activo", async () => {
    const { create, repos } = setup();
    const ana = await create.execute({ context: ctx(), name: "Ana" });
    const archive = new ArchiveContact(repos.contactRepository, repos.unitOfWork, noopDomainEventRecorder, busyUsage);
    await assert.rejects(() => archive.execute({ contactId: ana.id, context: ctx() }), BusinessConflictError);
    assert.equal((await repos.contactRepository.findById(ana.id))?.isArchived, false);
});

void test("R6: RestoreContact reactiva, emite contact.restored y restaurar uno activo es conflicto", async () => {
    const { create, archive, restore, drafts } = setup();
    const ana = await create.execute({ context: ctx(), name: "Ana" });
    await assert.rejects(() => restore.execute({ contactId: ana.id, context: ctx() }), BusinessConflictError);
    await archive.execute({ contactId: ana.id, context: ctx() });
    const back = await restore.execute({ contactId: ana.id, context: ctx() });
    assert.equal(back.isArchived, false);
    assert.equal(drafts.at(-1)?.type, DomainEventType.CONTACT_RESTORED);
});

void test("R3: restaurar con el nombre ya tomado por un activo es conflicto", async () => {
    const { create, archive, restore } = setup();
    const first = await create.execute({ context: ctx(), name: "Ana" });
    await archive.execute({ contactId: first.id, context: ctx() });
    await create.execute({ context: ctx(), name: "ana" });
    await assert.rejects(() => restore.execute({ contactId: first.id, context: ctx() }), BusinessConflictError);
});

void test("R10: restaurar con 200 activos es conflicto", async () => {
    const { create, archive, restore, repos } = setup();
    const first = await create.execute({ context: ctx(), name: "Primero" });
    await archive.execute({ contactId: first.id, context: ctx() });
    await seed(repos, OWNER, MAX_ACTIVE_CONTACTS);
    await assert.rejects(() => restore.execute({ contactId: first.id, context: ctx() }), BusinessConflictError);
    assert.equal((await repos.contactRepository.findById(first.id))?.isArchived, true);
});

void test("R6: DeleteContact borra, emite contact.deleted con el estado previo y no deja el contacto", async () => {
    const { create, remove, repos, drafts } = setup();
    const ana = await create.execute({ context: ctx(), name: "Ana", email: "ana@example.com" });
    await remove.execute({ contactId: ana.id, context: ctx() });
    assert.equal(await repos.contactRepository.findById(ana.id), null);
    assert.equal(drafts.at(-1)?.type, DomainEventType.CONTACT_DELETED);
    assert.deepEqual(drafts.at(-1)?.before, { id: ana.id, name: "Ana", archived: false });
    assert.equal(drafts.at(-1)?.after, undefined);
});

void test("R6: con una deuda en su historial borrar es conflicto y no emite", async () => {
    const { create, repos } = setup();
    const ana = await create.execute({ context: ctx(), name: "Ana" });
    const drafts: DomainEventDraft[] = [];
    const remove = new DeleteContact(
        repos.contactRepository,
        repos.unitOfWork,
        {
            record(draft) {
                drafts.push(draft);
                return noopDomainEventRecorder.record(draft);
            },
        },
        busyUsage,
    );
    await assert.rejects(() => remove.execute({ contactId: ana.id, context: ctx() }), BusinessConflictError);
    assert.equal((await repos.contactRepository.findById(ana.id))?.id, ana.id);
    assert.equal(drafts.length, 0);
});

void test("R8: un contacto ajeno, inexistente o mal formado es NotFoundError en todos los casos de uso", async () => {
    const { create, get, update, archive, restore, remove } = setup();
    const ana = await create.execute({ context: ctx(), name: "Ana" });
    for (const id of [ana.id, crypto.randomUUID(), "no-es-uuid"]) {
        const context = ctx(OTHER);
        const operations = [
            () => get.execute({ contactId: id, context }),
            () => update.execute({ contactId: id, context, changes: { name: "Robo" } }),
            () => archive.execute({ contactId: id, context }),
            () => restore.execute({ contactId: id, context }),
            () => remove.execute({ contactId: id, context }),
        ];
        for (const operation of operations) await assert.rejects(operation, NotFoundError);
    }
    assert.equal((await get.execute({ contactId: ana.id.toUpperCase(), context: ctx() })).id, ana.id);
});

void test("R4: ListContacts devuelve solo los del solicitante, filtra por estado y texto y pagina", async () => {
    const { create, archive, list } = setup();
    const ana = await create.execute({ context: ctx(), name: "Ana", email: "ana@example.com" });
    await create.execute({ context: ctx(), name: "Beto" });
    const old = await create.execute({ context: ctx(), name: "Carlos" });
    await archive.execute({ contactId: old.id, context: ctx() });
    await create.execute({ context: ctx(OTHER), name: "Ajeno" });

    const page = { page: 1, limit: 10 };
    const all = await list.execute({ context: ctx(), query: { ...page, archived: false } });
    assert.deepEqual(
        all.items.map((contact) => contact.name),
        ["Ana", "Beto"],
    );
    assert.equal(all.total, 2);
    const archived = await list.execute({ context: ctx(), query: { ...page, archived: true } });
    assert.deepEqual(
        archived.items.map((contact) => contact.id),
        [old.id],
    );
    const found = await list.execute({ context: ctx(), query: { ...page, text: "EXAMPLE" } });
    assert.deepEqual(
        found.items.map((contact) => contact.id),
        [ana.id],
    );
    const second = await list.execute({ context: ctx(), query: { page: 2, limit: 1, archived: false } });
    assert.deepEqual(
        second.items.map((contact) => contact.name),
        ["Beto"],
    );
});
