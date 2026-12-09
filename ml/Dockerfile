# Scoring service (FastAPI). Per-machine models trained through POST /train are written to /app/ml/models (a volume).
# Docker fills a named volume from the image only when the volume is new, so the models shipped in the image are kept
# in /app/ml/shipped-models too and copied into the volume at every start when missing or newer (service/seed_models.py).
FROM python:3.11-slim
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1
WORKDIR /app/ml
COPY requirements-service.txt ./
RUN pip install --no-cache-dir -r requirements-service.txt
COPY predict_twin_ml ./predict_twin_ml
COPY service ./service
COPY models ./models
COPY models ./shipped-models
RUN useradd -m scorer && chown -R scorer /app
USER scorer
EXPOSE 8000
HEALTHCHECK --interval=10s --timeout=3s --retries=12 CMD python -c "import urllib.request; urllib.request.urlopen('http://127.0.0.1:8000/health')"
# WEB_CONCURRENCY (SCORER_WORKERS in .env) sets the number of uvicorn worker processes
CMD ["sh", "-c", "python -m service.seed_models && exec uvicorn service.app:app --host 0.0.0.0 --port 8000"]
