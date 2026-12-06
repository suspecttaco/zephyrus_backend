import { assertActive, latest, optionalText, requiredText, validDeletionTime } from "../text.js";

export interface GroupProps {
    id: string;
    name: string;
    description: string | null;
    createdBy: string;
    createdAt: Date;
    updatedAt: Date;
    deletedAt: Date | null;
}

export class Group {
    readonly id: string;
    private groupName: string;
    private groupDescription: string | null;
    readonly createdBy: string;
    readonly createdAt: Date;
    private modifiedAt: Date;
    private removedAt: Date | null;

    private constructor(props: GroupProps) {
        this.id = props.id;
        this.groupName = props.name;
        this.groupDescription = props.description;
        this.createdBy = props.createdBy;
        this.createdAt = props.createdAt;
        this.modifiedAt = props.updatedAt;
        this.removedAt = props.deletedAt;
    }

    get name(): string {
        return this.groupName;
    }

    get description(): string | null {
        return this.groupDescription;
    }

    get updatedAt(): Date {
        return this.modifiedAt;
    }

    get deletedAt(): Date | null {
        return this.removedAt;
    }

    isDeleted(): boolean {
        return this.removedAt !== null;
    }

    rename(newName: string): void {
        this.update({ name: newName });
    }

    update(changes: { name?: string; description?: string | null }): void {
        assertActive(this.removedAt);
        const name = changes.name === undefined ? this.groupName : requiredText(changes.name, "group name");
        const description =
            changes.description === undefined ? this.groupDescription : optionalText(changes.description);
        this.groupName = name;
        this.groupDescription = description;
        this.modifiedAt = latest(this.createdAt);
    }

    markDeleted(at: Date): void {
        this.removedAt = validDeletionTime(at, this.createdAt, this.removedAt);
        this.modifiedAt = at;
    }

    static create(props: { id: string; name: string; description?: string | null; createdBy: string }): Group {
        const createdAt = new Date();
        return new Group({
            id: props.id,
            name: requiredText(props.name, "group name"),
            description: optionalText(props.description),
            createdBy: props.createdBy,
            createdAt,
            updatedAt: createdAt,
            deletedAt: null,
        });
    }

    static restore(props: GroupProps): Group {
        return new Group(props);
    }
}
