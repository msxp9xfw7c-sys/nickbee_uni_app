import { TestWorkflowEnvironment } from '@temporalio/testing';

// Development only: the local Temporal server keeps workflow history in memory.
const env = await TestWorkflowEnvironment.createLocal({
  server: {
    executable: { type: 'cached-download', version: 'v1.10.1' },
    startupTimeout: '1 minute',
    port: 7233,
    ui: true,
  },
});

console.log('Temporal server is running on localhost:7233');
console.log('Temporal Web UI: http://localhost:8233');

const shutdown = async () => {
  await env.teardown();
  process.exit();
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

setInterval(() => {}, 60_000);
