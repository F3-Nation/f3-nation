class F3ApiError(Exception):
    """Raised when the F3 Nation API returns a non-2xx status."""

    def __init__(self, status_code: int, message: str) -> None:
        self.status_code = status_code
        self.detail = message
        super().__init__(f"F3 API request failed with status {status_code}.")

    @property
    def refused(self) -> bool:
        """Whether the API refused the request, so it saved nothing. After a network error (status 0), a timeout (408)
        or a server error, a write may have been saved."""
        return 400 <= self.status_code < 500 and self.status_code != 408


class F3ApiNotFoundError(F3ApiError):
    """Raised when the API returns 404."""


class F3ApiAuthError(F3ApiError):
    """Raised when the API returns 401 or 403."""


class F3ApiBaseUrlMissingError(ValueError):
    """Raised when a deployed bot has no F3_API_BASE_URL, or when it is blank."""
