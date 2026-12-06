import type { LoanPayment } from "../../domain/entities/loan-payment.js";
import type {
    ILoanPaymentRepository,
    LoanPaymentSearchQuery,
    LoanPaymentSortField,
} from "../../domain/repositories/loan-payment-repository.js";
import type { Page } from "../../domain/repositories/pagination.js";
import { applyOrder, pageWithTotal } from "./pagination.js";
import { PostgresRepository } from "./postgres-repository.js";
import { toLoanPayment, toLoanPaymentRow } from "./row-mappers.js";
import { loanPaymentSchema } from "./schemas/index.js";
import { isUuid } from "./uuid.js";

const SORT_COLUMNS: Readonly<Record<LoanPaymentSortField, string>> = {
    id: "a.id",
    amountInCents: "a.monto_centavos",
    createdAt: "a.creado_en",
};

export class PostgresLoanPaymentRepository extends PostgresRepository implements ILoanPaymentRepository {
    search(query: LoanPaymentSearchQuery): Promise<Page<LoanPayment>> {
        if (!isUuid(query.loanId)) return Promise.resolve({ items: [], total: 0 });
        return this.guard(async () => {
            const builder = this.manager
                .getRepository(loanPaymentSchema)
                .createQueryBuilder("a")
                .where("a.prestamo_id = :loanId", { loanId: query.loanId });
            applyOrder(builder, SORT_COLUMNS[query.sortBy ?? "createdAt"], "a.seq", query.order ?? "desc");
            return pageWithTotal(builder, query, toLoanPayment);
        });
    }

    findByLoan(loanId: string): Promise<LoanPayment[]> {
        if (!isUuid(loanId)) return Promise.resolve([]);
        return this.guard(async () => {
            const rows = await this.manager
                .getRepository(loanPaymentSchema)
                .createQueryBuilder("a")
                .where("a.prestamo_id = :loanId", { loanId })
                .orderBy("a.seq", "ASC")
                .getMany();
            return rows.map(toLoanPayment);
        });
    }

    findByGroup(groupId: string): Promise<LoanPayment[]> {
        if (!isUuid(groupId)) return Promise.resolve([]);
        return this.guard(async () => {
            const rows = await this.manager
                .getRepository(loanPaymentSchema)
                .createQueryBuilder("a")
                .where("a.grupo_id = :groupId", { groupId: groupId.toLowerCase() })
                .orderBy("a.creado_en", "ASC")
                .addOrderBy("a.id", "ASC")
                .getMany();
            return rows.map(toLoanPayment);
        });
    }

    save(payment: LoanPayment): Promise<void> {
        return this.guard(async () => {
            await this.manager.getRepository(loanPaymentSchema).insert(toLoanPaymentRow(payment));
        });
    }
}
