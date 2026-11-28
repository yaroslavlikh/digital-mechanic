from unittest.mock import Mock, patch

from server.agent.service import (
    clarification, create_ticket_tool, diagnose_tool, evidence_gate,
    hybrid_rank, manual_search_tool,
)


def test_tools_are_langchain_structured_tools():
    assert diagnose_tool.name == "diagnose_tool"
    assert manual_search_tool.name == "manual_search_tool"
    assert create_ticket_tool.name == "create_ticket_tool"


def test_hybrid_search_scopes_engine():
    rows = hybrid_rank("Какое давление масла?", "СИНТЕТИК-НЕ-СУЩЕСТВУЕТ")
    assert rows == []


def test_gate_requires_numeric_value_for_norm():
    verdict = evidence_gate("Какой норматив давления?", [{"text": "Осмотрите узел перед работой."}])
    assert verdict["status"] == "insufficient"
    assert verdict["reason"]


def test_gate_accepts_value_and_procedure():
    verdict = evidence_gate("Как проверить давление?", [{"text": "Подключите манометр. Давление 400 кПа."}])
    assert verdict["status"] == "sufficient"


def test_clarification_requests_scope():
    assert "узел" in clarification("Какой норматив?")


@patch("server.agent.service.requests.post")
def test_ml_tool_validates_session(post):
    post.return_value = Mock(status_code=200, json=lambda: {"session_id": "S-1"})
    post.return_value.raise_for_status = Mock()
    assert diagnose_tool.invoke({"vehicle_id": "V", "session_id": "S-1"})["session_id"] == "S-1"


@patch("server.agent.service.requests.post")
def test_ticket_tool_never_sends_without_confirmation(post):
    try:
        create_ticket_tool.invoke({"payload": {"confirmed": False}})
    except ValueError:
        pass
    else:
        raise AssertionError("unconfirmed ticket must fail")
    post.assert_not_called()


def test_conflicting_values_are_not_silently_selected():
    sources = [
        {"id": "a", "evidenceRole": "primary", "text": "Давление масла 400 кПа."},
        {"id": "b", "evidenceRole": "related", "text": "Давление масла 430 кПа."},
    ]
    verdict = evidence_gate("Какое давление масла?", sources)
    assert verdict["status"] == "conflict"
    assert verdict["conflicts"][0]["variants"]


def test_required_graph_target_is_enforced():
    verdict = evidence_gate("Давление масла?", [{
        "id": "a", "evidenceRole": "primary", "text": "Давление масла 400 кПа. Согласно пункту 5.2.",
        "requiredIds": ["b"], "missingRequirements": ["5.2"],
    }])
    assert verdict["status"] == "insufficient"
