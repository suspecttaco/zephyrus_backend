import { test } from "node:test";
import assert from "node:assert/strict";
import {
    BusinessConflictError,
    InstallmentCycleChargedError,
    InvalidInstallmentPurchaseError,
} from "../src/domain/errors.js";
import { ERROR_MESSAGES, errorToResponse } from "../src/presentation/http.js";

const MESSAGES = {
    CYCLE_CHARGED: "the installment of the current cycle is already charged",
    CHARGED_FOR_CLOSING_CYCLE: "an installment of this purchase was already charged for the cycle that closes today",
} as const;

for (const reason of ["CYCLE_CHARGED", "CHARGED_FOR_CLOSING_CYCLE"] as const) {
    void test(`R7: ${reason} responde 409 conflict con details[0] installmentPurchase y mensaje general intacto`, () => {
        const result = errorToResponse(new InstallmentCycleChargedError(reason, MESSAGES[reason]));
        assert.equal(result.status, 409);
        assert.deepEqual(result.body, {
            error: {
                code: "conflict",
                message: ERROR_MESSAGES.conflict,
                details: [{ field: "installmentPurchase", message: MESSAGES[reason] }],
            },
        });
    });
}

void test("R7: el error de ciclo es un BusinessConflictError y conserva el motivo", () => {
    const error = new InstallmentCycleChargedError("CYCLE_CHARGED", MESSAGES.CYCLE_CHARGED);
    assert.ok(error instanceof BusinessConflictError);
    assert.equal(error.reason, "CYCLE_CHARGED");
});

void test("R7: los demas 409 (conflicto generico y compra no activa) siguen sin details", () => {
    for (const error of [
        new BusinessConflictError("internal"),
        new InvalidInstallmentPurchaseError("purchase is not active"),
    ]) {
        const result = errorToResponse(error);
        assert.equal(result.status, 409);
        assert.deepEqual(result.body, { error: { code: "conflict", message: ERROR_MESSAGES.conflict } });
    }
});
