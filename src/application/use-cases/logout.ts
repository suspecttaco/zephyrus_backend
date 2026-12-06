import type { TokenRevocationStore } from "../token-revocation-store.js";

export interface LogoutInput {
    tokenId: string;
    expiresAt: Date;
}

export class Logout {
    constructor(
        private readonly revocations: Pick<TokenRevocationStore, "revoke">,
        private readonly graceMs: number,
        private readonly now: () => Date = () => new Date(),
    ) {}

    async execute({ tokenId, expiresAt }: LogoutInput): Promise<void> {
        const ttlMs = expiresAt.getTime() - this.now().getTime() + this.graceMs;
        if (ttlMs <= 0) return;
        await this.revocations.revoke(tokenId, ttlMs);
    }
}
