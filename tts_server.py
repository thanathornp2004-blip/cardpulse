#!/usr/bin/env python3
"""LingoRead Local Neural AI TTS Server (Microsoft Edge Neural TTS — Free, No API Key)."""

import asyncio
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
from urllib.parse import urlparse

import edge_tts

HOST = "127.0.0.1"
PORT = 8767
VOICE = "en-US-AvaNeural"
RATE = "-6%"
PITCH = "-2Hz"

_CACHE = {}
MAX_CACHE = 200


async def _synth(text: str, voice: str = VOICE, rate: str = RATE, pitch: str = PITCH) -> bytes:
    communicate = edge_tts.Communicate(text, voice=voice, rate=rate, pitch=pitch)
    chunks = []
    async for chunk in communicate.stream():
        if chunk["type"] == "audio":
            chunks.append(chunk["data"])
    return b"".join(chunks)


class TTSHandler(BaseHTTPRequestHandler):
    def log_message(self, format, *args):
        pass  # Keep stdout clean

    def _cors(self):
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Methods", "POST, GET, OPTIONS")
        self.send_header("Access-Control-Allow-Headers", "Content-Type")

    def do_OPTIONS(self):
        self.send_response(204)
        self._cors()
        self.end_headers()

    def do_GET(self):
        if urlparse(self.path).path == "/health":
            self.send_response(200)
            self._cors()
            self.send_header("Content-Type", "application/json")
            self.end_headers()
            self.wfile.write(json.dumps({"ok": True, "voice": VOICE}).encode())
            return
        self.send_response(404)
        self.end_headers()

    def do_POST(self):
        if urlparse(self.path).path != "/tts":
            self.send_response(404)
            self.end_headers()
            return

        try:
            length = int(self.headers.get("Content-Length", "0"))
            raw = self.rfile.read(length)
            body = json.loads(raw.decode("utf-8"))
            text = str(body.get("text", "")).strip()
            if not text:
                raise ValueError("Empty text")

            voice = str(body.get("voice") or VOICE)
            cache_key = (voice, text.lower())

            audio_bytes = _CACHE.get(cache_key)
            if audio_bytes is None:
                audio_bytes = asyncio.run(_synth(text, voice=voice))
                if len(_CACHE) >= MAX_CACHE:
                    _CACHE.pop(next(iter(_CACHE)))
                _CACHE[cache_key] = audio_bytes

            self.send_response(200)
            self._cors()
            self.send_header("Content-Type", "audio/mpeg")
            self.send_header("Content-Length", str(len(audio_bytes)))
            self.end_headers()
            self.wfile.write(audio_bytes)
        except Exception as exc:
            self.send_response(500)
            self._cors()
            self.send_header("Content-Type", "application/json")
            self.end_headers()
            self.wfile.write(json.dumps({"error": str(exc)}).encode())


if __name__ == "__main__":
    server = ThreadingHTTPServer((HOST, PORT), TTSHandler)
    print(f"LingoRead Neural TTS running on http://{HOST}:{PORT} (voice={VOICE})", flush=True)
    server.serve_forever()
