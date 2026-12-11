FROM python:3.12-slim-trixie
RUN apt-get update && apt-get install -y --no-install-recommends ffmpeg \
    && rm -rf /var/lib/apt/lists/*
WORKDIR /worker
COPY requirements.txt .
RUN pip install --no-cache-dir --index-url https://download.pytorch.org/whl/cpu torch==2.8.0 torchaudio==2.8.0 torchvision==0.23.0 \
    && pip install --no-cache-dir -r requirements.txt
COPY worker.py audio_features.py muq_backend.py text_normalization.py ./
CMD ["python", "worker.py"]
