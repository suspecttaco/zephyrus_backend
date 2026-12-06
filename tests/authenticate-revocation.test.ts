import { test, before, after, afterEach } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { MemoryTokenRevocationStore } from "../src/application/memory-token-revocation-store.js";
import { createJwtTokenService } from "../src/infrastructure/security/jose-token-service.js";
import {
    StubUserRepository,
    TEST_SECRET,
    VALID_HEADER,
    buildAuthTestApp,
    fakeClock,
    fingerprint,
    forgeToken,
    makeUser,
    rawRequest,
    serve,
    testJwtConfig,
    validClaims,
} from "./support/auth-support.js";
import type { RawResponse, RunningApp } from "./support/auth-support.js";

const ME = "/api/v1/test/me";

class SpyRevocations extends MemoryTokenRevocationStore {
    readonly checked: string[] = [];

    override isRevoked(tokenId: string): Promise<boolean> {
        this.checked.push(tokenId);
        return super.isRevoked(tokenId);
    }
}

const clock = fakeClock();
const users = new StubUserRepository();
const service = createJwtTokenService(testJwtConfig(), { now: clock.now });
const revocations = new SpyRevocations();
let running: RunningApp;

before(async () => {
    running = await serve(
        buildAuthTestApp({
            tokenService: service,
            userRepository: users,
            revocations,
            configureProtected: (router) => {
                router.route("/api/v1/auth/logout").post((_req, res) => {
                    res.status(204).end();
                });
                router.route("/api/v1/auth/logout/other").post((_req, res) => {
                    res.status(204).end();
                });
            },
        }),
    );
});

after(async () => {
    await running.close();
});

afterEach(() => {
    users.users.clear();
    users.calls.length = 0;
    revocations.checked.length = 0;
});

function call(method: string, path: string, token?: string): Promise<RawResponse> {
    return rawRequest(running.baseURL, {
        method,
        path,
        headers: token === undefined ? {} : { Authorization: `Bearer ${token}` },
    });
}

async function revokeCurrent(tokenId: string): Promise<void> {
    await revocations.revoke(tokenId, 60_000);
}

void test("un token revocado recibe el mismo 401 que un token invalido, byte a byte", async () => {
    const user = users.add(makeUser());
    const reference = await call("GET", ME);
    const token = (await service.sign(user.id)).accessToken;
    const { tokenId } = await service.verify(token);
    assert.equal((await call("GET", ME, token)).status, 200);
    await revokeCurrent(tokenId);
    const response = await call("GET", ME, token);
    assert.equal(response.status, 401);
    assert.equal(response.headers["www-authenticate"], "Bearer");
    assert.equal(fingerprint(response), fingerprint(reference));
    assert.ok(!/revoc|revoked/i.test(response.text));
});

void test("la lista negra se consulta con el jti del token verificado y antes de cargar al usuario", async () => {
    const user = users.add(makeUser());
    const token = (await service.sign(user.id)).accessToken;
    const { tokenId } = await service.verify(token);
    await revokeCurrent(tokenId);
    await call("GET", ME, token);
    assert.deepEqual(revocations.checked, [tokenId]);
    assert.deepEqual(users.calls, []);
});

void test("la lista negra no se consulta para tokens que no superan la verificacion", async () => {
    const user = users.add(makeUser());
    const valid = (await service.sign(user.id)).accessToken;
    const claims = validClaims(clock, { sub: user.id });
    const invalid = [
        `${valid.slice(0, -4)}AAAA`,
        forgeToken({ alg: "none", typ: "at+jwt" }, claims, null),
        forgeToken(VALID_HEADER, claims, "other-secret-0123456789-abcdefghijklmnopq"),
        forgeToken(VALID_HEADER, { ...claims, exp: clock.seconds() - 1000 }),
        forgeToken({ alg: "HS256", typ: "JWT" }, claims, TEST_SECRET),
    ];
    for (const token of invalid) assert.equal((await call("GET", ME, token)).status, 401);
    await call("GET", ME);
    assert.deepEqual(revocations.checked, []);
});

void test("el logout con un token ya revocado supera la autenticacion; el resto de rutas y metodos no", async () => {
    const user = users.add(makeUser());
    const token = (await service.sign(user.id)).accessToken;
    const { tokenId } = await service.verify(token);
    await revokeCurrent(tokenId);
    assert.equal((await call("POST", "/api/v1/auth/logout", token)).status, 204);
    assert.equal((await call("POST", "/api/v1/auth/logout/", token)).status, 204);
    assert.equal((await call("POST", "/api/v1/auth/logout?x=1", token)).status, 204);
    assert.equal((await call("POST", "/api/v1/auth/LOGOUT", token)).status, 204);
    assert.equal((await call("POST", "/api/v1/auth/logout/other", token)).status, 401);
    assert.equal((await call("GET", "/api/v1/auth/logout", token)).status, 401);
    assert.equal((await call("DELETE", "/api/v1/auth/logout", token)).status, 401);
    assert.equal((await call("GET", ME, token)).status, 401);
    assert.equal((await call("POST", `/api/v1/test/things/${randomUUID()}`, token)).status, 401);
});

void test("la exencion del logout no salta la verificacion de firma, reclamos ni usuario", async () => {
    const user = users.add(makeUser());
    const claims = validClaims(clock, { sub: user.id });
    const tokens = [
        forgeToken({ alg: "none", typ: "at+jwt" }, claims, null),
        forgeToken(VALID_HEADER, { ...claims, exp: clock.seconds() - 1000 }),
        forgeToken(VALID_HEADER, { ...claims, sub: randomUUID() }),
    ];
    for (const token of tokens) assert.equal((await call("POST", "/api/v1/auth/logout", token)).status, 401);
    assert.equal((await call("POST", "/api/v1/auth/logout")).status, 401);
    assert.deepEqual(revocations.checked, []);
});
