# JARVIS AI

## Phase 2 implementation status

## Live weather workspace

- The backend exposes `GET /api/weather?city=<city>` and `GET /api/weather?latitude=<lat>&longitude=<lon>`.
- Weather and city geocoding use live Open-Meteo APIs; no API key is required for the current integration.
- Coordinate requests may use OpenStreetMap Nominatim for reverse geocoding; exact coordinates are not returned to the weather UI.
- The frontend includes a dedicated Weather workspace with browser geolocation and manual city search.
- Live geocoding and forecast availability were checked directly against Open-Meteo. Browser permission and end-to-end backend delivery still require manual verification.

- Cost-aware AUTO, Ollama, and Gemini routing is implemented.
- Registration, login, logout, HTTP-only sessions, password hashing, account preferences, and desktop device pairing endpoints are implemented.
- The account implementation uses a local SQLite store for development and a Neon/PostgreSQL migration is provided under `database/migrations/`.
- Pairing and allowlisted Windows action endpoints are implemented. The Node companion can request a pairing code and execute allowlisted actions locally.
- Browser push-to-talk and voice output remain implemented. Always-on wake-word listening and cloud TTS are not claimed as live capabilities.
- Spotify OAuth, real playback control, and WhatsApp private messaging are not implemented. WhatsApp click-to-chat and contact navigation require manual integration.

Commands:

```powershell
npm run dev:full
npm run build
npm run test:api
npm run test:agent
npm run test:quota
npm run migrate:postgres
npm run migrate:postgres -- --dry-run
npm run migrate:sqlite-to-postgres -- --dry-run
npm run test:accounts
npm run companion:pair -- <6-digit-code>
```

JARVIS is a React/Vite interface backed by an Express API. Ollama is the default local AI provider; Gemini is available only when explicitly selected. Gemini requests are made by the backend with Google's official `@google/genai` SDK. The browser never receives `GEMINI_API_KEY`.

## JARVIS X upgrade plan and current scope

This is an incremental upgrade of the existing application; the existing routes, API, Gemini service, voice controls, task engine, tools, SQLite memory, Vision upload, and report workflow are retained.

1. **Audit the existing architecture** — complete. The frontend is a React/Vite single-page app with browser-local chat/session settings; the backend is Express with Gemini, a serial tool executor, specialized agents, approval gates, and SQLite-backed memory.
2. **Transform the command center UI** — implemented in this pass. The interface now has JARVIS X branding, collapsible keyboard-accessible navigation, responsive live telemetry sourced from `/api/status`, a layered CSS reactor with state-specific treatment, and typography/panel refinements. No new UI framework or animation dependency was added.
3. **Preserve and validate voice and mission state** — existing browser speech, mission planning, agent activity, approval, execution, and output flows remain connected to their actual app state. CSS motion reflects reported states; the particles are decorative and are not an audio waveform.
4. **Add specialist modules only with real integrations** — code intelligence, CSV/Excel analysis, screen capture, wake-word detection, desktop operations, email/calendar, IoT, and proactive background monitoring are not implemented. They are intentionally not presented as working controls. Mission pause/resume/cancel controls are now available at safe execution boundaries; authenticated accounts are not available.
5. **Validate the upgrade** — production build, existing API/agent tests, browser navigation, and narrow-screen layout are checked below or in the current implementation report. Gemini live calls still require a configured API key.

## AI provider selection

The chat provider picker defaults to **Ollama · local**. Install Ollama, start its local service, and pull the configured model (default `llama3.2:3b`) before chatting. Set `OLLAMA_BASE_URL` and `OLLAMA_MODEL` if your local setup differs. Ollama availability is reported as configured from settings; a request checks whether the service is actually reachable.

Select **Gemini · quota-limited** explicitly to use Gemini. The choice is pinned to each task; JARVIS never silently switches providers during an active task. Switching providers sends the browser's last 20 conversation turns as context, while provider-specific interaction IDs remain separate. Features that require Gemini-only Google Search or URL Context fail clearly with Ollama rather than switching providers.

## Local model intelligence

Open **Offline Intelligence** to inspect live Ollama inventory and `/api/ps` runner status, refresh installed models, view model metadata, and set a default or per-agent model preference. The page also reports the configured model, resource readings, recent model availability, and saved benchmark results. Preferences and model metadata are stored in the local SQLite model-management database under `data/`.

Model downloads require a manual tag entry, an explicit registry/disk/resource preflight, and a separate confirmation. The preflight contacts the Ollama Registry only when requested; a pull is serialized, reports Ollama's streamed progress, and does not fabricate a percentage when Ollama omits byte totals. A download does not load the model. Loading and benchmark actions check current installed/running models and conservative memory estimates; Ollama determines actual CPU/GPU placement. The default `llama3.2:3b` model is protected from removal.

Benchmarks make nine real, sequential local inference requests and store their results. The UI shows job progress, allows cancellation, and compares completed results; benchmark-loaded models are unloaded afterward. Benchmarks consume time, RAM, and VRAM, and reject requests while another model runner is active. Resource figures are system-wide OS readings, not per-process attribution. `nvidia-smi` is required for NVIDIA VRAM telemetry.

## Configure Gemini

1. Copy `.env.example` to `.env` in the project root.
2. Set `GEMINI_API_KEY` in `.env` to a key from [Google AI Studio](https://aistudio.google.com/apikey). Keep `.env` private; it is git-ignored. Restart the backend after changing the key or model; configuration and the Gemini client are loaded at process startup. The status endpoint reports that a key is configured, not that it is valid or has quota.
3. Optionally set `GEMINI_MODEL`. The default is `gemini-4-hydrogen`.
4. Optionally set `GEMINI_VISION_MODEL` for image analysis. It defaults to `gemini-4-hydrogen`, a multimodal model; the backend uses the official `@google/genai` SDK.
5. Optionally set `FRONTEND_ORIGINS` to a comma-separated list of allowed browser origins.
6. Optionally set `JARVIS_APPROVED_DIRS` to semicolon-separated absolute directory paths on Windows. The default is only `data/approved-files`.
7. Gemini request limits default to `GEMINI_RPM=3`, `GEMINI_TPM=10000`, and `GEMINI_RPD=10`; configured values cannot exceed those ceilings. `GEMINI_QUOTA_TIME_ZONE` defaults to UTC and should match the quota day you want to enforce. `GEMINI_USAGE_DB_PATH` defaults to `data/gemini-usage.sqlite`.

Every Gemini provider attempt reserves capacity transactionally in SQLite immediately before the request. The persisted rolling-minute and quota-day counters include failed attempts and bounded 503 retries; `RESOURCE_EXHAUSTED` and other rate-limit errors are never retried automatically. A provider `Retry-After` blocks further calls for that model until the indicated time. The TPM guard uses a conservative character-based estimate plus the requested output-token budget; provider-side tool overhead and tokenization can differ. The guard prevents intentional over-admission, but only Google's account-level quota is authoritative.

Example `.env`:

```dotenv
PORT=3000
GEMINI_API_KEY=your_google_ai_studio_key
GEMINI_MODEL=gemini-4-hydrogen
GEMINI_VISION_MODEL=gemini-4-hydrogen
GEMINI_RPM=3
GEMINI_TPM=10000
GEMINI_RPD=10
GEMINI_QUOTA_TIME_ZONE=UTC
GEMINI_USAGE_DB_PATH=data/gemini-usage.sqlite
OLLAMA_BASE_URL=http://127.0.0.1:11434
OLLAMA_MODEL=llama3.2:3b
FRONTEND_ORIGINS=http://localhost:5173,http://127.0.0.1:5173
CHAT_RATE_LIMIT=20
JARVIS_APPROVED_DIRS=
JARVIS_PYTHON=python
```

On PowerShell, you can configure a key for the current terminal session instead of using `.env`:

```powershell
$env:GEMINI_API_KEY = "your_google_ai_studio_key"
$env:GEMINI_MODEL = "gemini-4-hydrogen"
npm run dev:full
```

The key is read only by the Node API. Do not use a `VITE_` prefix for secrets.

File access defaults to the dedicated `data/approved-files` folder. To approve additional locations, put their absolute paths in `JARVIS_APPROVED_DIRS`, separated by semicolons on Windows, for example:

```dotenv
JARVIS_APPROVED_DIRS=C:\Users\you\Documents\JARVIS-Approved;D:\ProjectReports
```

Only configure folders you intend JARVIS to search. Paths are not accepted from Gemini; the backend resolves tool file IDs under these configured roots.

## Run

Use Node.js 22.13 or newer. Persistent memory uses Node's built-in SQLite module (`node:sqlite`); some Node releases may emit its experimental-feature warning.

```sh
npm install
npm run dev:full
```

Vite runs on port `5173` and proxies `/api` to the backend at `127.0.0.1:3000`. Both development servers bind to loopback by default. To run separately, use `npm run dev:api` and `npm run dev`. Configure `VITE_API_PROXY_TARGET` if the backend is elsewhere. The backend can also be configured directly from the frontend Settings view.

## Voice interaction

- The microphone button uses the browser's Speech Recognition API when available. Grant microphone permission and use a supported browser; speech recognition may also depend on a browser-provided online service. Recognition errors and an empty/no-speech result are surfaced in the chat, and typed messages remain available.
- Successful microphone requests are transcribed and sent through the same `/api/agent/tasks` workflow as typed messages. By default, completed replies to voice requests are spoken automatically; use Settings to disable this, select a speech language or installed browser voice, and preview or stop speech.
- Voice preferences are stored in this browser. Continuous wake listening is opt-in in Settings and uses the local openWakeWord service over a loopback WebSocket after a successful health check and microphone permission grant. Browser-based continuous wake recognition is disabled.
- Speech settings include voice selection, speed, volume, mute, continuous conversation, microphone selection, listening timeout, wake sensitivity, and the fixed `Hey JARVIS` wake phrase.
- Text-to-speech uses browser speech synthesis. If unavailable, the response remains readable and the interface reports the playback failure.
- The local wake path requires `VITE_VOICE_WAKE_ENGINE=local`, loopback `VITE_VOICE_LOCAL_WAKE_URL`, and a running `npm run voice:local` service with its wake and transcription models ready. Local transcription uses the existing faster-whisper service, not Whisper.cpp; spoken replies still use browser speech synthesis, not Piper.
- Configured local wake and transcription endpoints are restricted to loopback addresses. Manual browser Speech Recognition remains a browser-service fallback and may use the network; use the local wake configuration for local transcription.
- Browser tabs pause wake listening while hidden. The Electron desktop runtime keeps the renderer alive while minimized and uses a system tray; it also supports explicit Windows startup opt-in.
- Offline/local wake hardware-device matrices and end-to-end sensitive-command/security tests require manual verification and must not be reported as complete solely from configuration.
- Run `npm run voice:download`, then `npm run voice:local` for the local openWakeWord/Faster-Whisper service. See [VOICE_VERIFICATION.md](VOICE_VERIFICATION.md) for the browser/hardware and security test matrix.
- A full voice-to-agent test requires microphone permission, a browser with Speech Recognition support, and a running Ollama service or an explicitly selected Gemini provider.

## Windows desktop runtime

- `npm run build` compiles the Electron main/preload files into `dist-electron/` and builds the React renderer into `dist/`.
- Run `npm run desktop` after a successful build to launch the secure Electron shell. The renderer has context isolation, Node integration disabled, and a sandbox; trusted main-process IPC is the only desktop bridge.
- The tray provides open, start/pause/resume voice, camera enable/disable, microphone/camera status, and Exit controls. Closing the window hides JARVIS to the tray when background mode is enabled; Exit terminates the process.
- The tray also provides microphone enable/disable, wake-word status, and a Show system status action. A single tray-icon click restores JARVIS.
- Only one JARVIS instance is allowed. A second launch restores the existing window instead of creating another one.
- System Permissions is a dedicated navigation section. It reports real desktop, microphone, wake, camera, application, filesystem, Chrome, background, and startup status.
- Desktop application launch uses validated application IDs. Folder and file access is restricted to the default Desktop/Documents/Downloads/Pictures/Videos roots plus explicitly approved folders.
- Applications has a dedicated allowlist UI. Built-in applications are detected from Windows executable locations/PATH. Custom applications require an absolute executable path selected by the user and can be edited or removed.
- Voice commands such as "Open Calculator", "Launch Chrome", "Start Visual Studio Code", and "Open Task Manager" route through the existing agent pipeline and the same allowlist registry.
- File search returns metadata only. Opening a file uses the associated Windows application. Private file contents are not uploaded by the file-search service.
- Files is a dedicated desktop section with approved-folder selection, filename/type/date filters, cancellable asynchronous search, open-file, and open-containing-folder actions.
- Desktop file search crosses a validated preload-to-main IPC bridge and uses the existing asynchronous approved-folder scanner. It searches only the current Windows user's Desktop/Documents/Downloads/Pictures/Videos plus user-approved folders; it does not expose filesystem APIs or send file contents to the renderer or AI.
- Search cancellation aborts the active scanner, and the local HTTP file-search route remains behind the personal-access PIN lock when configured.
- File search skips hidden/sensitive paths, `node_modules`, `.git`, `.venv`, `AppData`, and `__pycache__`. Symlinked files are allowed only when their canonical target remains inside an approved root.
- Opening PDF/DOCX/XLSX/PPTX/TXT/images uses the associated Windows application. Python files open in VS Code when available; otherwise the associated application is used.
- Chrome automation uses Playwright Core with the installed Chrome executable and a dedicated persistent profile. It can open URLs, read the active page, and search Google. Google anti-bot/security pages are reported as blocked; JARVIS does not bypass them.
- Startup registration and background mode are explicit user-controlled settings.
- `npm run test:desktop` tests the compiled preload bridge, IPC request validation, real temporary-folder metadata, error propagation, approved-root enforcement, and cancellation. `npm run test:all` runs it with the build, API, agent, and frontend suites; `npm run lint` runs the repository TypeScript checks.

For a clean Windows desktop run:

```powershell
npm install
npm run build
npm run desktop
```

Tray verification:

1. Launch `npm run desktop`.
2. Close the JARVIS window with the X button. The process should remain active and the window should disappear into the tray.
3. Click the JARVIS tray icon once to restore the window.
4. Open the tray menu and verify microphone, camera, and wake-word status labels.
5. Use Pause voice recognition, Resume voice recognition, Enable microphone, and Disable microphone. Verify the corresponding live UI and device status changes.
6. Use Enable camera and Disable camera. Verify the real camera preview starts/stops.
7. Use Show system status. The window should restore to the System Permissions section.
8. Launch `npm run desktop` again while JARVIS is running. A second window must not appear.
9. Use Exit JARVIS. Electron, the backend child process, browser automation, and the tray icon should terminate.

Application launcher verification:

1. Open **Applications** in JARVIS.
2. Confirm Chrome, VS Code, Calculator, Notepad, File Explorer, Task Manager, Windows Settings, Command Prompt, and Paint show detected/not-detected status.
3. Click Launch for each detected application and verify the real Windows window/process appears.
4. Say "Open Calculator", "Launch Chrome", "Start Visual Studio Code", or "Open Task Manager" after the wake phrase and verify the existing agent pipeline launches the requested application.
5. Select Add application, choose a Windows `.exe`, set a display name and ID, and verify it appears in the registry.
6. Edit the display name/path, test it, and remove it.
7. Mark an application as requiring elevation and confirm the Windows confirmation prompt before adding/changing it.

File access verification:

1. Open **Files**.
2. Select Desktop, Downloads, or Documents.
3. Search by partial filename and extension, such as `report` + `PDF`.
4. Change the modified-date filter and verify only matching files appear.
5. Open a PDF, DOCX, and Python file and verify the associated application/window.
6. Use Open containing folder for a result.
7. Start a large search and use Cancel search.
8. Try a missing filename and an inaccessible/unapproved path; verify the UI reports an error rather than returning fake results.
9. Say "Find Campus Care", "Find Python files on Desktop", or "Show recent PDFs in Downloads" after the wake phrase and verify the existing agent file-search pipeline.

The Windows microphone and camera permission prompts are controlled by Windows and Chromium. The local wake service must be started separately with `npm run voice:local` after configuring the loopback wake/transcription URLs. No large speech model is downloaded automatically. Tray, microphone, camera, wake-word, and native application behavior still require manual validation on the target Windows hardware.

## Provider and conversation behavior

- The API uses the official `@google/genai` SDK and the Interactions API. `GEMINI_MODEL` controls the model on the server.
- Gemini uses a provider-specific interaction ID for multi-turn context. On a provider switch, recent local conversation turns are sent as explicit context; Ollama receives conversation messages directly and cannot reuse Gemini interaction IDs. **Google stores interaction records according to its Gemini API retention policy**. Clearing browser history starts a new conversation but does not delete existing Google-side records.
- `GET /api/status` reports provider configuration and Gemini's local daily/rolling usage counters. “Configured” means settings are present; only an actual request verifies provider connectivity.
- `POST /api/chat` accepts `{ "sessionId": "...", "message": "...", "provider": "ollama", "conversationHistory": [] }`; omitted `provider` defaults to Ollama. Gemini requests may also include a provider-specific `previousInteractionId`.
- The request body is validated, limited in size, and rate-limited. Provider authentication, quota, configuration, and connectivity failures return explicit JSON errors. Gemini quota responses include `Retry-After` when a reset time is known.

The selected provider is persisted with each agent task. Greetings and simple conversations bypass planning; more complex requests are planned and every step is validated against the backend's registered tool allowlist. It never executes model-generated code.

## JARVIS Vision

- Open **Vision**, select a PNG, JPEG, or WebP image up to 10 MB, and ask a question. The browser previews the image before sending it as a binary upload to `POST /api/vision/analyze`.
- **Capture shared screen** uses the browser's explicit screen-sharing prompt and captures a single frame only after you select a screen or window. The media stream is stopped immediately after capturing; there is no continuous screen monitoring. You can inspect/remove the preview before submitting it for analysis.
- The server checks the content type and image signature and applies a per-minute request limit. The current provider selection determines whether the image is sent to local Ollama or the official `@google/genai` Interactions API using `GEMINI_VISION_MODEL`.
- Images are not written to JARVIS storage. With Gemini selected, Google API terms and retention apply; with Ollama selected, processing is sent to the configured local service. Analysis distinguishes visible details from likely explanations and does not claim to change files or operate the computer.
- Gemini image requests reserve the full local TPM budget conservatively because image token usage is model-dependent. Local Ollama requests do not consume Gemini quota.
- Camera capture is opt-in in Settings. The UI enumerates cameras, displays a real preview, releases tracks when disabled, and reports permission/device conflicts. MediaPipe gesture recognition is enabled separately and downloads its hand model only when gesture mode is turned on.

## Persistent memory

- Long-term memories are stored in `data/agent-memories.sqlite` using Node's built-in SQLite. Existing `data/agent-memories.json` records are imported once when the SQLite database is first created.
- Memory types include preferences, project details, conversation summaries, task summaries, and general context. JARVIS does not store every conversation automatically. Users can create/edit memories in **Memory**, explicitly approve writes, search saved memories, and confirm deletions.
- The Memory Agent uses SQLite keyword search and can retrieve completed task history for the current browser session. The Memory view can prepare a completed task summary for review; it is saved only after the user checks the consent box. Conversation summaries must likewise be explicitly entered or requested and approved.
- Credential-like values (API keys, passwords, tokens, private keys, and secrets) are rejected. Avoid storing sensitive personal information. A memory is scoped to the client-provided browser session ID, not an authenticated user account; this prototype is not suitable for multi-user production without authentication and stronger session isolation.
- The SQLite database is local to the JARVIS server and is excluded from source control with the `data/` directory. Back it up separately if needed.

## Autonomous agent

- `POST /api/agent/tasks` starts a task and returns its initial persisted state. `GET /api/agent/tasks?sessionId=...` lists up to 20 tasks for that browser session; `GET /api/agent/tasks/:taskId?sessionId=...` returns one session-scoped task.
- The dashboard polls backend task state and shows the actual plan, current step, progress, recorded tool results/errors, and task activity. Missions lets you select a task to inspect its execution panel.
- Simple greetings and conversational openers use one direct response generation instead of invoking the task planner. Frontend task submissions include a request ID so HTTP retries return the already accepted task rather than starting it again.
- Mission Control can pause a planning/running task, resume a persisted paused task, or cancel a paused or approval-pending task. Pause and cancellation requests during an in-flight tool are applied only after that operation returns; the UI labels the request as pending and does not claim that active work stopped immediately. Paused missions survive server restarts; interrupted in-flight work is marked failed rather than replayed.
- The central orchestrator assigns each planned tool step to a registered specialist: Research, Productivity, Document, System, or Memory. Tool-to-agent ownership is checked before execution, and the Mission Control view reports each agent's real assignments, status, recent tool output, and failures. The selected provider remains fixed for the full task; Gemini-only search and URL Context tools require Gemini to be selected before the task begins. The shared engine currently executes steps serially; it does not claim parallel agent work.
- Registered tools include Gemini-grounded Google web search and retrieved-source web research, Wikipedia search, approved-directory file search/read, Markdown document creation, ReportLab PDF generation, session task management, reminder creation, arithmetic, and server time. Each tool has a validated input schema, structured result, verification step, and declared permission requirements.
- File search examines filenames only within `JARVIS_APPROVED_DIRS`; hidden and sensitive-looking files and symlinks are skipped. The default approved root is `data/approved-files`. File reading is limited to text/Markdown/CSV/JSON/YAML/HTML/XML/log files up to 256 KB and 12,000 characters. It requires explicit approval showing the exact content before sending that content to the selected provider. File paths are resolved and checked against the canonical approved root to prevent traversal and symlink escapes.
- Creating a PDF or Markdown document requires explicit approval. Generated files use unique IDs in `data/agent-artifacts`; no overwrite or delete tool is available. The UI exposes the real file result and download link.
- Task records and reminders are persisted in `data/agent-personal-data.json`, scoped to the current browser session ID. Reminders appear in the dashboard and are marked due by the backend, but this build does not send push notifications or run an OS-level alarm.
- Productivity tasks support low, normal, high, or urgent priority and optional ISO 8601 deadlines. These fields are persisted and surfaced in Task Manager.
- The Memory Agent searches approved SQLite memories and completed task conversations for the current browser session using keyword matching. A memory write pauses for explicit approval and credential-like content is rejected. Clearing browser chat history does not delete backend memories. This is not semantic search and does not search arbitrary raw browser history.
- The System Agent can use approved-directory file search/read and read-only server time. Desktop application launch and website opening are handled by the separate allowlisted Windows action registry.
- The tool execution history panel shows recorded operation status, result, timestamp, and errors. Multi-step plans can pass a prior result to a later step with a constrained reference such as `{{step-1.result.results.0.fileId}}`; unresolved or invalid references fail the task visibly.
- Task state is persisted in `data/agent-tasks.json`. It is scoped by a client-provided browser session ID, not user authentication; this is suitable for the hackathon demo, not a multi-user production deployment. Active tasks interrupted by a server restart are marked failed to avoid replaying side effects.
- Agent tasks use the selected provider; Gemini interactions continue through provider-specific interaction IDs, while Ollama receives the conversation history explicitly. A final response is generated from recorded tool results; output from the model is not treated as proof that a tool succeeded.
- Web search uses the Gemini API's Google Search grounding and requires a valid key/model with access to that feature. Search queries are sent to Google. The dedicated `web_research` tool follows grounded search with Gemini URL Context retrieval, and only returns claims linked to URLs with a successful retrieval status. It keeps retrieved-source findings separate from AI analysis and estimates; failed retrieval or unusable citations fail the task rather than produce a report. A research PDF plan passes the completed research result to `create_research_pdf` and pauses for approval before writing.
- All PDF tools use the fixed ReportLab renderer in `server/python/report_renderer.py`; model output is supplied as content, never executed. Sourced research reports include source links, a cross-source comparison table, estimates/assumptions, the report date, and page numbers. Research history and a source-grounded report preview are available in the Research view; the actual PDF download appears after approval and file verification.
- Install Python 3.9+ and the pinned-major ReportLab requirement before starting the API:

  ```powershell
  python -m pip install -r server\requirements.txt
  ```

  `JARVIS_PYTHON` defaults to `python`; set it to the desired Python executable if necessary. Set `GEMINI_API_KEY` in the backend environment, and use a Gemini model with Google Search and URL Context access. No additional search-provider API key is required. Without valid provider access, live research will fail explicitly and no sourced report will be generated.
- There is no arbitrary computer control or full-text file indexing in this version; specialist delegation is tool-based and serial.

## Validate

```sh
npm run build
npm run test:api
npm run test:agent
npm run test:quota
npm run test:gemini
```

The agent tests exercise registered tools independently and through an approved multi-agent fixture workflow, verify agent authorization and file path restrictions, and reload persisted task, reminder, and SQLite memory records. `test:quota` runs mocked quota-cap, deduplication, retry, provider-selection, and usage-statistics cases; it does not call Gemini. Fixture research validates the end-to-end orchestration and ReportLab PDF without claiming live search. `test:gemini` can make live provider requests when configured; do not run it for routine quota-safe verification.

## API reference

All routes are served by the Express API (default `http://127.0.0.1:3000`) and are proxied under `/api` by Vite. Successful JSON responses use the shapes described below; errors use `{ "error": { "code": "...", "message": "..." } }`. Request bodies are validated server-side. The API has no user authentication; session IDs are client-provided scoping values, not credentials.

| Method and path | Request | Result |
| --- | --- | --- |
| `GET /api/status?sessionId=...` | Session query parameter | Backend/provider/memory status, Gemini quota usage, session tasks, reminders, memories, approvals, tool history, and agent assignments. |
| `GET /api/ollama/models` | No request body | Live installed inventory, loaded runners, model preferences, saved benchmark results, and previously seen unavailable models. |
| `POST /api/ollama/models/preflight` | JSON: `model` | On-demand registry size estimate and current disk/RAM/VRAM checks; does not download. |
| `POST /api/ollama/models/pull` | JSON: `model`, `confirmedEstimateBytes`, `confirmed: true` | Starts a serialized, explicitly confirmed Ollama pull and returns a job ID; poll `GET /api/ollama/models/pull/:jobId` for actual streamed progress and final status. |
| `POST /api/ollama/preferences` | JSON: default model, auto-routing, keep-alive, and role assignments | Saves local routing preferences after checking that the default is installed. |
| `GET /api/ollama/models/:model/info` | Encoded model tag | Ollama model details. |
| `POST /api/ollama/models/:model/{load,unload,delete}` | No request body | Explicit lifecycle operation; removal protects the configured default and loaded models. |
| `POST /api/ollama/models/:model/benchmark` | JSON: `confirmed: true` | Starts a nine-test, sequential genuine local benchmark after resource checks; unloads models it loads. |
| `GET /api/ollama/benchmarks/:jobId` / `POST /api/ollama/benchmarks/:jobId/cancel` | Job ID | Polls real progress/results or cancels an active benchmark. |
| `POST /api/chat` | JSON: `sessionId`, non-empty `message`, optional `provider`, `previousInteractionId`, and `conversationHistory` | Selected provider's `reply`, `interactionId`, provider, and model. Omitted provider defaults to Ollama. Limited by `CHAT_RATE_LIMIT` per minute (default 20 per IP). |
| `POST /api/agent/tasks` | JSON: `sessionId`, non-empty `message`, optional `provider`, `conversationHistory`, `previousInteractionId`, and UUID `requestId` | `202` with the persisted task; reusing a request ID for the same session/message/provider returns the existing task. Planning and execution continue asynchronously. Limited to at most 10 starts per minute per IP. |
| `GET /api/agent/tasks?sessionId=...` | Session query parameter | Up to 20 session-scoped task records. |
| `GET /api/agent/tasks/:taskId?sessionId=...` | UUID task ID and session query parameter | One task belonging to that session, or `404`. |
| `POST /api/agent/tasks/:taskId/control` | JSON: `sessionId`, `action` (`pause`, `resume`, or `cancel`) | Updated task state; pause/cancel requests wait for the current tool operation to reach a safe boundary. |
| `POST /api/agent/tasks/:taskId/approval/:stepId` | JSON: `sessionId`, `action` (`approve` or `reject`) | Updated task after resolving a pending approval. |
| `GET /api/agent/artifacts/:artifactId` | UUID filename ending in `.pdf` or `.md`; add `?preview=true` for inline PDFs | Downloaded artifact or inline PDF preview. |
| `POST /api/vision/analyze?sessionId=...&question=...` | Raw PNG/JPEG/WebP body, matching `Content-Type`, at most 10 MB | Image `analysis` and selected vision `model`. Limited to 6 requests per minute per IP. |
| `GET /api/memories?sessionId=...` | Session query parameter | Up to 100 saved memories for that session. |
| `GET /api/memories/search?sessionId=...&query=...&limit=...` | Session, 2–200 character query, optional limit (1–50) | Matching saved memories. |
| `POST /api/memories` | JSON: `sessionId`, `content`, optional `tags` and `kind`, `consent: true` | `201` and the saved record. |
| `PATCH /api/memories/:memoryId` | JSON: `sessionId`, `content`, optional `tags` and `kind`, `consent: true` | Updated record belonging to that session. |
| `DELETE /api/memories/:memoryId` | JSON: `sessionId`, `consent: true` | `204` after deletion. |

`kind` is one of `preference`, `project`, `conversation_summary`, `task_summary`, or `context`. Invalid input returns `400`; missing configuration or unsupported provider features return an explicit service error. The API currently rate-limits chat, agent task starts, and image analysis; memory CRUD and status/list routes are not rate-limited.

## Known limitations and security notes

- This is a local hackathon prototype, not a production multi-user service. Development and preview servers bind to loopback by default. The API has no authentication or authorization identity; callers choose their own session ID. Do not change the bind address or expose it to untrusted networks; do not store sensitive personal information.
- `FRONTEND_ORIGINS` is a browser CORS control, not authentication. Run the app only on a trusted machine/network; add authenticated user sessions, CSRF protections, and per-user storage isolation before deployment.
- Credential detection in memory is pattern-based and cannot guarantee detection of every secret. Explicit consent does not make secrets safe to store.
- Gemini conversation, vision, and grounded web research require a valid key and model access. Live grounded research additionally requires the configured model to support Google Search and URL Context.
- Manual browser speech recognition can depend on its recognition service/network; local transcription requires the separately running faster-whisper service. Browser speech synthesis uses installed voices. Piper TTS and Whisper.cpp are not implemented.
- Continuous local wake requires an explicitly enabled local service and microphone permission. Browser tabs pause wake listening while hidden; Electron keeps the renderer alive while minimized, but wake-word hardware behavior requires manual Windows validation.
- Electron tray/background operation and camera preview/optional MediaPipe hand tracking are implemented. They remain off until explicitly enabled, and actual microphone, camera, and tray-device behavior requires manual Windows validation.
- Reminders are persisted records, not OS alarms or push notifications. The agent runs steps serially and does not provide arbitrary desktop control or shell execution. Mission controls cannot interrupt an already-running tool call; cancellation completes at the next safe step boundary.
- File access is restricted to configured approved directories, but approval and local filesystem access should still be treated as sensitive. Generated artifacts and application data are stored locally under `data/`.
- Memory search is keyword-based rather than semantic. Memory, task, and reminder ownership is scoped by a client-provided session ID, not an authenticated user.
- Model inventory and routing use live Ollama responses, but registry preflight requires internet access and only runs on request. Automatic internet connectivity detection/provider switching and local vector/document retrieval are not implemented. Embedding inventory is informational.
- Offline Intelligence reports installed Ollama models and available local metrics. Vector/document indexing and embedding retrieval are not configured; model inventory alone does not provide RAG. Network interfaces do not establish Internet connectivity, and automatic connectivity-based provider switching is not implemented. NVIDIA VRAM is reported only when `nvidia-smi` is available. The configured Ollama default remains `llama3.2:3b`.
- Node 22's built-in SQLite module may emit an experimental-feature warning. Back up `data/` independently if its contents matter.

## Hackathon demonstration workflow

1. Configure a valid `GEMINI_API_KEY`, install the Python dependency with `python -m pip install -r server\requirements.txt`, then start with `npm run dev:full`.
2. In AI Assistant, request: “Research three AI agriculture projects, compare their costs, and prepare a sourced PDF report.” Inspect the plan and research results in Mission Control; review the PDF content and explicitly approve its creation. Verify the download link and source references.
3. Use Task Manager to create a prioritized task and a future reminder. Confirm both appear in the dashboard; explain that reminders do not trigger notifications.
4. In Memory, enter a project fact, choose a category, check the consent box, and save it. Ask JARVIS to use that project context, then inspect and delete the saved record to demonstrate user control.
5. In Vision, upload a screenshot and ask JARVIS to describe visible errors. The result is a model analysis, not an executed fix.
6. If the browser supports Speech Recognition and grants microphone access, use push-to-talk, observe the transcript and agent task, then use stop-speaking or the text composer as a fallback. Do not describe the saved wake phrase as active detection.

## Integration audit test report

Audit run: 2026-12-16. `npm run build` passed. `npm run test:api` passed 9/9 tests, including the approval endpoint regression test. `npm run test:agent` passed 12/12 tests, including registered-tool execution, file restrictions, approval gates, PDF verification, multi-agent assignment, and SQLite persistence/reload. `npm run test:gemini` passed 3 invalid-key/provider-error tests; 3 live conversation, vision, and research tests were skipped because `GEMINI_API_KEY` was not configured. Total: 24 passed, 3 skipped, 0 failed.

JARVIS X UI pass: production build passed. Browser checks exercised all eight existing navigation sections, the expand/collapse control, and 320 px/375 px layouts with no horizontal overflow. Frontend and API health endpoints remained available. No Gemini key was present, so live provider functionality remains unverified.

The audit fixed two integration defects: the approval endpoint rejected the session ID required by the frontend, and a Vite port fallback caused proxied write requests to fail CORS. Both have regression/browser verification. The API and frontend now bind to loopback by default.

Browser smoke checks verified all eight navigation destinations, backend connectivity through the loopback proxy including a fallback port, responsive layout at a 375 px viewport without horizontal overflow, image preview and missing-key error handling, memory create/search/edit/delete, typed fallback error handling, and browser speech-synthesis start/stop controls. The browser's microphone permission was available, but its Speech Recognition service returned a network error; successful transcription and a spoken AI answer were therefore not verified in this environment. No live Gemini conversation, vision analysis, or web research was claimed.
#   J a r v i s - X 
 
 