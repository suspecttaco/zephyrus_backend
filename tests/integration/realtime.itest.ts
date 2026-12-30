import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { connect as tcpConnect } from "node:net";
import { randomUUID } from "node:crypto";
import type { DataSource } from "typeorm";
import { DomainEventBus } from "../../src/application/domain-event-bus.js";
import { BudgetExceededDetector } from "../../src/application/realtime/budget-exceeded-detector.js";
import { RealtimeEventForwarder } from "../../src/application/realtime/realtime-event-forwarder.js";
import { RealtimeHub } from "../../src/application/realtime/realtime-hub.js";
import { InlineComputePool } from "../../src/infrastructure/compute/inline-compute-pool.js";
import { loadRedisConfig } from "../../src/infrastructure/connections/redis-config.js";
import { createRedisConnection } from "../../src/infrastructure/connections/redis-connection.js";
import type { RedisConnection } from "../../src/infrastructure/connections/redis-connection.js";
import type { Singleton } from "../../src/infrastructure/connections/singleton.js";
import { GroupMembership } from "../../src/domain/entities/group-membership.js";
import { Group } from "../../src/domain/entities/group.js";
import { User } from "../../src/domain/entities/user.js";
import { GroupRole, UserRole } from "../../src/domain/enums.js";
import { createPostgresRepositories } from "../../src/infrastructure/postgres/index.js";
import { createJwtTokenService } from "../../src/infrastructure/security/jose-token-service.js";
import { RedisTokenRevocationStore } from "../../src/infrastructure/security/redis-token-revocation-store.js";
import { createApp } from "../../src/presentation/app.js";
import { createTokenAuthenticator } from "../../src/presentation/authenticate.js";
import { attachRealtimeServer } from "../../src/presentation/realtime/realtime-server.js";
import type { RealtimeServer } from "../../src/presentation/realtime/realtime-server.js";
import { categoryResolver } from "../support/category-resolver.js";
import { testJwtConfig } from "../support/auth-support.js";
import { dormantProjection } from "../support/dormant-projection.js";
import { fastPasswordHasher } from "../support/hasher-support.js";
import { connect, connectExpectingRejection, realFrames } from "../support/realtime-client.js";
import type { TestSocket } from "../support/realtime-client.js";
import { createPostgresBackend, openTestDataSource } from "./postgres-test-support.js";

const REDIS_URL = process.env.TEST_REDIS_URL ?? "redis://localhost:6379";

function reachable(url: string): Promise<boolean> {
    const { hostname, port } = new URL(url);
    return new Promise((resolve) => {
        const socket = tcpConnect({ host: hostname, port: Number(port || 6379) });
        const finish = (ok: boolean): void => {
            socket.destroy();
            resolve(ok);
        };
        socket.setTimeout(1000, () => {
            finish(false);
        });
        socket.once("connect", () => {
            finish(true);
        });
        socket.once("error", () => {
            finish(false);
        });
    });
}

let dataSource: DataSource;
let skip: string | false = false;
let redis: Singleton<RedisConnection>;

before(async () => {
    if (!(await reachable(REDIS_URL))) {
        skip = `Redis is not reachable at TEST_REDIS_URL; start it with "npm run redis:up"`;
        console.warn(`[realtime.itest] ${skip}`);
        return;
    }
    const config = loadRedisConfig({ REDIS_URL });
    if (!config.enabled) throw new Error("TEST_REDIS_URL must not be empty");
    redis = createRedisConnection(config);
    dataSource = await openTestDataSource();
});

after(async () => {
    if (skip) return;
    await redis.close();
    await dataSource.destroy();
});

void test("con PostgreSQL y Redis reales: entrega tras el commit, miembro retirado y token revocado", async (t) => {
    if (skip) {
        t.skip(skip);
        return;
    }
    await createPostgresBackend(dataSource);
    const repos = createPostgresRepositories(dataSource);
    const tokenService = createJwtTokenService(testJwtConfig({ expiresInSeconds: 3600 }));
    const revocations = new RedisTokenRevocationStore(redis.get());
    const bus = new DomainEventBus();
    const hub = new RealtimeHub(repos.groupMembershipRepository);
    bus.subscribe(
        new RealtimeEventForwarder(
            hub,
            repos.accountRepository,
            new BudgetExceededDetector(repos.budgetRepository, repos.expenseRepository, categoryResolver(repos)),
        ),
    );
    const auth = {
        userRepository: repos.userRepository,
        passwordHasher: fastPasswordHasher(),
        tokenService,
        tokenRevocations: revocations,
    };
    const app = createApp({
        computePool: new InlineComputePool(),
        ...repos,
        ...dormantProjection(repos),
        requestLogging: false,
        eventBus: bus,
        realtime: hub,
        auth,
    });
    const server = app.listen(0, "127.0.0.1");
    await new Promise<void>((resolve) => server.once("listening", resolve));
    const address = server.address();
    assert.ok(address && typeof address === "object");
    const authenticate = createTokenAuthenticator({ tokenService, userRepository: repos.userRepository, revocations });
    const realtime: RealtimeServer = attachRealtimeServer(server, {
        config: {
            heartbeatIntervalMs: 30_000,
            maxConnectionsPerUser: 5,
            maxBufferedBytes: 1_048_576,
            allowedOrigins: [],
        },
        hub,
        authenticateToken: async (token) => {
            const { user, tokenId, expiresAt } = await authenticate(token);
            return { userId: user.id, tokenId, expiresAt };
        },
    });
    const baseURL = `http://127.0.0.1:${String(address.port)}`;
    const wsURL = `ws://127.0.0.1:${String(address.port)}/api/v1/ws`;
    const sockets: { socket: TestSocket }[] = [];
    try {
        const person = async (name: string) => {
            const user = User.create({
                id: randomUUID(),
                email: `${name}-${randomUUID().slice(0, 6)}@example.test`,
                passwordHash: "not-a-real-hash",
                name,
                role: UserRole.MEMBER,
            });
            await repos.userRepository.save(user);
            return { id: user.id, token: (await tokenService.sign(user.id)).accessToken };
        };
        const [ana, beto, carla] = [await person("ana"), await person("beto"), await person("carla")];
        const group = Group.create({ id: randomUUID(), name: "Casa", createdBy: ana.id });
        await repos.groupRepository.save(group);
        for (const [who, role] of [
            [ana, GroupRole.GROUP_ADMIN],
            [beto, GroupRole.MEMBER],
        ] as const) {
            await repos.groupMembershipRepository.save(
                new GroupMembership({ groupId: group.id, userId: who.id, role }),
            );
        }
        const [category] = (await repos.expenseCategoryRepository.list({ page: 1, limit: 1 })).items;
        const call = (who: { token: string }, method: string, path: string, body?: unknown) =>
            fetch(`${baseURL}/api/v1${path}`, {
                method,
                headers: { authorization: `Bearer ${who.token}`, "content-type": "application/json" },
                body: body === undefined ? undefined : JSON.stringify(body),
            });
        const listen = async (who: { id: string; token: string }) => {
            const socket = await connect(wsURL, { token: who.token });
            sockets.push({ socket });
            return socket;
        };
        const forAna = await listen(ana);
        const forBeto = await listen(beto);
        const forCarla = await listen(carla);
        const expense = () =>
            call(ana, "POST", "/gastos", {
                groupId: group.id,
                categoryId: category.id,
                description: "Super",
                amountInCents: 1000,
                split: [{ userId: ana.id, amountInCents: 1000 }],
            });

        assert.equal((await expense()).status, 201);
        // La entrega es posterior al commit y con PostgreSQL lee la pertenencia: se espera por evento, no por la respuesta HTTP.
        await forAna.waitFor((frames) => frames.length >= 3, "primer gasto de ana");
        await forBeto.waitFor((frames) => frames.length >= 3, "primer gasto de beto");
        assert.deepEqual(
            realFrames(forAna).map((frame) => frame.type),
            ["expense.created", "balance.changed"],
        );
        assert.deepEqual(
            realFrames(forBeto).map((frame) => frame.type),
            ["expense.created", "balance.changed"],
        );
        assert.deepEqual(realFrames(forCarla), []);

        const removed = await call(ana, "DELETE", `/grupohogares/${group.id}/miembros/${beto.id}`);
        assert.equal(removed.status, 204);
        assert.equal((await expense()).status, 201);
        await forAna.waitFor((frames) => frames.length >= 5, "segundo gasto de ana");
        assert.equal(realFrames(forBeto).length, 2);
        assert.equal(realFrames(forCarla).length, 0);

        const logout = await call(carla, "POST", "/auth/logout");
        assert.equal(logout.status, 204);
        assert.equal((await forCarla.waitClosed()).code, 4401);
        const rejected = await connectExpectingRejection(wsURL, { token: carla.token });
        assert.equal(rejected.status, 401);
    } finally {
        for (const { socket } of sockets) socket.ws.terminate();
        await realtime.close();
        await new Promise<void>((resolve) =>
            server.close(() => {
                resolve();
            }),
        );
    }
});
