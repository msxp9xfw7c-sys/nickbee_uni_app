import { NativeConnection, Worker } from '@temporalio/worker';
import { loadClientConnectConfig } from '@temporalio/envconfig';
import { fileURLToPath } from 'node:url';
import * as activities from './activities.mjs';

export const taskQueue = 'nickbee-chat-turn';

const { connectionOptions, namespace } = loadClientConnectConfig();
const worker = await Worker.create({
  connection: await NativeConnection.connect(connectionOptions),
  namespace,
  taskQueue,
  workflowsPath: fileURLToPath(new URL('./workflows.mjs', import.meta.url)),
  activities,
});

console.log(`Temporal worker is listening on task queue "${taskQueue}" in namespace "${namespace}".`);
await worker.run();
