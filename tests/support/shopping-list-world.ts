import { randomUUID } from "node:crypto";
import { DomainEventBus } from "../../src/application/domain-event-bus.js";
import { TransactionalDomainEventRecorder } from "../../src/application/domain-event-recorder.js";
import type { AuthenticatedContext } from "../../src/application/request-context.js";
import { AddShoppingListItem } from "../../src/application/use-cases/shopping-lists/add-shopping-list-item.js";
import { CreateShoppingListForGroup } from "../../src/application/use-cases/shopping-lists/create-shopping-list-for-group.js";
import { GetShoppingList } from "../../src/application/use-cases/shopping-lists/get-shopping-list.js";
import { ListShoppingListItems } from "../../src/application/use-cases/shopping-lists/list-shopping-list-items.js";
import { ListShoppingLists } from "../../src/application/use-cases/shopping-lists/list-shopping-lists.js";
import { PurchaseShoppingListItem } from "../../src/application/use-cases/shopping-lists/purchase-shopping-list-item.js";
import { GroupMembership } from "../../src/domain/entities/group-membership.js";
import type { ShoppingList, ShoppingListItem } from "../../src/domain/entities/shopping-list.js";
import { User } from "../../src/domain/entities/user.js";
import { GroupRole, UserRole } from "../../src/domain/enums.js";
import type { IAccountRepository } from "../../src/domain/repositories/account-repository.js";
import type { IEventRepository } from "../../src/domain/repositories/event-repository.js";
import type { IMovementRepository } from "../../src/domain/repositories/movement-repository.js";
import type { IShoppingListRepository } from "../../src/domain/repositories/shopping-list-repository.js";
import { createMemoryRepositories } from "../../src/infrastructure/memory/index.js";
import type { ContractRepositories } from "../contracts/repository-contract.js";
import { DEMO_GROUP_ID, DEMO_USER_ID, OTHER_USER_ID, seedFixtures } from "../contracts/fixtures.js";
import { around } from "./loan-world.js";

export { around };

export const ADMIN_ID = DEMO_USER_ID;
export const MEMBER_ID = OTHER_USER_ID;
export const MEMBER2_ID = "33333333-3333-4333-8333-333333333333";
export const READER_ID = "44444444-4444-4444-8444-444444444444";
export const OUTSIDER_ID = "55555555-5555-4555-8555-555555555555";
export const GROUP_ID = DEMO_GROUP_ID;

export const ctx = (ownerUserId: string, role: UserRole = UserRole.MEMBER): AuthenticatedContext => ({
    ownerUserId,
    role,
});

export interface ShoppingListWorldWraps {
    shoppingLists?: (inner: IShoppingListRepository) => IShoppingListRepository;
    accounts?: (inner: IAccountRepository) => IAccountRepository;
    movements?: (inner: IMovementRepository) => IMovementRepository;
    events?: (inner: IEventRepository) => IEventRepository;
}

// Hogar de pruebas: ADMIN (administrador del hogar), MEMBER y MEMBER2 (miembros), READER (lector). OUTSIDER no pertenece.
export async function shoppingListWorld(wraps: ShoppingListWorldWraps = {}) {
    const repos = createMemoryRepositories({ seedCatalog: false });
    await seedFixtures(repos);
    return shoppingListWorldOn(repos, wraps);
}

// Sobre cualquier respaldo que ya tenga los datos base (memoria o PostgreSQL con `seedFixtures`).
export async function shoppingListWorldOn(repos: ContractRepositories, wraps: ShoppingListWorldWraps = {}) {
    for (const [index, id] of [MEMBER2_ID, READER_ID, OUTSIDER_ID].entries()) {
        await repos.userRepository.save(
            User.create({ id, email: `shop${String(index)}@example.test`, passwordHash: "opaque-hash", name: "Shop" }),
        );
    }
    await repos.groupMembershipRepository.save(
        new GroupMembership({ groupId: GROUP_ID, userId: MEMBER2_ID, role: GroupRole.MEMBER }),
    );
    await repos.groupMembershipRepository.save(
        new GroupMembership({ groupId: GROUP_ID, userId: READER_ID, role: GroupRole.READER }),
    );

    const shoppingLists = wraps.shoppingLists
        ? wraps.shoppingLists(repos.shoppingListRepository)
        : repos.shoppingListRepository;
    const eventRepository = wraps.events ? wraps.events(repos.eventRepository) : repos.eventRepository;
    const domainEvents = new TransactionalDomainEventRecorder({
        events: eventRepository,
        unitOfWork: repos.unitOfWork,
        bus: new DomainEventBus(),
    });
    const access = { groups: repos.groupRepository, memberships: repos.groupMembershipRepository, shoppingLists };

    const createUseCase = new CreateShoppingListForGroup(
        repos.groupRepository,
        repos.groupMembershipRepository,
        shoppingLists,
        repos.unitOfWork,
        domainEvents,
    );
    const addItemUseCase = new AddShoppingListItem(access, repos.unitOfWork, domainEvents);
    const purchaseUseCase = new PurchaseShoppingListItem(access, repos.unitOfWork, domainEvents);
    const get = new GetShoppingList(access);
    const list = new ListShoppingLists(repos.groupRepository, repos.groupMembershipRepository, shoppingLists);
    const listItems = new ListShoppingListItems(access);

    const create = (
        context: AuthenticatedContext,
        overrides: Partial<Parameters<CreateShoppingListForGroup["execute"]>[0]> = {},
    ): Promise<ShoppingList> => createUseCase.execute({ context, groupId: GROUP_ID, name: "Super", ...overrides });

    const addItem = (
        context: AuthenticatedContext,
        listId: string,
        overrides: Partial<Parameters<AddShoppingListItem["execute"]>[0]> = {},
    ): Promise<ShoppingListItem> => addItemUseCase.execute({ context, listId, name: "Leche", ...overrides });

    const purchase = (
        context: AuthenticatedContext,
        listId: string,
        itemId: string,
        priceInCents = 1500,
    ): Promise<ShoppingListItem> => purchaseUseCase.execute({ context, listId, itemId, priceInCents });

    const events = async () =>
        (await repos.eventRepository.search({ page: 1, limit: 100, order: "asc", visibility: { kind: "all" } })).items;

    return { repos, create, addItem, purchase, get, list, listItems, events, newId: randomUUID };
}

export type ShoppingListWorld = Awaited<ReturnType<typeof shoppingListWorld>>;
