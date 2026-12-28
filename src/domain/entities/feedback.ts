import { FeedbackStatus } from "../enums.js";
import type { FeedbackType } from "../enums.js";
import { DomainValidationError } from "../errors.js";

export const FEEDBACK_MESSAGE_MIN_LENGTH = 10;
export const FEEDBACK_MESSAGE_MAX_LENGTH = 2000;
export const FEEDBACK_PAGE_MAX_LENGTH = 200;
export const FEEDBACK_APP_VERSION_MAX_LENGTH = 20;
export const FEEDBACK_USER_AGENT_MAX_LENGTH = 300;
export const FEEDBACK_SCREEN_MAX = 10_000;

export interface FeedbackProps {
    id: string;
    userId: string;
    type: FeedbackType;
    message: string;
    page: string | null;
    appVersion: string | null;
    userAgent: string | null;
    screenWidth: number | null;
    screenHeight: number | null;
    status: FeedbackStatus;
    createdAt: Date;
    statusChangedAt: Date | null;
}

export interface NewFeedback {
    id: string;
    userId: string;
    type: FeedbackType;
    message: string;
    page?: string | null;
    appVersion?: string | null;
    userAgent?: string | null;
    screenWidth?: number | null;
    screenHeight?: number | null;
    now: Date;
}

function userAgentOf(raw: string | null | undefined): string | null {
    const value = raw?.trim().slice(0, FEEDBACK_USER_AGENT_MAX_LENGTH) ?? "";
    return value === "" ? null : value;
}

export class Feedback {
    private constructor(private readonly props: FeedbackProps) {}

    static create(input: NewFeedback): Feedback {
        const { message } = input;
        if (message.length < FEEDBACK_MESSAGE_MIN_LENGTH || message.length > FEEDBACK_MESSAGE_MAX_LENGTH) {
            throw new DomainValidationError("feedback message must have between 10 and 2000 characters");
        }
        return new Feedback({
            id: input.id,
            userId: input.userId.toLowerCase(),
            type: input.type,
            message,
            page: input.page ?? null,
            appVersion: input.appVersion ?? null,
            userAgent: userAgentOf(input.userAgent),
            screenWidth: input.screenWidth ?? null,
            screenHeight: input.screenHeight ?? null,
            status: FeedbackStatus.NEW,
            createdAt: input.now,
            statusChangedAt: null,
        });
    }

    static restore(props: FeedbackProps): Feedback {
        return new Feedback({ ...props });
    }

    get id(): string {
        return this.props.id;
    }

    get userId(): string {
        return this.props.userId;
    }

    get type(): FeedbackType {
        return this.props.type;
    }

    get message(): string {
        return this.props.message;
    }

    get page(): string | null {
        return this.props.page;
    }

    get appVersion(): string | null {
        return this.props.appVersion;
    }

    get userAgent(): string | null {
        return this.props.userAgent;
    }

    get screenWidth(): number | null {
        return this.props.screenWidth;
    }

    get screenHeight(): number | null {
        return this.props.screenHeight;
    }

    get status(): FeedbackStatus {
        return this.props.status;
    }

    get createdAt(): Date {
        return this.props.createdAt;
    }

    get statusChangedAt(): Date | null {
        return this.props.statusChangedAt;
    }

    withStatus(status: FeedbackStatus, at: Date): Feedback {
        if (status === this.props.status) return this;
        return new Feedback({ ...this.props, status, statusChangedAt: at });
    }

    toProps(): FeedbackProps {
        return { ...this.props };
    }
}
