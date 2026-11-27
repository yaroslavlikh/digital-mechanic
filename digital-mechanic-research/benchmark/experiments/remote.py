"""OpenRouter access for the synthetic experiments. Raw reasoning is never saved."""

import json
import time
from concurrent.futures import Future
from threading import Lock, local

import numpy as np
import requests

from answers import BASE_PROMPT, SCHEMA, SEGMENT_PROMPTS, model_context
from fixtures import route
from matrix import PRICES, reasoning

API = "https://openrouter.ai/api/v1"


class APIError(Exception):
    pass


class BudgetExceeded(APIError):
    pass


class Router:
    def __init__(self, key, max_requests, max_usd):
        self._key = key
        self._sessions = local()
        self._lock = Lock()
        self.max_requests = max_requests
        self.max_usd = max_usd
        self.cache = {}
        self.calls = []
        self.in_flight = 0

    @property
    def session(self):
        if not hasattr(self._sessions, "session"):
            self._sessions.session = requests.Session()
            self._sessions.session.headers["Authorization"] = f"Bearer {self._key}"
        return self._sessions.session

    @property
    def accounted_cost(self):
        return sum(call["cost_usd"] or 0 for call in self.calls)

    def post(self, path, payload):
        key = path, json.dumps(payload, ensure_ascii=False, sort_keys=True)
        with self._lock:
            cached = self.cache.get(key)
            if cached is None:
                if len(self.calls) + self.in_flight >= self.max_requests or self.accounted_cost >= self.max_usd:
                    raise BudgetExceeded("request or accounted-cost limit reached")
                future = self.cache[key] = Future()
                self.in_flight += 1
        if cached is not None:
            return cached.result()
        try:
            value = self._request(path, payload)
        except BaseException as exc:
            with self._lock:
                self.cache.pop(key, None)
            future.set_exception(exc)
            raise
        else:
            future.set_result(value)
            return value

    def _request(self, path, payload):
        start = time.monotonic()
        call = {"endpoint": path, "model": payload["model"], "cost_usd": None, "cost_source": None}
        try:
            response = self.session.post(API + path, json=payload, timeout=(10, 90))
            call["http_status"] = response.status_code
            if not response.ok:
                # Provider error messages can contain input or credentials.
                raise APIError(f"HTTP {response.status_code} for {path} ({payload['model']})")
            data = response.json()
            if not isinstance(data, dict) or data.get("error"):
                raise APIError(f"provider error for {path} ({payload['model']})")
            usage = data.get("usage") or {}
            call["input_tokens"] = usage.get("prompt_tokens") or usage.get("input_tokens")
            call["output_tokens"] = usage.get("completion_tokens") or usage.get("output_tokens")
            call["reasoning_tokens"] = (usage.get("completion_tokens_details") or {}).get("reasoning_tokens")
            call["provider"] = data.get("provider")
            call["response_model"] = data.get("model")
            call["cost_usd"] = usage.get("cost")
            if call["cost_usd"] is not None:
                call["cost_source"] = "reported"
            elif payload["model"] in PRICES and (call["input_tokens"] is not None or usage.get("total_tokens")):
                rate_in, rate_out = PRICES[payload["model"]]
                call["cost_usd"] = ((call["input_tokens"] or usage.get("total_tokens") or 0) * rate_in
                                    + (call["output_tokens"] or 0) * rate_out) / 1_000_000
                call["cost_source"] = "estimated"
            return data, call
        except (requests.RequestException, ValueError) as exc:
            call["error"] = type(exc).__name__
            raise APIError(f"{type(exc).__name__} for {path}") from None
        except APIError as exc:
            call["error"] = str(exc)
            raise
        finally:
            call["latency_s"] = round(time.monotonic() - start, 4)
            with self._lock:
                self.calls.append(call)
                self.in_flight -= 1

    def rerank(self, model, query, ids, search):
        if not ids:
            return [], None
        response, call = self.post("/rerank", {"model": model, "query": query,
                                    "documents": [search.text(i) for i in ids], "top_n": len(ids)})
        rows = response.get("results") or []
        indices = [row.get("index") for row in rows]
        if any(type(i) is not int for i in indices) or set(indices) != set(range(len(ids))) or len(indices) != len(ids):
            raise APIError(f"invalid reranker indices ({model})")
        return [ids[i] for i in indices], call

    def chat(self, model, mode, case, ids, documents, config, allowed_evidence=None):
        spec = route(case["question"], case["event"])
        prompt = BASE_PROMPT
        if config.get("segmented"):
            prompt += " " + SEGMENT_PROMPTS[spec["segment"]]
        if config.get("gate_call"):
            prompt += " Определи достаточность оснований. Оставь answer пустым: решение будет обработано отдельно."
        elif config["format"] == "extractive" and not case["event"]:
            prompt += " Оставь answer пустым: итог будет собран из процитированных пассажей."
        context = model_context(case, ids, documents)
        if allowed_evidence is not None:
            context["gate_verdict"] = allowed_evidence
            prompt += " Учти решение проверки оснований. Не повышай недостаточный результат до достаточного."
        payload = {
            "model": model, "max_tokens": config["max_tokens"], "reasoning": reasoning(model, mode),
            "provider": {"require_parameters": True},
            "messages": [{"role": "system", "content": prompt},
                         {"role": "user", "content": json.dumps(context, ensure_ascii=False)}],
        }
        if config.get("strict", True):
            payload["response_format"] = {
                "type": "json_schema",
                "json_schema": {"name": "evidence_answer", "strict": True, "schema": SCHEMA},
            }
        if "temperature" in config:
            payload["temperature"] = config["temperature"]
        data, call = self.post("/chat/completions", payload)
        try:
            choice = data["choices"][0]
            content = choice["message"].get("content")
            if not isinstance(content, str):
                raise ValueError("empty content")
            raw = content.strip()
            if raw.startswith("```") and raw.endswith("```"):
                raw = "\n".join(raw.splitlines()[1:-1])
            parsed = json.loads(raw)
            if not isinstance(parsed, dict):
                raise ValueError("answer is not an object")
        except (KeyError, IndexError, ValueError, TypeError) as exc:
            return None, call | {"finish_reason": (data.get("choices") or [{}])[0].get("finish_reason"),
                                  "output_error": type(exc).__name__}
        return parsed, call | {"finish_reason": choice.get("finish_reason"),
                               "requested_reasoning": payload["reasoning"]}


class Embeddings:
    def __init__(self, router, model, search, ids):
        self.router = router
        self.model = model
        self.vectors = {}
        self.index_calls = []
        self.query_calls = {}
        for start in range(0, len(ids), 24):
            batch = ids[start:start + 24]
            vectors, call = self.embed([search.text(i) for i in batch], "document")
            self.vectors.update(zip(batch, vectors))
            self.index_calls.append(call)

    def embed(self, texts, input_type):
        data, call = self.router.post("/embeddings", {
            "model": self.model, "input": texts, "input_type": input_type, "encoding_format": "float",
        })
        rows = data.get("data") or []
        if len(rows) != len(texts) or {r.get("index") for r in rows} != set(range(len(texts))):
            raise APIError(f"invalid embedding indices ({self.model})")
        try:
            matrix = np.array([r["embedding"] for r in sorted(rows, key=lambda r: r["index"])], dtype=float)
            if matrix.ndim != 2 or not matrix.shape[1] or not np.all(np.isfinite(matrix)):
                raise ValueError("invalid embedding vectors")
            scale = np.max(np.abs(matrix), axis=1, keepdims=True)
            if np.any(scale == 0):
                raise ValueError("zero-length embedding vector")
            # Scale before squaring to keep the norm finite for all finite inputs.
            matrix = matrix / scale
            lengths = np.sqrt(np.sum(matrix * matrix, axis=1, keepdims=True))
        except (KeyError, ValueError, TypeError, np.linalg.LinAlgError):
            raise APIError(f"invalid embedding vectors ({self.model})") from None
        return matrix / lengths, call

    def query(self, text):
        vectors, call = self.embed([text], "query")
        self.query_calls[text] = call
        return vectors[0]
