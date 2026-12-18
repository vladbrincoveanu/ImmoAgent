#!/bin/bash
# Token Speed Benchmark — curl-based, model-agnostic
# Usage: ./token_benchmark.sh [PROVIDER] [MODEL]
#
# Set FIREWORKS_API_KEY or MINIMAX_API_KEY in the environment.
#
# Examples:
#   ./token_benchmark.sh fireworks "accounts/fireworks/routers/kimi-k2p5-turbo"
#   ./token_benchmark.sh minimax "MiniMax-M3"
#   ./token_benchmark.sh  # uses defaults: fireworks + kimi-k2p5-turbo

set +x
set -eo pipefail

if (( $# > 2 )); then
    echo "Use FIREWORKS_API_KEY or MINIMAX_API_KEY instead of a key argument." >&2
    exit 1
fi

PROVIDER="${1:-fireworks}"
MAX_TOKENS=500
PROMPT="Write exactly 400 words about distributed systems architecture. Be detailed and technical."

case "$PROVIDER" in
  fireworks)
    BASE_URL="https://api.fireworks.ai/inference"
    MODEL="${2:-accounts/fireworks/routers/kimi-k2p5-turbo}"
    API_KEY="${FIREWORKS_API_KEY:?Set FIREWORKS_API_KEY in the environment}"
    ;;
  minimax)
    BASE_URL="https://api.minimax.io"
    MODEL="${2:-MiniMax-M3}"
    API_KEY="${MINIMAX_API_KEY:?Set MINIMAX_API_KEY in the environment}"
    ;;
  *)
    echo "Unknown provider: $PROVIDER"
    echo "Supported: fireworks, minimax"
    exit 1
    ;;
esac

unset FIREWORKS_API_KEY MINIMAX_API_KEY
export -n API_KEY
if [[ "$API_KEY" == *$'\n'* || "$API_KEY" == *$'\r'* ]]; then
    echo "API key must be a single line." >&2
    exit 1
fi

# Read the header from stdin to keep it out of curl's process arguments.
api_curl() {
    printf 'Authorization: Bearer %s\n' "$API_KEY" | curl -q -H @- "$@"
}

echo "=========================================="
echo "Token Speed Benchmark"
echo "=========================================="
echo "Provider:   $PROVIDER"
echo "Model:      $MODEL"
echo "Base URL:   $BASE_URL"
echo "Max Tokens: $MAX_TOKENS"
echo "=========================================="

# Non-streaming test — measures total throughput
echo ""
echo "[Test 1/2] Non-streaming (total throughput)"

JSON_PAYLOAD=$(cat <<JSON
{
  "model": "$MODEL",
  "messages": [{"role": "user", "content": "$PROMPT"}],
  "max_tokens": $MAX_TOKENS,
  "stream": false
}
JSON
)

START=$(date +%s.%N)

RESPONSE=$(api_curl -s -w "\nTTFB:%{time_starttransfer}s\nTOTAL:%{time_total}s" \
  -X POST "$BASE_URL/v1/chat/completions" \
  -H "Content-Type: application/json" \
  -d "$JSON_PAYLOAD")

END=$(date +%s.%N)
DURATION=$(echo "$END - $START" | bc)

# Extract timing (curl -w outputs "TTFB:Ns" format)
TTFB=$(echo "$RESPONSE" | grep "TTFB:" | sed 's/TTFB://' | sed 's/s//')
TOTAL=$(echo "$RESPONSE" | grep "TOTAL:" | sed 's/TOTAL://' | sed 's/s//')

# Extract JSON part (everything before TTFB line)
JSON_RESPONSE=$(echo "$RESPONSE" | sed '/TTFB:/q' | sed '$ d')

echo "Wall clock:   ${DURATION}s"
echo "TTFB:         ${TTFB}s"
echo "Total time:   ${TOTAL}s"

COMPLETION_TOKENS=$(echo "$JSON_RESPONSE" | jq -r '.usage.completion_tokens // empty')
if [ -n "$COMPLETION_TOKENS" ] && [ "$TOTAL" != "0" ]; then
    TPS=$(echo "scale=2; $COMPLETION_TOKENS / $TOTAL" | bc)
    echo "Completion:   ${COMPLETION_TOKENS} tokens"
    echo "Throughput:   ~${TPS} tokens/sec"
fi

# Streaming test — measures time to first token
echo ""
echo "[Test 2/2] Streaming (time to first token)"

STREAM_JSON=$(cat <<JSON
{
  "model": "$MODEL",
  "messages": [{"role": "user", "content": "$PROMPT"}],
  "max_tokens": $MAX_TOKENS,
  "stream": true
}
JSON
)

measure_stream() {
    local chunk_count=0 line delta end_ttft ttft
    while IFS= read -r line; do
        [[ "$line" == data:* ]] || continue
        [[ "$line" != "data: [DONE]" ]] || continue
        delta=$(jq -r '.choices[0].delta.content // empty' <<<"${line#data:}" 2>/dev/null || true)
        [[ -n "$delta" ]] || continue
        if (( chunk_count == 0 )); then
            end_ttft=$(date +%s.%N)
            ttft=$(echo "$end_ttft - $START_TTFT" | bc)
            echo "Time to 1st token: ${ttft}s"
        fi
        ((++chunk_count))
    done
    echo "Streaming content chunks received: ${chunk_count}"
}

START_TTFT=$(date +%s.%N)
api_curl -s -N \
  -X POST "$BASE_URL/v1/chat/completions" \
  -H "Content-Type: application/json" \
  -H "Accept: text/event-stream" \
  -d "$STREAM_JSON" | measure_stream

echo ""
echo "Done."
