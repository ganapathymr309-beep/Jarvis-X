# Voice verification

## Automated checks

- `npm run build`
- `npx tsx --test server/test/config.test.ts server/test/frontend-stream.test.ts`
- `curl.exe http://127.0.0.1:8765/health`

The local voice service reports `wakeReady` and `transcriptionReady` only after both runtimes load successfully.

## Local voice service

1. Install Python dependencies: `python -m pip install -r server\requirements.txt`
2. Start/download: `npm run voice:download`, then `npm run voice:local`
3. Start JARVIS: `npm run dev:full`
4. Enable wake-word listening and grant microphone permission.

## Browser/hardware matrix

Verify in supported and unsupported browsers:

- permission grant, denial, and revoke
- no device, disconnected device, permission after disconnect
- default and selected microphone
- browser Speech Recognition supported/unsupported
- local Whisper fallback with unsupported recognition
- wake phrase, near miss, noise, and repeated detections
- continuous conversation and tab visibility

Record browser, OS, microphone, expected result, actual result, and date. Do not mark a row passed without evidence.

## Sensitive-action/security matrix

Verify existing authentication/PIN and approval flows for:

- unauthorized sensitive voice commands
- PIN verification success/failure
- session expiry and relock
- destructive-action confirmation and cancellation
- microphone disable and permission revoke
- private memory access
- voice recognition is not treated as identity

These checks require an interactive app session and must remain manual or be covered by end-to-end automation with test accounts.
