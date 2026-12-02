#!/usr/bin/env python3
"""#1863: artifact-only acceptance, with an in-memory same-read capture adapter.

The recipe is read from the coordinator's configuration. No model selection,
temperature fitting, tau fitting, archive read, or production access occurs in
the decision scorer. The capture adapter receives already-prepared records.
Development capture is a separate audited residual-only wrapper. A dry-run
cannot produce a validation verdict or accept a final/validation artifact.
"""
from __future__ import annotations

import argparse
from collections import Counter, defaultdict
from dataclasses import replace
import hashlib
import json
import math
from pathlib import Path
import tempfile
from unittest.mock import patch

import numpy as np

import pool_aware_v7_joint_metrics as metrics
import pool_aware_v7_combined as combined
import pool_aware_skill_context_validation as ctx
import pool_aware_skill_expansion as exp
import pool_aware_skill_contrast as skill
import pool_aware_skill_reviewed_validation as rv
import pool_aware_statistical_validation as stat
import pool_aware_v7_refit as refit
import pool_aware_diagnostics as diag
import pool_aware_mana_final as mana
import pool_aware_mana_parser_v2 as mana2
from pool_aware_refit import FEATURES, weights
from pool_aware_archive import read_json, sha256

PROTOCOL = 'v7-joint-acceptance-v1'
DRAWS = 400
CUBE = 'powered-cube'
COHORTS = ('elite','control')
SETS = set(exp.SETS)
SELECTABLE = set(exp.SELECTABLE)
SOURCE = Path(__file__).resolve()
require = metrics.require


def config(path, dry_run):
    c = read_json(path)
    require(c['protocol']=='v7-joint-v1' and c['issue']==1863, 'joint config identity')
    require(c['status'] in ('recipe-frozen','frozen') if dry_run else c['status']=='frozen',
            'config must be frozen')
    require(isinstance(c['recipe']['name'],str) and c['recipe']['name'], 'recipe missing')
    for scope in ('strict','legacy',CUBE):
        for arm in ('J','v6'):
            x=c['temperature_exponents'][arm][scope]
            require(math.isfinite(x) and x>0,'invalid frozen temperature')
    for key in ('tau_regular','tau_powered_cube'):
        x=c['map_b'][key]
        require(isinstance(x,(int,float)) and not isinstance(x,bool) and math.isfinite(x) and x>0,
                'missing frozen grading-agent tau')
    if c['recipe'].get('embedding'):
        sel=c.get('embedding_selection') or {}
        require(set(sel)>=SETS and all(isinstance(sel[x].get('rank'),int) and sel[x]['rank']>0
                and math.isfinite(float(sel[x]['ridge'])) and float(sel[x]['ridge'])>0 for x in SETS),
                'frozen embedding rank/ridge missing for some format')
    if not dry_run:
        pin=c['metrics_module']
        require(isinstance(pin,dict) and (pin.get('sha256') or pin.get('file_sha256'))==sha256(metrics.SOURCE),
                'pinned metrics module digest mismatch')
    return c


def temp_scope(sid,evidence):
    return CUBE if sid==CUBE else 'strict' if evidence=='strict_game_time' else 'legacy'


def tau(c,sid):
    return float(c['map_b']['tau_powered_cube' if sid==CUBE else 'tau_regular'])


def row_key(r,k):
    return (r.source,int(k))


def canonical(records):
    """One deterministic order shared by all contenders and outcome resamples."""
    out=[]
    for rs in records:
        rr=sorted(rs,key=lambda x:row_key(x[0],x[2]))
        out.append([(replace(r,features=((0.,)*len(FEATURES),)*len(r.candidates)),p,k) for r,p,k in rr])
    require(len({row_key(r,k) for rs in out for r,_,k in rs})==sum(map(len,out)),
            'duplicate source-pick')
    return tuple(out)


def export_arrays(path,records,dry_run,audit):
    """Filter production-shadow rows explicitly, then authenticate exact v6.

    Final model exports include production (phase=3). Only phase=2 can enter
    final acceptance. Round-3 historical development exports lack phase; the
    independent residual preparation and artifact provenance are mandatory.
    """
    with np.load(path,allow_pickle=False) as z:
        fields=('rows','draft','pick','cohort','chosen','cand_offsets','card','probability','v6_probability')
        require(all(k in z.files for k in fields),'incomplete probability export')
        a={k:z[k] for k in fields}
        n=len(a['rows'])
        require(all(v.ndim==1 for v in a.values()) and len(np.unique(a['rows']))==n
                and all(len(a[k])==n for k in fields[:5]),'invalid row shapes')
        require(a['draft'].dtype.kind=='U' and a['card'].dtype.kind=='U','draft/card strings required')
        offsets=a['cand_offsets']
        require(len(offsets)==n+1 and offsets[0]==0 and np.all(np.diff(offsets)>=2)
                and all(len(a[k])==offsets[-1] for k in fields[6:]),'invalid offsets')
        if 'phase' in z.files:
            phase=z['phase']
            require(len(phase)==n,'invalid phase length')
            if dry_run:
                require(np.all(phase==1),'dry-run rejects non-residual export')
                keep=np.arange(n)
            else:
                require(np.isin(phase,[2,3]).all(),'final export contains nonvalidation/shadow rows')
                keep=np.flatnonzero(phase==2)
        else:
            require(dry_run,'final export must carry row phase')
            keep=np.arange(n)
    expected={row_key(r,k):(i,r) for i,rs in enumerate(records) for r,_,k in rs}
    require(len(keep)==len(expected),'export/eligible row count mismatch')
    out={}; seen=set()
    for i in keep:
        key=(str(a['draft'][i]),int(a['pick'][i]))
        require(key in expected and key not in seen,'unmatched/duplicate probability row')
        seen.add(key); cohort,r=expected[key]
        sl=slice(int(offsets[i]),int(offsets[i+1]))
        require(int(a['cohort'][i])==cohort and int(a['chosen'][i])==r.chosen
                and tuple(a['card'][sl].tolist())==r.candidates,'export row identity mismatch')
        p,q=tuple(map(float,a['v6_probability'][sl])),tuple(map(float,a['probability'][sl]))
        for v in (p,q):
            require(all(math.isfinite(x) and x>=0 for x in v) and abs(sum(v)-1)<1e-10,'invalid probabilities')
        metrics.v6_export_parity(r,p,audit)
        out[id(r)]=q
    require(seen==set(expected),'incomplete joined export')
    return out


def read_joint(folder,c,sid,evidence,dry_run,records):
    """Consume the final or development output triple with independent loss parity."""
    folder=Path(folder); phase=temp_scope(sid,evidence); arm=c['recipe']['name']
    if dry_run:
        require(not (folder/'final.json').exists(),'dry-run refuses final.json')
        report=folder/'development.json'; file=folder/f'holdout-probabilities-{arm}.npz'
        r=read_json(report)
        require(r['validation_opened'] is False and r['protocol']=='v7-joint-v1','not development evidence')
        source_arm=arm; declared=r['arms'][arm]['config']
        counts=(r['rows']['holdout_strong'],r['rows']['holdout_ordinary'])
    else:
        report=folder/'final.json'; file=folder/'validation-probabilities-J.npz'; r=read_json(report)
        require(r['phase']=='final' and r['validation_opened'] is True and r['protocol']=='v7-joint-v1'
                and r['fit']['converged'] and r['scope']==phase,'invalid final output')
        require(r['frozen_temperature_exponents']=={a:c['temperature_exponents'][a][phase] for a in ('J','v6')},
                'final temperature mismatch')
        source_arm='J';declared=r['config']
        counts=(r['rows']['validation_strong'],r['rows']['validation_ordinary'])
        if c['recipe'].get('embedding'):
            sel=c['embedding_selection'][sid]; e=r.get('embedding') or {}
            require(e.get('rank')==sel['rank'] and e.get('ridge')==float(sel['ridge'])
                    and e.get('rank_grid')==[sel['rank']] and e.get('ridge_grid')==[float(sel['ridge'])],
                    'J embedding rank/ridge differ from the frozen selection')
    require(r['set']==sid and r['evidence_class']==evidence and counts==tuple(map(len,records))
            and all(declared.get(k)==v for k,v in c['recipe'].items()),'recipe or output identity mismatch')
    producer_tie_rule=r.get('top1_tie_rule','any-tied-leader' if dry_run else 'fractional')
    require(producer_tie_rule in ('any-tied-leader','fractional'),'unknown producer top1 convention')
    if not dry_run:
        with np.load(file,allow_pickle=False) as z:
            require('phase' in z.files and int(np.count_nonzero(z['phase']==3))==r['rows']['production_shadow'],
                    'final production-shadow count mismatch')
    audit=defaultdict(int)
    q=export_arrays(file,records,dry_run,audit)
    loss_file=folder/'draft-losses.npz'
    with np.load(loss_file,allow_pickle=False) as z:
        grid=list(r['grid'])
        ids=z['v6__ids'];n=z['v6__n']
        require(np.array_equal(ids,z[source_arm+'__ids']) and np.array_equal(n,z[source_arm+'__n'])
                and int(n.sum())==len(records[0]),'joint per-draft bank unpaired')
        # Per-draft ID arrays are table ordinals, not archive IDs. Never join
        # them by position to the retrofit; compare independent sums here.
        official={k:{view:float(z[a+'__loss'][:,grid.index(t)].sum()/len(records[0]))
                  for view,t in [('raw',1.),('tempered',c['temperature_exponents'][k][phase])]}
                  for k,a in [('v6','v6'),('J',source_arm)]}
        official_top1={k:float(z[a+'__hits'].sum()/len(records[0])) for k,a in [('v6','v6'),('J',source_arm)]}
    if not dry_run:
        for name in ('J','v6'):
            declared=r['validation_strong'][name]
            require(declared['decisions']==len(records[0]) and
                    abs(declared['log_loss']-official[name]['raw'])<1e-10 and
                    abs(declared['log_loss_tempered']-official[name]['tempered'])<1e-10 and
                    abs(declared['top1']-official_top1[name])<1e-10,
                    'final.json vs draft-losses parity '+name)
    p={id(x):weights(x,skill.ZERO) for rs in records for x,_,_ in rs}
    for name,ps in [('v6',p),('J',q)]:
        for view,a in [('raw',1.),('tempered',c['temperature_exponents'][name][phase])]:
            got=math.fsum(-math.log(max(metrics.temper(ps[id(x)],a)[x.chosen],1e-300)) for x,_,_ in records[0])/len(records[0])
            require(abs(got-official[name][view])<1e-8,'official grid loss parity '+name+' '+view)
        # Historical round-3 exports award any tied leader one hit; the
        # current final exporter divides by the number of tied leaders.
        # Both are separately audited. The reviewed lexical rule is used
        # unchanged for acceptance, not the producer-specific tie convention.
        hits=math.fsum(int(ps[id(x)][x.chosen]==max(ps[id(x)])) /
                       (1 if producer_tie_rule=='any-tied-leader' else sum(v==max(ps[id(x)]) for v in ps[id(x)]))
                       for x,_,_ in records[0])/len(records[0])
        require(abs(hits-official_top1[name])<1e-10,'official top1 parity '+name)
    return q,p,dict(audit),{'report':sha256(report),'probabilities':sha256(file),'draft_losses':sha256(loss_file),
                            'official_loss':official,'official_top1':official_top1,'producer_tie_rule':producer_tie_rule,
                            'tables_sha256':r['tables_sha256']}


def remap_predictions(records, predictions):
    """Mapping arm -> {(source,pick): (candidate names, chosen, raw probs)}.

    All arms are captured from the retrofit's already prepared records.
    Refuse ordinal-only joins, missing rows, candidate permutations or changed
    labels. No original identities leave the capture runner.
    """
    expected={row_key(r,k):r for rs in records for r,_,k in rs}
    out={}
    for arm,rows in predictions.items():
        require(arm not in ('J','v6','v6-tempered','lofo-J'),'reserved arm')
        require(set(rows)==set(expected),'retrofit row mismatch '+arm)
        a={}
        for key,r in expected.items():
            cards,chosen,p=rows[key]
            require(tuple(cards)==r.candidates and chosen==r.chosen,'retrofit candidate/label mismatch '+arm)
            p=tuple(map(float,p))
            require(len(p)==len(cards) and all(math.isfinite(v) and v>=0 for v in p)
                    and abs(sum(p)-1)<1e-10,'retrofit normalization '+arm)
            a[id(r)]=p
        out[arm]=a
    return out


def prediction_rows(records,ps,metric):
    out={}
    for a,m in ps.items():
        out[a]=[(r.source,(-math.log(max(m[id(r)][r.chosen],1e-300)) if metric=='loss'
                           else float(diag.leader(r,m[id(r)])==r.chosen))) for r,_,_ in records]
    return out


def paired_cluster_bank(sid,cohort,per_arm):
    """Reviewed 400 draws and source order; width-invariant exact reduction.

    The combined bank's vector @ matrix may choose a different BLAS kernel
    as the number of arms changes. Its independently identical columns then
    differ in the last bit across matrix widths. Here every arm is reduced
    as a contiguous, equal-length 1-D vector in the same source order. The
    legacy combined raw bank is independently reconciled below, not changed.
    """
    names=list(per_arm)
    require(bool(names),'empty paired cluster bank')
    first=per_arm[names[0]]
    row_sources=[source for source,_ in first]
    sources=sorted(set(row_sources))
    require(bool(sources),'empty paired source bank')
    ix={source:i for i,source in enumerate(sources)}
    # Each arm is a contiguous row, independent of the number of contenders.
    arr=np.zeros((1+len(names),len(sources)),dtype=np.float64)
    for source in row_sources:arr[0,ix[source]]+=1.
    for j,name in enumerate(names,1):
        rows=per_arm[name]
        require([source for source,_ in rows]==row_sources,'unpaired source sequence '+name)
        for source,value in rows:
            require(math.isfinite(value),'nonfinite cluster contribution '+name)
            arr[j,ix[source]]+=value
    rng=np.random.default_rng(int.from_bytes(hashlib.sha256(
        (combined.PROTOCOL+'|loss|'+sid+'|'+cohort).encode()).digest()[:8],'big'))
    boot=[]
    for _ in range(DRAWS):
        multiplicity=np.bincount(rng.integers(0,len(sources),size=len(sources)),minlength=len(sources))
        boot.append([float(np.sum(multiplicity*column,dtype=np.float64)) for column in arr])
    return {'names':names,'total':[float(np.sum(column,dtype=np.float64)) for column in arr],
            'bootstrap':boot}


def exact_control(bank,control,label):
    require(len(bank['bootstrap'])==len(control['bootstrap'])==DRAWS,'control draw count '+label)
    require(control['total'][0]==bank['total'][0] and
            control['total'][1]==control['total'][2]==bank['total'][1] and
            all(x[1]==x[2]==y[1] and x[0]==y[0] for x,y in zip(control['bootstrap'],bank['bootstrap'])),
            'nonexact native v6 '+label+' cluster control')


def movement(records,base,j,exponent):
    result={}
    for cohort,rs in zip(COHORTS,records):
        chosen,all_cards,alternatives=Counter(),Counter(),Counter()
        for r,_,_ in rs:
            x=diag.grade(base[id(r)]);y=metrics.mapped_grade(j[id(r)],exponent)
            chosen[y[r.chosen]-x[r.chosen]]+=1
            all_cards.update(b-a for a,b in zip(x,y))
            alternatives.update(b-a for i,(a,b) in enumerate(zip(x,y)) if i!=r.chosen)
        result[cohort]={'chosen':dict(chosen),'all_cards':dict(all_cards),'alternatives':dict(alternatives),
                        'max_abs':max(map(abs,all_cards),default=0)}
    return result


def tail(rows,base,j,exponent):
    return {'n':len(rows),'v6':sum(diag.grade(base[id(r)])[r.chosen]<25 for r,_,_ in rows),
            'J':sum(metrics.mapped_grade(j[id(r)],exponent)[r.chosen]<25 for r,_,_ in rows)}


def traditional_capture(sid, evidence, c, records, j_rows, archive_report, dry_run):
    """Premier-model predictions on *already prepared* Traditional records.

    No Traditional fitting. Caller authenticates that predictions use the
    same final Premier parameters. Unavailable pinned archives are explicit.
    """
    if archive_report.get('status')!='measured':
        return {'status':archive_report.get('status','unavailable'),'archive':archive_report}
    require(not dry_run or archive_report.get('phase')=='development','dry-run refuses Traditional validation')
    rec=canonical(records); elite=rec[0]
    require(tuple(map(len,rec))==(archive_report['elite_decisions'],archive_report['ordinary_decisions'])
            and tuple(len({r.source for r,_,_ in rs}) for rs in rec)==(archive_report['elite_drafts'],archive_report['ordinary_drafts']),
            'Traditional prepared cohort parity')
    p={id(r):weights(r,skill.ZERO) for rs in rec for r,_,_ in rs}
    q=remap_predictions(rec,{'traditional-J':j_rows})['traditional-J']
    scope=temp_scope(sid,evidence); q={k:metrics.temper(v,c['temperature_exponents']['J'][scope]) for k,v in q.items()}
    return {'status':'measured','archive':archive_report,'top1':paired_cluster_bank(sid,'elite',
                prediction_rows(elite,{'v6':p,'J':q},'top1')),'tail':tail(elite,p,q,1/tau(c,sid))}


def frozen_retrofit_temperatures(path,expected_sha256,combined_config_sha256):
    """Require explicit development temperatures and authenticate their source."""
    require(expected_sha256 and sha256(path)==expected_sha256,'retrofit temperature file digest mismatch')
    t=read_json(path)
    require(t['phase']=='development' and t['validation_opened'] is False and t['frozen'] is True
            and t['combined_config_sha256']==combined_config_sha256 and set(t['arms'])==set(combined.ARMS),
            'retrofit temperatures must be frozen development evidence for every contender')
    for a,v in t['arms'].items():
        require(set(v)=={'strict','legacy',CUBE} and all(math.isfinite(x) and x>0 for x in v.values()),
                'invalid frozen retrofit temperatures '+a)
    return t['arms']


def make_capture(*,config_path,joint_folder,retrofit_temperature_file,retrofit_temperature_sha256,
                 output,traditional_predictions=None,traditional_model_sha256=None,lofo=None):
    """Bind the acceptance hook passed to combined.measure_stage.

    The caller must supply Traditional probabilities scored with the frozen
    Premier fitted-parameters.npz (not a Traditional fit) and optional
    shared-only LOFO predictions. No archive access is performed by the hook.
    """
    def capture(*,sid,evidence,records,outcomes,metadata,provenance,retrofit_predictions,
                retrofit_report,retrofit_bank,traditional_records,traditional_archive):
        c=config(config_path,False); report=read_json(retrofit_report)
        temps=frozen_retrofit_temperatures(retrofit_temperature_file,retrofit_temperature_sha256,
                                          report['config_sha256'])
        if traditional_archive.get('status')=='measured':
            require(traditional_predictions is not None and traditional_model_sha256
                    ==sha256(Path(joint_folder)/'fitted-parameters.npz'),
                    'Traditional predictions must be linked to exact fitted Premier parameters')
        t=traditional_capture(sid,evidence,c,traditional_records,traditional_predictions,
                              traditional_archive,False)
        return capture_format(sid=sid,evidence=evidence,config_path=config_path,joint_folder=joint_folder,
            records=records,outcomes=outcomes,metadata=metadata,provenance=provenance,
            retrofit_predictions=retrofit_predictions,retrofit_temperatures=temps,output=output,
            retrofit_report=retrofit_report,retrofit_bank=retrofit_bank,traditional=t,lofo=lofo,
            retrofit_temperature_sha256=retrofit_temperature_sha256)
    return capture


def capture_format(*,sid,evidence,config_path,joint_folder,records,outcomes,metadata,provenance,
                   retrofit_predictions,retrofit_temperatures,output,dry_run=False,
                   retrofit_report=None,retrofit_bank=None,traditional=None,lofo=None,read_audit=None,
                   retrofit_temperature_sha256=None):
    """Run inside the coordinator's single read (or audited residual dry run).

    retrofit_temperatures: frozen development exponents by arm/evidence scope;
    never infer these from validation loss. Final report and bank are the
    actual combined.py outputs, linked by digest and exact native grade bank.
    Traditional and LOFO inputs are supplied by the Premier predictor from the
    same training state; neither is trained or read here.
    """
    c=config(config_path,dry_run)
    require(sid in SETS and provenance['phase']==('residual' if dry_run else 'validation'),'wrong capture phase')
    if dry_run:
        require(read_audit and read_audit.get('verified') is True and read_audit.get('validation_pick_label_parses')==0
                and read_audit.get('validation_outcome_parses')==0,'residual eligibility audit required')
    require(dry_run or (retrofit_report and retrofit_bank and retrofit_temperature_sha256
                        and set(retrofit_predictions)==set(combined.ARMS)),
            'all combined arms and native report/bank required')
    records=canonical(records); elite,ordinary=records
    require(set(outcomes)<={r.source for rs in records for r,_,_ in rs},'outcomes outside eligible rows')
    q,p,audit,source=read_joint(joint_folder,c,sid,evidence,dry_run,records)
    native={id(r):weights(r,skill.ZERO) for rs in records for r,_,_ in rs}
    require(p==native,'native v6 probability parity must be exact')
    raw=remap_predictions(records,retrofit_predictions)
    scope=temp_scope(sid,evidence)
    require(set(raw)==set(retrofit_temperatures),'missing retrofit frozen temperature')
    require(all(math.isfinite(v[scope]) and v[scope]>0 for v in retrofit_temperatures.values()),'invalid retrofit exponent')
    ps={'v6':p,'v6-tempered':{k:metrics.temper(v,c['temperature_exponents']['v6'][scope]) for k,v in p.items()},
        'J':{k:metrics.temper(v,c['temperature_exponents']['J'][scope]) for k,v in q.items()},
        **{a:{k:metrics.temper(v,retrofit_temperatures[a][scope]) for k,v in m.items()} for a,m in raw.items()}}
    # Retrofit production grade remains the reviewed raw linear score, not its
    # display temperature. Map B grades tempered J. Map A is report only.
    grade_probs={'J':ps['J'], 'J-map-A':ps['J'], **raw}
    exponents={a:(1/tau(c,sid) if a=='J' else 1.) for a in grade_probs}
    native_report,native_bank=stat.summarize(sid,skill.ZERO,elite,ordinary,outcomes,candidate_name='v6-control')
    scorebank=metrics.score_bank(sid,records,grade_probs,exponents,'score-bank-v1')
    require([b[:5] for b in scorebank]==[b[:5] for b in native_bank],'exact reviewed v6 score-bank parity')
    base_outcome=exp.outcome_study(sid,elite+ordinary,outcomes)
    studies={}
    for a,prob in grade_probs.items():
        with metrics.reviewed_adapter(prob,exponents[a]):
            studies[a]=exp.outcome_study(sid,elite+ordinary,outcomes)
    for a,v in studies.items():
        if base_outcome['status']=='complete' and v['status']=='complete':
            # Each call uses identical sorted records and reviewed source seeds.
            ctx.outcome_comparison([(base_outcome,v)])
            require(base_outcome['fisher_sums'][0]==v['fisher_sums'][0] and
                    all(x is None or y is None or x[0]==y[0] for x,y in
                        zip(base_outcome['bootstrap_fisher_sums'],v['bootstrap_fisher_sums'])),
                    'nonexact native outcome anchor/draw '+a)
    loss=paired_cluster_bank(sid,'elite',prediction_rows(elite,ps,'loss'))
    top=paired_cluster_bank(sid,'elite',prediction_rows(elite,ps,'top1'))
    require(abs(loss['total'][1]/loss['total'][0]-native_report['elite']['prediction']['v6']['raw_log_loss'])<1e-10,
            'reviewed v6 log loss parity')
    require(top['total'][1]/top['total'][0]==native_report['elite']['prediction']['v6']['top1'],'exact v6 top1 parity')
    # Rebuild the native v6 column in a separate, narrower bank, using the
    # identical row contributions, reviewed source draws and fixed 1-D
    # reduction. Exact equality is required, not an epsilon. In development
    # diagnose the old width-dependent arithmetic on these very same rows.
    cluster_parity={}
    for key,bank in [('loss',loss),('top1',top)]:
        wide=prediction_rows(elite,ps,key)
        narrow=prediction_rows(elite,{'v6':p,'zero':native},key)
        require(wide['v6']==narrow['v6']==narrow['zero'],'nonexact native per-pick '+key)
        z=paired_cluster_bank(sid,'elite',narrow)
        exact_control(bank,z,key)
        entry={'exact':True,'draws':DRAWS,'algorithm':'reviewed-source-bootstrap-contiguous-1d-v1'}
        if dry_run:
            old=combined.cluster_bank(sid,'elite',wide)
            old_control=combined.cluster_bank(sid,'elite',narrow)
            diffs=[abs(x[1]-y[1]) for x,y in zip(old_control['bootstrap'],old['bootstrap'])]
            entry['legacy_cross_width_different_draws']=sum(v!=0 for v in diffs)
            entry['legacy_cross_width_max_abs_difference']=max(diffs,default=0.)
            entry['legacy_cross_width_total_difference']=abs(old_control['total'][1]-old['total'][1])
            require(all(x[0]==y[0]==a[0] for x,y,a in zip(old_control['bootstrap'],old['bootstrap'],bank['bootstrap'])),
                    'reviewed source draw parity failure')
        cluster_parity[key]=entry
    print(json.dumps({'set':sid,'exact_cluster_parity':cluster_parity}),flush=True)
    # Original combined banks carry stable anonymous source ordinals. Align by
    # exact row keys rather than relying on record order.
    retrofit=None
    if retrofit_report:
        r=read_json(retrofit_report);b=read_json(retrofit_bank)
        require(r['protocol']==combined.PROTOCOL and r['set']==sid and r['evidence_class']==evidence
                and (dry_run or (r.get('phase')=='validation' and r.get('validation_opened') is True
                                 and r.get('same_read_external') is True))
                and sha256(retrofit_bank)==r['bank_sha256'] and b['set']==sid,'combined provenance mismatch')
        actual={tuple(x[:4]):x[4:] for x in b['rows']}
        expected={tuple(x[:4]):x[4:] for x in scorebank}
        require(len(actual)==len(b['rows'])==len(expected) and set(actual)==set(expected),'retrofit bank row mismatch')
        names=list(grade_probs)
        for key,x in actual.items():
            y=expected[key]
            require(x[0]==y[0] and all(x[1+i]==y[1+names.index(a)] for i,a in enumerate(combined.ARMS)),
                    'exact combined v6/arm grade parity')
        # Independently compare each raw arm's cluster totals and reviewed
        # bootstrap contributions. A separate bank prevents false pairing of
        # raw retrofit and tempered J losses.
        raw_loss=combined.cluster_bank(sid,'elite',prediction_rows(elite,raw,'loss'))
        old=r['loss']['elite']
        require(raw_loss['names']==old['names'] and raw_loss['total'][0]==old['total'][0]
                and np.allclose(raw_loss['total'],old['total'],rtol=1e-12,atol=1e-10)
                and np.allclose(raw_loss['bootstrap'],old['bootstrap'],rtol=1e-12,atol=1e-10),
                'retrofit raw cluster-bank parity')
        retrofit={'report_sha256':sha256(retrofit_report),'bank_sha256':sha256(retrofit_bank),
                  'config_sha256':r['config_sha256'],'temperature_sha256':retrofit_temperature_sha256,
                  'traditional_archive':r['traditional_archive']}
    rules,rules2=mana.index(metadata),mana2.index(metadata)
    strata=combined.strata_bank(sid,elite,rules2,rules,{a:[v[id(r)] for r,_,_ in elite] for a,v in ps.items() if a!='v6'})
    t=traditional or {'status':'unavailable','reason':'Premier-model Traditional predictions not supplied'}
    if retrofit and retrofit['traditional_archive'].get('status')=='measured':
        require(t.get('status')=='measured' and t['archive']==retrofit['traditional_archive'],
                'Traditional measured archive requires exact same-read J predictions')
    cold={'status':'unavailable','reason':'shared-terms-only LOFO predictions not supplied'}
    if lofo:
        require(lofo['excluded_set']==sid and lofo['shared_terms_and_priors_only'] is True
                and lofo['phase']==('development' if dry_run else 'validation')
                and len(lofo['training_sha256'])==64 and all(ch in '0123456789abcdef' for ch in lofo['training_sha256']),
                'LOFO fit provenance')
        z=remap_predictions(records,{'cold-start':lofo['predictions']})['cold-start']
        z={k:metrics.temper(v,c['temperature_exponents']['J'][scope]) for k,v in z.items()}
        cold={'status':'measured','excluded_set':sid,'training_sha256':lofo['training_sha256'],
              'loss':paired_cluster_bank(sid,'elite',prediction_rows(elite,{'v6-tempered':ps['v6-tempered'],'J':z},'loss')),
              'top1':paired_cluster_bank(sid,'elite',prediction_rows(elite,{'v6':p,'J':z},'top1')),
              'tail':tail(elite,p,z,1/tau(c,sid))}
    result={'protocol':PROTOCOL,'phase':'development' if dry_run else 'validation','validation_opened':not dry_run,
            'release_allowed':False,'set':sid,'evidence_class':evidence,'recipe':c['recipe'],
            'config_sha256':sha256(config_path),'metrics_sha256':sha256(metrics.SOURCE),
            'scorer_sha256':sha256(SOURCE),'joint_sources':source,'native_v6_parity':audit,
            'read_audit':read_audit if dry_run else {'archive_reads_by_scorer':0,'externally_prepared':True},
            'retrofit':retrofit,'development_proxy':dry_run and retrofit is None,
            'decisions':dict(zip(COHORTS,map(len,records))),
            'temperature_scope':scope,'retrofit_temperatures':retrofit_temperatures,
            'loss':loss,'top1':top,'exact_cluster_parity':cluster_parity,'tail':tail(elite,p,ps['J'],1/tau(c,sid)),
            'map_A_tail':tail(elite,p,ps['J'],1.),
            'bank_arms':list(grade_probs),'bank':scorebank,'outcomes':studies,
            'traditional':t,'lofo':cold,'strata':strata,
            'movement':movement(records,p,ps['J'],1/tau(c,sid))}
    exp.write(output,result)
    print(json.dumps({'set':sid,'phase':result['phase'],'validation_opened':result['validation_opened'],
                      'read_audit':result['read_audit'],'exact_v6_representation_audit':audit,
                      'decisions':result['decisions'],'traditional_status':t['status'],
                      'lofo_status':cold['status'],'development_proxy':result['development_proxy']}),flush=True)
    return result


def paired_bank(reports,key,a,b):
    """Same reviewed source-draft bootstrap draws, stratified by format."""
    total=np.zeros(3); boot=np.zeros((DRAWS,3))
    for r in reports:
        z=r[key]; names=z['names']; i,j=1+names.index(a),1+names.index(b)
        t=np.asarray(z['total']);d=np.asarray(z['bootstrap'])
        require(t.shape==(len(names)+1,) and d.shape==(DRAWS,len(names)+1)
                and np.isfinite(t).all() and np.isfinite(d).all() and np.all(d[:,0]>0),'invalid paired bank')
        total+=t[[0,i,j]];boot+=d[:,[0,i,j]]
    require(total[0]>0,'empty paired scope')
    delta=(boot[:,1]-boot[:,2])/boot[:,0]
    return {'value':float(total[1]/total[0]),'reference':float(total[2]/total[0]),
            'delta':float((total[1]-total[2])/total[0]),'ci95':np.quantile(delta,[.025,.975]).tolist(),
            'decisions':int(total[0]),'draws':DRAWS}


def pooled_tail(reports,key='tail'):
    n=sum(r[key]['n'] for r in reports)
    if not n:return None
    j=sum(r[key]['J'] for r in reports); v=sum(r[key]['v6'] for r in reports)
    return {'value':j/n,'reference':v/n,'delta':(j-v)/n,'decisions':n}


# Owner decision 2026-12-01 (before the read, on power grounds only): condition 3
# is reported, never gated. As specified (lower bound >= -0.002) it would pass
# about 15% of the time even if J and the retrofit were equal, with unlimited
# simulation (metrics review variance decomposition). The pooled AUC comparison
# runs with 32,000 profiles per bootstrap draw so the reported interval is as
# sharp as the data allow (Monte Carlo was about 80% of the variance at 2,000).
REPORT_ONLY_CONDITIONS={3}
PROFILES_PER_DRAW=32000


def profile_pair(reports,arm,scope,single=None):
    rows=[]
    for r in reports:
        names=r['bank_arms']
        # Joint simulation with exact same anonymous draft indices/cells and
        # same profiles; never subtract independent AUC intervals.
        for b in r['bank']:
            y=b[:5]+[b[5+names.index('J')],b[5+names.index(arm)],b[4]]
            rows.extend(metrics.simulation_rows(r['set'],[y],['J',arm,'v6-control']))
    profile=metrics.profile_many(rows,CUBE if scope==CUBE else 'mixed',['J',arm,'v6-control'],single=single,
                                 runs=stat.RUNS if single else max(10000,PROFILES_PER_DRAW),
                                 per_draw=stat.BOOTSTRAP_RUNS if single else PROFILES_PER_DRAW)
    if profile['status']!='measured':return None
    point=profile['point']
    require(point['v6']==point['v6-control'] and all(x is None or x['v6']==x['v6-control'] for x in profile['bootstrap']),
            'nonexact native v6 profile control')
    samples=[x['J']-x[arm] for x in profile['bootstrap'] if x is not None]
    if len(samples)<.9*DRAWS:return None
    return {'value':point['J'],'reference':point[arm],'delta':point['J']-point[arm],
            'ci95':np.quantile(samples,[.025,.975]).tolist(),'draws':len(samples)}


# Formats with no matched outcome evidence in development (predeclared
# 2026-12-02, before the read; independent review finding H5): FRA, HOB, KTK and
# TMT (Strict) and the selectable-only HBG and PIO. Condition 4 is BLOCKED if any
# other format lacks complete outcome studies, rather than silently pooling the rest.
EXPECTED_WITHOUT_OUTCOMES=frozenset({'fra','hob','ktk','tmt','hbg','pio'})


def outcome_pair(reports,arm):
    missing=sorted(r['set'] for r in reports
                   if r['outcomes'][arm].get('status')!='complete' or r['outcomes']['J'].get('status')!='complete')
    if set(missing)-EXPECTED_WITHOUT_OUTCOMES:return None
    pairs=[(r['outcomes'][arm],r['outcomes']['J']) for r in reports]
    x=ctx.outcome_comparison(pairs)
    if x['status']!='complete':return None
    return {'value':x['revised_r'],'reference':x['full_r'],'delta':x['revised_vs_full'],
            'ci95':x['revised_vs_full_ci95'],'draws':x['valid_bootstrap_draws'],
            'formats':x['formats'],'missing_formats':x['formats_without_matched_outcomes'],
            'formats_without_outcomes':missing}


def gate(condition,scope,metric,threshold,direction,comparison):
    if metric is None or (direction!='point_le' and not metric.get('ci95')):
        passed=None
    else:
        value=metric['delta'] if direction=='point_le' else metric['ci95'][1 if direction=='upper_lt' else 0]
        passed=None if not math.isfinite(value) else bool(value<threshold if direction=='upper_lt' else value<=threshold if direction=='point_le' else value>=threshold)
    return {'condition':condition,'scope':scope,'comparison':comparison,'metric':metric,
            'direction':direction,'threshold':threshold,'status':'BLOCKED' if passed is None else 'PASS' if passed else 'FAIL',
            'enters_decision':condition not in REPORT_ONLY_CONDITIONS}


def chosen_retrofit(decision):
    """Consume the combined pipeline's final predeclared fallback, never re-rank."""
    require(decision.get('release_allowed') is False and 'recommended' in decision,
            'retrofit final decision (including required read-only shadow) missing')
    on,off=decision['packages']['on'],decision['packages']['off']
    for layer,p in [('on',on),('off',off)]:
        if p['passes']:
            require(decision['recommended']==('layer-on ' if layer=='on' else 'layer-off ')+p['arm'],
                    'retrofit predeclared decision mismatch')
            cube=layer+'-'+p['powered_cube_card_term']
            require(p['arm'] in combined.ARMS and cube in combined.ARMS,'invalid selected retrofit')
            return p['arm'],cube
    require(decision['recommended']=='current reviewed refit (run 46107297635)','invalid retrofit fallback')
    return 'refit','refit'


def decide(rows,regular,cube,dry_run):
    def state(group, fallback):
        status=[x['status'] for x in group if x.get('enters_decision',True)]
        if not status or 'BLOCKED' in status:return 'BLOCKED'
        return 'J' if all(x=='PASS' for x in status) else fallback
    return {'regular':state([x for x in rows if x['scope'] in ('strict','legacy')],regular),
            'powered-cube':state([x for x in rows if x['scope']==CUBE],cube),
            'release_allowed':False,'dry_run':dry_run}


def score(*,folder,config_path,decision_path,output,dry_run=False,proxy_arm=None):
    """Artifact-only decision engine, identical for dry-run and final evidence.

    All file reads are limited to JSON reports/config and their verified banks;
    no raw archive or database path is accepted. Missing evidence blocks a
    decision rather than silently using an unpaired or proxy comparison.
    """
    c=config(config_path,dry_run)
    reports={}
    for path in sorted(Path(folder).rglob('acceptance-input.json')):
        r=read_json(path);s=r['set']
        require(r['protocol']==PROTOCOL and s in SETS and s not in reports and
                r['phase']==('development' if dry_run else 'validation') and r['validation_opened']==(not dry_run)
                and r['config_sha256']==sha256(config_path) and r['recipe']==c['recipe']
                and r['scorer_sha256']==sha256(SOURCE) and r['metrics_sha256']==sha256(metrics.SOURCE),
                'acceptance input provenance mismatch')
        require(dry_run or not r['development_proxy'],'final refuses development proxy')
        require(not dry_run or (r['read_audit'].get('verified') is True
                and r['read_audit'].get('validation_pick_label_parses')==0
                and r['read_audit'].get('validation_outcome_parses')==0),'unverified development read')
        require(set(r['exact_cluster_parity'])=={'loss','top1'} and
                all(v['exact'] is True and v['draws']==DRAWS for v in r['exact_cluster_parity'].values()),
                'missing exact cluster parity proof')
        reports[s]=r
    require(reports and (dry_run or set(reports)==SETS),'complete final format coverage required')
    if proxy_arm:
        require(dry_run and all(r['development_proxy'] for r in reports.values()),'proxy comparator only for dry run')
        regular=cube=proxy_arm
    else:
        require(decision_path,'final combined decision required')
        decision=read_json(decision_path)
        regular,cube=chosen_retrofit(decision)
        require(all(r['retrofit'] for r in reports.values()),'actual retrofit inputs required')
        require(decision['protocol']==combined.PROTOCOL and decision['phase']==('development' if dry_run else 'validation')
                and decision['validation_opened']==(not dry_run),'retrofit decision phase mismatch')
        require({r['retrofit']['config_sha256'] for r in reports.values()}=={decision['config_sha256']}
                and len({r['retrofit']['temperature_sha256'] for r in reports.values()})==1,
                'retrofit decision/capture provenance mismatch')
    scopes={k:sorted(s for s,r in reports.items() if s not in SELECTABLE and temp_scope(s,r['evidence_class'])==k)
            for k in ('strict','legacy',CUBE)}
    rows=[];detail={};deferred={}
    for scope,ids in scopes.items():
        if not ids:
            for n in ([1,5,6] if scope==CUBE else range(1,8)):
                rows.append(gate(n,scope,None,0,'upper_lt','missing scope'))
            continue
        rs=[reports[s] for s in ids];arm=cube if scope==CUBE else regular
        rows.append(gate(1,scope,paired_bank(rs,'loss','J','v6-tempered'),0,'upper_lt','J minus tempered v6 loss'))
        if scope!=CUBE:
            rows.append(gate(2,scope,paired_bank(rs,'loss','J',arm),0,'upper_lt','J minus tempered retrofit loss'))
            # report-only: placeholder now, simulated after the gating verdict is written
            rows.append(gate(3,scope,None,-.002,'lower_ge','J minus retrofit eight-pick AUC'))
            deferred[scope]=(rs,arm)
            rows.append(gate(4,scope,outcome_pair(rs,arm),-.001,'lower_ge','J minus retrofit within-skill r'))
        rows.append(gate(5,scope,paired_bank(rs,'top1','J','v6'),-.01,'lower_ge','J minus reviewed v6 top-1'))
        rows.append(gate(6,scope,pooled_tail(rs),.01,'point_le','J Map B severe tail minus production v6'))
        if scope!=CUBE:
            trad=[r['traditional'] for r in rs if r['traditional']['status']=='measured']
            # Condition 7 repeats 5 and 6 on matched available Traditional.
            # Never treat absent coverage as a pass.
            rows.append(gate('7a',scope,paired_bank(trad,'top1','J','v6') if trad else None,-.01,'lower_ge','Traditional J minus v6 top-1'))
            rows.append(gate('7b',scope,pooled_tail(trad) if trad else None,.01,'point_le','Traditional J Map B severe tail minus v6'))
        contenders=['v6','v6-tempered','J',arm]
        if 'refit' in rs[0]['loss']['names'] and 'refit' not in contenders:contenders.append('refit')
        detail[scope]={'sets':ids,'map_A_tail':pooled_tail(rs,'map_A_tail'),
                       'contenders':{a:{'strong_log_loss':paired_bank(rs,'loss',a,'v6-tempered'),
                                        'strong_top1':paired_bank(rs,'top1',a,'v6')} for a in contenders},
                       'commitment_cells':combined.pooled_strata(rs),
                       'traditional_coverage':{r['set']:r['traditional']['status'] for r in rs}}
        for cell in detail[scope]['commitment_cells'].values():
            oe=cell['J']['O/E'];cell['J_report_only_flag']=oe is not None and not .85<=oe<=1.15
    result={'protocol':PROTOCOL,'phase':'development' if dry_run else 'validation','dry_run':dry_run,
            'validation_opened':not dry_run,'recipe':c['recipe'],'config_sha256':sha256(config_path),
            'missing_formats':sorted(SETS-set(reports)),'proxy_comparator':proxy_arm,
            'retrofit_decision_sha256':sha256(decision_path) if decision_path else None,
            'selected_retrofit':{'regular':regular,'powered-cube':cube},
            'decision_table':rows,'decision':decide(rows,regular,cube,dry_run),'scopes':detail,
            'report_only_status':'pending','release_allowed':False,'archive_reads_by_decision_scorer':0}
    # Write the gating verdict before any report-only simulation (review H2): a
    # failure or timeout in the diagnostics below cannot lose the decision.
    exp.write(output,result)
    write_markdown(output,result,rows,c,regular,cube,dry_run)
    for row in rows:
        if row['condition']==3 and row['scope'] in deferred:
            rs,arm=deferred[row['scope']]
            row.update(gate(3,row['scope'],profile_pair(rs,arm,row['scope']),-.002,'lower_ge',row['comparison']))
    require(result['decision']==decide(rows,regular,cube,dry_run),'report-only diagnostics changed the decision')
    result.update({'report_only_status':'complete',
            'reported_only':{'per_format':{s:{'loss':paired_bank([r],'loss','J','v6-tempered'),
                 'loss_vs_retrofit':paired_bank([r],'loss','J',cube if s==CUBE else regular),
                 'profile_auc_vs_retrofit':profile_pair([r],cube if s==CUBE else regular,temp_scope(s,r['evidence_class']),single=s),
                 'within_skill_r_vs_retrofit':outcome_pair([r],cube if s==CUBE else regular),
                 'top1':paired_bank([r],'top1','J','v6'),'tail':pooled_tail([r]),'traditional':r['traditional'],
                 'lofo':r['lofo'],'movement':r['movement']} for s,r in reports.items()},
                 'commitment_flag_interval':[.85,1.15]}})
    exp.write(output,result)
    write_markdown(output,result,rows,c,regular,cube,dry_run)
    return result


def write_markdown(output,result,rows,c,regular,cube,dry_run):
    lines=['# '+('Development dry-run (not acceptance evidence)' if dry_run else 'Single-read acceptance'),
           '', 'Recipe: '+c['recipe']['name']+'; comparator: '+regular+' / '+cube,
           '', '| Scope | Condition | Comparison | Delta | 95% CI | Result |','|---|---|---|---:|---|---|']
    for r in rows:
        x=r['metric'];d='—' if x is None else f"{x['delta']:.6f}";ci='—' if x is None or 'ci95' not in x else ', '.join(f'{v:.6f}' for v in x['ci95'])
        st=r['status'] if r.get('enters_decision',True) else (r['status'] if x is not None else 'PENDING')+' (report-only)'
        lines.append('| '+' | '.join([r['scope'],str(r['condition']),r['comparison'],d,ci,st])+' |')
    lines+=['', 'Decision: '+json.dumps(result['decision'],sort_keys=True),
            'Report-only diagnostics: '+result.get('report_only_status','complete')]
    output.with_suffix('.md').write_text('\n'.join(lines)+'\n')
    print('\n'.join(lines),flush=True)


def capture_development(args):
    """Real residual-holdout inputs; alternate joint arm only a wiring proxy."""
    c=config(args.config,True)
    prior=rv.frozen_prior(args.prior,args.set)
    audit={}
    e,o,metadata,path,prov,model,ids,_=metrics.development_prepare(args.set,prior,audit)
    del model,ids
    import pool_aware_v7_context_stage_ab as stage
    _,hold,_=stage.split(e,o); records=canonical((hold['elite'],hold['control']))
    wanted={r.source for rs in records for r,_,_ in rs}
    require(wanted<=audit.pop('residual_ids'),'outcome request outside residual')
    outcomes=stat.selected_outcomes(path,wanted)
    require(set(outcomes)<=wanted,'outcomes outside development holdout')
    audit.update(verified=True,validation_pick_label_parses=0,validation_outcome_parses=0,
                 outcome_requested_sources=len(wanted))
    report=read_json(args.joint/'development.json')
    require(report['validation_opened'] is False and args.proxy_arm!=c['recipe']['name'],'development proxy identity')
    proxy=export_arrays(args.joint/f'holdout-probabilities-{args.proxy_arm}.npz',records,True,defaultdict(int))
    raw={row_key(r,k):(r.candidates,r.chosen,proxy[id(r)]) for rs in records for r,_,k in rs}
    t=read_json(args.pooled)
    require(t['phase']=='development' and t['validation_opened'] is False and set(t['formats'])==SETS,'complete development temperatures required')
    temps={args.proxy_arm:{s:t['arms'][args.proxy_arm][s]['temperature_exponent'] for s in ('strict','legacy',CUBE)}}
    # Sentinel patches prove the common capture engine cannot reopen archives.
    with patch.object(refit,'prepare',side_effect=AssertionError('archive read attempted')), \
         patch.object(refit,'traditional',side_effect=AssertionError('Traditional archive read attempted')), \
         patch.object(stat,'selected_outcomes',side_effect=AssertionError('outcome read attempted')):
        capture_format(sid=args.set,evidence=report['evidence_class'],config_path=args.config,joint_folder=args.joint,
            records=records,outcomes=outcomes,metadata=metadata,provenance=prov,
            retrofit_predictions={args.proxy_arm:raw},retrofit_temperatures=temps,
            output=args.output,dry_run=True,read_audit=audit)


def self_test():
    # Exact thresholds, missing coverage, fallback and independent Cube rule.
    def m(delta,lo,hi):return {'delta':delta,'ci95':[lo,hi]}
    require(gate(1,'strict',m(-.1,-.2,0),0,'upper_lt','x')['status']=='FAIL','strict upper boundary')
    require(gate(3,'strict',m(0,-.002,.1),-.002,'lower_ge','x')['status']=='PASS','AUC lower boundary')
    require(gate(6,'strict',{'delta':.01},.01,'point_le','x')['status']=='PASS','tail boundary')
    # condition 3 is reported, never gated (owner, 2026-12-01)
    rows3=[gate(n,'strict',m(.1,.05,.2),0,'upper_lt','x') for n in (1,2,5)]
    rows3[0]['status']=rows3[1]['status']=rows3[2]['status']='PASS'
    rep=gate(3,'strict',m(-.01,-.03,.01),-.002,'lower_ge','x')
    require(rep['status']=='FAIL' and rep['enters_decision'] is False,'condition 3 report-only flag')
    require(max(10000,PROFILES_PER_DRAW)>=PROFILES_PER_DRAW,'pooled profiles generated must cover the per-draw budget')
    require(decide(rows3+[rep],'refit','refit',True)['regular']=='J','report-only condition must not gate')
    def rep_o(sid,ok):return {'set':sid,'outcomes':{'J':{'status':'complete' if ok else 'unavailable'},
                                                     'refit':{'status':'complete' if ok else 'unavailable'}}}
    require(outcome_pair([rep_o('mom',False)],'refit') is None,'unexpected missing outcome evidence must block')
    require(decide(rows3+[gate(4,'strict',m(-.01,-.03,.01),-.001,'lower_ge','x')],'refit','refit',True)['regular']=='refit',
            'gated conditions still decide')
    require(gate(7,'strict',None,0,'upper_lt','x')['status']=='BLOCKED','missing Traditional')
    rows=[dict(scope='strict',status='PASS'),dict(scope='legacy',status='FAIL'),dict(scope=CUBE,status='PASS')]
    require(decide(rows,'refit','off-contrast',True)['regular']=='refit' and decide(rows,'refit','off-contrast',True)[CUBE]=='J','independent Cube rule')
    bank={'names':['J','v6'],'total':[2,1.,2.],'bootstrap':[[2,1.,2.]]*DRAWS}
    x=paired_bank([{'loss':bank}],'loss','J','v6')
    require(x['delta']==-.5 and x['ci95']==[-.5,-.5],'paired exact draw fixture')
    # Regression: same native values in banks with different widths and arm
    # positions; include non-integer losses and multiple decisions per source.
    rng=np.random.default_rng(1863)
    v=[(str(i//3),float(x)) for i,x in enumerate(rng.uniform(.001,15.,549))]
    wide=paired_cluster_bank('hbg','elite',{'v6':v,'J':v,'refit':v,'off-contrast':v})
    narrow=paired_cluster_bank('hbg','elite',{'v6':v,'zero':v})
    exact_control(wide,narrow,'synthetic-width')
    reordered=paired_cluster_bank('hbg','elite',{'J':v,'refit':v,'v6':v})
    require(wide['total'][1]==reordered['total'][3] and
            all(x[1]==y[3] for x,y in zip(wide['bootstrap'],reordered['bootstrap'])),
            'arm order changed exact cluster reduction')
    legacy=combined.cluster_bank('hbg','elite',{'v6':v,'J':v,'refit':v,'off-contrast':v})
    require(legacy['total'][0]==wide['total'][0] and
            all(x[0]==y[0] for x,y in zip(legacy['bootstrap'],wide['bootstrap'])),
            'reviewed draw schedule changed')
    perturbed=list(v);perturbed[0]=(v[0][0],v[0][1]+.001)
    try:
        exact_control(wide,paired_cluster_bank('hbg','elite',{'v6':v,'zero':perturbed}),'negative-fixture')
    except ValueError as e:require('nonexact native' in str(e),'wrong parity rejection')
    else:raise AssertionError('perturbed native value passed exact control')
    try:
        paired_cluster_bank('hbg','elite',{'v6':v,'J':v[::-1]})
    except ValueError as e:require('unpaired source sequence' in str(e),'wrong pairing rejection')
    else:raise AssertionError('unpaired source sequence accepted')
    trad=[{'top1':{'names':['J','v6'],'total':[100,60,61],
                 'bootstrap':[[100,60,61]]*DRAWS},'tail':{'n':100,'J':6,'v6':5}}]
    require(gate('7a','legacy',paired_bank(trad,'top1','J','v6'),-.01,'lower_ge','x')['status']=='PASS'
            and gate('7b','legacy',pooled_tail(trad),.01,'point_le','x')['status']=='PASS','Traditional exact boundary')
    # Callback cannot cause a second validation read by invoking the combined
    # pipeline without externally prepared cohorts.
    try:
        combined.measure_stage('dft',None,None,None,None,None,None,None,acceptance_capture=lambda **kw:None)
    except ValueError as e:
        require('externally prepared' in str(e),'same-read callback rejection')
    else:
        raise AssertionError('acceptance callback allowed a new archive read')
    # Synthetic final fallback mirrors the predeclared combined order.
    d={'release_allowed':False,'recommended':'layer-off off-strong',
       'packages':{'on':{'passes':False},'off':{'passes':True,'arm':'off-strong','powered_cube_card_term':'contrast'}}}
    require(chosen_retrofit(d)==('off-strong','off-contrast'),'retrofit predeclared Cube fallback')
    # Validation/production phase cannot enter a dry-run export. The recipe
    # is a configuration parameter; test a future recipe name and exponents.
    with tempfile.TemporaryDirectory() as td:
        c=Path(td)/'config.json'
        c.write_text(json.dumps({'protocol':'v7-joint-v1','issue':1863,'status':'recipe-frozen',
            'recipe':{'name':'future-J','tau_struct':2.},
            'temperature_exponents':{a:{s:1.2 for s in ('strict','legacy',CUBE)} for a in ('J','v6')},
            'map_b':{'tau_regular':1.6,'tau_powered_cube':1.8}}))
        require(config(c,True)['recipe']['name']=='future-J','recipe parameter is not generic')
        f=Path(td)/'bad.npz'
        np.savez(f,rows=np.arange(1),draft=np.array(['d']),pick=np.array([1]),cohort=np.array([0]),
            chosen=np.array([0]),cand_offsets=np.array([0,2]),card=np.array(['a','b']),
            probability=np.array([.5,.5]),v6_probability=np.array([.5,.5]),phase=np.array([2]))
        try: export_arrays(f,([],[]),True,defaultdict(int))
        except ValueError as e: require('non-residual' in str(e),'wrong rejection')
        else: raise AssertionError('validation rows accepted')
    print('Acceptance gate, exact pairing, independent Cube and validation-export rejection fixtures passed.')


def main():
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument('--self-test',action='store_true')
    p.add_argument('--dry-run',action='store_true')
    p.add_argument('--capture-development',action='store_true')
    p.add_argument('--set',choices=sorted(SETS))
    p.add_argument('--joint',type=Path);p.add_argument('--prior',type=Path);p.add_argument('--pooled',type=Path)
    p.add_argument('--proxy-arm');p.add_argument('--config',type=Path)
    p.add_argument('--input',type=Path);p.add_argument('--decision',type=Path);p.add_argument('--output',type=Path)
    a=p.parse_args()
    if a.self_test:return self_test()
    require(a.config and a.output,'config and output required')
    if a.capture_development:
        require(a.dry_run and a.set and a.joint and a.prior and a.pooled and a.proxy_arm,'development-only capture inputs required')
        return capture_development(a)
    require(a.input,'input reports required')
    with patch.object(refit,'prepare',side_effect=AssertionError('archive read attempted')), \
         patch.object(refit,'traditional',side_effect=AssertionError('Traditional archive read attempted')), \
         patch.object(stat,'selected_outcomes',side_effect=AssertionError('outcome read attempted')):
        return score(folder=a.input,config_path=a.config,decision_path=a.decision,output=a.output,
                     dry_run=a.dry_run,proxy_arm=a.proxy_arm)


if __name__=='__main__': main()
