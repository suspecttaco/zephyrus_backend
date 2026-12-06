import type { Movement } from "../../domain/entities/movement.js";
import { AccountType } from "../../domain/enums.js";
import { BusinessConflictError } from "../../domain/errors.js";
import type { IAccountRepository } from "../../domain/repositories/account-repository.js";
import type {
    IMovementRepository,
    IncomingTransferSearchQuery,
} from "../../domain/repositories/movement-repository.js";
import type { Page } from "../../domain/repositories/pagination.js";
import { requireOwnedAccount } from "../require-owned-account.js";
import type { RequestContext } from "../request-context.js";

export class ListCardPayments {
    constructor(
        private readonly movementRepository: IMovementRepository,
        private readonly accountRepository: IAccountRepository,
    ) {}

    async execute(input: {
        accountId: string;
        context: RequestContext;
        query: IncomingTransferSearchQuery;
    }): Promise<Page<Movement>> {
        const card = await requireOwnedAccount(this.accountRepository, input.accountId, input.context.ownerUserId);
        if (card.type !== AccountType.CREDIT) {
            throw new BusinessConflictError("card payments only apply to credit accounts");
        }
        return this.movementRepository.searchIncomingTransfers(card.id, input.query);
    }
}
