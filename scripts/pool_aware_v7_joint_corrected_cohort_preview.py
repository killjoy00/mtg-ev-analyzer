#!/usr/bin/env python3
"""#1863 C3 cohort-corrected preview of conditions 3/4, actual on-strong.

Uses only authenticated development exports and the audited residual holdout.
Capture both arms on one runner with the same strong grading standard; pool
with the exact committed acceptance scorer. No configuration or model changes.
"""
import argparse
from collections import defaultdict
from pathlib import Path
from time import perf_counter
from unittest.mock import patch
import json

import numpy as np

import pool_aware_v7_joint_acceptance as a
import pool_aware_v7_joint_metrics as m
import pool_aware_v7_joint_retrofit_preview as previous
import pool_aware_skill_context_validation as ctx
import pool_aware_skill_expansion as exp
import pool_aware_v7_refit as refit
import pool_aware_skill_reviewed_validation as rv
import pool_aware_statistical_validation as stat
import pool_aware_v7_context_stage_ab as stage
from pool_aware_archive import read_json, sha256

PROTOCOL='v7-joint-c3-cohort-corrected-preview-v1'
ARM='on-strong'
CFG_SHA='8bf1d92117f8523737a65a7f9da9bb85408dbc718250c9251301b228fda81859'
METRICS_SHA='b27a571495e6a24111443ecc733b700548deeb62b4ee380fd7f4a6051777fa5d'
SCORER_BLOB='357100fc9eef32d8f772a403168bc26bdf2b158b'
COMBINED_SHA='c91c1e4a0aa125776947294a933e4bac038580476e624df919a9371874e3c46a'
J_RUN=46787067198
J_COMMIT='9adc57b0bbe74f88ff3ff11393a48c1ae34744f5'
SCORER_COMMIT='35f8c87cfa8e879279d89217020a974627ce3952'

def check(path):
    c=a.config(path,True)
    a.require(sha256(path)==CFG_SHA and sha256(m.SOURCE)==METRICS_SHA,'pinned config/metrics changed')
    import hashlib
    src=a.SOURCE.read_bytes()
    blob=hashlib.sha1(('blob %d\0'%len(src)).encode()+src).hexdigest()
    a.require(blob==SCORER_BLOB and a.REPORT_ONLY_CONDITIONS=={3} and a.PROFILES_PER_DRAW==32000,
              'wrong committed scorer')
    a.require(a.EXPECTED_WITHOUT_OUTCOMES=={'fra','hob','ktk','tmt','hbg','pio'},'outcome coverage rule changed')
    return c

def write(path,v):
    path.parent.mkdir(parents=True,exist_ok=True)
    path.write_text(json.dumps(v,indent=2,sort_keys=True,allow_nan=False)+'\n')

def capture(x):
    c=check(x.config)
    sid=x.set
    arm=c['recipe']['name']
    dev=read_json(x.j_export/'development.json')
    old=read_json(x.j_capture)
    r=read_json(x.retrofit/'retrofit-development.json')
    orig=read_json(x.original/'development.json')
    a.require(dev['protocol']=='v7-joint-v1' and dev['set']==sid and dev['validation_opened'] is False
              and dev['combined_round']['fixed_selection']==c['embedding_selection'][sid]
              and dev['arms'][arm]['fit']['converged']
              and abs(dev['reproduction']['pooled_raw_gap'])<=1e-6,'new J export identity/reproduction')
    e=dev['arms'][arm]['embedding']
    sel=c['embedding_selection'][sid]
    a.require(e['rank']==sel['rank'] and float(e['ridge'])==float(sel['ridge']),'frozen J rank/ridge mismatch')
    a.require(old['set']==sid and old['phase']=='development' and old['validation_opened'] is False
              and old['recipe']==c['recipe'] and old['metrics_sha256']==METRICS_SHA
              and old['config_sha256']==CFG_SHA and old['read_audit']['verified'] is True,
              'old native-control capture identity')
    a.require(dev['evidence_class']==old['evidence_class']==orig['evidence_class']
              and r['set']==orig['set']==sid and r['phase']=='development'
              and r['validation_opened'] is False and orig['validation_opened'] is False
              and r['combined_config_sha256']==orig['retrofit']['combined_config_sha256']==COMBINED_SHA
              and r['split']==orig['retrofit']['split'] and r['arm_available'][ARM],
              'retrofit export identity/availability')
    # Historical producer uses fractional tied leaders; annotate scratch
    # report if the inherited round-5b JSON does not already say so.
    jp=x.j_export/'development.json'
    digest_before=sha256(jp)
    a.require(dev.get('top1_tie_rule','fractional')=='fractional','producer tie convention')
    if 'top1_tie_rule' not in dev:
        dev['top1_tie_rule']='fractional'
        write(jp,dev)
    jfile=x.j_export/f'holdout-probabilities-{arm}.npz'
    retrofile=x.retrofit/f'retrofit-probabilities-{ARM}.npz'
    for f in (jfile,retrofile):
        with np.load(f,allow_pickle=False) as z:
            a.require('phase' in z.files and np.all(z['phase']==1),'nondevelopment export')
    audit={}
    elite,ordinary,metadata,path,prov,model,ids,_=m.development_prepare(sid,rv.frozen_prior(x.prior,sid),audit)
    del model,ids
    train,hold,split=stage.split(elite,ordinary)
    del train,elite,ordinary
    records=a.canonical((hold['elite'],hold['control']))
    del hold
    counts=dict(zip(a.COHORTS,map(len,records)))
    a.require(counts==old['decisions'] and split==r['split']
              and r['exports']['cohorts']=={'strong':counts['elite'],'ordinary':counts['control']},
              'residual cohort counts/split mismatch')
    wanted={rr.source for rs in records for rr,_,_ in rs}
    a.require(wanted<=audit.pop('residual_ids'),'non-residual outcome request')
    outcomes=stat.selected_outcomes(path,wanted)
    a.require(set(outcomes)<=wanted,'non-residual outcome returned')
    audit.update(verified=True,validation_pick_label_parses=0,validation_outcome_parses=0,
                 outcome_requested_sources=len(wanted))
    # The committed scorer verifies row identity, candidates, chosen label,
    # native v6 probability, strong NLL grid totals and producer top-1.
    with patch.object(refit,'prepare',side_effect=AssertionError('archive read attempted')), \
         patch.object(refit,'traditional',side_effect=AssertionError('Traditional read attempted')), \
         patch.object(stat,'selected_outcomes',side_effect=AssertionError('outcome read attempted')):
        q,p,ja,source=a.read_joint(x.j_export,c,sid,dev['evidence_class'],True,records)
        ra=defaultdict(int)
        raw=a.export_arrays(retrofile,records,True,ra)
        with np.load(x.original/'draft-losses.npz',allow_pickle=False) as z:
            parity=previous.loss_reproduction(records,raw,z,ARM)
        scope=a.temp_scope(sid,dev['evidence_class'])
        q={k:m.temper(v,c['temperature_exponents']['J'][scope]) for k,v in q.items()}
        exponent=1/a.tau(c,sid)
        bank=m.score_bank(sid,records,{'J':q,ARM:raw},{'J':exponent,ARM:1.},'score-bank-v1')
        a.require([b[:5] for b in bank]==[b[:5] for b in old['bank']],
                  'nonexact native v6 grade bank or anonymous row identity')
        j_index=5+old['bank_arms'].index('J')
        changes={k:{'rows':0,'changed':0,'signed_grade_sum':0,'max_abs_grade_change':0} for k in a.COHORTS}
        for b,o in zip(bank,old['bank']):
            x0=changes[b[0]]; d=b[5]-o[j_index]
            x0['rows']+=1; x0['changed']+=int(d!=0);x0['signed_grade_sum']+=d
            x0['max_abs_grade_change']=max(x0['max_abs_grade_change'],abs(d))
        rows=records[0]+records[1]
        native=exp.outcome_study(sid,rows,outcomes)
        with m.reviewed_adapter(q,exponent):
            jstudy=exp.outcome_study(sid,rows,outcomes)
        with m.reviewed_adapter(raw,1.):
            rstudy=exp.outcome_study(sid,rows,outcomes)
        for s,t,label in [(native,jstudy,'J'),(native,rstudy,ARM),(jstudy,rstudy,'J vs '+ARM)]:
            previous.exact_outcome_pair(s,t,label)
            if s['status']=='complete' and t['status']=='complete':
                a.require(len(s['bootstrap_fisher_sums'])==len(t['bootstrap_fisher_sums'])
                          and all((u is None)==(v is None) for u,v in zip(s['bootstrap_fisher_sums'],t['bootstrap_fisher_sums'])),
                          'same-run outcome availability mismatch '+label)
    out={'protocol':PROTOCOL,'phase':'development','validation_opened':False,'release_allowed':False,
         'set':sid,'evidence_class':dev['evidence_class'],'recipe':c['recipe'],'config_sha256':CFG_SHA,
         'metrics_sha256':METRICS_SHA,'scorer_sha256':sha256(a.SOURCE),'scorer_commit':SCORER_COMMIT,
         'j_export_run':J_RUN,'j_export_commit':J_COMMIT,'j_original_report_sha256':digest_before,
         'joint_sources':source,'j_frozen_selection':sel,'j_reproduction':dev['reproduction'],
         'j_native_v6_parity':ja,'retrofit_native_v6_parity':dict(ra),
         'retrofit_probability_sha256':sha256(retrofile),'retrofit_reproduction':parity,
         'read_audit':audit,'decisions':counts,'grade_changes_vs_superseded_capture':changes,
         'bank_arms':['J',ARM],'bank':bank,'outcomes':{'J':jstudy,ARM:rstudy}}
    write(x.output,out)
    print(json.dumps({k:v for k,v in out.items() if k not in ('bank','outcomes')},sort_keys=True),flush=True)

def pool(x):
    c=check(x.config)
    reports={}
    for p in sorted(x.input.rglob('corrected-preview.json')):
        r=read_json(p);sid=r['set']
        a.require(sid in a.SETS and sid not in reports and r['protocol']==PROTOCOL
                  and r['phase']=='development' and r['validation_opened'] is False
                  and r['release_allowed'] is False and r['scorer_sha256']==sha256(a.SOURCE)
                  and r['config_sha256']==CFG_SHA and r['metrics_sha256']==METRICS_SHA
                  and r['j_export_run']==J_RUN and r['j_frozen_selection']==c['embedding_selection'][sid]
                  and r['read_audit']['verified'] is True
                  and r['read_audit']['validation_pick_label_parses']==r['read_audit']['validation_outcome_parses']==0
                  and abs(r['j_reproduction']['pooled_raw_gap'])<=1e-6
                  and r['retrofit_reproduction']['exact_draft_counts']
                  and abs(r['retrofit_reproduction']['pooled_raw_gap'])<=1e-5,'invalid capture')
        previous.exact_outcome_pair(r['outcomes']['J'],r['outcomes'][ARM],sid)
        reports[sid]=r
    a.require(set(reports)==a.SETS,'all 31 required')
    selected=[r for sid,r in sorted(reports.items()) if sid not in a.SELECTABLE and a.temp_scope(sid,r['evidence_class'])==x.scope]
    a.require(sum(r['decisions']['elite'] for r in selected)==previous.DEV_STRONG[x.scope],'strong decision count')
    missing=[r['set'] for r in selected if any(r['outcomes'][k]['status']!='complete' for k in ('J',ARM))]
    corr=a.outcome_pair(selected,ARM)
    gate4=a.gate(4,x.scope,corr,-.001,'lower_ge','J minus retrofit within-skill r')
    start=perf_counter()
    auc=a.profile_pair(selected,ARM,x.scope)
    elapsed=perf_counter()-start
    gate3=a.gate(3,x.scope,auc,-.002,'lower_ge','J minus retrofit eight-pick AUC')
    a.require(gate3['enters_decision'] is False and gate4['enters_decision'] is True,'wrong gate roles')
    changes={k:{f:sum(r['grade_changes_vs_superseded_capture'][k][f] for r in selected) for f in ('rows','changed','signed_grade_sum')} for k in a.COHORTS}
    for g in (gate3,gate4):
        v=g['metric']
        if v and v.get('ci95'):
            lo,hi=v['ci95'];v['half_width95']=(hi-lo)/2
            v['projected_validation_half_width95_strong_pick_proxy']=(hi-lo)/2*(previous.DEV_STRONG[x.scope]/previous.VALIDATION_STRONG[x.scope])**.5
    if corr:
        matched=ctx.outcome_comparison([(r['outcomes'][ARM],r['outcomes']['J']) for r in selected])
        corr['eligible_drafts']=matched['drafts'];corr['strata']=matched['strata']
    out={'protocol':PROTOCOL,'phase':'development','validation_opened':False,'release_allowed':False,
         'scope':x.scope,'scorer_commit':SCORER_COMMIT,'scorer_sha256':sha256(a.SOURCE),'metrics_sha256':METRICS_SHA,
         'config_sha256':CFG_SHA,'recipe':c['recipe'],'j_export_run':J_RUN,'retrofit_export_runs':[46705214498,46727998979],
         'all_format_captures':len(reports),'formats':[r['set'] for r in selected],
         'actual_comparator':ARM,'profiles_per_draw':a.PROFILES_PER_DRAW,'generated_profiles':max(10000,a.PROFILES_PER_DRAW),
         'profile_seconds':elapsed,'condition3':gate3,'condition4':gate4,
         'formats_without_outcomes':missing,'unexpected_outcome_gaps':sorted(set(missing)-a.EXPECTED_WITHOUT_OUTCOMES),
         'grade_changes_vs_superseded_capture':changes,'max_abs_j_pooled_raw_gap':max(abs(r['j_reproduction']['pooled_raw_gap']) for r in reports.values()),
         'max_abs_retrofit_pooled_raw_gap':max(abs(r['retrofit_reproduction']['pooled_raw_gap']) for r in reports.values()),
         'precision_note':'Simple pick-count scaling is approximate; Monte Carlo variance need not shrink with source count. Prior AUC estimates and variance decomposition used the superseded scoring.'}
    write(x.output,out)
    print(json.dumps(out,indent=2,sort_keys=True),flush=True)

if __name__=='__main__':
    p=argparse.ArgumentParser()
    p.add_argument('--stage',choices=('capture','pool'),required=True)
    p.add_argument('--set');p.add_argument('--scope',choices=('strict','legacy'))
    for k in ('config','j_capture','j_export','retrofit','original','prior','input','output'):
        p.add_argument('--'+k.replace('_','-'),type=Path)
    x=p.parse_args()
    (capture if x.stage=='capture' else pool)(x)
