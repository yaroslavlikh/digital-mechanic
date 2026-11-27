"""Verify experiment boundaries and the OpenRouter adapter without making any requests."""

import json as codec
from unittest.mock import Mock

from answers import evaluate, rules_gate, validated_evidence
from fixtures import build
from matrix import HAIKU, REMOTE_CONTEXT
from remote import BudgetExceeded, Router
from run import Experiment, answer_matrix, synthetic_contract_rows
from search import Search


def main():
    corpus, cases = build()
    search = Search(corpus)
    assert all(doc["engine"].startswith("СИМ-") for doc in corpus)
    assert len(cases) == len({case["id"] for case in cases}) == 75
    assert all(len({case["split"] for case in cases if case["engine"] == doc["engine"]}) == 1 for doc in corpus)
    assert all(search.docs[id]["engine"] == doc["engine"] for doc in corpus for _, id in doc["links"])
    assert len(list(synthetic_contract_rows())) == 30
    assert all(item["eval"]["passed"] for item in synthetic_contract_rows())

    engine = "СИМ-АСТРА"
    by_id = {case["id"]: case for case in cases}
    case = by_id[f"{engine}/belt"]
    base = [f"{engine}/belt"]
    first, _ = search.context(base, case, 1, 1, 3)
    final, edges = search.context(base, case, 1, 2, 3)
    assert len(first) == 2 and len(final) == 3 and len(edges) == 2
    assert rules_gate(case, first, search.docs)["status"] == "insufficient"
    assert evaluate(case, rules_gate(case, final, search.docs), final, search.docs, extractive=True)["passed"]

    conflict = by_id[f"{engine}/coolant-conflict"]
    base = [f"{engine}/coolant"]
    assert rules_gate(conflict, base, search.docs)["status"] == "insufficient"
    linked, _ = search.context(base, conflict, 1, 1, 2)
    verdict = rules_gate(conflict, linked, search.docs)
    assert verdict["status"] == "conflict"
    assert evaluate(conflict, verdict, linked, search.docs, extractive=True)["passed"]
    verdict["evidence"][0]["quote"] = "Вымышленная подмена"
    assert validated_evidence(verdict, linked, search.docs)[1] == ["quote_mismatch"]

    scoped = by_id[f"{engine}/new"]
    _, edges = search.context([scoped["id"]], scoped, 1, 1, 3, ("supersedes",))
    assert not edges

    router = Router("not-a-real-key", max_requests=30, max_usd=1)
    seen = []

    def fake_post(url, *, json: dict, timeout):
        seen.append((url, json))
        data = {"model": json["model"], "usage": {"cost": .001, "prompt_tokens": 10}}
        if url.endswith("/embeddings"):
            data["data"] = [{"index": i, "embedding": [1.0, 0.5]} for i, _ in enumerate(json["input"])]
        elif url.endswith("/rerank"):
            data["results"] = [{"index": i, "relevance_score": 1.0} for i, _ in enumerate(json["documents"])]
        else:
            context = codec.loads(json["messages"][1]["content"])
            ids = [doc["id"] for doc in context["passages"]]
            case = next(c for c in cases if c["engine"] == context["engine"] and c["question"] == context["question"])
            response = rules_gate(case, ids, search.docs)
            data["usage"]["completion_tokens_details"] = {"reasoning_tokens": 0}
            data["choices"] = [{"finish_reason": "stop", "message": {"content": codec.dumps(response)}}]
        return Mock(ok=True, status_code=200, json=Mock(return_value=data))

    router.session.post = fake_post
    experiment = Experiment(search, router, corpus)
    case = by_id[f"{engine}/oil"]
    ctx, result = experiment.answer(case, answer_matrix("smoke")["haiku-control"])
    assert result["eval"]["passed"], result
    assert result["reasoning_verified"] is True
    assert result["final"]["evidence"]
    assert len(ctx["candidates"]) <= REMOTE_CONTEXT["remote-base"]["pool"]
    assert seen[-1][1]["model"] == HAIKU and seen[-1][1]["response_format"]["type"] == "json_schema"
    count = len(seen)
    experiment.answer(case, answer_matrix("smoke")["haiku-control"])
    assert len(seen) == count, "identical calls should reuse the cached response"

    router.max_requests = len(seen)
    try:
        router.post("/rerank", {"model": "another-model"})
    except BudgetExceeded:
        pass
    else:
        raise AssertionError("request cap was not enforced")
    print(f"OK: corpus, graph scope, required evidence, conflicts, citations, mocked API, cache and budget ({count} mocked calls)")


if __name__ == "__main__":
    main()
