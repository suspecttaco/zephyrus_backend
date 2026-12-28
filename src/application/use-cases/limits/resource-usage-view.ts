import { LIMITED_RESOURCES } from "../../../domain/errors.js";
import type { LimitedResource } from "../../../domain/errors.js";
import type { ResourceLimits } from "../../resource-limits.js";

export interface ResourceUsage {
    resource: LimitedResource;
    used: number;
    limit: number;
}

export function toUsage(limits: ResourceLimits, used: Partial<Record<LimitedResource, number>>): ResourceUsage[] {
    return LIMITED_RESOURCES.flatMap((resource) => {
        const count = used[resource];
        return count === undefined ? [] : [{ resource, used: count, limit: limits[resource] }];
    });
}
