import { isUuid } from "../../../domain/identifiers.js";
import { ack, nack } from "../../job-queue.js";
import type { JobHandler } from "../../job-queue.js";
import type { ChargeInstallment } from "./charge-installment.js";

export interface InstallmentChargeHandlerDeps {
    charge: Pick<ChargeInstallment, "execute">;
    now?: () => Date;
}

// Un fallo de persistencia se propaga y lo reintenta la cola; lo que ya no aplica termina en ack sin efecto.
export function createInstallmentChargeHandler(deps: InstallmentChargeHandlerDeps): JobHandler {
    const now = deps.now ?? (() => new Date());
    return async (job) => {
        const { purchaseId, installmentNumber } = job.data;
        if (
            typeof purchaseId !== "string" ||
            !isUuid(purchaseId) ||
            typeof installmentNumber !== "number" ||
            !Number.isInteger(installmentNumber) ||
            installmentNumber < 1
        ) {
            return nack("invalid payload", { retry: false });
        }
        await deps.charge.execute({ purchaseId, installmentNumber, now: now() });
        return ack();
    };
}
