from __future__ import annotations

import json
import os
import re
import subprocess
import sys
import textwrap
from pathlib import Path

import pytest

ACTION_PATH = Path(__file__).resolve().parents[1] / ".github" / "actions" / "playranger" / "action.yml"
CI_PATH = Path(__file__).resolve().parents[1] / ".github" / "workflows" / "ci.yml"


def _run_scripts() -> list[str]:
    lines = ACTION_PATH.read_text(encoding="utf-8").splitlines()
    scripts: list[str] = []
    for index, line in enumerate(lines):
        match = re.fullmatch(r"(\s*)run:\s*\|", line)
        if match is None:
            continue
        indent = len(match.group(1))
        body: list[str] = []
        for following in lines[index + 1 :]:
            if following.strip() and len(following) - len(following.lstrip()) <= indent:
                break
            body.append(following)
        scripts.append("\n".join(body))
    return scripts


def _step(name: str) -> str:
    action = ACTION_PATH.read_text(encoding="utf-8")
    assert f"- name: {name}" in action
    return action.split(f"- name: {name}", 1)[1].split("\n    - name:", 1)[0]


def _step_script(name: str) -> str:
    step = _step(name)
    match = re.search(r"^\s*run:\s*\|\n(?P<body>(?:[ \t]+.*\n|\n)*)", step, re.MULTILINE)
    assert match is not None
    return textwrap.dedent(match.group("body"))


def test_action_run_steps_do_not_interpolate_inputs_into_shell() -> None:
    scripts = _run_scripts()
    assert scripts
    for script in scripts:
        assert "${{ inputs." not in script


def test_playranger_run_step_passes_inputs_through_environment() -> None:
    action = ACTION_PATH.read_text(encoding="utf-8")
    run_step = action.split("- name: Run PlayRanger", 1)[1].split("\n    - name:", 1)[0]
    for name, variable in (
        ("game-url", "PLAYRANGER_GAME_URL"),
        ("goal", "PLAYRANGER_GOAL"),
        ("max-steps", "PLAYRANGER_MAX_STEPS"),
    ):
        assert f"{variable}: ${{{{ inputs.{name} }}}}" in run_step
    assert '"$PLAYRANGER_GAME_URL"' in run_step
    assert '"$PLAYRANGER_GOAL"' in run_step
    assert '"$PLAYRANGER_MAX_STEPS"' in run_step


def test_action_requires_explicit_authorization_file() -> None:
    action = ACTION_PATH.read_text(encoding="utf-8")
    inputs = action.split("inputs:", 1)[1].split("\noutputs:", 1)[0]
    assert re.search(
        r"^  authorization-file:\n(?:(?:    .*)?\n)*?    required: true$",
        inputs,
        re.MULTILINE,
    )
    run_step = action.split("- name: Run PlayRanger", 1)[1].split("\n    - name:", 1)[0]
    assert 'PLAYRANGER_AUTHORIZATION_FILE: ${{ inputs.authorization-file }}' in run_step
    assert '--authorization-file "$PLAYRANGER_AUTHORIZATION_FILE"' in run_step


@pytest.mark.parametrize(
    ("target", "basis", "allow_remote", "expected"),
    [
        ("http://127.0.0.1:8080/game", "owner", "false", 0),
        ("file:///workspace/fixtures/game.html", "fixture", "false", 0),
        ("https://games.example.test/game", "vendor", "false", 1),
        ("https://games.example.test/game", "fixture", "true", 1),
        ("https://games.example.test/game", "owner", "true", 0),
    ],
)
def test_action_authorization_preflight(
    tmp_path: Path,
    target: str,
    basis: str,
    allow_remote: str,
    expected: int,
) -> None:
    authorization = tmp_path / "authorization.json"
    authorization.write_text(
        json.dumps(
            {
                "basis": basis,
                "evidence": "workflow-owner approval",
                "targets": [target],
                "allow_actions": ["click", "wait"],
                "allow_reset": False,
                "allow_page_instrumentation": True,
                "allowed_origins": [],
            }
        ),
        encoding="utf-8",
    )
    env = os.environ.copy()
    env.update(
        PYTHONPATH=str(ACTION_PATH.parents[3]),
        PATH=f"{Path(sys.executable).parent}{os.pathsep}{env['PATH']}",
        PLAYRANGER_GAME_URL=target,
        PLAYRANGER_AUTHORIZATION_FILE=str(authorization),
        PLAYRANGER_ALLOW_REMOTE_TARGET=allow_remote,
    )
    result = subprocess.run(
        [
            "bash",
            "--noprofile",
            "--norc",
            "-e",
            "-o",
            "pipefail",
            "-c",
            _step_script("Validate target authorization"),
        ],
        cwd=tmp_path,
        env=env,
        capture_output=True,
        text=True,
        check=False,
    )
    assert result.returncode == expected, result.stdout + result.stderr


def test_action_preflight_rejects_wrong_target_and_missing_instrumentation(tmp_path: Path) -> None:
    authorization = tmp_path / "authorization.json"
    authorization.write_text(
        '{"basis":"owner","evidence":"approval","targets":["http://127.0.0.1:8080/other"],'
        '"allow_actions":["click"],"allow_page_instrumentation":true}',
        encoding="utf-8",
    )
    env = os.environ.copy()
    env.update(
        PYTHONPATH=str(ACTION_PATH.parents[3]),
        PATH=f"{Path(sys.executable).parent}{os.pathsep}{env['PATH']}",
        PLAYRANGER_GAME_URL="http://127.0.0.1:8080/game",
        PLAYRANGER_AUTHORIZATION_FILE=str(authorization),
        PLAYRANGER_ALLOW_REMOTE_TARGET="false",
    )
    command = [
        "bash",
        "--noprofile",
        "--norc",
        "-e",
        "-o",
        "pipefail",
        "-c",
        _step_script("Validate target authorization"),
    ]
    wrong_target = subprocess.run(
        command, cwd=tmp_path, env=env, capture_output=True, text=True, check=False
    )
    assert wrong_target.returncode == 1

    value = json.loads(authorization.read_text(encoding="utf-8"))
    value["targets"] = [env["PLAYRANGER_GAME_URL"]]
    value["allow_page_instrumentation"] = False
    authorization.write_text(json.dumps(value), encoding="utf-8")
    no_instrumentation = subprocess.run(
        command, cwd=tmp_path, env=env, capture_output=True, text=True, check=False
    )
    assert no_instrumentation.returncode == 1


@pytest.mark.parametrize("exit_code", [0, 7])
def test_playranger_run_step_records_and_returns_exit_code(tmp_path: Path, exit_code: int) -> None:
    executable = tmp_path / "playranger"
    executable.write_text('#!/usr/bin/env bash\nexit "$FAKE_PLAYRANGER_EXIT_CODE"\n', encoding="utf-8")
    executable.chmod(0o755)
    output = tmp_path / "github-output"
    env = os.environ.copy()
    env.update(
        PATH=f"{tmp_path}{os.pathsep}{env['PATH']}",
        GITHUB_OUTPUT=str(output),
        FAKE_PLAYRANGER_EXIT_CODE=str(exit_code),
        PLAYRANGER_GAME_URL="https://example.invalid/game",
        PLAYRANGER_GOAL="find reproducible bugs",
        PLAYRANGER_MAX_STEPS="50",
    )
    result = subprocess.run(
        ["bash", "--noprofile", "--norc", "-e", "-o", "pipefail", "-c", _step_script("Run PlayRanger")],
        cwd=tmp_path,
        env=env,
        capture_output=True,
        text=True,
        check=False,
    )
    assert result.returncode == exit_code
    assert f"exit_code={exit_code}" in output.read_text(encoding="utf-8")


@pytest.mark.parametrize("exit_code", [0, 7])
def test_result_gate_propagates_playranger_exit_code(exit_code: int) -> None:
    env = os.environ.copy()
    env["PLAYRANGER_EXIT_CODE"] = str(exit_code)
    result = subprocess.run(
        ["bash", "--noprofile", "--norc", "-e", "-o", "pipefail", "-c", _step_script("Enforce PlayRanger result")],
        env=env,
        capture_output=True,
        text=True,
        check=False,
    )
    assert result.returncode == exit_code


def test_report_generation_runs_even_after_test_failure() -> None:
    assert "if: always()" in _step("Build CI artifacts (JUnit / SARIF / Markdown)")


def test_ci_workflow_runs_full_test_suite() -> None:
    workflow = CI_PATH.read_text(encoding="utf-8")
    assert re.search(r"^\s+run: pytest(?: tests)? -v$", workflow, re.MULTILINE)
    assert "pytest tests/test_adapters.py -v" not in workflow


def test_ci_workflow_installs_chromium_for_browser_tests() -> None:
    workflow = CI_PATH.read_text(encoding="utf-8")
    assert "python -m playwright install" in workflow
    assert "--with-deps chromium" in workflow
    assert 'RUNNER_OS" == "Linux"' in workflow
