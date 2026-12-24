import type { Account } from "../../src/domain/entities/account.js";
import type { IAccountRepository } from "../../src/domain/repositories/account-repository.js";

export function failOnAccountSave(inner: IAccountRepository, failOnId: string): IAccountRepository {
    return {
        findById: (id) => inner.findById(id),
        findByUser: (userId) => inner.findByUser(userId),
        findForUpdate: (ids) => inner.findForUpdate(ids),
        findCreditWithCutOff: (query) => inner.findCreditWithCutOff(query),
        findOwnerIds: (ids) => inner.findOwnerIds(ids),
        save: (account: Account) =>
            account.id === failOnId
                ? Promise.reject(new Error("injected failure on account save"))
                : inner.save(account),
        deleteByUser: (userId) => inner.deleteByUser(userId),
        delete: (id) => inner.delete(id),
    };
}
