import json
import os
import shlex
import subprocess
from pathlib import Path

import pytest
import yaml

REPO_ROOT = Path(__file__).resolve().parents[4]
WORKFLOW = REPO_ROOT / ".github/workflows/ci.yml"
IMAGE_LIST = REPO_ROOT / ".github/docker-images.json"
SELECTED_MATRIX = "${{ fromJson(needs.docker-select.outputs.matrix) }}"
SCRIPTS_IMAGE = {"app": "slackbot-scripts", "dockerfile": "apps/slackbot/scripts/Dockerfile"}
STAGING_REFRESH_IMAGE = {"app": "staging-refresh", "dockerfile": "tooling/scripts/Dockerfile.staging-refresh"}
# The Next.js apps share one Dockerfile; the APP build arg picks the app.
NEXTJS_DOCKERFILE = "apps/Dockerfile.nextjs"
NEXTJS_APPS = {"admin", "identity", "map", "me", "region-pages"}
ALL_IMAGES = {
    "admin",
    "analytics",
    "api",
    "identity",
    "map",
    "me",
    "region-pages",
    "slackbot",
    "slackbot-scripts",
    "staging-refresh",
}


@pytest.fixture
def workflow():
    return yaml.safe_load(WORKFLOW.read_text())


def _images(job: dict) -> list[dict]:
    matrix = job["strategy"]["matrix"]
    if matrix == SELECTED_MATRIX:
        # docker-build's matrix is the subset of the image list that
        # scripts/select-docker-images.sh selects for the PR.
        return [{"app": i["app"], "dockerfile": i["dockerfile"]} for i in json.loads(IMAGE_LIST.read_text())]
    if "include" in matrix:
        return matrix["include"]
    return [{"app": app, "dockerfile": f"apps/{app}/Dockerfile"} for app in matrix["app"]]


def _build_steps(job: dict) -> list[dict]:
    return [step for step in job["steps"] if step.get("uses", "").startswith("docker/build-push-action@")]


def test_image_list_names_real_workspaces_and_files():
    # The selector reports a stale entry only on later PRs: a PR that edits
    # the image list builds every image before that check runs. The globs
    # mirror `packages:` in pnpm-workspace.yaml.
    workspaces = {
        json.loads(p.read_text())["name"]
        for pattern in ("apps/*/package.json", "packages/*/package.json", "tooling/*/package.json")
        for p in REPO_ROOT.glob(pattern)
    }
    for image in json.loads(IMAGE_LIST.read_text()):
        assert (REPO_ROOT / image["dockerfile"]).is_file(), image["app"]
        for package in image["packages"]:
            assert package in workspaces, f"{image['app']}: no workspace named {package}"
        for path in image["paths"]:
            assert (REPO_ROOT / path).is_file(), f"{image['app']}: {path} is not a file"


@pytest.mark.parametrize("job_name", ["docker-build", "docker-cache-refresh"])
def test_scripts_image_has_its_own_matrix_entry_and_cache_identity(workflow: dict, job_name: str):
    images = _images(workflow["jobs"][job_name])
    assert images.count(SCRIPTS_IMAGE) == 1
    assert images.count(STAGING_REFRESH_IMAGE) == 1
    apps = [image["app"] for image in images]
    assert len(apps) == len(set(apps)), "Images must not overwrite each other's cache"
    assert set(apps) == ALL_IMAGES
    for image in images:
        assert (REPO_ROOT / image["dockerfile"]).is_file()
        if image["app"] in NEXTJS_APPS:
            assert image["dockerfile"] == NEXTJS_DOCKERFILE
        elif image not in (SCRIPTS_IMAGE, STAGING_REFRESH_IMAGE):
            assert image["dockerfile"] == f"apps/{image['app']}/Dockerfile"


@pytest.mark.parametrize("job_name", ["docker-build", "docker-cache-refresh"])
def test_every_build_path_uses_selected_dockerfile_and_root_context(workflow: dict, job_name: str):
    job = workflow["jobs"][job_name]
    builds = _build_steps(job)
    assert len(builds) == (3 if job_name == "docker-build" else 4)
    for step in builds:
        arguments = step["with"]
        assert arguments["context"] == "."
        assert arguments["file"] == "${{ matrix.dockerfile }}"
        assert arguments["build-args"] == "APP=${{ matrix.app }}"
        assert arguments["platforms"] == "linux/amd64"
        assert arguments["push"] is False


def test_pr_validation_runs_for_scripts_changes_without_registry_write_access(workflow: dict):
    # PyYAML's YAML 1.1 loader treats the GitHub Actions key `on` as True.
    events = workflow[True]
    assert events["pull_request"]["branches"] == ["**"]
    assert {"opened", "synchronize", "reopened"} <= set(events["pull_request"]["types"])
    assert "paths" not in events["pull_request"]
    assert "paths-ignore" not in events["pull_request"]
    select = workflow["jobs"]["docker-select"]
    assert select["if"] == "github.event_name == 'pull_request'"
    assert "permissions" not in select, "docker-select needs only the workflow's contents: read"
    job = workflow["jobs"]["docker-build"]
    assert job["needs"] == "docker-select"
    assert job["if"] == "github.event_name == 'pull_request' && needs.docker-select.outputs.count != '0'"
    assert job["strategy"]["matrix"] == SELECTED_MATRIX
    assert job["permissions"] == {"contents": "read", "packages": "read"}
    for step in _build_steps(job):
        assert "cache-to" not in step["with"]


def test_pr_cache_failures_still_require_a_successful_image_build(workflow: dict):
    builds = _build_steps(workflow["jobs"]["docker-build"])
    cached = next(step for step in builds if "cache-from" in step["with"])
    assert cached["id"] == "build"
    assert cached["if"] == "steps.login.outcome == 'success'"
    assert cached["continue-on-error"] is True
    fallbacks = [step for step in builds if step is not cached]
    assert {step["if"] for step in fallbacks} == {
        "steps.login.outcome == 'failure'",
        "steps.login.outcome == 'success' && steps.build.outcome == 'failure'",
    }
    for step in fallbacks:
        assert not step.get("continue-on-error", False)
        assert "cache-from" not in step["with"]


@pytest.mark.parametrize("job_name", ["docker-build", "docker-cache-refresh"])
def test_cache_references_keep_existing_names_and_separate_scripts(workflow: dict, job_name: str, tmp_path: Path):
    job = workflow["jobs"][job_name]
    cache_step = next(step for step in job["steps"] if step.get("id") == "cache")
    assert cache_step["env"]["APP"] == "${{ matrix.app }}"
    cache_references = []
    for image in _images(job):
        output = tmp_path / image["app"]
        result = subprocess.run(
            ["bash", "-e", "-c", cache_step["run"]],
            capture_output=True,
            text=True,
            env={
                "PATH": os.environ["PATH"],
                "APP": image["app"],
                "GITHUB_REPOSITORY_OWNER": "F3-Nation",
                "GITHUB_REPOSITORY": "F3-Nation/F3-Nation",
                "GITHUB_OUTPUT": str(output),
            },
        )
        assert result.returncode == 0, result.stdout + result.stderr
        reference = output.read_text().strip()
        assert reference == f"ref=ghcr.io/f3-nation/f3-nation-ci-cache-{image['app']}"
        cache_references.append(reference)
    assert len(cache_references) == len(set(cache_references))


def test_cache_writer_remains_main_only_with_uncached_validation_fallback(workflow: dict):
    assert workflow[True]["push"]["branches"] == ["main"]
    job = workflow["jobs"]["docker-cache-refresh"]
    assert job["if"] == "github.event_name == 'push'"
    assert job["permissions"] == {"contents": "read", "packages": "write"}
    builds = _build_steps(job)
    exporters = [step for step in builds if "cache-to" in step["with"]]
    assert len(exporters) == 2
    for step in exporters:
        assert step["continue-on-error"] is True
        assert step["with"]["cache-to"].startswith("type=registry,ref=${{ steps.cache.outputs.ref }},")
    for step in builds:
        if step not in exporters:
            assert not step.get("continue-on-error", False)
    final = next(step for step in builds if "steps.repair.outcome == 'failure'" in step["if"])
    assert not final.get("continue-on-error", False)
    assert "cache-from" not in final["with"]
    assert "cache-to" not in final["with"]


def test_deploys_of_the_shared_nextjs_dockerfile_name_their_app():
    # A deploy that builds the shared Dockerfile without `app` fails at its
    # build step; one with the wrong `app` ships another app's image.
    deploy = yaml.safe_load((REPO_ROOT / ".github/workflows/_deploy-cloudrun.yml").read_text())
    assert deploy[True]["workflow_call"]["inputs"]["app"]["default"] == ""
    build = next(
        step for step in deploy["jobs"]["deploy-staging"]["steps"] if step.get("name") == "Build and push Docker image"
    )
    assert build["env"]["APP"] == "${{ inputs.app }}"
    assert '--build-arg APP="${APP}"' in build["run"]

    shared = {}
    for path in sorted((REPO_ROOT / ".github/workflows").glob("deploy-*.yml")):
        for job in yaml.safe_load(path.read_text())["jobs"].values():
            if job.get("uses") != "./.github/workflows/_deploy-cloudrun.yml":
                continue
            arguments = job["with"]
            if arguments["dockerfile"] == NEXTJS_DOCKERFILE:
                shared[path.name] = arguments.get("app")
            else:
                assert "app" not in arguments, path.name
    assert shared == {
        "deploy-admin.yml": "admin",
        "deploy-identity.yml": "identity",
        "deploy-map.yml": "map",
        "deploy-me.yml": "me",
        "deploy-region-pages.yml": "region-pages",
    }


def test_identity_releases_deploy_to_the_identity_projects_with_each_environments_database():
    # A swap would attach the production database to the staging service.
    workflow = yaml.safe_load((REPO_ROOT / ".github/workflows/deploy-identity.yml").read_text())
    # A release tag starts the deploy only if the component, trigger and prefix agree.
    # PyYAML reads the key `on` as True.
    assert workflow[True]["push"]["tags"] == ["identity@*"]
    release_config = json.loads((REPO_ROOT / "release-please-config.json").read_text())
    assert release_config["packages"]["apps/identity"]["component"] == "identity"
    arguments = workflow["jobs"]["deploy"]["with"]
    assert arguments["image_name"] == arguments["service_name"] == "identity"
    assert arguments["tag_prefix"] == "identity@"
    assert arguments["staging_project"] == "f3nation-identity-staging"
    assert arguments["prod_project"] == "f3nation-identity"
    assert "flags" not in arguments
    staging = shlex.split(arguments["staging_flags"])
    prod = shlex.split(arguments["prod_flags"])
    assert "--set-cloudsql-instances=f3data:us-central1:f3data-nonprod" in staging
    assert "--set-cloudsql-instances=f3data:us-central1:f3data" in prod
    assert "--max-instances=4" in staging
    assert "--max-instances=4" in prod
    account = "--service-account=cloudrun-identity@{}.iam.gserviceaccount.com"
    assert account.format("f3nation-identity-staging") in staging
    assert account.format("f3nation-identity") in prod
