import type { SettlementPayment } from "../../../domain/entities/settlement-payment.js";
import { Permission } from "../../../domain/permissions.js";
import type { AuthenticatedContext } from "../../request-context.js";
import { authorizeSettlement } from "./settlement-access.js";
import type { SettlementAccessRepositories } from "./settlement-access.js";

export class GetSettlement {
    constructor(private readonly access: SettlementAccessRepositories) {}

    async execute(input: { context: AuthenticatedContext; settlementId: string }): Promise<SettlementPayment> {
        const { resource } = await authorizeSettlement(
            this.access,
            input.context,
            input.settlementId,
            () => Permission.RESOURCE_READ,
        );
        return resource;
    }
}
