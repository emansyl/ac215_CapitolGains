"""JSON logs on stdout. Cloud Run ships stdout to Cloud Logging and parses JSON lines into structured entries:
`severity` sets the log level, `message` is the summary, and the other keys become filterable `jsonPayload`
fields (used by the log-based metrics in docs/MONITORING.md). ERROR entries with a stack trace are picked up
by Error Reporting automatically.
"""

import json
import logging
import sys
import traceback

_REQUEST = logging.getLogger("trade-matcher-api.requests")


class JsonFormatter(logging.Formatter):
    def format(self, record: logging.LogRecord) -> str:
        entry = {"severity": record.levelname, "message": record.getMessage(), "logger": record.name}
        entry.update(getattr(record, "json_fields", {}))
        if record.exc_info:
            entry["stack_trace"] = "".join(traceback.format_exception(*record.exc_info))
        return json.dumps(entry, default=str)


def setup_logging(level=logging.INFO):
    root = logging.getLogger()
    if any(isinstance(h.formatter, JsonFormatter) for h in root.handlers):
        return
    handler = logging.StreamHandler(sys.stdout)
    handler.setFormatter(JsonFormatter())
    root.handlers = [handler]
    root.setLevel(level)
    logging.getLogger("uvicorn.access").disabled = True  # replaced by our one structured line per request


def request_log(endpoint: str, http_method: str, status: int, latency_ms: float, **fields):
    severity = logging.ERROR if status >= 500 else logging.WARNING if status >= 400 else logging.INFO
    _REQUEST.log(
        severity,
        f"{http_method} {endpoint} {status} {latency_ms:.0f}ms",
        extra={
            "json_fields": {
                "event": "request",
                "endpoint": endpoint,
                "http_method": http_method,
                "status": status,
                "latency_ms": round(latency_ms, 1),
                **{k: v for k, v in fields.items() if v is not None},
            }
        },
    )
