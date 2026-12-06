import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

const ROOT = new URL("..", import.meta.url).pathname;
const COMPOSE_PATH = join(ROOT, "docker-compose.yml");
const read = (name: string): string => readFileSync(join(ROOT, name), "utf8");

const envExample = read(".env.example");
const readme = read("_old_README.md");
const script = read("scripts/backup/pg-backup.sh");
const manifest = JSON.parse(read("package.json")) as { scripts: Record<string, string> };

function composeBlock(compose: string, key: string): string {
    const lines = compose.split("\n");
    const start = lines.findIndex((line) => line === `  ${key}:`);
    if (start < 0) return "";
    const block: string[] = [];
    for (const line of lines.slice(start + 1)) {
        if (/^ {0,2}\S/.test(line)) break;
        block.push(line);
    }
    return block.join("\n");
}

void describe("servicio backup de Compose", { skip: !existsSync(COMPOSE_PATH) }, () => {
    const compose = existsSync(COMPOSE_PATH) ? readFileSync(COMPOSE_PATH, "utf8") : "";
    const backup = composeBlock(compose, "backup");

    void test("R1: usa postgres:16-alpine, reinicio salvo parada y ejecuta el bucle del script", () => {
        assert.ok(backup.length > 0, "servicio backup declarado");
        assert.match(backup, /image: postgres:16-alpine/);
        assert.match(backup, /restart: unless-stopped/);
        assert.match(backup, /entrypoint: \["sh", "\/opt\/backup\/pg-backup\.sh"\]/);
        assert.match(backup, /command: \["loop"\]/);
    });

    void test("R1: espera a que postgres este sano y no publica puertos", () => {
        assert.match(backup, /depends_on:\n {6}postgres:\n {8}condition: service_healthy/);
        assert.doesNotMatch(backup, /^ {4}ports:/m);
    });

    void test("R1: app y worker no dependen de backup", () => {
        for (const service of ["app", "worker"]) {
            assert.doesNotMatch(composeBlock(compose, service), /backup/, service);
        }
    });

    void test("R1 R3: intervalo, retencion y respaldo inicial llegan por interpolacion con sus defectos", () => {
        assert.match(backup, /BACKUP_INTERVAL_SECONDS: \$\{BACKUP_INTERVAL_SECONDS:-86400\}/);
        assert.match(backup, /BACKUP_RETENTION_COUNT: \$\{BACKUP_RETENTION_COUNT:-7\}/);
        assert.match(backup, /BACKUP_ON_START: \$\{BACKUP_ON_START:-1\}/);
        assert.match(backup, /BACKUP_DIR: \/backups/);
    });

    void test("R4: respaldos en el volumen pgbackups, distinto de pgdata, y script montado de solo lectura", () => {
        assert.match(backup, /- pgbackups:\/backups/);
        assert.match(backup, /- \.\/scripts\/backup:\/opt\/backup:ro/);
        assert.doesNotMatch(backup, /pgdata/);
        assert.match(compose, /^volumes:\n(?: {2}\S.*\n| {4}.*\n)*? {2}pgbackups:\n {4}driver: local/m);
    });

    void test("R5: las credenciales salen de DB_USER, DB_PASSWORD y DB_NAME sin literales nuevos", () => {
        assert.match(backup, /PGHOST: postgres/);
        assert.match(backup, /PGPORT: "5432"/);
        assert.match(backup, /PGUSER: \$\{DB_USER:-postgres\}/);
        assert.match(backup, /PGPASSWORD: \$\{DB_PASSWORD:\?DB_PASSWORD is required\}/);
        assert.match(backup, /PGDATABASE: \$\{DB_NAME:-backend_db\}/);
        const literal = backup.split("\n").filter((line) => /PASSWORD|SECRET/.test(line) && !line.includes("${"));
        assert.deepEqual(literal, []);
    });

    void test("R8: el healthcheck ejecuta el subcomando health del script", () => {
        assert.match(backup, /healthcheck:\n {6}test: \["CMD", "sh", "\/opt\/backup\/pg-backup\.sh", "health"\]/);
        assert.match(backup, /start_period: \d+s/);
    });
});

void describe("scripts npm y script de respaldo", () => {
    const base = "docker compose --env-file .env -f docker-compose.yml";

    void test("R9: docker:backup y docker:backup:list operan sobre el servicio backup", () => {
        assert.equal(manifest.scripts["docker:backup"], `${base} exec backup sh /opt/backup/pg-backup.sh once`);
        assert.equal(manifest.scripts["docker:backup:list"], `${base} exec backup ls -l /backups`);
    });

    void test("R4: ningun script npm borra volumenes", () => {
        for (const [name, command] of Object.entries(manifest.scripts)) {
            assert.doesNotMatch(command, /(\s-v\b|--volumes)/, name);
        }
    });

    void test("R5: el script usa umask 077, no traza ni imprime el entorno", () => {
        assert.match(script, /^umask 077$/m);
        assert.doesNotMatch(script, /set -[a-z]*x/);
        assert.doesNotMatch(script, /\b(env|printenv)\b\s*($|\|)/m);
        assert.doesNotMatch(script, /echo .*PGPASSWORD|log .*PGPASSWORD/);
        assert.doesNotMatch(script, /postgres(ql)?:\/\/\S*:\S*@/);
    });
});

void describe("documentacion del respaldo", () => {
    void test("R9: .env.example documenta las variables BACKUP_ sin valores secretos", () => {
        for (const name of ["BACKUP_INTERVAL_SECONDS", "BACKUP_RETENTION_COUNT", "BACKUP_ON_START"]) {
            assert.match(envExample, new RegExp(`^# ${name}=\\S+$`, "m"), name);
        }
        assert.match(envExample, /86400/);
        assert.match(envExample, /604800/);
    });

    void test("R9: el README tiene la seccion con servicio, comandos, restauracion y limites", () => {
        assert.match(readme, /^## Respaldo y restauración de la base$/m);
        for (const mention of [
            "pgbackups",
            "BACKUP_INTERVAL_SECONDS",
            "BACKUP_RETENTION_COUNT",
            "BACKUP_ON_START",
            "npm run docker:backup",
            "npm run docker:backup:list",
            "docker compose cp",
            "pg-backup.sh restore",
            "pg-backup.sh verify",
            "pg_restore --list",
            "docker compose down -v",
            "mismo equipo",
            "sin cifrado",
            "PITR",
            "BACKUP_ALLOW_OVERWRITE",
        ]) {
            assert.ok(readme.includes(mention), mention);
        }
    });

    void test("R9: la tabla de volumenes de Docker menciona pgbackups", () => {
        assert.match(readme, /\*\*Volúmenes\.\*\*[^\n]*`pgbackups`/);
    });
});
