import { DEFAULT_REMINDER_SETTINGS } from "../../src/domain/entities/user-preferences.js";
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import type { DataSource } from "typeorm";
import { AuditLogSink } from "../../src/application/audit-log-sink.js";
import { DomainAggregate, DomainEventType } from "../../src/domain/domain-event-types.js";
import { DomainEvent } from "../../src/domain/entities/domain-event.js";
import { UserPreferences } from "../../src/domain/entities/user-preferences.js";
import { defineUserPreferencesRepositoryContract } from "../contracts/user-preferences-repository-contract.js";
import { DEMO_USER_ID, OTHER_USER_ID } from "../contracts/fixtures.js";
import { createPostgresBackend, openTestDataSource } from "./postgres-test-support.js";

let dataSource: DataSource;

before(async () => {
    dataSource = await openTestDataSource();
});

after(async () => {
    await dataSource.destroy();
});

defineUserPreferencesRepositoryContract("postgres", () => createPostgresBackend(dataSource));

const insertRow = (userId: string, json: string) =>
    dataSource.query(
        `INSERT INTO preferencias_usuario (user_id, preferences, updated_at) VALUES ($1, $2::jsonb, now())`,
        [userId, json],
    );

void test("R9: los CHECK rechazan un valor que no es objeto y uno de más de 2048 bytes, y la FK rechaza un usuario inexistente", async () => {
    await createPostgresBackend(dataSource);
    await assert.rejects(insertRow(DEMO_USER_ID, "[]"), /ck_preferencias_usuario_objeto/);
    await assert.rejects(insertRow(DEMO_USER_ID, '"USD"'), /ck_preferencias_usuario_objeto/);
    await assert.rejects(
        insertRow(DEMO_USER_ID, JSON.stringify({ padding: "x".repeat(2100) })),
        /ck_preferencias_usuario_tamano/,
    );
    await assert.rejects(insertRow("99999999-9999-4999-8999-999999999999", "{}"), /fk_preferencias_usuario_user/);
    await insertRow(DEMO_USER_ID, JSON.stringify({ currency: "USD" }));
    await assert.rejects(insertRow(DEMO_USER_ID, "{}"), /pk_preferencias_usuario/);
});

void test("R9: no hay CHECK sobre claves ni valores: una clave futura se guarda sin migrar", async () => {
    const { repos } = await createPostgresBackend(dataSource);
    await insertRow(DEMO_USER_ID, JSON.stringify({ firstWeekday: "MON", currency: "ZZZ" }));
    await insertRow(OTHER_USER_ID, JSON.stringify({ firstWeekday: "MON", theme: "DARK" }));
    assert.deepEqual((await repos.userPreferencesRepository.findByUser(DEMO_USER_ID)).explicit, {});
    assert.deepEqual((await repos.userPreferencesRepository.findByUser(OTHER_USER_ID)).explicit, { theme: "DARK" });
});

void test("R10: una fila con claves y valores inválidos se lee con los defectos y el siguiente cambio la depura en la base", async () => {
    const { repos } = await createPostgresBackend(dataSource);
    await insertRow(DEMO_USER_ID, JSON.stringify({ currency: "JPY", locale: "fr-FR", theme: "DARK", legacy: 1 }));
    const read = await repos.userPreferencesRepository.findByUser(DEMO_USER_ID);
    assert.deepEqual(read.effective(), {
        currency: "MXN",
        theme: "DARK",
        locale: "es-MX",
        timeZone: "America/Mexico_City",
        palette: "BOSQUE",
        ...DEFAULT_REMINDER_SETTINGS,
    });
    const now = new Date("2026-12-11T10:00:00.000Z");
    await repos.userPreferencesRepository.save(read.apply({ currency: "EUR" }, now).preferences);
    const rows = await dataSource.query<{ preferences: unknown }[]>(
        `SELECT preferences FROM preferencias_usuario WHERE user_id = $1`,
        [DEMO_USER_ID],
    );
    assert.deepEqual(rows[0].preferences, { currency: "EUR", theme: "DARK" });
});

void test("R13: borrar el usuario elimina su fila por la FK en cascada y las de otros siguen", async () => {
    const { repos } = await createPostgresBackend(dataSource);
    const now = new Date("2026-12-11T10:00:00.000Z");
    await repos.userPreferencesRepository.save(
        UserPreferences.empty(DEMO_USER_ID).apply({ theme: "DARK" }, now).preferences,
    );
    await repos.userPreferencesRepository.save(
        UserPreferences.empty(OTHER_USER_ID).apply({ theme: "SYSTEM" }, now).preferences,
    );
    await dataSource.query(`DELETE FROM sesiones_refresco WHERE user_id = $1`, [DEMO_USER_ID]);
    await dataSource.query(`DELETE FROM miembros_grupo`);
    await dataSource.query(`DELETE FROM grupos_hogar WHERE creado_por = $1`, [DEMO_USER_ID]);
    await dataSource.query(`DELETE FROM users WHERE id = $1`, [DEMO_USER_ID]);
    const left = await dataSource.query<{ user_id: string }[]>(`SELECT user_id FROM preferencias_usuario`);
    assert.deepEqual(
        left.map((row) => row.user_id),
        [OTHER_USER_ID],
    );
    assert.equal((await repos.userPreferencesRepository.findByUser(DEMO_USER_ID)).updatedAt, null);
});

void test("R9: el tipo y el agregado nuevos se admiten en eventos_dominio y audit_logs", async () => {
    const { repos } = await createPostgresBackend(dataSource);
    const event = DomainEvent.create({
        id: crypto.randomUUID(),
        type: DomainEventType.USER_PREFERENCES_UPDATED,
        aggregate: DomainAggregate.USER_PREFERENCES,
        aggregateId: DEMO_USER_ID,
        groupId: null,
        actorId: DEMO_USER_ID,
        ipAddress: null,
        occurredAt: new Date("2026-12-11T10:00:00.000Z"),
        payload: { changed: ["theme"] },
        before: { theme: "LIGHT" },
        after: { theme: "DARK" },
    });
    await repos.unitOfWork.run(async () => {
        const stored = await repos.eventRepository.append(event);
        await new AuditLogSink(repos.auditLogRepository).onRecorded(stored);
        assert.ok(stored.sequence > 0);
    });
    const audited = await dataSource.query<{ accion: string; entidad: string }[]>(
        `SELECT accion, entidad FROM audit_logs WHERE entidad = 'user_preferences'`,
    );
    assert.deepEqual(audited, [{ accion: "user_preferences.updated", entidad: "user_preferences" }]);
});

void test("R9: la lectura por clave primaria usa pk_preferencias_usuario", async () => {
    await createPostgresBackend(dataSource);
    await insertRow(DEMO_USER_ID, "{}");
    const plan = await dataSource.transaction(async (manager) => {
        await manager.query("SET LOCAL enable_seqscan = off");
        const rows = await manager.query<Record<string, string>[]>(
            `EXPLAIN SELECT * FROM "preferencias_usuario" WHERE "user_id" = $1`,
            [DEMO_USER_ID],
        );
        return rows.map((row) => row["QUERY PLAN"]).join("\n");
    });
    assert.match(plan, /pk_preferencias_usuario/);
});
