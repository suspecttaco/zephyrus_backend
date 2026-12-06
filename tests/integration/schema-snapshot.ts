import type { DataSource } from "typeorm";

export interface SchemaSnapshot {
    columns: unknown[];
    constraints: unknown[];
    indexes: unknown[];
    sequences: unknown[];
}

const CONTROL_TABLE = "schema_migrations";

// Las columnas se ordenan por nombre: ALTER TABLE ... ADD las deja al final y el orden físico no es semántico.
export async function schemaSnapshot(dataSource: DataSource): Promise<SchemaSnapshot> {
    const columns = await dataSource.query<unknown[]>(
        `SELECT table_name, column_name, data_type, udt_name, is_nullable, column_default,
                character_maximum_length, numeric_precision, datetime_precision
         FROM information_schema.columns
         WHERE table_schema = 'public' AND table_name <> $1
         ORDER BY table_name, column_name`,
        [CONTROL_TABLE],
    );
    const constraints = await dataSource.query<unknown[]>(
        `SELECT t.relname AS table_name, c.conname, c.contype, pg_get_constraintdef(c.oid) AS definition
         FROM pg_constraint c JOIN pg_class t ON t.oid = c.conrelid
         WHERE t.relnamespace = 'public'::regnamespace AND t.relname <> $1
         ORDER BY t.relname, c.conname`,
        [CONTROL_TABLE],
    );
    const indexes = await dataSource.query<unknown[]>(
        `SELECT tablename, indexname, indexdef FROM pg_indexes
         WHERE schemaname = 'public' AND tablename <> $1
         ORDER BY tablename, indexname`,
        [CONTROL_TABLE],
    );
    const sequences = await dataSource.query<unknown[]>(
        `SELECT s.sequence_name, s.data_type, s.start_value, s.minimum_value, s.maximum_value, s.increment, s.cycle_option,
                (SELECT t.relname || '.' || a.attname
                 FROM pg_depend d
                 JOIN pg_class t ON t.oid = d.refobjid
                 JOIN pg_attribute a ON a.attrelid = d.refobjid AND a.attnum = d.refobjsubid
                 WHERE d.objid = ('public.' || s.sequence_name)::regclass AND d.deptype = 'a') AS owned_by
         FROM information_schema.sequences s
         WHERE s.sequence_schema = 'public' AND s.sequence_name <> $1
         ORDER BY s.sequence_name`,
        [`${CONTROL_TABLE}_id_seq`],
    );
    return { columns, constraints, indexes, sequences };
}
