# nickbee University AI

## Local setup

Requirements: Node.js 20 or newer and npm. From the repository root:

```sh
npm install
npm run dev
```

`npm install` runs the existing `postinstall` production build. `npm run dev` starts the TypeScript Express server with Vite. For a production build and start, run `npm run build` and then `npm start`. The editable backend source is `server.ts`; the build generates `dist/server.cjs`. Do not edit the generated bundle directly.

The app can use the existing `GEMINI_API_KEY` / comma-separated `GEMINI_API_KEYS`, or encrypted API keys managed in the app. Configure values as environment variables in your local shell or deployment dashboard—never commit credentials or paste them into source code.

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

The whiteboard output uses a strict `whiteboard` JSON code block with color-coded `kind` values (`idea`, `formula`, `step`, `warning`, `result`). The UI validates step and diagram data before rendering; it never injects model-provided raw SVG. Students can ask a question or submit their own continuation at the selected step, and the reply is inserted into the local board as a follow-up step while the full exchange remains in chat history.

No extra frontend packages are required. The app already uses browser-native speech recognition/speech synthesis where supported, local browser storage for notes and Vite/Express for the application.

## Privacy notes

Study mode is sent as a small validated value with the chat request. Provider credentials remain server-side. Local notes are saved in this browser's `localStorage`; they are not sent to the server unless copied into a chat message. Voice input/output depends on browser support and permissions. Camera capture uses the browser's file input and requires the device/browser to support capture.
