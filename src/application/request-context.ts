import type { UserRole } from "../domain/enums.js";

export interface RequestContext {
    ownerUserId: string;
    // Dirección del socket (sin trust proxy).
    ipAddress?: string | null;
}

export interface AuthenticatedContext extends RequestContext {
    role: UserRole;
}

export const DEMO_FIXTURE_USER_ID = "11111111-1111-4111-8111-111111111111";
