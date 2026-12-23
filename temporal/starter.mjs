import { Client, Connection } from '@temporalio/client';
import { loadClientConnectConfig } from '@temporalio/envconfig';

const taskQueue = 'nickbee-chat-turn';
const { connectionOptions, namespace } = loadClientConnectConfig();
const client = new Client({ connection: await Connection.connect(connectionOptions), namespace });

const input = {
  messages: [{ role: 'user', text: process.argv[2] || 'Εξήγησέ μου σύντομα τον νόμο του Ohm.' }],
  useSearchGrounding: false,
  mode: 'general',
};

const result = await client.workflow.execute('chatTurnWorkflow', {
  taskQueue,
  workflowId: `chat-turn-${Date.now()}`,
  args: [input],
});

console.log('Workflow result:');
console.log(JSON.stringify(result, null, 2));
