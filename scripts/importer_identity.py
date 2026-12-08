"""Which corpus and model the per-set trophy importer builds.

Kept outside model_training.py, whose bytes are pinned by the pool-aware
research lock (research/pool-aware-candidate-lock-v1.json).

Every served corpus maps explicitly; an unknown version is an error, never a
silent fallback to an older model. The v7 model is not a per-set trainer: a
v7 puzzle is a v10 parent puzzle rescored by the shipped v7 recipe
(scripts/v7-corpus.mjs), and its id is derived from the parent id. While v7 is
served, the importer therefore builds exactly the v10/v6 parent identity,
which the loader refuses to serve until the v7 new-set build has rescored it.
"""
from model_training import VERSIONS, V4_MODEL, V5_MODEL, V6_MODEL
from set_policy import corpus_version

V4_CORPUS = VERSIONS['v4']['corpus_version']
V5_CORPUS = VERSIONS['v5']['corpus_version']
V6_CORPUS = VERSIONS['v6']['corpus_version']
V7_CORPUS = VERSIONS['v7']['corpus_version']
V7_MODEL = VERSIONS['v7']['model_version']

IDENTITY = {
    V4_CORPUS: (V4_CORPUS, V4_MODEL),
    V5_CORPUS: (V5_CORPUS, V5_MODEL),
    V6_CORPUS: (V6_CORPUS, V6_MODEL),
    V7_CORPUS: (V6_CORPUS, V6_MODEL),
}


def importer_identity(serving=None):
    """(corpus_version, model_version) the importer builds for a served corpus."""
    serving = serving or corpus_version()
    if serving not in IDENTITY:
        raise ValueError(f'No importer model is declared for served corpus {serving!r}; '
                         'add it to scripts/importer_identity.py before importing')
    return IDENTITY[serving]


def builds_v7_parents(serving=None):
    return (serving or corpus_version()) == V7_CORPUS
