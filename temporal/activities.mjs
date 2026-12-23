import 'dotenv/config';
import { buildChatSystemInstruction, executeChatTurn } from '../server/gemini.ts';

export async function buildSystemInstruction({ messages, systemInstruction, mode }) {
  return buildChatSystemInstruction({ messages, systemInstruction, mode });
}

export async function runGeminiChatTurn({ messages, systemInstruction, model, useSearchGrounding, apiIndex, apiKeyId, mode }) {
  const result = await executeChatTurn({
    messages,
    systemInstruction,
    model,
    useSearchGrounding: Boolean(useSearchGrounding),
    apiIndex,
    apiKeyId,
    mode,
  });
  // Temporal saves activity results in workflow history; leave the API key fingerprint out.
  return {
    text: result.text,
    modelUsed: result.modelUsed,
    apiIndex: result.apiIndex,
    keySwitched: result.keySwitched,
    groundingSources: result.groundingSources,
  };
}
