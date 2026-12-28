import type { DataSource } from "typeorm";
import { SettlementStatus } from "../../src/domain/enums.js";
import { assertPerfDatabaseName } from "./database.js";

export { assertPerfDatabaseName };

export type PerfProfile = "ci" | "standard" | "large";

export interface ProfileSpec {
    users: number;
    groups: number;
    expenses: number;
    settlements: number;
    participationsPerExpense: number;
}

export const PROFILES: Readonly<Record<PerfProfile, ProfileSpec>> = {
    ci: { users: 100, groups: 40, expenses: 60_000, settlements: 20_000, participationsPerExpense: 2 },
    standard: { users: 2_000, groups: 200, expenses: 300_000, settlements: 100_000, participationsPerExpense: 3 },
    large: { users: 5_000, groups: 500, expenses: 1_500_000, settlements: 500_000, participationsPerExpense: 3 },
};

export const MEMBERS_PER_GROUP = 10;
export const CATEGORY_COUNT = 20;
export const PERF_ADMIN_EMAIL = "perf-user-1@example.test";

const DATA_TABLES = ["gastos", "participaciones_gasto", "liquidaciones", "miembros_grupo", "grupos_hogar", "users"];
const VACUUMED_TABLES = [...DATA_TABLES, "categorias_gasto"];
const HOURS_IN_36_MONTHS = 36 * 30 * 24;

export interface PerfFixtures {
    profile: PerfProfile;
    hotGroupId: string;
    averageGroupId: string;
    adminUserId: string;
    adminEmail: string;
    secondUserId: string;
    categoryId: string;
    expenseIds: string[];
    participationExpenseId: string;
    month: string;
    rangeFrom: Date;
    rangeTo: Date;
}

export function isPerfProfile(value: string): value is PerfProfile {
    return value in PROFILES;
}

// Mezcla multiplicativa de n: reparte categorías, pagadores, estados y borrados sin correlacionarlos con n % 5,
// que decide el hogar caliente, y sin recurrir a random() (la misma entrada da siempre el mismo contenido).
const MIX = "((n * 2654435761) % 4294967296 / 65536)";
const GROUP_OF = (groups: number) => `CASE WHEN n % 5 = 0 THEN 1 ELSE 2 + (n % ${String(groups - 1)}) END`;
// El usuario 1 ocupa un puesto de miembro del hogar promedio (seq 2): las cargas por HTTP lo consultan y su rol de
// sistema no da acceso a hogares ajenos.
const MEMBER_USER_SEQ = (groupExpr: string, memberExpr: string, users: number) =>
    `CASE WHEN (${groupExpr}) = 2 AND (${memberExpr}) % ${String(MEMBERS_PER_GROUP)} = 1 THEN 1
          ELSE ((${groupExpr} - 1) * ${String(MEMBERS_PER_GROUP)} + (${memberExpr}) % ${String(MEMBERS_PER_GROUP)}) % ${String(users)} + 1 END`;
// Los validadores de la API exigen versión y variante RFC 4122: md5 a secas produce UUID que se rechazan.
export const SYNTHETIC_UUID = (expr: string) =>
    `overlay(overlay(md5(${expr}) placing '4' from 13) placing '8' from 17)::uuid`;
const CATEGORY_ID = (expr: string) => `('c0000000-0000-4000-8000-' || lpad((${expr})::text, 12, '0'))::uuid`;

function validate(spec: ProfileSpec): void {
    const positive = [spec.users, spec.groups, spec.expenses, spec.settlements, spec.participationsPerExpense];
    if (!positive.every((value) => Number.isSafeInteger(value) && value > 0)) throw new Error("invalid profile");
    if (spec.users < MEMBERS_PER_GROUP || spec.groups < 3) throw new Error("invalid profile");
    if (spec.participationsPerExpense > MEMBERS_PER_GROUP) throw new Error("invalid profile");
}

async function resetSequence(dataSource: DataSource, table: string, last: number): Promise<void> {
    await dataSource.query(`SELECT setval(pg_get_serial_sequence('${table}', 'seq'), $1)`, [last]);
}

export async function seedSynthetic(
    dataSource: DataSource,
    profile: PerfProfile,
    options: { passwordHash: string },
): Promise<PerfFixtures> {
    const spec = PROFILES[profile];
    validate(spec);
    const [{ db }] = await dataSource.query<{ db: string }[]>("SELECT current_database() AS db");
    assertPerfDatabaseName(db);

    const { users, groups, expenses, settlements, participationsPerExpense: shares } = spec;
    const states = Object.values(SettlementStatus)
        .map((state) => `'${state}'`)
        .join(", ");
    const verified = Object.values(SettlementStatus).indexOf(SettlementStatus.VERIFIED_SETTLED) + 1;
    const underReview = Object.values(SettlementStatus).indexOf(SettlementStatus.PAID_UNDER_REVIEW) + 1;

    await dataSource.transaction(async (manager) => {
        await manager.query(`TRUNCATE ${DATA_TABLES.join(", ")} RESTART IDENTITY CASCADE`);

        await manager.query(
            `INSERT INTO users (id, seq, email, password_hash, name, created_at, role)
             SELECT ${SYNTHETIC_UUID("'usuario:' || n")}, n, 'perf-user-' || n || '@example.test', $1, 'Usuario ' || n,
                    timestamptz '2024-01-01T00:00:00Z' + n * interval '1 minute',
                    CASE WHEN n = 1 THEN 'SYSTEM_ADMIN' ELSE 'MEMBER' END
             FROM generate_series(1::bigint, ${String(users)}) AS n`,
            [options.passwordHash],
        );
        await manager.query(
            `INSERT INTO grupos_hogar (id, seq, nombre, creado_por, creado_en, actualizado_en)
             SELECT ${SYNTHETIC_UUID("'grupo:' || n")}, n, 'Hogar ' || n, u.id,
                    timestamptz '2024-01-01T00:00:00Z' + n * interval '1 minute',
                    timestamptz '2024-01-01T00:00:00Z' + n * interval '1 minute'
             FROM generate_series(1::bigint, ${String(groups)}) AS n
             JOIN users u ON u.seq = ${MEMBER_USER_SEQ("n", "0", users)}`,
        );
        await manager.query(
            `INSERT INTO miembros_grupo (grupo_id, usuario_id, seq, rol, unido_en)
             SELECT g.id, u.id, (g.seq - 1) * ${String(MEMBERS_PER_GROUP)} + k + 1,
                    CASE k WHEN 0 THEN 'GROUP_ADMIN' WHEN ${String(MEMBERS_PER_GROUP - 1)} THEN 'READER' ELSE 'MEMBER' END,
                    timestamptz '2024-01-01T00:00:00Z'
             FROM grupos_hogar g
             CROSS JOIN generate_series(0, ${String(MEMBERS_PER_GROUP - 1)}) AS k
             JOIN users u ON u.seq = ${MEMBER_USER_SEQ("g.seq", "k", users)}`,
        );
        await manager.query(
            `INSERT INTO categorias_gasto (id, nombre, creado_en, actualizado_en)
             SELECT ${CATEGORY_ID("n")}, 'Categoria sintetica ' || n,
                    timestamptz '2026-11-01T00:00:00Z', timestamptz '2026-11-01T00:00:00Z'
             FROM generate_series(1, ${String(CATEGORY_COUNT)}) AS n
             ON CONFLICT DO NOTHING`,
        );

        await manager.query(
            `INSERT INTO gastos (id, seq, grupo_id, folio, pagado_por, categoria_id, descripcion, monto_centavos, fecha,
                                 creado_en, actualizado_en, eliminado_en)
             SELECT ${SYNTHETIC_UUID("'gasto:' || b.n")}, b.n, g.id, ROW_NUMBER() OVER (PARTITION BY g.id ORDER BY b.n), u.id, ${CATEGORY_ID("1 + (b.h / 7) % 20")},
                    'Gasto sintetico ' || b.n, 100 + (b.n * 37) % 90000, b.fecha,
                    b.fecha + ((b.n * 31) % 72) * interval '1 hour',
                    b.fecha + ((b.n * 31) % 72) * interval '1 hour',
                    CASE WHEN b.h % 10 = 0 THEN b.fecha + ((b.n * 31) % 72) * interval '1 hour' + interval '1 day' END
             FROM (
                 SELECT n, ${MIX} AS h, ${GROUP_OF(groups)} AS gi,
                        timestamptz '2024-01-01T00:00:00Z' + ((n * 7919) % ${String(HOURS_IN_36_MONTHS)}) * interval '1 hour' AS fecha
                 FROM generate_series(1::bigint, ${String(expenses)}) AS n
             ) b
             JOIN grupos_hogar g ON g.seq = b.gi
             JOIN users u ON u.seq = ${MEMBER_USER_SEQ("b.gi", "(b.h / 13) % 10", users)}`,
        );
        await manager.query(
            `INSERT INTO participaciones_gasto (id, seq, gasto_id, usuario_id, monto_centavos, creado_en, eliminado_en)
             SELECT ${SYNTHETIC_UUID("'participacion:' || e.seq || ':' || k")}, (e.seq - 1) * ${String(shares)} + k + 1, e.id, u.id,
                    1000 + (e.seq * 13 + k * 7) % 5000, e.creado_en, e.eliminado_en
             FROM gastos e
             JOIN grupos_hogar g ON g.id = e.grupo_id
             CROSS JOIN generate_series(0, ${String(shares - 1)}) AS k
             JOIN users u ON u.seq = ${MEMBER_USER_SEQ("g.seq", "(e.seq / 7 + k)", users)}`,
        );
        await manager.query(
            `INSERT INTO liquidaciones (id, seq, grupo_id, de_usuario_id, para_usuario_id, monto_centavos, estado,
                                        pagado_en, verificado_en, creado_en, actualizado_en, eliminado_en)
             SELECT ${SYNTHETIC_UUID("'liquidacion:' || b.n")}, b.n, g.id, de.id, para.id, 500 + (b.n * 53) % 50000, b.estado,
                    CASE WHEN b.estado_idx IN (${String(underReview)}, ${String(verified)}) THEN b.creado + interval '2 days' END,
                    CASE WHEN b.estado_idx = ${String(verified)} THEN b.creado + interval '3 days' END,
                    b.creado, b.creado,
                    CASE WHEN b.h % 10 = 0 THEN b.creado + interval '4 days' END
             FROM (
                 SELECT n, ${MIX} AS h, ${GROUP_OF(groups)} AS gi, 1 + (${MIX} / 11) % 5 AS estado_idx,
                        (ARRAY[${states}])[1 + (${MIX} / 11) % 5] AS estado,
                        timestamptz '2024-01-01T00:00:00Z' + ((n * 104729) % ${String(HOURS_IN_36_MONTHS)}) * interval '1 hour' AS creado
                 FROM generate_series(1::bigint, ${String(settlements)}) AS n
             ) b
             JOIN grupos_hogar g ON g.seq = b.gi
             JOIN users de ON de.seq = ${MEMBER_USER_SEQ("b.gi", "(b.h / 5) % 10", users)}
             JOIN users para ON para.seq = ${MEMBER_USER_SEQ("b.gi", `(b.h / 5) % 10 + 1 + (b.h / 3) % ${String(MEMBERS_PER_GROUP - 1)}`, users)}`,
        );
    });

    await resetSequence(dataSource, "users", users);
    await resetSequence(dataSource, "grupos_hogar", groups);
    await resetSequence(dataSource, "miembros_grupo", groups * MEMBERS_PER_GROUP);
    await resetSequence(dataSource, "gastos", expenses);
    await resetSequence(dataSource, "participaciones_gasto", expenses * shares);
    await resetSequence(dataSource, "liquidaciones", settlements);
    // VACUUM además de ANALYZE: sin mapa de visibilidad un Index Only Scan siempre visita el heap y el plan no es el del servicio en régimen.
    for (const table of VACUUMED_TABLES) await dataSource.query(`VACUUM (ANALYZE) ${table}`);
    return loadFixtures(dataSource, profile);
}

export async function loadFixtures(dataSource: DataSource, profile: PerfProfile): Promise<PerfFixtures> {
    const ids = async (sql: string, parameters: unknown[] = []): Promise<string[]> =>
        (await dataSource.query<{ id: string }[]>(sql, parameters)).map((row) => row.id);
    const [hotGroupId, averageGroupId] = await ids("SELECT id FROM grupos_hogar WHERE seq IN (1, 2) ORDER BY seq");
    const [adminUserId, secondUserId] = await ids("SELECT id FROM users WHERE seq IN (1, 2) ORDER BY seq");
    const expenseIds = await ids(
        "SELECT id FROM gastos WHERE grupo_id = $1 AND eliminado_en IS NULL ORDER BY seq LIMIT 100",
        [hotGroupId],
    );
    return {
        profile,
        hotGroupId,
        averageGroupId,
        adminUserId,
        adminEmail: PERF_ADMIN_EMAIL,
        secondUserId,
        categoryId: "c0000000-0000-4000-8000-000000000008",
        expenseIds,
        participationExpenseId: expenseIds[0],
        month: "2025-06",
        rangeFrom: new Date("2025-01-01T00:00:00.000Z"),
        rangeTo: new Date("2025-04-01T00:00:00.000Z"),
    };
}
