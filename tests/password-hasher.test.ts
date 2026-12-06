import { test } from "node:test";
import assert from "node:assert/strict";
import bcrypt from "bcrypt";
import { PASSWORD_HASHER_MAX_BYTES } from "../src/application/password-hasher.js";
import { DomainValidationError } from "../src/domain/errors.js";
import {
    createBcryptPasswordHasher,
    parseBcryptHash,
    type BcryptEngine,
} from "../src/infrastructure/security/bcrypt-password-hasher.js";
import { DEFAULT_PASSWORD_HASHING_CONFIG } from "../src/infrastructure/security/password-hashing-config.js";
import { fastPasswordHasher } from "./support/hasher-support.js";

const hasher = fastPasswordHasher();
const PASSWORD = "Passw0rd-ok";
const FORMAT = /^\$2b\$04\$[./A-Za-z0-9]{53}$/;

function countingEngine() {
    const calls = { hash: 0, compare: [] as string[] };
    const engine: BcryptEngine = {
        hash: (data, cost) => {
            calls.hash += 1;
            return bcrypt.hash(data, cost);
        },
        compare: (data, hash) => {
            calls.compare.push(hash);
            return bcrypt.compare(data, hash);
        },
    };
    return { calls, engine };
}

async function unrecognizedFormats(): Promise<[string, string][]> {
    const valid = await hasher.hash(PASSWORD);
    const body = valid.slice(7);
    return [
        ["marker", "!"],
        ["empty", ""],
        ["garbage", "$2b$garbage"],
        ["argon2id", "$argon2id$v=19$m=8,t=1,p=1$c2FsdHNhbHRzYWx0c2FsdA$aGFzaGhhc2hoYXNoaGFzaGhhc2hoYXNoaGFzaGhhc2g"],
        ["unknown prefix", `$2c$04$${body}`],
        ["cost below range", `$2b$03$${body}`],
        ["cost above range", `$2b$16$${body}`],
        ["cost 31", `$2b$31$${body}`],
        ["cost 99", `$2b$99$${body}`],
        ["one digit of cost", `$2b$4$${body}`],
        ["short body", valid.slice(0, -1)],
        ["long body", `${valid}A`],
        ["invalid character", `${valid.slice(0, -1)}!`],
        ["10000 characters", "$".repeat(10_000)],
        ["trailing newline", `${valid}\n`],
        ["surrounding spaces", ` ${valid} `],
    ];
}

void test("hash devuelve $2b$ con el costo configurado y 60 caracteres", async () => {
    const stored = await hasher.hash(PASSWORD);
    assert.match(stored, FORMAT);
    assert.equal(stored.length, 60);
});

void test("dos hashes de la misma contraseña difieren y no contienen la contraseña", async () => {
    const first = await hasher.hash(PASSWORD);
    const second = await hasher.hash(PASSWORD);
    assert.notEqual(first, second);
    assert.ok(!first.includes(PASSWORD));
});

for (const [label, plain] of [
    ["ASCII", PASSWORD],
    ["Unicode", "Pässw0rd é"],
    ["72 bytes", `a1${"b".repeat(70)}`],
] as const) {
    void test(`round-trip de ${label}`, async () => {
        const stored = await hasher.hash(plain);
        assert.equal(await hasher.verify(plain, stored), true);
        assert.equal(await hasher.verify(`${plain}x`, stored), false);
    });
}

void test("más de 72 bytes se rechaza en hash y es false en verify, nunca se trunca", async () => {
    const base = `a1${"b".repeat(70)}`;
    const stored = await hasher.hash(base);
    await assert.rejects(hasher.hash(`${base}A`), DomainValidationError);
    assert.equal(await hasher.verify(`${base}A`, stored), false);
    assert.equal(await hasher.verify(base, stored), true);
});

void test("NFKC hace equivalentes la é compuesta y la descompuesta", async () => {
    const stored = await hasher.hash("café-1234");
    assert.equal(await hasher.verify("café-1234", stored), true);
});

void test("hash rechaza vacía o de más de 72 bytes sin eco del valor, también tras normalizar", async () => {
    const oversized = "SECRETSENTINEL1".repeat(6);
    assert.ok(Buffer.byteLength(oversized) > PASSWORD_HASHER_MAX_BYTES);
    const expanding = "ﷺ".repeat(3);
    assert.ok(Buffer.byteLength(expanding) <= PASSWORD_HASHER_MAX_BYTES);
    assert.ok(Buffer.byteLength(expanding.normalize("NFKC")) > PASSWORD_HASHER_MAX_BYTES);
    for (const plain of ["", oversized, expanding]) {
        await assert.rejects(hasher.hash(plain), (error: unknown) => {
            assert.ok(error instanceof DomainValidationError);
            assert.ok(!error.message.includes("SECRETSENTINEL"));
            return true;
        });
    }
    assert.equal(PASSWORD_HASHER_MAX_BYTES, 72);
    assert.match(await hasher.hash("a".repeat(PASSWORD_HASHER_MAX_BYTES)), FORMAT);
});

void test("una contraseña con NUL no coincide con su prefijo", async () => {
    const stored = await hasher.hash("abc\0def");
    assert.equal(await hasher.verify("abc", stored), false);
    assert.equal(await hasher.verify("abc\0def", stored), true);
});

void test("verify distingue la contraseña correcta de la incorrecta", async () => {
    const stored = await hasher.hash(PASSWORD);
    assert.equal(await hasher.verify(PASSWORD, stored), true);
    assert.equal(await hasher.verify("Passw0rd-no", stored), false);
});

void test("$2a$ y $2y$ bien formados son verificables y no son el formato preferido", async () => {
    const stored = await hasher.hash(PASSWORD);
    for (const prefix of ["2a", "2y"]) {
        const variant = `$${prefix}$${stored.slice(4)}`;
        assert.equal(await hasher.verify(PASSWORD, variant), true, prefix);
        assert.equal(hasher.needsRehash(variant), true, prefix);
    }
});

void test("ningún formato no reconocido u hostil lanza en verify ni en needsRehash", async () => {
    for (const [label, stored] of await unrecognizedFormats()) {
        assert.equal(await hasher.verify(PASSWORD, stored), false, label);
        assert.equal(hasher.needsRehash(stored), true, label);
        assert.equal(parseBcryptHash(stored), null, label);
    }
});

void test("un hash hostil (costo 31) se rechaza por el análisis y sin llegar al motor con él", async () => {
    const stored = await hasher.hash(PASSWORD);
    const hostile = `$2b$31$${stored.slice(7)}`;
    const { calls, engine } = countingEngine();
    const subject = createBcryptPasswordHasher({ cost: 4 }, engine);
    assert.equal(await subject.verify(PASSWORD, hostile), false);
    assert.ok(!calls.compare.includes(hostile));
});

void test("cada formato desconocido ejecuta exactamente una comparación contra el señuelo", async () => {
    for (const [label, stored] of await unrecognizedFormats()) {
        const { calls, engine } = countingEngine();
        const subject = createBcryptPasswordHasher({ cost: 4 }, engine);
        assert.equal(await subject.verify(PASSWORD, stored), false, label);
        assert.equal(calls.hash, 1, `${label}: genera el señuelo una vez`);
        assert.equal(calls.compare.length, 1, label);
        assert.notEqual(calls.compare[0], stored, label);
        assert.equal(parseBcryptHash(calls.compare[0] ?? "")?.cost, 4, label);

        assert.equal(await subject.verify(PASSWORD, stored), false, label);
        assert.equal(calls.hash, 1, `${label}: reutiliza el señuelo`);
        assert.equal(calls.compare[1], calls.compare[0], label);
    }
});

void test("un hash válido ejecuta una comparación con ese hash y sin señuelo", async () => {
    const { calls, engine } = countingEngine();
    const subject = createBcryptPasswordHasher({ cost: 4 }, engine);
    const stored = await subject.hash(PASSWORD);
    calls.hash = 0;
    assert.equal(await subject.verify(PASSWORD, stored), true);
    assert.deepEqual(calls.compare, [stored]);
    assert.equal(calls.hash, 0);
});

void test("contraseña vacía o de más de 72 bytes devuelve false sin llamar al motor", async () => {
    const { calls, engine } = countingEngine();
    const subject = createBcryptPasswordHasher({ cost: 4 }, engine);
    const stored = await hasher.hash(PASSWORD);
    assert.equal(await subject.verify("", stored), false);
    assert.equal(await subject.verify("a".repeat(PASSWORD_HASHER_MAX_BYTES + 1), stored), false);
    assert.equal(await subject.verify("", "!"), false);
    assert.equal(calls.hash, 0);
    assert.deepEqual(calls.compare, []);
});

void test("un fallo real del motor se propaga y no se confunde con «no coincide»", async () => {
    const failing: BcryptEngine = {
        hash: () => Promise.reject(new Error("engine down")),
        compare: () => Promise.reject(new Error("engine down")),
    };
    const subject = createBcryptPasswordHasher({ cost: 4 }, failing);
    const stored = await hasher.hash(PASSWORD);
    await assert.rejects(subject.verify(PASSWORD, stored), /engine down/);
});

void test("un fallo al generar el señuelo no queda memoizado", async () => {
    let failOnce = true;
    const flaky: BcryptEngine = {
        hash: (data, cost) => {
            if (failOnce) {
                failOnce = false;
                return Promise.reject(new Error("transient"));
            }
            return bcrypt.hash(data, cost);
        },
        compare: (data, hash) => bcrypt.compare(data, hash),
    };
    const subject = createBcryptPasswordHasher({ cost: 4 }, flaky);
    await assert.rejects(subject.verify(PASSWORD, "!"), /transient/);
    assert.equal(await subject.verify(PASSWORD, "!"), false);
});

void test("humo de tiempo con el costo real, verify de un formato desconocido no tiene atajo", async () => {
    const real = createBcryptPasswordHasher(DEFAULT_PASSWORD_HASHING_CONFIG);
    const stored = await real.hash(PASSWORD);
    await real.verify(PASSWORD, "!");
    const median = async (target: string): Promise<number> => {
        const samples: number[] = [];
        for (let index = 0; index < 5; index += 1) {
            const started = performance.now();
            await real.verify(PASSWORD, target);
            samples.push(performance.now() - started);
        }
        return samples.sort((a, b) => a - b)[2] ?? 0;
    };
    const unknown = await median("!");
    const known = await median(stored);
    assert.ok(unknown >= 0.25 * known, `unknown=${String(unknown)}ms known=${String(known)}ms`);
});

void test("needsRehash es false con el mismo costo y true si el costo almacenado difiere", async () => {
    const stored = await hasher.hash(PASSWORD);
    assert.equal(hasher.needsRehash(stored), false);
    const other = fastPasswordHasher({ cost: 5 });
    assert.equal(other.needsRehash(stored), true);
    assert.equal(hasher.needsRehash(await other.hash(PASSWORD)), true);
});

void test("un hash con otro costo sigue siendo verificable con su propio costo", async () => {
    const older = fastPasswordHasher({ cost: 5 });
    const stored = await older.hash(PASSWORD);
    assert.equal(parseBcryptHash(stored)?.cost, 5);
    assert.equal(await hasher.verify(PASSWORD, stored), true);
});
