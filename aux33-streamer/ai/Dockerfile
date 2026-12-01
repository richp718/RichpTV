# AUX33 AI helper (speech to text) for the NAS / server. Runs on the processor, at low priority.
FROM python:3.12-slim-bookworm
# av is pinned: newer versions removed an option faster-whisper 1.2.1 still uses
RUN pip install --no-cache-dir faster-whisper==1.2.1 "av==14.2.0"
WORKDIR /ai
COPY worker.py .
ENV MODEL=base.en DEVICE=cpu THREADS=2 MODELS_DIR=/models PORT=8765 PYTHONUNBUFFERED=1
EXPOSE 8765
CMD ["python", "worker.py"]
