"""Validated, explicit environment configuration for the foundation app."""

from __future__ import annotations

import os
import re
from collections.abc import Mapping
from dataclasses import dataclass, field
from pathlib import Path

from .materializations import MATERIALIZATIONS_BY_NAME, Materialization


class SettingsError(ValueError):
    """Raised when required analytics configuration is invalid."""


_ENVIRONMENT = re.compile(r"^(?:nonprod|production|local|test)$")
_PG_DATABASE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9_.-]{0,62}$")
_PG_SOCKET = re.compile(r"^/cloudsql/f3data:us-central1:f3data(?:-nonprod)?$")
_PG_PORT = re.compile(r"^[0-9]+$")
_PRODUCER_REVISION = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$")

APPROVED_DATABASES = {"nonprod": "f3_staging", "production": "f3_prod"}
_ENVIRONMENT_ALIASES = {"local": "nonprod", "test": "nonprod"}
PRODUCT_BUCKETS = {"nonprod": "f3-analytics-nonprod", "production": "f3-analytics"}
_API_BASE_URLS = {"nonprod": "https://staging.api.f3nation.com", "production": "https://api.f3nation.com"}
_LOCAL_API_BASE_URL = re.compile(r"^http://(?:localhost|127\.0\.0\.1)(?::[0-9]{1,5})?$")


@dataclass(frozen=True, slots=True)
class Settings:
    environment: str
    extension_directory: Path
    postgres_extension_path: Path
    postgres_socket_dir: str | None
    postgres_host: str | None
    postgres_port: int | None
    postgres_user: str
    postgres_password: str
    postgres_database: str
    producer_revision: str = "unknown"

    def target(self, materialization: Materialization) -> tuple[str, str]:
        if MATERIALIZATIONS_BY_NAME.get(materialization.name) is not materialization:
            raise SettingsError("materialization is not in the approved registry")
        return materialization.target(self.environment)

    @classmethod
    def from_env(cls, environ: dict[str, str] | None = None) -> "Settings":
        values = os.environ if environ is None else environ
        environment = values.get("ANALYTICS_ENVIRONMENT", "").strip()
        extension_directory = values.get("DUCKDB_EXTENSION_DIR", "").strip()
        extension_path = values.get("DUCKDB_POSTGRES_EXTENSION_PATH", "").strip()
        postgres_socket_dir = values.get("ANALYTICS_POSTGRES_SOCKET_DIR", "").strip()
        postgres_host = values.get("ANALYTICS_POSTGRES_HOST", "").strip()
        postgres_port = values.get("ANALYTICS_POSTGRES_PORT", "").strip()
        postgres_user = values.get("ANALYTICS_POSTGRES_USER", "").strip()
        postgres_password = values.get("ANALYTICS_POSTGRES_PASSWORD", "")
        postgres_database = values.get("ANALYTICS_POSTGRES_DATABASE", "").strip()
        producer_revision = values.get("ANALYTICS_PRODUCER_REVISION", "").strip()
        if not _ENVIRONMENT.fullmatch(environment):
            raise SettingsError("ANALYTICS_ENVIRONMENT must be a safe token")
        if environment == "production" and not producer_revision:
            raise SettingsError("ANALYTICS_PRODUCER_REVISION is required in production")
        if producer_revision and not _PRODUCER_REVISION.fullmatch(producer_revision):
            raise SettingsError("ANALYTICS_PRODUCER_REVISION must be a safe slug")
        producer_revision = producer_revision or "unknown"
        if not extension_directory:
            raise SettingsError("DUCKDB_EXTENSION_DIR is required")
        if not extension_path:
            raise SettingsError("DUCKDB_POSTGRES_EXTENSION_PATH is required")
        if not all((postgres_user, postgres_password, postgres_database)):
            raise SettingsError("all ANALYTICS_POSTGRES_* connection values are required")
        if not _PG_DATABASE.fullmatch(postgres_database):
            raise SettingsError("ANALYTICS_POSTGRES_DATABASE must be a safe database component")
        target_environment = _ENVIRONMENT_ALIASES.get(environment, environment)

        tcp_configured = bool(postgres_host or postgres_port)
        if environment != "local" and tcp_configured:
            raise SettingsError("TCP PostgreSQL configuration is allowed only for local")
        socket_endpoint: str | None
        tcp_endpoint: tuple[str | None, int | None]
        if environment == "local":
            if postgres_socket_dir and tcp_configured:
                raise SettingsError("configure either a PostgreSQL socket or TCP endpoint, not both")
            if tcp_configured:
                if not postgres_host or not postgres_port:
                    raise SettingsError("local TCP PostgreSQL host and port are both required")
                if postgres_host != "localhost":
                    raise SettingsError("local TCP PostgreSQL host must be localhost")
                if not _PG_PORT.fullmatch(postgres_port) or not 1 <= int(postgres_port) <= 65535:
                    raise SettingsError("local TCP PostgreSQL port must be numeric and between 1 and 65535")
                socket_endpoint = None
                tcp_endpoint = (postgres_host, int(postgres_port))
            elif postgres_socket_dir:
                socket_endpoint = postgres_socket_dir
                tcp_endpoint = (None, None)
            else:
                raise SettingsError("local PostgreSQL requires a socket or localhost TCP endpoint")
        else:
            if not postgres_socket_dir:
                raise SettingsError("all ANALYTICS_POSTGRES_* connection values are required")
            socket_endpoint = postgres_socket_dir
            tcp_endpoint = (None, None)

        if socket_endpoint and not _PG_SOCKET.fullmatch(socket_endpoint):
            raise SettingsError("ANALYTICS_POSTGRES_SOCKET_DIR must be an approved Cloud SQL socket")
        expected_socket = (
            "/cloudsql/f3data:us-central1:f3data-nonprod"
            if target_environment == "nonprod"
            else "/cloudsql/f3data:us-central1:f3data"
        )
        if socket_endpoint and socket_endpoint != expected_socket:
            raise SettingsError(f"PostgreSQL socket does not match {target_environment}")
        if postgres_database != APPROVED_DATABASES[target_environment]:
            raise SettingsError(f"PostgreSQL database does not match {target_environment}")
        directory = Path(extension_directory).expanduser()
        path = Path(extension_path).expanduser()
        if not directory.is_absolute() or not path.is_absolute():
            raise SettingsError("DuckDB extension paths must be absolute")
        try:
            path.relative_to(directory)
        except ValueError as error:
            raise SettingsError("PostgreSQL extension must be beneath DUCKDB_EXTENSION_DIR") from error
        if not directory.is_dir():
            raise SettingsError(f"DuckDB extension directory does not exist: {directory}")
        if not path.is_file():
            raise SettingsError(f"PostgreSQL extension does not exist: {path}")
        return cls(
            environment,
            directory,
            path,
            socket_endpoint,
            tcp_endpoint[0],
            tcp_endpoint[1],
            postgres_user,
            postgres_password,
            postgres_database,
            producer_revision,
        )


@dataclass(frozen=True, slots=True)
class PointerSettings:
    """Database-free, product-bucket configuration for pointer operators."""

    environment: str
    bucket_name: str
    producer_revision: str = "unknown"

    def target(self, materialization: Materialization) -> tuple[str, str]:
        if MATERIALIZATIONS_BY_NAME.get(materialization.name) is not materialization:
            raise SettingsError("materialization is not in the approved registry")
        return f"gs://{self.bucket_name}/{materialization.product}/{materialization.name}", ""

    @classmethod
    def from_env(cls, environ: dict[str, str] | None = None) -> "PointerSettings":
        values = os.environ if environ is None else environ
        environment = values.get("ANALYTICS_ENVIRONMENT", "").strip()
        producer_revision = values.get("ANALYTICS_PRODUCER_REVISION", "").strip()
        if not _ENVIRONMENT.fullmatch(environment):
            raise SettingsError("ANALYTICS_ENVIRONMENT must be a safe token")
        if environment == "production" and not producer_revision:
            raise SettingsError("ANALYTICS_PRODUCER_REVISION is required in production")
        if producer_revision and not _PRODUCER_REVISION.fullmatch(producer_revision):
            raise SettingsError("ANALYTICS_PRODUCER_REVISION must be a safe slug")
        producer_revision = producer_revision or "unknown"
        target_environment = _ENVIRONMENT_ALIASES.get(environment, environment)
        bucket_name = values.get("ANALYTICS_CATALOG_BUCKET", "").strip()
        if not bucket_name:
            raise SettingsError("ANALYTICS_CATALOG_BUCKET is required for pointer operations")
        if bucket_name != PRODUCT_BUCKETS[target_environment]:
            raise SettingsError(f"ANALYTICS_CATALOG_BUCKET does not match {target_environment}")
        return cls(environment, bucket_name, producer_revision)


@dataclass(frozen=True, slots=True)
class AwardSettings:
    """Database-free configuration for the award command.

    Each deployed environment has one API address, so awards worked out from nonprod data can't reach production.
    """

    environment: str
    api_base_url: str
    api_key: str = field(repr=False)

    def target(self, materialization: Materialization) -> tuple[str, str]:
        return materialization.target(self.environment)

    @classmethod
    def from_env(cls, environ: Mapping[str, str] | None = None) -> "AwardSettings":
        values = os.environ if environ is None else environ
        environment = values.get("ANALYTICS_ENVIRONMENT", "").strip()
        api_key = values.get("F3_API_KEY", "").strip()
        api_base_url = values.get("F3_API_BASE_URL", "").strip().rstrip("/")
        if not _ENVIRONMENT.fullmatch(environment):
            raise SettingsError("ANALYTICS_ENVIRONMENT must be a safe token")
        if not api_key:
            raise SettingsError("F3_API_KEY is required")
        if not api_key.isascii() or not api_key.isprintable():
            raise SettingsError("F3_API_KEY must be a single line of printable characters")
        expected = _API_BASE_URLS.get(environment)
        if expected is not None:
            if api_base_url not in ("", expected):
                raise SettingsError(f"F3_API_BASE_URL does not match {environment}")
            api_base_url = expected
        elif not _LOCAL_API_BASE_URL.fullmatch(api_base_url):
            raise SettingsError("F3_API_BASE_URL must be a localhost address")
        return cls(environment, api_base_url, api_key)
