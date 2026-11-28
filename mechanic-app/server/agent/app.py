from __future__ import annotations

from typing import Any, Literal
import json
import re
from pathlib import Path

from fastapi import FastAPI, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel, Field

from .diagnostic_explanation import explain
from .service import ROOT, create_ticket_tool, diagnose_tool, manual_search_tool, plan_and_execute, tokens, evidence_gate, recommendation

VEHICLES = {v["vehicle_id"]: v for v in json.loads((ROOT / "src/data/vehicles.json").read_text())["vehicles"]}

app = FastAPI(title="Цифровой механик — LangChain tools", version="1.0")
app.add_middleware(CORSMiddleware, allow_origins=["*"], allow_methods=["*"], allow_headers=["*"])


class DiagnoseRequest(BaseModel):
    vehicle_id: str
    session_id: str


class AskRequest(BaseModel):
    question: str = Field(min_length=1)
    engine_model: str
    clarification: str = ""


class TicketRequest(BaseModel):
    confirmed: Literal[True]
    vehicle_id: str
    session_id: str
    anomaly_type: str
    conclusion: str = Field(min_length=1)
    urgency: Literal["low", "medium", "high"]
    operations: list[str] = Field(min_length=1)
    spare_parts: list[str]
    references: list[dict[str, Any]] = Field(min_length=1)


@app.get("/health")
def health():
    return {"status": "ok", "agent": "python-langchain", "tools": ["diagnose", "manual_search", "create_ticket"]}


@app.post("/diagnose")
def diagnose(request: DiagnoseRequest):
    try:
        result = diagnose_tool.invoke(request.model_dump())
        vehicle = VEHICLES[request.vehicle_id]
        incompatible = "бензин" in vehicle["fuel"].lower() and result.get("anomaly_type") == "F08"
        if result.get("status") == "anomaly" and result.get("signal_quality") != "bad" and not incompatible and (result.get("confidence") or 0) >= .5:
            evidence = manual_search_tool.invoke({"question": f"{result['anomaly_title']} {result['description']} проверка ремонт риск эксплуатация", "engine_model": vehicle["engine_model"]})
            if evidence["gate"]["status"] == "sufficient":
                result["sources"] = evidence["sources"]
                result["evidence_gate"] = evidence["gate"]
                summary = explain(result, result["sources"])
                if summary:
                    result["recommendation"] = summary
            else:
                # Retry with the component name; a matching page is a candidate,
                # not confirmation of a defect or a source for automatic repairs.
                component = result['anomaly_title'].split(',', 1)[0].strip()
                retry = manual_search_tool.invoke({"question": f"{component} проверка", "engine_model": vehicle["engine_model"]})
                anchors = tokens(component, synonyms=False)
                relevant = [source for source in retry["sources"]
                            if anchors & tokens(re.sub(r"-\s+", "", source["text"]), synonyms=False)]
                result["sources"] = relevant[:1]
                normalised = [source | {"text": re.sub(r"-\s+", "", source["text"])} for source in result["sources"]]
                result["evidence_gate"] = evidence_gate(f"{component} проверка", normalised)
                if result["evidence_gate"]["status"] == "sufficient":
                    summary = explain(result, result["sources"])
                    if summary:
                        result["recommendation"] = summary

        return result
    except Exception as exc:
        raise HTTPException(502, f"Agent service: {type(exc).__name__}") from None


@app.post("/ask")
def ask(request: AskRequest):
    return manual_search_tool.invoke(request.model_dump() | {"clarification_text": request.clarification})


@app.post("/tickets")
def ticket(request: TicketRequest):
    try:
        return create_ticket_tool.invoke({"payload": request.model_dump()})
    except Exception as exc:
        raise HTTPException(502, f"TOIR service: {type(exc).__name__}") from None


class ChatRequest(BaseModel):
    message: str = Field(min_length=1)
    vehicle_id: str
    session_id: str
    engine_model: str
    history: list[dict[str, str]] = Field(default_factory=list)
    vehicle_history: list[dict[str, Any]] = Field(default_factory=list, max_length=10)
    vehicle_tickets: list[dict[str, str]] = Field(default_factory=list, max_length=10)


@app.post("/chat")
def chat(request: ChatRequest):
    try:
        return plan_and_execute(**request.model_dump())
    except RuntimeError:
        raise HTTPException(503, "Model planner is not configured") from None
    except Exception as exc:
        raise HTTPException(502, f"Plan and execute: {type(exc).__name__}") from None
