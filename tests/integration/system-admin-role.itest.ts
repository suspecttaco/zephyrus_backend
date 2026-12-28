import { test } from "node:test";
import assert from "node:assert/strict";
import { migrations } from "../../src/infrastructure/postgres/migrations/index.js";
import { migrateToLatest, revertLastMigration } from "../../src/infrastructure/postgres/migrator.js";
import { runAdminCli } from "../../src/infrastructure/admin/cli/admin-cli.js";
import { connectTestDataSource, resolveTestDatabase } from "./postgres-test-support.js";
import { schemaSnapshot } from "./schema-snapshot.js";

const NAME = "SystemAdminRole1793788860000";
const ADMIN_ID = "44444444-4444-4444-8444-444444444441";
const MEMBER_ID = "44444444-4444-4444-8444-444444444442";

void test("la migración renombra el rol global en ambos sentidos sin tocar los demás", async () => {
    const position = migrations.findIndex((migration) => new migration().name === NAME);
    const previous = await connectTestDataSource({ dropSchema: true, migrations: migrations.slice(0, position) });
    await migrateToLatest(previous);
    const expected = await schemaSnapshot(previous);
    await previous.query(
        `INSERT INTO users (id, email, password_hash, name, role, created_at) VALUES
         ('${ADMIN_ID}', 'admin@example.test', 'h', 'A', 'HOUSEHOLD_ADMIN', now()),
         ('${MEMBER_ID}', 'member@example.test', 'h', 'M', 'MEMBER', now())`,
    );
    await previous.destroy();
    const current = await connectTestDataSource({ migrations: migrations.slice(0, position + 1) });
    const roles = async () =>
        (await current.query<{ role: string }[]>(`SELECT role FROM users ORDER BY email`)).map((row) => row.role);
    try {
        assert.deepEqual(await migrateToLatest(current), [NAME]);
        assert.deepEqual(await roles(), ["SYSTEM_ADMIN", "MEMBER"]);
        await assert.rejects(current.query(`UPDATE users SET role = 'HOUSEHOLD_ADMIN'`), /ck_users_role/);
        assert.equal(await revertLastMigration(current), NAME);
        assert.deepEqual(await roles(), ["HOUSEHOLD_ADMIN", "MEMBER"]);
        assert.deepEqual(await schemaSnapshot(current), expected);
        assert.deepEqual(await migrateToLatest(current), [NAME]);
    } finally {
        await current.destroy();
    }
});

void test("la consola concede el rol en PostgreSQL, lo audita y falla con migraciones pendientes", async () => {
    const dataSource = await connectTestDataSource({ dropSchema: true });
    const env = { PERSISTENCE_DRIVER: "postgres", DATABASE_URL: resolveTestDatabase().url };
    const lines: string[] = [];
    const io = { out: (line: string) => lines.push(line), err: (line: string) => lines.push(line) };
    try {
        await migrateToLatest(dataSource);
        await dataSource.query(
            `INSERT INTO users (id, email, password_hash, name, role, created_at, email_verified_at) VALUES
             ('${ADMIN_ID}', 'admin@example.test', 'h', 'A', 'MEMBER', now(), now())`,
        );
        await dataSource.query(
            `INSERT INTO grupos_hogar (id, nombre, creado_por, creado_en, actualizado_en)
             VALUES ('${MEMBER_ID}', 'Casa', '${ADMIN_ID}', now(), now())`,
        );
        await dataSource.query(
            `INSERT INTO miembros_grupo (grupo_id, usuario_id, rol, unido_en)
             VALUES ('${MEMBER_ID}', '${ADMIN_ID}', 'MEMBER', now())`,
        );

        assert.equal(await runAdminCli(["grant", "admin@example.test", "--confirm"], env, io), 0, lines.join("\n"));
        assert.equal(await runAdminCli(["orphan-households"], env, io), 0, lines.join("\n"));
        assert.match(lines[1], new RegExp(MEMBER_ID));
        assert.equal(
            await runAdminCli(["assign-group-admin", MEMBER_ID, ADMIN_ID, "--confirm"], env, io),
            0,
            lines.join("\n"),
        );
        const [{ rol }] = await dataSource.query<{ rol: string }[]>(`SELECT rol FROM miembros_grupo`);
        assert.equal(rol, "GROUP_ADMIN");
        const audit = await dataSource.query<{ accion: string; despues: unknown }[]>(
            `SELECT accion, despues FROM audit_logs`,
        );
        assert.deepEqual(audit, [{ accion: "user.role_changed", despues: { id: ADMIN_ID, role: "SYSTEM_ADMIN" } }]);

        await revertLastMigration(dataSource);
        lines.length = 0;
        assert.equal(await runAdminCli(["orphan-households"], env, io), 1);
        assert.doesNotMatch(lines.join("\n"), /postgres:\/\//);
    } finally {
        await dataSource.destroy();
    }
});
