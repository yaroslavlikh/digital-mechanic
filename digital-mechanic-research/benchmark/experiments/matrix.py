"""One-factor comparisons plus a small paired online search sweep."""

HAIKU = "anthropic/claude-haiku-4.5"
GEMINI = "google/gemini-3.1-flash-lite"
MINI = "openai/gpt-5.4-mini"
SONNET = "anthropic/claude-sonnet-4.6"
LITE = "mongodb/voyage-4-lite"
VOYAGE = "mongodb/voyage-4"
RERANK = "mongodb/rerank-3-lite"
COHERE = "cohere/rerank-5-fast"

# Published USD prices per 1M tokens for offline planning. Actual cost comes from API usage.
PRICES = {HAIKU: (1, 5), GEMINI: (.25, 1.5), MINI: (.75, 4.5), SONNET: (3, 15),
          LITE: (.02, 0), VOYAGE: (.06, 0), RERANK: (.02, 0), COHERE: (.02, 0)}

MODES = {HAIKU: ("off", "low", "high"), GEMINI: ("off", "minimal", "low", "high"),
         MINI: ("off", "low", "high"), SONNET: ("off", "low", "high")}


def reasoning(model, mode):
    if mode == "off":
        return {"effort": "none", "exclude": True}
    if model == HAIKU:
        return {"max_tokens": {"low": 1024, "high": 2304}[mode], "exclude": True}
    return {"effort": mode, "exclude": True}


LOCAL_SEARCH = {
    "bm25": {"method": "bm25"},
    "bm25-k1-low": {"method": "bm25", "k1": .7},
    "bm25-k1-high": {"method": "bm25", "k1": 1.8},
    "bm25-b-zero": {"method": "bm25", "b": 0},
    "bm25-b-low": {"method": "bm25", "b": .35},
    "bm25-page": {"method": "bm25", "chunking": "page"},
    "bm25-glossary": {"method": "bm25", "rewrite": "glossary"},
    "char-only": {"method": "char", "fusion": "dense_only"},
    "char-rrf": {"method": "char"},
    "char-rrf-ngram": {"method": "char", "ngrams": (2, 4)},
    "char-rrf-compact": {"method": "char", "rrf_k": 10},
    "char-rrf-sparse": {"method": "char", "weight": .25},
    "char-rrf-dense": {"method": "char", "weight": .75},
    "char-rrf-glossary": {"method": "char", "rewrite": "glossary"},
}
REMOTE_SEARCH = {
    "vector-lite": {"method": "semantic", "model": LITE, "fusion": "dense_only"},
    "hybrid-lite": {"method": "semantic", "model": LITE},
    "hybrid-lite-sparse": {"method": "semantic", "model": LITE, "weight": .25},
    "hybrid-lite-dense": {"method": "semantic", "model": LITE, "weight": .75},
    "hybrid-lite-rrf10": {"method": "semantic", "model": LITE, "rrf_k": 10},
    "hybrid-lite-glossary": {"method": "semantic", "model": LITE, "rewrite": "glossary"},
    "vector-voyage": {"method": "semantic", "model": VOYAGE, "fusion": "dense_only"},
    "hybrid-voyage": {"method": "semantic", "model": VOYAGE},
}

LOCAL_CONTEXT = {
    "local-base": {"search": "bm25", "top": 5, "depth": 0, "extra": 0},
    "local-top3": {"search": "bm25", "top": 3, "depth": 0, "extra": 0},
    "local-top10": {"search": "bm25", "top": 10, "depth": 0, "extra": 0},
    "local-graph1": {"search": "bm25", "top": 5, "depth": 1, "extra": 4},
    "local-graph2": {"search": "bm25", "top": 5, "depth": 2, "extra": 4},
    "local-graph2-extra2": {"search": "bm25", "top": 5, "depth": 2, "extra": 2},
    "local-graph-wide": {"search": "bm25", "top": 5, "depth": 2, "extra": 4,
                         "edges": ("requires", "conflicts", "see_also", "supersedes")},
    "local-char-graph": {"search": "char-rrf", "top": 5, "depth": 2, "extra": 4},
}

REMOTE_BASE = {"search": "hybrid-lite", "rerank": RERANK, "pool": 20, "top": 5, "depth": 2, "extra": 4}
REMOTE_CONTEXT = {"remote-base": REMOTE_BASE, **{
    name: REMOTE_BASE | change for name, change in {
        "remote-bm25": {"search": "bm25"},
        "remote-no-rerank": {"rerank": None},
        "remote-cohere": {"rerank": COHERE},
        "remote-pool10": {"pool": 10},
        "remote-pool30": {"pool": 30},
        "remote-top3": {"top": 3},
        "remote-top10": {"top": 10},
        "remote-no-graph": {"depth": 0},
        "remote-graph1": {"depth": 1},
        "remote-graph-extra2": {"extra": 2},
        "remote-graph-wide": {"edges": ("requires", "conflicts", "see_also", "supersedes")},
        "remote-voyage": {"search": "hybrid-voyage"},
        "remote-glossary": {"search": "hybrid-lite-glossary"},
    }.items()
}}


def answer_matrix(preset):
    base = {"context": "remote-base", "model": HAIKU, "mode": "off", "gate": "none",
            "format": "extractive", "segmented": False, "max_tokens": 3200}
    variants = {"haiku-control": base}
    if preset == "smoke":
        variants["haiku-gate"] = base | {"gate": "rules"}
        return variants
    for model in (HAIKU, GEMINI, MINI, SONNET):
        for mode in MODES[model]:
            if model == HAIKU and mode == "off":
                continue
            variants[f"{model.split('/')[-1]}-{mode}"] = base | {"model": model, "mode": mode}
    variants.update({name: base | change for name, change in {
        "haiku-rules-gate": {"gate": "rules"},
        "haiku-llm-gate": {"gate": "llm"},
        "haiku-narrative": {"format": "narrative"},
        "haiku-segmented": {"segmented": True},
        "haiku-short-budget": {"max_tokens": 800},
        "haiku-bm25-control": {"context": "remote-bm25"},
        "haiku-no-graph": {"context": "remote-no-graph"},
    }.items()})
    if preset == "full":
        for name in REMOTE_CONTEXT:
            variants[f"haiku-{name}"] = base | {"context": name}
        variants.update({name: base | change for name, change in {
            "haiku-combined": {"gate": "rules", "segmented": True},
            "gemini-low-rules-gate": {"model": GEMINI, "mode": "low", "gate": "rules"},
            "haiku-temperature-03": {"temperature": .3},
            "haiku-json-prompt-only": {"strict": False},
            "haiku-llm-gate-low": {"gate": "llm", "gate_mode": "low"},
            "haiku-cascade": {"gate": "cascade"},
        }.items()})
    return variants
