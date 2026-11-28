from unittest.mock import Mock, patch

from server.agent.service import (
    clarification, create_ticket_tool, diagnose_tool, evidence_gate,
    hybrid_rank, manual_search_tool,
)


def test_conflict_answer_keeps_relevant_sources_and_pages():
    from server.agent.service import conflict_answer
    sources = [
        {'id': 'a', 'manual': 'Учебное руководство', 'pdfPage': 5, 'text': 'Крышки коренных подшипников затянуть моментом 100 Нм.'},
        {'id': 'b', 'manual': 'Учебное руководство', 'pdfPage': 8, 'text': 'Болты коренных подшипников затянуть моментом 120 Нм.'},
        {'id': 'c', 'manual': 'Учебное руководство', 'pdfPage': 9, 'text': 'Клапаны отрегулировать с зазором 0,3 мм.'},
    ]
    answer, selected = conflict_answer('Момент затяжки крышек коренных подшипников?', sources)
    assert 'PDF 5' in answer and 'PDF 8' in answer
    assert '100 Нм' in answer and '120 Нм' in answer
    assert 'PDF 9' not in answer and 'main_bearing_caps' not in answer
    assert [source['id'] for source in selected] == ['a', 'b']


def test_diagnostic_model_uses_configured_endpoint(monkeypatch):
    from server.agent.diagnostic_explanation import explain
    monkeypatch.setenv('OPENROUTER_API_KEY', 'test-key')
    monkeypatch.setenv('LLM_BASE_URL', 'https://example.invalid/v1')
    with patch('langchain_openai.ChatOpenAI') as model:
        model.return_value.with_structured_output.return_value.invoke.return_value.findings = []
        explain({'anomaly_title': 'test'}, [{'manual': 'test', 'pdfPage': 1, 'text': 'test'}])
        assert model.call_args.kwargs['base_url'] == 'https://example.invalid/v1'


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
    post.return_value = Mock(status_code=200, json=lambda: {"session_id": "S-1", "vehicle_id": "V", "status": "normal", "anomaly_type": None, "anomaly_title": None, "anomaly_score": 0.1, "confidence": 0.9, "signal_quality": "good", "description": "", "model_version": "test"})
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


def test_measurements_require_source_support():
    from server.agent.service import unsupported_measurements
    sources = [{"text": "В учебном примере значение составляет 2,5 МПа."}]
    assert not unsupported_measurements("Значение 2.5 МПа", sources)
    assert unsupported_measurements("Значение 3 МПа", sources)
    assert unsupported_measurements("Значение 2,5 кПа", sources)


def test_explicit_appendix_reference_stays_in_document():
    from server.agent.service import graph_edges, required_appendices
    assert required_appendices('Выполните проверку согласно приложению А.') == {'А'}
    rows = [
        {'id': 'source', 'documentId': 'one', 'pdfPage': 1, 'text': 'Проверить согласно приложению А.'},
        {'id': 'right', 'documentId': 'one', 'pdfPage': 2, 'text': 'Приложение А\nУсловия.'},
        {'id': 'wrong', 'documentId': 'two', 'pdfPage': 2, 'text': 'Приложение А\nДругие условия.'},
    ]
    edges = graph_edges(rows)
    assert ('right', 'source', 'requires') in edges
    assert not any('wrong' in edge[:2] and 'source' in edge[:2] for edge in edges)


def test_incomplete_diagnostic_response_is_rejected():
    from unittest.mock import Mock, patch
    with patch('server.agent.service.requests.post') as post:
        post.return_value = Mock(json=lambda: {'vehicle_id': 'V', 'session_id': 'S-1'})
        try:
            diagnose_tool.invoke({'vehicle_id': 'V', 'session_id': 'S-1'})
        except ValueError:
            pass
        else:
            raise AssertionError('incomplete result must not be treated as a diagnosis')
