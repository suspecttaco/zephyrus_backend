interface Timer {
    id: number;
    due: number;
    callback: () => void;
}

export class FakeClock {
    private current = Date.UTC(2026, 10, 15);
    private nextId = 1;
    private timers: Timer[] = [];

    now = (): Date => new Date(this.current);

    millis = (): number => this.current;

    setTimer = (callback: () => void, ms: number): number => {
        const id = this.nextId++;
        this.timers.push({ id, due: this.current + ms, callback });
        return id;
    };

    clearTimer = (handle: unknown): void => {
        this.timers = this.timers.filter((timer) => timer.id !== handle);
    };

    private earliest(): Timer | undefined {
        return [...this.timers].sort((a, b) => a.due - b.due || a.id - b.id).at(0);
    }

    pending(): number {
        return this.timers.length;
    }

    advanceToNext(): boolean {
        const next = this.earliest();
        if (next === undefined) return false;
        this.timers = this.timers.filter((timer) => timer !== next);
        this.current = Math.max(this.current, next.due);
        next.callback();
        return true;
    }

    advanceBy(ms: number): void {
        const target = this.current + ms;
        for (;;) {
            const next = this.earliest();
            if (next === undefined || next.due > target) break;
            this.advanceToNext();
        }
        this.current = target;
    }
}
