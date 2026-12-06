import type { RequestHandler } from "express";
import { UserRole } from "../domain/enums.js";
import { ForbiddenError } from "../domain/errors.js";
import { rolesWith } from "../domain/permissions.js";
import type { Permission } from "../domain/permissions.js";
import { getAuthenticatedContext } from "./authenticate.js";

const guards = new WeakMap<object, readonly UserRole[]>();

function createGuard(allowed: readonly UserRole[]): RequestHandler {
    const known: readonly string[] = Object.values(UserRole);
    if (allowed.length === 0 || allowed.some((role) => !known.includes(role))) {
        throw new Error("an authorization guard needs at least one valid UserRole");
    }
    const roles: ReadonlySet<UserRole> = new Set(allowed);
    const guard: RequestHandler = (req, _res, next) => {
        try {
            // Sin contexto lanza UnauthenticatedError: una guardia montada sin authenticate falla cerrada con 401.
            const { role } = getAuthenticatedContext(req);
            if (!roles.has(role)) throw new ForbiddenError("forbidden", "insufficient_role");
            next();
        } catch (error) {
            next(error);
        }
    };
    guards.set(guard, [...roles]);
    return guard;
}

export function requireRole(...allowed: UserRole[]): RequestHandler {
    return createGuard(allowed);
}

export function requirePermission(permission: Permission): RequestHandler {
    return createGuard(rolesWith(permission));
}

// Los roles que la guardia deja pasar; la cobertura de rutas la usa para provocar un 403 real en cada ruta.
export function guardRoles(handler: unknown): readonly UserRole[] | undefined {
    return typeof handler === "function" ? guards.get(handler) : undefined;
}

export function isAuthorizationGuard(handler: unknown): boolean {
    return typeof handler === "function" && guards.has(handler);
}
