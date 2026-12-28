# Build with a clean deploy/vps/stage.sh directory as context.
FROM node:22-bookworm-slim@sha256:3f85f6ebae3420802287ac84c5d8f12390b5b594d1348c23940151ea59a2e3e6 AS node
FROM python:3.11-slim-bookworm@sha256:868a6a1e674d0095a1d8b8c1521a647d7fe811ce10f30a25cad6ab056e921411
COPY --from=node /usr/local/bin/node /usr/local/bin/node
COPY Project/requirements.txt /app/Project/
RUN apt-get update && apt-get install -y --no-install-recommends libstdc++6 libatomic1 chromium-driver \
    && ln -s /usr/bin/chromium /usr/local/bin/google-chrome \
    && rm -rf /var/lib/apt/lists/* && node --version \
    && pip install --no-cache-dir --only-binary=:all: -r /app/Project/requirements.txt && pip check
COPY Project /app/Project
COPY dashboard /app/dashboard
COPY deploy/vps/job.py /app/deploy/vps/job.py
COPY BASE_REVISION /app/
ENV HOME=/work TZ=UTC SE_OFFLINE=true SE_AVOID_STATS=true
WORKDIR /work
USER 1000:1000
ENTRYPOINT ["/usr/local/bin/python", "-I", "-B", "-u", "/app/deploy/vps/job.py"]
