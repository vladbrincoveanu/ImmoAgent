import runpy
import shlex
import subprocess
import sys
from pathlib import Path
from unittest.mock import patch


REPOSITORY_ROOT = Path(__file__).resolve().parents[1]
PR_REPAIR_WORKFLOW = REPOSITORY_ROOT / ".github" / "workflows" / "pr-repair-agent.yml"


def test_findmyhome_runner_check_only_retries_selected_connection_timeouts(monkeypatch, tmp_path):
    monkeypatch.syspath_prepend(str(REPOSITORY_ROOT / "Project"))
    output = tmp_path / "output"
    monkeypatch.setenv("GITHUB_OUTPUT", str(output))

    def check(sources, error=None):
        output.write_text("")
        monkeypatch.setenv("SOURCES", sources)
        with patch("socket.create_connection", side_effect=error) as connect:
            runpy.run_path(str(REPOSITORY_ROOT / ".github/scripts/check-findmyhome.py"), run_name="__main__")
        return connect, output.read_text()

    connect, signal = check("willhaben, findmyhome", TimeoutError())
    connect.assert_called_once_with(("www.findmyhome.at", 443), timeout=4)
    assert signal == "retry=true\n"
    assert check("", TimeoutError())[1] == "retry=true\n"  # All default scans include FindMyHome.
    connect, signal = check("willhaben,tips", TimeoutError())
    assert not connect.called and not signal
    connect, signal = check("findmyhome")
    assert not signal
    connect.return_value.__exit__.assert_called_once()
    assert not check("findmyhome", ConnectionRefusedError())[1]


def test_findmyhome_final_attempt_leaves_the_linux_runner_pool():
    workflow = (REPOSITORY_ROOT / ".github/workflows/purchase-scan.yml").read_text()
    shared, last = workflow.split("\n  last:\n")
    # Three Linux runners in different regions all timed out in the same scan.
    assert "needs.retry.outputs.retry == 'true'" in last
    assert "runs-on: macos-" in last
    assert "LAST_RUNNER: 'true'" in last  # Skip the Linux-only timeout command.
    certificates = shared.split("name: Update CA certificates", 1)[1].split("run:", 1)[0]
    assert "runner.os == 'Linux'" in certificates


def test_purchase_workflow_preserves_scan_commands():
    workflow = (REPOSITORY_ROOT / ".github/workflows/purchase-scan.yml").read_text()
    command = workflow.rsplit("        run: |\n", 1)[1].split("\n\n", 1)[0]

    def run(mode, sources=""):
        # Capture the actual argument vector without fetching ads or opening MongoDB.
        return subprocess.run(
            ["bash", "-ec", """python() { printf '%s\\n' "$@"; }\n""" + command],
            env={"MODE": mode, "SOURCES": sources}, capture_output=True, text=True,
        )

    base = ["Project/run.py", "--purchase-refresh"]
    sources = "findmyhome,willhaben"
    assert run("selected", sources).stdout.splitlines() == base + ["--sources", sources]
    assert run("selected", "").returncode != 0
    assert run("quick", sources).stdout.splitlines() == base + ["--quick-scan", "--sources", sources]
    hourly = "willhaben,immo_kurier,wohnnet,findmyhome,nachrichten,immo_sn,tips,ohne_makler"
    assert run("quick").stdout.splitlines() == base + ["--quick-scan", "--sources", hourly]
    assert run("recovery").stdout.splitlines() == base
    assert run("scheduled").stdout.splitlines() == ["Project/run.py", "--require-fresh-purchases", "--skip-images"]
    assert run("unexpected").returncode != 0


def test_pr_repair_uses_managed_python_before_installing_immoagent_dependencies():
    repair = PR_REPAIR_WORKFLOW.read_text(encoding="utf-8").split("\n  repair:\n", 1)[1]
    setup, install, _ = repair.partition("python -m pip install -r Project/requirements.txt")

    assert install
    assert "uses: actions/setup-python@" in setup
    assert "python-version:" in setup


def test_pr_repair_validation_skips_tests_missing_from_target_branch():
    workflow = PR_REPAIR_WORKFLOW.read_text(encoding="utf-8")

    assert "test_targets=(" in workflow
    assert 'if [[ -f "$target" ]]; then' in workflow
    assert '"${available_tests[@]}"' in workflow


def test_both_scheduled_top5_profiles_include_all_districts():
    command = "python Project/run_top5.py"
    for name in ("run_top5.yml", "scrapeJob.yml"):
        workflow = (REPOSITORY_ROOT / ".github/workflows" / name).read_text()
        arguments = [
            shlex.split(line.partition(command)[2])
            for line in workflow.splitlines() if command in line
        ]
        assert arguments == [[], ["--buyer-profile=bank_loan_ready"]], name


def test_top5_help_starts_without_numpy():
    probe = """
import builtins
import runpy
import sys
from pathlib import Path

script_path = Path(sys.argv[1])
sys.path.insert(0, str(script_path.parent))
original_import = builtins.__import__


def guarded_import(name, *args, **kwargs):
    if name == "numpy" or name.startswith("numpy."):
        raise ModuleNotFoundError("No module named 'numpy'")
    return original_import(name, *args, **kwargs)


builtins.__import__ = guarded_import
sys.argv = [str(script_path), "--help"]
runpy.run_path(str(script_path), run_name="__main__")
"""
    result = subprocess.run(
        [sys.executable, "-c", probe, str(REPOSITORY_ROOT / "Project" / "run_top5.py")],
        cwd=REPOSITORY_ROOT,
        capture_output=True,
        text=True,
        check=False,
    )

    assert result.returncode == 0, (
        f"Top5 startup failed without numpy.\nstdout:\n{result.stdout}\nstderr:\n{result.stderr}"
    )


def test_a_new_ranking_version_prepares_its_ranking_without_queuing_alerts():
    workflow = (REPOSITORY_ROOT / ".github/workflows/warm-dashboard.yml").read_text()
    source = "dashboard/lib/dashboard-snapshot.ts"
    assert f"  push:\n    branches: [main]\n    paths: [{source}]\n" in workflow
    assert "export const BUYER_VERSION =" in (REPOSITORY_ROOT / source).read_text()

    step_environment, step = workflow.split("name: Prepare buyer ranking", 1)[1].split("        run: |\n", 1)
    command = step.split("\n      - ", 1)[0]

    def arguments(event, alerts=""):
        # Capture the argument vector without opening MongoDB.
        return subprocess.run(
            ["bash", "-ec", """npx() { printf '%s\\n' "$@"; }\n""" + command],
            env={"GITHUB_EVENT_NAME": event, "QUEUE_ALERTS": alerts}, capture_output=True, text=True, check=True,
        ).stdout.split()

    assert "--publish" in arguments("push") and "--alerts" not in arguments("push")
    assert arguments("schedule")[-2:] == ["--publish", "--alerts"]

    # A manual start queues alerts only when asked. The VPS timer asks.
    assert "          QUEUE_ALERTS: ${{ inputs.alerts }}\n" in step_environment
    alerts_input = workflow.split("      alerts:\n", 1)[1].split("\npermissions:", 1)[0]
    assert "        type: boolean\n        default: false\n" in alerts_input
    assert "--alerts" not in arguments("workflow_dispatch", "false")
    assert arguments("workflow_dispatch", "true")[-2:] == ["--publish", "--alerts"]
    service = (REPOSITORY_ROOT / "deploy/vps/k3s/immo-warm.service").read_text()
    assert " workflow run warm-dashboard.yml " in service and " -f alerts=true\n" in service
