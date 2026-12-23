import { proxyActivities } from '@temporalio/workflow';

const { buildSystemInstruction, runGeminiChatTurn } = proxyActivities({
  startToCloseTimeout: '3 minutes',
  retry: { initialInterval: '1 second', backoffCoefficient: 2, maximumAttempts: 5 },
});

export async function chatTurnWorkflow(input) {
  const systemInstruction = await buildSystemInstruction({
    messages: input.messages,
    systemInstruction: input.systemInstruction,
    mode: input.mode,
  });
  const result = await runGeminiChatTurn({
    messages: input.messages,
    model: input.model,
    useSearchGrounding: input.useSearchGrounding,
    apiIndex: input.apiIndex,
    apiKeyId: input.apiKeyId,
    mode: input.mode,
  });
  return { ...result, systemInstructionLength: systemInstruction.length };
}
