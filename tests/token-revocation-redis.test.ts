import { test } from "node:test";
import assert from "node:assert/strict";
import {
    CHECK_SCRIPT,
    REVOKE_SCRIPT,
    REVOKED_KEY_PREFIX,
    RedisTokenRevocationStore,
} from "../src/infrastructure/security/redis-token-revocation-store.js";

interface Call {
    script: string;
    numKeys: number;
    args: (string | number)[];
}

function recordingRedis(reply: unknown) {
    const calls: Call[] = [];
    return {
        calls,
        eval(script: string, numKeys: number, ...args: (string | number)[]): Promise<unknown> {
            calls.push({ script, numKeys, args });
            return Promise.resolve(reply);
        },
    };
}

const TOKEN_ID = "6f1c0a52-3b9e-4d0c-9a52-0d8a3f6b7e11";

void test("redis: revoke envia SET NX PX con la clave auth:revoked:<jti> y el TTL en milisegundos", async () => {
    const redis = recordingRedis(1);
    await new RedisTokenRevocationStore(redis).revoke(TOKEN_ID, 4200);
    assert.equal(REVOKED_KEY_PREFIX, "auth:revoked:");
    assert.deepEqual(redis.calls, [{ script: REVOKE_SCRIPT, numKeys: 1, args: [`auth:revoked:${TOKEN_ID}`, 4200] }]);
    assert.match(REVOKE_SCRIPT, /'NX', 'PX'/);
});

void test("redis: el TTL fraccionario se redondea hacia arriba", async () => {
    const redis = recordingRedis(1);
    await new RedisTokenRevocationStore(redis).revoke(TOKEN_ID, 1000.2);
    assert.equal(redis.calls[0].args[1], 1001);
});

void test("redis: isRevoked consulta EXISTS y traduce 1 y 0", async () => {
    const present = recordingRedis(1);
    assert.equal(await new RedisTokenRevocationStore(present).isRevoked(TOKEN_ID), true);
    assert.deepEqual(present.calls, [{ script: CHECK_SCRIPT, numKeys: 1, args: [`auth:revoked:${TOKEN_ID}`] }]);
    assert.equal(await new RedisTokenRevocationStore(recordingRedis(0)).isRevoked(TOKEN_ID), false);
});

void test("redis: una respuesta inesperada rechaza en lugar de interpretarse como no revocado", async () => {
    for (const reply of ["1", 2, null, [1], undefined]) {
        await assert.rejects(new RedisTokenRevocationStore(recordingRedis(reply)).isRevoked(TOKEN_ID), {
            message: "unexpected redis reply",
        });
    }
});

void test("redis: un error de la conexion se propaga al decorador", async () => {
    const store = new RedisTokenRevocationStore({ eval: () => Promise.reject(new Error("redis not ready")) });
    await assert.rejects(store.revoke(TOKEN_ID, 1000), { message: "redis not ready" });
    await assert.rejects(store.isRevoked(TOKEN_ID), { message: "redis not ready" });
});
