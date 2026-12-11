import { DomainEventType } from "../../../domain/domain-event-types.js";
import type { PreferencePatch, UserPreferences } from "../../../domain/entities/user-preferences.js";
import { NotFoundError } from "../../../domain/errors.js";
import type { IUserPreferencesRepository } from "../../../domain/repositories/user-preferences-repository.js";
import { noopDomainEventRecorder } from "../../domain-event-recorder.js";
import type { DomainEventRecorder } from "../../domain-event-recorder.js";
import { userPreferencesSnapshot } from "../../event-snapshots.js";
import type { AuthenticatedContext } from "../../request-context.js";
import type { UnitOfWork } from "../../unit-of-work.js";
import { assertOwnPreferences } from "./own-preferences-guard.js";

export class UpdateUserPreferences {
    constructor(
        private readonly preferences: IUserPreferencesRepository,
        private readonly unitOfWork: UnitOfWork,
        private readonly domainEvents: DomainEventRecorder = noopDomainEventRecorder,
        private readonly now: () => Date = () => new Date(),
    ) {}

    async execute(input: {
        context: AuthenticatedContext;
        userId: string;
        changes: PreferencePatch;
    }): Promise<UserPreferences> {
        const id = assertOwnPreferences(input.context, input.userId);

        return await this.unitOfWork.run(async () => {
            const current = await this.preferences.lockForUpdate(id);
            if (!current) throw new NotFoundError("user preferences not found");

            const { preferences: next, changed } = current.apply(input.changes, this.now());
            if (changed.length === 0) return current;

            await this.preferences.save(next);
            await this.domainEvents.record({
                type: DomainEventType.USER_PREFERENCES_UPDATED,
                aggregateId: id,
                groupId: null,
                context: input.context,
                payload: { changed },
                before: userPreferencesSnapshot(current),
                after: userPreferencesSnapshot(next),
            });
            return next;
        });
    }
}
