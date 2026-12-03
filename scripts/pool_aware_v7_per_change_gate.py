#!/usr/bin/env python3
"""#1863 owner-predeclared per-change gate, residual 70/30 only.
Use the existing A+B zero-rarity fit, not a refit of a scoring ablation.
Original gold diagnostic cohort, strata, pick limits, bootstrap and seeds.
"""
import argparse
import hashlib
import json
import math
from pathlib import Path
from types import SimpleNamespace

import numpy as np
import pool_aware_gold_second_color_diagnostic as gold
import pool_aware_v7_context_stage_ab as stage
import pool_aware_v7_rarity_shrinkage_ab as rarity
import pool_aware_v7_second_color_ab as ab
import pool_aware_v7_second_color_switches as switches
import pool_aware_skill_expansion as exp
import pool_aware_skill_contrast as skill
import pool_aware_skill_reviewed_validation as reviewed
import pool_aware_v7_refit as refit
import pool_aware_mana_final as mana
from pool_aware_archive import read_json, sha256

PROTOCOL='v7-owner-per-change-gate-residual-v1'
PREDECLARATION='https://github.com/killjoy00/mtg-ev-analyzer/issues/1863#issuecomment-7248410739'
PRIOR_RUN=46202497571
PRIOR_HEAD='f4bebb9d85216f010ed50a8e49053f48707ea23a'
ARMS=('A+B','A-only','B-only')
A_BOUNDS={'k2/single-X':(.90,1.10),'k3plus/single-X':(.90,1.10),
          'k1_gold_MX/single-X':(.90,1.15),'k1_mono_X/single-X':(.90,1.15)}
B_CELL='k1_other_multicolor/single-X'

def digest(obj):
    return hashlib.sha256(json.dumps(obj,sort_keys=True,separators=(',',':'),allow_nan=False).encode()).hexdigest()

def baseline(sid,train,test,rules,reference,retained,prov):
    cards=skill.eligible_cards(*[[r for r,_,_ in train[c]] for c in stage.COHORTS])
    penalty=skill.CARD_PRIOR/min(len(train[c]) for c in stage.COHORTS)
    if len(cards)!=reference['eligible_cards'] or penalty!=reference['card_penalty']:
        raise ValueError('training eligibility or penalty mismatch')
    models={}
    source={'type':'reconstructed frozen training-only baseline'}
    if retained is not None:
        r=read_json(retained)
        expected={'protocol':rarity.PROTOCOL,'phase':'residual','set':sid,
                  'release_allowed':False,'code_sha256':sha256(Path(rarity.__file__)),
                  'stage_run':rarity.STAGE_RUN,'stage_decision_sha256':rarity.STAGE_SHA,
                  'feature_sha256':rarity.FEATURE_SHA,'split_registry_sha256':rarity.SPLIT_SHA,
                  'context_structure':'single','split':reference['split'],
                  'card_penalty':penalty,'eligible_cards':len(cards),
                  'rarity_snapshot_sha256':rarity.SNAPSHOT_SHA,
                  'metadata_sha256':prov['sources']['metadata'],'training_only_model_artifact':True}
        for k,v in expected.items():
            if r.get(k)!=v:raise ValueError('retained rarity baseline identity: '+k)
        # Access ONLY the existing training-side zero arm. No comparison metrics.
        for c in stage.COHORTS:
            z=r['training_models'][c]['zero']
            if len(z['context'])!=1 or any(z['means'].values()) or z['effects']!=z['residuals']:
                raise ValueError('not a fixed zero-shrinkage fit')
            models[c]=(z['context'][0],z['effects'],z['optimizer'])
        source={'type':'existing rarity zero training model','run_id':PRIOR_RUN,
                'head_sha':PRIOR_HEAD,'report_sha256':sha256(retained)}
    else:
        for c in stage.COHORTS:
            models[c]=stage.stage_fit(stage.features(train[c],rules),cards,penalty,stages=1)
    fit_ids={}
    for c,(context,effects,optimizer) in models.items():
        ref=reference['coefficients'][c]['single']
        if (set(effects)!=set(cards) or len(context)!=7 or
            optimizer['decisions']!=len(train[c]) or not optimizer['converged'] or
            not np.allclose(context,ref['context'],rtol=1e-9,atol=1e-9)):
            raise ValueError('zero fit parity failure '+c)
        actual=digest((context,effects,optimizer))
        fit_ids[c]={'fit_sha256':actual,'stage_fit_sha256':ref['fit_sha256'],
                    'byte_identical_to_stage':actual==ref['fit_sha256']}
    ctx=models['elite'][0]
    contrast={k:models['elite'][1][k]-models['control'][1][k] for k in cards}
    # Reconstructed fits must match the previous stage baseline's holdout
    # likelihood if numerical runner differences prevent byte parity.
    if retained is None and not all(x['byte_identical_to_stage'] for x in fit_ids.values()):
        for c in stage.COHORTS:
            total=math.fsum(-math.log(stage.probabilities(r,p,k,rules,ctx,contrast)[r.chosen])
                            for r,p,k in test[c])
            if not math.isclose(total/len(test[c]),reference['cohorts'][c]['summary']['single_log_loss'],
                                rel_tol=1e-9,abs_tol=1e-9):
                raise ValueError('reconstructed zero fit raw-loss parity failure '+c)
    return (ctx,contrast),source,fit_ids

def score(sid,records,metadata,fit,arm):
    # The original diagnostic's entire aggregation and bootstrap implementation
    # is invoked unmodified. Only its fitted parameter/application adapter varies.
    if arm=='A+B':
        apply=ab.apply
    else:
        switches.configure(arm=='A-only',arm=='B-only')
        apply=switches.apply
    old=gold.final
    try:
        gold.final=SimpleNamespace(parameters=lambda f:f,apply=apply)
        return gold.cohort(sid,records,metadata,fit)
    finally:
        gold.final=old
        switches.configure(True,True)

def measure(sid,prior_folder,stage_path,retained,output):
    decision=rarity.stage_input(stage_path)
    reference=decision['formats'][sid]
    prior=reviewed.frozen_prior(prior_folder,sid)
    e,o,metadata,_,prov,_,_,_=refit.prepare(sid,exp.directory(sid)/'manifest.json',prior,'residual')
    if prov['phase']!='residual' or any(len(rs)!=prior['fit'][c]['decisions'] for c,rs in zip(stage.COHORTS,(e,o))):
        raise ValueError('residual cohort mismatch')
    train,test,split=stage.split(e,o)
    if split!=reference['split'] or prov!=reference['provenance']:
        raise ValueError('locked split/source mismatch')
    fit,source,fit_ids=baseline(sid,train,test,mana.index(metadata),reference,retained,prov)
    variants={}
    for arm in ARMS:
        variants[arm]={c:score(sid,test[c],metadata,fit,arm) for c in stage.COHORTS}
    for c in stage.COHORTS:
        a=variants['A+B'][c]
        for arm in ARMS[1:]:
            b=variants[arm][c]
            if (a['drafts']!=b['drafts'] or a['decisions']!=b['decisions'] or
                not np.array_equal(np.array(a['totals'])[:,:4],np.array(b['totals'])[:,:4]) or
                not np.array_equal(np.array(a['bootstrap'])[:,:,:4],np.array(b['bootstrap'])[:,:,:4])):
                raise ValueError('single-change scoring changed strata, rows, or bootstrap draws')
    report={'protocol':PROTOCOL,'phase':'residual','partition':'last_30_percent','set':sid,
            'split':split,'split_registry_sha256':rarity.SPLIT_SHA,'stage_report_sha256':rarity.STAGE_SHA,
            'feature_sha256':rarity.FEATURE_SHA,'switches_sha256':sha256(Path(switches.__file__)),
            'diagnostic_sha256':sha256(Path(gold.__file__)),'runner_sha256':sha256(Path(__file__)),
            'draws':gold.DRAWS,'seed':gold.seed(sid),'evidence_class':reference['evidence_class'],
            'baseline_source':source,'fits':fit_ids,'variants':variants,'release_allowed':False}
    exp.write(output,report)
    print(json.dumps({'set':sid,'baseline_source':source,'fits':fit_ids,
                      'status':'all three variants measured; no per-format selection'}),flush=True)

def criteria(cells,change):
    bounds=A_BOUNDS if change=='A' else {B_CELL:(.85,None)}
    result={}
    for key,(lo,hi) in bounds.items():
        value=cells[key]['final']['O/E']
        available=value is not None and math.isfinite(value)
        result[key]={'value':value,'min':lo,'max':hi,'available':available,
                     'pass':bool(available and value>=lo and (hi is None or value<=hi))}
    return result

def decide(tables):
    first={c:criteria(tables['A+B']['cells'],c) for c in ('A','B')}
    result={'initial_ab':first,'recheck':None,'survivors':None}
    if not all(x['available'] for m in first.values() for x in m.values()):
        return {**result,'status':'blocked_missing_required_point_estimate'}
    passed={c:all(x['pass'] for x in m.values()) for c,m in first.items()}
    if passed['A']!=passed['B']:
        keep='A' if passed['A'] else 'B'
        checks=criteria(tables[keep+'-only']['cells'],keep)
        result['recheck']={'variant':keep+'-only','change':keep,'criteria':checks}
        if not all(x['available'] for x in checks.values()):
            return {**result,'status':'blocked_missing_required_point_estimate'}
        passed[keep]=all(x['pass'] for x in checks.values())
    return {**result,'status':'decided','survivors':passed}

def aggregate(folder,output,summary,stage_path):
    stage_result=rarity.stage_input(stage_path)
    reports={}
    for p in sorted(folder.rglob('per-change-report.json')):
        r=read_json(p);sid=r['set']
        expected={'protocol':PROTOCOL,'phase':'residual','partition':'last_30_percent',
                  'split_registry_sha256':rarity.SPLIT_SHA,'stage_report_sha256':rarity.STAGE_SHA,
                  'feature_sha256':rarity.FEATURE_SHA,'switches_sha256':sha256(Path(switches.__file__)),
                  'diagnostic_sha256':sha256(Path(gold.__file__)),'runner_sha256':sha256(Path(__file__)),
                  'draws':gold.DRAWS,'seed':gold.seed(sid),'release_allowed':False}
        if sid in reports or sid not in exp.SETS or any(r.get(k)!=v for k,v in expected.items()):
            raise ValueError('incompatible gate report '+sid)
        if (r['split']!=stage_result['formats'][sid]['split'] or
            r['evidence_class']!=stage_result['formats'][sid]['evidence_class'] or set(r['variants'])!=set(ARMS)):
            raise ValueError('gate report split or variant identity mismatch '+sid)
        reports[sid]=r
    if set(reports)!=set(exp.SETS):raise ValueError('gate needs all 31 formats')
    groups={'Strict':[s for s,r in sorted(reports.items()) if s!='powered-cube' and r['evidence_class']=='strict_game_time'],
            'Legacy':[s for s,r in sorted(reports.items()) if s!='powered-cube' and r['evidence_class']=='source_draft_disjoint_only'],
            'Powered Cube':['powered-cube']}
    if [len(v) for v in groups.values()]!=[22,8,1]:raise ValueError('scope mismatch')
    tables={scope:{arm:gold.pooled([{'cohorts':reports[s]['variants'][arm]} for s in ids])
                   for arm in ARMS} for scope,ids in groups.items()}
    decision=decide({arm:tables['Strict'][arm]['elite'] for arm in ARMS})
    result={'protocol':PROTOCOL,'predeclaration':PREDECLARATION,'phase':'residual',
            'partition':'last_30_percent','release_allowed':False,'draws':gold.DRAWS,
            'split_registry_sha256':rarity.SPLIT_SHA,'stage_report_sha256':rarity.STAGE_SHA,
            'feature_sha256':rarity.FEATURE_SHA,'switches_sha256':sha256(Path(switches.__file__)),
            'runner_sha256':sha256(Path(__file__)),'diagnostic_sha256':sha256(Path(gold.__file__)),
            'groups':groups,'tables':tables,'decision':decision,
            'format_fit_identities':{s:{'baseline_source':r['baseline_source'],'fits':r['fits'],
                                        'split':r['split']} for s,r in sorted(reports.items())}}
    exp.write(output,result)
    def fmt(n):return 'NA' if n is None else f'{n:.6f}'
    lines=['# Owner-predeclared per-change residual holdout gate','',
           'Only point estimates decide; intervals are original 400 paired whole-draft bootstrap draws.',
           'All three arms reuse the same A+B zero-rarity coefficients; no single-change refit.',
           'Step 0: no documented prior inspection of these A+B diagnostic strata. '+PREDECLARATION,
           '', 'Decision: '+json.dumps(decision,sort_keys=True)]
    for scope,arms in tables.items():
        for arm,cohorts in arms.items():
            for c,table in cohorts.items():
                lines+=['',f'## {scope} / {arm} / {c} — {table["drafts"]} drafts, {table["decisions"]} eligible picks','',
                        '| Cell | Offers | Decisions | O | E | O/E | 95% CI | Valid draws |',
                        '|---|---:|---:|---:|---:|---:|---|---:|']
                for key,x in table['cells'].items():
                    f=x['final'];ci=f['interval']
                    lines.append(f'| {key} | {x["offers"]} | {x["decisions"]} | {x["O"]} | {fmt(f["E"])} | {fmt(f["O/E"])} | '+('NA' if ci is None else '['+', '.join(map(fmt,ci))+']')+f' | {f["valid_draws"]} |')
    summary.parent.mkdir(parents=True,exist_ok=True)
    summary.write_text('\n'.join(lines)+'\n',encoding='utf8')
    print(json.dumps({'decision':decision,'groups':{k:len(v) for k,v in groups.items()}},allow_nan=False),flush=True)
    if decision['status']!='decided':raise ValueError('missing required evidence; no downstream selection')

def self_test():
    gold.self_test()
    ab.self_test()
    def cell(x):return {'final':{'O/E':x}}
    def table(a=1.,b=.9):
        return {'cells':{**{k:cell(a) for k in A_BOUNDS},B_CELL:cell(b)}}
    t={arm:table() for arm in ARMS}
    assert decide(t)['survivors']=={'A':True,'B':True}
    t['A+B']=table(a=.9,b=.84);t['A-only']=table(a=1.101)
    assert decide(t)['survivors']=={'A':False,'B':False}
    t['A-only']=table(a=1.10)
    assert decide(t)['survivors']=={'A':True,'B':False}
    t['A+B']=table(a=1.101,b=.85);t['B-only']=table(b=.85)
    assert decide(t)['survivors']=={'A':False,'B':True}
    t['B-only']=table(b=.849999)
    assert decide(t)['survivors']=={'A':False,'B':False}
    t['A+B']=table(a=1.101,b=.849999)
    assert decide(t)['recheck'] is None
    t['A+B']['cells'][B_CELL]=cell(None)
    assert decide(t)['status'].startswith('blocked')
    def spell(cost):return dict(layout='normal',mana_cost=cost,type_line='Creature',oracle_text='')
    meta={'w':spell('{W}'),'ub':spell('{U}{B}'),'u':spell('{U}'),'missing':None}
    rules=mana.index(meta);pool=('w',)*5+('ub',);names=('w','u','missing');q=(.5,.3,.2)
    orig=ab.extract(pool,names,q,rules)[0]
    switches.configure(True,True)
    assert switches.extract(pool,names,q,rules)[0]==orig
    switches.configure(True,False)
    a=switches.extract(pool,names,q,rules)[0]
    assert math.isclose(a[1][0],2*orig[1][0])
    switches.configure(False,True)
    b=switches.extract(pool,names,q,rules)[0]
    b,_=switches.neutralize(names,b,rules)
    assert all(f[6]==0 for f in b)
    assert b[1][:6]==orig[1][:6]
    switches.configure(True,True)
    print('Original diagnostic, A+B feature parity, single-change switches and locked gate boundaries passed.')

def main():
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument('--self-test',action='store_true')
    p.add_argument('--set',choices=sorted(exp.SETS))
    p.add_argument('--prior',type=Path)
    p.add_argument('--stage-decision',type=Path)
    p.add_argument('--retained-zero',type=Path)
    p.add_argument('--aggregate',type=Path)
    p.add_argument('--output',type=Path)
    p.add_argument('--summary',type=Path)
    a=p.parse_args()
    if a.self_test:self_test()
    elif a.aggregate:aggregate(a.aggregate,a.output,a.summary,a.stage_decision)
    elif a.set:measure(a.set,a.prior,a.stage_decision,a.retained_zero,a.output)
    else:p.error('residual-only measurement or aggregate required')

if __name__=='__main__':main()
