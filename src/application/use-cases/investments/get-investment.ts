import type { Investment } from "../../../domain/entities/investment.js";
import { Permission } from "../../../domain/permissions.js";
import type { AuthenticatedContext } from "../../request-context.js";
import { authorizeInvestment } from "./investment-access.js";
import type { InvestmentAccessRepositories } from "./investment-access.js";

export class GetInvestment {
    constructor(private readonly access: InvestmentAccessRepositories) {}

    async execute(input: { context: AuthenticatedContext; investmentId: string }): Promise<Investment> {
        const { resource } = await authorizeInvestment(
            this.access,
            input.context,
            input.investmentId,
            Permission.RESOURCE_READ,
        );
        return resource.investment;
    }
}
