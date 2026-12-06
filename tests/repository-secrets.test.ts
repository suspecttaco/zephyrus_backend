import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";
import { test } from "node:test";
import assert from "node:assert/strict";

const ROOT = new URL("..", import.meta.url).pathname;
const REPO = join(ROOT, "..");
const COMPOSE = join(REPO, "docker-compose.yml");
const COMPOSE_DEV = join(REPO, "docker-compose.dev.yml");

// Valores de ejemplo permitidos en `.env.example`: lista cerrada. Cualquier otro secreto nuevo debe añadirse aquí a propósito.
const ALLOWED_EXAMPLE_SECRETS: Readonly<Record<string, RegExp>> = {
    DB_PASSWORD: /^postgrespassword$/,
    SEED_DEMO_PASSWORD: /^dev-only-/,
    JWT_SECRET: /^dev-only-/,
    DATABASE_URL: /^postgres:\/\/postgres:postgrespassword@localhost:5432\/backend_db$/,
    TEST_DATABASE_URL: /^postgres:\/\/postgres:postgrespassword@localhost:5432\/backend_db_test$/,
};

const SECRET_NAME = /(PASSWORD|SECRET|TOKEN|PRIVATE_KEY|API_KEY)/;

function tracked(): string[] | undefined {
    try {
        const out = execFileSync("git", ["-C", REPO, "ls-files", "-z"], {
            encoding: "utf8",
            stdio: ["ignore", "pipe", "ignore"],
        });
        return out.split("\0").filter(Boolean);
    } catch {
        return undefined;
    }
}

const files = tracked();

void test(
    "R14: ningun .env, llave ni volcado esta versionado fuera de .env.example",
    { skip: files === undefined && "sin repositorio git" },
    () => {
        const offenders = (files ?? []).filter((path) => {
            const name = basename(path);
            if (name === ".env.example") return false;
            return (
                name === ".env" ||
                name.startsWith(".env.") ||
                /\.(pem|key|p12|pfx|jks)$/i.test(name) ||
                /\.(dump|sql\.gz|bak)$/i.test(name) ||
                /^id_(rsa|ed25519|ecdsa)/.test(name)
            );
        });
        assert.deepEqual(offenders, []);
    },
);

void test("R14: .env.example solo trae valores de desarrollo de la lista cerrada, con JWT_SECRET y semilla dev-only-", () => {
    const lines = readFileSync(join(ROOT, ".env.example"), "utf8").split("\n");
    const assigned = lines
        .map((line) => /^([A-Z][A-Z0-9_]*)=(.*)$/.exec(line))
        .filter((match): match is RegExpExecArray => match !== null);
    for (const [, name, value] of assigned) {
        if (value === "" || !SECRET_NAME.test(name)) continue;
        const allowed = ALLOWED_EXAMPLE_SECRETS[name] as RegExp | undefined;
        assert.ok(allowed, `${name} no esta en la lista de valores de ejemplo permitidos`);
        assert.match(value, allowed, name);
    }
    const urls = assigned.filter(([, name]) => name.endsWith("URL"));
    for (const [, name, value] of urls) {
        const credentials = /^[a-z]+:\/\/[^:/@]+:([^@/]+)@/.exec(value);
        if (credentials)
            assert.equal(credentials[1], "postgrespassword", `${name} lleva una contraseña distinta de la de ejemplo`);
    }
    assert.match(lines.join("\n"), /^JWT_SECRET=dev-only-/m);
});

void test(
    "R14: los compose y el Dockerfile no llevan secretos literales ni la contrasena de ejemplo",
    { skip: !existsSync(COMPOSE) },
    () => {
        for (const path of [COMPOSE, COMPOSE_DEV, join(ROOT, "Dockerfile"), join(ROOT, "docker-entrypoint.sh")]) {
            if (!existsSync(path)) continue;
            const text = readFileSync(path, "utf8");
            assert.doesNotMatch(text, /postgrespassword/, path);
            assert.doesNotMatch(text, /BEGIN [A-Z ]*PRIVATE KEY/, path);
            for (const line of text.split("\n")) {
                if (!/^\s*(ENV|ARG)?\s*[A-Z_]*(PASSWORD|SECRET|TOKEN)[A-Z_]*\s*[:=]/.test(line)) continue;
                assert.match(line, /\$\{[A-Z_]+(:[-?][^}]*)?\}|:\s*$|=\s*$/, `${path}: ${line.trim()}`);
            }
        }
    },
);

void test("R14: .dockerignore excluye .env y .env.* y conserva solo .env.example", () => {
    const lines = readFileSync(join(ROOT, ".dockerignore"), "utf8")
        .split("\n")
        .map((line) => line.trim());
    assert.ok(lines.includes(".env"));
    assert.ok(lines.includes(".env.*"));
    assert.deepEqual(
        lines.filter((line) => line.startsWith("!.env")),
        ["!.env.example"],
    );
});

void test("R14: .env esta en .gitignore", () => {
    const lines = readFileSync(join(ROOT, ".gitignore"), "utf8").split("\n");
    assert.ok(lines.some((line) => line.trim() === ".env"));
});
