import { latest, requiredText } from "../text.js";

export class ExpenseCategory {
    readonly id: string;
    private categoryName: string;
    readonly createdAt: Date;
    private modifiedAt: Date;

    private constructor(props: { id: string; name: string; createdAt: Date; updatedAt: Date }) {
        this.id = props.id;
        this.categoryName = props.name;
        this.createdAt = props.createdAt;
        this.modifiedAt = props.updatedAt;
    }

    get name(): string {
        return this.categoryName;
    }

    get updatedAt(): Date {
        return this.modifiedAt;
    }

    rename(newName: string): void {
        this.categoryName = requiredText(newName, "category name");
        this.modifiedAt = latest(this.createdAt);
    }

    static create(props: { id: string; name: string }): ExpenseCategory {
        const createdAt = new Date();
        return new ExpenseCategory({
            id: props.id,
            name: requiredText(props.name, "category name"),
            createdAt,
            updatedAt: createdAt,
        });
    }

    static restore(props: { id: string; name: string; createdAt: Date; updatedAt: Date }): ExpenseCategory {
        return new ExpenseCategory(props);
    }
}
