import { databaseUrlForFile } from "./test-database-name.js";

const DEFAULT_URL = "postgres://postgres:postgrespassword@localhost:5432/backend_db_test";

// Se carga con --import: cada archivo de prueba recibe su propia base y dos archivos nunca comparten esquema.
const entry = process.argv[1] as string | undefined;
if (process.env.TEST_DB_PER_FILE === "1" && entry) {
    process.env.TEST_DATABASE_URL = databaseUrlForFile(entry, process.env.TEST_DATABASE_URL ?? DEFAULT_URL);
}
