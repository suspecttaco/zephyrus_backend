import type { Feedback } from "../../domain/entities/feedback.js";
import type { FeedbackSearchQuery, IFeedbackRepository } from "../../domain/repositories/feedback-repository.js";
import type { Page } from "../../domain/repositories/pagination.js";
import { applyOrder, pageWithTotal } from "./pagination.js";
import { PostgresRepository } from "./postgres-repository.js";
import { toFeedback, toFeedbackRow } from "./row-mappers.js";
import { feedbackSchema } from "./schemas/index.js";
import { isUuid } from "./uuid.js";

export class PostgresFeedbackRepository extends PostgresRepository implements IFeedbackRepository {
    create(feedback: Feedback): Promise<void> {
        return this.guard(async () => {
            await this.manager.getRepository(feedbackSchema).insert(toFeedbackRow(feedback));
        });
    }

    findById(id: string): Promise<Feedback | null> {
        if (!isUuid(id)) return Promise.resolve(null);
        return this.guard(async () => {
            const row = await this.manager.getRepository(feedbackSchema).findOne({ where: { id: id.toLowerCase() } });
            return row ? toFeedback(row) : null;
        });
    }

    save(feedback: Feedback): Promise<void> {
        return this.guard(async () => {
            const row = toFeedbackRow(feedback);
            await this.manager
                .getRepository(feedbackSchema)
                .update({ id: row.id }, { estado: row.estado, estado_cambiado_at: row.estado_cambiado_at });
        });
    }

    search(query: FeedbackSearchQuery): Promise<Page<Feedback>> {
        return this.guard(async () => {
            const builder = this.manager.getRepository(feedbackSchema).createQueryBuilder("c");
            if (query.status !== undefined) builder.andWhere("c.estado = :status", { status: query.status });
            if (query.type !== undefined) builder.andWhere("c.tipo = :type", { type: query.type });
            applyOrder(builder, "c.created_at", "c.id", query.order ?? "desc");
            return pageWithTotal(builder, query, toFeedback);
        });
    }

    deleteByUser(userId: string): Promise<void> {
        if (!isUuid(userId)) return Promise.resolve();
        return this.guard(async () => {
            await this.manager.getRepository(feedbackSchema).delete({ usuario_id: userId.toLowerCase() });
        });
    }
}
