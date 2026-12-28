import { LessThanOrEqual, MoreThan } from "typeorm";
import type { SupportKind, SupportRequest } from "../../domain/entities/support-request.js";
import { SupportStatus } from "../../domain/entities/support-request.js";
import type { Page } from "../../domain/repositories/pagination.js";
import type {
    ISupportRequestRepository,
    SupportRequestOwner,
    SupportRequestQuery,
} from "../../domain/repositories/support-request-repository.js";
import { applyOrder, pageWithTotal } from "./pagination.js";
import { PostgresRepository } from "./postgres-repository.js";
import { toSupportRequest, toSupportRequestRow } from "./row-mappers.js";
import { supportRequestSchema } from "./schemas/index.js";
import { isUuid } from "./uuid.js";

export class PostgresSupportRequestRepository extends PostgresRepository implements ISupportRequestRepository {
    insert(request: SupportRequest): Promise<void> {
        return this.guard(async () => {
            await this.manager.getRepository(supportRequestSchema).insert(toSupportRequestRow(request));
        });
    }

    save(request: SupportRequest): Promise<void> {
        return this.guard(async () => {
            const { id, ...changes } = toSupportRequestRow(request);
            await this.manager.getRepository(supportRequestSchema).update({ id }, changes);
        });
    }

    findById(id: string): Promise<SupportRequest | null> {
        if (!isUuid(id)) return Promise.resolve(null);
        return this.guard(async () => {
            const row = await this.manager
                .getRepository(supportRequestSchema)
                .findOne({ where: { id: id.toLowerCase() } });
            return row ? toSupportRequest(row) : null;
        });
    }

    findOpenByUser(userId: string): Promise<SupportRequest | null> {
        if (!isUuid(userId)) return Promise.resolve(null);
        return this.guard(async () => {
            const repository = this.manager.getRepository(supportRequestSchema);
            const row = await repository.findOne({
                where: [
                    { user_id: userId.toLowerCase(), status: SupportStatus.AWAITING_CONFIRMATION },
                    { user_id: userId.toLowerCase(), status: SupportStatus.SCHEDULED },
                ],
            });
            return row ? toSupportRequest(row) : null;
        });
    }

    listDue(now: Date, limit: number): Promise<SupportRequest[]> {
        return this.guard(async () => {
            const rows = await this.manager.getRepository(supportRequestSchema).find({
                where: { next_attempt_at: LessThanOrEqual(now) },
                order: { next_attempt_at: "ASC", created_at: "ASC", id: "ASC" },
                take: limit,
            });
            return rows.map(toSupportRequest);
        });
    }

    search(query: SupportRequestQuery): Promise<Page<SupportRequest>> {
        if (query.userId !== undefined && !isUuid(query.userId)) return Promise.resolve({ items: [], total: 0 });
        return this.guard(async () => {
            const builder = this.manager.getRepository(supportRequestSchema).createQueryBuilder("s");
            if (query.userId !== undefined) builder.andWhere("s.user_id = :userId", { userId: query.userId });
            if (query.status !== undefined) builder.andWhere("s.status = :status", { status: query.status });
            applyOrder(builder, "s.created_at", "s.id", "desc");
            return pageWithTotal(builder, query, toSupportRequest);
        });
    }

    createdSince(owner: SupportRequestOwner, kind: SupportKind, since: Date): Promise<Date[]> {
        return this.guard(async () => {
            const rows = await this.manager.getRepository(supportRequestSchema).find({
                select: { created_at: true },
                where: {
                    ...("userId" in owner ? { user_id: owner.userId } : { requested_by: owner.requestedBy }),
                    kind,
                    created_at: MoreThan(since),
                },
                order: { created_at: "ASC" },
            });
            return rows.map((row) => row.created_at);
        });
    }

    deleteByUser(userId: string): Promise<void> {
        if (!isUuid(userId)) return Promise.resolve();
        return this.guard(async () => {
            await this.manager.getRepository(supportRequestSchema).delete({ user_id: userId.toLowerCase() });
        });
    }
}
