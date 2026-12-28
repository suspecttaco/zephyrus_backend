import { NotFoundError, TooManyAttemptsError, AccountRejectedError } from "../../../domain/errors.js";
import { Permission, assertPermission } from "../../../domain/permissions.js";
import type { IUserRepository } from "../../../domain/repositories/user-repository.js";
import type { AuthenticatedContext } from "../../request-context.js";
import { assertSupportable } from "../../support-requests.js";

export interface SupportActionInput {
    context: AuthenticatedContext;
    userId: string;
    reason: string;
}

export async function supportTarget(
    users: Pick<IUserRepository, "findById">,
    context: AuthenticatedContext,
    userId: string,
    mailEnabled: boolean,
) {
    assertPermission(context.role, Permission.SUPPORT_MANAGE);
    const actor = await users.findById(context.ownerUserId);
    if (!actor) throw new NotFoundError("user not found");
    const user = await users.findById(userId);
    assertSupportable(actor.id, user);
    if (!mailEnabled) throw new AccountRejectedError("mail_disabled");
    return { actor, user };
}

// `created` va en orden ascendente: la ventana se libera cuando caduca la solicitud que ocupa el último hueco.
export function assertWindow(created: readonly Date[], max: number, windowMs: number, now: Date): void {
    if (created.length < max) return;
    const oldest = created[created.length - max];
    const waitMs = oldest.getTime() + windowMs - now.getTime();
    if (waitMs > 0) throw new TooManyAttemptsError(Math.ceil(waitMs / 1000));
}
