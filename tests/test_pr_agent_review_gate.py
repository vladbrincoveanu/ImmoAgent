import importlib.util
import json
import os
from pathlib import Path
import subprocess
import sys

import pytest


ROOT = Path(__file__).resolve().parents[1]
GATE = ROOT / "scripts" / "check_pr_agent_review.py"


def run_gate(payload=None):
    env = os.environ.copy()
    if payload is None:
        env.pop("PR_AGENT_REVIEW_JSON", None)
    else:
        env["PR_AGENT_REVIEW_JSON"] = json.dumps(payload)
    return subprocess.run(
        [sys.executable, str(GATE)],
        cwd=ROOT,
        env=env,
        capture_output=True,
        text=True,
        check=False,
    )


def test_gate_passes_review_without_key_issues_or_security_concerns():
    result = run_gate({
        "estimated_effort_to_review_[1-5]": 4,
        "relevant_tests": "yes",
        "key_issues_to_review": [],
        "security_concerns": "No",
    })

    assert result.returncode == 0
    assert "no blocking findings" in result.stdout.lower()


def test_gate_accepts_explicit_no_security_concern_prose():
    result = run_gate({
        "key_issues_to_review": [],
        "security_concerns": "No security concerns identified.",
    })

    assert result.returncode == 0


def test_gate_fails_review_with_key_issue():
    result = run_gate({
        "key_issues_to_review": [{
            "issue_header": "[high] Possible Bug",
            "issue_content": "A concurrent claim can send twice.",
            "relevant_file": "delivery.py",
            "start_line": 10,
            "end_line": 12,
        }],
        "security_concerns": "No",
    })

    assert result.returncode == 1
    assert "[high] Possible Bug" in result.stdout
    assert "delivery.py" in result.stdout


def test_gate_allows_low_severity_key_issue_with_warning():
    result = run_gate({
        "key_issues_to_review": [{
            "issue_header": "[low] Defensive cleanup",
            "issue_content": "A fallback could be clearer.",
            "relevant_file": "delivery.py",
            "start_line": 10,
            "end_line": 12,
        }],
        "security_concerns": "No",
    })

    assert result.returncode == 0
    assert "::warning" in result.stdout


def test_gate_escapes_percent_encoded_workflow_commands():
    result = run_gate({
        "key_issues_to_review": [{
            "issue_header": "[low] Model output",
            "issue_content": "Literal %0A::error should stay text.",
            "relevant_file": "delivery.py",
        }],
        "security_concerns": "No",
    })

    assert result.returncode == 0
    assert "%250A::error" in result.stdout


def test_gate_warns_when_key_issue_has_no_severity_prefix():
    # PR-Agent frequently ignores the severity-prefix instruction and emits its
    # own header vocabulary. An unclassifiable finding is reported, not blocking.
    result = run_gate({
        "key_issues_to_review": [{
            "issue_header": "Possible Bug",
            "issue_content": "Severity was omitted.",
            "relevant_file": "delivery.py",
        }],
        "security_concerns": "No",
    })

    assert result.returncode == 0
    assert "::warning" in result.stdout
    assert "Possible Bug" in result.stdout


def test_gate_blocks_unprefixed_finding_with_high_risk_signal():
    result = run_gate({
        "key_issues_to_review": [{
            "issue_header": "Security Concern",
            "issue_content": "The endpoint accepts unsigned requests.",
            "relevant_file": "api.py",
        }],
        "security_concerns": "No",
    })

    assert result.returncode == 1
    assert "Security Concern" in result.stdout


def test_gate_fails_review_with_security_concern():
    result = run_gate({
        "key_issues_to_review": [],
        "security_concerns": "Authentication bypass: unsigned requests are accepted.",
    })

    assert result.returncode == 1
    assert "Authentication bypass" in result.stdout


def test_gate_fails_closed_when_review_output_is_missing():
    result = run_gate()

    assert result.returncode == 1
    assert "missing" in result.stdout.lower()


def test_gate_fails_closed_when_review_output_is_invalid_json():
    env = os.environ.copy()
    env["PR_AGENT_REVIEW_JSON"] = "not-json"
    result = subprocess.run(
        [sys.executable, str(GATE)],
        cwd=ROOT,
        env=env,
        capture_output=True,
        text=True,
        check=False,
    )

    assert result.returncode == 1
    assert "invalid" in result.stdout.lower()


class PullRequest:
    """A real git repository, with the GitHub API answers replaced."""

    def __init__(self, path, monkeypatch, capsys):
        self.path, self.capsys, self.runs = path, capsys, []
        spec = importlib.util.spec_from_file_location("review_gate", GATE)
        self.gate = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(self.gate)
        monkeypatch.setattr(self.gate, "_api", self.api)
        monkeypatch.setattr(sys, "argv", [str(GATE), "--reuse-last-review"])
        monkeypatch.chdir(path)
        for name, value in {
            "PR_HEAD_REF": "feature", "PR_HEAD_REPOSITORY": "owner/repo", "PR_BASE": "main",
            "GIT_AUTHOR_NAME": "t", "GIT_AUTHOR_EMAIL": "t@example.com",
            "GIT_COMMITTER_NAME": "t", "GIT_COMMITTER_EMAIL": "t@example.com",
        }.items():
            monkeypatch.setenv(name, value)
        self.monkeypatch = monkeypatch
        self.git("init", "-q", "-b", "main")
        self.commit("shared.txt", "one\n")
        self.git("switch", "-q", "-c", "feature")
        self.reviewed = self.commit("feature.txt", "feature\n")

    def git(self, *args):
        return subprocess.run(["git", *args], cwd=self.path, check=True, capture_output=True, text=True).stdout.strip()

    def commit(self, name, text):
        (self.path / name).write_text(text)
        self.git("add", ".")
        self.git("commit", "-q", "-m", name)
        return self.git("rev-parse", "HEAD")

    def merge_main(self, number):
        self.git("switch", "-q", "main")
        self.commit(f"main{number}.txt", "main\n")
        self.git("switch", "-q", "feature")
        self.git("merge", "-q", "--no-edit", "main")
        return self.git("rev-parse", "HEAD")

    def ran(self, sha, step, branch="feature", repository="owner/repo", status="completed"):
        self.runs.append({"id": len(self.runs), "run_number": len(self.runs), "head_sha": sha, "head_branch": branch,
                          "head_repository": {"full_name": repository}, "step": step, "status": status})

    def api(self, path):
        if "/runs?" in path:
            return {"workflow_runs": [run for run in self.runs if f"head_sha={run['head_sha']}&" in path]}
        run = self.runs[int(path.split("/")[2])]
        steps = [{"name": "Enforce PR Agent findings", "conclusion": run["step"]}]
        return {"jobs": [{"name": "pr_agent_job", "status": run["status"], "steps": steps}]}

    def check(self):
        self.monkeypatch.setenv("PR_HEAD_SHA", self.git("rev-parse", "HEAD"))
        return self.gate.main(), self.capsys.readouterr().out


@pytest.fixture
def pull_request(tmp_path, monkeypatch, capsys):
    return PullRequest(tmp_path, monkeypatch, capsys)


def test_base_merges_reuse_the_last_passing_review(pull_request):
    pull_request.ran(pull_request.reviewed, "success")
    first = pull_request.merge_main(1)
    assert pull_request.check()[0] == 0
    # The skipped push itself has a run, but no review. Look further back.
    pull_request.ran(first, "skipped")
    pull_request.merge_main(2)
    code, output = pull_request.check()
    assert code == 0
    assert pull_request.reviewed in output


def test_base_merge_does_not_hide_a_blocking_review(pull_request):
    pull_request.ran(pull_request.reviewed, "success")
    pull_request.ran(pull_request.reviewed, "failure")
    pull_request.merge_main(1)
    code, output = pull_request.check()
    assert code == 1
    assert "did not pass" in output


@pytest.mark.parametrize("run", [
    None,
    {"step": "skipped"},  # PR-Agent crashed or returned nothing for that commit.
    {"step": "success", "branch": "other"},
    {"step": "success", "repository": "fork/repo"},
])
def test_base_merge_fails_without_a_review_of_this_pull_request(pull_request, run):
    if run:
        pull_request.ran(pull_request.reviewed, **run)
    pull_request.merge_main(1)
    code, output = pull_request.check()
    assert code == 1
    assert "no review of" in output


def test_base_merge_waits_for_an_unfinished_review(pull_request):
    pull_request.ran(pull_request.reviewed, None, status="in_progress")
    pull_request.merge_main(1)
    code, output = pull_request.check()
    assert code == 1
    assert "has not finished" in output


def test_missing_review_of_new_code_still_fails(pull_request):
    pull_request.ran(pull_request.reviewed, "success")
    pull_request.commit("feature.txt", "changed\n")
    code, output = pull_request.check()
    assert code == 1
    assert "more than a clean merge" in output


def test_merge_of_another_branch_is_not_a_base_merge(pull_request):
    pull_request.ran(pull_request.reviewed, "success")
    pull_request.git("switch", "-q", "-c", "other", "main")
    pull_request.commit("other.txt", "unreviewed\n")
    pull_request.git("switch", "-q", "feature")
    pull_request.git("merge", "-q", "--no-edit", "other")
    assert pull_request.check()[0] == 1


def test_code_added_inside_a_base_merge_needs_a_review(pull_request):
    pull_request.ran(pull_request.reviewed, "success")
    pull_request.merge_main(1)
    (pull_request.path / "feature.txt").write_text("slipped in\n")
    pull_request.git("commit", "-q", "-a", "--amend", "--no-edit")
    assert pull_request.check()[0] == 1


def test_conflict_fix_inside_a_base_merge_needs_a_review(pull_request):
    reviewed = pull_request.commit("shared.txt", "feature\n")
    pull_request.ran(reviewed, "success")
    pull_request.git("switch", "-q", "main")
    pull_request.commit("shared.txt", "main\n")
    pull_request.git("switch", "-q", "feature")
    subprocess.run(["git", "merge", "-q", "main"], cwd=pull_request.path, check=False, capture_output=True)
    pull_request.commit("shared.txt", "resolved\n")
    assert pull_request.check()[0] == 1


def test_failed_lookup_fails_closed(pull_request, monkeypatch):
    def broken(path):
        raise OSError("unavailable")

    monkeypatch.setattr(pull_request.gate, "_api", broken)
    pull_request.merge_main(1)
    code, output = pull_request.check()
    assert code == 1
    assert "Could not look up" in output
