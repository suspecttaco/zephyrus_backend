import { randomUUID } from "node:crypto";
import assert from "node:assert/strict";
import { ACCOUNT_EMAIL_JOB, QueueAccountEmailDispatcher } from "../../src/application/account-email.js";
import type { Mailer } from "../../src/application/mailer.js";
import { MemoryLoginAttemptStore } from "../../src/application/memory-login-attempt-store.js";
import { deriveAccountCodeKey } from "../../src/domain/account-code.js";
import type { AccountSupportProcessor } from "../../src/application/account-support-processor.js";
import { createAccountEmailHandler } from "../../src/application/use-cases/account-recovery/send-account-email.js";
import { User } from "../../src/domain/entities/user.js";
import type { UserRole } from "../../src/domain/enums.js";
import type { AppDependencies } from "../../src/presentation/app.js";
import { hashRefreshToken } from "../../src/domain/refresh-token.js";
import { createAccountEmailRuntime } from "../../src/infrastructure/mail/account-email-runtime.js";
import { MemoryMailer } from "../../src/infrastructure/mail/local-mailers.js";
import { loadMailConfig } from "../../src/infrastructure/mail/mail-config.js";
import { InMemoryJobQueue, InMemoryJobWorker } from "../../src/infrastructure/queue/memory-job-queue.js";
import { createMemoryRepositories } from "../helpers.js";
import { startAuthTestApp } from "./auth-app-support.js";
import type { AuthTestApp } from "./auth-app-support.js";
import { fakeClock } from "./auth-support.js";

export const RIG_PASSWORD = "Clave-segura-1";
export const PUBLIC_URL = "https://app.zephyrus.test";

export interface AccountRigOptions {
    mailer?: Mailer;
    dailyCap?: number;
    realtime?: { disconnectToken(tokenId: string): void; disconnectUser(userId: string): void };
    env?: Record<string, string>;
    // Con clave se exige el código para cambiar contraseña y correo, como con cualquier driver distinto de none.
    changeCode?: boolean;
    overrides?: Partial<AppDependencies>;
    repos?: ReturnType<typeof createMemoryRepositories>;
}

export const CODE_KEY = deriveAccountCodeKey(new TextEncoder().encode("account-code-test-secret-0123456789"));

export async function startAccountRig(options: AccountRigOptions = {}) {
    const repos = options.repos ?? createMemoryRepositories();
    const clock = fakeClock();
    const mailer = new MemoryMailer();
    const config = loadMailConfig(options.env ?? {});
    const runtime = createAccountEmailRuntime({
        config: { ...config, publicUrl: PUBLIC_URL, dailyCap: options.dailyCap ?? config.dailyCap },
        attempts: new MemoryLoginAttemptStore(() => clock.now().getTime()),
        users: repos.userRepository,
        accountTokens: repos.accountTokenRepository,
        mailer: options.mailer ?? mailer,
        codeKey: options.changeCode ? CODE_KEY : undefined,
    });
    const handler = { ...runtime.handler, now: clock.now };
    const queue = new InMemoryJobQueue({ policy: { maxAttempts: 1, baseMs: 1, maxMs: 2 }, maxPayloadBytes: 4096 });
    const worker = new InMemoryJobWorker(queue, { concurrency: 1, shutdownTimeoutMs: 100 });
    worker.register(ACCOUNT_EMAIL_JOB, createAccountEmailHandler(handler));
    await worker.start();
    const dispatcher = new QueueAccountEmailDispatcher(queue, 500);
    let processor: AccountSupportProcessor | undefined;
    const app: AuthTestApp = await startAuthTestApp({
        repos,
        clock,
        overrides: {
            accountEmail: {
                dispatcher,
                throttle: runtime.throttle,
                changeCodeKey: options.changeCode ? CODE_KEY : undefined,
            },
            now: clock.now,
            accountSupport: {
                mail: runtime.support,
                bind: (bound) => {
                    processor = bound;
                },
            },
            ...(options.realtime ? { realtime: options.realtime } : {}),
            ...options.overrides,
        },
    });
    const flush = () => worker.drain();

    const call = async (method: string, path: string, body?: unknown, token?: string) => {
        const response = await fetch(`${app.baseURL}/api/v1${path}`, {
            method,
            headers: {
                ...(body === undefined ? {} : { "content-type": "application/json" }),
                ...(token === undefined ? {} : { authorization: `Bearer ${token}` }),
            },
            body: body === undefined ? undefined : JSON.stringify(body),
        });
        const text = await response.text();
        return {
            status: response.status,
            headers: response.headers,
            body: (text ? JSON.parse(text) : {}) as Record<string, unknown>,
        };
    };

    const tokenOf = (text: string): string => {
        const match = /#token=([A-Za-z0-9_-]{43})/.exec(text);
        assert.ok(match, "el correo debe llevar un token");
        return match[1];
    };

    return {
        app,
        repos,
        clock,
        mailer,
        queue,
        dispatcher,
        handler,
        flush,
        processor: (): AccountSupportProcessor => {
            assert.ok(processor, "la app debe entregar el procesador de soporte");
            return processor;
        },
        call,
        tokenOf,
        lastCode: (): string => {
            const match = /Código: (\d{6})/.exec(mailer.sent[mailer.sent.length - 1].text);
            assert.ok(match, "el correo debe llevar un código");
            return match[1];
        },
        lastToken: () => tokenOf(mailer.sent[mailer.sent.length - 1].text),
        storedToken: (token: string) => repos.accountTokenRepository.findByHash(hashRefreshToken(token)),
        addUser: async (options: { verified?: boolean; role?: UserRole; email?: string } = {}) => {
            let user = User.create({
                id: randomUUID(),
                email: options.email ?? `u-${randomUUID().slice(0, 8)}@example.test`,
                passwordHash: await app.hasher.hash(RIG_PASSWORD),
                name: "Persona",
                role: options.role,
            });
            if (options.verified) user = user.verifyEmail(clock.now());
            await repos.userRepository.save(user);
            return user;
        },
        register: async (email: string) => {
            const reply = await call("POST", "/auth/register", { email, password: RIG_PASSWORD, name: "Ana" });
            assert.equal(reply.status, 201);
            await flush();
            return {
                access: String(reply.body.accessToken),
                refresh: String(reply.body.refreshToken),
                user: reply.body.user as { id: string; emailVerified: boolean },
            };
        },
        login: (email: string, password: string = RIG_PASSWORD) => call("POST", "/auth/login", { email, password }),
        close: async () => {
            await processor?.drain();
            await app.close();
            await worker.stop();
            await queue.close();
        },
    };
}

export type AccountRig = Awaited<ReturnType<typeof startAccountRig>>;
