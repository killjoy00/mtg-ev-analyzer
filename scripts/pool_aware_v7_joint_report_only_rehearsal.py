#!/usr/bin/env python3
"""Development-only actual retrofit rehearsal of owner decision fa1e6074.
No frozen-file mutations or validation/Traditional/production reads.
"""
import argparse
import json
from collections import defaultdict
from pathlib import Path
from unittest.mock import patch
from time import perf_counter

import numpy as np
import pool_aware_v7_joint_acceptance as a
import pool_aware_v7_joint_retrofit_preview as old
import pool_aware_v7_joint_metrics as m
import pool_aware_v7_combined as cb
import pool_aware_v7_context_stage_ab as stage
import pool_aware_skill_reviewed_validation as rv
import pool_aware_statistical_validation as stat
import pool_aware_v7_refit as refit
from pool_aware_archive import read_json,sha256

TEMP_SHA='635dac993eed20b7f4d51392d7480c21c34298e46ad8db78221a81add6f84e03'
CFG_SHA='8bf1d92117f8523737a65a7f9da9bb85408dbc718250c9251301b228fda81859'
METRICS_SHA='b27a571495e6a24111443ecc733b700548deeb62b4ee380fd7f4a6051777fa5d'
COMBINED_SHA='c91c1e4a0aa125776947294a933e4bac038580476e624df919a9371874e3c46a'

def write(path,v):
    path.parent.mkdir(parents=True,exist_ok=True)
    path.write_text(json.dumps(v,indent=2,sort_keys=True,allow_nan=False)+'\n')

def check():
    a.require(a.REPORT_ONLY_CONDITIONS=={3} and a.PROFILES_PER_DRAW==32000,'wrong owner scorer')
    a.require(sha256(m.SOURCE)==METRICS_SHA and sha256(cb.CONFIG)==COMBINED_SHA,'frozen source mismatch')

def capture(x):
    check()
    c=a.config(x.config,True)
    a.require(sha256(x.config)==CFG_SHA,'configuration changed')
    sid=x.set
    j=read_json(x.j_capture)
    a.require(j['set']==sid and j['phase']=='development' and j['validation_opened'] is False
              and j['config_sha256']==CFG_SHA and j['metrics_sha256']==METRICS_SHA and j['recipe']==c['recipe'],
              'old authenticated J capture identity')
    # Restore exactly the scratch report used by the previous certified capture.
    jp=x.j_export/'development.json'
    dev=read_json(jp)
    a.require(dev['validation_opened'] is False and dev['set']==sid
              and dev.get('top1_tie_rule','fractional')=='fractional','J source phase/tie identity')
    if 'top1_tie_rule' not in dev:
        dev['top1_tie_rule']='fractional'
        write(jp,dev)
    a.require(sha256(jp)==j['joint_sources']['report']
              and sha256(x.j_export/'draft-losses.npz')==j['joint_sources']['draft_losses']
              and sha256(x.j_export/f"holdout-probabilities-{c['recipe']['name']}.npz")==j['joint_sources']['probabilities'],
              'J source digest mismatch')
    r=read_json(x.retrofit/'retrofit-development.json')
    original=read_json(x.original/'development.json')
    a.require(r['set']==sid and r['phase']=='development' and r['validation_opened'] is False
              and original['set']==sid and original['validation_opened'] is False
              and r['split']==original['retrofit']['split']
              and r['combined_config_sha256']==original['retrofit']['combined_config_sha256']==COMBINED_SHA,
              'retrofit provenance mismatch')
    temps=a.frozen_retrofit_temperatures(x.temperatures,TEMP_SHA,COMBINED_SHA)
    audit={}
    e,o,metadata,path,prov,model,ids,_=m.development_prepare(sid,rv.frozen_prior(x.prior,sid),audit)
    del model,ids
    train,hold,split=stage.split(e,o)
    del train,e,o
    records=a.canonical((hold['elite'],hold['control']))
    del hold
    counts=dict(zip(a.COHORTS,map(len,records)))
    a.require(split==r['split'] and counts==j['decisions']
              and r['exports']['cohorts']=={'strong':counts['elite'],'ordinary':counts['control']},
              'holdout membership/cohort count mismatch')
    wanted={rr.source for rs in records for rr,_,_ in rs}
    a.require(wanted<=audit.pop('residual_ids'),'non-residual source')
    outcomes=stat.selected_outcomes(path,wanted)
    a.require(set(outcomes)<=wanted,'non-residual outcome')
    audit.update(verified=True,validation_pick_label_parses=0,validation_outcome_parses=0,
                 outcome_requested_sources=len(wanted))
    raw={}; predictions={}; parity={}
    with np.load(x.original/'draft-losses.npz',allow_pickle=False) as orig:
        for arm in cb.ARMS:
            f=x.retrofit/f'retrofit-probabilities-{arm}.npz'
            with np.load(f,allow_pickle=False) as z:
                a.require('phase' in z.files and np.all(z['phase']==1),'nondevelopment export')
            export_audit=defaultdict(int)
            p=a.export_arrays(f,records,True,export_audit)
            parity[arm]=old.loss_reproduction(records,p,orig,arm)
            parity[arm]['v6_export_parity']=dict(export_audit)
            raw[arm]=p
            predictions[arm]={a.row_key(rr,k):(rr.candidates,rr.chosen,p[id(rr)])
                              for rs in records for rr,_,k in rs}
    a.require(j['evidence_class']==original['evidence_class']==dev['evidence_class'],'evidence class mismatch')
    # Genuine development-only adapter: reconstruct combined report/bank from
    # independently authenticated actual arm probabilities, not a final report
    # or claimed final package pass. The scorer verifies both again.
    rows=m.score_bank(sid,records,raw,{k:1. for k in raw},'score-bank-v1')
    bank=x.output.parent/'development-retrofit-bank.json'
    report=x.output.parent/'development-retrofit-report.json'
    write(bank,{'set':sid,'rows':rows})
    write(report,{'protocol':cb.PROTOCOL,'set':sid,'phase':'development',
                  'validation_opened':False,'release_allowed':False,
                  'evidence_class':j['evidence_class'],'config_sha256':COMBINED_SHA,
                  'bank_sha256':sha256(bank),
                  'loss':{'elite':cb.cluster_bank(sid,'elite',a.prediction_rows(records[0],raw,'loss'))},
                  'traditional_archive':{'status':'unavailable','reason':'development only'},
                  'source_export_sha256':sha256(x.retrofit/'retrofit-development.json'),
                  'reproduction':parity})
    del raw,rows
    with patch.object(refit,'prepare',side_effect=AssertionError('archive read attempted')), \
         patch.object(refit,'traditional',side_effect=AssertionError('Traditional read attempted')), \
         patch.object(stat,'selected_outcomes',side_effect=AssertionError('outcome read attempted')):
        t=a.capture_format(sid=sid,evidence=j['evidence_class'],config_path=x.config,
            joint_folder=x.j_export,records=records,outcomes=outcomes,metadata=metadata,
            provenance=prov,retrofit_predictions=predictions,retrofit_temperatures=temps,
            output=x.output,dry_run=True,retrofit_report=report,retrofit_bank=bank,
            read_audit=audit,retrofit_temperature_sha256=TEMP_SHA)
    # Canonical per-row integer grade parity, including J and v6, with the
    # prior certified selected-recipe capture. Never rewrite its scorer hash.
    q=read_json(x.output)
    oldj=j['bank_arms'].index('J')+5
    newj=q['bank_arms'].index('J')+5
    a.require([b[:5]+[b[newj]] for b in q['bank']]==[b[:5]+[b[oldj]] for b in j['bank']],
              'J/v6 cached integer grade mismatch')
    a.require(q['scorer_sha256']==sha256(a.SOURCE) and not q['development_proxy']
              and q['validation_opened'] is False and q['decisions']==counts,'fresh actual capture identity')
    print(json.dumps({'set':sid,'scorer_sha256':q['scorer_sha256'],'reproduction':parity,
                      'actual_retrofit':True,'validation_opened':False}),flush=True)
    bank.unlink();report.unlink()

def score(x):
    check()
    a.require(sha256(x.config)==CFG_SHA,'configuration changed')
    files=list(x.input.rglob('acceptance-input.json'))
    a.require(len(files)==len(a.SETS)==31,'incomplete fresh capture count')
    reports=[read_json(p) for p in files]
    a.require({r['set'] for r in reports}==a.SETS
              and all(r['scorer_sha256']==sha256(a.SOURCE) and not r['development_proxy']
                      and r['validation_opened'] is False for r in reports),'capture provenance')
    # User-requested comparator selection, not a validation package decision.
    # Cube does not gate vs retrofit; choose the same layer's contrast arm for
    # its report-only comparisons. Never infer final package eligibility.
    selection=x.output.parent/'development-comparator-selection.json'
    write(selection,{'protocol':cb.PROTOCOL,'phase':'development','validation_opened':False,
        'release_allowed':False,'config_sha256':COMBINED_SHA,
        'purpose':'owner-requested comparator; not a retrofit package qualification',
        'recommended':'layer-on on-strong',
        'packages':{'on':{'passes':True,'arm':'on-strong','powered_cube_card_term':'contrast'},
                    'off':{'passes':False}}})
    original=m.profile_many
    timings=[]
    def timed(rows,env,arms,single=None,runs=stat.RUNS,per_draw=stat.BOOTSTRAP_RUNS):
        supplied=runs
        if x.mode=='intended-32k' and single is None:
            runs=max(runs,per_draw)
        start=perf_counter()
        result=original(rows,env,arms,single=single,runs=runs,per_draw=per_draw)
        timing={'scope':single or 'pooled','sets':sorted({r['set_id'] for r in rows}),
                'requested_runs':supplied,'generated_profiles':result.get('profiles'),
                'requested_per_draw':per_draw,'effective_per_draw':min(runs,per_draw),
                'seconds':perf_counter()-start,'status':result['status']}
        timings.append(timing);print(json.dumps({'profile_timing':timing}),flush=True)
        return result
    start=perf_counter()
    with patch.object(m,'profile_many',side_effect=timed), \
         patch.object(refit,'prepare',side_effect=AssertionError('archive read attempted')), \
         patch.object(refit,'traditional',side_effect=AssertionError('Traditional read attempted')), \
         patch.object(stat,'selected_outcomes',side_effect=AssertionError('outcome read attempted')):
        result=a.score(folder=x.input,config_path=x.config,decision_path=selection,output=x.output,dry_run=True)
    rows=result['decision_table']
    for scope in ('strict','legacy'):
        ss=[r for r in rows if r['scope']==scope]
        a.require({r['condition'] for r in ss if r['enters_decision']}=={1,2,4,5,6,'7a','7b'},
                  'unexpected gating conditions')
        a.require(all(r['status']=='BLOCKED' for r in ss if r['condition'] in ('7a','7b')),
                  'development Traditional must stay blocked')
    nongated=[r for r in rows if r['condition'] not in ('7a','7b')]
    conditional=a.decide(nongated,'on-strong','on-contrast',True)
    summary={'mode':x.mode,'scorer_sha256':sha256(a.SOURCE),'metrics_sha256':sha256(m.SOURCE),
             'config_sha256':CFG_SHA,'release_allowed':False,'validation_opened':False,
             'official_decision':result['decision'],'conditional_excluding_unmeasured_traditional':conditional,
             'decision_table':rows,'scorer_seconds':perf_counter()-start,'profile_timings':timings,
             'diagnostic_override':x.mode=='intended-32k'}
    write(x.output.parent/'runtime-and-gates.json',summary)
    print(json.dumps({k:v for k,v in summary.items() if k!='decision_table'},sort_keys=True),flush=True)

if __name__=='__main__':
    p=argparse.ArgumentParser()
    p.add_argument('--stage',choices=('capture','score'),required=True)
    p.add_argument('--set');p.add_argument('--mode',choices=('exact-commit','intended-32k'))
    for k in ('config','j_capture','j_export','retrofit','original','prior','temperatures','input','output'):
        p.add_argument('--'+k.replace('_','-'),type=Path)
    x=p.parse_args()
    (capture if x.stage=='capture' else score)(x)
