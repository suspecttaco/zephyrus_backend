import { log } from "../application/logging/logger.js";

export type SecurityEvent =
    | { event: "access_denied"; userId?: string; role?: string; method: string; route: string }
    | { event: "role_changed"; actorId: string; targetId: string; previousRole: string; newRole: string };

export function logSecurityEvent(event: SecurityEvent): void {
    const { event: name, ...fields } = event;
    log.info(name, fields);
}
