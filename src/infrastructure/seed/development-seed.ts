import { PASSWORD_HASHER_MAX_BYTES, type PasswordHasher } from "../../application/password-hasher.js";
import { DEMO_FIXTURE_USER_ID } from "../../application/request-context.js";
import type { UnitOfWork } from "../../application/unit-of-work.js";
import { User } from "../../domain/entities/user.js";
import { UserRole } from "../../domain/enums.js";
import type { IUserPreferencesRepository } from "../../domain/repositories/user-preferences-repository.js";
import type { IUserRepository } from "../../domain/repositories/user-repository.js";
import { Email } from "../../domain/value-objects/email.js";
import { ConfigError } from "../persistence-config.js";

export const DEMO_ADMIN_USER_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";

const MAZATLAN_USER_ID = DEMO_ADMIN_USER_ID;

export class SeedNotAllowedError extends Error {
    constructor() {
        super("seed and rollback are not allowed when NODE_ENV=production");
        this.name = "SeedNotAllowedError";
    }
}

const CANONICAL_USERS = [
    { id: DEMO_FIXTURE_USER_ID, email: "demo@zephyrus.test", name: "Demo User", role: UserRole.MEMBER },
    { id: DEMO_ADMIN_USER_ID, email: "admin@zephyrus.test", name: "Demo Admin", role: UserRole.HOUSEHOLD_ADMIN },
] as const;

export function assertSeedAllowed(env: NodeJS.ProcessEnv): void {
    if ((env.NODE_ENV ?? "").trim().toLowerCase() === "production") throw new SeedNotAllowedError();
}

export function loadSeedConfig(env: NodeJS.ProcessEnv): { password: string } {
    const password = env.SEED_DEMO_PASSWORD;
    if (password === undefined || password === "") {
        throw new ConfigError("SEED_DEMO_PASSWORD", "is required to seed the database");
    }
    if (Buffer.byteLength(password.normalize("NFKC"), "utf8") > PASSWORD_HASHER_MAX_BYTES) {
        throw new ConfigError("SEED_DEMO_PASSWORD", `must be at most ${String(PASSWORD_HASHER_MAX_BYTES)} bytes`);
    }
    return { password };
}

export async function seedDevelopmentData(target: {
    userRepository: IUserRepository;
    userPreferencesRepository: IUserPreferencesRepository;
    unitOfWork: UnitOfWork;
    passwordHasher: PasswordHasher;
    password: string;
}): Promise<{ users: { id: string; email: string; role: UserRole }[] }> {
    const { userRepository, userPreferencesRepository, unitOfWork, passwordHasher, password } = target;

    // Los hashes se calculan antes de abrir la unidad de trabajo para no retener una transacción durante el cómputo.
    const prepared: {
        canonical: (typeof CANONICAL_USERS)[number];
        createdAt: Date;
        passwordHash: string | null;
        emailVerifiedAt: Date;
        credentialsChangedAt: Date | null;
        google: User["google"];
    }[] = [];
    for (const canonical of CANONICAL_USERS) {
        const existing = await userRepository.findById(canonical.id);
        const reusable =
            existing !== null &&
            !!existing.passwordHash &&
            !passwordHasher.needsRehash(existing.passwordHash) &&
            (await passwordHasher.verify(password, existing.passwordHash));
        prepared.push({
            canonical,
            createdAt: existing?.createdAt ?? new Date(),
            passwordHash: reusable ? existing.passwordHash : await passwordHasher.hash(password),
            emailVerifiedAt: existing?.emailVerifiedAt ?? new Date(),
            credentialsChangedAt: existing?.credentialsChangedAt ?? null,
            google: existing?.google ?? null,
        });
    }

    return unitOfWork.run(async () => {
        const users: { id: string; email: string; role: UserRole }[] = [];
        for (const { canonical, passwordHash, ...stored } of prepared) {
            await userRepository.save(
                User.restore({
                    id: canonical.id,
                    email: Email.create(canonical.email),
                    passwordHash,
                    name: canonical.name,
                    role: canonical.role,
                    ...stored,
                }),
            );
            users.push({ id: canonical.id, email: canonical.email, role: canonical.role });
        }
        // Los demás usuarios quedan en la zona por defecto; uno en Mazatlán permite ver dos zonas en desarrollo.
        const stored = await userPreferencesRepository.findByUser(MAZATLAN_USER_ID);
        if (stored.explicit.timeZone === undefined) {
            await userPreferencesRepository.save(
                stored.apply({ timeZone: "America/Mazatlan" }, new Date()).preferences,
            );
        }
        return { users };
    });
}
