import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { loadComputeConfig } from "../src/infrastructure/compute/compute-config.js";
import { loadRedisConfig } from "../src/infrastructure/connections/redis-config.js";
import { loadQueueConfig } from "../src/infrastructure/queue/queue-config.js";

const ROOT = new URL("..", import.meta.url).pathname;
const COMPOSE_PATH = join(ROOT, "docker-compose.yml");
const read = (name: string): string => readFileSync(join(ROOT, name), "utf8");

const dockerfile = read("Dockerfile");
const entrypoint = read("docker-entrypoint.sh");
const dockerignore = read(".dockerignore");
const envExample = read(".env.example");
const readme = read("_old_README.md");
const manifest = JSON.parse(read("package.json")) as { scripts: Record<string, string> };

function instructions(text: string): string[] {
    const lines: string[] = [];
    let pending = "";
    for (const raw of text.split("\n")) {
        const line = raw.trim();
        if (line === "" || line.startsWith("#")) continue;
        pending += (pending ? " " : "") + line.replace(/\\$/, "").trim();
        if (!line.endsWith("\\")) {
            lines.push(pending);
            pending = "";
        }
    }
    return lines;
}

function stages(): { name: string; body: string[] }[] {
    const result: { name: string; body: string[] }[] = [];
    for (const line of instructions(dockerfile)) {
        const from = /^FROM\s+\S+\s+AS\s+(\S+)$/i.exec(line);
        if (from) result.push({ name: from[1], body: [] });
        else result.at(-1)?.body.push(line);
    }
    return result;
}

function composeBlock(compose: string, key: string): string[] {
    const lines = compose.split("\n");
    const start = lines.findIndex((line) => line === `  ${key}:`);
    if (start < 0) return [];
    const block: string[] = [];
    for (const line of lines.slice(start + 1)) {
        if (/^ {0,2}\S/.test(line)) break;
        block.push(line);
    }
    return block;
}

void describe("Dockerfile", () => {
    const named = stages();
    const byName = (name: string) => named.find((stage) => stage.name === name);

    void test("tiene tres etapas con nombre: build, prod-deps y runtime", () => {
        assert.deepEqual(
            named.map((stage) => stage.name),
            ["build", "prod-deps", "runtime"],
        );
    });

    void test("la imagen base es node alpine parametrizada con NODE_VERSION 26", () => {
        assert.match(dockerfile, /^ARG NODE_VERSION=26$/m);
        const froms = instructions(dockerfile).filter((line) => /^FROM /i.test(line));
        assert.equal(froms.length, 3);
        for (const from of froms) assert.match(from, /^FROM node:\$\{NODE_VERSION\}-alpine AS /);
    });

    void test("build instala todo con npm ci y compila con npm run build", () => {
        const body = byName("build")?.body ?? [];
        assert.ok(body.includes("RUN npm ci --ignore-scripts"));
        assert.ok(body.includes("RUN npm run build"));
    });

    void test("las dependencias se copian antes del código para cachear la capa", () => {
        const body = byName("build")?.body ?? [];
        const manifestCopy = body.indexOf("COPY package.json package-lock.json ./");
        const install = body.indexOf("RUN npm ci --ignore-scripts");
        const sourceCopy = body.indexOf("COPY src ./src");
        assert.ok(manifestCopy >= 0 && manifestCopy < install && install < sourceCopy);
    });

    void test("prod-deps instala solo dependencias de producción y sin scripts", () => {
        const installs = (byName("prod-deps")?.body ?? []).filter((line) => line.includes("npm ci"));
        assert.equal(installs.length, 1);
        assert.match(installs[0] ?? "", /npm ci --omit=dev --ignore-scripts/);
    });

    void test("runtime no ejecuta npm ci y solo copia node_modules de prod-deps, dist y archivos puntuales", () => {
        const body = byName("runtime")?.body ?? [];
        assert.ok(!body.some((line) => line.includes("npm ci") || line.includes("npm install")));
        assert.ok(body.includes("COPY --from=prod-deps --chown=node:node /app/node_modules ./node_modules"));
        assert.ok(body.includes("COPY --from=build --chown=node:node /app/dist ./dist"));
        assert.ok(body.includes("COPY --chown=node:node package.json docker-entrypoint.sh ./"));
    });

    void test("ninguna etapa copia todo el contexto ni el archivo .env", () => {
        assert.doesNotMatch(dockerfile, /^COPY\s+(--\S+\s+)*\.\s+\S+/m);
        assert.doesNotMatch(dockerfile, /^(COPY|ADD)\s.*\.env/m);
    });

    void test("la última etapa corre como el usuario node", () => {
        const body = byName("runtime")?.body ?? [];
        const users = body.filter((line) => line.startsWith("USER "));
        assert.deepEqual(users, ["USER node"]);
    });

    void test("fija NODE_ENV=production y PERSISTENCE_DRIVER=postgres por defecto", () => {
        const env = (byName("runtime")?.body ?? []).filter((line) => line.startsWith("ENV ")).join(" ");
        assert.match(env, /NODE_ENV=production/);
        assert.match(env, /PERSISTENCE_DRIVER=postgres/);
    });

    void test("no define ni recibe JWT_SECRET en la imagen", () => {
        assert.doesNotMatch(dockerfile, /^(ENV|ARG)\s+.*JWT_SECRET/m);
        assert.doesNotMatch(dockerfile, /JWT_SECRET\s*=/);
    });

    void test("el healthcheck sondea /api/v1/health con node, respeta PORT y sus tiempos son acotados", () => {
        const line = instructions(dockerfile).find((item) => item.startsWith("HEALTHCHECK")) ?? "";
        assert.match(line, /\/api\/v1\/health/);
        assert.match(line, /CMD \["node","-e"/);
        assert.match(line, /process\.env\.PORT/);
        assert.doesNotMatch(line, /curl|wget/);
        const seconds = (flag: string) => Number(new RegExp(`--${flag}=(\\d+)s`).exec(line)?.[1]);
        assert.ok(seconds("interval") <= 30);
        assert.ok(seconds("timeout") <= 5);
        assert.ok(seconds("start-period") >= 20);
        assert.ok(Number(/--retries=(\d+)/.exec(line)?.[1]) >= 3);
    });

    void test("ENTRYPOINT usa la forma exec con el script y CMD arranca dist/server.js", () => {
        assert.match(dockerfile, /^ENTRYPOINT \["\.\/docker-entrypoint\.sh"\]$/m);
        assert.match(dockerfile, /^CMD \["node","dist\/server\.js"\]$/m);
    });
});

void describe("docker-entrypoint.sh", () => {
    void test("es un script sh ejecutable con set -eu", () => {
        assert.match(entrypoint, /^#!\/bin\/sh\n/);
        assert.match(entrypoint, /^set -eu$/m);
        assert.ok((statSync(join(ROOT, "docker-entrypoint.sh")).mode & 0o111) !== 0);
    });

    void test("migra con el CLI compilado solo si RUN_MIGRATIONS vale 1 y después hace exec", () => {
        assert.match(
            entrypoint,
            /if \[ "\$\{RUN_MIGRATIONS:-1\}" = "1" \]; then\n\s+node dist\/infrastructure\/postgres\/cli\/db\.js migrate\nfi/,
        );
        assert.ok(entrypoint.indexOf("db.js migrate") < entrypoint.indexOf('exec "$@"'));
        assert.match(entrypoint.trimEnd(), /exec "\$@"$/);
    });

    void test("no siembra datos ni imprime variables de entorno", () => {
        assert.doesNotMatch(entrypoint, /seed/);
        assert.doesNotMatch(entrypoint, /\b(printenv|env|echo|set -x)\b/);
    });
});

void describe(".dockerignore", () => {
    const entries = dockerignore
        .split("\n")
        .map((line) => line.trim())
        .filter((line) => line !== "" && !line.startsWith("#"));

    void test("excluye dependencias, salida, secretos, git y material privado", () => {
        for (const entry of [
            "node_modules",
            "dist",
            ".env",
            ".env.*",
            ".git",
            "coverage",
            "notes",
            "specs",
            "progress",
            "docs",
            "tests",
            "scripts",
            ".husky",
            ".idea",
            ".vscode",
            "AGENTS.md",
            "CHECKPOINTS.md",
            "feature_list.json",
            "init.sh",
        ]) {
            assert.ok(entries.includes(entry), entry);
        }
    });

    void test("no excluye lo que el build necesita", () => {
        for (const needed of ["src", "package.json", "package-lock.json", "tsconfig.json", "docker-entrypoint.sh"]) {
            assert.ok(
                !entries.some((entry) => entry === needed || entry === `${needed}/` || entry === `/${needed}`),
                needed,
            );
        }
    });
});

void describe("docker-compose.yml", { skip: !existsSync(COMPOSE_PATH) }, () => {
    const compose = existsSync(COMPOSE_PATH) ? readFileSync(COMPOSE_PATH, "utf8") : "";
    const app = composeBlock(compose, "app").join("\n");

    void test("define el servicio app construido desde la raiz con reinicio y nombre fijos", () => {
        assert.ok(app.length > 0);
        assert.match(app, /^ {4}build:\n {6}context: \.$/m);
        assert.match(app, /^ {4}container_name: backend_app$/m);
        assert.match(app, /^ {4}restart: unless-stopped$/m);
    });

    void test("R14: la gracia de app supera la salida forzada por defecto del servidor y todo servicio reinicia", () => {
        const queue = loadQueueConfig({}, loadRedisConfig({})).shutdownTimeoutMs;
        const forcedExitMs = Math.max(10_000, Math.max(queue, loadComputeConfig({}).shutdownTimeoutMs) + 3000);
        const grace = Number(/^ {4}stop_grace_period: (\d+)s$/m.exec(app)?.[1]);
        assert.ok(grace * 1000 > forcedExitMs, `gracia ${String(grace)}s frente a ${String(forcedExitMs)} ms`);
        for (const service of ["postgres", "redis", "app", "worker", "backup"]) {
            assert.match(composeBlock(compose, service).join("\n"), /^ {4}restart: unless-stopped$/m, service);
        }
    });

    void test("app espera a postgres y redis sanos", () => {
        for (const service of ["postgres", "redis"]) {
            assert.match(app, new RegExp(`^ {6}${service}:\\n {8}condition: service_healthy$`, "m"));
        }
    });

    void test("app fija el driver, la base hacia postgres, redis y el puerto publicado", () => {
        assert.match(app, /PERSISTENCE_DRIVER: postgres/);
        assert.match(app, /NODE_ENV: production/);
        assert.match(
            app,
            /DATABASE_URL: postgres:\/\/\$\{DB_USER:-postgres\}:\$\{DB_PASSWORD:\?DB_PASSWORD is required\}@postgres:5432\/\$\{DB_NAME:-backend_db\}/,
        );
        assert.match(app, /REDIS_URL: redis:\/\/redis:6379/);
        assert.match(app, /- "\$\{APP_BIND_ADDRESS:-127\.0\.0\.1\}:\$\{APP_PORT:-3000\}:3000"/);
        assert.match(app, /^ {6}TRUST_PROXY: \$\{TRUST_PROXY:-\}$/m);
    });

    void test("JWT_SECRET llega por interpolación y nunca con un valor literal", () => {
        assert.match(app, /^ {6}JWT_SECRET: \$\{JWT_SECRET:-\}$/m);
        assert.doesNotMatch(compose, /JWT_SECRET: (?!\$\{)\S/);
    });

    void test("redis gana un healthcheck con redis-cli ping y conserva imagen y volumen, sin puertos publicados", () => {
        const redis = composeBlock(compose, "redis").join("\n");
        assert.match(redis, /healthcheck:\n {6}test: \["CMD", "redis-cli", "ping"\]/);
        assert.match(redis, /image: redis:7-alpine/);
        assert.doesNotMatch(redis, /ports:/);
        assert.match(redis, /- redisdata:\/data/);
    });

    void test("postgres conserva imagen, volumen y credenciales, sin puertos publicados ni contraseña por defecto", () => {
        const postgres = composeBlock(compose, "postgres").join("\n");
        assert.match(postgres, /image: postgres:16-alpine/);
        assert.doesNotMatch(postgres, /ports:/);
        assert.match(postgres, /- pgdata:\/var\/lib\/postgresql\/data/);
        assert.match(postgres, /POSTGRES_PASSWORD: \$\{DB_PASSWORD:\?DB_PASSWORD is required\}/);
    });

    void test("los volúmenes pgdata y redisdata siguen declarados", () => {
        assert.match(compose, /^volumes:\n {2}pgdata:\n {4}driver: local\n {2}redisdata:\n {4}driver: local/m);
    });
});

void describe("servicio worker de la cola", { skip: !existsSync(COMPOSE_PATH) }, () => {
    const compose = existsSync(COMPOSE_PATH) ? readFileSync(COMPOSE_PATH, "utf8") : "";
    const worker = composeBlock(compose, "worker").join("\n");
    const app = composeBlock(compose, "app").join("\n");

    void test("R15: usa la misma imagen que app y arranca dist/worker.js sin migrar", () => {
        assert.match(worker, /^ {4}build:\n {6}context: \.$/m);
        assert.match(worker, /^ {4}command: \["node", "dist\/worker\.js"\]$/m);
        assert.match(worker, /^ {6}RUN_MIGRATIONS: "0"$/m);
        assert.match(worker, /^ {6}REDIS_URL: redis:\/\/redis:6379$/m);
        assert.doesNotMatch(worker, /JWT_SECRET/);
    });

    void test("R20: el worker usa PostgreSQL con las mismas credenciales que app y no migra", () => {
        const url = /^ {6}DATABASE_URL: (.*)$/m;
        assert.match(worker, /^ {6}PERSISTENCE_DRIVER: postgres$/m);
        assert.equal(url.exec(worker)?.[1], url.exec(app)?.[1]);
        assert.match(
            url.exec(worker)?.[1] ?? "",
            /^postgres:\/\/\$\{DB_USER:-postgres\}:\$\{DB_PASSWORD:\?DB_PASSWORD is required\}@postgres:5432\//,
        );
        assert.match(worker, /^ {6}RUN_MIGRATIONS: "0"$/m);
    });

    void test("R20: el worker espera a postgres y a app sanos (app aplica las migraciones)", () => {
        assert.match(worker, /^ {6}postgres:\n {8}condition: service_healthy$/m);
        assert.match(worker, /^ {6}app:\n {8}condition: service_healthy$/m);
        assert.match(worker, /^ {6}redis:\n {8}condition: service_healthy$/m);
    });

    void test("R20: app y worker reciben las siete variables NOTIFICATIONS_ por interpolacion", () => {
        const names = (block: string): string[] =>
            [...block.matchAll(/^ {6}(NOTIFICATIONS_[A-Z_]+): (.*)$/gm)].map((match) => match[1]).sort();
        assert.deepEqual(names(worker), [
            "NOTIFICATIONS_CUTOFF_LEAD_DAYS",
            "NOTIFICATIONS_CUTOFF_SCAN_BATCH",
            "NOTIFICATIONS_CUTOFF_SCAN_INTERVAL_MS",
            "NOTIFICATIONS_RECONCILE_BATCH",
            "NOTIFICATIONS_RECONCILE_GRACE_SECONDS",
            "NOTIFICATIONS_RECONCILE_INTERVAL_MS",
            "NOTIFICATIONS_RECONCILE_WINDOW_HOURS",
        ]);
        assert.deepEqual(names(app), names(worker));
        for (const match of worker.matchAll(/^ {6}NOTIFICATIONS_[A-Z_]+: (.*)$/gm)) {
            assert.match(match[1], /^\$\{NOTIFICATIONS_[A-Z_]+:-\}$/);
        }
    });

    void test("R15: no fija container_name para poder escalarse con --scale", () => {
        assert.doesNotMatch(worker, /container_name/);
        assert.doesNotMatch(worker, /^ {4}ports:/m);
    });

    void test("R15: stop_grace_period supera el plazo de cierre por defecto y el healthcheck usa queue-healthcheck", () => {
        const grace = Number(/^ {4}stop_grace_period: (\d+)s$/m.exec(worker)?.[1]);
        assert.ok(grace * 1000 > 8000 + 2000, `grace ${String(grace)}s`);
        assert.match(worker, /test: \["CMD", "node", "dist\/queue-healthcheck\.js"\]/);
        assert.ok(Number(/start_period: (\d+)s/.exec(worker)?.[1]) >= 10);
    });

    void test("R15: app y worker reciben las mismas variables QUEUE_ por interpolacion, sin valores literales", () => {
        const names = (block: string): string[] =>
            [...block.matchAll(/^ {6}(QUEUE_[A-Z_]+): (.*)$/gm)].map((match) => match[1]);
        const queueNames = names(worker).sort();
        assert.ok(queueNames.length >= 12);
        assert.deepEqual(
            names(app)
                .filter((name) => name !== "QUEUE_EMBEDDED_WORKER")
                .sort(),
            queueNames,
        );
        for (const match of worker.matchAll(/^ {6}QUEUE_[A-Z_]+: (.*)$/gm))
            assert.match(match[1], /^\$\{QUEUE_[A-Z_]+:-\}$/);
    });

    void test("R15: app desactiva el worker embebido para no duplicar consumidores", () => {
        assert.match(app, /^ {6}QUEUE_EMBEDDED_WORKER: "0"$/m);
    });

    void test("R15: el Dockerfile copia dist completo y mantiene server.js como CMD", () => {
        assert.match(dockerfile, /COPY --from=build --chown=node:node \/app\/dist \.\/dist/);
        assert.match(dockerfile, /^CMD \["node","dist\/server\.js"\]$/m);
    });
});

void describe("scripts npm de Docker", () => {
    const base = "docker compose --env-file .env -f docker-compose.yml";

    void test("existen los cinco scripts con el env-file y el compose de la raíz", () => {
        assert.equal(manifest.scripts["docker:build"], `${base} build app`);
        assert.equal(manifest.scripts["docker:up"], `${base} up -d --build --wait`);
        assert.equal(manifest.scripts["docker:down"], `${base} down`);
        assert.equal(manifest.scripts["docker:logs"], `${base} logs -f app`);
        assert.equal(manifest.scripts["docker:ps"], `${base} ps`);
    });

    void test("ningún script borra volúmenes", () => {
        for (const [name, command] of Object.entries(manifest.scripts)) {
            assert.doesNotMatch(command, /(\s-v\b|--volumes)/, name);
        }
    });

    void test("R8: existen los scripts de worker, start:worker y queue:dlq", () => {
        assert.equal(manifest.scripts.worker, "tsx --env-file=.env src/worker.ts");
        assert.equal(manifest.scripts["start:worker"], "node --env-file=.env dist/worker.js");
        assert.equal(manifest.scripts["queue:dlq"], "tsx --env-file=.env src/infrastructure/queue/cli/queue.ts");
    });

    void test("db:up y redis:up usan .env y el override de desarrollo; docker:* solo el archivo base", () => {
        const dev = "docker compose --env-file .env -f docker-compose.yml -f docker-compose.dev.yml";
        assert.equal(manifest.scripts["db:up"], `${dev} up -d --wait postgres`);
        assert.equal(manifest.scripts["redis:up"], `${dev} up -d --wait redis`);
        assert.equal(manifest.scripts["db:down"], `${dev} down`);
        for (const name of ["docker:build", "docker:up", "docker:down", "docker:logs", "docker:ps"]) {
            assert.doesNotMatch(manifest.scripts[name], /docker-compose\.dev\.yml/, name);
            assert.match(manifest.scripts[name], /--env-file \.env -f docker-compose\.yml/, name);
        }
    });
});

void describe("documentación de Docker", () => {
    void test(".env.example documenta las variables de Compose sin secretos reales", () => {
        for (const name of ["APP_PORT", "APP_BIND_ADDRESS", "TRUST_PROXY", "DB_USER", "DB_NAME", "RUN_MIGRATIONS"]) {
            assert.match(envExample, new RegExp(`^# ${name}=`, "m"), name);
        }
        assert.match(envExample, /^DB_PASSWORD=postgrespassword$/m);
        assert.match(envExample, /^JWT_SECRET=dev-only-/m);
        assert.doesNotMatch(envExample, /^JWT_SECRET=(?!dev-only-)/m);
    });

    void test("README explica el arranque con Docker y ya no lo da por pendiente", () => {
        assert.doesNotMatch(readme, /Dockerfile de la aplicación queda pendiente/);
        for (const mention of [
            "npm run docker:up",
            "npm run docker:down",
            "npm run docker:logs",
            "openssl rand -base64 48",
            "RUN_MIGRATIONS",
            "APP_PORT",
            "DB_PASSWORD",
            "npm run db:seed",
            "docker compose down -v",
            "curl http://localhost:3000/api/v1/health",
            "scripts/smoke_test.js",
            "pgdata",
            "redisdata",
        ]) {
            assert.ok(readme.includes(mention), mention);
        }
        assert.match(readme, /Nunca siembra datos/);
    });

    void test("README no contiene las subcadenas prohibidas de conexión", () => {
        assert.doesNotMatch(readme.toLowerCase(), /conectado|connected/);
    });
});

const DEV_COMPOSE_PATH = join(ROOT, "docker-compose.dev.yml");

void describe("compose sin puertos publicados ni credenciales por defecto", { skip: !existsSync(COMPOSE_PATH) }, () => {
    const compose = readFileSync(COMPOSE_PATH, "utf8");
    const dev = existsSync(DEV_COMPOSE_PATH) ? readFileSync(DEV_COMPOSE_PATH, "utf8") : "";

    void test("R11: solo app publica un puerto en el compose base; postgres, redis, worker y backup no", () => {
        for (const service of ["postgres", "redis", "worker", "backup"]) {
            assert.doesNotMatch(composeBlock(compose, service).join("\n"), /^ {4}ports:/m, service);
        }
        assert.equal(compose.match(/^ {4}ports:/gm)?.length, 1);
        assert.match(composeBlock(compose, "app").join("\n"), /^ {4}ports:/m);
    });

    void test("R11: el override de desarrollo publica postgres y redis solo en 127.0.0.1", () => {
        assert.match(dev, /^ {2}postgres:\n {4}ports:\n {6}- "127\.0\.0\.1:\$\{DB_PORT:-5432\}:5432"$/m);
        assert.match(dev, /^ {2}redis:\n {4}ports:\n {6}- "127\.0\.0\.1:\$\{REDIS_PORT:-6379\}:6379"$/m);
        assert.doesNotMatch(dev, /^ {6}- "(?!127\.0\.0\.1:)/m);
        assert.doesNotMatch(dev, /image:|environment:|volumes:/);
    });

    void test("R12: app solo escucha en loopback por defecto y recibe TRUST_PROXY apagado por defecto", () => {
        const app = composeBlock(compose, "app").join("\n");
        assert.match(app, /- "\$\{APP_BIND_ADDRESS:-127\.0\.0\.1\}:\$\{APP_PORT:-3000\}:3000"/);
        assert.match(app, /^ {6}TRUST_PROXY: \$\{TRUST_PROXY:-\}$/m);
        assert.doesNotMatch(composeBlock(compose, "worker").join("\n"), /TRUST_PROXY/);
    });

    void test("R13: DB_PASSWORD es obligatoria en postgres, app, worker y backup y no hay literal por defecto", () => {
        for (const service of ["postgres", "app", "worker", "backup"]) {
            assert.match(
                composeBlock(compose, service).join("\n"),
                /\$\{DB_PASSWORD:\?DB_PASSWORD is required\}/,
                service,
            );
        }
        for (const text of [compose, dev]) {
            assert.doesNotMatch(text, /postgrespassword/);
            assert.doesNotMatch(text, /(POSTGRES_PASSWORD|PGPASSWORD):\s*(?!\$\{DB_PASSWORD:\?)\S/);
            assert.doesNotMatch(text, /\$\{[A-Z_]*(PASSWORD|SECRET|TOKEN)[A-Z_]*:-[^}]+\}/);
        }
        assert.match(composeBlock(compose, "app").join("\n"), /^ {6}JWT_SECRET: \$\{JWT_SECRET:-\}$/m);
        assert.match(composeBlock(compose, "app").join("\n"), /^ {6}METRICS_TOKEN:$/m);
    });
});
