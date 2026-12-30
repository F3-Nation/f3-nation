import os
import shlex
import subprocess
from pathlib import Path

import pytest
import yaml

from utilities import storage

REPO_ROOT = Path(__file__).resolve().parents[4]
CALLER_WORKFLOW = REPO_ROOT / ".github/workflows/deploy-slackbot.yml"
OVERRIDE_FLAGS = {
    "--set-env-vars",
    "--clear-env-vars",
    "--remove-env-vars",
    "--env-vars-file",
}


def _workflow_jobs(path: Path) -> dict:
    workflow = yaml.safe_load(path.read_text())
    assert isinstance(workflow, dict)
    jobs = workflow.get("jobs")
    assert isinstance(jobs, dict)
    return jobs


def _job(jobs: dict, name: str) -> dict:
    job = jobs.get(name)
    assert isinstance(job, dict), f"Missing workflow job {name!r}"
    return job


def _deploy_action(job: dict) -> dict:
    steps = job.get("steps", [])
    step = next(
        (
            candidate
            for candidate in steps
            if candidate.get("uses", "").startswith("google-github-actions/deploy-cloudrun@")
            and "flags" in candidate.get("with", {})
        ),
        None,
    )
    assert step is not None, "Missing Cloud Run deploy action with flags"
    return step


def _flags(job: dict, key: str, environment: str) -> None:
    flags_value = job.get("with", {}).get(key)
    assert isinstance(flags_value, str), f"Missing {key!r} workflow value"
    tokens = shlex.split(flags_value)
    update_values: list[str] = []

    index = 0
    while index < len(tokens):
        token = tokens[index]
        name, separator, value = token.partition("=")
        assert name not in OVERRIDE_FLAGS, f"Unexpected environment override flag: {token}"
        if name == "--update-env-vars":
            if separator:
                update_values.append(value)
            else:
                index += 1
                assert index < len(tokens), "--update-env-vars is missing its value"
                update_values.append(tokens[index])
        index += 1

    assert len(update_values) == 1, "Expected exactly one --update-env-vars flag"
    assignments = [entry.split("=", maxsplit=1) for entry in update_values[0].split(",")]
    environment_values = [value for name, *rest in assignments if name == "SLACKBOT_ENV" for value in rest]
    assert environment_values == [environment]


def test_service_deploy_blocks_set_slackbot_environment_and_forward_flags():
    caller_jobs = _workflow_jobs(CALLER_WORKFLOW)
    caller = _job(caller_jobs, "deploy-main")
    assert caller.get("uses") == "./.github/workflows/_deploy-cloudrun.yml"
    for flag_name, environment in (("staging_flags", "staging"), ("prod_flags", "production")):
        _flags(caller, flag_name, environment)

    reusable_jobs = _workflow_jobs(REPO_ROOT / ".github/workflows/_deploy-cloudrun.yml")
    staging_action = _deploy_action(_job(reusable_jobs, "deploy-staging"))
    prod_action = _deploy_action(_job(reusable_jobs, "deploy-prod"))
    assert staging_action["with"]["flags"] == "${{ inputs.staging_flags || inputs.flags }}"
    assert prod_action["with"]["flags"] == "${{ inputs.prod_flags || inputs.flags }}"


def test_scripts_job_deploy_blocks_set_slackbot_environment_and_forward_flags():
    caller_jobs = _workflow_jobs(CALLER_WORKFLOW)
    caller = _job(caller_jobs, "deploy-scripts")
    assert caller.get("uses") == "./.github/workflows/_deploy-cloudrun-job.yml"
    for flag_name, environment in (("staging_flags", "staging"), ("prod_flags", "production")):
        _flags(caller, flag_name, environment)

    reusable_jobs = _workflow_jobs(REPO_ROOT / ".github/workflows/_deploy-cloudrun-job.yml")
    staging_step = next(
        step
        for step in _job(reusable_jobs, "deploy-staging")["steps"]
        if step.get("name") == "Deploy Cloud Run Job (staging)"
    )
    prod_step = next(
        step
        for step in _job(reusable_jobs, "deploy-prod")["steps"]
        if step.get("name") == "Deploy Cloud Run Job (prod)"
    )
    assert staging_step["env"]["FLAGS"] == "${{ inputs.staging_flags || inputs.flags }}"
    assert prod_step["env"]["FLAGS"] == "${{ inputs.prod_flags || inputs.flags }}"


@pytest.mark.parametrize("job_name", ["deploy-main", "deploy-scripts"])
@pytest.mark.parametrize("flag_name", ["staging_flags", "prod_flags"])
def test_deploys_do_not_mount_the_retired_slack_installation_buckets(job_name: str, flag_name: str):
    # Slack installations live in `slack_spaces`; the old file buckets hold plain-text copies of long-lived bot tokens.
    flags = _job(_workflow_jobs(CALLER_WORKFLOW), job_name)["with"][flag_name]
    assert "oauth_installations" not in flags
    assert "bot-oauth-installation" not in flags


def _calendar_volume(flags_value: str) -> str:
    [volume] = [token for token in shlex.split(flags_value) if token.startswith("--add-volume=name=calendar-images,")]
    return volume


# Deployed, calendar images are written and deleted through this mount, so it
# alone decides which bucket they land in; it must match where storage builds
# their public URLs, and Staging must never mount Production's bucket.
@pytest.mark.parametrize("job_name", ["deploy-main", "deploy-scripts"])
def test_calendar_volume_matches_where_storage_builds_calendar_urls(job_name):
    job = _job(_workflow_jobs(CALLER_WORKFLOW), job_name)
    assert _calendar_volume(job["with"]["staging_flags"]) == (
        "--add-volume=name=calendar-images,type=cloud-storage,"
        f"bucket=f3-public-images-staging,mount-options=only-dir={storage.CALENDAR_IMAGES}"
    )
    assert _calendar_volume(job["with"]["prod_flags"]) == (
        f"--add-volume=name=calendar-images,type=cloud-storage,bucket={storage.CALENDAR_IMAGES_BUCKET}"
    )


@pytest.mark.parametrize(
    "flags",
    [
        "--update-env-vars=SLACKBOT_ENV=staging --set-env-vars=SLACKBOT_ENV=production",
        "--update-env-vars SLACKBOT_ENV=staging --clear-env-vars SLACKBOT_ENV",
        "--update-env-vars=SLACKBOT_ENV=staging --remove-env-vars=SLACKBOT_ENV",
        "--update-env-vars=SLACKBOT_ENV=staging --env-vars-file vars.yaml",
        "--update-env-vars=SLACKBOT_ENV=staging --other=1 --update-env-vars=SLACKBOT_ENV=staging",
    ],
)
def test_flags_reject_conflicting_or_duplicate_environment_flags(flags: str):
    with pytest.raises(AssertionError):
        _flags({"with": {"staging_flags": flags}}, "staging_flags", "staging")


def _run_cloud_run_env(
    tmp_path: Path,
    target: str,
    contents: str,
    secret_exists: bool,
    legacy_state: str = "absent",
    extra_env: dict | None = None,
):
    source_script = REPO_ROOT / "apps/slackbot/scripts/cloud-run-env.sh"
    scripts_dir = tmp_path / "scripts"
    scripts_dir.mkdir()
    script = scripts_dir / "cloud-run-env.sh"
    script.write_text(source_script.read_text())
    script.chmod(0o755)
    (tmp_path / f".env.cloud-run.{target}").write_text(contents)

    bin_dir = tmp_path / "bin"
    bin_dir.mkdir()
    log_path = tmp_path / "gcloud.log"
    secret_input_path = tmp_path / "secret-input"
    secret_state_path = tmp_path / "email-server-secret"
    if secret_exists:
        secret_state_path.write_text("previous-synthetic-value")
    stub_gcloud = bin_dir / "gcloud"
    stub_gcloud.write_text(
        "#!/usr/bin/env bash\n"
        # The script runs gcloud calls in parallel, so each call must be logged in a single write.
        'printf -v call "%q " "$@"\n'
        'printf "%s\\n" "$call" >> "$GCLOUD_LOG"\n'
        'if [[ "$1 $2 $3" == "secrets describe sendgrid-api-key" ]]; then\n'
        '  case "$GCLOUD_LEGACY_SECRET_STATE" in\n'
        '    absent) printf "WARNING: Synthetic diagnostic before status.\\n'
        "ERROR: (gcloud.secrets.describe) NOT_FOUND: "
        'Secret [projects/synthetic/secrets/sendgrid-api-key] not found.\\n" >&2; exit 1 ;;\n'
        '    lookup-denied) printf "ERROR: (gcloud.secrets.describe) PERMISSION_DENIED: '
        'Permission denied; diagnostic mentions NOT_FOUND: only; synthetic-private-diagnostic.\\n" >&2; exit 1 ;;\n'
        '    lookup-unavailable) printf "ERROR: (gcloud.secrets.describe) UNAVAILABLE: '
        'Retry failed; diagnostic mentions NOT_FOUND: only; synthetic-private-diagnostic.\\n" >&2; exit 1 ;;\n'
        '    lookup-unknown) printf "ERROR: (gcloud.secrets.describe) SYNTHETIC_FAILURE: '
        'synthetic-private-diagnostic.\\n" >&2; exit 1 ;;\n'
        '    lookup-unanchored) printf "Synthetic diagnostic quotes '
        'ERROR: (gcloud.secrets.describe) PERMISSION_DENIED: synthetic-private-diagnostic.\\n" >&2; exit 1 ;;\n'
        '    *) printf "projects/synthetic/secrets/sendgrid-api-key\\n"; exit 0 ;;\n'
        "  esac\n"
        "fi\n"
        'if [[ "$1 $2 $3" == "secrets add-iam-policy-binding sendgrid-api-key" ]]; then\n'
        '  if [[ "$GCLOUD_LEGACY_SECRET_STATE" == "grant-denied" ]]; then\n'
        '    printf "PERMISSION_DENIED: legacy grant rejected\\n" >&2; exit 1\n'
        "  fi\n"
        "  exit 0\n"
        "fi\n"
        'if [[ "$1 $2 $3" == "secrets describe slack-token-encryption-key" ]]; then\n'
        '  case "${GCLOUD_TOKEN_KEY_SECRET_STATE:-present}" in\n'
        '    absent) printf "ERROR: (gcloud.secrets.describe) NOT_FOUND: '
        'Secret [projects/synthetic/secrets/slack-token-encryption-key] not found.\\n" >&2; exit 1 ;;\n'
        '    lookup-denied) printf "ERROR: (gcloud.secrets.describe) PERMISSION_DENIED: '
        'synthetic-private-diagnostic.\\n" >&2; exit 1 ;;\n'
        "  esac\n"
        "fi\n"
        'if [[ "$1 $2 $3" == "secrets describe email-server" ]]; then\n'
        '  test -f "$GCLOUD_EMAIL_SECRET_STATE"; exit $?\n'
        "fi\n"
        'if [[ "$1 $2 $3" == "secrets create email-server" ]]; then\n'
        '  touch "$GCLOUD_EMAIL_SECRET_STATE"; exit 0\n'
        "fi\n"
        'if [[ "$1 $2 $3" == "secrets add-iam-policy-binding email-server" ]]; then\n'
        '  test -f "$GCLOUD_EMAIL_SECRET_STATE"; exit $?\n'
        "fi\n"
        'if [[ "$1 $2 $3 $4 $5" == "secrets versions access latest --secret=email-server" ]]; then\n'
        '  cat "$GCLOUD_EMAIL_SECRET_STATE"; exit $?\n'
        "fi\n"
        'if [[ "$1 $2 $3 $4" == "secrets versions add email-server" ]]; then\n'
        '  cat > "$GCLOUD_SECRET_INPUT"\n'
        '  cp "$GCLOUD_SECRET_INPUT" "$GCLOUD_EMAIL_SECRET_STATE"\n'
        "fi\n"
        'if [[ "$1 $2 $3" == "secrets versions list" ]]; then\n'
        '  if [[ "$*" == *"--limit=1"* ]]; then printf "2\\n"; else printf "2\\n1\\n"; fi\n'
        "fi\n"
        'if [[ "$1 $2 $3" == "projects describe"* ]]; then printf "123456\\n"; fi\n'
        'if [[ "$1 $2 $3 $4" == "run services describe f3-slackbot" ]]; then\n'
        '  printf "service-runtime@example.test\\n"\n'
        "fi\n"
        'if [[ "$1 $2 $3 $4" == "run jobs describe f3-slackbot-scripts"* ]]; then\n'
        '  if [[ "$*" == *"--format=value(name)"* ]]; then\n'
        '    printf "f3-slackbot-scripts\\n"\n'
        "  else\n"
        '    printf "job-runtime@example.test\\n"\n'
        "  fi\n"
        "fi\n"
        "exit 0\n"
    )
    stub_gcloud.chmod(0o755)

    env = {
        "PATH": f"{bin_dir}{os.pathsep}{os.environ['PATH']}",
        "GCLOUD_LOG": str(log_path),
        "GCLOUD_SECRET_INPUT": str(secret_input_path),
        "GCLOUD_EMAIL_SECRET_STATE": str(secret_state_path),
        "GCLOUD_LEGACY_SECRET_STATE": legacy_state,
        **(extra_env or {}),
    }
    result = subprocess.run([str(script), "--env", target], capture_output=True, text=True, env=env)

    log = log_path.read_text() if log_path.exists() else ""
    calls = [shlex.split(line) for line in log.splitlines()]
    return result, calls


@pytest.mark.parametrize("secret_exists", [True, False])
@pytest.mark.parametrize(
    "target,classification,project",
    [("prod", "production", "f3-slackbot"), ("staging", "staging", "f3-slackbot-staging")],
)
def test_cloud_run_env_updates_service_and_job_classification_with_stub_gcloud(
    tmp_path: Path, target: str, classification: str, project: str, secret_exists: bool
):
    smtp_url = "smtp://smtp-user:synthetic%40smtp-pass@smtp.example.test:587"
    sender = "F3, Nation <notifications@example.test>"
    result, calls = _run_cloud_run_env(
        tmp_path,
        target,
        f'EMAIL_SERVER={smtp_url}\nEMAIL_FROM="{sender}"\nSENDGRID_API_KEY=unused-legacy-key\n',
        secret_exists,
    )
    assert result.returncode == 0, result.stdout + result.stderr
    secret_creates = [call for call in calls if call[:3] == ["secrets", "create", "email-server"]]
    assert len(secret_creates) == (0 if secret_exists else 1)
    if secret_creates:
        assert secret_creates[0][secret_creates[0].index("--project") + 1] == project
    secret_grants = [call for call in calls if call[:3] == ["secrets", "add-iam-policy-binding", "email-server"]]
    assert len(secret_grants) == 2
    assert {call[call.index("--member") + 1] for call in secret_grants} == {
        "serviceAccount:service-runtime@example.test",
        "serviceAccount:job-runtime@example.test",
    }
    for call in secret_grants:
        assert call[call.index("--project") + 1] == project
        assert call[call.index("--role") + 1] == "roles/secretmanager.secretAccessor"

    update_calls = [call for call in calls if call[:3] in (["run", "services", "update"], ["run", "jobs", "update"])]
    assert len(update_calls) == 2
    for call in update_calls:
        assert call[call.index("--project") + 1] == project
        env_arg = call[call.index("--update-env-vars") + 1]
        assert env_arg.startswith("^__F3_ENV_DELIM__^")
        env_assignments = [part.lstrip("^") for part in env_arg.split("__F3_ENV_DELIM__")]
        assert env_assignments.count(f"SLACKBOT_ENV={classification}") == 1
        assert env_assignments.count(f"EMAIL_FROM={sender}") == 1
        assert not any(assignment.startswith("EMAIL_SERVER=") for assignment in env_assignments)
        assert set(call[call.index("--remove-env-vars") + 1].split(",")) == {
            "ADMIN_TEAM_ID",
            "F3_API_ACT_FOR_USERS",
            "POSTHOG_KEY",
            "POSTHOG_HOST",
        }

        secret_arg = call[call.index("--update-secrets") + 1]
        assert secret_arg.startswith("^__F3_ENV_DELIM__^")
        secret_assignments = [part.lstrip("^") for part in secret_arg.split("__F3_ENV_DELIM__")]
        assert secret_assignments.count("EMAIL_SERVER=email-server:latest") == 1
        assert not any(assignment.startswith("SENDGRID_API_KEY=") for assignment in secret_assignments)
        assert "--remove-secrets" not in call

    secret_pushes = [call for call in calls if call[:3] == ["secrets", "versions", "add"]]
    assert len(secret_pushes) == 1
    assert secret_pushes[0][3] == "email-server"
    assert "--data-file=-" in secret_pushes[0]
    assert (tmp_path / "secret-input").read_text() == smtp_url
    assert smtp_url not in (tmp_path / "gcloud.log").read_text()
    assert smtp_url not in result.stdout + result.stderr
    assert "unused-legacy-key" not in (tmp_path / "gcloud.log").read_text()


@pytest.mark.parametrize("target,project", [("prod", "f3-slackbot"), ("staging", "f3-slackbot-staging")])
@pytest.mark.parametrize("legacy_exists", [True, False])
def test_legacy_secret_rollback_access_uses_metadata_and_grants_only(
    tmp_path: Path, target: str, project: str, legacy_exists: bool
):
    result, calls = _run_cloud_run_env(
        tmp_path,
        target,
        "EMAIL_FROM=notifications@example.test\n",
        secret_exists=True,
        legacy_state="exists" if legacy_exists else "absent",
    )
    assert result.returncode == 0, result.stdout + result.stderr
    legacy_calls = [call for call in calls if any("sendgrid-api-key" in argument for argument in call)]
    metadata_calls = [call for call in legacy_calls if call[:3] == ["secrets", "describe", "sendgrid-api-key"]]
    assert len(metadata_calls) == 1
    assert metadata_calls[0][metadata_calls[0].index("--project") + 1] == project
    grants = [call for call in legacy_calls if call[:3] == ["secrets", "add-iam-policy-binding", "sendgrid-api-key"]]
    assert len(grants) == (2 if legacy_exists else 0)
    if legacy_exists:
        assert {call[call.index("--member") + 1] for call in grants} == {
            "serviceAccount:service-runtime@example.test",
            "serviceAccount:job-runtime@example.test",
        }
        for call in grants:
            assert call[call.index("--project") + 1] == project
            assert call[call.index("--role") + 1] == "roles/secretmanager.secretAccessor"
    assert len(legacy_calls) == len(metadata_calls) + len(grants)
    assert not (tmp_path / "secret-input").exists()

    update_calls = [call for call in calls if call[:3] in (["run", "services", "update"], ["run", "jobs", "update"])]
    assert len(update_calls) == 2
    for call in update_calls:
        assert "--remove-secrets" not in call
        assert "SENDGRID_API_KEY" not in call[call.index("--update-secrets") + 1]


@pytest.mark.parametrize("target", ["prod", "staging"])
@pytest.mark.parametrize(
    "legacy_state,expected_status",
    [
        ("grant-denied", None),
        ("lookup-denied", "PERMISSION_DENIED"),
        ("lookup-unavailable", "UNAVAILABLE"),
        ("lookup-unknown", "UNKNOWN"),
        ("lookup-unanchored", "UNKNOWN"),
    ],
)
def test_legacy_rollback_access_failure_aborts_before_runtime_updates(
    tmp_path: Path, target: str, legacy_state: str, expected_status: str | None
):
    result, calls = _run_cloud_run_env(
        tmp_path,
        target,
        "EMAIL_FROM=notifications@example.test\n",
        secret_exists=True,
        legacy_state=legacy_state,
    )
    assert result.returncode != 0
    assert "sendgrid-api-key" in result.stdout
    if legacy_state == "grant-denied":
        assert "Failed to grant IAM access" in result.stdout
    else:
        assert "ERROR:" in result.stdout
        assert f"(status: {expected_status})" in result.stdout
        assert "diagnostic mentions" not in result.stdout + result.stderr
        assert "synthetic-private-diagnostic" not in result.stdout + result.stderr
    assert not any(call[:3] in (["run", "services", "update"], ["run", "jobs", "update"]) for call in calls)
    assert not any(
        call[:2] == ["secrets", "versions"] and any("sendgrid-api-key" in argument for argument in call)
        for call in calls
    )
    assert not (tmp_path / "secret-input").exists()


@pytest.mark.parametrize("target", ["prod", "staging"])
@pytest.mark.parametrize("secret_exists", [True, False])
def test_missing_email_server_preserves_existing_secret_or_aborts_before_runtime_updates(
    tmp_path: Path, target: str, secret_exists: bool
):
    result, calls = _run_cloud_run_env(tmp_path, target, "EMAIL_FROM=notifications@example.test\n", secret_exists)
    assert "SKIP: EMAIL_SERVER (empty)" in result.stdout
    assert not (tmp_path / "secret-input").exists()
    assert not any(call[:3] == ["secrets", "create", "email-server"] for call in calls)
    assert not any(call[:3] == ["secrets", "versions", "add"] for call in calls)
    assert any(call[:3] == ["secrets", "add-iam-policy-binding", "email-server"] for call in calls)

    update_calls = [call for call in calls if call[:3] in (["run", "services", "update"], ["run", "jobs", "update"])]
    if secret_exists:
        assert result.returncode == 0, result.stdout + result.stderr
        assert (tmp_path / "email-server-secret").read_text() == "previous-synthetic-value"
        assert len(update_calls) == 2
        for call in update_calls:
            secret_arg = call[call.index("--update-secrets") + 1]
            secret_assignments = [part.lstrip("^") for part in secret_arg.split("__F3_ENV_DELIM__")]
            assert secret_assignments.count("EMAIL_SERVER=email-server:latest") == 1
    else:
        assert result.returncode != 0
        assert "Failed to grant IAM access for secret email-server" in result.stdout
        assert not update_calls


FERNET_KEY_A = "A" * 43 + "="
FERNET_KEY_B = "b-_9" * 10 + "xyz="


@pytest.mark.parametrize(
    "value",
    [
        "set-yourself",
        FERNET_KEY_A[:-1],
        f"{FERNET_KEY_A},",
        f"{FERNET_KEY_A},set-yourself",
        "A" * 43 + "+",
        "A" * 42 + "/=",
    ],
)
def test_invalid_token_encryption_key_aborts_before_any_cloud_call(tmp_path: Path, value: str):
    result, calls = _run_cloud_run_env(
        tmp_path, "staging", f"SLACK_TOKEN_ENCRYPTION_KEY={value}\nEMAIL_FROM=n@example.test\n", secret_exists=True
    )
    assert result.returncode != 0
    assert "SLACK_TOKEN_ENCRYPTION_KEY must be" in result.stdout
    assert calls == []
    assert value not in result.stdout + result.stderr


@pytest.mark.parametrize(
    "state,message",
    [
        ("absent", "SLACK_TOKEN_ENCRYPTION_KEY is required"),
        ("lookup-denied", "Failed to inspect secret slack-token-encryption-key"),
    ],
)
def test_empty_token_encryption_key_without_a_readable_secret_aborts_before_any_change(
    tmp_path: Path, state: str, message: str
):
    result, calls = _run_cloud_run_env(
        tmp_path,
        "staging",
        "EMAIL_SERVER=smtp://changed.example.test\n",
        secret_exists=True,
        extra_env={"GCLOUD_TOKEN_KEY_SECRET_STATE": state},
    )
    assert result.returncode != 0
    assert message in result.stdout
    assert calls == [
        [
            "secrets",
            "describe",
            "slack-token-encryption-key",
            "--project",
            "f3-slackbot-staging",
            "--format=value(name)",
        ]
    ]
    assert "synthetic-private-diagnostic" not in result.stdout + result.stderr


def test_empty_token_encryption_key_keeps_an_existing_secret(tmp_path: Path):
    result, calls = _run_cloud_run_env(
        tmp_path, "staging", "EMAIL_SERVER=smtp://changed.example.test\n", secret_exists=True
    )
    assert result.returncode == 0, result.stdout + result.stderr
    assert "SKIP: SLACK_TOKEN_ENCRYPTION_KEY (empty)" in result.stdout
    assert not any(call[:4] == ["secrets", "versions", "add", "slack-token-encryption-key"] for call in calls)
    update_calls = [call for call in calls if call[:3] in (["run", "services", "update"], ["run", "jobs", "update"])]
    assert len(update_calls) == 2
    for call in update_calls:
        assert (
            "SLACK_TOKEN_ENCRYPTION_KEY=slack-token-encryption-key:latest" in call[call.index("--update-secrets") + 1]
        )


def test_token_encryption_key_list_is_pushed_without_destroying_earlier_versions(tmp_path: Path):
    key_list = f"{FERNET_KEY_A}, {FERNET_KEY_B}"
    result, calls = _run_cloud_run_env(
        tmp_path,
        "staging",
        f"SLACK_TOKEN_ENCRYPTION_KEY={key_list}\nEMAIL_SERVER=smtp://changed.example.test\n",
        secret_exists=True,
    )
    assert result.returncode == 0, result.stdout + result.stderr
    pushes = [call for call in calls if call[:4] == ["secrets", "versions", "add", "slack-token-encryption-key"]]
    assert len(pushes) == 1
    destroys = [call for call in calls if call[:3] == ["secrets", "versions", "destroy"]]
    # Other secrets still drop their earlier versions; the encryption key keeps them.
    assert any("--secret=email-server" in call for call in destroys)
    assert not any("--secret=slack-token-encryption-key" in call for call in destroys)
    assert FERNET_KEY_A not in result.stdout + result.stderr


def test_values_inherited_from_the_shell_are_ignored(tmp_path: Path):
    result, calls = _run_cloud_run_env(
        tmp_path,
        "staging",
        "EMAIL_FROM=n@example.test\n",
        secret_exists=True,
        extra_env={"SLACK_TOKEN_ENCRYPTION_KEY": FERNET_KEY_A, "ADMIN_TEAM_ID": "T_INHERITED"},
    )
    assert result.returncode == 0, result.stdout + result.stderr
    assert not any(call[:4] == ["secrets", "versions", "add", "slack-token-encryption-key"] for call in calls)
    update_calls = [call for call in calls if call[:3] in (["run", "services", "update"], ["run", "jobs", "update"])]
    assert len(update_calls) == 2
    for call in update_calls:
        assert "T_INHERITED" not in call[call.index("--update-env-vars") + 1]
        assert set(call[call.index("--remove-env-vars") + 1].split(",")) == {
            "ADMIN_TEAM_ID",
            "F3_API_ACT_FOR_USERS",
            "POSTHOG_KEY",
            "POSTHOG_HOST",
        }


def test_posthog_host_is_set_when_present_and_removed_when_cleared(tmp_path: Path):
    (tmp_path / "on").mkdir()
    (tmp_path / "off").mkdir()
    host = "https://eu.i.posthog.com"
    on, on_calls = _run_cloud_run_env(
        tmp_path / "on",
        "staging",
        f"EMAIL_FROM=n@example.test\nPOSTHOG_HOST={host}\n",
        secret_exists=True,
    )
    assert on.returncode == 0, on.stdout + on.stderr
    for call in [c for c in on_calls if c[:3] in (["run", "services", "update"], ["run", "jobs", "update"])]:
        assert f"POSTHOG_HOST={host}" in call[call.index("--update-env-vars") + 1].split("__F3_ENV_DELIM__")
        assert "POSTHOG_HOST" not in call[call.index("--remove-env-vars") + 1].split(",")

    off, off_calls = _run_cloud_run_env(
        tmp_path / "off",
        "staging",
        "EMAIL_FROM=n@example.test\nPOSTHOG_HOST=\n",
        secret_exists=True,
    )
    assert off.returncode == 0, off.stdout + off.stderr
    for call in [c for c in off_calls if c[:3] in (["run", "services", "update"], ["run", "jobs", "update"])]:
        assert "POSTHOG_HOST=" not in call[call.index("--update-env-vars") + 1]
        assert "POSTHOG_HOST" in call[call.index("--remove-env-vars") + 1].split(",")


def test_acting_for_users_is_set_when_on_and_removed_when_cleared(tmp_path: Path):
    (tmp_path / "on").mkdir()
    (tmp_path / "off").mkdir()
    on, on_calls = _run_cloud_run_env(
        tmp_path / "on",
        "staging",
        "EMAIL_FROM=n@example.test\nF3_API_ACT_FOR_USERS=true\n",
        secret_exists=True,
    )
    assert on.returncode == 0, on.stdout + on.stderr
    for call in [c for c in on_calls if c[:3] in (["run", "services", "update"], ["run", "jobs", "update"])]:
        assert "F3_API_ACT_FOR_USERS=true" in call[call.index("--update-env-vars") + 1].split("__F3_ENV_DELIM__")
        assert "F3_API_ACT_FOR_USERS" not in call[call.index("--remove-env-vars") + 1].split(",")

    off, off_calls = _run_cloud_run_env(
        tmp_path / "off",
        "staging",
        "EMAIL_FROM=n@example.test\nF3_API_ACT_FOR_USERS=\n",
        secret_exists=True,
    )
    assert off.returncode == 0, off.stdout + off.stderr
    for call in [c for c in off_calls if c[:3] in (["run", "services", "update"], ["run", "jobs", "update"])]:
        assert "F3_API_ACT_FOR_USERS" not in call[call.index("--update-env-vars") + 1]
        assert "F3_API_ACT_FOR_USERS" in call[call.index("--remove-env-vars") + 1].split(",")


@pytest.mark.parametrize("slot,smtp_port", [(0, 1025), (3, 1325)])
def test_local_email_defaults_follow_checkout_mailpit_port(tmp_path: Path, slot: int, smtp_port: int):
    env_file = tmp_path / "apps/slackbot/.env"
    env_file.parent.mkdir(parents=True)
    env_file.write_text((REPO_ROOT / "apps/slackbot/.env.example").read_text())
    port_script = tmp_path / "scripts/lib/local-ports.sh"
    port_script.parent.mkdir(parents=True)
    port_script.write_text((REPO_ROOT / "scripts/lib/local-ports.sh").read_text())
    subprocess.run(
        [
            "bash",
            "-c",
            'source "$1"; write_local_ports "$3"; load_local_ports; rewrite_env_ports "$2"',
            "test-local-smtp",
            str(port_script),
            str(env_file),
            str(slot),
        ],
        check=True,
        capture_output=True,
        text=True,
        env={"PATH": os.environ["PATH"]},
    )
    assignments = dict(
        line.split("=", maxsplit=1) for line in env_file.read_text().splitlines() if line and not line.startswith("#")
    )
    assert assignments["EMAIL_SERVER"] == f"smtp://localhost:{smtp_port}"
    assert assignments["EMAIL_FROM"] == "F3 Nation <no-reply@f3local.dev>"
    if slot:
        assert f"F3_MAILPIT_SMTP_PORT={smtp_port}\n" in (tmp_path / ".env").read_text()


def test_posthog_key_is_set_on_the_service_and_scripts_job_as_a_plain_env_var(tmp_path: Path):
    result, calls = _run_cloud_run_env(
        tmp_path,
        "staging",
        "EMAIL_FROM=n@example.test\nPOSTHOG_KEY=phc_synthetic\n",
        secret_exists=True,
    )
    assert result.returncode == 0, result.stdout + result.stderr
    update_calls = [call for call in calls if call[:3] in (["run", "services", "update"], ["run", "jobs", "update"])]
    assert len(update_calls) == 2
    for call in update_calls:
        assert "POSTHOG_KEY=phc_synthetic" in call[call.index("--update-env-vars") + 1].split("__F3_ENV_DELIM__")
        assert "POSTHOG_KEY" not in call[call.index("--update-secrets") + 1]


def test_posthog_key_is_removed_from_the_service_and_scripts_job_when_cleared(tmp_path: Path):
    (tmp_path / "on").mkdir()
    (tmp_path / "off").mkdir()
    on, on_calls = _run_cloud_run_env(
        tmp_path / "on",
        "staging",
        "EMAIL_FROM=n@example.test\nPOSTHOG_KEY=phc_synthetic\n",
        secret_exists=True,
    )
    assert on.returncode == 0, on.stdout + on.stderr
    on_updates = [c for c in on_calls if c[:3] in (["run", "services", "update"], ["run", "jobs", "update"])]
    assert len(on_updates) == 2
    for call in on_updates:
        assert "POSTHOG_KEY" not in call[call.index("--remove-env-vars") + 1].split(",")

    off, off_calls = _run_cloud_run_env(
        tmp_path / "off",
        "staging",
        "EMAIL_FROM=n@example.test\nPOSTHOG_KEY=\n",
        secret_exists=True,
    )
    assert off.returncode == 0, off.stdout + off.stderr
    off_updates = [c for c in off_calls if c[:3] in (["run", "services", "update"], ["run", "jobs", "update"])]
    assert len(off_updates) == 2
    for call in off_updates:
        assert "POSTHOG_KEY=" not in call[call.index("--update-env-vars") + 1]
        assert "POSTHOG_KEY" in call[call.index("--remove-env-vars") + 1].split(",")


@pytest.mark.parametrize("var", ["POSTHOG_HOST", "POSTHOG_KEY", "EMAIL_SERVER"])
def test_a_value_containing_the_gcloud_delimiter_is_rejected_before_any_cloud_call(tmp_path: Path, var: str):
    result, calls = _run_cloud_run_env(
        tmp_path,
        "staging",
        f"EMAIL_FROM=n@example.test\n{var}=https://eu.i.posthog.com__F3_ENV_DELIM__SLACKBOT_ENV=production\n",
        secret_exists=True,
    )
    assert result.returncode != 0
    assert f"{var} must not contain __F3_ENV_DELIM__" in result.stdout
    assert calls == []


def test_an_ordinary_posthog_host_url_is_accepted(tmp_path: Path):
    result, calls = _run_cloud_run_env(
        tmp_path,
        "staging",
        "EMAIL_FROM=n@example.test\nPOSTHOG_HOST=https://us.i.posthog.com/ingest?x=1&y=2\n",
        secret_exists=True,
    )
    assert result.returncode == 0, result.stdout + result.stderr
    updates = [c for c in calls if c[:3] in (["run", "services", "update"], ["run", "jobs", "update"])]
    assert len(updates) == 2


@pytest.mark.parametrize("workflow", ["_deploy-cloudrun.yml", "_deploy-cloudrun-job.yml"])
def test_staging_deploy_waits_for_one_approval(workflow):
    # Each job in an environment with required reviewers waits for its own
    # approval, so only deploy-staging may run in the staging environment: it
    # builds the image itself, and production promotes that image.
    jobs = _workflow_jobs(REPO_ROOT / ".github/workflows" / workflow)

    def environment(job: dict):
        value = job.get("environment")
        return value.get("name") if isinstance(value, dict) else value

    staging_jobs = [name for name, job in jobs.items() if environment(job) == "${{ inputs.staging_environment }}"]
    assert staging_jobs == ["deploy-staging"]

    staging = _job(jobs, "deploy-staging")
    assert any("docker push" in step.get("run", "") for step in staging["steps"])
    needs = _job(jobs, "deploy-prod")["needs"]
    assert "deploy-staging" in ([needs] if isinstance(needs, str) else needs)

    # Staging deploys, and production promotes, the image this job built.
    deploy_prod = _job(jobs, "deploy-prod")
    assert staging["outputs"]["image"] == "${{ steps.meta.outputs.image }}"
    if workflow == "_deploy-cloudrun.yml":
        assert _deploy_action(staging)["with"]["image"] == "${{ steps.meta.outputs.image }}"
        [promote] = [s for s in deploy_prod["steps"] if "STAGING_IMAGE" in s.get("env", {})]
        assert promote["env"]["STAGING_IMAGE"] == "${{ needs.deploy-staging.outputs.image }}"
    else:
        [deploy] = [s for s in staging["steps"] if s.get("name") == "Deploy Cloud Run Job (staging)"]
        assert deploy["env"]["IMAGE"] == "${{ steps.meta.outputs.image }}@${{ steps.digest.outputs.digest }}"
        [promote] = [s for s in deploy_prod["steps"] if "DIGEST" in s.get("env", {})]
        for key in ("version", "image", "digest"):
            assert promote["env"][key.upper()] == f"${{{{ needs.deploy-staging.outputs.{key} }}}}"
        # The Analytics cleanup jobs consume the staging image this output names.
        doc = yaml.safe_load((REPO_ROOT / ".github/workflows" / workflow).read_text())
        assert (
            doc[True]["workflow_call"]["outputs"]["staging_image"]["value"]
            == "${{ jobs.deploy-staging.outputs.image }}@${{ jobs.deploy-staging.outputs.digest }}"
        )


@pytest.mark.parametrize(
    "target,url",
    [
        ("staging", "https://api.f3nation.com"),
        ("staging", "https://api.f3nation.com/"),
        ("staging", "http://staging.api.f3nation.com"),
        ("staging", "https://staging.api.f3nation.com/v1"),
        ("staging", "   "),
        ("prod", "https://staging.api.f3nation.com"),
        ("prod", "https://staging.api.f3nation.com/"),
        ("prod", "http://api.f3nation.com"),
    ],
)
def test_mismatched_api_base_url_aborts_before_any_cloud_call(tmp_path: Path, target: str, url: str):
    result, calls = _run_cloud_run_env(
        tmp_path,
        target,
        f"F3_API_BASE_URL={url}\nEMAIL_FROM=n@example.test\n",
        secret_exists=True,
    )
    assert result.returncode != 0
    assert f"F3_API_BASE_URL for --env {target}" in result.stdout
    assert calls == []


@pytest.mark.parametrize(
    "target,name,value",
    [
        ("staging", "MAP_REVALIDATION_URL", "https://api.f3nation.com/v1/map/revalidate"),
        ("staging", "FILE_BUCKET_PREFIX", "f3-public-images"),
        ("prod", "MAP_REVALIDATION_URL", "https://staging.api.f3nation.com/v1/map/revalidate"),
        ("prod", "FILE_BUCKET_PREFIX", "f3-public-images-staging"),
    ],
)
def test_mismatched_environment_value_aborts_before_any_cloud_call(tmp_path: Path, target: str, name: str, value: str):
    result, calls = _run_cloud_run_env(
        tmp_path,
        target,
        f"{name}={value}\nEMAIL_FROM=n@example.test\n",
        secret_exists=True,
    )
    assert result.returncode != 0
    assert f"{name} for --env {target}" in result.stdout
    assert calls == []


@pytest.mark.parametrize(
    "target,name,value",
    [
        ("staging", "MAP_REVALIDATION_URL", "https://staging.api.f3nation.com/v1/map/revalidate"),
        ("staging", "FILE_BUCKET_PREFIX", "f3-public-images-staging"),
        ("prod", "MAP_REVALIDATION_URL", "https://api.f3nation.com/v1/map/revalidate"),
        ("prod", "FILE_BUCKET_PREFIX", "f3-public-images"),
    ],
)
def test_matching_environment_value_is_accepted(tmp_path: Path, target: str, name: str, value: str):
    result, calls = _run_cloud_run_env(
        tmp_path,
        target,
        f"{name}={value}\nEMAIL_FROM=n@example.test\n",
        secret_exists=True,
    )
    assert result.returncode == 0, result.stdout + result.stderr
    updates = [c for c in calls if c[:3] in (["run", "services", "update"], ["run", "jobs", "update"])]
    assert len(updates) == 2
    for call in updates:
        env_assignments = [
            part.lstrip("^") for part in call[call.index("--update-env-vars") + 1].split("__F3_ENV_DELIM__")
        ]
        assert f"{name}={value}" in env_assignments


@pytest.mark.parametrize(
    "target,url",
    [
        ("staging", "https://staging.api.f3nation.com"),
        ("staging", "https://staging.api.f3nation.com/"),
        ("staging", "HTTPS://Staging.API.F3Nation.com//"),
        ("prod", "https://api.f3nation.com"),
        ("prod", "https://api.f3nation.com/"),
    ],
)
def test_matching_api_base_url_is_accepted(tmp_path: Path, target: str, url: str):
    result, calls = _run_cloud_run_env(
        tmp_path,
        target,
        f"F3_API_BASE_URL={url}\nEMAIL_FROM=n@example.test\n",
        secret_exists=True,
    )
    assert result.returncode == 0, result.stdout + result.stderr
    updates = [c for c in calls if c[:3] in (["run", "services", "update"], ["run", "jobs", "update"])]
    assert len(updates) == 2
    for call in updates:
        env_assignments = [
            part.lstrip("^") for part in call[call.index("--update-env-vars") + 1].split("__F3_ENV_DELIM__")
        ]
        assert f"F3_API_BASE_URL={url}" in env_assignments


def test_cloud_run_example_points_api_base_url_at_staging():
    example = (REPO_ROOT / "apps/slackbot/.env.cloud-run.example").read_text()
    assignments = dict(
        line.split("=", maxsplit=1) for line in example.splitlines() if line and not line.startswith("#")
    )
    assert assignments["F3_API_BASE_URL"] == "https://staging.api.f3nation.com"
    assert assignments["MAP_REVALIDATION_URL"].startswith("https://staging.api.f3nation.com/")
    assert assignments["FILE_BUCKET_PREFIX"].endswith("-staging")
