import type { Movement } from "../../domain/entities/movement.js";
import { NotFoundError } from "../../domain/errors.js";
import type { IAccountRepository } from "../../domain/repositories/account-repository.js";
import type { IMovementRepository, MovementsByAccountsQuery } from "../../domain/repositories/movement-repository.js";
import type { Page } from "../../domain/repositories/pagination.js";
import { withTotals, type MovementTotalsView } from "../movement-totals.js";
import type { RequestContext } from "../request-context.js";

export interface AllMovementsResult {
    page: Page<Movement>;
    accountNames: ReadonlyMap<string, string>;
    totals?: MovementTotalsView;
}

export class ListAllMovements {
    constructor(
        private readonly movementRepository: IMovementRepository,
        private readonly accountRepository: Pick<IAccountRepository, "findByUser">,
    ) {}

    async execute(input: {
        context: RequestContext;
        accountIds?: readonly string[];
        query: MovementsByAccountsQuery;
        includeTotals?: boolean;
    }): Promise<AllMovementsResult> {
        const owned = await this.accountRepository.findByUser(input.context.ownerUserId);
        const accountNames = new Map(owned.map((account) => [account.id, account.name]));
        // Un solo 404 para ajeno, inexistente y mal formado: nunca se distingue ni se devuelven datos parciales.
        for (const id of input.accountIds ?? []) {
            if (!accountNames.has(id)) throw new NotFoundError("account not found");
        }
        const scope = input.accountIds ?? [...accountNames.keys()];
        const page = await this.movementRepository.searchByAccounts(scope, input.query);
        if (input.includeTotals !== true) return { page, accountNames };
        return { ...(await withTotals(this.movementRepository, scope, input.query, page)), accountNames };
    }
}
