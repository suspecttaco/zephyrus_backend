import type {
    IDataRetentionRepository,
    StorageSize,
    StoredRetentionCategory,
} from "../../domain/repositories/data-retention-repository.js";
import { PostgresRepository } from "./postgres-repository.js";

interface Target {
    table: string;
    key: string;
    where: string;
    order: string;
}

const TARGETS: Readonly<Record<StoredRetentionCategory, Target>> = {
    sessions: { table: "sesiones_refresco", key: "id", where: "expires_at < $1", order: "expires_at" },
    account_tokens: { table: "tokens_cuenta", key: "id", where: "expires_at < $1", order: "expires_at" },
    expense_requests: {
        table: "solicitudes_gasto",
        key: "usuario_id, clave",
        where: "creado_en < $1",
        order: "creado_en",
    },
    household_invitations: { table: "invitaciones_hogar", key: "id", where: "expira_en < $1", order: "expira_en" },
};

export class PostgresDataRetentionRepository extends PostgresRepository implements IDataRetentionRepository {
    count(category: StoredRetentionCategory, before: Date): Promise<number> {
        const { table, where } = TARGETS[category];
        return this.guard(async () => {
            const [row] = await this.manager.query<{ total: string }[]>(
                `SELECT count(*) AS total FROM ${table} WHERE ${where}`,
                [before],
            );
            return Number(row.total);
        });
    }

    delete(category: StoredRetentionCategory, before: Date, limit: number): Promise<number> {
        const { table, key, where, order } = TARGETS[category];
        // SKIP LOCKED: dos pasadas a la vez, o una petición que sostiene la fila, no se esperan entre sí.
        const sql = `WITH borradas AS (
                DELETE FROM ${table} WHERE (${key}) IN
                    (SELECT ${key} FROM ${table} WHERE ${where} ORDER BY ${order} LIMIT $2 FOR UPDATE SKIP LOCKED)
                RETURNING 1
            ) SELECT count(*) AS total FROM borradas`;
        return this.guard(async () => {
            const [row] = await this.manager.query<{ total: string }[]>(sql, [before, limit]);
            return Number(row.total);
        });
    }

    size(): Promise<StorageSize | null> {
        return this.guard(async () => {
            const [database] = await this.manager.query<{ bytes: string }[]>(
                "SELECT pg_database_size(current_database()) AS bytes",
            );
            const tables = await this.manager.query<{ table: string; bytes: string }[]>(
                `SELECT c.relname AS "table", pg_total_relation_size(c.oid) AS bytes
                 FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
                 WHERE n.nspname = current_schema() AND c.relkind = 'r'
                 ORDER BY bytes DESC, c.relname`,
            );
            return {
                databaseBytes: Number(database.bytes),
                tables: tables.map((row) => ({ table: row.table, bytes: Number(row.bytes) })),
            };
        });
    }
}
