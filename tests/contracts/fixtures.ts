import { DEMO_FIXTURE_USER_ID } from "../../src/application/request-context.js";
import { ExpenseCategory } from "../../src/domain/entities/expense-category.js";
import { GroupMembership } from "../../src/domain/entities/group-membership.js";
import { Group } from "../../src/domain/entities/group.js";
import { User } from "../../src/domain/entities/user.js";
import { GroupRole } from "../../src/domain/enums.js";
import type { IExpenseCategoryRepository } from "../../src/domain/repositories/expense-category-repository.js";
import type { IGroupMembershipRepository } from "../../src/domain/repositories/group-membership-repository.js";
import type { IGroupRepository } from "../../src/domain/repositories/group-repository.js";
import type { IUserRepository } from "../../src/domain/repositories/user-repository.js";

export const DEMO_USER_ID = DEMO_FIXTURE_USER_ID;
export const OTHER_USER_ID = "22222222-2222-4222-8222-222222222222";
export const DEMO_GROUP_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
export const FIXTURE_CATEGORY_ID = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";

// Anterior a las fechas fijas de las pruebas: el orden por creación coincide con el de inserción.
const FIXTURE_CREATED_AT = new Date("2026-01-01T00:00:00.000Z");

export async function seedFixtures(repos: {
    userRepository: IUserRepository;
    groupRepository: IGroupRepository;
    groupMembershipRepository: IGroupMembershipRepository;
    expenseCategoryRepository: IExpenseCategoryRepository;
}): Promise<void> {
    await repos.userRepository.save(
        User.create({ id: DEMO_USER_ID, email: "demo@example.test", passwordHash: "opaque-hash", name: "Demo" }),
    );
    await repos.userRepository.save(
        User.create({ id: OTHER_USER_ID, email: "other@example.test", passwordHash: "opaque-hash", name: "Other" }),
    );
    await repos.groupRepository.save(
        Group.restore({
            id: DEMO_GROUP_ID,
            name: "Casa demo",
            description: null,
            createdBy: DEMO_USER_ID,
            createdAt: FIXTURE_CREATED_AT,
            updatedAt: FIXTURE_CREATED_AT,
            deletedAt: null,
        }),
    );
    await repos.groupMembershipRepository.save(
        new GroupMembership({ groupId: DEMO_GROUP_ID, userId: DEMO_USER_ID, role: GroupRole.GROUP_ADMIN }),
    );
    await repos.groupMembershipRepository.save(
        new GroupMembership({ groupId: DEMO_GROUP_ID, userId: OTHER_USER_ID, role: GroupRole.MEMBER }),
    );
    await repos.expenseCategoryRepository.save(
        ExpenseCategory.restore({
            id: FIXTURE_CATEGORY_ID,
            name: "Categoria de prueba",
            createdAt: FIXTURE_CREATED_AT,
            updatedAt: FIXTURE_CREATED_AT,
        }),
    );
}
