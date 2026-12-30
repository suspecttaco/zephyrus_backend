import { CategoryResolver } from "../../src/application/category-resolver.js";
import type { IExpenseCategoryRepository } from "../../src/domain/repositories/expense-category-repository.js";
import type { IOwnCategoryRepository } from "../../src/domain/repositories/own-category-repository.js";

export function categoryResolver(repos: {
    ownCategoryRepository: IOwnCategoryRepository;
    expenseCategoryRepository: IExpenseCategoryRepository;
}): CategoryResolver {
    return new CategoryResolver(repos.ownCategoryRepository, repos.expenseCategoryRepository);
}
