#!/usr/bin/env python3
"""Fail CI when PR-Agent reports blocking review findings."""

import json
import os
import re
import subprocess
import sys
import urllib.request
from typing import Any


NO_SECURITY_CONCERNS = frozenset({
    "no",
    "none",
    "no security concern",
    "no security concerns",
    "no security concern identified",
    "no security concerns identified",
    "no clear security vulnerability is introduced",
    "no clear security vulnerability introduced",
})


# PR-Agent routinely ignores the severity-prefix instruction and falls back to
# its own header vocabulary. Rather than blocking every such PR, classify the
# unprefixed finding: block only when the text signals a production risk of the
# same class the [high]/[critical] tiers exist for.
HIGH_RISK_PATTERN = re.compile(
    r"security|vulnerab|injection|xss|csrf|auth(?:entication|orization)?\s+bypass"
    r"|secret|credential|token\s+leak|remote\s+code\s+execution|rce"
    r"|data\s+loss|data\s+corruption|race\s+condition|deadlock"
    r"|duplicate\s+(?:send|notification|charge|payment)",
    re.I,
)


# This step runs only when PR-Agent returned a review, so its result is the result of a real review.
# GitHub records it. A comment or commit message cannot fake it.
REVIEW_WORKFLOW = "main.yml"
REVIEW_JOB = "pr_agent_job"
REVIEW_STEP = "Enforce PR Agent findings"
MAX_BASE_MERGES = 50


def _workflow_message(message: str) -> str:
    """Encode untrusted model text before emitting a workflow command."""
    return " ".join(str(message).splitlines()).strip().replace("%", "%25")


def _error(message: str) -> None:
    print(f"::error title=PR-Agent quality gate::{_workflow_message(message)}")


def _warning(message: str) -> None:
    print(f"::warning title=PR-Agent review finding::{_workflow_message(message)}")


def _load_review() -> dict[str, Any] | None:
    raw = os.environ.get("PR_AGENT_REVIEW_JSON", "").strip()
    if not raw:
        _error("PR-Agent review output is missing; failing closed.")
        return None
    try:
        payload = json.loads(raw)
    except json.JSONDecodeError as exc:
        _error(f"PR-Agent review output is invalid JSON: {exc.msg}.")
        return None
    if not isinstance(payload, dict):
        _error("PR-Agent review output must be a JSON object.")
        return None

    # github_action_output currently exposes the inner `review` object. Accept
    # the documented outer shape too so an upstream wrapper change fails safely.
    review = payload.get("review", payload)
    if not isinstance(review, dict):
        _error("PR-Agent review payload does not contain a review object.")
        return None
    return review


def _has_no_security_concerns(value: str) -> bool:
    normalized = " ".join(value.strip().lower().split())
    normalized = normalized.rstrip(".!?").strip()
    return normalized in NO_SECURITY_CONCERNS


def _git(*args: str) -> subprocess.CompletedProcess:
    return subprocess.run(["git", *args], capture_output=True, text=True, check=False)


def _reviewable_parent(commit: str, base: str) -> str | None:
    """Return the pull request side of a merge that only brought in the base branch, else None."""
    parents = _git("rev-list", "--parents", "-n", "1", commit).stdout.split()[1:]
    if len(parents) != 2 or _git("merge-base", "--is-ancestor", parents[1], base).returncode:
        return None
    # A conflict fix, or any other edit made inside the merge, has not been reviewed.
    clean = _git("merge-tree", "--write-tree", *parents)
    tree = _git("rev-parse", f"{commit}^{{tree}}").stdout.strip()
    if clean.returncode or not tree or clean.stdout.strip() != tree:
        return None
    return parents[0]


def _api(path: str) -> dict[str, Any]:
    request = urllib.request.Request(
        f"{os.environ.get('GITHUB_API_URL', 'https://api.github.com')}/repos/{os.environ['GITHUB_REPOSITORY']}/{path}",
        headers={"Authorization": f"Bearer {os.environ['GITHUB_TOKEN']}", "Accept": "application/vnd.github+json"},
    )
    with urllib.request.urlopen(request, timeout=30) as response:
        return json.load(response)


def _review_result(commit: str) -> str | None:
    """Return success, failure or pending for the newest real review of a commit, else None."""
    runs = _api(f"actions/workflows/{REVIEW_WORKFLOW}/runs?event=pull_request&head_sha={commit}&per_page=100")
    pending = False
    for run in sorted(runs["workflow_runs"], key=lambda item: item["run_number"], reverse=True):
        # The same commit can also belong to a pull request from another branch or fork.
        if run["head_branch"] != os.environ["PR_HEAD_REF"] or \
                (run.get("head_repository") or {}).get("full_name") != os.environ["PR_HEAD_REPOSITORY"]:
            continue
        for job in _api(f"actions/runs/{run['id']}/jobs")["jobs"]:
            if job["name"] != REVIEW_JOB:
                continue
            if job["status"] != "completed":
                pending = True
            for step in job.get("steps") or []:
                if step["name"] == REVIEW_STEP and step["conclusion"] in {"success", "failure"}:
                    return step["conclusion"]
    return "pending" if pending else None


def reuse_last_review() -> int:
    """Pass a push that only merged the base branch if the last real review passed."""
    commit, base = os.environ["PR_HEAD_SHA"], os.environ["PR_BASE"]
    for _ in range(MAX_BASE_MERGES):
        parent = _reviewable_parent(commit, base)
        if parent is None and commit == os.environ["PR_HEAD_SHA"]:
            _error(f"PR-Agent returned no review, and {commit[:8]} is more than a clean merge of the base "
                   "branch. Re-run this check, or push a commit to get a review.")
            return 1
        if parent is None:
            break
        commit = parent
        result = _review_result(commit)
        if result == "success":
            print(f"This push only merged the base branch. The last review covered {commit} and passed.")
            return 0
        if result == "failure":
            _error(f"This push only merged the base branch, and the last review, of {commit[:8]}, did not pass.")
            return 1
        if result == "pending":
            _error(f"The review of {commit[:8]} has not finished. Re-run this check when it has.")
            return 1
    _error(f"This push only merged the base branch, but no review of {commit[:8]} was found. "
           "Push a commit to get one.")
    return 1


def main() -> int:
    if sys.argv[1:] == ["--reuse-last-review"]:
        try:
            return reuse_last_review()
        except (OSError, KeyError, ValueError) as exc:
            _error(f"Could not look up the last review: {type(exc).__name__}.")
            return 1

    review = _load_review()
    if review is None:
        return 1

    issues = review.get("key_issues_to_review")
    if not isinstance(issues, list):
        _error("PR-Agent key_issues_to_review is missing or malformed.")
        return 1

    blocking = False
    for issue in issues:
        if isinstance(issue, dict):
            header = str(issue.get("issue_header") or "Key issue")
            path = str(issue.get("relevant_file") or "unknown file")
            content = str(issue.get("issue_content") or "No details supplied")
            match = re.match(r"^\[(critical|high|medium|low)\]\s+", header, re.I)
            message = f"{header} in {path}: {content}"
            if not match:
                if HIGH_RISK_PATTERN.search(f"{header}\n{content}"):
                    blocking = True
                    _error(f"Unclassified high-risk finding: {message}")
                else:
                    _warning(f"Finding without severity prefix: {message}")
                continue
            if match.group(1).lower() in {"critical", "high"}:
                blocking = True
                _error(message)
            else:
                _warning(message)
        else:
            blocking = True
            _error(f"PR-Agent reported a malformed key issue: {issue!r}")

    security = review.get("security_concerns")
    if not isinstance(security, str):
        _error("PR-Agent security_concerns is missing or malformed.")
        return 1
    if not _has_no_security_concerns(security):
        blocking = True
        _error(f"Security concern: {security}")

    if blocking:
        print("PR-Agent reported blocking findings; review and resolve them before merge.")
        return 1

    print("PR-Agent completed with no blocking findings.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
