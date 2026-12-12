import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const WORKFLOW = join(import.meta.dirname, "..", ".github", "workflows", "ci.yml");

function job(workflow: string, name: string): string {
    const lines = workflow.split("\n");
    const start = lines.findIndex((line) => line === `  ${name}:`);
    if (start < 0) return "";
    const body: string[] = [];
    for (const line of lines.slice(start + 1)) {
        if (/^ {0,2}\S/.test(line)) break;
        body.push(line);
    }
    return body.join("\n");
}

void describe("workflow de CI y la cola", { skip: !existsSync(WORKFLOW) }, () => {
    const workflow = existsSync(WORKFLOW) ? readFileSync(WORKFLOW, "utf8") : "";

    void test("R16: el job integration tiene Redis y ejecuta las pruebas de integracion", () => {
        const integration = job(workflow, "integration");
        assert.match(integration, /image: redis:7-alpine/);
        assert.match(integration, /TEST_REDIS_URL: redis:\/\/localhost:6379/);
        assert.match(integration, /- run: npm run test:integration/);
    });

    void test("R20: el job integration tiene Postgres y Redis y la glob de test:integration cubre las pruebas de notificaciones", () => {
        const integration = job(workflow, "integration");
        assert.match(integration, /image: postgres:16-alpine/);
        assert.match(
            integration,
            /TEST_DATABASE_URL: postgres:\/\/postgres:postgrespassword@localhost:5432\/backend_db_test/,
        );
        const manifest = JSON.parse(readFileSync(join(import.meta.dirname, "..", "package.json"), "utf8")) as {
            scripts: Record<string, string>;
        };
        assert.equal(manifest.scripts["test:integration"], "tsx scripts/test-integration.ts");
        assert.match(manifest.scripts["test:integration:serial"], /tests\/integration\/\*\.itest\.ts/);
        const itests = readdirSync(join(import.meta.dirname, "integration"));
        for (const name of ["notifications", "notifications-queue", "notifications-worker"]) {
            assert.ok(itests.includes(`${name}.itest.ts`), name);
        }
    });

    void test("R13: el job integration cabe en 20 minutos, reparte con TEST_CONCURRENCY y el runner conserva el preflight de servicios", () => {
        const integration = job(workflow, "integration");
        assert.ok(Number(/timeout-minutes: (\d+)/.exec(integration)?.[1]) <= 20);
        assert.match(integration, /TEST_CONCURRENCY: "\d+"/);
        const runner = readFileSync(join(import.meta.dirname, "..", "scripts", "test-integration.ts"), "utf8");
        assert.match(runner, /\.\/tests\/support\/require-services\.ts/);
        assert.match(runner, /TEST_DB_PER_FILE/);
    });

    void test("R20: el job smoke sigue en memoria y sin Postgres ni Redis: las notificaciones usan el worker embebido", () => {
        const smoke = job(workflow, "smoke");
        assert.match(smoke, /PERSISTENCE_DRIVER: memory/);
        assert.doesNotMatch(smoke, /DATABASE_URL|REDIS_URL|QUEUE_EMBEDDED_WORKER|image: (postgres|redis)/);
        assert.match(smoke, /npm run smoke:realtime/);
        assert.doesNotMatch(smoke, /scripts\/official|smoke_test/);
    });

    void test("R16: el job docker valida el compose ademas de construir la imagen", () => {
        const docker = job(workflow, "docker");
        assert.match(docker, /docker build --tag sgfpc:ci \./);
        assert.match(docker, /docker compose -f docker-compose\.yml config -q/);
    });

    void test("R16: el job smoke comprueba que el health informa la cola degraded con el driver memory", () => {
        const smoke = job(workflow, "smoke");
        assert.match(smoke, /grep -q '"queue":"degraded"'/);
        assert.ok(smoke.indexOf('"queue":"degraded"') < smoke.indexOf("smoke:realtime"));
        assert.doesNotMatch(smoke, /REDIS_URL|QUEUE_/);
    });

    void test("R12: el job integration exige los servicios con REQUIRE_SERVICES=1 y ejecuta integracion y e2e", () => {
        const integration = job(workflow, "integration");
        assert.match(integration, /REQUIRE_SERVICES: "1"/);
        assert.ok(
            integration.indexOf("- run: npm run test:integration") < integration.indexOf("- run: npm run test:e2e"),
        );
    });

    void test("R12: el job check ejecuta la capa timing despues de la capa unit y antes del smoke", () => {
        const check = job(workflow, "check");
        assert.ok(check.indexOf("- run: npm test") < check.indexOf("- run: npm run test:timing"));
        assert.ok(check.indexOf("- run: npm run test:timing") < check.indexOf("smoke-week-05.ts"));
    });

    const initPath = join(import.meta.dirname, "..", "init.sh");
    void test("R12: init.sh ejecuta test:layers y test:timing, y con RUN_INTEGRATION=1 integracion y e2e exigiendo servicios", () => {
        const init = readFileSync(initPath, "utf8");
        assert.ok(init.indexOf("npm test\n") < init.indexOf("npm run test:layers"));
        assert.ok(init.indexOf("npm run test:layers") < init.indexOf("npm run test:timing"));
        assert.match(
            init,
            /RUN_INTEGRATION[^\n]*\n\s*REQUIRE_SERVICES=1 npm run test:integration\n\s*REQUIRE_SERVICES=1 npm run test:e2e/,
        );
    });

    void test("R1: los scripts de capas ejecutan cada uno solo su glob y npm test solo la capa unit", () => {
        const manifest = JSON.parse(readFileSync(join(import.meta.dirname, "..", "package.json"), "utf8")) as {
            scripts: Record<string, string>;
        };
        const { scripts } = manifest;
        assert.match(scripts.test, /tests\/\*\.test\.ts$/);
        assert.doesNotMatch(scripts.test, /itest|e2e|timing/);
        assert.equal(scripts["test:integration"], "tsx scripts/test-integration.ts");
        assert.match(scripts["test:integration:serial"], /--test-concurrency=1 tests\/integration\/\*\.itest\.ts$/);
        assert.match(scripts["test:e2e"], /--test-concurrency=1 tests\/e2e\/\*\.e2e\.ts$/);
        assert.match(scripts["test:timing"], /--test-concurrency=1 tests\/timing\/\*\.timing\.ts$/);
        for (const name of ["test:integration:serial", "test:e2e"]) assert.match(scripts[name], /require-services\.ts/);
        assert.equal(
            scripts["test:all"],
            "npm test && npm run test:timing && npm run test:integration && npm run test:e2e",
        );
    });

    void test("R16: el job check no requiere entorno de la cola", () => {
        const check = job(workflow, "check");
        assert.doesNotMatch(check, /REDIS_URL|QUEUE_/);
    });

    void test("R9: el job coverage es independiente, ejecuta test:coverage y sube coverage/ como artefacto", () => {
        const coverage = job(workflow, "coverage");
        assert.match(coverage, /- run: npm ci --ignore-scripts/);
        assert.match(coverage, /- run: npm run test:coverage\n/);
        assert.doesNotMatch(coverage, /needs:|image: (postgres|redis)|REQUIRE_SERVICES/);
        assert.match(coverage, /uses: actions\/upload-artifact@/);
        assert.match(coverage, /path: coverage\//);
    });

    void test("R9: los demas jobs conservan sus comandos y no ejecutan cobertura", () => {
        const check = job(workflow, "check");
        for (const command of [
            "npm run typecheck",
            "npm run typecheck:tests",
            "npm run lint",
            "npm run format:check",
            "npm run build",
            "npm test",
            "npm run test:timing",
        ]) {
            assert.ok(check.includes(`- run: ${command}\n`), command);
        }
        for (const name of ["check", "integration", "smoke", "docker"]) {
            assert.doesNotMatch(job(workflow, name), /test:coverage/, name);
        }
    });
});
