import { compareLines } from "../../../domain/my-share.js";
import type { MyShareDirection, MyShareLine, MyShareOrigin, MyShareSourceType } from "../../../domain/my-share.js";
import type { Page, PageQuery } from "../../../domain/repositories/pagination.js";
import type { AuthenticatedContext } from "../../request-context.js";
import { authorizeMember, loadMyShare } from "./my-share-loader.js";
import type { MyShareDependencies } from "./my-share-loader.js";

export interface MyShareDetailFilters {
    origin?: MyShareOrigin;
    type?: MyShareSourceType;
    counterpartyId?: string;
    direction?: MyShareDirection;
    from?: Date;
    to?: Date;
}

export interface MyShareDetailInput {
    context: AuthenticatedContext;
    groupId: string;
    filters: MyShareDetailFilters;
    query: PageQuery;
}

function matches(line: MyShareLine, filters: MyShareDetailFilters): boolean {
    if (filters.origin !== undefined && line.origin !== filters.origin) return false;
    if (filters.type !== undefined && line.type !== filters.type) return false;
    if (filters.counterpartyId !== undefined && line.counterpartyUserId !== filters.counterpartyId.toLowerCase()) {
        return false;
    }
    if (filters.direction !== undefined && line.direction !== filters.direction) return false;
    if (filters.from !== undefined && line.date < filters.from) return false;
    if (filters.to !== undefined && line.date > filters.to) return false;
    return true;
}

export class GetMyShareDetail {
    constructor(private readonly deps: MyShareDependencies) {}

    async execute(input: MyShareDetailInput): Promise<Page<MyShareLine>> {
        const { groupId, userId } = await authorizeMember(this.deps, input.context, input.groupId);
        const { lines } = await loadMyShare(this.deps, groupId, userId);
        const filtered = lines.filter((line) => matches(line, input.filters)).sort(compareLines);
        const { page, limit } = input.query;
        return { items: filtered.slice((page - 1) * limit, page * limit), total: filtered.length };
    }
}
