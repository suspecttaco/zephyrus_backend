import type { Feedback } from "../entities/feedback.js";
import type { FeedbackStatus, FeedbackType } from "../enums.js";
import type { Page, PageQuery, SortDirection } from "./pagination.js";

export interface FeedbackSearchQuery extends PageQuery {
    status?: FeedbackStatus;
    type?: FeedbackType;
    order?: SortDirection;
}

export interface IFeedbackRepository {
    create(feedback: Feedback): Promise<void>;
    findById(id: string): Promise<Feedback | null>;
    // Solo actualiza el estado de un comentario existente: nunca recrea uno borrado.
    save(feedback: Feedback): Promise<void>;
    search(query: FeedbackSearchQuery): Promise<Page<Feedback>>;
    deleteByUser(userId: string): Promise<void>;
}
