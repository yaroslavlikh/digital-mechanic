"""Search and graph expansion over the invented corpus."""

import math
import re
from collections import Counter, defaultdict
from functools import lru_cache

import numpy as np
from nltk.stem.snowball import RussianStemmer
from sklearn.feature_extraction.text import TfidfVectorizer

from fixtures import route

STOP = set("и в на по как что какой какая какое указано считать для при и есть из к в ли".split())
STEM = RussianStemmer()


@lru_cache(maxsize=8192)
def tokens(text):
    return tuple(STEM.stem(word) for word in re.findall(r"[а-яa-z0-9]+", text.lower().replace("ё", "е"))
                 if len(word) > 1 and word not in STOP)


def eligible(doc, case):
    return doc["engine"] == case["engine"] and doc["scope"] in ("all", case["scope"])


def metrics(ranked, case, ks=(1, 3, 5, 10, 20)):
    groups = [set(group) for group in case["groups"]]
    if not groups:
        return None
    relevant = set.union(*groups)
    values = {}
    for k in ks:
        top = set(ranked[:k])
        values[f"hit@{k}"] = int(bool(top & relevant))
        values[f"coverage@{k}"] = sum(bool(top & group) for group in groups) / len(groups)
        values[f"all@{k}"] = int(all(top & group for group in groups))
    values["mrr"] = next((1 / i for i, item in enumerate(ranked, 1) if item in relevant), 0)
    return values


class Search:
    def __init__(self, corpus):
        self.docs = {doc["id"]: doc for doc in corpus}
        self.by_page = defaultdict(list)
        for doc in corpus:
            self.by_page[self.page_key(doc["id"])].append(doc["id"])
        self.tfidf = {
            n: TfidfVectorizer(analyzer="char_wb", ngram_range=n, sublinear_tf=True)
            for n in [(2, 4), (3, 5)]
        }
        self.by_engine = defaultdict(list)
        for d in corpus:
            self.by_engine[d["engine"]].append(d["id"])
        self.index = {
            n: tf.fit_transform([self.text(doc["id"]) for doc in corpus])
            for n, tf in self.tfidf.items()
        }
        self.position = {doc["id"]: i for i, doc in enumerate(corpus)}

    def page_key(self, doc_id):
        doc = self.docs[doc_id]
        return doc["manual"], doc["revision"], doc["page"]

    def text(self, doc_id):
        doc = self.docs[doc_id]
        return f'{doc["section"]}. {doc["text"]}'

    def query(self, case, rewrite):
        question = case["question"]
        if rewrite == "raw":
            return question
        # Small glossary bridges terms such as «смазка» and «давление масла».
        aliases = {"oil": "давление масла", "fuel": "давление топлива", "coolant": "уровень охлаждающего контура",
                   "fastener": "момент затяжки крепления крышки", "belt": "ременной привод проверка",
                   "vibration": "порог вибрации", "electrical": "контрольный сигнал электрического стенда"}
        tags = route(question, case["event"])["subjects"]
        return " ".join([question, *(aliases[tag] for tag in tags)]).strip()

    @lru_cache(maxsize=512)
    def bm25_index(self, doc_ids, chunking):
        entries = []
        page_groups = defaultdict(list)
        for doc_id in doc_ids:
            page_groups[self.page_key(doc_id)].append(doc_id)
        for ids in (page_groups.values() if chunking == "page" else ([i] for i in doc_ids)):
            entries.append((ids, Counter(tokens(" ".join(self.text(i) for i in ids)))))
        frequency = Counter(token for _, counter in entries for token in counter)
        average = sum(sum(counter.values()) for _, counter in entries) / max(1, len(entries))
        return entries, frequency, average

    def bm25(self, doc_ids, query, k1, b, chunking):
        entries, frequency, average = self.bm25_index(doc_ids, chunking)
        words = set(tokens(query))
        scores = []
        for ids, count in entries:
            length = sum(count.values())
            norm = k1 * ((1 - b) + b * length / max(average, 1))
            score = sum(math.log(1 + (len(entries) - frequency[t] + .5) / (frequency[t] + .5))
                        * count[t] * (k1 + 1) / (count[t] + norm)
                        for t in sorted(words & count.keys()))
            if score > 0:
                # Within a matched page, show the matching paragraph before its neighbours.
                ids = sorted(ids, key=lambda key: (-len(words & set(tokens(self.text(key)))), key))
                scores.append((score, ids))
        return [i for _, ids in sorted(scores, key=lambda item: -item[0]) for i in ids]

    def rank(self, case, config, embeddings=None):
        ids = tuple(i for i in self.by_engine[case["engine"]] if eligible(self.docs[i], case))
        query = self.query(case, config.get("rewrite", "raw"))
        sparse = self.bm25(ids, query, config.get("k1", 1.2), config.get("b", .75), config.get("chunking", "block"))
        method = config["method"]
        if method == "bm25":
            return sparse
        if method == "char":
            ngrams = tuple(config.get("ngrams", (3, 5)))
            scores = (self.index[ngrams] @ self.tfidf[ngrams].transform([query]).T).toarray().ravel()
            dense = [i for i in sorted(ids, key=lambda i: (-scores[self.position[i]], i)) if scores[self.position[i]] > 0]
        else:
            query_vector = embeddings.query(query)
            scores = {}
            for doc_id in ids:
                vector = embeddings.vectors[doc_id]
                if vector.shape != query_vector.shape:
                    raise ValueError("document and query embedding dimensions differ")
                # Both vectors are unit-normalized. An elementwise sum avoids false
                # floating-point flags from np.dot using Apple Accelerate.
                score = float(np.sum(vector * query_vector))
                if not math.isfinite(score):
                    raise ValueError("non-finite embedding similarity")
                scores[doc_id] = score
            dense = sorted(ids, key=lambda i: (-scores[i], i))
        if config.get("fusion") == "dense_only":
            return dense
        weight = config.get("weight", .5)
        k = config.get("rrf_k", 30)
        scores = defaultdict(float)
        for ranking, factor in [(sparse, 1 - weight), (dense, weight)]:
            for rank, doc_id in enumerate(ranking[:config.get("pool", 30)], 1):
                scores[doc_id] += factor / (k + rank)
        return sorted(scores, key=lambda i: (-scores[i], i))

    def context(self, ranked, case, top, depth, extra, edge_types=("requires", "conflicts")):
        selected = list(dict.fromkeys(ranked[:top]))
        additions = []
        frontier = selected[:]
        for _ in range(depth):
            next_level = []
            for source in frontier:
                for kind, target in self.docs[source]["links"]:
                    if len(additions) >= extra:
                        return selected, additions
                    if kind in edge_types and target not in selected and eligible(self.docs[target], case):
                        selected.append(target)
                        next_level.append(target)
                        additions.append(dict(source=source, target=target, relation=kind))
            frontier = next_level
        return selected, additions
