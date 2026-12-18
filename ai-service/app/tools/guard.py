from concurrent.futures import ThreadPoolExecutor, TimeoutError as FutureTimeoutError
from typing import Any
from langchain_core.messages import ToolMessage
from langchain_core.tools import BaseTool
from pydantic import ValidationError

from app.tools.nest_client import NestClientError

DEFAULT_TOOL_TIMEOUT_SECONDS = 5.0


def _validate_args(tool: BaseTool, args: dict[str, Any]) -> dict[str, Any]:
    schema = getattr(tool, "args_schema", None)
    if schema is None:
        return args
    validated = schema.model_validate(args)
    return validated.model_dump()


def _invoke_with_timeout(tool: BaseTool, args: dict[str, Any], timeout_seconds: float) -> Any:
    executor = ThreadPoolExecutor(max_workers=1)
    future = executor.submit(tool.invoke, args)
    try:
        return future.result(timeout=timeout_seconds)
    finally:
        executor.shutdown(wait=False, cancel_futures=True)


def execute_guarded_tool(
    tool_map: dict[str, BaseTool],
    call: dict[str, Any],
    allowed_names: set[str] | None = None,
    timeout_seconds: float = DEFAULT_TOOL_TIMEOUT_SECONDS,
) -> tuple[ToolMessage, dict[str, Any]]:
    name = str(call.get("name", ""))
    args = call.get("args") or {}
    call_id = str(call.get("id") or name)

    allowed = allowed_names if allowed_names is not None else set(tool_map.keys())
    if name not in allowed or name not in tool_map:
        err = f"Tool '{name}' is not allowed for this assistant."
        return ToolMessage(content=err, tool_call_id=call_id), {"name": name, "ok": False, "output": err}

    tool = tool_map[name]
    try:
        clean_args = _validate_args(tool, args)
    except ValidationError as exc:
        err = f"Invalid arguments for '{name}': {exc.errors()[0].get('msg', 'validation failed')}"
        return ToolMessage(content=err, tool_call_id=call_id), {"name": name, "ok": False, "input": args, "output": err}

    try:
        output = _invoke_with_timeout(tool, clean_args, timeout_seconds)
        return ToolMessage(content=str(output), tool_call_id=call_id), {
            "name": name,
            "ok": True,
            "input": clean_args,
            "output": str(output),
        }
    except FutureTimeoutError:
        err = f"Tool '{name}' timed out after {timeout_seconds}s."
        return ToolMessage(content=err, tool_call_id=call_id), {"name": name, "ok": False, "input": clean_args, "output": err}
    except (NestClientError, Exception) as exc:
        err = f"Tool error: {exc}"
        return ToolMessage(content=err, tool_call_id=call_id), {"name": name, "ok": False, "input": clean_args, "output": err}
