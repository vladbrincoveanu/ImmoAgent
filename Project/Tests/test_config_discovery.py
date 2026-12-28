"""Config discovery stays within the checkout containing the Python source."""

import json
import os
import sys
from pathlib import Path

import pytest

sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), "..")))

from Application.helpers import utils


@pytest.fixture
def checkout(tmp_path, monkeypatch):
    repo = tmp_path / "home/runner/work/ImmoAgent/ImmoAgent"
    source = repo / "Project/Application/helpers/utils.py"
    source.parent.mkdir(parents=True)
    (repo / "README.md").touch()
    (repo / "dashboard").mkdir()
    (repo / "dashboard/config.json").write_text('{"PRICE_PER_SQM": 5000}')
    monkeypatch.setattr(utils, "__file__", str(source))
    monkeypatch.setattr(utils, "_config", None)
    monkeypatch.setattr(utils, "_project_root", None)
    monkeypatch.setattr(os, "environ", {})
    monkeypatch.chdir(repo)
    # Reproduce the old hardcoded CI scan against real files without /home access.
    walk = os.walk
    monkeypatch.setattr(os, "walk", lambda path, **kwargs: list(walk(repo.parent, **kwargs)))
    return repo


def test_ci_without_scraper_config_ignores_dashboard(checkout, monkeypatch):
    monkeypatch.setenv("MONGODB_URI", "mongodb://localhost:27017/ci-test")

    config = utils.load_config()

    assert "PRICE_PER_SQM" not in config
    assert config["willhaben"]["search_url"] == "https://www.willhaben.at/iad/immobilien/eigentumswohnung/wien"
    assert config["derstandard"]["search_url"] == "https://immobilien.derstandard.at/suche/wien/kaufen-wohnung"
    assert config["max_pages"] == 24 and not config["criteria"]
    assert config["immo_kurier"]["search_url"].startswith("https://www.dibeo.at/obj/wie/b")
    assert config["mongodb_uri"] == "mongodb://localhost:27017/ci-test"


def test_top5_includes_all_districts_by_default(checkout):
    template = Path(__file__).resolve().parents[2] / "config.json.default"
    assert utils.load_config()["top5"]["excluded_districts"] == []
    assert json.loads(template.read_text())["top5"]["excluded_districts"] == []


@pytest.mark.parametrize("cwd", [".", "Project", "dashboard"])
def test_worktree_does_not_load_parent_checkout_config(tmp_path, monkeypatch, cwd):
    (tmp_path / "config.json").write_text('{"source": "parent-checkout"}')
    repo = tmp_path / ".worktrees/fix"
    source = repo / "Project/Application/helpers/utils.py"
    source.parent.mkdir(parents=True)
    (repo / "README.md").touch()
    (repo / "dashboard").mkdir()
    monkeypatch.setattr(utils, "__file__", str(source))
    monkeypatch.setattr(utils, "_config", None)
    monkeypatch.setattr(utils, "_project_root", None)
    monkeypatch.setattr(os, "environ", {})
    monkeypatch.chdir(repo / cwd)

    assert utils.load_config()["source"] == "willhaben"


@pytest.mark.parametrize("location", ["config.json", "Project/config.json"])
@pytest.mark.parametrize("cwd", [".", "Project", "dashboard", ".."])
def test_checkout_config_overrides_defaults_from_any_cwd(checkout, monkeypatch, location, cwd):
    (checkout / location).write_text(json.dumps({
        "source": "custom-feed",
        "max_pages": 2,
        "immo_kurier": {"search_url": "https://example.com/custom-feed"},
    }))
    monkeypatch.chdir(checkout / cwd)
    monkeypatch.setenv("MONGODB_URI", "mongodb://localhost:27017/override-test")

    config = utils.load_config()

    assert config["source"] == "custom-feed"
    assert config["max_pages"] == 2
    assert config["immo_kurier"]["search_url"] == "https://example.com/custom-feed"
    assert config["mongodb_uri"] == "mongodb://localhost:27017/override-test"


@pytest.mark.parametrize("file_config", [{}, {
    "telegram": {"telegram_main": {"bot_token": "from-file", "chat_id": "from-file"}},
    "minio": {"endpoint": "from-file:9000"},
}])
def test_environment_overrides_or_creates_telegram_and_minio_settings(checkout, monkeypatch, file_config):
    (checkout / "config.json").write_text(json.dumps(file_config))
    monkeypatch.setenv("TELEGRAM_MAIN_BOT_TOKEN", "from-env")
    monkeypatch.setenv("TELEGRAM_MAIN_CHAT_ID", "42")
    monkeypatch.setenv("MINIO_ENDPOINT", "from-env:9000")

    config = utils.load_config()

    assert config["telegram"]["telegram_main"] == {"bot_token": "from-env", "chat_id": "42"}
    assert config["minio"]["endpoint"] == "from-env:9000"


def test_repo_root_config_precedes_project_config(checkout, monkeypatch):
    (checkout / "config.json").write_text('{"source": "root-config"}')
    (checkout / "Project/config.json").write_text('{"source": "project-config"}')
    monkeypatch.chdir(checkout / "Project")

    assert utils.load_config()["source"] == "root-config"


@pytest.mark.parametrize("invalid", ["{broken", "[]"])
def test_invalid_root_config_falls_back_to_project_config(checkout, invalid):
    (checkout / "config.json").write_text(invalid)
    (checkout / "Project/config.json").write_text('{"source": "project-config"}')

    assert utils.load_config()["source"] == "project-config"
