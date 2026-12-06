import { test } from "node:test";
import assert from "node:assert/strict";
import { contactSnapshot } from "../src/application/event-snapshots.js";
import { DomainAggregate, DomainEventType, aggregateOf } from "../src/domain/domain-event-types.js";
import { Contact, normalizeContactName } from "../src/domain/entities/contact.js";
import { BusinessConflictError, DomainValidationError } from "../src/domain/errors.js";
import { isPersonalAggregate } from "../src/domain/personal-aggregates.js";
import { Email } from "../src/domain/value-objects/email.js";

const OWNER = "11111111-1111-4111-8111-111111111111";
const ID = "22222222-2222-4222-8222-222222222222";
const T0 = new Date("2026-12-01T10:00:00.000Z");
const T1 = new Date("2026-12-02T10:00:00.000Z");

const make = (extra: { name?: string; email?: string | null } = {}): Contact =>
    Contact.create({ id: ID, ownerUserId: OWNER, name: "Ana Lopez", now: T0, ...extra });

void test("R1: create recorta el nombre y deja el contacto activo sin correo", () => {
    const contact = make({ name: "  Ana Lopez  " });
    assert.equal(contact.name, "Ana Lopez");
    assert.equal(contact.email, null);
    assert.equal(contact.isArchived, false);
    assert.equal(contact.createdAt, T0);
    assert.equal(contact.updatedAt, T0);
});

void test("R1: nombre vacio o de 101 caracteres es invalido; 100 es valido", () => {
    assert.throws(() => make({ name: "   " }), DomainValidationError);
    assert.throws(() => make({ name: "a".repeat(101) }), DomainValidationError);
    assert.equal(make({ name: "a".repeat(100) }).name.length, 100);
});

void test("R2: el correo se normaliza a minusculas sin espacios y uno invalido se rechaza", () => {
    assert.equal(make({ email: "  ANA@Example.COM " }).email?.toString(), "ana@example.com");
    assert.equal(make({ email: null }).email, null);
    assert.throws(() => make({ email: "no-es-correo" }), DomainValidationError);
    assert.throws(() => make({ email: `${"a".repeat(250)}@x.co` }), DomainValidationError);
});

void test("R3: normalizeContactName ignora mayusculas y espacios sobrantes", () => {
    assert.equal(normalizeContactName("  ANA   Lopez "), "ana lopez");
    assert.equal(make({ name: "Ana  LOPEZ" }).normalizedName, "ana lopez");
});

void test("R5: rename y changeEmail devuelven una copia nueva y conservan lo demas", () => {
    const contact = make({ email: "ana@example.com" });
    const renamed = contact.rename("Ana Maria", T1);
    assert.equal(renamed.name, "Ana Maria");
    assert.equal(renamed.email?.toString(), "ana@example.com");
    assert.equal(renamed.updatedAt, T1);
    assert.equal(contact.name, "Ana Lopez");
    assert.equal(renamed.changeEmail(null, T1).email, null);
    assert.equal(renamed.changeEmail("Otra@Example.com", T1).email?.toString(), "otra@example.com");
});

void test("R5: un contacto archivado no se edita (conflicto)", () => {
    const archived = make().archive(T1);
    assert.throws(() => archived.rename("Otro"), BusinessConflictError);
    assert.throws(() => archived.changeEmail("a@b.co"), BusinessConflictError);
});

void test("R6: archivar y reactivar alternan el estado y repetir la accion es conflicto", () => {
    const archived = make().archive(T1);
    assert.equal(archived.isArchived, true);
    assert.equal(archived.archivedAt, T1);
    assert.throws(() => archived.archive(), BusinessConflictError);
    const back = archived.reactivate(T1);
    assert.equal(back.isArchived, false);
    assert.equal(back.archivedAt, null);
    assert.throws(() => back.reactivate(), BusinessConflictError);
});

void test("R9: restore reconstruye lo guardado y rechaza fechas incoherentes", () => {
    const original = make({ email: "ana@example.com" }).archive(T1);
    const copy = Contact.restore(original.toProps());
    assert.deepEqual(copy.toProps(), original.toProps());
    assert.throws(() => Contact.restore({ ...original.toProps(), updatedAt: new Date(T0.getTime() - 1) }));
    assert.throws(() => Contact.restore({ ...original.toProps(), archivedAt: new Date(T0.getTime() - 1) }));
    assert.throws(() => Contact.restore({ ...original.toProps(), name: " " }), DomainValidationError);
});

void test("R12: los cinco tipos contact.* pertenecen al agregado contact, que es personal", () => {
    const types = [
        DomainEventType.CONTACT_CREATED,
        DomainEventType.CONTACT_UPDATED,
        DomainEventType.CONTACT_ARCHIVED,
        DomainEventType.CONTACT_RESTORED,
        DomainEventType.CONTACT_DELETED,
    ];
    assert.deepEqual(types, [
        "contact.created",
        "contact.updated",
        "contact.archived",
        "contact.restored",
        "contact.deleted",
    ]);
    for (const type of types) assert.equal(aggregateOf(type), DomainAggregate.CONTACT);
    assert.equal(isPersonalAggregate(DomainAggregate.CONTACT), true);
});

void test("R12: contactSnapshot solo expone id, name y archived, nunca el correo", () => {
    const contact = Contact.restore({
        id: ID,
        ownerUserId: OWNER,
        name: "Ana",
        email: Email.create("ana@example.com"),
        archivedAt: T1,
        createdAt: T0,
        updatedAt: T1,
    });
    assert.deepEqual(contactSnapshot(contact), { id: ID, name: "Ana", archived: true });
    assert.deepEqual(contactSnapshot(make()), { id: ID, name: "Ana Lopez", archived: false });
});
