import type { User } from "../../src/domain/entities/user.js";
import { DEMO_FIXTURE_USER_ID } from "../../src/application/request-context.js";
import { UserRole } from "../../src/domain/enums.js";
import { makeUser } from "./auth-support.js";
import { startRbacApp } from "./rbac-support.js";
import type { AppOverrides, RbacApp } from "./rbac-support.js";

export interface Session {
    user: User;
    token: string;
}

export interface CallOptions {
    method?: string;
    body?: unknown;
    rawBody?: string;
    token?: string | null;
}

export interface AuthedApp extends RbacApp, Session {
    // Rutas relativas a /api/v1; sin token explícito usa el del usuario principal.
    api: (path: string, options?: CallOptions) => Promise<Response>;
    session: (role?: UserRole) => Promise<Session>;
}

// El usuario principal conserva el id que usaban las fixtures de cuentas, así las cuentas sembradas le pertenecen.
export async function startAuthedApp(overrides: AppOverrides = {}): Promise<AuthedApp> {
    const base = await startRbacApp(overrides);
    const user = makeUser({ id: DEMO_FIXTURE_USER_ID, role: UserRole.MEMBER });
    await base.repos.userRepository.save(user);
    const token = await base.tokenOf(user);
    return {
        ...base,
        user,
        token,
        api: (path, options = {}) =>
            base.send(options.method ?? "GET", `/api/v1${path}`, {
                token: options.token === null ? undefined : (options.token ?? token),
                body: options.body,
                rawBody: options.rawBody,
            }),
        session: async (role = UserRole.MEMBER) => {
            const other = await base.addUser(role);
            return { user: other, token: await base.tokenOf(other) };
        },
    };
}

export async function withAuthedApp(
    run: (app: AuthedApp) => Promise<void>,
    overrides: AppOverrides = {},
): Promise<void> {
    const app = await startAuthedApp(overrides);
    try {
        await run(app);
    } finally {
        await app.close();
    }
}
