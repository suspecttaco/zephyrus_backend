import { ack } from "../../src/application/job-queue.js";
import { runWorkerOrExit } from "../../src/infrastructure/queue/worker-process.js";

runWorkerOrExit({
    register: (worker) => {
        worker.register("echo", (job) => {
            console.log(`[test-worker] handled ${job.id} ${JSON.stringify(job.data)}`);
            return Promise.resolve(ack());
        });
    },
});
