import type { ExpenseParticipation } from "../../../domain/entities/expense-participation.js";
import { Permission } from "../../../domain/permissions.js";
import type { AuthenticatedContext } from "../../request-context.js";
import { authorizeParticipation } from "./participation-access.js";
import type { ParticipationAccessRepositories } from "./participation-access.js";

export class GetParticipation {
    constructor(private readonly access: ParticipationAccessRepositories) {}

    async execute(input: { context: AuthenticatedContext; participationId: string }): Promise<ExpenseParticipation> {
        const { resource } = await authorizeParticipation(
            this.access,
            input.context,
            input.participationId,
            () => Permission.RESOURCE_READ,
        );
        return resource.participation;
    }
}
