import type { SupportRequest } from "../../../domain/entities/support-request.js";
import type { IUserRepository } from "../../../domain/repositories/user-repository.js";

export interface SupportRequestView {
    request: SupportRequest;
    user: { id: string; name: string; email: string };
    requestedBy: { id: string; name: string };
}

export async function supportRequestViews(
    users: Pick<IUserRepository, "findByIds">,
    requests: readonly SupportRequest[],
): Promise<SupportRequestView[]> {
    const found = await users.findByIds(requests.flatMap((request) => [request.userId, request.requestedBy]));
    const byId = new Map(found.map((user) => [user.id, user]));
    return requests.map((request) => {
        const user = byId.get(request.userId);
        return {
            request,
            user: { id: request.userId, name: user?.name ?? "", email: user?.email.toString() ?? "" },
            requestedBy: { id: request.requestedBy, name: byId.get(request.requestedBy)?.name ?? "" },
        };
    });
}
