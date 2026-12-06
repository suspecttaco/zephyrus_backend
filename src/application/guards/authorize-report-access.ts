import { Permission } from "../../domain/permissions.js";
import type { AuthenticatedContext } from "../request-context.js";
import { authorizeInGroup } from "./authorize-in-group.js";
import type { GroupAccess, GroupAccessRepositories } from "./authorize-in-group.js";

export function authorizeReportAccess(
    repositories: GroupAccessRepositories,
    context: AuthenticatedContext,
    groupId: string,
): Promise<GroupAccess> {
    return authorizeInGroup({ ...repositories, context, groupId, permission: Permission.RESOURCE_READ });
}
