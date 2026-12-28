import { MAX_DEAD_LETTER_PAGE, type JobQueue } from "./job-queue.js";

type DeadLetterQueue = Pick<JobQueue, "deadLetters" | "discardDeadLetter">;

// La cola muerta se lista de la más antigua a la más reciente: basta con vaciar el principio.
export async function purgeOldDeadLetters(queue: DeadLetterQueue, before: Date, limit: number): Promise<number> {
    let purged = 0;
    while (purged < limit) {
        const page = await queue.deadLetters({ limit: Math.min(limit - purged, MAX_DEAD_LETTER_PAGE) });
        const old = page.filter((letter) => letter.failedAt < before);
        let removed = 0;
        for (const letter of old) if (await queue.discardDeadLetter(letter.id)) removed += 1;
        purged += removed;
        if (removed === 0 || old.length < page.length) break;
    }
    return purged;
}

export async function countOldDeadLetters(queue: DeadLetterQueue, before: Date): Promise<number> {
    let total = 0;
    for (let offset = 0; ; offset += MAX_DEAD_LETTER_PAGE) {
        const page = await queue.deadLetters({ limit: MAX_DEAD_LETTER_PAGE, offset });
        total += page.filter((letter) => letter.failedAt < before).length;
        if (page.length < MAX_DEAD_LETTER_PAGE) return total;
    }
}
