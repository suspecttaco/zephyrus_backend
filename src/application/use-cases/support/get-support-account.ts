import type { User } from "../../../domain/entities/user.js";
import { UserRole } from "../../../domain/enums.js";
import { NotFoundError } from "../../../domain/errors.js";
import { Permission, assertPermission } from "../../../domain/permissions.js";
import type { ISupportRequestRepository } from "../../../domain/repositories/support-request-repository.js";
import type { IUserRepository } from "../../../domain/repositories/user-repository.js";
import type { AuthenticatedContext } from "../../request-context.js";
import { supportRequestViews } from "./support-request-view.js";
import type { SupportRequestView } from "./support-request-view.js";

export interface SupportAccountView {
    user: User;
    mailEnabled: boolean;
    blockedReason: "self" | "system_admin" | null;
    openRequest: SupportRequestView | null;
}

export class GetSupportAccount {
    constructor(
        private readonly requests: ISupportRequestRepository,
        private readonly users: IUserRepository,
        private readonly mailEnabled: boolean,
    ) {}

    async execute(input: { context: AuthenticatedContext; userId: string }): Promise<SupportAccountView> {
        assertPermission(input.context.role, Permission.SUPPORT_MANAGE);
        const user = await this.users.findById(input.userId);
        if (!user || user.isDeleted()) throw new NotFoundError("user not found");
        const open = await this.requests.findOpenByUser(user.id);
        const views = await supportRequestViews(this.users, open ? [open] : []);
        const self = user.id === input.context.ownerUserId;
        return {
            user,
            mailEnabled: this.mailEnabled,
            blockedReason: self ? "self" : user.role === UserRole.SYSTEM_ADMIN ? "system_admin" : null,
            openRequest: views.at(0) ?? null,
        };
    }
}
