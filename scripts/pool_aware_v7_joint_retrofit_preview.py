#!/usr/bin/env python3
"""#1863: development-only preview of conditions 3/4, using immutable J captures.

The seven retrofit comparators are refit and six layer/card arms. No model
fitting, parameter selection, validation read, production access or changes
to the certified metrics/acceptance modules. Only anonymous grade banks and
aggregate Fisher-z contributions are uploaded.
"""
from __future__ import annotations

import argparse
from collections import defaultdict
import json
import math
from pathlib import Path
from unittest.mock import patch

import numpy as np

import pool_aware_v7_joint_acceptance as a
import pool_aware_v7_joint_metrics as m
import pool_aware_v7_combined_develop as cd
import pool_aware_v7_combined as cb
import pool_aware_v7_context_stage_ab as stage
import pool_aware_skill_reviewed_validation as rv
import pool_aware_skill_context_validation as ctx
import pool_aware_skill_expansion as exp
import pool_aware_statistical_validation as stat
import pool_aware_v7_refit as refit
from pool_aware_archive import read_json, sha256

PROTOCOL = 'v7-joint-retrofit-development-preview-v2'
POOLED_RAW_TOLERANCE = 1e-5  # owner-approved cross-runner reproduction standard
PRIMARY = 'on-strong'
ARMS = (PRIMARY,) + tuple(x for x in cb.ARMS if x != PRIMARY)
CFG_SHA = '8bf1d92117f8523737a65a7f9da9bb85408dbc718250c9251301b228fda81859'
METRICS_SHA = 'b27a571495e6a24111443ecc733b700548deeb62b4ee380fd7f4a6051777fa5d'
# Historical reviewed-validation counts (run 46107297635); used only for
# approximate precision scaling, never for fitting, thresholds or acceptance.
VALIDATION_STRONG = {'strict': 425364, 'legacy': 158142}
DEV_STRONG = {'strict': 173406, 'legacy': 63364}


def check_config(path):
    c = a.config(path, True)
    a.require(sha256(path) == CFG_SHA and sha256(m.SOURCE) == METRICS_SHA,
              'wrong selected recipe, Map B or certified metrics bytes')
    a.require(c['recipe']['name'] == 'J2-s1-embedding-hl14-norm'
              and c['map_b']['tau_regular'] == 1.6366536582849087
              and c['map_b']['tau_powered_cube'] == 1.749235305033113,
              'wrong recipe or grading map')
    return c


def check_j(r, sid, c):
    a.require(r['protocol'] == a.PROTOCOL and r['set'] == sid
              and r['phase'] == 'development' and r['validation_opened'] is False
              and r['release_allowed'] is False and r['config_sha256'] == CFG_SHA
              and r['metrics_sha256'] == METRICS_SHA and r['scorer_sha256'] == sha256(a.SOURCE)
              and r['recipe'] == c['recipe'] and r['read_audit']['verified'] is True
              and r['read_audit']['validation_pick_label_parses'] == 0
              and r['read_audit']['validation_outcome_parses'] == 0,
              'unverified current-recipe J capture')
    a.require(set(r['exact_cluster_parity']) == {'loss','top1'}
              and all(x['exact'] and x['draws'] == a.DRAWS for x in r['exact_cluster_parity'].values()),
              'missing native v6 cluster control')


def loss_reproduction(records, raw, old, arm):
    # Original joined artifact is sorted by source identity (join() explicitly
    # checks membership). Recreate the strong loss grid from the exported rows
    # with the original producer's per-draft function; only the pooled raw
    # loss gap gates numerical reproduction. Per-draft grid and hit gaps
    # remain visible diagnostics, not gates.
    ids, loss, n, hits = cd.per_draft([(r.source, raw[id(r)], r.chosen)
                                      for r, _, _ in records[0]])
    a.require(np.array_equal(old[arm+'__ids'],old['v6__ids'])
              and len(ids) == len(old[arm+'__ids'])
              and np.array_equal(n,old[arm+'__n'])
              and np.array_equal(n,old['v6__n']),
              'original strong draft/count mismatch '+arm)
    ref=old[arm+'__loss']
    a.require(loss.shape==ref.shape and np.isfinite(loss).all() and np.isfinite(ref).all(),
              'invalid original loss grid '+arm)
    gap=float(np.max(np.abs(loss-ref)))
    hit_gap=float(np.max(np.abs(hits-old[arm+'__hits'])))
    pooled=float((loss[:,list(cd.GRID).index(1.)].sum()-ref[:,list(cd.GRID).index(1.)].sum())/n.sum())
    a.require(np.isfinite(hits).all() and np.isfinite(old[arm+'__hits']).all()
              and np.isfinite(gap) and np.isfinite(hit_gap) and np.isfinite(pooled)
              and abs(pooled)<=POOLED_RAW_TOLERANCE,
              f'original pooled reproduction failure {arm}: max grid gap={gap}, hit gap={hit_gap}, pooled raw={pooled}')
    return {'exact_draft_counts':True,'max_per_draft_grid_gap':gap,
            'max_per_draft_hit_gap':hit_gap,'pooled_raw_gap':pooled,
            'pooled_raw_tolerance':POOLED_RAW_TOLERANCE}


def exact_outcome_pair(left,right,label):
    if left['status']=='complete' and right['status']=='complete':
        ctx.outcome_comparison([(left,right)])
        a.require(left['fisher_sums'][0]==right['fisher_sums'][0]
                  and all(x is None or y is None or x[0]==y[0] for x,y in zip(
                      left['bootstrap_fisher_sums'],right['bootstrap_fisher_sums'])),
                  'nonexact same-run v6 outcome anchor/draw '+label)


def same_runner_j(sid,c,j,records,outcomes,j_folder):
    """Do not subtract Fisher sums from different machines. Recreate J's
    outcomes from the exact authenticated selected-recipe probabilities,
    requiring the already certified integer grades to reproduce exactly."""
    arm=c['recipe']['name']
    file=j_folder/f'holdout-probabilities-{arm}.npz'
    a.require(sha256(file)==j['joint_sources']['probabilities']
              and sha256(j_folder/'draft-losses.npz')==j['joint_sources']['draft_losses'],
              'J probability or loss-bank digest mismatch')
    with np.load(file,allow_pickle=False) as z:
        a.require('phase' in z.files and np.all(z['phase']==1),'nondevelopment J export')
    q=a.export_arrays(file,records,True,defaultdict(int))
    scope=a.temp_scope(sid,j['evidence_class'])
    q={k:m.temper(v,c['temperature_exponents']['J'][scope]) for k,v in q.items()}
    exponent=1/a.tau(c,sid)
    x=m.score_bank(sid,records,{'J':q},{'J':exponent},'score-bank-v1')
    ji=j['bank_arms'].index('J')+5
    a.require(x==[b[:5]+[b[ji]] for b in j['bank']],
              'exact cached J/v6 grade bank reproduction failed')
    base=exp.outcome_study(sid,records[0]+records[1],outcomes)
    with m.reviewed_adapter(q,exponent):
        study=exp.outcome_study(sid,records[0]+records[1],outcomes)
    exact_outcome_pair(base,study,'J')
    old=j['outcomes']['J']
    a.require(study['status']==old['status'],'cached J outcome availability mismatch')
    diagnostic={'method':'same-runner recomputation from authenticated probabilities',
                'exact_cached_grade_bank':True,'exact_same_runner_native_control':True}
    if study['status']=='complete':
        # This is only a historical cross-machine reconciliation, not the
        # anchor used for paired inference. Preserve the reviewed comparator
        # tolerance for this audit; all current comparisons use exact anchors.
        ctx.outcome_comparison([(old,study)])
        a.require(len(study['bootstrap_fisher_sums'])==len(old['bootstrap_fisher_sums'])
                  and all((x is None)==(y is None) for x,y in zip(
                      study['bootstrap_fisher_sums'],old['bootstrap_fisher_sums'])),
                  'cached J outcome draw availability mismatch')
        gaps=[abs(x-y) for x,y in zip(study['fisher_sums'],old['fisher_sums'])]
        gaps.extend(abs(x-y) for p,q in zip(study['bootstrap_fisher_sums'],
                       old['bootstrap_fisher_sums']) if p is not None for x,y in zip(p,q))
        a.require(all(math.isclose(x,y,rel_tol=1e-10,abs_tol=1e-10)
                      for p,q in [(study['fisher_sums'],old['fisher_sums'])]+[
                          (p,q) for p,q in zip(study['bootstrap_fisher_sums'],
                                             old['bootstrap_fisher_sums']) if p is not None]
                      for x,y in zip(p,q)), 'cached J Fisher-z contribution mismatch')
        diagnostic['cached_j_max_abs_fisher_gap']=max(gaps,default=0.)
    return study,base,diagnostic


def capture(args):
    c=check_config(args.config)
    sid=args.set
    j=read_json(args.j_capture)
    check_j(j,sid,c)
    report=read_json(args.retrofit/'retrofit-development.json')
    original=read_json(args.original/'development.json')
    a.require(report['protocol']=='v7-joint-v1' and report['stage']=='retrofit-development-temperatures'
              and report['set']==sid and report['phase']=='development'
              and report['validation_opened'] is False and original['set']==sid
              and original['validation_opened'] is False
              and report['split']==original['retrofit']['split']
              and report['combined_config_sha256']==original['retrofit']['combined_config_sha256']
              and report['grid']==original['retrofit']['grid'],
              'retrofit development provenance mismatch')
    prior=rv.frozen_prior(args.prior,sid)
    audit={}
    e,o,metadata,path,prov,model,ids,_=m.development_prepare(sid,prior,audit)
    del model,ids
    train,hold,split=stage.split(e,o)
    del train,e,o
    records=a.canonical((hold['elite'],hold['control']))
    del hold
    a.require(split==report['split'],'retrofit split mismatch')
    counts=dict(zip(a.COHORTS,map(len,records)))
    a.require(counts==j['decisions']
              and report['exports']['cohorts']=={'strong':counts['elite'],'ordinary':counts['control']}
              and report['holdout_strong_decisions']==counts['elite'],
              'cohort count mismatch')
    a.require(j['evidence_class']==original['evidence_class'],'evidence class mismatch')
    wanted={r.source for rs in records for r,_,_ in rs}
    a.require(wanted<=audit.pop('residual_ids'),'outcome request outside residual')
    outcomes=stat.selected_outcomes(path,wanted)
    a.require(set(outcomes)<=wanted,'outcomes outside development holdout')
    audit.update(verified=True,validation_pick_label_parses=0,validation_outcome_parses=0,
                 outcome_requested_sources=len(wanted))
    bank=m.score_bank(sid,records,{}, {},'score-bank-v1')
    a.require(bank==[b[:5] for b in j['bank']],'exact native v6 grade bank mismatch')
    ji=j['bank_arms'].index('J')+5
    for b,old in zip(bank,j['bank']):
        b.append(old[ji])
    studies={}
    availability={arm: bool(arm=='refit' or report['arm_available'][arm]) for arm in ARMS}
    parity={}
    export_digests={}
    with patch.object(refit,'prepare',side_effect=AssertionError('archive read attempted')), \
         patch.object(refit,'traditional',side_effect=AssertionError('Traditional read attempted')), \
         patch.object(stat,'selected_outcomes',side_effect=AssertionError('outcome read attempted')), \
         np.load(args.original/'draft-losses.npz',allow_pickle=False) as old:
        studies['J'],native_outcome,outcome_pairing=same_runner_j(
            sid,c,j,records,outcomes,args.j_export)
        print(json.dumps({'set':sid,'outcome_pairing':outcome_pairing}),flush=True)
        for arm in ARMS:
            file=args.retrofit/f'retrofit-probabilities-{arm}.npz'
            with np.load(file,allow_pickle=False) as z:
                a.require('phase' in z.files and np.all(z['phase']==1),'nondevelopment retrofit export')
            export_audit=defaultdict(int)
            raw=a.export_arrays(file,records,True,export_audit)
            a.require(report['exports']['rows_per_arm'][arm]==sum(counts.values()),
                      'reported export row mismatch')
            parity[arm]=loss_reproduction(records,raw,old,arm)
            parity[arm]['v6_export_parity']=dict(export_audit)
            export_digests[arm]=sha256(file)
            x=m.score_bank(sid,records,{arm:raw},{arm:1.},'score-bank-v1')
            a.require([b[:5] for b in x]==[b[:5] for b in bank],
                      'exact native v6 grade parity '+arm)
            for b,row in zip(bank,x):
                b.append(row[5])
            del x
            with m.reviewed_adapter(raw,1.):
                study=exp.outcome_study(sid,records[0]+records[1],outcomes)
            exact_outcome_pair(native_outcome,study,arm)
            exact_outcome_pair(study,studies['J'],arm+' vs J')
            studies[arm]=study
            del raw
    out={'protocol':PROTOCOL,'phase':'development','validation_opened':False,
         'release_allowed':False,'set':sid,'evidence_class':j['evidence_class'],
         'config_sha256':CFG_SHA,'metrics_sha256':METRICS_SHA,
         'j_capture_sha256':sha256(args.j_capture),'retrofit_report_sha256':sha256(args.retrofit/'retrofit-development.json'),
         'original_loss_sha256':sha256(args.original/'draft-losses.npz'),
         'export_sha256':export_digests,'reproduction':parity,'read_audit':audit,
         'decisions':counts,'drafts':{k:len({r.source for r,_,_ in rs}) for k,rs in zip(a.COHORTS,records)},
         'arm_available':availability,'bank_arms':['J',*ARMS],'bank':bank,'outcomes':studies,
         'outcome_pairing':outcome_pairing}
    args.output.parent.mkdir(parents=True,exist_ok=True)
    exp.write(args.output,out)
    print(json.dumps({k:out[k] for k in ('set','phase','validation_opened','decisions','drafts','arm_available','reproduction')},sort_keys=True),flush=True)


def pool(args):
    c=check_config(args.config)
    rs={}
    for p in sorted(args.input.rglob('retrofit-preview.json')):
        r=read_json(p);sid=r['set']
        a.require(sid in a.SETS and sid not in rs and r['protocol']==PROTOCOL
                  and r['phase']=='development' and r['validation_opened'] is False
                  and r['release_allowed'] is False and r['config_sha256']==CFG_SHA
                  and r['metrics_sha256']==METRICS_SHA and r['read_audit']['verified']
                  and r['read_audit']['validation_pick_label_parses']==0
                  and r['read_audit']['validation_outcome_parses']==0
                  and set(r['reproduction'])==set(ARMS)
                  and all(x['exact_draft_counts'] is True and x['pooled_raw_tolerance']==POOLED_RAW_TOLERANCE
                          and np.isfinite(x['max_per_draft_grid_gap']) and np.isfinite(x['max_per_draft_hit_gap'])
                          and np.isfinite(x['pooled_raw_gap']) and abs(x['pooled_raw_gap'])<=POOLED_RAW_TOLERANCE
                          for x in r['reproduction'].values()),
                  'incomplete capture provenance or reproduction parity failure')
        # Both recovered captures and successful original captures must
        # retain exact v6 anchors for every paired outcome comparison.
        for arm in ARMS:
            exact_outcome_pair(r['outcomes'][arm],r['outcomes']['J'],sid+' '+arm)
        rs[sid]=r
    a.require(set(rs)==a.SETS,'all 31 formats required')
    scope=args.scope
    selected=[r for s,r in sorted(rs.items()) if s not in a.SELECTABLE and a.temp_scope(s,r['evidence_class'])==scope]
    a.require(sum(r['decisions']['elite'] for r in selected)==DEV_STRONG[scope],'development scope count mismatch')
    missing={arm:[r['set'] for r in selected if not r['arm_available'][arm]] for arm in ARMS}
    avail=[arm for arm in ARMS if not missing[arm]]
    a.require(PRIMARY in avail,'primary comparator unavailable')
    # All arms share exactly the same reviewed profile sampling and source
    # resampling sequence; simulate() draws rows before visiting model scores.
    names=['J',*avail,'v6-control']
    rows=[]
    for r in selected:
        for b in r['bank']:
            y=b[:5]+[b[5+r['bank_arms'].index(k)] for k in names[:-1]]+[b[4]]
            rows.extend(m.simulation_rows(r['set'],[y],names))
    p=m.profile_many(rows,'mixed',names,runs=10000,per_draw=2000)
    a.require(p['status']=='measured','reviewed eight-pick profile unavailable')
    a.require(p['point']['v6']==p['point']['v6-control']
              and all(x is None or x['v6']==x['v6-control'] for x in p['bootstrap']),
              'nonexact native v6 profile control')
    comparisons=[]
    for arm in ARMS:
        if arm not in avail:
            comparisons.append({'arm':arm,'role':'primary' if arm==PRIMARY else 'report-only',
                                'status':'unavailable','unavailable_formats':missing[arm]})
            continue
        samples=[x['J']-x[arm] for x in p['bootstrap'] if x is not None]
        a.require(len(samples)>=.9*a.DRAWS,'insufficient profile draws')
        auc={'value':p['point']['J'],'reference':p['point'][arm],
             'delta':p['point']['J']-p['point'][arm],
             'ci95':np.quantile(samples,[.025,.975]).tolist(),'draws':len(samples)}
        corr=a.outcome_pair(selected,arm)
        if corr is not None:
            paired=ctx.outcome_comparison([(r['outcomes'][arm],r['outcomes']['J']) for r in selected])
            corr['eligible_drafts']=paired['drafts']
            corr['strata']=paired['strata']
        for metric in (auc,corr):
            if metric and metric.get('ci95'):
                lo,hi=metric['ci95'];w=(hi-lo)/2
                metric['half_width95']=w
                metric['projected_validation_half_width95_strong_pick_proxy']=w*(DEV_STRONG[scope]/VALIDATION_STRONG[scope])**.5
        comparisons.append({'arm':arm,'role':'primary' if arm==PRIMARY else 'report-only',
                            'condition3':a.gate(3,scope,auc,-.002,'lower_ge','J minus retrofit eight-pick AUC'),
                            'condition4':a.gate(4,scope,corr,-.001,'lower_ge','J minus retrofit within-skill r')})
    result={'protocol':PROTOCOL,'phase':'development','validation_opened':False,'release_allowed':False,
            'scope':scope,'recipe':c['recipe'],'config_sha256':CFG_SHA,'primary':PRIMARY,
            'formats':[r['set'] for r in selected],'all_format_captures':len(rs),
            'development_strong_picks':DEV_STRONG[scope],'historical_validation_strong_picks':VALIDATION_STRONG[scope],
            'precision_note':'Projected widths use strong-pick ratio, comparable paired variance and coverage; fixed profile simulation can limit shrinkage.',
            'reproduction_tolerance':POOLED_RAW_TOLERANCE,
            'outcome_pairing_by_format':{s:r.get('outcome_pairing',{'method':'original capture; exact cross-run anchor verified'}) for s,r in rs.items()},
            'reproduction_maxima':{arm:{'max_abs_pooled_raw_gap':max(abs(r['reproduction'][arm]['pooled_raw_gap']) for r in rs.values()),
                                        'max_per_draft_grid_gap':max(r['reproduction'][arm]['max_per_draft_grid_gap'] for r in rs.values()),
                                        'max_per_draft_hit_gap':max(r['reproduction'][arm]['max_per_draft_hit_gap'] for r in rs.values())} for arm in ARMS},
            'comparisons':comparisons}
    args.output.parent.mkdir(parents=True,exist_ok=True)
    exp.write(args.output,result)
    print(json.dumps(result,indent=2,sort_keys=True),flush=True)


def main():
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument('--stage',choices=('capture','pool'),required=True)
    p.add_argument('--config',type=Path,required=True)
    p.add_argument('--output',type=Path,required=True)
    p.add_argument('--set')
    p.add_argument('--scope',choices=('strict','legacy'))
    for name in ('j_capture','j_export','retrofit','original','prior','input'):
        p.add_argument('--'+name.replace('_','-'),type=Path)
    args=p.parse_args()
    (capture if args.stage=='capture' else pool)(args)


if __name__=='__main__':
    main()
