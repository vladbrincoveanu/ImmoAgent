import os
from pathlib import Path
import runpy
import subprocess
import urllib.request

import pytest


SCRIPT = Path(__file__).resolve().parents[1] / "scripts" / "token_benchmark.sh"


def test_python_benchmark_keeps_keys_out_of_errors_and_redirects(monkeypatch, capsys):
    requests = []

    def fail(request, timeout):
        requests.append(request)
        raise ValueError(f"Invalid header value: {request.get_header('Authorization')}")

    monkeypatch.setattr(urllib.request, "urlopen", fail)
    monkeypatch.delenv("MINIMAX_API_KEY", raising=False)
    module = runpy.run_path(str(SCRIPT.with_suffix(".py")))
    config = module["PROVIDERS"]["minimax"]
    module["benchmark"]("minimax", config)
    assert not requests

    monkeypatch.setenv("MINIMAX_API_KEY", "dummy-minimax")
    module["benchmark"]("minimax", config)
    output = capsys.readouterr()
    assert "ERROR: ValueError" in output.out
    assert "dummy-minimax" not in output.out + output.err
    (request,) = requests
    assert request.get_header("Authorization") == "Bearer dummy-minimax"
    redirect = urllib.request.HTTPRedirectHandler().redirect_request(
        request, None, 302, "Found", {}, "https://example.org/"
    )
    assert not redirect.has_header("Authorization")


@pytest.fixture
def benchmark(tmp_path):
    # Simulate both responses without contacting a provider or using real keys.
    curl = tmp_path / "curl"
    curl.write_text(r"""#!/bin/bash
echo called >> calls
[[ "$*" != *dummy-* && "$*" == *"-H @-"* ]] || exit 1
[[ -z "$MINIMAX_API_KEY$FIREWORKS_API_KEY$API_KEY" ]] || exit 1
[[ "$*" == *"$EXPECTED_URL/v1/chat/completions"* ]] || exit 1
read -r header
[[ "$header" == "Authorization: Bearer dummy-$EXPECTED" ]] || exit 1
if [[ "$*" == *"-N"* ]]; then
    echo 'data: {"choices":[{"delta":{"content":"hello world"}}]}'
    echo 'data: [DONE]'
else
    printf '{"usage":{}}\nTTFB:0.1s\nTOTAL:0.2s'
fi
""")
    curl.chmod(0o755)

    def run(provider, *args, **keys):
        env = {
            "PATH": f"{tmp_path}:{os.environ['PATH']}",
            "EXPECTED": provider,
            "EXPECTED_URL": "https://api.minimax.io"
            if provider == "minimax"
            else "https://api.fireworks.ai/inference",
            **keys,
        }
        return subprocess.run(
            ["bash", "-x", str(SCRIPT), provider, *args],
            env=env,
            cwd=tmp_path,
            capture_output=True,
            text=True,
            timeout=10,
        )

    return run


@pytest.mark.parametrize("provider", ["minimax", "fireworks"])
def test_shell_benchmark_uses_only_selected_key_on_stdin(benchmark, tmp_path, provider):
    result = benchmark(
        provider, MINIMAX_API_KEY="dummy-minimax", FIREWORKS_API_KEY="dummy-fireworks"
    )
    assert result.returncode == 0
    assert "dummy-" not in result.stdout + result.stderr
    assert (tmp_path / "calls").read_text().splitlines() == ["called", "called"]
    assert "Streaming content chunks received: 1" in result.stdout


@pytest.mark.parametrize(
    "args, keys, message",
    [
        ([], {"FIREWORKS_API_KEY": "dummy-fireworks"}, "MINIMAX_API_KEY"),
        (
            ["model", "dummy-argument"],
            {"MINIMAX_API_KEY": "dummy-minimax"},
            "key argument",
        ),
        ([], {"MINIMAX_API_KEY": "dummy-key\nAnother: header"}, "single line"),
    ],
)
def test_shell_benchmark_rejects_unsafe_keys(benchmark, tmp_path, args, keys, message):
    result = benchmark("minimax", *args, **keys)
    assert result.returncode != 0
    assert message in result.stderr
    assert "dummy-" not in result.stdout + result.stderr
    assert not (tmp_path / "calls").exists()
