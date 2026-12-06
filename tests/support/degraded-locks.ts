import type { Account } from "../../src/domain/entities/account.js";
import type { ICrossBalanceRepository } from "../../src/domain/repositories/cross-balance-repository.js";
import type { IAccountRepository } from "../../src/domain/repositories/account-repository.js";
import type { IGroupRepository } from "../../src/domain/repositories/group-repository.js";
import type { IInstallmentPurchaseRepository } from "../../src/domain/repositories/installment-purchase-repository.js";

interface LockingRepositories {
    accountRepository: IAccountRepository;
    installmentPurchaseRepository: IInstallmentPurchaseRepository;
    groupRepository: IGroupRepository;
    crossBalanceRepository: ICrossBalanceRepository;
}

// Control de las pruebas de carrera: los mismos repositorios con los cuatro bloqueos convertidos en lecturas
// simples. Si una rafaga no detecta la carrera con este decorador, la rafaga no prueba nada.
export function degradedLocks<T extends LockingRepositories>(repos: T): T {
    const accounts = new Proxy(repos.accountRepository, {
        get(target, property, receiver) {
            if (property !== "findForUpdate") return Reflect.get(target, property, receiver) as unknown;
            return async (ids: readonly string[]): Promise<Account[]> => {
                const found: Account[] = [];
                for (const id of [...new Set(ids)].sort()) {
                    const account = await target.findById(id);
                    if (account) found.push(account);
                }
                return found;
            };
        },
    });
    const purchases = new Proxy(repos.installmentPurchaseRepository, {
        get(target, property, receiver) {
            if (property !== "findByIdForUpdate") return Reflect.get(target, property, receiver) as unknown;
            return (id: string) => target.findById(id);
        },
    });
    const groups = new Proxy(repos.groupRepository, {
        get(target, property, receiver) {
            if (property !== "lockForUpdate") return Reflect.get(target, property, receiver) as unknown;
            return () => Promise.resolve();
        },
    });
    const balances = new Proxy(repos.crossBalanceRepository, {
        get(target, property, receiver) {
            if (property !== "lockGroup") return Reflect.get(target, property, receiver) as unknown;
            return () => Promise.resolve();
        },
    });
    return {
        ...repos,
        crossBalanceRepository: balances,
        accountRepository: accounts,
        installmentPurchaseRepository: purchases,
        groupRepository: groups,
    };
}
