import type { Page } from "../../../domain/repositories/pagination.js";
import { Permission, assertPermission } from "../../../domain/permissions.js";
import type {
    ISupportRequestRepository,
    SupportRequestQuery,
} from "../../../domain/repositories/support-request-repository.js";
import type { IUserRepository } from "../../../domain/repositories/user-repository.js";
import type { AuthenticatedContext } from "../../request-context.js";
import { supportRequestViews } from "./support-request-view.js";
import type { SupportRequestView } from "./support-request-view.js";

export class ListSupportRequests {
    constructor(
        private readonly requests: ISupportRequestRepository,
        private readonly users: IUserRepository,
    ) {}

    async execute(input: {
        context: AuthenticatedContext;
        query: SupportRequestQuery;
    }): Promise<Page<SupportRequestView>> {
        assertPermission(input.context.role, Permission.SUPPORT_MANAGE);
        const page = await this.requests.search(input.query);
        return { items: await supportRequestViews(this.users, page.items), total: page.total };
    }
}
