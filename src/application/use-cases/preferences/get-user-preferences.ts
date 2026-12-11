import type { UserPreferences } from "../../../domain/entities/user-preferences.js";
import type { IUserPreferencesRepository } from "../../../domain/repositories/user-preferences-repository.js";
import type { AuthenticatedContext } from "../../request-context.js";
import { assertOwnPreferences } from "./own-preferences-guard.js";

export class GetUserPreferences {
    constructor(private readonly preferences: IUserPreferencesRepository) {}

    async execute(input: { context: AuthenticatedContext; userId: string }): Promise<UserPreferences> {
        const id = assertOwnPreferences(input.context, input.userId);
        return await this.preferences.findByUser(id);
    }
}
