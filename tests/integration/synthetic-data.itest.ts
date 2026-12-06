import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { DataSource } from "typeorm";
import { seedSynthetic, PROFILES } from "../../scripts/perf/synthetic-data.js";
import { fastPasswordHasher } from "../support/hasher-support.js";
import { openTestDataSource, resolveTestDatabase } from "./postgres-test-support.js";

let dataSource: DataSource;
let passwordHash: string;

before(async () => {
    dataSource = await openTestDataSource();
    passwordHash = await fastPasswordHasher().hash("Perf-only-Passw0rd");
    await seedSynthetic(dataSource, "ci", { passwordHash });
});

after(async () => {
    await dataSource.destroy();
});

interface Snapshot {
    counts: Record<string, number>;
    checksums: Record<string, string>;
    hotShare: number;
    deletedShare: number;
}

async function snapshot(): Promise<Snapshot> {
    const counts: Record<string, number> = {};
    const checksums: Record<string, string> = {};
    for (const table of [
        "users",
        "grupos_hogar",
        "miembros_grupo",
        "gastos",
        "participaciones_gasto",
        "liquidaciones",
    ]) {
        const [row] = await dataSource.query<{ n: string }[]>(`SELECT count(*) AS n FROM ${table}`);
        counts[table] = Number(row.n);
    }
    for (const table of ["gastos", "participaciones_gasto", "liquidaciones"]) {
        const [row] = await dataSource.query<{ total: string; digest: string }[]>(
            `SELECT sum(monto_centavos)::text AS total, md5(string_agg(id::text, ',' ORDER BY id)) AS digest FROM ${table}`,
        );
        checksums[table] = `${row.total}:${row.digest}`;
    }
    const [shares] = await dataSource.query<{ hot: string; deleted: string }[]>(
        `SELECT (count(*) FILTER (WHERE grupo_id = (SELECT id FROM grupos_hogar WHERE seq = 1)))::float / count(*) AS hot,
                (count(eliminado_en))::float / count(*) AS deleted
         FROM gastos`,
    );
    return { counts, checksums, hotShare: Number(shares.hot), deletedShare: Number(shares.deleted) };
}

void test("cargar el perfil ci dos veces deja recuentos, sumas de control y reparto idénticos", async () => {
    await seedSynthetic(dataSource, "ci", { passwordHash });
    const first = await snapshot();
    await seedSynthetic(dataSource, "ci", { passwordHash });
    const second = await snapshot();
    assert.deepEqual(second, first);
    assert.equal(first.counts.gastos, PROFILES.ci.expenses);
    assert.equal(first.counts.liquidaciones, PROFILES.ci.settlements);
    assert.equal(first.counts.participaciones_gasto, PROFILES.ci.expenses * PROFILES.ci.participationsPerExpense);
    assert.equal(first.counts.grupos_hogar, PROFILES.ci.groups);
    assert.equal(first.counts.miembros_grupo, PROFILES.ci.groups * 10);
});

void test("el hogar caliente concentra el 20 % de los gastos y el 10 % está eliminado, con un punto de tolerancia", async () => {
    const { hotShare, deletedShare } = await snapshot();
    assert.ok(Math.abs(hotShare - 0.2) <= 0.01, `hot share ${String(hotShare)}`);
    assert.ok(Math.abs(deletedShare - 0.1) <= 0.01, `deleted share ${String(deletedShare)}`);
});

void test("las liquidaciones cubren los cinco estados y respetan las restricciones de la tabla", async () => {
    const states = await dataSource.query<{ estado: string }[]>(
        "SELECT DISTINCT estado FROM liquidaciones ORDER BY estado",
    );
    assert.deepEqual(
        states.map((row) => row.estado),
        ["CALCULATED_PENDING", "CANCELLED", "NOTIFIED", "PAID_UNDER_REVIEW", "VERIFIED_SETTLED"],
    );
    const [parties] = await dataSource.query<{ n: string }[]>(
        "SELECT count(*) AS n FROM liquidaciones WHERE de_usuario_id = para_usuario_id",
    );
    assert.equal(Number(parties.n), 0);
});

void test("los hogares tienen diez miembros distintos y el usuario administrador existe con el hash recibido", async () => {
    const sizes = await dataSource.query<{ n: string }[]>(
        "SELECT count(DISTINCT usuario_id) AS n FROM miembros_grupo GROUP BY grupo_id",
    );
    assert.equal(sizes.length, PROFILES.ci.groups);
    assert.ok(sizes.every((row) => Number(row.n) === 10));
    const [admin] = await dataSource.query<{ role: string; password_hash: string }[]>(
        "SELECT role, password_hash FROM users WHERE email = 'perf-user-1@example.test'",
    );
    assert.equal(admin.role, "HOUSEHOLD_ADMIN");
    assert.equal(admin.password_hash, passwordHash);
});

void test("sembrar una base fuera de la guarda se rechaza sin vaciar nada", async () => {
    const maintenance = new DataSource({ type: "postgres", url: resolveTestDatabase().maintenanceUrl });
    await maintenance.initialize();
    try {
        await assert.rejects(() => seedSynthetic(maintenance, "ci", { passwordHash }), /refusing to run/);
    } finally {
        await maintenance.destroy();
    }
});
