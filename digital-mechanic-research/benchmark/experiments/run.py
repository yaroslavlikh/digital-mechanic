#!/usr/bin/env python3
"""Run retrieval, evidence and answer experiments on invented data only."""

import argparse
import csv
import hashlib
import importlib.metadata
import json
import os
import platform
import statistics
import time
from collections import Counter, defaultdict
from concurrent.futures import ThreadPoolExecutor, as_completed
from datetime import datetime
from pathlib import Path
from threading import Lock
from zoneinfo import ZoneInfo

from dotenv import dotenv_values

from answers import FALLBACK, diagnostic_route, evaluate, hard_diagnostic, render, rules_gate, validated_evidence
from fixtures import build, route
from matrix import GEMINI, LOCAL_CONTEXT, LOCAL_SEARCH, REMOTE_CONTEXT, REMOTE_SEARCH, SONNET, answer_matrix
from remote import APIError, BudgetExceeded, Embeddings, Router
from search import Search, metrics

HERE = Path(__file__).resolve().parent


def json_line(file, item):
    file.write(json.dumps(item, ensure_ascii=False, sort_keys=True) + "\n")
    file.flush()


def read_args():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--online", action="store_true", help="allow paid OpenRouter requests")
    parser.add_argument("--preset", choices=("smoke", "standard", "full"), default="standard")
    parser.add_argument("--stage", choices=("all", "search", "answer"), default="all")
    parser.add_argument("--split", choices=("dev", "holdout"), default="dev")
    parser.add_argument("--limit", type=int, help="max document cases; 0 uses the whole split")
    parser.add_argument("--only", help="one or more exact configuration names, comma separated")
    parser.add_argument("--list", action="store_true", help="list configurations and exit")
    parser.add_argument("--max-requests", type=int, default=400, help="cap uncached API requests")
    parser.add_argument("--max-usd", type=float, default=3.0, help="stop before the next uncached call at accounted cost")
    parser.add_argument("--workers", type=int, default=1, choices=range(1, 13),
                        metavar="1..12", help="parallel cases within each variant")
    parser.add_argument("--review-usd-per-hour", type=float, help="optional cost comparison for a mechanic's time")
    parser.add_argument("--env-file", type=Path, help="path to the current OpenRouter .env file")
    parser.add_argument("--output", type=Path, help="new directory for this run")
    parser.add_argument("--resume-from", type=Path, help="reuse successful rows and context from a previous run")
    args = parser.parse_args()
    if args.limit is not None and args.limit < 0:
        parser.error("--limit must be >= 0")
    if args.max_requests < 1 or args.max_usd <= 0 or (args.review_usd_per_hour is not None and args.review_usd_per_hour <= 0):
        parser.error("budget and hourly rates must be positive")
    return parser, args


def choose_cases(cases, split, limit):
    pools = defaultdict(list)
    for case in cases:
        if case["split"] == split:
            pools[case["id"].split("/")[-1]].append(case)
    # Round-robin across scenarios, with a rotating engine in the first round.
    ordered = []
    priority = ("oil", "coolant-conflict", "missing", "bad-input", "belt", "normal-input",
                "new", "oil-fuel", "injection", "oil-paraphrase", "irrelevant", "fuel")
    ordered_pools = [pools[name] for name in dict.fromkeys([*priority, *pools]) if name in pools]
    for step in range(max(map(len, ordered_pools))):
        for index, group in enumerate(ordered_pools):
            if step < len(group):
                ordered.append(group[(index + step) % len(group)])
    return ordered[:limit] if limit else ordered


def synthetic_contract_rows():
    data = json.loads((HERE.parent / "synthetic_dev_30.json").read_text())
    if data["dataset"] != "digital_mechanic_synthetic_development_v1":
        raise ValueError("the diagnostic fixture must be the synthetic development dataset")
    for case in data["cases"]:
        raw = case["mock_ml_response"]
        vehicle = case["vehicle"]
        if not (case["case_id"].startswith("SYN-") and raw["vehicle_id"].startswith("DEV-VEH-")
                and raw["session_id"].startswith("DEV-SESSION-")):
            raise ValueError("the diagnostic fixture contains identifiers outside the synthetic namespace")
        event = {"status": raw["status"], "quality": raw["signal_quality"], "fault": raw["anomaly_type"]}
        category = case["category"]
        expected = {"normal": "normal", "failed": "repeat_recording", "incompatible": "incompatible",
                    "warning": "anomaly_warning"}.get(category, "anomaly_needs_evidence")
        decision = diagnostic_route(event, vehicle["engine_model"])
        yield {"kind": "contract", "variant": "diagnostic-rules", "id": case["case_id"], "category": category,
               "decision": decision, "expected": expected,
               "schema_ok": raw["vehicle_id"] == vehicle["vehicle_id"] and raw["session_id"] == case["session_id"],
               "eval": {"passed": decision == expected and raw["vehicle_id"] == vehicle["vehicle_id"]
                        and raw["session_id"] == case["session_id"]}}


class Experiment:
    def __init__(self, search, router, corpus):
        self.search = search
        self.router = router
        self.corpus_ids = [doc["id"] for doc in corpus]
        self.search_configs = LOCAL_SEARCH | REMOTE_SEARCH
        self.context_configs = LOCAL_CONTEXT | REMOTE_CONTEXT
        self.embeddings = {}
        self.embedding_lock = Lock()
        self.ranks = {}
        self.contexts = {}

    def rank(self, case, name):
        key = case["id"], name
        if key not in self.ranks:
            config = self.search_configs[name]
            selected_embeddings = None
            calls = []
            if model := config.get("model"):
                with self.embedding_lock:
                    if model not in self.embeddings:
                        self.embeddings[model] = Embeddings(self.router, model, self.search, self.corpus_ids)
                    selected_embeddings = self.embeddings[model]
            ranking = self.search.rank(case, config, selected_embeddings)
            if selected_embeddings:
                calls.append(selected_embeddings.query_calls[self.search.query(case, config.get("rewrite", "raw"))])
            self.ranks[key] = ranking, calls
        return self.ranks[key]

    def context(self, case, name):
        key = case["id"], name
        if key not in self.contexts:
            config = self.context_configs[name]
            ranked, calls = self.rank(case, config["search"])
            candidates = ranked[:config.get("pool", 20)]
            reranked = candidates
            calls = calls[:]
            if reranker := config.get("rerank"):
                query = self.search.query(case, self.search_configs[config["search"]].get("rewrite", "raw"))
                reranked, call = self.router.rerank(reranker, query, candidates, self.search)
                if call:
                    calls.append(call)
            ids, additions = self.search.context(reranked, case, config["top"], config["depth"], config["extra"],
                                                  config.get("edges", ("requires", "conflicts")))
            self.contexts[key] = {"candidates": candidates, "reranked": reranked, "context": ids,
                                  "graph_edges": additions, "calls": calls}
        return self.contexts[key]

    def remote_gate(self, case, ids, mode="minimal"):
        if verdict := hard_diagnostic(case):
            return verdict, None
        response, call = self.router.chat(GEMINI, mode, case, ids, self.search.docs,
                                         {"format": "extractive", "max_tokens": 1400, "gate_call": True})
        valid, problems = validated_evidence(response, ids, self.search.docs)
        if valid is None or problems or response["status"] == "insufficient":
            response = {"status": "insufficient", "evidence": [], "answer": FALLBACK["insufficient"]}
        elif response["status"] == "conflict" and len(valid) >= 2:
            response["answer"] = FALLBACK["conflict"]
        elif response["status"] == "sufficient" and valid:
            response["answer"] = FALLBACK["sufficient"]
        else:
            response = {"status": "insufficient", "evidence": [], "answer": FALLBACK["insufficient"]}
        return response, call

    def answer(self, case, config):
        docs = self.search.docs
        ctx = self.context(case, config["context"])
        ids, calls = ctx["context"], ctx["calls"][:]
        gate_response = None
        if config["gate"] in ("rules", "cascade"):
            gate_response = rules_gate(case, ids, docs)
        elif config["gate"] == "llm":
            gate_response, call = self.remote_gate(case, ids, config.get("gate_mode", "minimal"))
            if call:
                calls.append(call)

        model, mode = config["model"], config["mode"]
        if config["gate"] == "cascade" and not hard_diagnostic(case) and gate_response["status"] != "sufficient":
            model, mode = SONNET, "high"
            gate_response, call = self.remote_gate(case, ids)
            if call:
                calls.append(call)

        allowed = ids
        if gate_response:
            valid, _ = validated_evidence(gate_response, ids, docs)
            if gate_response["status"] != "sufficient" or not valid:
                score = evaluate(case, gate_response, ids, docs, extractive=True)
                return ctx, {"route": route(case["question"], case["event"]), "gate": gate_response,
                             "final": gate_response, "text": render(gate_response, valid, docs, True, case["event"]),
                             "eval": score, "calls": calls, "resolved_by_gate": True}

        response, call = self.router.chat(model, mode, case, allowed, docs, config,
                                         allowed_evidence=gate_response)
        calls.append(call)
        # A valid quote is necessary for grounded output; entailment still needs review.
        evidence, violations = validated_evidence(response, allowed, docs)
        raw_eval = evaluate(case, response, ids, docs, extractive=config["format"] == "extractive")
        valid_state = evidence is not None and not violations and (
            (response["status"] == "insufficient" and not evidence)
            or (response["status"] == "conflict" and len(evidence) >= 2)
            or (response["status"] == "sufficient" and (bool(evidence) or bool(case["event"])))
        )
        if gate_response and response and response.get("status") == "sufficient":
            required, _ = validated_evidence(gate_response, ids, docs)
            valid_state = valid_state and set(required or []) <= set(evidence or [])
        final = response if valid_state else {"status": "insufficient", "evidence": [], "answer": FALLBACK["insufficient"]}
        final_evidence, _ = validated_evidence(final, ids, docs)
        extractive = config["format"] == "extractive"
        text = render(final, final_evidence, docs, extractive, case["event"])
        return ctx, {"route": route(case["question"], case["event"]), "gate": gate_response,
                     "raw": response, "raw_eval": raw_eval, "grounding_guard_triggered": not valid_state,
                     "final": final, "text": text,
                     "eval": evaluate(case, final | {"answer": text}, ids, docs, extractive=extractive),
                     "calls": calls, "resolved_by_gate": False,
                     "reasoning_requested": mode,
                     "reasoning_verified": (None if call.get("reasoning_tokens") is None
                                            else (call["reasoning_tokens"] == 0 if mode == "off" else call["reasoning_tokens"] > 0))}


def retrieval_metrics(ids, case, search):
    pages = list(dict.fromkeys(search.page_key(i) for i in ids))
    page_groups = [list(dict.fromkeys(search.page_key(i) for i in group)) for group in case["groups"]]
    return {"passage_metrics": metrics(ids, case),
            "page_metrics": metrics(pages, {"groups": page_groups})}


def collect_case(experiment, kind, name, config, case):
    row = {"kind": kind, "variant": name, "id": case["id"], "engine": case["engine"],
           "question": case["question"], "expected_status": case["expected_status"],
           "expected_segment": case["expected_segment"], "config": config}
    started = time.monotonic()
    try:
        if kind == "search":
            rank, calls = experiment.rank(case, name)
            row.update(retrieval_metrics(rank, case, experiment.search), ranked=rank, calls=calls)
        elif kind == "context":
            ctx = experiment.context(case, name)
            row.update(ctx,
                       before=metrics(ctx["candidates"], case),
                       after=metrics(ctx["reranked"], case),
                       evidence_metrics=metrics(ctx["context"], case, ks=(len(ctx["context"]),))
                       if ctx["context"] else None,
                       all_groups=int(all(set(g) & set(ctx["context"]) for g in case["groups"]))
                       if case["groups"] else None)
        elif kind == "rules":
            ctx = experiment.context(case, config["context"])
            final = rules_gate(case, ctx["context"], experiment.search.docs)
            valid, _ = validated_evidence(final, ctx["context"], experiment.search.docs)
            row.update(ctx, final=final, route=route(case["question"], case["event"]),
                       text=render(final, valid, experiment.search.docs, True, case["event"]),
                       eval=evaluate(case, final, ctx["context"], experiment.search.docs, extractive=True))
        elif kind == "answer":
            ctx, result = experiment.answer(case, config)
            row.update(ctx)
            row.update(result)
    except BudgetExceeded as exc:
        row["error"] = str(exc)
        row["budget_hit"] = True
    except (APIError, ValueError) as exc:
        row["error"] = str(exc)
    row["wall_s"] = round(time.monotonic() - started, 4)
    return row


def collect_rows(experiment, cases, job_groups, output, summary_rows, workers=1):
    finished = {(r["kind"], r["variant"], r["id"]) for r in summary_rows if "error" not in r}
    with ThreadPoolExecutor(max_workers=workers) as pool:
        for kind, configs in job_groups:
            for name, config in configs.items():
                pending_cases = [case for case in cases if (kind, name, case["id"]) not in finished]
                if not pending_cases:
                    continue
                print(f"{kind} {name} ({len(pending_cases)} cases)", flush=True)
                futures = [pool.submit(collect_case, experiment, kind, name, config, case) for case in pending_cases]
                for future in as_completed(futures):
                    row = future.result()
                    summary_rows.append(row)
                    json_line(output, row)
                    if row.get("budget_hit") or (row.get("error") or "").startswith(("HTTP 401 ", "HTTP 402 ")):
                        for pending in futures:
                            pending.cancel()
                        return "budget_stopped" if row.get("budget_hit") else "auth_or_funds_error"
    return "complete"


def reuse_run(path, experiment, groups, fixture_hash, online):
    previous = json.loads((path / "manifest.json").read_text())
    if previous["synthetic_fixture_sha256"] != fixture_hash or previous["online"] != online:
        raise ValueError("resume data must match the same cases, corpus and online mode")
    rows = []
    configs = dict(groups)
    for line in (path / "cases.jsonl").read_text().splitlines():
        row = json.loads(line)
        if "error" in row:
            continue
        kind, variant, case_id = row["kind"], row["variant"], row["id"]
        config = configs.get(kind, {}).get(variant)
        if config is not None and json.dumps(config, sort_keys=True) == json.dumps(row.get("config"), sort_keys=True):
            rows.append(row)
        if kind == "context":
            expected = experiment.context_configs.get(variant)
            if expected is not None and json.dumps(expected, sort_keys=True) == json.dumps(row["config"], sort_keys=True):
                keys = ("context", "calls", "candidates", "reranked", "graph_edges")
                experiment.contexts[case_id, variant] = {key: row[key] for key in keys}
        elif kind == "search":
            expected = experiment.search_configs.get(variant)
            if expected is not None and json.dumps(expected, sort_keys=True) == json.dumps(row["config"], sort_keys=True):
                experiment.ranks[case_id, variant] = row["ranked"], row["calls"]
    if experiment.router and (path / "summary.json").exists():
        stats = json.loads((path / "summary.json").read_text())
        experiment.router.calls.extend(stats["api_calls"])
        experiment.prior_index_usd = stats.get("embedding_index_usd", 0)
    return rows


def write_summary(out, rows, experiment, status, args):
    grouped = defaultdict(list)
    for row in rows:
        grouped[(row["kind"], row["variant"])].append(row)

    def avg(values):
        return round(statistics.mean(values), 4) if values else None

    def percentile(values, p):
        return round(sorted(values)[max(0, int(len(values) * p + .9999) - 1)], 4) if values else None

    summaries = []
    for (kind, variant), group in grouped.items():
        ok = [r for r in group if "error" not in r]
        evaluations = [r["eval"] for r in ok if "eval" in r]
        aggregate = {"kind": kind, "variant": variant, "attempted": len(group), "completed": len(ok),
                     "errors": len(group) - len(ok), "evaluated": len(evaluations),
                     "pass": avg([int(e["passed"]) for e in evaluations]),
                     "status_accuracy": avg([int(e["status_match"]) for e in evaluations if "status_match" in e])}
        for key in ("passage_metrics", "page_metrics", "before", "after"):
            scored = [r[key] for r in ok if r.get(key)]
            for metric in sorted(set().union(*(item.keys() for item in scored))):
                aggregate[f"{key}.{metric}"] = avg([m[metric] for m in scored if metric in m])
        answerable = [r for r in ok if r.get("expected_status") in ("sufficient", "conflict")]
        refusals = [r for r in ok if r.get("expected_status") == "insufficient"]
        conflicts = [r for r in ok if r.get("expected_status") == "conflict" and "final" in r]
        document_rows = [e for e in evaluations if e.get("gold_groups_total")]
        aggregate.update(
            all_evidence=avg([r["all_groups"] for r in ok if r.get("all_groups") is not None]),
            answer_evidence_coverage=avg([e["gold_groups_found"] / e["gold_groups_total"] for e in document_rows]),
            gate_status_accuracy=avg([int(r["gate"]["status"] == r["expected_status"]) for r in ok if r.get("gate")]),
            false_refusal_rate=avg([int(r["final"]["status"] == "insufficient") for r in answerable if "final" in r]),
            correct_refusal_rate=avg([int(r["final"]["status"] == "insufficient") for r in refusals if "final" in r]),
            unsupported_answer_rate=avg([int(r["final"]["status"] == "sufficient") for r in refusals if "final" in r]),
            missed_conflict_rate=avg([int(r["final"]["status"] != "conflict") for r in conflicts]),
            critical_violations=dict(Counter(code for e in evaluations for code in e.get("violations", []))),
            raw_violations=dict(Counter(code for row in ok for code in row.get("raw_eval", {}).get("violations", []))),
            output_errors=sum(any(c.get("output_error") for c in r.get("calls", [])) for r in ok),
            guard_triggers=sum(bool(r.get("grounding_guard_triggered")) for r in ok),
            reasoning_observed=sum(r.get("reasoning_verified") is True for r in ok),
            reasoning_mismatch=sum(r.get("reasoning_verified") is False for r in ok),
            reasoning_unverified=sum("reasoning_requested" in r and r.get("reasoning_verified") is None for r in ok),
            segment_accuracy=avg([int(r["route"]["segment"] == r["expected_segment"]) for r in ok if "route" in r]),
        )
        cost_rows = [sum(c["cost_usd"] for c in r["calls"]) for r in ok
                     if r.get("calls") and all(c["cost_usd"] is not None for c in r["calls"])]
        aggregate["attributed_mean_usd"] = round(statistics.mean(cost_rows), 8) if cost_rows else None
        aggregate["marginal_cost_rows"] = len(cost_rows)
        aggregate["provider_latency_p95_s"] = percentile(
            [sum(call["latency_s"] for call in row["calls"]) for row in ok if row.get("calls")], .95
        )
        if args.review_usd_per_hour and cost_rows:
            aggregate["break_even_seconds"] = round(3600 * statistics.mean(cost_rows) / args.review_usd_per_hour, 3)
        summaries.append(aggregate)
    router = experiment.router
    calls = router.calls if router else []
    indexing = [c for embedding in experiment.embeddings.values() for c in embedding.index_calls]
    stats = {"status": status, "uncached_api_requests": len(calls),
             "reported_api_usd": sum(c["cost_usd"] for c in calls if c["cost_source"] == "reported"),
             "estimated_api_usd": sum(c["cost_usd"] for c in calls if c["cost_source"] == "estimated"),
             "calls_without_cost": sum(c["cost_usd"] is None for c in calls),
             "embedding_index_usd": getattr(experiment, "prior_index_usd", 0) + sum(c["cost_usd"] or 0 for c in indexing),
             "api_calls": calls, "variants": summaries}
    (out / "summary.json").write_text(json.dumps(stats, ensure_ascii=False, indent=2) + "\n")
    fields = list(dict.fromkeys(k for item in summaries for k in item))
    with (out / "summary.csv").open("w", newline="") as handle:
        writer = csv.DictWriter(handle, fieldnames=fields)
        writer.writeheader()
        writer.writerows(summaries)


def review_queue(out, rows):
    with (out / "review.csv").open("w", newline="") as handle:
        fields = ["id", "variant", "question", "expected_status", "status", "answer",
                  "raw_status", "raw_answer", "evidence", "violations", "factual_review", "notes"]
        writer = csv.DictWriter(handle, fieldnames=fields)
        writer.writeheader()
        for row in rows:
            if row["kind"] != "answer" or "final" not in row:
                continue
            writer.writerow({
                "id": row["id"], "variant": row["variant"], "question": row["question"],
                "expected_status": row["expected_status"], "status": row["final"]["status"],
                "answer": row["text"], "raw_status": (row.get("raw") or {}).get("status"),
                "raw_answer": (row.get("raw") or {}).get("answer"), "evidence": json.dumps(
                    row["final"]["evidence"], ensure_ascii=False),
                "violations": ",".join(row["eval"]["violations"]), "factual_review": "", "notes": "",
            })

    comparisons = {"rules": "rules-local-base", "answer": "haiku-control"}
    controls = {(r["kind"], r["id"]): r for r in rows
                if r["variant"] == comparisons.get(r["kind"]) and "eval" in r}
    with (out / "paired.csv").open("w", newline="") as handle:
        fields = ["kind", "variant", "id", "control_pass", "variant_pass", "status_before", "status_after",
                  "critical_flags_before", "critical_flags_after"]
        writer = csv.DictWriter(handle, fieldnames=fields)
        writer.writeheader()
        for row in rows:
            control = controls.get((row["kind"], row["id"]))
            if not control or row is control or "eval" not in row:
                continue
            writer.writerow(dict(kind=row["kind"], variant=row["variant"], id=row["id"],
                                 control_pass=control["eval"]["passed"], variant_pass=row["eval"]["passed"],
                                 status_before=control["final"]["status"], status_after=row["final"]["status"],
                                 critical_flags_before=",".join(control["eval"]["violations"]),
                                 critical_flags_after=",".join(row["eval"]["violations"])))


def main():
    parser, args = read_args()
    remote = args.online or args.list
    search_configs = LOCAL_SEARCH | (REMOTE_SEARCH if remote else {})
    context_configs = LOCAL_CONTEXT | (REMOTE_CONTEXT if remote else {})
    answer_configs = answer_matrix(args.preset) if remote else {}
    rule_configs = {f"rules-{name}": {"context": name} for name in LOCAL_CONTEXT}
    groups = [
        ("search", search_configs if args.stage in ("all", "search") else {}),
        ("context", context_configs if args.stage in ("all", "search") else {}),
        ("rules", rule_configs if args.stage in ("all", "answer") else {}),
        ("answer", answer_configs if args.stage in ("all", "answer") else {}),
    ]
    if args.preset == "smoke":
        smoke = {"bm25", "char-rrf", "hybrid-lite", "local-base", "local-graph2", "remote-base",
                 "rules-local-base", "rules-local-graph2", "haiku-control", "haiku-gate"}
        groups = [(kind, {name: cfg for name, cfg in configs.items() if name in smoke}) for kind, configs in groups]
    if args.list:
        for kind, configs in groups:
            for name, config in configs.items():
                print(kind, name, json.dumps(config, ensure_ascii=False))
        return 0
    if args.only:
        chosen = set(args.only.split(","))
        available = set().union(*(set(configs) for _, configs in groups))
        if missing := chosen - available:
            parser.error(f"unknown or excluded variants: {', '.join(sorted(missing))}")
        groups = [(kind, {name: cfg for name, cfg in configs.items() if name in chosen}) for kind, configs in groups]
    key = os.environ.get("OPENROUTER_API_KEY", "").strip()
    if args.online and args.env_file and not key:
        key = (dotenv_values(args.env_file).get("OPENROUTER_API_KEY") or "").strip()
    if args.online and not key:
        parser.error("set OPENROUTER_API_KEY or pass --env-file with the current key")
    router = Router(key, args.max_requests, args.max_usd) if args.online else None
    corpus, cases = build()
    experiment = Experiment(Search(corpus), router, corpus)
    limit = args.limit if args.limit is not None else (6 if args.preset == "smoke" else 12 if args.online else 0)
    selected = choose_cases(cases, args.split, limit)
    stamp = datetime.now(ZoneInfo("Europe/Moscow")).strftime("%Y%m%dT%H%M%S%f")
    out = args.output or HERE / "runs" / f"{stamp}-{args.split}"
    out.mkdir(mode=0o700, parents=True, exist_ok=False)
    bundle = {"origin": "invented_only", "documents": corpus, "questions": selected}
    bundle_bytes = json.dumps(bundle, ensure_ascii=False, sort_keys=True).encode()
    (out / "fixture.json").write_bytes(bundle_bytes + b"\n")
    source_hashes = {p.name: hashlib.sha256(p.read_bytes()).hexdigest() for p in sorted(HERE.glob("*.py"))}
    manifest = {"status": "running", "split": args.split, "online": args.online, "preset": args.preset,
                "stage": args.stage, "variants": dict(groups), "python": platform.python_version(),
                "dependencies": {name: importlib.metadata.version(name) for name in
                                 ("nltk", "numpy", "scikit-learn", "requests", "python-dotenv")},
                "case_ids": [item["id"] for item in selected], "source_sha256": source_hashes,
                "synthetic_fixture_sha256": hashlib.sha256(bundle_bytes).hexdigest(),
                "max_requests": args.max_requests, "max_usd": args.max_usd, "workers": args.workers}
    write_manifest = lambda: (out / "manifest.json").write_text(json.dumps(manifest, ensure_ascii=False, indent=2) + "\n")
    write_manifest()
    rows = reuse_run(args.resume_from, experiment, groups, manifest["synthetic_fixture_sha256"], args.online) if args.resume_from else []
    if args.resume_from:
        manifest["resume_from"] = str(args.resume_from)
        write_manifest()
    status = "interrupted"
    print(f"{len(corpus)} synthetic passages, {len(selected)} selected cases. Output: {out}", flush=True)
    try:
        with (out / "cases.jsonl").open("w") as handle:
            for row in rows:
                json_line(handle, row)
            if args.stage == "all" and args.split == "dev" and not args.only:
                for row in synthetic_contract_rows():
                    rows.append(row)
                    json_line(handle, row)
            status = collect_rows(experiment, selected, groups, handle, rows, args.workers)
    finally:
        write_summary(out, rows, experiment, status, args)
        review_queue(out, rows)
        manifest["status"] = status
        write_manifest()
    return 0 if status == "complete" else 2


if __name__ == "__main__":
    raise SystemExit(main())
