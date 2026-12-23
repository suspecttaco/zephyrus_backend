export interface ExpenseRequest {
    userId: string;
    key: string;
    fingerprint: string;
    expenseId: string;
    createdAt: Date;
}

export interface IExpenseRequestRepository {
    find(userId: string, key: string): Promise<ExpenseRequest | null>;
    // La clave es única por usuario: repetirla lanza UniqueConstraintViolationError.
    save(request: ExpenseRequest): Promise<void>;
    deleteByUser(userId: string): Promise<void>;
}
