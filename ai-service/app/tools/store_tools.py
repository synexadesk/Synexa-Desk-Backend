import json
from typing import Any
from langchain_core.tools import BaseTool, StructuredTool
from pydantic import BaseModel, Field, create_model

from app.tools.nest_client import NestClient
from app.tools.omnidesk_tools import ToolRunContext

_TYPE_MAP: dict[str, type] = {
    "string": str,
    "str": str,
    "integer": int,
    "int": int,
    "number": float,
    "float": float,
    "boolean": bool,
    "bool": bool,
}


def _build_args_schema(tool_name: str, parameters: list[dict[str, Any]]) -> type[BaseModel]:
    fields: dict[str, Any] = {}
    for param in parameters:
        param_name = param.get("name", "")
        if not param_name:
            continue
        py_type = _TYPE_MAP.get(str(param.get("type", "string")).lower(), str)
        desc = str(param.get("description", ""))
        if param.get("required"):
            fields[param_name] = (py_type, Field(description=desc))
        else:
            fields[param_name] = (py_type | None, Field(default=None, description=desc))
    return create_model(f"{tool_name}_Args", **fields)


def _make_store_tool(
    tool_cfg: dict[str, Any],
    context: ToolRunContext,
    client: NestClient,
) -> BaseTool:
    tool_id = str(tool_cfg["id"])
    tool_name = str(tool_cfg["name"])
    description = str(tool_cfg.get("description") or f"Run store tool {tool_name}")
    schema = _build_args_schema(tool_name, tool_cfg.get("parameters") or [])

    def _run(**kwargs: Any) -> str:
        if context.playground and not context.ticket_id:
            return json.dumps({"note": "Playground: no test customer was chosen, so this tool was not called."})
        clean_args = {key: val for key, val in kwargs.items() if val is not None}
        result = client.run_store_tool(
            store_id=context.store_id,
            ticket_id=context.ticket_id,
            contact_id=context.contact_id,
            tool_id=tool_id,
            arguments=clean_args,
        )
        return json.dumps(result, ensure_ascii=False)

    return StructuredTool.from_function(
        func=_run,
        name=tool_name,
        description=description,
        args_schema=schema,
    )


def build_store_tools(
    tool_configs: list[dict[str, Any]],
    context: ToolRunContext,
    client: NestClient,
) -> list[BaseTool]:
    return [_make_store_tool(cfg, context, client) for cfg in tool_configs if cfg.get("id") and cfg.get("name")]
