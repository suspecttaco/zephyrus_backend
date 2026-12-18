import { Permission, assertPermission } from "../../../domain/permissions.js";
import { SUPPORTED_TIME_ZONES } from "../../../domain/time-zone-catalog.js";
import type { SupportedTimeZone } from "../../../domain/time-zone-catalog.js";
import type { AuthenticatedContext } from "../../request-context.js";

export class ListTimeZones {
    execute(input: { context: AuthenticatedContext }): SupportedTimeZone[] {
        assertPermission(input.context.role, Permission.PROFILE_READ);
        return SUPPORTED_TIME_ZONES.map((zone) => ({ ...zone }));
    }
}
