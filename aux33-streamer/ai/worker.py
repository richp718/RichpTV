"""AUX33 AI helper: turns speech into text with word timings (for captions and finding best moments).

The same program runs:
  * on the Synology NAS (inside Docker, using the processor - slower), and
  * on the Windows PC with the RTX 3060 (using the graphics card - much faster).

The AUX33 app sends it the sound of a clip or recording and gets the words back.
Settings come from environment variables:
  MODEL      speech model size: tiny.en, base.en, small.en, medium.en, large-v3 (default: base.en on
             a processor, small.en on a graphics card)
  DEVICE     auto (default), cpu or cuda
  THREADS    processor threads to use (default 2)
  PORT       default 8765
  TOKEN      optional password the app must send
  MODELS_DIR where downloaded models are kept
"""
import json
import os
import sys
import tempfile
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, urlparse

# On Windows the NVIDIA libraries installed with pip live inside the Python folder: make them findable.
if os.name == "nt":
    import site
    for base in site.getsitepackages() + [site.getusersitepackages()]:
        for sub in ("nvidia/cublas/bin", "nvidia/cudnn/bin", "nvidia/cuda_nvrtc/bin"):
            d = os.path.join(base, sub)
            if os.path.isdir(d):
                os.add_dll_directory(d)
                os.environ["PATH"] = d + os.pathsep + os.environ.get("PATH", "")

from faster_whisper import WhisperModel  # noqa: E402

PORT = int(os.environ.get("PORT", "8765"))
TOKEN = os.environ.get("TOKEN", "")
THREADS = int(os.environ.get("THREADS", "2"))
MODELS_DIR = os.environ.get("MODELS_DIR") or os.path.join(os.path.expanduser("~"), ".aux33-models")
WANT_DEVICE = os.environ.get("DEVICE", "auto")

lock = threading.Lock()  # one job at a time
state = {"device": None, "model": None, "busy": False, "jobs": 0, "started": time.time()}
model = None


def log(*a):
    print(time.strftime("[%I:%M:%S %p]"), *a, flush=True)


def load_model():
    global model
    attempts = []
    if WANT_DEVICE in ("auto", "cuda"):
        attempts.append(("cuda", "float16", os.environ.get("MODEL", "small.en")))
    if WANT_DEVICE in ("auto", "cpu"):
        attempts.append(("cpu", "int8", os.environ.get("MODEL", "base.en")))
    for device, compute, name in attempts:
        try:
            log(f"loading speech model {name} on {device} (first time downloads it, please wait)...")
            m = WhisperModel(name, device=device, compute_type=compute, cpu_threads=THREADS, download_root=MODELS_DIR)
            if device == "cuda":  # make sure the graphics card really works before trusting it
                list(m.transcribe(silence_file(), beam_size=1)[0])
            model = m
            state.update(device=device, model=name)
            log(f"ready: {name} on {device}")
            return
        except Exception as e:  # noqa: BLE001
            log(f"could not use {device}: {e}")
    raise SystemExit("No way to run the speech model on this computer.")


def silence_file():
    import wave
    path = os.path.join(tempfile.gettempdir(), "aux33-silence.wav")
    if not os.path.exists(path):
        with wave.open(path, "wb") as w:
            w.setnchannels(1); w.setsampwidth(2); w.setframerate(16000)
            w.writeframes(b"\0\0" * 16000)
    return path


def transcribe(path, language):
    segments, info = model.transcribe(path, language=language or None, beam_size=5 if state["device"] == "cuda" else 1,
                                      word_timestamps=True, vad_filter=True)
    out = []
    for s in segments:
        out.append({
            "start": round(s.start, 2), "end": round(s.end, 2), "text": s.text.strip(),
            "words": [{"start": round(w.start, 2), "end": round(w.end, 2), "word": w.word.strip()} for w in (s.words or [])],
        })
    return {"language": info.language, "duration": round(info.duration, 2), "segments": out,
            "engine": f"{state['model']} on {'graphics card' if state['device'] == 'cuda' else 'processor'}"}


class Handler(BaseHTTPRequestHandler):
    def send_json(self, code, obj):
        body = json.dumps(obj).encode()
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def authorised(self):
        return not TOKEN or self.headers.get("X-Worker-Token", "") == TOKEN

    def do_GET(self):
        if urlparse(self.path).path == "/health":
            if not self.authorised():
                return self.send_json(401, {"error": "wrong token"})
            return self.send_json(200, {"ok": True, **state})
        self.send_json(404, {"error": "not found"})

    def do_POST(self):
        u = urlparse(self.path)
        if u.path != "/transcribe":
            return self.send_json(404, {"error": "not found"})
        if not self.authorised():
            return self.send_json(401, {"error": "wrong token"})
        n = int(self.headers.get("Content-Length", "0"))
        if n <= 0:
            return self.send_json(400, {"error": "no audio"})
        lang = parse_qs(u.query).get("language", ["en"])[0]
        fd, path = tempfile.mkstemp(suffix=".audio")
        try:
            with os.fdopen(fd, "wb") as f:
                left = n
                while left > 0:
                    chunk = self.rfile.read(min(left, 1 << 20))
                    if not chunk:
                        break
                    f.write(chunk)
                    left -= len(chunk)
            with lock:
                state["busy"] = True
                t0 = time.time()
                try:
                    result = transcribe(path, lang)
                finally:
                    state["busy"] = False
                state["jobs"] += 1
                log(f"transcribed {result['duration']:.0f}s of audio in {time.time() - t0:.0f}s")
            self.send_json(200, result)
        except Exception as e:  # noqa: BLE001
            log("error:", e)
            self.send_json(500, {"error": str(e)})
        finally:
            try:
                os.unlink(path)
            except OSError:
                pass

    def log_message(self, *a):
        pass


if __name__ == "__main__":
    if os.name != "nt" and os.environ.get("LOW_PRIORITY", "1") == "1":
        try:
            os.nice(15)  # never slow down the live stream
        except OSError:
            pass
    load_model()
    log(f"AUX33 AI helper listening on port {PORT}")
    ThreadingHTTPServer(("0.0.0.0", PORT), Handler).serve_forever()
