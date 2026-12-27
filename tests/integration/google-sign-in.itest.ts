import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { DataSource } from "typeorm";
import { sealGoogleFlow } from "../../src/application/google-flow-state.js";
import type { GoogleIdentity } from "../../src/application/google-identity-provider.js";
import { GoogleReturnThrottle } from "../../src/application/google-return-throttle.js";
import { MemoryLoginAttemptStore } from "../../src/application/memory-login-attempt-store.js";
import { SignInWithGoogle } from "../../src/application/use-cases/google/sign-in-with-google.js";
import { User } from "../../src/domain/entities/user.js";
import { createPostgresRepositories } from "../../src/infrastructure/postgres/index.js";
import { migrations } from "../../src/infrastructure/postgres/migrations/index.js";
import { migrateToLatest, revertLastMigration } from "../../src/infrastructure/postgres/migrator.js";
import { createBcryptPasswordHasher } from "../../src/infrastructure/security/bcrypt-password-hasher.js";
import { APP_URL, FLOW_KEY } from "../support/google-support.js";
import { recordingRecorder } from "../support/security-audit.js";
import { connectTestDataSource, openTestDataSource } from "./postgres-test-support.js";
import { schemaSnapshot } from "./schema-snapshot.js";

const NAME = "GoogleSignIn1793788800000";

function signInWith(dataSource: DataSource, identity: GoogleIdentity) {
    const repos = createPostgresRepositories(dataSource);
    const now = () => new Date("2026-12-27T10:00:00.000Z");
    const flow = {
        state: "s",
        nonce: "n",
        codeVerifier: "v",
        intent: "login",
        exp: now().getTime() / 1000 + 600,
    } as const;
    const signIn = new SignInWithGoogle({
        provider: { authorizationUrl: () => "", exchange: () => Promise.resolve(identity) },
        stateKey: FLOW_KEY,
        publicUrl: APP_URL,
        users: repos.userRepository,
        unitOfWork: repos.unitOfWork,
        throttle: new GoogleReturnThrottle(new MemoryLoginAttemptStore()),
        verification: { request: () => Promise.resolve() },
        dispatcher: { dispatch: () => Promise.resolve() },
        audit: recordingRecorder(),
        now,
    });
    const input = {
        sealedFlow: sealGoogleFlow(FLOW_KEY, flow),
        state: "s",
        code: "c",
        error: undefined,
        ip: "10.0.0.1",
        ipAddress: "10.0.0.1",
    };
    return { repos, run: () => signIn.execute(input) };
}

const identity = (email: string): GoogleIdentity => ({
    subject: `sub-${email}`,
    email,
    emailVerified: true,
    name: "Ana",
    hostedDomain: null,
});

void test("N95 R15: en PostgreSQL dos retornos simultáneos crean una sola cuenta y vinculan una sola vez", async () => {
    const dataSource = await openTestDataSource();
    try {
        const fresh = signInWith(dataSource, identity("nueva@gmail.com"));
        const created = await Promise.all([fresh.run(), fresh.run(), fresh.run()]);
        assert.deepEqual(
            created.map((outcome) => outcome.kind),
            ["signed_in", "signed_in", "signed_in"],
        );
        assert.equal(created.filter((outcome) => outcome.kind === "signed_in" && outcome.created).length, 1);
        const [{ total }] = await dataSource.query<{ total: string }[]>(
            `SELECT count(*) AS total FROM users WHERE email = 'nueva@gmail.com'`,
        );
        assert.equal(total, "1");

        const link = signInWith(dataSource, identity("previa@gmail.com"));
        const owner = User.create({ id: randomUUID(), email: "previa@gmail.com", passwordHash: "h", name: "P" });
        await link.repos.userRepository.save(owner.verifyEmail(new Date()));
        const linked = await Promise.all([link.run(), link.run()]);
        for (const outcome of linked) assert.equal(outcome.kind === "signed_in" && outcome.user.id, owner.id);
        const stored = await link.repos.userRepository.findByGoogleSubject("sub-previa@gmail.com");
        assert.equal(stored?.passwordHash, "h");
    } finally {
        await dataSource.destroy();
    }
});

void test("N95 R28: la migración permite cuentas sin contraseña, exige el vínculo completo y su down es reversible", async () => {
    const position = migrations.findIndex((migration) => new migration().name === NAME);
    const previous = await connectTestDataSource({ dropSchema: true, migrations: migrations.slice(0, position) });
    await migrateToLatest(previous);
    const expected = await schemaSnapshot(previous);
    await previous.destroy();
    const current = await connectTestDataSource({ migrations: migrations.slice(0, position + 1) });
    const insert = (email: string, google: string) =>
        current.query(
            `INSERT INTO users (id, email, password_hash, name, role, created_at, google_subject, google_email, google_linked_at)
             VALUES (gen_random_uuid(), '${email}', NULL, 'G', 'MEMBER', now(), ${google})`,
        );
    try {
        assert.deepEqual(await migrateToLatest(current), [NAME]);
        await insert("solo@example.test", "'sub-1', 'solo@example.test', now()");
        await assert.rejects(insert("a@example.test", "'sub-2', NULL, NULL"), /ck_users_google/);
        await assert.rejects(insert("b@example.test", "'sub-1', 'b@example.test', now()"), /uq_users_google_subject/);
        await current.query(
            `INSERT INTO audit_logs (id, accion, entidad, ocurrido_en, resultado)
             VALUES (gen_random_uuid(), 'auth.google_linked', 'auth', now(), 'success'),
                    (gen_random_uuid(), 'auth.google_unlinked', 'auth', now(), 'success'),
                    (gen_random_uuid(), 'auth.google_rejected', 'auth', now(), 'failure'),
                    (gen_random_uuid(), 'auth.email_verified', 'auth', now(), 'success')`,
        );

        assert.equal(await revertLastMigration(current), NAME);
        assert.deepEqual(await schemaSnapshot(current), expected);
        const [{ password_hash: hash }] = await current.query<{ password_hash: string }[]>(
            `SELECT password_hash FROM users WHERE email = 'solo@example.test'`,
        );
        assert.equal(await createBcryptPasswordHasher({ cost: 4 }).verify("!", hash), false);
        const actions = await current.query<{ accion: string }[]>(`SELECT accion FROM audit_logs`);
        assert.deepEqual(actions, [{ accion: "auth.email_verified" }]);
        await assert.rejects(current.query(`DELETE FROM audit_logs`));
        assert.deepEqual(await migrateToLatest(current), [NAME]);
    } finally {
        await current.destroy();
    }
});
