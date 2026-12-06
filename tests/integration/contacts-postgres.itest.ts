import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import type { DataSource } from "typeorm";
import { AuditLogSink } from "../../src/application/audit-log-sink.js";
import { DomainEventBus } from "../../src/application/domain-event-bus.js";
import { TransactionalDomainEventRecorder } from "../../src/application/domain-event-recorder.js";
import { CreateContact } from "../../src/application/use-cases/contacts/create-contact.js";
import { Contact } from "../../src/domain/entities/contact.js";
import { ForeignKeyViolationError, PersistenceError, UniqueConstraintViolationError } from "../../src/domain/errors.js";
import { translatePersistenceError } from "../../src/infrastructure/postgres/postgres-error-translator.js";
import { toContactRow } from "../../src/infrastructure/postgres/row-mappers.js";
import { contactSchema } from "../../src/infrastructure/postgres/schemas/index.js";
import { defineContactRepositoryContract } from "../contracts/contact-repository-contract.js";
import { DEMO_USER_ID, OTHER_USER_ID } from "../contracts/fixtures.js";
import { createPostgresBackend, openTestDataSource } from "./postgres-test-support.js";

let dataSource: DataSource;

before(async () => {
    dataSource = await openTestDataSource();
});

after(async () => {
    await dataSource.destroy();
});

defineContactRepositoryContract("postgres", () => createPostgresBackend(dataSource));

function contactRow(overrides: Record<string, unknown> = {}) {
    const contact = Contact.create({
        id: randomUUID(),
        ownerUserId: DEMO_USER_ID,
        name: `Contacto ${randomUUID()}`,
        now: new Date("2026-12-01T10:00:00.000Z"),
    });
    return { ...toContactRow(contact), ...overrides };
}

async function rejectionOf(operation: () => Promise<unknown>): Promise<unknown> {
    try {
        await operation();
    } catch (error) {
        return translatePersistenceError(error);
    }
    return assert.fail("la restriccion debia rechazar la fila");
}

async function constraintOf(operation: () => Promise<unknown>): Promise<string | null> {
    const error = await rejectionOf(operation);
    assert.ok(error instanceof PersistenceError);
    return (error.cause as { constraint: string | null }).constraint;
}

const insertContact = (overrides: Record<string, unknown>) => async () => {
    await createPostgresBackend(dataSource);
    return dataSource.getRepository(contactSchema).insert(contactRow(overrides));
};

void test("R9: los CHECK de nombre, nombre normalizado, correo y archivado rechazan filas invalidas", async () => {
    const cases: [string, Record<string, unknown>][] = [
        ["ck_contactos_nombre", { nombre: "   " }],
        ["ck_contactos_nombre", { nombre: "x".repeat(101) }],
        ["ck_contactos_nombre_normalizado", { nombre_normalizado: "" }],
        ["ck_contactos_correo", { correo: "Ana@Example.com" }],
        ["ck_contactos_correo", { correo: " ana@example.com" }],
        ["ck_contactos_correo", { correo: `${"a".repeat(250)}@x.co` }],
        ["ck_contactos_archivado", { archivado_en: new Date("2026-11-01T00:00:00.000Z") }],
    ];
    for (const [constraint, overrides] of cases) {
        assert.equal(await constraintOf(insertContact(overrides)), constraint, JSON.stringify(overrides));
    }
});

void test("R9: una fila valida con y sin correo y con archivado posterior se acepta", async () => {
    await createPostgresBackend(dataSource);
    const repository = dataSource.getRepository(contactSchema);
    await repository.insert(contactRow({ correo: "ana@example.com" }));
    await repository.insert(contactRow({ archivado_en: new Date("2026-12-02T00:00:00.000Z") }));
    await repository.insert(contactRow());
    assert.equal(await repository.count(), 3);
});

void test("R9: los indices unicos parciales rechazan correo repetido y nombre activo repetido", async () => {
    await createPostgresBackend(dataSource);
    const repository = dataSource.getRepository(contactSchema);
    await repository.insert(contactRow({ correo: "ana@example.com", nombre_normalizado: "ana" }));
    assert.equal(
        await constraintOf(() => repository.insert(contactRow({ correo: "ana@example.com" }))),
        "uq_contactos_usuario_correo",
    );
    assert.ok(
        (await rejectionOf(() => repository.insert(contactRow({ nombre_normalizado: "ana" })))) instanceof
            UniqueConstraintViolationError,
    );
    await repository.insert(contactRow({ nombre_normalizado: "ana", usuario_id: OTHER_USER_ID }));
    await repository.insert(
        contactRow({ nombre_normalizado: "ana", archivado_en: new Date("2026-12-02T00:00:00.000Z") }),
    );
    assert.equal(await repository.count(), 3);
});

void test("R9: el dueno inexistente se traduce a ForeignKeyViolationError y borrar un dueno con contactos se restringe", async () => {
    assert.ok((await rejectionOf(insertContact({ usuario_id: randomUUID() }))) instanceof ForeignKeyViolationError);
    await createPostgresBackend(dataSource);
    await dataSource.getRepository(contactSchema).insert(contactRow());
    const error = await rejectionOf(() => dataSource.query(`DELETE FROM "users" WHERE "id" = $1`, [DEMO_USER_ID]));
    assert.ok(error instanceof ForeignKeyViolationError);
});

const count = async (sql: string): Promise<number> =>
    Number((await dataSource.query<{ total: string }[]>(sql))[0].total);

void test("R12: el alta guarda contacto, evento y bitacora juntos y un fallo del evento revierte los tres", async () => {
    const { repos } = await createPostgresBackend(dataSource);
    let failing = false;
    const recorder = new TransactionalDomainEventRecorder({
        events: repos.eventRepository,
        unitOfWork: repos.unitOfWork,
        bus: new DomainEventBus(),
        sinks: [
            new AuditLogSink(repos.auditLogRepository),
            { onRecorded: () => (failing ? Promise.reject(new Error("sink roto")) : Promise.resolve()) },
        ],
    });
    const create = new CreateContact(repos.contactRepository, repos.unitOfWork, recorder);

    const contact = await create.execute({ context: { ownerUserId: DEMO_USER_ID }, name: "Ana" });
    assert.equal(await count(`SELECT count(*) AS total FROM contactos`), 1);
    assert.equal(await count(`SELECT count(*) AS total FROM eventos_dominio WHERE agregado = 'contact'`), 1);
    assert.equal(await count(`SELECT count(*) AS total FROM audit_logs WHERE entidad = 'contact'`), 1);
    const [event] = await dataSource.query<{ agregado_id: string; grupo_id: string | null; despues: object }[]>(
        `SELECT agregado_id, grupo_id, despues FROM eventos_dominio WHERE agregado = 'contact'`,
    );
    assert.equal(event.agregado_id, contact.id);
    assert.equal(event.grupo_id, null);
    assert.deepEqual(event.despues, { id: contact.id, name: "Ana", archived: false });

    failing = true;
    await assert.rejects(() => create.execute({ context: { ownerUserId: DEMO_USER_ID }, name: "Beto" }), /sink roto/);
    assert.equal(await count(`SELECT count(*) AS total FROM contactos`), 1);
    assert.equal(await count(`SELECT count(*) AS total FROM eventos_dominio WHERE agregado = 'contact'`), 1);
    assert.equal(await count(`SELECT count(*) AS total FROM audit_logs WHERE entidad = 'contact'`), 1);
});
