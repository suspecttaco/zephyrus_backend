import type { Movement } from "../../domain/entities/movement.js";
import { NotFoundError } from "../../domain/errors.js";
import type { IAccountRepository } from "../../domain/repositories/account-repository.js";
import type { IMovementRepository, MovementSearchQuery } from "../../domain/repositories/movement-repository.js";
import { withTotals, type MovementListResult } from "../movement-totals.js";
import type { RequestContext } from "../request-context.js";

export class ListAccountMovements {
    constructor(
        private readonly movementRepository: IMovementRepository,
        private readonly accountRepository: IAccountRepository,
    ) {}

    async execute(input: {
        accountId: string;
        context: RequestContext;
        query: MovementSearchQuery;
        includeTotals?: boolean;
    }): Promise<MovementListResult> {
        const account = await this.accountRepository.findById(input.accountId);
        if (account?.userId !== input.context.ownerUserId) {
            throw new NotFoundError("account not found");
        }
        const page = await this.movementRepository.search(account.id, input.query);
        if (input.includeTotals !== true) return { page };
        return withTotals(this.movementRepository, [account.id], input.query, page);
    }
}

export class GetMovement {
    constructor(
        private readonly movementRepository: IMovementRepository,
        private readonly accountRepository: IAccountRepository,
    ) {}

    async execute(input: { accountId: string; movementId: string; context: RequestContext }): Promise<Movement> {
        const account = await this.accountRepository.findById(input.accountId);
        if (account?.userId !== input.context.ownerUserId) {
            throw new NotFoundError("account not found");
        }

        const movement = await this.movementRepository.findById(input.movementId);
        if (!movement) {
            throw new NotFoundError("movement not found");
        }

        const belongsToAccount =
            movement.accountId === input.accountId || movement.destinationAccountId === input.accountId;
        if (!belongsToAccount) {
            throw new NotFoundError("movement not found in this account");
        }

        return movement;
    }
}
