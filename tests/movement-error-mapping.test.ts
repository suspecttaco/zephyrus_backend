import { test } from "node:test";
import assert from "node:assert/strict";
import {
    BusinessConflictError,
    CreditLimitExceededError,
    InvalidTransferError,
    NegativeBalanceError,
} from "../src/domain/errors.js";
import { ERROR_MESSAGES, errorToResponse } from "../src/presentation/http.js";

const INTERNAL = "account 9f1c2e4a-0000-4000-8000-000000000000 cannot have a negative balance for ana@example.com";

void test("R1: el catalogo incluye los dos codigos nuevos con mensajes fijos", () => {
    assert.equal(ERROR_MESSAGES.insufficient_funds, "The account balance is not enough for this operation.");
    assert.equal(ERROR_MESSAGES.credit_limit_exceeded, "The operation exceeds the available credit of the account.");
});

void test("R2, R4: NegativeBalanceError responde 409 insufficient_funds con el disponible en details", () => {
    const response = errorToResponse(new NegativeBalanceError(INTERNAL, 1_500));
    assert.equal(response.status, 409);
    assert.deepEqual(response.body, {
        error: {
            code: "insufficient_funds",
            message: ERROR_MESSAGES.insufficient_funds,
            details: [
                {
                    field: "amountInCents",
                    message: "The amount exceeds the available balance.",
                    availableInCents: 1_500,
                },
            ],
        },
    });
    assert.doesNotMatch(JSON.stringify(response), /9f1c2e4a|ana@example|negative balance/);
});

void test("R3, R4: CreditLimitExceededError responde 409 credit_limit_exceeded y acepta cero", () => {
    const response = errorToResponse(new CreditLimitExceededError(INTERNAL, 0));
    assert.equal(response.status, 409);
    assert.deepEqual(response.body, {
        error: {
            code: "credit_limit_exceeded",
            message: ERROR_MESSAGES.credit_limit_exceeded,
            details: [
                {
                    field: "amountInCents",
                    message: "The amount exceeds the available credit.",
                    availableInCents: 0,
                },
            ],
        },
    });
});

void test("R4: sin dato o con un dato invalido el codigo nuevo no lleva details", () => {
    for (const available of [undefined, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
        const funds = errorToResponse(new NegativeBalanceError(INTERNAL, available));
        assert.deepEqual(funds.body, {
            error: { code: "insufficient_funds", message: ERROR_MESSAGES.insufficient_funds },
        });
        const credit = errorToResponse(new CreditLimitExceededError(INTERNAL, available));
        assert.deepEqual(credit.body, {
            error: { code: "credit_limit_exceeded", message: ERROR_MESSAGES.credit_limit_exceeded },
        });
    }
});

void test("R6: InvalidTransferError con campo responde 400 con un detalle fijo y sin texto del dominio", () => {
    const cases: [InvalidTransferError, string, string][] = [
        [
            new InvalidTransferError("a transfer requires a destination account 1234", "destinationAccountId"),
            "destinationAccountId",
            "The destination account is not valid for this movement.",
        ],
        [
            new InvalidTransferError("a transfer cannot have a category", "category"),
            "category",
            "A transfer cannot have a category.",
        ],
    ];
    for (const [error, field, message] of cases) {
        const response = errorToResponse(error);
        assert.equal(response.status, 400);
        assert.deepEqual(response.body, {
            error: { code: "invalid_request", message: ERROR_MESSAGES.invalid_request, details: [{ field, message }] },
        });
        assert.doesNotMatch(JSON.stringify(response), /1234|requires/);
    }
});

void test("R6, R7: InvalidTransferError sin campo sigue 400 sin details y BusinessConflictError sigue conflict", () => {
    assert.deepEqual(errorToResponse(new InvalidTransferError("x")).body, {
        error: { code: "invalid_request", message: ERROR_MESSAGES.invalid_request },
    });
    const conflict = errorToResponse(new BusinessConflictError("payment exceeds the card debt; maximum 5 cents"));
    assert.equal(conflict.status, 409);
    assert.deepEqual(conflict.body, { error: { code: "conflict", message: ERROR_MESSAGES.conflict } });
});
