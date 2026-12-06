import type { SettlementTransition } from "../../../domain/entities/settlement-transition.js";
import { Permission } from "../../../domain/permissions.js";
import type { ISettlementHistoryRepository } from "../../../domain/repositories/settlement-history-repository.js";
import type { AuthenticatedContext } from "../../request-context.js";
import { authorizeSettlement } from "./settlement-access.js";
import type { SettlementAccessRepositories } from "./settlement-access.js";

export class GetSettlementHistory {
    constructor(
        private readonly access: SettlementAccessRepositories,
        private readonly history: ISettlementHistoryRepository,
    ) {}

    async execute(input: { context: AuthenticatedContext; settlementId: string }): Promise<SettlementTransition[]> {
        const { resource } = await authorizeSettlement(
            this.access,
            input.context,
            input.settlementId,
            () => Permission.RESOURCE_READ,
        );
        return this.history.findBySettlement(resource.id);
    }
}
