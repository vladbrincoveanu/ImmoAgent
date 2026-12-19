import subprocess
import sys
from pathlib import Path


REPOSITORY_ROOT = Path(__file__).resolve().parents[1]
PR_REPAIR_WORKFLOW = REPOSITORY_ROOT / ".github" / "workflows" / "pr-repair-agent.yml"


def test_purchase_discovery_full_scan_only_runs_selected_publishers():
    workflow = (REPOSITORY_ROOT / ".github/workflows/purchase-quick.yml").read_text()
    command = workflow.rsplit("        run: ", 1)[1].split("\n", 1)[1]

    def run(full, sources):
        # Capture the actual argument vector without fetching ads or opening MongoDB.
        return subprocess.run(
            ["bash", "-ec", """python() { printf '%s\\n' "$@"; }\n""" + command],
            env={"FULL_SCAN": full, "SOURCES": sources}, capture_output=True, text=True,
        )

    base = ["Project/run.py", "--purchase-refresh"]
    sources = "findmyhome,willhaben"
    assert run("true", sources).stdout.splitlines() == base + ["--sources", sources]
    assert run("true", "").returncode != 0
    assert run("false", sources).stdout.splitlines() == base + ["--quick-scan", "--sources", sources]
    hourly = "willhaben,immo_kurier,wohnnet,findmyhome,nachrichten,immo_sn,tips,ohne_makler"
    assert run("", "").stdout.splitlines() == base + ["--quick-scan", "--sources", hourly]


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
