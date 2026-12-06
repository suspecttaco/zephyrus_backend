import { test } from "node:test";
import assert from "node:assert/strict";
import { inspect } from "node:util";
import { ConfigError } from "../src/infrastructure/persistence-config.js";
import { describeFailure } from "../src/infrastructure/describe-failure.js";
import {
    DEVELOPMENT_JWT_SECRET,
    JWT_LIMITS,
    Secret,
    loadJwtConfig,
    parseDuration,
} from "../src/infrastructure/security/jwt-config.js";
import { createJwtTokenService } from "../src/infrastructure/security/jose-token-service.js";
import { UnauthenticatedError } from "../src/domain/errors.js";
import { fakeClock } from "./support/auth-support.js";

const VALID = "k".repeat(32);
const PROD = "production";
const SUBJECT = "123e4567-e89b-42d3-a456-426614174000";
const NOT_PRODUCTION = [undefined, "", "development", "test"];

function load(overrides: Record<string, string | undefined> = {}) {
    return loadJwtConfig({ JWT_SECRET: VALID, ...overrides });
}

function configMessage(env: Record<string, string | undefined>): string {
    try {
        loadJwtConfig(env);
    } catch (error) {
        assert.ok(error instanceof ConfigError, "expected ConfigError");
        return error.message;
    }
    return assert.fail("expected loadJwtConfig to throw");
}

void test("JWT_SECRET ausente o vacía falla con el mensaje fijo", () => {
    for (const nodeEnv of [PROD, "Production", " production "]) {
        assert.equal(configMessage({ NODE_ENV: nodeEnv }), "JWT_SECRET is required");
        assert.equal(configMessage({ NODE_ENV: nodeEnv, JWT_SECRET: "" }), "JWT_SECRET is required");
    }
});

void test("longitud del secreto en bytes UTF-8 (31 no, 32 y 256 sí, 257 no)", () => {
    assert.equal(
        configMessage({ JWT_SECRET: "k".repeat(31), NODE_ENV: PROD }),
        "JWT_SECRET must be at least 32 bytes long",
    );
    assert.ok(load({ JWT_SECRET: "k".repeat(32), NODE_ENV: PROD }).secret.bytes().length === 32);
    assert.ok(load({ JWT_SECRET: "k".repeat(256), NODE_ENV: PROD }).secret.bytes().length === 256);
    assert.equal(
        configMessage({ JWT_SECRET: "k".repeat(257), NODE_ENV: PROD }),
        "JWT_SECRET must be at most 256 bytes long",
    );
});

void test("los bytes se cuentan en UTF-8, no en caracteres", () => {
    const accented = `${"á".repeat(16)}k`;
    assert.equal(accented.length, 17);
    assert.equal(Buffer.byteLength(accented), 33);
    assert.equal(load({ JWT_SECRET: accented, NODE_ENV: PROD }).secret.bytes().length, 33);
    assert.match(configMessage({ JWT_SECRET: "á".repeat(15), NODE_ENV: PROD }), /at least 32 bytes/);
});

void test("espacios o saltos de línea al inicio o final se rechazan", () => {
    for (const value of [` ${VALID}`, `${VALID} `, `\n${VALID}`, `${VALID}\n`, `${VALID}\t`]) {
        assert.equal(configMessage({ JWT_SECRET: value }), "JWT_SECRET must not have leading or trailing whitespace");
    }
});

void test("el ejemplo dev-only- se rechaza solo con NODE_ENV=production", () => {
    const example = `dev-only-${"x".repeat(30)}`;
    for (const nodeEnv of [PROD, "Production", " production "]) {
        assert.equal(
            configMessage({ JWT_SECRET: example, NODE_ENV: nodeEnv }),
            "JWT_SECRET must not be the development example",
        );
    }
    for (const nodeEnv of NOT_PRODUCTION) {
        assert.ok(load({ JWT_SECRET: example, NODE_ENV: nodeEnv }).secret);
    }
    assert.ok(load({ JWT_SECRET: "p".repeat(40), NODE_ENV: "production" }).secret);
});

void test("JWT_SECRET_PREVIOUS es opcional, distinta, y con las mismas reglas", () => {
    assert.equal(load().previousSecret, undefined);
    assert.equal(load({ JWT_SECRET_PREVIOUS: "" }).previousSecret, undefined);
    assert.ok(load({ JWT_SECRET_PREVIOUS: "q".repeat(32) }).previousSecret);
    assert.equal(
        configMessage({ JWT_SECRET: VALID, JWT_SECRET_PREVIOUS: VALID }),
        "JWT_SECRET_PREVIOUS must differ from JWT_SECRET",
    );
    assert.match(
        configMessage({ JWT_SECRET: VALID, JWT_SECRET_PREVIOUS: "short", NODE_ENV: PROD }),
        /^JWT_SECRET_PREVIOUS must be at least/,
    );
    assert.match(
        configMessage({ JWT_SECRET: VALID, JWT_SECRET_PREVIOUS: ` ${"q".repeat(32)}` }),
        /^JWT_SECRET_PREVIOUS must not have leading/,
    );
    assert.match(
        configMessage({ JWT_SECRET: VALID, JWT_SECRET_PREVIOUS: `dev-only-${"q".repeat(30)}`, NODE_ENV: "production" }),
        /^JWT_SECRET_PREVIOUS must not be the development example/,
    );
});

void test("JWT_EXPIRES_IN tiene defecto 1h y acepta solo duraciones con unidad entre 1m y 24h", () => {
    assert.equal(load().expiresInSeconds, 3600);
    assert.equal(load({ JWT_EXPIRES_IN: "" }).expiresInSeconds, 3600);
    const accepted: Record<string, number> = {
        "1m": 60,
        "15m": 900,
        "1h": 3600,
        "24h": 86_400,
        "1d": 86_400,
        "3600s": 3600,
    };
    for (const [raw, seconds] of Object.entries(accepted)) {
        assert.equal(load({ JWT_EXPIRES_IN: raw }).expiresInSeconds, seconds, raw);
    }
    const rejected = [
        "59s",
        "25h",
        "2d",
        "0m",
        "3600",
        "15",
        "1.5h",
        "-1h",
        " 1h",
        "1H",
        "1hour",
        "abc",
        "007m",
        "1e3s",
        "1h ",
    ];
    for (const raw of rejected) {
        assert.equal(
            configMessage({ JWT_SECRET: VALID, JWT_EXPIRES_IN: raw }),
            "JWT_EXPIRES_IN must be a duration such as 15m, 1h or 1d between 1m and 24h",
            raw,
        );
    }
});

void test("parseDuration devuelve segundos o undefined", () => {
    assert.equal(parseDuration("2h"), 7200);
    assert.equal(parseDuration("999999s"), 999_999);
    assert.equal(parseDuration("1000000s"), undefined);
});

void test("JWT_CLOCK_TOLERANCE_SECONDS tiene defecto 5 y rango 0-60", () => {
    assert.equal(load().clockToleranceSeconds, 5);
    assert.equal(load({ JWT_CLOCK_TOLERANCE_SECONDS: "0" }).clockToleranceSeconds, 0);
    assert.equal(load({ JWT_CLOCK_TOLERANCE_SECONDS: "60" }).clockToleranceSeconds, 60);
    for (const raw of ["-1", "61", "abc", "1.5"]) {
        assert.match(
            configMessage({ JWT_SECRET: VALID, JWT_CLOCK_TOLERANCE_SECONDS: raw }),
            /^JWT_CLOCK_TOLERANCE_SECONDS must be an integer between 0 and 60$/,
        );
    }
    assert.equal(JWT_LIMITS.clockToleranceSeconds.max, 60);
});

void test("ningún ConfigError contiene el valor y todos nombran la variable", () => {
    const sentinel = "SENTINEL-VALUE";
    const cases: [Record<string, string>, string][] = [
        [{ JWT_SECRET: sentinel, NODE_ENV: PROD }, "JWT_SECRET"],
        [{ JWT_SECRET: ` ${sentinel.padEnd(40, "x")}` }, "JWT_SECRET"],
        [{ JWT_SECRET: `dev-only-${sentinel.padEnd(40, "x")}`, NODE_ENV: "production" }, "JWT_SECRET"],
        [{ JWT_SECRET: VALID, JWT_SECRET_PREVIOUS: sentinel, NODE_ENV: PROD }, "JWT_SECRET_PREVIOUS"],
        [{ JWT_SECRET: VALID, JWT_SECRET_PREVIOUS: VALID }, "JWT_SECRET_PREVIOUS"],
        [{ JWT_SECRET: VALID, JWT_EXPIRES_IN: sentinel }, "JWT_EXPIRES_IN"],
        [{ JWT_SECRET: VALID, JWT_CLOCK_TOLERANCE_SECONDS: sentinel }, "JWT_CLOCK_TOLERANCE_SECONDS"],
    ];
    for (const [env, variable] of cases) {
        const message = configMessage(env);
        assert.ok(message.startsWith(variable), message);
        assert.ok(!message.includes("SENTINEL"), message);
        assert.ok(!message.includes(VALID), message);
    }
});

void test("Secret se redacta en cadena, JSON, inspect e interpolación", () => {
    const sentinel = "SENTINEL-".padEnd(40, "z");
    const config = load({ JWT_SECRET: sentinel, JWT_SECRET_PREVIOUS: sentinel.replace("SENTINEL", "PREVIOUS") });
    assert.equal(String(config.secret), "[redacted]");
    // eslint-disable-next-line @typescript-eslint/restrict-template-expressions -- la interpolación es justo lo que se prueba
    assert.equal(`${config.secret}`, "[redacted]");
    assert.equal(JSON.stringify(config.secret), '"[redacted]"');
    for (const rendered of [JSON.stringify(config), inspect(config, { depth: 5 }), inspect(new Secret(sentinel))]) {
        assert.ok(!rendered.includes("SENTINEL"), rendered);
        assert.ok(!rendered.includes("PREVIOUS"), rendered);
        assert.ok(rendered.includes("[redacted]"), rendered);
    }
    assert.deepEqual(Object.keys(config.secret), []);
    assert.equal(Buffer.from(config.secret.bytes()).toString(), sentinel);
});

void test("describeFailure conserva el mensaje del ConfigError", () => {
    assert.equal(describeFailure(new ConfigError("JWT_SECRET", "is required")), "JWT_SECRET is required");
    try {
        loadJwtConfig({ JWT_SECRET: "short", NODE_ENV: PROD });
    } catch (error) {
        assert.equal(describeFailure(error), "JWT_SECRET must be at least 32 bytes long");
    }
});

void test("sin JWT_SECRET fuera de producción se usa la constante de desarrollo y se marca", () => {
    for (const nodeEnv of [...NOT_PRODUCTION, "staging"]) {
        for (const secret of [undefined, ""]) {
            const config = loadJwtConfig({ NODE_ENV: nodeEnv, JWT_SECRET: secret });
            assert.equal(config.usingDevelopmentSecret, true, String(nodeEnv));
            assert.deepEqual(config.secret.bytes(), new TextEncoder().encode(DEVELOPMENT_JWT_SECRET));
        }
    }
});

void test("la constante de desarrollo tiene el prefijo, un tamaño válido y no se filtra", () => {
    assert.ok(DEVELOPMENT_JWT_SECRET.startsWith("dev-only-"));
    const bytes = Buffer.byteLength(DEVELOPMENT_JWT_SECRET);
    assert.ok(bytes >= JWT_LIMITS.secretMinBytes && bytes <= JWT_LIMITS.secretMaxBytes);
    const config = loadJwtConfig({});
    for (const rendered of [String(config.secret), JSON.stringify(config), inspect(config, { depth: 5 })]) {
        assert.ok(!rendered.includes(DEVELOPMENT_JWT_SECRET), rendered);
    }
});

void test("un secreto definido pero inválido no se enmascara con el defecto", () => {
    const invalid = ["k".repeat(257), ` ${"k".repeat(40)}`, "   ", `${"k".repeat(40)}\n`];
    for (const nodeEnv of [undefined, "development"]) {
        for (const secret of invalid) {
            assert.throws(() => loadJwtConfig({ NODE_ENV: nodeEnv, JWT_SECRET: secret }), ConfigError);
        }
    }
});

void test("los indicadores de secreto de desarrollo y de secreto corto dependen del valor", () => {
    const own = load({ JWT_SECRET: "p".repeat(32) });
    assert.equal(own.usingDevelopmentSecret, false);
    assert.equal(own.usingWeakSecret, false);
    const prefixed = load({ JWT_SECRET: `dev-only-${"x".repeat(30)}` });
    assert.equal(prefixed.usingDevelopmentSecret, true);
    assert.equal(prefixed.usingWeakSecret, false);
    const shortPrefixed = load({ JWT_SECRET: "dev-only-x" });
    assert.equal(shortPrefixed.usingDevelopmentSecret, true);
    assert.equal(shortPrefixed.usingWeakSecret, true);
    const constant = loadJwtConfig({});
    assert.equal(constant.usingDevelopmentSecret, true);
    assert.equal(constant.usingWeakSecret, false);
    const production = load({ NODE_ENV: PROD, JWT_SECRET: "p".repeat(40) });
    assert.equal(production.usingDevelopmentSecret, false);
    assert.equal(production.usingWeakSecret, false);
});

void test("fuera de producción un secreto corto es válido y se marca como débil", () => {
    for (const nodeEnv of NOT_PRODUCTION) {
        for (const secret of ["a", "abcd", "hola mundo", "k".repeat(31)]) {
            const config = loadJwtConfig({ NODE_ENV: nodeEnv, JWT_SECRET: secret });
            assert.equal(config.usingWeakSecret, true, secret);
            assert.equal(config.usingDevelopmentSecret, false, secret);
            assert.equal(Buffer.from(config.secret.bytes()).toString(), secret);
        }
    }
});

void test("en producción los secretos cortos se rechazan con el mensaje de longitud", () => {
    for (const secret of ["a", "hola mundo", "k".repeat(31)]) {
        assert.equal(
            configMessage({ NODE_ENV: PROD, JWT_SECRET: secret }),
            "JWT_SECRET must be at least 32 bytes long",
        );
    }
});

void test("JWT_SECRET_PREVIOUS ausente es indefinido y fuera de producción puede ser corto", () => {
    for (const nodeEnv of [undefined, PROD]) {
        assert.equal(load({ NODE_ENV: nodeEnv }).previousSecret, undefined);
    }
    assert.equal(
        configMessage({ NODE_ENV: PROD, JWT_SECRET: VALID, JWT_SECRET_PREVIOUS: DEVELOPMENT_JWT_SECRET }),
        "JWT_SECRET_PREVIOUS must not be the development example",
    );
    const lenient = load({ JWT_SECRET_PREVIOUS: "viejo" });
    assert.ok(lenient.previousSecret);
    assert.equal(lenient.usingWeakSecret, true);
    assert.equal(load({ JWT_SECRET: "nuevo", JWT_SECRET_PREVIOUS: "viejo" }).usingWeakSecret, true);
    assert.match(
        configMessage({ NODE_ENV: PROD, JWT_SECRET: VALID, JWT_SECRET_PREVIOUS: "viejo" }),
        /^JWT_SECRET_PREVIOUS must be at least 32 bytes long$/,
    );
});

void test("un token firmado con un secreto de desarrollo o corto no verifica en producción", async () => {
    const clock = fakeClock();
    const real = "r".repeat(48);
    const productionServices = [
        createJwtTokenService(loadJwtConfig({ NODE_ENV: PROD, JWT_SECRET: real }), clock),
        createJwtTokenService(
            loadJwtConfig({ NODE_ENV: PROD, JWT_SECRET: real, JWT_SECRET_PREVIOUS: "s".repeat(48) }),
            clock,
        ),
    ];
    const weakSecrets = [undefined, "a", "hola mundo", "k".repeat(31)];
    for (const weak of weakSecrets) {
        const issued = await createJwtTokenService(loadJwtConfig({ JWT_SECRET: weak }), clock).sign(SUBJECT);
        for (const service of productionServices) {
            await assert.rejects(service.verify(issued.accessToken), UnauthenticatedError);
        }
    }
});

void test("en desarrollo un secreto corto firma y verifica y otro distinto rechaza", async () => {
    const clock = fakeClock();
    const service = createJwtTokenService(loadJwtConfig({ JWT_SECRET: "hola" }), clock);
    const issued = await service.sign(SUBJECT);
    assert.equal((await service.verify(issued.accessToken)).subject, SUBJECT);
    const other = createJwtTokenService(loadJwtConfig({ JWT_SECRET: "adios" }), clock);
    await assert.rejects(other.verify(issued.accessToken), UnauthenticatedError);
});

void test("los errores y la inspección no contienen el valor del secreto corto ni la constante", () => {
    const short = "corto-centinela";
    const config = load({ JWT_SECRET: short });
    assert.ok(!inspect(config, { depth: 5 }).includes(short));
    assert.ok(!JSON.stringify(config).includes(short));
    const messages = [
        configMessage({ NODE_ENV: PROD, JWT_SECRET: short }),
        configMessage({ NODE_ENV: PROD, JWT_SECRET: VALID, JWT_SECRET_PREVIOUS: DEVELOPMENT_JWT_SECRET }),
        configMessage({ NODE_ENV: PROD, JWT_SECRET: DEVELOPMENT_JWT_SECRET }),
    ];
    for (const message of messages) {
        assert.ok(!message.includes(short), message);
        assert.ok(!message.includes(DEVELOPMENT_JWT_SECRET), message);
    }
});
