"""Authenticate the one ordered rarity decision and its training-only fits.

Shared by downstream calibration and ALSA research. No original validation
phase or full-residual fitting is available through this interface.
"""
from pathlib import Path
import hashlib
import json
import math

import pool_aware_skill_expansion as exp
import pool_aware_v7_context_stage_ab as stage
import pool_aware_v7_second_color_ab as ab
import pool_aware_v7_rarity_shrinkage_ab as rarity
from pool_aware_archive import read_json, sha256

RARITY_RUN=46202497571
RARITY_HEAD='f4bebb9d85216f010ed50a8e49053f48707ea23a'
STAGE_SHA=rarity.STAGE_SHA
FEATURE_SHA=rarity.FEATURE_SHA
SPLIT_SHA=rarity.SPLIT_SHA
SNAPSHOT_SHA=rarity.SNAPSHOT_SHA
COHORTS=stage.COHORTS

def load(path,expected_sha):
    if sha256(path)!=expected_sha or sha256(Path(ab.__file__))!=FEATURE_SHA:
        raise ValueError('selected rarity decision or A+B feature identity mismatch')
    d=read_json(path)
    if (d.get('protocol')!=rarity.PROTOCOL or d.get('phase')!='residual'
            or d.get('release_allowed') is not False
            or d.get('stage_run')!=rarity.STAGE_RUN or d.get('stage_decision_sha256')!=STAGE_SHA
            or d.get('feature_sha256')!=FEATURE_SHA or d.get('split_registry_sha256')!=SPLIT_SHA
            or d.get('rarity_snapshot_sha256')!=SNAPSHOT_SHA or d.get('context_structure')!='single'
            or d.get('features')!=list(ab.CONTEXT_FEATURES)
            or set(d.get('reports',{}))!=set(exp.SETS)
            or set(d.get('formats',{}))!=set(exp.SETS)):
        raise ValueError('wrong selected rarity decision provenance')
    if d['decision']!=rarity.decide(d['pooled']['Strict']):
        raise ValueError('rarity selection rule mismatch')
    arm='rarity' if d['decision']['adopt'] else 'zero'
    if d['selected_training_arm']!=arm:
        raise ValueError('selected arm mismatch')
    splits={sid:r['split'] for sid,r in sorted(d['reports'].items())}
    if hashlib.sha256(json.dumps(splits,sort_keys=True,separators=(',',':')).encode()).hexdigest()!=SPLIT_SHA:
        raise ValueError('shared split registry mismatch')
    for sid,r in d['reports'].items():
        if (r['set']!=sid or r['phase']!='residual' or r['release_allowed'] is not False
                or r['code_sha256']!=sha256(Path(rarity.__file__))
                or r['feature_sha256']!=FEATURE_SHA or r['split_registry_sha256']!=SPLIT_SHA
                or r['stage_decision_sha256']!=STAGE_SHA or r['rarity_snapshot_sha256']!=SNAPSHOT_SHA
                or r['context_structure']!='single' or r['training_only_model_artifact'] is not True):
            raise ValueError('invalid per-format rarity fit evidence '+sid)
        models=r['training_models']
        for c in COHORTS:
            m=models[c][arm]
            if len(m['context'])!=1 or len(m['context'][0])!=len(ab.CONTEXT_FEATURES) or not m['optimizer']['converged']:
                raise ValueError('invalid selected context fit '+sid+'/'+c)
            if m['optimizer']['decisions']<=0 or len(m['residuals'])!=r['eligible_cards']:
                raise ValueError('invalid training eligibility '+sid+'/'+c)
        if set(models['elite'][arm]['residuals'])!=set(models['control'][arm]['residuals']):
            raise ValueError('cohort eligibility mismatch '+sid)
    return d

def selected(d,sid,train,cut,provenance):
    r=d['reports'][sid]
    if cut!=r['split'] or provenance['phase']!='residual' or provenance['sources']['metadata']!=r['metadata_sha256']:
        raise ValueError('selected input/split provenance mismatch '+sid)
    arm=d['selected_training_arm']
    m={c:r['training_models'][c][arm] for c in COHORTS}
    import pool_aware_skill_contrast as skill
    eligible=skill.eligible_cards([x[0] for x in train['elite']],[x[0] for x in train['control']])
    for c in COHORTS:
        if set(eligible)!=set(m[c]['residuals']) or m[c]['optimizer']['decisions']!=len(train[c]):
            raise ValueError('training source/eligibility parity failure '+sid+'/'+c)
    return m

def params(m):
    e,o=m['elite'],m['control']
    names=e['effects'].keys()|o['effects'].keys()
    return tuple(e['context'][0]),{n:e['effects'].get(n,0.)-o['effects'].get(n,0.) for n in names}

def fit_identity(m):
    return hashlib.sha256(json.dumps(m,sort_keys=True,separators=(',',':'),allow_nan=False).encode()).hexdigest()
