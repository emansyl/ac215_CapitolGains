# Gemma 3 served by Ollama, for Cloud Run (CPU only).
# Gemma is subject to the Gemma Terms of Use: https://ai.google.dev/gemma/terms
ARG OLLAMA_VERSION=0.40.2

# Stage 1: download the model at build time so containers start without pulling ~800 MB on every cold start.
FROM ollama/ollama:${OLLAMA_VERSION} AS ollama
ARG MODEL=gemma3:1b
# Must match the CPUs the container gets (Cloud Run --cpu). Ollama otherwise starts one thread per
# host core, and on a CPU-capped container those extra threads make generation ~10x slower.
ARG NUM_THREAD=4
ENV OLLAMA_MODELS=/models
RUN ollama serve & sleep 5 && ollama pull ${MODEL} \
    && printf 'FROM %s\nPARAMETER num_thread %s\n' "${MODEL}" "${NUM_THREAD}" > /tmp/Modelfile \
    && ollama create ${MODEL} -f /tmp/Modelfile
# Drop the NVIDIA GPU libraries (~3.6 GB); Cloud Run CPU instances never use them.
RUN rm -rf /usr/lib/ollama/cuda_* /usr/lib/ollama/rocm* /usr/lib/ollama/vulkan*

# Stage 2: a clean Ubuntu (same base Ollama uses) with just the Ollama binary, CPU libraries, and the model.
FROM ubuntu:24.04
ARG MODEL=gemma3:1b
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates && rm -rf /var/lib/apt/lists/*
COPY --from=ollama /usr/bin/ollama /usr/bin/ollama
COPY --from=ollama /usr/lib/ollama /usr/lib/ollama
COPY --from=ollama /models /models

ENV OLLAMA_HOST=0.0.0.0:8080 \
    OLLAMA_MODELS=/models \
    OLLAMA_KEEP_ALIVE=-1 \
    OLLAMA_NUM_PARALLEL=4 \
    MODEL=${MODEL}

EXPOSE 8080
ENTRYPOINT ["ollama", "serve"]
