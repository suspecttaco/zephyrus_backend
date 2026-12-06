import { DataSource, type DataSourceOptions } from "typeorm";
import type { PostgresPersistenceConfig } from "../persistence-config.js";
import { migrations } from "./migrations/index.js";
import { entitySchemas } from "./schemas/index.js";

export { entitySchemas };

export type PostgresDataSourceOptions = Extract<DataSourceOptions, { type: "postgres" }>;

export function buildDataSourceOptions(config: PostgresPersistenceConfig): PostgresDataSourceOptions {
    return {
        type: "postgres",
        url: config.databaseUrl,
        entities: entitySchemas,
        migrations,
        migrationsTableName: "schema_migrations",
        migrationsTransactionMode: "all",
        synchronize: false,
        migrationsRun: false,
        dropSchema: false,
        logging: false,
        applicationName: config.applicationName,
        poolSize: config.poolMax,
        connectTimeoutMS: config.connectTimeoutMs,
        extra: { idleTimeoutMillis: 30_000 },
    };
}

export function createDataSource(config: PostgresPersistenceConfig): DataSource {
    return new DataSource(buildDataSourceOptions(config));
}
