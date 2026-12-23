import type {
    ExpenseRequest,
    IExpenseRequestRepository,
} from "../../domain/repositories/expense-request-repository.js";
import { PostgresRepository } from "./postgres-repository.js";
import { expenseRequestSchema } from "./schemas/index.js";
import { isUuid } from "./uuid.js";

export class PostgresExpenseRequestRepository extends PostgresRepository implements IExpenseRequestRepository {
    find(userId: string, key: string): Promise<ExpenseRequest | null> {
        if (!isUuid(userId)) return Promise.resolve(null);
        return this.guard(async () => {
            const row = await this.manager
                .getRepository(expenseRequestSchema)
                .findOne({ where: { usuario_id: userId, clave: key } });
            if (!row) return null;
            return {
                userId: row.usuario_id,
                key: row.clave,
                fingerprint: row.huella,
                expenseId: row.gasto_id,
                createdAt: row.creado_en,
            };
        });
    }

    save(request: ExpenseRequest): Promise<void> {
        return this.guard(async () => {
            await this.manager.getRepository(expenseRequestSchema).insert({
                usuario_id: request.userId,
                clave: request.key,
                huella: request.fingerprint,
                gasto_id: request.expenseId,
                creado_en: request.createdAt,
            });
        });
    }

    deleteByUser(userId: string): Promise<void> {
        if (!isUuid(userId)) return Promise.resolve();
        return this.guard(async () => {
            await this.manager.getRepository(expenseRequestSchema).delete({ usuario_id: userId });
        });
    }
}
