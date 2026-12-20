import os
import struct

import numpy as np
from fastapi import FastAPI, File, UploadFile, WebSocket, WebSocketDisconnect
from fastapi.middleware.cors import CORSMiddleware

try:
    from openwakeword.model import Model
except Exception:
    Model = None

try:
    from faster_whisper import WhisperModel
except Exception:
    WhisperModel = None


app = FastAPI()
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_methods=["*"],
    allow_headers=["*"],
)

wake_model = None
whisper_model = None


@app.on_event("startup")
async def load_models():
    global wake_model, whisper_model
    if Model is not None:
        wake_model = Model(wakeword_models=[os.getenv("WAKE_MODEL", "hey_jarvis")])
    if WhisperModel is not None:
        whisper_model = WhisperModel(
            os.getenv("WHISPER_MODEL", "base"),
            device=os.getenv("WHISPER_DEVICE", "cpu"),
            compute_type=os.getenv("WHISPER_COMPUTE_TYPE", "int8"),
            local_files_only=True,
        )


@app.get("/health")
async def health():
    return {
        "wakeReady": wake_model is not None,
        "transcriptionReady": whisper_model is not None,
    }


@app.websocket("/ws/wake")
async def wake_socket(websocket: WebSocket):
    await websocket.accept()
    if wake_model is None:
        await websocket.send_json({"error": "Wake model unavailable"})
        await websocket.close()
        return
    try:
        threshold = float(websocket.query_params.get("threshold", os.getenv("WAKE_THRESHOLD", "0.5")))
        threshold = max(0.0, min(1.0, threshold))
        while True:
            payload = await websocket.receive_bytes()
            if len(payload) % 2 != 0:
                continue
            samples = np.asarray(struct.unpack(f"<{len(payload) // 2}h", payload), dtype=np.int16)
            predictions = wake_model.predict(samples.astype(np.float32))
            score = float(next((value for key, value in predictions.items() if "hey_jarvis" in key.lower()), 0.0))
            if score >= threshold:
                await websocket.send_json({"detected": True, "score": score})
    except (WebSocketDisconnect, RuntimeError):
        return


@app.post("/v1/transcribe")
async def transcribe(file: UploadFile = File(...), language: str = "en"):
    if whisper_model is None:
        return {"error": "Local transcription model unavailable"}
    import tempfile

    suffix = os.path.splitext(file.filename or "audio.webm")[1] or ".webm"
    with tempfile.NamedTemporaryFile(suffix=suffix, delete=False) as audio:
        audio.write(await file.read())
        audio_path = audio.name
    try:
        segments, _ = whisper_model.transcribe(audio_path, language=language, vad_filter=True)
        return {"text": "".join(segment.text for segment in segments).strip()}
    finally:
        os.unlink(audio_path)
