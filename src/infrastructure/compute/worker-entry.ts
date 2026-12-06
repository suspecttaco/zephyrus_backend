import { threadId } from "node:worker_threads";
import workerpool from "workerpool";
import { createComputeTasks } from "../../application/compute/index.js";
import { createDocumentRenderers } from "./documents/index.js";

workerpool.worker(createComputeTasks({ threadId, documents: createDocumentRenderers() }));
