import type { CivilDate } from "../civil-date.js";
import { civilToIso } from "../civil-date.js";
import { ReleaseNoteStatus } from "../enums.js";
import { DomainValidationError, ReleaseNoteConflictError } from "../errors.js";

export const RELEASE_NOTE_TEXT_MAX_LENGTH = 4000;

export interface ReleaseNoteProps {
    id: string;
    date: CivilDate;
    text: string;
    status: ReleaseNoteStatus;
    announce: boolean;
    createdAt: Date;
    updatedAt: Date;
    firstPublishedAt: Date | null;
}

export interface NewReleaseNote {
    id: string;
    date: CivilDate;
    text: string;
    announce?: boolean;
    now: Date;
}

export interface ReleaseNoteChanges {
    date?: CivilDate;
    text?: string;
    announce?: boolean;
    status?: ReleaseNoteStatus;
}

function assertText(text: string): void {
    if (text.length < 1 || text.length > RELEASE_NOTE_TEXT_MAX_LENGTH) {
        throw new DomainValidationError("release note text must have between 1 and 4000 characters");
    }
}

export class ReleaseNote {
    private constructor(private readonly props: ReleaseNoteProps) {}

    static create(input: NewReleaseNote): ReleaseNote {
        assertText(input.text);
        return new ReleaseNote({
            id: input.id,
            date: input.date,
            text: input.text,
            status: ReleaseNoteStatus.DRAFT,
            announce: input.announce ?? true,
            createdAt: input.now,
            updatedAt: input.now,
            firstPublishedAt: null,
        });
    }

    static restore(props: ReleaseNoteProps): ReleaseNote {
        return new ReleaseNote({ ...props });
    }

    get id(): string {
        return this.props.id;
    }

    get date(): CivilDate {
        return this.props.date;
    }

    get text(): string {
        return this.props.text;
    }

    get status(): ReleaseNoteStatus {
        return this.props.status;
    }

    get announce(): boolean {
        return this.props.announce;
    }

    get createdAt(): Date {
        return this.props.createdAt;
    }

    get updatedAt(): Date {
        return this.props.updatedAt;
    }

    get firstPublishedAt(): Date | null {
        return this.props.firstPublishedAt;
    }

    // Devuelve la misma instancia si nada cambia, para no escribir ni registrar.
    apply(changes: ReleaseNoteChanges, now: Date): ReleaseNote {
        const next = {
            date: changes.date ?? this.props.date,
            text: changes.text ?? this.props.text,
            announce: changes.announce ?? this.props.announce,
            status: changes.status ?? this.props.status,
        };
        if (next.announce !== this.props.announce && this.props.firstPublishedAt !== null) {
            throw new ReleaseNoteConflictError("announce_locked");
        }
        const unchanged =
            civilToIso(next.date) === civilToIso(this.props.date) &&
            next.text === this.props.text &&
            next.announce === this.props.announce &&
            next.status === this.props.status;
        if (unchanged) return this;
        assertText(next.text);
        const firstPublishedAt =
            this.props.firstPublishedAt ?? (next.status === ReleaseNoteStatus.PUBLISHED ? now : null);
        return new ReleaseNote({ ...this.props, ...next, updatedAt: now, firstPublishedAt });
    }

    assertDeletable(): void {
        if (this.props.status === ReleaseNoteStatus.PUBLISHED) throw new ReleaseNoteConflictError("published");
    }

    toProps(): ReleaseNoteProps {
        return { ...this.props };
    }
}
