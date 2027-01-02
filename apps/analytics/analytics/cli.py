"""Command-line preflight and bounded production-shaped run entry points."""

from __future__ import annotations

import argparse
import os
from datetime import date, datetime, timedelta, timezone
from typing import Mapping, cast

from google.cloud import storage  # type: ignore[import-untyped]
from google.cloud.storage import Client as StorageClient  # type: ignore[import-untyped]

from .award_achievements import EARLIEST_FROM, SOURCES, AwardOptions, award_achievements, central_date
from .duckdb import connect
from .error_tracking import install_error_tracking
from .logging import JsonLogger
from .materializations import PRODUCTS, select_materializations
from .publication import GcsPublisher
from .release_gc import (
    DEFAULT_KEEP_LATEST,
    DEFAULT_MAX_RELEASES,
    DEFAULT_MIN_AGE,
    MIN_AGE_FLOOR,
    ReleaseGarbageCollector,
    ReleaseGcError,
    utc_now,
)
from .run_id import RunId
from .settings import AwardSettings, PointerSettings, Settings


def cloud_run_context(environ: Mapping[str, str]) -> dict[str, str]:
    context: dict[str, str] = {}
    if environ.get("CLOUD_RUN_JOB"):
        context["job"] = environ["CLOUD_RUN_JOB"]
    if environ.get("CLOUD_RUN_EXECUTION"):
        context["execution"] = environ["CLOUD_RUN_EXECUTION"]
    return context


def _storage_client() -> StorageClient:
    """Construct through the module so tests and callers can patch Client."""
    return storage.Client()


def _gc_releases(
    client: StorageClient, settings: Settings, product: str, args: argparse.Namespace, logger: JsonLogger
) -> int:
    """Plan, and with ``--apply`` run, one product's cleanup; returns that product's exit code."""
    collector = ReleaseGarbageCollector(client, settings, product=product)
    try:
        plan = collector.plan(
            now=utc_now(),
            min_age=timedelta(days=args.min_age_days),
            keep_latest=args.keep_latest,
            max_releases=args.max_releases,
        )
        logger.info("analytics.etl.release_gc_planned", apply=args.apply, **plan.summary())
        result = collector.apply(plan) if args.apply else None
    except ReleaseGcError as error:
        # Fixed reason tokens only: the exception text is never logged.
        if error.partial is not None:
            logger.error(
                "analytics.etl.release_gc_stopped",
                product=product,
                stop_type=type(error).__name__,
                reason=error.reason,
                deleted_release_ids=error.partial.deleted_release_ids,
                deleted_object_count=error.partial.deleted_object_count,
                already_absent_count=error.partial.already_absent_count,
                skipped_release_ids=error.partial.skipped_release_ids,
                in_progress_release_id=error.partial.in_progress_release_id,
            )
        else:
            logger.error(
                "analytics.etl.release_gc_refused",
                product=product,
                reason=error.reason,
                release_id=error.release_id,
            )
        return 1
    if result is not None:
        logger.info(
            "analytics.etl.release_gc_applied",
            product=product,
            deleted_release_ids=result.deleted_release_ids,
            deleted_object_count=result.deleted_object_count,
            already_absent_count=result.already_absent_count,
            skipped_release_ids=result.skipped_release_ids,
        )
        if result.skipped_release_ids:
            return 1
    return 0


def main() -> int:
    parser = argparse.ArgumentParser(description="F3 Nation analytics foundation")
    parser.add_argument("--materialization", action="append", dest="global_materializations", metavar="NAME")
    commands = parser.add_subparsers(dest="command", required=True)
    preflight = commands.add_parser("preflight", help="validate configuration")
    run_parser = commands.add_parser("run", help="publish approved materializations")
    export_parser = commands.add_parser("export-local", help="write approved materializations to local disk")
    run_parser.add_argument("--product", choices=PRODUCTS)
    export_parser.add_argument("--product", choices=PRODUCTS, default="pax-vault")
    commands.add_parser("diagnostics", help="run bounded read-only ETL diagnostics")
    full_query_parser = commands.add_parser(
        "diagnostics-full-query", help="run approved full-query read-only diagnostics"
    )
    full_query_parser.add_argument(
        "--scanner-mode",
        choices=("binary-copy", "text-copy", "single-thread"),
        default="binary-copy",
        help="diagnostic-only PostgreSQL scanner mode",
    )
    commands.add_parser("diagnostics-staged-events", help="run approved staged pv_events diagnostic")
    commands.add_parser("diagnostics-ctas-events", help="run approved CTAS pv_events diagnostic")
    rollback_parser = commands.add_parser("rollback-pointer", help="CAS-select the retained previous release")
    rollback_parser.add_argument("--product", choices=PRODUCTS, required=True)
    rollback_parser.add_argument("--expected-generation", required=True)
    rollback_parser.add_argument("--release-id", required=True)
    gc_parser = commands.add_parser(
        "gc-releases", help="delete old release prefixes not referenced by the product pointer (dry run by default)"
    )
    gc_parser.add_argument("--product", choices=PRODUCTS, help="clean one product; every product when omitted")
    gc_parser.add_argument("--min-age-days", type=int, default=DEFAULT_MIN_AGE.days)
    gc_parser.add_argument("--keep-latest", type=int, default=DEFAULT_KEEP_LATEST)
    gc_parser.add_argument("--max-releases", type=int, default=DEFAULT_MAX_RELEASES)
    gc_parser.add_argument("--apply", action="store_true", help="delete; without this flag only the plan is logged")
    award_parser = commands.add_parser(
        "award-achievements", help="award automatic achievements from the current analytics release"
    )
    award_parser.add_argument("--dry-run", action="store_true", help="log who-met-it counts and save nothing")
    award_parser.add_argument("--achievement-id", type=int, metavar="ID", help="award only this achievement")
    award_parser.add_argument(
        "--from",
        dest="since",
        type=date.fromisoformat,
        metavar="DATE",
        help="recompute every period that ended on or after this date (YYYY-MM-DD), not only recent ones",
    )
    award_parser.add_argument(
        "--source",
        choices=SOURCES,
        help="stored on each new award; auto when omitted, but required to save awards with --from",
    )
    for command_parser in (preflight, run_parser, export_parser):
        command_parser.add_argument(
            "--materialization", action="append", dest="command_materializations", metavar="NAME"
        )
    export_parser.add_argument("--output-dir", dest="command_output_dir", metavar="DIR")
    args = parser.parse_args()
    install_error_tracking()
    materialization_names = (args.global_materializations or []) + (getattr(args, "command_materializations", []) or [])
    if args.command == "export-local" and not args.command_output_dir:
        parser.error("export-local requires --output-dir")
    if (
        args.command in ("diagnostics-full-query", "diagnostics-staged-events", "diagnostics-ctas-events")
        and materialization_names
    ):
        parser.error(f"{args.command} does not accept materialization selectors")
    if args.command == "gc-releases":
        if args.min_age_days < MIN_AGE_FLOOR.days:
            parser.error(f"--min-age-days must be at least {MIN_AGE_FLOOR.days}")
        if args.keep_latest < 0:
            parser.error("--keep-latest must be >= 0")
        if args.max_releases < 1:
            parser.error("--max-releases must be >= 1")
    if args.command == "award-achievements":
        if args.achievement_id is not None and args.achievement_id < 1:
            parser.error("--achievement-id must be >= 1")
        if args.since is not None:
            if not EARLIEST_FROM <= args.since <= central_date(utc_now()):
                parser.error(f"--from must be between {EARLIEST_FROM} and today")
            # Awards saved as `auto` can be announced, so a long backfill must never get that source by omission.
            if args.source is None and not args.dry_run:
                parser.error("--from requires --source unless --dry-run is set")
    logger = JsonLogger()
    run_id = RunId.create()
    try:
        selected_product = getattr(args, "product", None) or "pax-vault"
        if args.command == "run" and materialization_names and args.product is None:
            parser.error("--product is required when selecting materializations for run")
        selected = (
            ()
            if args.command
            in (
                "diagnostics-full-query",
                "diagnostics-staged-events",
                "diagnostics-ctas-events",
                "rollback-pointer",
                "gc-releases",
                "award-achievements",
                "run",
            )
            else select_materializations(
                tuple(materialization_names) if materialization_names else None,
                **({"product": selected_product} if args.command in ("run", "export-local") else {}),
            )
        )
        if args.command == "rollback-pointer":
            pointer_settings = PointerSettings.from_env()
            rollback_time = datetime.now(timezone.utc).isoformat()
            rollback_order = str(RunId.create())
            pointer = GcsPublisher(
                _storage_client(), cast(Settings, pointer_settings), product=args.product
            ).rollback_pointer(
                args.release_id,
                expected_generation=args.expected_generation,
                source_order=rollback_order,
                producer_revision=pointer_settings.producer_revision,
                created_at=rollback_time,
            )
            logger.info(
                "analytics.etl.pointer_rollback_succeeded",
                pointer_release_sequence=pointer["releaseSequence"],
                release_id=args.release_id,
            )
        elif args.command == "gc-releases":
            client = _storage_client()
            gc_settings = cast(Settings, PointerSettings.from_env())
            # Products are independent: one product's refusal or error must not stop another's cleanup.
            gc_failed = False
            for product in (args.product,) if args.product else PRODUCTS:
                try:
                    gc_failed = bool(_gc_releases(client, gc_settings, product, args, logger)) or gc_failed
                except Exception as error:  # Per-product CLI boundary: log it, then clean the next product.
                    gc_failed = True
                    logger.error("analytics.etl.release_gc_failed", error, product=product)
            if gc_failed:
                return 1
        elif args.command == "award-achievements":
            succeeded = award_achievements(
                AwardSettings.from_env(),
                _storage_client(),
                AwardOptions(args.dry_run, args.achievement_id, args.since, args.source or "auto"),
                now=utc_now(),
                logger=logger,
            )
            if not succeeded:
                return 1
        elif args.command == "preflight":
            settings = Settings.from_env()
            connection = connect(settings)
            connection.close()
            logger.info("analytics.etl.preflight_succeeded", run_id=str(run_id), environment=settings.environment)
        elif args.command == "export-local":
            settings = Settings.from_env()
            from pathlib import Path

            from .local_export import export_local

            export_local(
                settings,
                Path(args.command_output_dir),
                materializations=tuple(item.name for item in selected),
                run_id=str(run_id),
                product=selected_product,
            )
        elif args.command == "diagnostics":
            from .diagnostics import run_diagnostics

            settings = Settings.from_env()
            diagnostic_results = run_diagnostics(settings, logger=logger)
            failed_count = sum(item["status"] == "failed" for item in diagnostic_results.values())
            logger.info(
                "analytics.etl.diagnostics_completed",
                run_id=str(run_id),
                environment=settings.environment,
                probe_count=len(diagnostic_results),
                failed_count=failed_count,
            )
            if failed_count:
                return 1
        elif args.command == "diagnostics-full-query":
            from .diagnostics import run_full_query_diagnostics

            settings = Settings.from_env()
            diagnostic_results = run_full_query_diagnostics(settings, logger=logger, scanner_mode=args.scanner_mode)
            failed_count = sum(item["status"] == "failed" for item in diagnostic_results.values())
            logger.info(
                "analytics.etl.diagnostics_full_query_completed",
                run_id=str(run_id),
                environment=settings.environment,
                dataset_count=len(diagnostic_results),
                failed_count=failed_count,
                scanner_mode=args.scanner_mode,
            )
            if failed_count:
                return 1
        elif args.command == "diagnostics-staged-events":
            from .diagnostics import run_staged_events_diagnostic

            settings = Settings.from_env()
            diagnostic_result = run_staged_events_diagnostic(settings, logger=logger)
            failed_count = int(diagnostic_result["status"] == "failed")
            logger.info(
                "analytics.etl.diagnostics_staged_events_completed",
                run_id=str(run_id),
                environment=settings.environment,
                dataset_count=1,
                failed_count=failed_count,
            )
            if failed_count:
                return 1
        elif args.command == "diagnostics-ctas-events":
            from .diagnostics import run_ctas_events_diagnostic

            settings = Settings.from_env()
            diagnostic_result = run_ctas_events_diagnostic(settings, logger=logger)
            failed_count = int(diagnostic_result["status"] == "failed")
            logger.info(
                "analytics.etl.diagnostics_ctas_events_completed",
                run_id=str(run_id),
                environment=settings.environment,
                dataset_count=1,
                failed_count=failed_count,
            )
            if failed_count:
                return 1
        else:
            from .pipeline import BatchRunError, run

            settings = Settings.from_env()
            products = (args.product,) if args.product else PRODUCTS
            failed = False
            for product in products:
                product_run_id = str(RunId.create())
                try:
                    product_materializations = select_materializations(
                        tuple(materialization_names) if materialization_names else None,
                        product=product,
                    )
                    run(
                        settings,
                        _storage_client(),
                        logger=logger,
                        run_id=product_run_id,
                        execution_context=cloud_run_context(os.environ),
                        materializations=tuple(item.name for item in product_materializations),
                        product=product,
                    )
                except BatchRunError as error:
                    failed = True
                    dataset_failures = [
                        {"materialization": name, "type": type(failure).__name__}
                        for name, failure in sorted(error.failures.items())
                    ]
                    cleanup_failures = [
                        {"materialization": name, "cleanup": cleanup, "type": type(failure).__name__}
                        for name, cleanups in sorted(error.cleanup_failures.items())
                        for cleanup, failure in sorted(cleanups.items())
                    ]
                    logger.error(
                        "analytics.etl.cli_batch_failed",
                        run_id=product_run_id,
                        product=product,
                        dataset_failure_count=len(dataset_failures),
                        dataset_failures=dataset_failures,
                        cleanup_failure_count=len(cleanup_failures),
                        cleanup_failures=cleanup_failures,
                    )
                except Exception as error:
                    failed = True
                    logger.error("analytics.etl.cli_product_failed", error, run_id=product_run_id, product=product)
            if failed:
                return 1
        return 0
    except Exception as error:  # CLI boundary: report failure and return a shell-friendly status.
        logger.error("analytics.etl.cli_failed", error, run_id=str(run_id))
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
