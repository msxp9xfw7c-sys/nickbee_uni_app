import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { TestWorkflowEnvironment } from '@temporalio/testing';
import { Worker } from '@temporalio/worker';

const taskQueue = 'nickbee-chat-turn';

test('chatTurnWorkflow completes after one activity fails once and is retried', async () => {
  const env = await TestWorkflowEnvironment.createLocal({
    server: {
      executable: { type: 'cached-download', version: 'v1.10.1' },
      startupTimeout: '1 minute',
    },
  });
  try {
    let instructionCalls = 0;
    let chatCalls = 0;
    const activities = {
      async buildSystemInstruction() {
        instructionCalls += 1;
        return 'stand-in system instruction';
      },
      async runGeminiChatTurn(input) {
        chatCalls += 1;
        if (chatCalls === 1) throw new Error('stand-in transient failure');
        return {
          text: `stand-in reply to: ${input.messages[0].text}`,
          modelUsed: 'stand-in-model',
          groundingSources: [],
        };
      },
    };
    const worker = await Worker.create({
      connection: env.nativeConnection,
      taskQueue,
      workflowsPath: fileURLToPath(new URL('./workflows.mjs', import.meta.url)),
      activities,
    });
    const result = await worker.runUntil(
      env.client.workflow.execute('chatTurnWorkflow', {
        taskQueue,
        workflowId: 'chat-turn-check',
        args: [
          {
            messages: [{ role: 'user', text: 'Δοκιμαστική ερώτηση' }],
            mode: 'general',
            useSearchGrounding: false,
          },
        ],
      }),
    );
    assert.equal(instructionCalls, 1);
    assert.equal(chatCalls, 2);
    assert.equal(result.text, 'stand-in reply to: Δοκιμαστική ερώτηση');
    assert.equal(result.systemInstructionLength, 'stand-in system instruction'.length);
  } finally {
    await env.teardown();
  }
});
