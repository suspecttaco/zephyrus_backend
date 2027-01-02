import type { Request, RequestHandler, Response } from "express";
import {
    AccountDeletionBlockedError,
    type AccountDeletionBlockReason,
    AccountRejectedError,
    type AccountRejectionReason,
    BulkCollectionConflictError,
    type BulkCollectionConflictReason,
    BusinessConflictError,
    CategoryConflictError,
    type CategoryConflictReason,
    ComputeError,
    ComputeTimeoutError,
    ComputeUnavailableError,
    CreditLimitExceededError,
    DataIntegrityError,
    DomainValidationError,
    DuplicateGroupMembershipError,
    EmailAlreadyRegisteredError,
    ExpenseRejectedError,
    type ExpenseRejectionReason,
    ExpenseSplitMismatchError,
    FieldValidationError,
    ForbiddenError,
    ForeignKeyViolationError,
    DebtAmountRejectedError,
    InstallmentCycleChargedError,
    InstallmentEditConflictError,
    type InstallmentEditConflictReason,
    InstallmentRescheduleError,
    InvalidBudgetPeriodError,
    InvalidCredentialsError,
    InvalidInstallmentPurchaseError,
    InvalidLoanError,
    LoanAlreadySettledError,
    InvalidMovementAmountError,
    InvalidExpenseError,
    InvalidTransferError,
    InvitationNotAvailableError,
    type InvalidTransferField,
    NegativeBalanceError,
    NotFoundError,
    PersistenceUnavailableError,
    ReleaseNoteConflictError,
    type ReleaseNoteConflictReason,
    ResourceLimitError,
    SerializationFailureError,
    TooManyAttemptsError,
    UnauthenticatedError,
    UnauthorizedGroupActionError,
    UnprocessableEntityError,
    UniqueConstraintViolationError,
    WriteQuotaExceededError,
    type LimitedResource,
} from "../domain/errors.js";

export const ERROR_MESSAGES = {
    invalid_request: "The request is invalid.",
    unauthorized: "Authentication is required or the credentials are invalid.",
    forbidden: "You are not allowed to perform this action.",
    not_found: "The requested resource was not found.",
    method_not_allowed: "The HTTP method is not allowed for this resource.",
    conflict: "The request conflicts with the current state of the resource.",
    payload_too_large: "The request body is too large.",
    unsupported_media_type: "The content type is not supported.",
    unprocessable_entity: "The request parameters could not be processed.",
    internal_server_error: "An unexpected error occurred.",
    service_unavailable: "The service is temporarily unavailable.",
    gateway_timeout: "The operation took too long to complete.",
    too_many_requests: "Too many login attempts. Try again later.",
    insufficient_funds: "The account balance is not enough for this operation.",
    credit_limit_exceeded: "The operation exceeds the available credit of the account.",
    invitation_not_available: "The invitation is not available.",
    limit_reached: "The limit for this resource has been reached.",
    write_quota_exceeded: "The daily write limit has been reached. Try again later.",
} as const;

export type ErrorCode = keyof typeof ERROR_MESSAGES;

export interface ErrorDetail {
    field: string;
    message: string;
    availableInCents?: number;
    reason?:
        | ExpenseRejectionReason
        | AccountRejectionReason
        | AccountDeletionBlockReason
        | CategoryConflictReason
        | InstallmentEditConflictReason
        | ReleaseNoteConflictReason
        | BulkCollectionConflictReason
        | "limit_reached"
        | "write_quota_exceeded";
    groupId?: string;
    categoryId?: string;
    count?: number;
    resource?: LimitedResource;
    limit?: number;
    minimumTotalInCents?: number;
    debtId?: string;
}

export interface ErrorBody {
    error: {
        code: ErrorCode;
        message: string;
        details?: ErrorDetail[];
    };
}

export interface ErrorResponse {
    status: number;
    body: ErrorBody;
    headers?: Record<string, string>;
}

export class HttpError extends Error {
    constructor(
        readonly status: number,
        readonly code: string,
    ) {
        super(code);
        this.name = "HttpError";
    }
}

export type RequestValidationSource = "body" | "query" | "params";

export class RequestValidationError extends Error {
    constructor(
        readonly source: RequestValidationSource,
        readonly details: ErrorDetail[],
        readonly asBadRequest = false,
    ) {
        super("request validation failed");
        this.name = "RequestValidationError";
    }
}

function isErrorCode(code: unknown): code is ErrorCode {
    return typeof code === "string" && Object.hasOwn(ERROR_MESSAGES, code);
}

function build(status: number, code: ErrorCode, details?: ErrorDetail[]): ErrorResponse {
    const error: ErrorBody["error"] = { code, message: ERROR_MESSAGES[code] };
    if (details) error.details = details;
    return { status, body: { error } };
}

function validationErrorToResponse(error: RequestValidationError): ErrorResponse {
    const details =
        error.details.length > 0 ? error.details : [{ field: error.source, message: "The value is invalid." }];
    return error.source === "body" || error.asBadRequest
        ? build(400, "invalid_request", details)
        : build(422, "unprocessable_entity", details);
}

const PARSER_ERRORS: Record<string, [number, ErrorCode]> = {
    "entity.parse.failed": [400, "invalid_request"],
    "entity.too.large": [413, "payload_too_large"],
    "encoding.unsupported": [415, "unsupported_media_type"],
    "charset.unsupported": [415, "unsupported_media_type"],
};

function parserErrorToResponse(error: Error): ErrorResponse | undefined {
    const { status, type } = error as { status?: unknown; type?: unknown };
    if (typeof type === "string" && Object.hasOwn(PARSER_ERRORS, type)) {
        const [mappedStatus, code] = PARSER_ERRORS[type];
        return build(mappedStatus, code);
    }
    if (typeof status === "number" && status >= 400 && status < 500) {
        return build(status, "invalid_request");
    }
    return undefined;
}

// Nunca se serializa cause, pila, nombre de tarea ni payload: el hilo del pool puede haber visto datos del hogar.
function computeErrorToResponse(error: ComputeError): ErrorResponse {
    if (error instanceof ComputeTimeoutError) return build(504, "gateway_timeout");
    if (error instanceof ComputeUnavailableError && error.reason !== "unknown-task") {
        const response = build(503, "service_unavailable");
        return error.reason === "saturated" ? { ...response, headers: { "Retry-After": "1" } } : response;
    }
    return build(500, "internal_server_error");
}

const TRANSFER_FIELD_MESSAGES: Record<InvalidTransferField, string> = {
    destinationAccountId: "The destination account is not valid for this movement.",
    category: "A transfer cannot have a category.",
};

// Mensajes fijos: el del error de dominio puede llevar montos.
const EXPENSE_REJECTION_MESSAGES: Record<ExpenseRejectionReason, string> = {
    split_mismatch: "The shares do not add up to the required total.",
    unknown_category: "The category does not exist.",
    not_a_member: "The user is not a member of the household.",
    group_deleted: "The household does not exist or was deleted.",
    unknown_shopping_list: "The shopping list does not exist in this household.",
    split_required: "Changing the amount requires a new split.",
    share_below_minimum: "Every share must be at least one cent.",
    category_archived: "The category is archived.",
};

function expenseRejection(reason: ExpenseRejectionReason, field: string): ErrorResponse {
    return build(422, "unprocessable_entity", [{ field, reason, message: EXPENSE_REJECTION_MESSAGES[reason] }]);
}

const ACCOUNT_REJECTION_MESSAGES: Record<AccountRejectionReason, string> = {
    token_invalid_or_expired: "The link is invalid or has expired.",
    current_password_required: "The current password is required.",
    current_password_incorrect: "The current password is not correct.",
    code_required: "The verification code is required.",
    code_invalid_or_expired: "The code is invalid or has expired.",
    email_not_verified: "Confirm the account email before changing it or the password.",
    email_code_unavailable: "This account has no password and verification codes cannot be sent right now.",
    password_required_to_unlink: "Create a password before unlinking Google.",
    mail_disabled: "Email delivery is not available right now.",
    email_unchanged: "The new email is the same as the current one.",
};

// En español: el texto lo fija el spec y el cliente lo muestra tal cual.
const DELETION_BLOCK_MESSAGES: Record<AccountDeletionBlockReason, string> = {
    last_system_admin: "Name another system administrator before deleting this account.",
    last_group_admin: "Name another administrator for the household before deleting this account.",
};

function deletionBlocked({ reason, groupIds }: AccountDeletionBlockedError): ErrorResponse {
    const message = DELETION_BLOCK_MESSAGES[reason];
    const details =
        groupIds.length === 0
            ? [{ field: "account", reason, message }]
            : groupIds.map((groupId) => ({ field: "account", reason, message, groupId }));
    return build(409, "conflict", details);
}

const CATEGORY_CONFLICT_MESSAGES: Record<CategoryConflictReason, string> = {
    name_taken: "There is already a category with that name.",
    name_archived: "There is an archived category with that name. Restore it instead.",
    category_protected: "This category cannot be removed.",
    category_in_use:
        "The category is used by current or future budgets, recurring payments or active installment purchases.",
};

function categoryConflict({ reason, detail }: CategoryConflictError): ErrorResponse {
    const field = reason === "name_taken" || reason === "name_archived" ? "name" : "categoryId";
    return build(409, "conflict", [{ field, reason, message: CATEGORY_CONFLICT_MESSAGES[reason], ...detail }]);
}

const INSTALLMENT_EDIT_CONFLICTS: Record<InstallmentEditConflictReason, { field: string; message: string }> = {
    advances_exceed_total: {
        field: "totalAmountInCents",
        message: "What was already paid in advance exceeds the new total.",
    },
    debts_exceed_total: { field: "debtAmounts", message: "The debts of the purchase exceed its new total." },
    amount_below_collected: {
        field: "debtAmounts",
        message: "The debt amount is below what was already collected.",
    },
};

function installmentEditConflict({ reason, detail }: InstallmentEditConflictError): ErrorResponse {
    return build(409, "conflict", [{ ...INSTALLMENT_EDIT_CONFLICTS[reason], reason, ...detail }]);
}

const RELEASE_NOTE_CONFLICTS: Record<ReleaseNoteConflictReason, { field: string; message: string }> = {
    date_taken: { field: "date", message: "There is already a release note for that date." },
    published: { field: "status", message: "A published release note cannot be deleted. Withdraw it first." },
    announce_locked: {
        field: "announce",
        message: "The announcement setting cannot change after the first publication.",
    },
};

function releaseNoteConflict({ reason }: ReleaseNoteConflictError): ErrorResponse {
    return build(409, "conflict", [{ ...RELEASE_NOTE_CONFLICTS[reason], reason }]);
}

const BULK_COLLECTION_CONFLICTS: Record<BulkCollectionConflictReason, { field: string; message: string }> = {
    debts_changed: { field: "snapshot", message: "The debts changed. Review them and confirm again." },
    nothing_to_collect: { field: "creditorAccountId", message: "There is nothing to collect." },
    amount_exceeds_balance: { field: "amountInCents", message: "The amount exceeds the outstanding balance." },
    too_many_debts: { field: "amountInCents", message: "The amount covers too many debts for a single collection." },
};

function bulkCollectionConflict({ reason, limit }: BulkCollectionConflictError): ErrorResponse {
    const detail = { ...BULK_COLLECTION_CONFLICTS[reason], reason, ...(limit !== undefined && { limit }) };
    return build(409, "conflict", [detail]);
}

function resourceLimit({ resource, limit }: ResourceLimitError): ErrorResponse {
    const message = ERROR_MESSAGES.limit_reached;
    return build(409, "limit_reached", [{ field: "limit", reason: "limit_reached", resource, limit, message }]);
}

function writeQuotaExceeded({ retryAfterSeconds, limit }: WriteQuotaExceededError): ErrorResponse {
    const message = ERROR_MESSAGES.write_quota_exceeded;
    return {
        ...build(429, "write_quota_exceeded", [{ field: "limit", reason: "write_quota_exceeded", limit, message }]),
        headers: { "Retry-After": String(retryAfterSeconds) },
    };
}

function fundsDetails(
    error: NegativeBalanceError | CreditLimitExceededError,
    message: string,
): ErrorDetail[] | undefined {
    const available = error.availableInCents;
    if (available === undefined || !Number.isSafeInteger(available) || available < 0) return undefined;
    return [{ field: "amountInCents", message, availableInCents: available }];
}

export function errorToResponse(error: unknown): ErrorResponse {
    if (!(error instanceof Error)) {
        return build(500, "internal_server_error");
    }

    if (error instanceof HttpError) {
        return isErrorCode(error.code) ? build(error.status, error.code) : build(500, "internal_server_error");
    }

    if (error instanceof RequestValidationError) return validationErrorToResponse(error);

    const parserResponse = parserErrorToResponse(error);
    if (parserResponse) return parserResponse;

    if (error instanceof TooManyAttemptsError) {
        return {
            ...build(429, "too_many_requests"),
            headers: { "Retry-After": String(error.retryAfterSeconds) },
        };
    }
    if (error instanceof WriteQuotaExceededError) return writeQuotaExceeded(error);
    if (error instanceof PersistenceUnavailableError) return build(503, "service_unavailable");
    if (error instanceof ComputeError) return computeErrorToResponse(error);
    if (
        error instanceof UniqueConstraintViolationError ||
        error instanceof ForeignKeyViolationError ||
        error instanceof SerializationFailureError
    ) {
        return build(409, "conflict");
    }
    if (error instanceof DataIntegrityError) return build(400, "invalid_request");
    if (error instanceof FieldValidationError) {
        return build(400, "invalid_request", [{ field: error.field, message: error.message }]);
    }

    if (error instanceof UnauthenticatedError || error instanceof InvalidCredentialsError) {
        return build(401, "unauthorized");
    }
    if (error instanceof ForbiddenError || error instanceof UnauthorizedGroupActionError)
        return build(403, "forbidden");
    if (error instanceof InvitationNotAvailableError) return build(404, "invitation_not_available");
    if (error instanceof NotFoundError) return build(404, "not_found");
    if (error instanceof NegativeBalanceError) {
        return build(409, "insufficient_funds", fundsDetails(error, "The amount exceeds the available balance."));
    }
    if (error instanceof CreditLimitExceededError) {
        return build(409, "credit_limit_exceeded", fundsDetails(error, "The amount exceeds the available credit."));
    }
    if (error instanceof AccountRejectedError) {
        const { field, reason } = error;
        return build(422, "unprocessable_entity", [{ field, reason, message: ACCOUNT_REJECTION_MESSAGES[reason] }]);
    }
    if (error instanceof ExpenseRejectedError) return expenseRejection(error.reason, error.field);
    if (error instanceof ExpenseSplitMismatchError) return expenseRejection("split_mismatch", error.field);
    if (error instanceof DebtAmountRejectedError) {
        const message = "The debt is not an active debt of this purchase.";
        return build(422, "unprocessable_entity", [{ field: "debtAmounts", message }]);
    }
    if (error instanceof UnprocessableEntityError || error instanceof InvalidExpenseError) {
        return build(422, "unprocessable_entity");
    }

    if (error instanceof ResourceLimitError) return resourceLimit(error);
    if (error instanceof CategoryConflictError) return categoryConflict(error);
    if (error instanceof InstallmentEditConflictError) return installmentEditConflict(error);
    if (error instanceof AccountDeletionBlockedError) return deletionBlocked(error);
    if (error instanceof ReleaseNoteConflictError) return releaseNoteConflict(error);
    if (error instanceof BulkCollectionConflictError) return bulkCollectionConflict(error);
    if (error instanceof InstallmentCycleChargedError || error instanceof InstallmentRescheduleError) {
        return build(409, "conflict", [{ field: "installmentPurchase", message: error.message }]);
    }
    if (
        error instanceof BusinessConflictError ||
        error instanceof InvalidInstallmentPurchaseError ||
        error instanceof EmailAlreadyRegisteredError ||
        error instanceof DuplicateGroupMembershipError ||
        error instanceof LoanAlreadySettledError
    ) {
        return build(409, "conflict");
    }

    if (error instanceof InvalidTransferError && error.field) {
        return build(400, "invalid_request", [{ field: error.field, message: TRANSFER_FIELD_MESSAGES[error.field] }]);
    }

    if (
        error instanceof DomainValidationError ||
        error instanceof InvalidMovementAmountError ||
        error instanceof InvalidTransferError ||
        error instanceof InvalidLoanError ||
        error instanceof InvalidBudgetPeriodError
    ) {
        return build(400, "invalid_request");
    }

    return build(500, "internal_server_error");
}

export function asyncHandler(handler: (req: Request, res: Response) => Promise<void>): RequestHandler {
    return (req, res, next) => {
        Promise.resolve(handler(req, res)).catch(next);
    };
}

export const noStore: RequestHandler = (_req, res, next) => {
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("Pragma", "no-cache");
    next();
};
