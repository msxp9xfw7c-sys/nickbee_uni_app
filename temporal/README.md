# Temporal workflow: AI chat turn

This folder wraps the app's AI study-chat turn as a Temporal workflow.
The procedure is the one `POST /api/chat` and `POST /api/chat/jobs` run in `server.ts`: build the study-mode system prompt, then call the AI model.

What Temporal does: When a step fails, Temporal retries it. When the process crashes, the workflow resumes from the last saved step instead of starting over. Temporal calls this durable execution, and it is open source (MIT).

## Plan: process steps as activities

Process: one AI study-chat turn (`server/gemini.ts`).

1. `buildSystemInstruction`: calls `buildChatSystemInstruction` from `server/gemini.ts`.
   Failure its retries absorb: any unexpected error while assembling the study-mode system prompt from the messages.
2. `runGeminiChatTurn`: calls `executeChatTurn` from `server/gemini.ts` (the real Google Gemini API call).
   Failure its retries absorb: transient network errors, HTTP 5xx / 503 high-demand responses, and 429 rate-limit responses.

The retry policy is 5 maximum attempts, starting at 1 second and doubling each time.

## What each file does

- `temporal/workflows.mjs`: the workflow `chatTurnWorkflow`. It calls the activities in order through `proxyActivities` with the retry policy. Workflow code is deterministic and does no network, file or database work.
- `temporal/activities.mjs`: the activities that call the app's existing functions in `server/gemini.ts`. The chat result is wrapped to keep the API key fingerprint out of workflow history.
- `temporal/worker.mjs`: the worker. It connects with `NativeConnection.connect` and `Worker.create`, and listens on task queue `nickbee-chat-turn`.
- `temporal/starter.mjs`: the starter. It creates a `Client` and starts one `chatTurnWorkflow`, then prints its result.
- `temporal/server.mjs`: starts a local Temporal server with its Web UI (development only, history is kept in memory).
- `temporal/check.mjs`: a test on a local Temporal server. It uses stand-in activities that call no real service; one fails once and is retried.

## How to run it

1. Start the local Temporal server and Web UI:

   ```bash
   npm run temporal:server
   ```

2. In a second terminal, start the worker:

   ```bash
   npm run temporal:worker
   ```

3. In a third terminal, start one workflow:

   ```bash
   npm run temporal:start
   ```

   `temporal:start` runs the real steps, including the real Google Gemini API call. It needs a configured Gemini API key (see `.env.example`) and makes a real request against your quota.

4. Open http://localhost:8233 to see each step, its result and any retries.

To run the test with stand-in activities instead:

```bash
npm run temporal:test
```

## Idempotency

The Google Gemini generate call does not take an idempotency key. If a retry repeats `runGeminiChatTurn`, the model call runs again and counts against the API quota. Nothing is charged twice by the app itself, and the app has no database write in this flow. Any future step that writes to an external service (for example, saving a session or sending a message) should pass an idempotency key, such as the workflow ID, so a retry does not repeat the side effect.

## Status

The app's own code is unchanged. The app does not use this workflow yet; it runs only when you start it with `temporal:start` (or your own client).

Learn more: https://learn.temporal.io/getting_started/typescript/
