# nickbee University AI

## Local setup

Requirements: Node.js 20 or newer and npm. From the repository root:

```sh
npm install
npm run dev
```

`npm install` runs the existing `postinstall` production build. `npm run dev` starts the TypeScript Express server with Vite. For a production build and start, run `npm run build` and then `npm start`. The editable backend source is `server.ts`; the build generates `dist/server.cjs`. Do not edit the generated bundle directly.

The app can use the existing `GEMINI_API_KEY` / comma-separated `GEMINI_API_KEYS`, or encrypted API keys managed in the app. Configure values as environment variables in your local shell or deployment dashboard—never commit credentials or paste them into source code.

## Local Ollama

Install and start Ollama on the same machine as the app server, then download the model:

```sh
ollama pull gemma3:4b
ollama serve
```

In the chat model selector choose **Τοπικό Ollama · gemma3:4b**. The server calls Ollama's non-streaming chat API at `http://localhost:11434`; set `OLLAMA_BASE_URL` only if Ollama listens at another address. Gemini remains available and continues to use its existing API keys. Ollama does not provide Google Search grounding, so disable that option while using the local model. For the board, the server sends `format: "json"` and a larger context, so the model returns complete JSON. You can change it with `OLLAMA_NUM_CTX` (default 8192), `OLLAMA_NUM_PREDICT` (default 2048) and `OLLAMA_KEEP_ALIVE` (default 30m).

## Render deployment

Create a Render **Web Service** for this repository. The included `render.yaml` uses `npm install` as its build command and `npm start` to run the production server. Set the following in the Render service's **Environment** settings:

- `NODE_ENV=production`
- At least one Gemini credential using `GEMINI_API_KEY`, `GEMINI_API_KEYS`, or the role-key variables below.
- Optionally set `GOOGLE_RPM_LIMIT`, `GOOGLE_RPD_LIMIT`, and `GOOGLE_DAILY_LIMIT` to tune quota settings.

The server-side router uses these server-only variables. Keys `GEMINI_KEY_1` through `GEMINI_KEY_8` use the `gemini-3.6-flash` model:

| Environment variable | Preferred study mode |
| --- | --- |
| `GEMINI_KEY_1` | General |
| `GEMINI_KEY_2` | Math and physics |
| `GEMINI_KEY_3` | Whiteboard |
| `GEMINI_KEY_4` | Vision |
| `GEMINI_KEY_5` | Quiz |
| `GEMINI_KEY_6` | Coding |
| `GEMINI_KEY_7` | First fallback |
| `GEMINI_KEY_8` | Second fallback |

Add credentials through Render's dashboard; do not include their values in `render.yaml` or commit a local `.env` file. The repository already ignores `.env*`. For local testing, set the same variable names in a local `.env`. Rate-limited, exhausted, or unreachable role keys are skipped for that request, then fallback keys 7 and 8 and the app's existing configured/stored key pool are tried. The request keeps the existing conversation history, removes empty turns, and ensures Gemini contents end on a user turn. Gemini requests omit temperature, top-p, and top-k settings.

### Interactive step-by-step board

Use **Πίνακας Βήμα-Βήμα** beside the study-mode selector to activate the structured board and open its study panel; no manual mode change is needed. Ask a question in the chat or use the panel's follow-up field. Gemini and local Ollama use the same validated JSON format. The board animates its writing, can speak with a Greek browser voice when available, and includes pause, replay, mute, step navigation, emphasis, simplification, notes, and optional concept diagrams. Raw math and common chemical formulas are formatted in chat, board, and quiz content. Response-time estimates appear only after five sufficiently consistent local measurements for the same selected model, mode, and request-size band.

The whiteboard output uses a strict `whiteboard` JSON code block with color-coded `kind` values (`idea`, `formula`, `step`, `warning`, `result`). The UI validates step and diagram data before rendering; it never injects model-provided raw SVG. Students can ask a question or submit their own continuation at the selected step, and the reply is inserted into the local board as a follow-up step while the full exchange remains in chat history.

No extra frontend packages are required. The app already uses browser-native speech recognition/speech synthesis where supported, local browser storage for notes and Vite/Express for the application.

## Secret key and vault

`secret.key` encrypts the app vault (`.enc` files: stored API keys and session logs). It is a local secret and is **not** in the repository. The server creates a new key on first start if the file is missing. To use existing `.enc` files, download your old key from the backup and upload it again in the vault panel, or place the file next to `server.ts` before start.

`secret.key`, `vault/`, and `*.enc` are in `.gitignore`. Keep a private backup of your key. If you lose it, the existing `.enc` files cannot be decrypted.

If the key was ever committed, treat it as public: generate a new key in the vault panel, then re-add your API keys.

## Privacy notes

Study mode is sent as a small validated value with the chat request. Provider credentials remain server-side. The vault directory holds encrypted files and stays outside Git. Local notes are saved in this browser's `localStorage`; they are not sent to the server unless copied into a chat message. Voice input/output depends on browser support and permissions. Camera capture uses the browser's file input and requires the device/browser to support capture.
