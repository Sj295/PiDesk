"""Check database isolation without starting containers or printing credentials."""

from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
import os
import subprocess


def project(root, environment="test"):
    config = Path(__file__).resolve().parents[1] / "scripts/config.sh"
    root.mkdir(exist_ok=True)
    return subprocess.check_output(
        ["bash", "-c", 'source "$1"; printf "%s" "$COMPOSE_PROJECT_NAME"', "bash", config],
        cwd=root,
        env=dict(PATH=os.environ["PATH"], APP_ENV=environment, MODEL_MODE="fixture"),
        text=True,
    )


def test_independent_clones_keep_their_own_volume(tmp_path):
    first, second = tmp_path / "first", tmp_path / "second"
    with ThreadPoolExecutor(4) as pool:
        names = list(pool.map(project, [first] * 4))
    assert len(set(names)) == 1
    assert names[0].startswith("pidesk-test-") and names[0] == project(first)
    assert project(second) != names[0]
    assert project(first, "eval").startswith("pidesk-eval-")
    assert (first / ".local/test/credentials").stat().st_mode & 0o077 == 0


def test_legacy_credentials_still_address_original_volume(tmp_path):
    directory = tmp_path / ".local/dev"
    directory.mkdir(parents=True)
    (directory / "credentials").write_text("SIM_PASSWORD=$(openssl rand -hex 24)\n")
    assert project(tmp_path, "dev") == "pidesk-dev"
