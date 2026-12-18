"""Plain guardrail functions and shared result type."""

from dataclasses import dataclass


@dataclass(frozen=True)
class GuardResult:
    passed: bool
    reason: str = "ok"
