import type { Movement } from "../../../domain/entities/movement.js";
import { PersonalDebtStatus } from "../../../domain/enums.js";
import type { IContactRepository } from "../../../domain/repositories/contact-repository.js";
import type { IDebtCollectionRepository } from "../../../domain/repositories/debt-collection-repository.js";
import type { IPersonalDebtRepository } from "../../../domain/repositories/personal-debt-repository.js";

export interface MovementMarks {
    receivable: {
        debtId: string;
        contactName: string;
        amountInCents: number;
        remainingInCents: number;
        status: PersonalDebtStatus;
    }[];
    reimbursement: { debtId: string; collectionId: string; kind: "EXPENSE" | "CASH_LOAN" } | null;
    cashLoan: { debtId: string } | null;
}

export const NO_MARKS: MovementMarks = { receivable: [], reimbursement: null, cashLoan: null };

// Marcas de deuda de una página de movimientos, en lote: ninguna consulta por movimiento.
export class MovementMarker {
    constructor(
        private readonly debts: IPersonalDebtRepository,
        private readonly collections: IDebtCollectionRepository,
        private readonly contacts: Pick<IContactRepository, "findById">,
    ) {}

    async mark(movements: readonly Movement[]): Promise<Map<string, MovementMarks>> {
        const marks = new Map<string, MovementMarks>();
        if (movements.length === 0) return marks;
        const debts = await this.debts.findByMovementIds(movements.map((movement) => movement.id));
        const collectionIds = movements
            .map((movement) => movement.debtCollectionId)
            .filter((id): id is string => id !== null);
        const collections = new Map((await this.collections.findByIds(collectionIds)).map((item) => [item.id, item]));
        const collectedDebts = new Map<string, Awaited<ReturnType<IPersonalDebtRepository["findById"]>>>();
        for (const collection of collections.values()) {
            collectedDebts.set(collection.debtId, await this.debts.findById(collection.debtId));
        }
        const names = new Map<string, string>();
        for (const debt of debts) {
            if (!names.has(debt.contactId))
                names.set(debt.contactId, (await this.contacts.findById(debt.contactId))?.name ?? "");
        }
        for (const movement of movements) {
            const own = debts.filter((debt) => debt.movementId === movement.id);
            const collection =
                movement.debtCollectionId === null ? undefined : collections.get(movement.debtCollectionId);
            const collected = collection ? collectedDebts.get(collection.debtId) : undefined;
            marks.set(movement.id, {
                receivable: own
                    .filter((debt) => debt.status !== PersonalDebtStatus.CANCELLED)
                    .map((debt) => ({
                        debtId: debt.id,
                        contactName: names.get(debt.contactId) ?? "",
                        amountInCents: debt.amountInCents,
                        remainingInCents: debt.remainingInCents,
                        status: debt.status,
                    })),
                reimbursement:
                    collection && collected
                        ? {
                              debtId: collected.id,
                              collectionId: collection.id,
                              kind: collected.isCashLoan ? "CASH_LOAN" : "EXPENSE",
                          }
                        : null,
                cashLoan: movement.isCashLoan ? { debtId: own.find((debt) => debt.isCashLoan)?.id ?? "" } : null,
            });
        }
        return marks;
    }
}
