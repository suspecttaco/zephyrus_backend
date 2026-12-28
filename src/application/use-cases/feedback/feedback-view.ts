import type { Feedback } from "../../../domain/entities/feedback.js";
import type { User } from "../../../domain/entities/user.js";

export interface FeedbackView {
    feedback: Feedback;
    author: { id: string; name: string; email: string };
}

export function feedbackView(feedback: Feedback, author: User): FeedbackView {
    return { feedback, author: { id: author.id, name: author.name, email: author.email.toString() } };
}
