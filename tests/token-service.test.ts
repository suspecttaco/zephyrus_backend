import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { SignJWT } from "jose";
import { DomainValidationError, UnauthenticatedError } from "../src/domain/errors.js";
import { MAX_TOKEN_LENGTH, createJwtTokenService } from "../src/infrastructure/security/jose-token-service.js";
import { Secret } from "../src/infrastructure/security/jwt-config.js";
import {
    TEST_PREVIOUS_SECRET,
    TEST_SECRET,
    VALID_HEADER,
    b64url,
    fakeClock,
    forgeToken,
    testJwtConfig,
    validClaims,
} from "./support/auth-support.js";
import type { FakeClock } from "./support/auth-support.js";

const ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";

function setup(configOverrides: Parameters<typeof testJwtConfig>[0] = {}) {
    const clock = fakeClock();
    const service = createJwtTokenService(testJwtConfig(configOverrides), { now: clock.now });
    return { clock, service };
}

function decodePart(token: string, index: 0 | 1): Record<string, unknown> {
    return JSON.parse(Buffer.from(token.split(".")[index], "base64url").toString("utf8")) as Record<string, unknown>;
}

async function assertRejected(service: ReturnType<typeof setup>["service"], token: unknown, label = ""): Promise<void> {
    await assert.rejects(
        () => service.verify(token as string),
        (error: unknown) => {
            assert.ok(
                error instanceof UnauthenticatedError,
                `${label}: expected UnauthenticatedError, got ${String(error)}`,
            );
            assert.equal(error.message, "unauthenticated", label);
            assert.equal("cause" in error, false, label);
            if (typeof token === "string" && token.length >= 20 && token.length < 2000) {
                assert.ok(!error.message.includes(token), label);
                assert.ok(!(error.stack ?? "").includes(token), label);
            }
            return true;
        },
        label,
    );
}

function tokenOfLength(clock: FakeClock, target: number): string {
    for (let spaces = 0; spaces < 4; spaces += 1) {
        for (let pad = 0; pad < 2000; pad += 1) {
            const payload = JSON.stringify(validClaims(clock, { pad: "p".repeat(pad) })) + " ".repeat(spaces);
            const token = forgeToken(VALID_HEADER, payload);
            if (token.length === target) return token;
            if (token.length > target) break;
        }
    }
    return assert.fail(`no token of length ${String(target)}`);
}

void test("la emisión produce la cabecera y los claims exactos", async () => {
    const { clock, service } = setup();
    const subject = randomUUID();
    const issued = await service.sign(subject);
    const header = decodePart(issued.accessToken, 0);
    const claims = decodePart(issued.accessToken, 1);

    assert.deepEqual(header, { alg: "HS256", typ: "at+jwt" });
    assert.deepEqual(Object.keys(claims).sort(), ["aud", "exp", "iat", "iss", "jti", "sub"]);
    assert.equal(claims.sub, subject);
    assert.equal(claims.iss, "zephyrus");
    assert.equal(claims.aud, "zephyrus-api");
    assert.equal(claims.iat, clock.seconds());
    assert.equal(claims.exp, clock.seconds() + 900);
    assert.match(String(claims.jti), /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    for (const forbidden of ["email", "name", "role", "password", "passwordHash"]) {
        assert.equal(forbidden in claims, false, forbidden);
    }
});

void test("expiresIn y expiresAt son coherentes con la configuración y el reloj", async () => {
    const { clock, service } = setup({ expiresInSeconds: 120 });
    const issued = await service.sign(randomUUID());
    assert.equal(issued.tokenType, "Bearer");
    assert.equal(issued.expiresIn, 120);
    assert.equal(issued.expiresAt.getTime(), clock.now().getTime() + 120_000);
    const claims = decodePart(issued.accessToken, 1);
    assert.equal(Number(claims.exp) - Number(claims.iat), 120);
});

void test("dos emisiones en el mismo segundo difieren en jti y el token cabe en la mitad del tope", async () => {
    const { service } = setup();
    const subject = randomUUID();
    const first = await service.sign(subject);
    const second = await service.sign(subject);
    assert.notEqual(decodePart(first.accessToken, 1).jti, decodePart(second.accessToken, 1).jti);
    assert.notEqual(first.accessToken, second.accessToken);
    assert.ok(first.accessToken.length <= MAX_TOKEN_LENGTH / 2, String(first.accessToken.length));
});

void test("se firma con el secreto actual, nunca con el previo ni con otro", async () => {
    const clock = fakeClock();
    const rotating = createJwtTokenService(testJwtConfig({ previousSecret: new Secret(TEST_PREVIOUS_SECRET) }), {
        now: clock.now,
    });
    const { accessToken } = await rotating.sign(randomUUID());
    const currentOnly = createJwtTokenService(testJwtConfig(), { now: clock.now });
    const previousOnly = createJwtTokenService(testJwtConfig({ secret: new Secret(TEST_PREVIOUS_SECRET) }), {
        now: clock.now,
    });
    await currentOnly.verify(accessToken);
    await assertRejected(previousOnly, accessToken);
});

void test("sign con un sujeto que no es UUID lanza DomainValidationError sin eco", async () => {
    const { service } = setup();
    for (const subject of ["admin", "", "not-a-uuid", randomUUID().toUpperCase()]) {
        await assert.rejects(
            () => service.sign(subject),
            (error: unknown) => {
                assert.ok(error instanceof DomainValidationError);
                assert.equal(error.message, "invalid subject");
                return true;
            },
        );
    }
});

void test("verify(sign(id)) devuelve el sujeto, el jti y las fechas", async () => {
    const { clock, service } = setup();
    const subject = randomUUID();
    const issued = await service.sign(subject);
    const verified = await service.verify(issued.accessToken);
    assert.equal(verified.subject, subject);
    assert.equal(verified.tokenId, decodePart(issued.accessToken, 1).jti);
    assert.equal(verified.issuedAt.getTime(), clock.now().getTime());
    assert.equal(verified.expiresAt.getTime(), issued.expiresAt.getTime());
    assert.deepEqual(Object.keys(verified).sort(), ["expiresAt", "issuedAt", "subject", "tokenId"]);
});

void test("expiración con reloj inyectable y tolerancia de 5 s", async () => {
    const { clock, service } = setup();
    const { accessToken } = await service.sign(randomUUID());
    clock.advance(899);
    await service.verify(accessToken);
    clock.advance(1);
    await service.verify(accessToken);
    clock.advance(4);
    await service.verify(accessToken);
    clock.advance(1);
    await assertRejected(service, accessToken, "exp + tolerancia");
    clock.advance(1);
    await assertRejected(service, accessToken, "exp + tolerancia + 1");
});

void test("con tolerancia 0 el token se rechaza exactamente en exp", async () => {
    const { clock, service } = setup({ clockToleranceSeconds: 0 });
    const { accessToken } = await service.sign(randomUUID());
    clock.advance(899);
    await service.verify(accessToken);
    clock.advance(1);
    await assertRejected(service, accessToken);
});

void test("una expiración de pocos segundos se respeta sin dormir", async () => {
    const { clock, service } = setup({ expiresInSeconds: 3, clockToleranceSeconds: 0 });
    const { accessToken } = await service.sign(randomUUID());
    clock.advance(2);
    await service.verify(accessToken);
    clock.advance(1);
    await assertRejected(service, accessToken);
});

void test("iat futuro más allá de la tolerancia se rechaza y dentro de ella se acepta", async () => {
    const { clock, service } = setup();
    const at = (offset: number) =>
        forgeToken(
            VALID_HEADER,
            validClaims(clock, { iat: clock.seconds() + offset, exp: clock.seconds() + offset + 900 }),
        );
    await service.verify(at(5));
    await assertRejected(service, at(6), "iat +6");
    await assertRejected(service, at(3600), "iat +3600");
});

void test("nbf futuro se rechaza y nbf pasado se acepta", async () => {
    const { clock, service } = setup();
    await assertRejected(service, forgeToken(VALID_HEADER, validClaims(clock, { nbf: clock.seconds() + 60 })));
    await service.verify(forgeToken(VALID_HEADER, validClaims(clock, { nbf: clock.seconds() - 60 })));
});

void test("el token forjado de referencia es válido (la tabla de ataques parte de él)", async () => {
    const { clock, service } = setup();
    const verified = await service.verify(forgeToken(VALID_HEADER, validClaims(clock)));
    assert.match(verified.subject, /^[0-9a-f-]{36}$/);
});

void test("un claim role es ignorado y no aparece en el resultado", async () => {
    const { clock, service } = setup();
    const verified = await service.verify(forgeToken(VALID_HEADER, validClaims(clock, { role: "ADMIN" })));
    assert.equal("role" in verified, false);
    assert.deepEqual(Object.keys(verified).sort(), ["expiresAt", "issuedAt", "subject", "tokenId"]);
});

function attackTable(clock: FakeClock): [string, unknown][] {
    const claims = (overrides: Record<string, unknown> = {}) => validClaims(clock, overrides);
    const valid = forgeToken(VALID_HEADER, claims());
    const [validHeader, validPayload, validSignature] = valid.split(".");
    const lastIndex = ALPHABET.indexOf(validSignature.slice(-1));
    const nonCanonical = [1, 2, 3]
        .map((delta) => (lastIndex & ~3) + delta)
        .filter((index) => index !== lastIndex)
        .map((index) => `${validHeader}.${validPayload}.${validSignature.slice(0, -1)}${ALPHABET[index]}`);
    const withHeader = (extra: Record<string, unknown>) => forgeToken({ ...VALID_HEADER, ...extra }, claims());
    const withClaims = (overrides: Record<string, unknown>) => forgeToken(VALID_HEADER, claims(overrides));
    const iat = clock.seconds();

    const table: [string, unknown][] = [
        ["alg none sin firma", `${b64url(JSON.stringify({ alg: "none", typ: "at+jwt" }))}.${validPayload}.`],
        ["alg none sin tercera parte", `${b64url(JSON.stringify({ alg: "none", typ: "at+jwt" }))}.${validPayload}`],
        ["alg none con firma HS256", forgeToken({ alg: "none", typ: "at+jwt" }, claims())],
        ["alg None", forgeToken({ alg: "None", typ: "at+jwt" }, claims())],
        ["alg NONE", forgeToken({ alg: "NONE", typ: "at+jwt" }, claims())],
        ["HS384 con firma HS384", forgeToken({ alg: "HS384", typ: "at+jwt" }, claims(), TEST_SECRET, "sha384")],
        ["HS512 con firma HS512", forgeToken({ alg: "HS512", typ: "at+jwt" }, claims(), TEST_SECRET, "sha512")],
        ["HS384 con firma HS256", forgeToken({ alg: "HS384", typ: "at+jwt" }, claims())],
        ["HS512 con firma HS256", forgeToken({ alg: "HS512", typ: "at+jwt" }, claims())],
        ["RS256 con firma HMAC", forgeToken({ alg: "RS256", typ: "at+jwt" }, claims())],
        ["ES256 con firma HMAC", forgeToken({ alg: "ES256", typ: "at+jwt" }, claims())],
        ["PS256 con firma HMAC", forgeToken({ alg: "PS256", typ: "at+jwt" }, claims())],
        ["cabecera con crit", withHeader({ crit: ["exp"] })],
        ["cabecera con b64 false", withHeader({ b64: false, crit: ["b64"] })],
        ["cabecera con b64 false sin crit", withHeader({ b64: false })],
        ...["jku", "jwk", "x5u", "x5c", "kid", "cty", "zip"].map((key): [string, unknown] => [
            `cabecera con ${key}`,
            withHeader({ [key]: key === "zip" ? "DEF" : "x" }),
        ]),
        ["typ JWT", forgeToken({ alg: "HS256", typ: "JWT" }, claims())],
        ["typ AT+JWT", forgeToken({ alg: "HS256", typ: "AT+JWT" }, claims())],
        ["typ application/at+jwt", forgeToken({ alg: "HS256", typ: "application/at+jwt" }, claims())],
        ["sin typ", forgeToken({ alg: "HS256" }, claims())],
        ["firma vacía", `${validHeader}.${validPayload}.`],
        ["firma truncada", `${validHeader}.${validPayload}.${validSignature.slice(0, -1)}`],
        ["firma con el último carácter distinto", `${validHeader}.${validPayload}.${validSignature.slice(0, -4)}AAAA`],
        ...nonCanonical.map((token, index): [string, unknown] => [`firma no canónica ${String(index + 1)}`, token]),
        [
            "carga alterada con la firma original",
            `${validHeader}.${b64url(JSON.stringify(claims()))}.${validSignature}`,
        ],
        [
            "cabecera alterada con la firma original",
            `${b64url(JSON.stringify({ alg: "HS256", typ: "at+jwt", a: 1 }))}.${validPayload}.${validSignature}`,
        ],
        ["firmado con otro secreto", forgeToken(VALID_HEADER, claims(), TEST_PREVIOUS_SECRET)],
        ["cuatro partes", `${valid}.AAAA`],
        ["dos partes", `${validHeader}.${validPayload}`],
        ["una parte", validHeader],
        ["vacío", ""],
        ["solo espacios", "   "],
        ["espacio inicial", ` ${valid}`],
        ["espacio final", `${valid} `],
        ["salto de línea final", `${valid}\n`],
        ["relleno =", `${validHeader}=.${validPayload}.${validSignature}`],
        ["carácter + fuera de base64url", `${validHeader}.${validPayload.slice(0, -1)}+.${validSignature}`],
        ["carácter / fuera de base64url", `${validHeader}.${validPayload.slice(0, -1)}/.${validSignature}`],
        ["null", null],
        ["undefined", undefined],
        ["número", 42],
        ["objeto", { token: valid }],
        ["arreglo", [valid]],
        ["carga arreglo JSON", forgeToken(VALID_HEADER, [claims()])],
        ["carga cadena JSON", forgeToken(VALID_HEADER, '"hola"')],
        ["carga no JSON", forgeToken(VALID_HEADER, "esto no es json")],
        ["carga null", forgeToken(VALID_HEADER, "null")],
        ["sub numérico", withClaims({ sub: 42 })],
        ["sub null", withClaims({ sub: null })],
        ["sub ausente", withClaims({ sub: undefined })],
        ["sub no UUID", withClaims({ sub: "admin" })],
        ["sub con mayúsculas", withClaims({ sub: randomUUID().toUpperCase() })],
        ["jti ausente", withClaims({ jti: undefined })],
        ["jti no UUID", withClaims({ jti: "abc" })],
        ["exp ausente", withClaims({ exp: undefined })],
        ["exp cadena", withClaims({ exp: String(iat + 900) })],
        ["exp fraccionario", withClaims({ exp: iat + 900.5 })],
        ["exp anterior a iat", withClaims({ exp: iat - 10, iat: iat - 100 })],
        ["exp igual a iat", withClaims({ exp: iat, iat })],
        ["iat ausente", withClaims({ iat: undefined })],
        ["iat fraccionario", withClaims({ iat: iat + 0.5 })],
        ["iat cadena", withClaims({ iat: String(iat) })],
        ["vida mayor a 24 h", withClaims({ exp: iat + 86_401 })],
        ["iss otro", withClaims({ iss: "otro" })],
        ["iss ausente", withClaims({ iss: undefined })],
        ["aud otro", withClaims({ aud: "otro" })],
        ["aud ausente", withClaims({ aud: undefined })],
        ["aud arreglo que incluye el nuestro", withClaims({ aud: ["zephyrus-api"] })],
        ["aud arreglo con otro", withClaims({ aud: ["zephyrus-api", "otro"] })],
        ["expirado", withClaims({ iat: iat - 2000, exp: iat - 1000 })],
    ];
    return table;
}

void test("la tabla de ataques se rechaza siempre con UnauthenticatedError indistinguible", async () => {
    const { clock, service } = setup();
    const table = attackTable(clock);
    assert.ok(table.length >= 60, String(table.length));
    for (const [label, token] of table) {
        await assertRejected(service, token, label);
    }
});

void test("un token de exactamente 1024 caracteres se evalúa y de 1025 se rechaza", async () => {
    const { clock, service } = setup();
    const atLimit = tokenOfLength(clock, MAX_TOKEN_LENGTH);
    assert.equal(atLimit.length, 1024);
    await service.verify(atLimit);
    const overLimit = tokenOfLength(clock, MAX_TOKEN_LENGTH + 1);
    assert.equal(overLimit.length, 1025);
    await assertRejected(service, overLimit);
});

void test("un token de 200 000 caracteres se rechaza por su longitud", async () => {
    const { clock, service } = setup();
    const huge = forgeToken(VALID_HEADER, validClaims(clock, { pad: "p".repeat(150_000) }));
    assert.ok(huge.length > 200_000 - 1000);
    await assertRejected(service, huge);
});

void test("mutar cualquier carácter del token emitido nunca lo acepta y siempre falla con UnauthenticatedError", async () => {
    const { service } = setup();
    const { accessToken } = await service.sign(randomUUID());
    await service.verify(accessToken);
    let attempts = 0;
    for (let position = 0; position < accessToken.length; position += 1) {
        for (const replacement of ["A", "B", "-", "_", "."]) {
            if (accessToken[position] === replacement) continue;
            const mutated = accessToken.slice(0, position) + replacement + accessToken.slice(position + 1);
            attempts += 1;
            await assertRejected(service, mutated, `posición ${String(position)} -> ${replacement}`);
        }
    }
    assert.ok(attempts > 1000, String(attempts));
});

void test("rotación, el secreto previo se acepta, un tercero no, y sin previo se rechaza", async () => {
    const clock = fakeClock();
    const claims = validClaims(clock);
    const withPrevious = createJwtTokenService(testJwtConfig({ previousSecret: new Secret(TEST_PREVIOUS_SECRET) }), {
        now: clock.now,
    });
    const withoutPrevious = createJwtTokenService(testJwtConfig(), { now: clock.now });
    const oldToken = forgeToken(VALID_HEADER, claims, TEST_PREVIOUS_SECRET);
    const thirdToken = forgeToken(VALID_HEADER, claims, "third-secret-0123456789-abcdefghijklmnopq");

    assert.equal((await withPrevious.verify(oldToken)).subject, claims.sub);
    await assertRejected(withPrevious, thirdToken, "tercero");
    await assertRejected(withoutPrevious, oldToken, "sin previo");
    await withPrevious.verify(forgeToken(VALID_HEADER, claims, TEST_SECRET));
});

void test("con secreto previo, un token vencido firmado con el actual también se rechaza", async () => {
    const clock = fakeClock();
    const service = createJwtTokenService(testJwtConfig({ previousSecret: new Secret(TEST_PREVIOUS_SECRET) }), {
        now: clock.now,
    });
    const { accessToken } = await service.sign(randomUUID());
    clock.advance(1000);
    await assertRejected(service, accessToken);
});

void test("un fallo propio no se disfraza de 401", async () => {
    class BrokenSecret extends Secret {
        override bytes(): never {
            throw new Error("key store unavailable");
        }
    }
    const clock = fakeClock();
    const valid = forgeToken(VALID_HEADER, validClaims(clock));
    const service = createJwtTokenService(testJwtConfig({ secret: new BrokenSecret("x".repeat(32)) }), {
        now: clock.now,
    });
    await assert.rejects(
        () => service.verify(valid),
        (error: unknown) => {
            assert.ok(error instanceof Error);
            assert.ok(!(error instanceof UnauthenticatedError));
            assert.equal(error.message, "key store unavailable");
            return true;
        },
    );
});

void test("HS256 es el único algoritmo y el ajuste de jose no aprueba otro firmado con el mismo secreto", async () => {
    const { clock, service } = setup();
    for (const alg of ["HS384", "HS512"] as const) {
        const token = await new SignJWT(validClaims(clock))
            .setProtectedHeader({ alg, typ: "at+jwt" })
            .sign(new TextEncoder().encode(TEST_SECRET));
        await assertRejected(service, token, alg);
    }
});
