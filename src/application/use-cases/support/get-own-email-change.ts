import type { SupportStatus } from "../../../domain/entities/support-request.js";
import type { ISupportRequestRepository } from "../../../domain/repositories/support-request-repository.js";
import { maskEmail } from "../../../domain/value-objects/email.js";

export interface OwnEmailChange {
    newEmailMasked: string;
    status: SupportStatus;
    appliesAt: Date | null;
    createdAt: Date;
}

export class GetOwnEmailChange {
    constructor(private readonly requests: ISupportRequestRepository) {}

    async execute(input: { userId: string }): Promise<OwnEmailChange | null> {
        const request = await this.requests.findOpenByUser(input.userId);
        if (!request?.newEmail) return null;
        const { status, appliesAt, createdAt } = request;
        return { newEmailMasked: maskEmail(request.newEmail), status, appliesAt, createdAt };
    }
}
