#!/usr/bin/env python3
"""Residual-only calibrated baseline audit; no original validation or final fit."""
import argparse
from collections import Counter
import hashlib
import json
import math
from pathlib import Path
import numpy as np
from scipy.special import logsumexp
import pool_aware_v7_calibration_layer as layer
from pool_aware_v7_shared_split import split
import pool_aware_skill_reviewed_validation as rv
import pool_aware_v7_refit as refit
import pool_aware_skill_expansion as exp
import pool_aware_mana_final as mana
import pool_aware_mana_parser_v2 as v2
import pool_aware_skill_final_correction as final
import pool_aware_skill_contrast as skill
from pool_aware_archive import read_json, sha256
from pool_aware_v7_partial_credit_gap import pair_rows, cells, cell, pool_cell, cluster, estimate, combine_moments, pattern_report
from pool_aware_diagnostics import grade

PROTOCOL='v7-calibrated-residual-gap-v1'
WEIGHTS_SHA='a050b0d3337ab66b67590bfcab4850d1af49ff2419b74a5af88b68f0361ec4fe'
SPLIT_SHA='5900d0e123acda5e30e8ede8c46358585af7fe5203c9dc36badb25da711b04e2'
FEATURE_SHA='dfa2f13ee92fb60c912346df2ccfc2e5466e86e8a24226df9ee172125f2205ea'
COHORTS=('elite','control')
CUBE='powered-cube'
BANDS=('0-19','20-39','40-59','60-79','80-89','90-95')
GRID=tuple(round(i*.05,2) for i in range(-10,11))
CANDIDATE='late (P1P6+) recognized multicolour fixing source indicator in packs with NO second-colour layer cells, regular formats only; incremental to frozen first-70% selected rarity contrast; before existing half-scale, center and clip'
def digest(obj):
    return hashlib.sha256(json.dumps(obj,sort_keys=True,separators=(',',':'),allow_nan=False).encode()).hexdigest()

def inputs(wpath,rpath):
    if sha256(wpath)!=WEIGHTS_SHA:raise ValueError('weights bytes mismatch')
    w=read_json(wpath);d=read_json(rpath)
    if (w['protocol']!=layer.PROTOCOL or w['phase']!='residual' or w['code']!=layer.code_identity()
        or w['cells']!=list(layer.CELLS) or set(w['formats'])!=set(exp.SETS)
        or w['release_allowed'] or w['new_set_weights']!='pooled_regular'):
        raise ValueError('calibration layer code/scope mismatch')
    p=w['pooled_regular'];vec=np.asarray(p['vector'],float)
    if (vec.shape!=(10,) or not np.all(np.isfinite(vec)) or np.any(np.abs(vec)>=layer.SANITY)
        or p['sanity_violations'] or any(p['weights'][c]!=x for c,x in zip(layer.CELLS,vec))):
        raise ValueError('regular pooled weights failed sanity')
    # Cube uses identity, even if the artifact includes experimental Cube weights.
    if (d['phase']!='residual' or d['release_allowed'] or d['surviving_changes']!={'A':False,'B':False}
        or d['selected_training_arm']!='rarity' or not d['decision']['adopt']
        or d['context_structure']!='single' or len(d['features'])!=6
        or d['split_registry_sha256']!=SPLIT_SHA or d['feature_sha256']!=FEATURE_SHA
        or set(d['reports'])!=set(exp.SETS) or set(d['groups']['Strict'])|set(d['groups']['Legacy'])|set(d['groups']['Powered Cube'])!=set(exp.SETS)):
        raise ValueError('wrong post-gate rarity decision')
    if digest({s:r['split'] for s,r in sorted(d['reports'].items())})!=SPLIT_SHA:
        raise ValueError('split registry mismatch')
    return w,d

def candidate_arrays(records,rules,rv2,models):
    # No layer-cell rows may enter fit or evaluation. The full-window weights
    # are consequently irrelevant to this candidate's independent holdout.
    e,o=(models[c] for c in COHORTS)
    ctx=e['context'][0]
    if len(ctx)!=7 or abs(ctx[6])>1e-12:raise ValueError('A not disabled')
    cards={n:e['effects'].get(n,0.)-o['effects'].get(n,0.) for n in e['effects'].keys()|o['effects'].keys()}
    rows=[]
    for r,pool,k in records:
        if k<6 or any(j!=layer.REFERENCE for j in layer.strata(pool,r.candidates,rv2,rules)):continue
        x=[float(any(len(s.colors&set('WUBRG'))>=2 for s in rules.get(n).sources)) for n in r.candidates]
        if not any(x) or all(x):continue
        f=final.fit_features(r,pool,rules).features
        raw=[sum(a*b for a,b in zip(ff[:6],ctx[:6]))+cards.get(n,0.) for ff,n in zip(f,r.candidates)]
        ix=sorted(range(len(x)),key=lambda i:r.candidates[i])
        rows.append((r.source, np.log([r.support[i] for i in ix]),[raw[i] for i in ix],[x[i] for i in ix],ix.index(r.chosen)))
    if not rows:return None
    width=max(len(r[1]) for r in rows);n=len(rows)
    z=np.full((n,width),-np.inf);raw=np.zeros_like(z);x=np.zeros_like(z)
    y=np.zeros(n,dtype=int);ids=np.zeros(n,dtype=int);imap={s:i for i,s in enumerate(sorted({r[0] for r in rows}))}
    for i,(s,p,a,b,c) in enumerate(rows):
        m=len(p);z[i,:m]=p;raw[i,:m]=a;x[i,:m]=b;y[i]=c;ids[i]=imap[s]
    return z,raw,x,y,ids

def predict(arr,b):
    z,raw,x,_,_=arr;valid=np.isfinite(z)
    d=.5*(raw+b*x);d-=np.sum(np.where(valid,d,0),axis=1,keepdims=True)/valid.sum(axis=1,keepdims=True)
    return z+np.clip(d,-mana.HALF_SPAN,mana.HALF_SPAN)

def pairs(arr,z):
    _,_,x,y,ids=arr;valid=np.isfinite(z)
    q=np.exp(z-logsumexp(z,axis=1)[:,None])
    rr,aa,ll,dd,yy,gg=pair_rows(z,valid,y,q)
    mask=x[rr,aa]!=x[rr,ll[rr]]
    rr,aa,dd,yy,gg=rr[mask],aa[mask],dd[mask],yy[mask],gg[mask]
    sign=2*x[rr,aa]-1
    return rr,aa,ll,yy,gg,sign,ids[rr]

def fit_candidate(arr):
    if arr is None:return 0.
    _,_,_,y,_=arr;ix=np.arange(len(y))
    def objective(b):
        z=predict(arr,b)
        return float(np.mean(logsumexp(z,axis=1)-z[ix,y])+.5*skill.CONTEXT_PENALTY*b*b)
    return min(GRID,key=lambda b:(objective(b),abs(b),b))

def candidate_metrics(arr,b):
    if arr is None:return None
    _,_,_,y,ids=arr;ix=np.arange(len(y))
    z0=predict(arr,0.);z1=predict(arr,b)
    rr,aa,ll,yy,gg,sign,di=pairs(arr,z0)
    d0=z0[rr,aa]-z0[rr,ll[rr]];d1=z1[rr,aa]-z1[rr,ll[rr]]
    p0=np.exp(-np.logaddexp(0,-d0));p1=np.exp(-np.logaddexp(0,-d1))
    # Signed gap: positive means fixing is underpredicted, irrespective of favorite.
    g0=sign*(yy-p0);g1=sign*(yy-p1)
    targets=((gg>=40)&(gg<=69))|(gg>=90)
    l0=np.logaddexp(0,d0)-yy*d0;l1=np.logaddexp(0,d1)-yy*d1
    return {'packs':len(y),'drafts':len(set(ids)),'signed_target_gap':cluster(g0[targets],di[targets]),
        'signed_target_gap_after':cluster(g1[targets],di[targets]),
        'pair_delta':cluster(l1-l0,di),
        'pack_delta':cluster((logsumexp(z1,axis=1)-z1[ix,y])-(logsumexp(z0,axis=1)-z0[ix,y]),ids)}

def audit(sid,records,metadata,cut,vec):
    rules=mana.index(metadata);rv2=v2.index(metadata)
    ordered=sorted(records,key=lambda t:(t[0].event_time,t[0].source,t[2]))
    imap={s:i for i,s in enumerate(sorted({r.source for r,_,_ in ordered}))}
    width=max(len(r.candidates) for r,_,_ in ordered);n=len(ordered)
    q=np.zeros((n,width));z=np.full_like(q,-np.inf)
    fixing=np.zeros_like(q,dtype=bool);supported=np.zeros_like(q);missing=np.zeros_like(q)
    code=np.full(q.shape,-1,dtype=np.int8)
    chosen=np.zeros(n,dtype=int);picks=chosen.copy();draft=chosen.copy();train=np.zeros(n,dtype=bool)
    names=[]
    for i,(r,pool,k) in enumerate(ordered):
        cls=layer.strata(pool,r.candidates,rv2,rules)
        p=tuple(r.support) if sid==CUBE or all(x==layer.REFERENCE for x in cls) else layer.calibrated_support(r.support,pool,r.candidates,rv2,rules,vec)
        f=final.fit_features(r,pool,rules).features
        ix=sorted(range(len(r.candidates)),key=lambda j:r.candidates[j]);m=len(ix)
        q[i,:m]=[p[j] for j in ix];z[i,:m]=np.log(q[i,:m])
        code[i,:m]=[cls[j] for j in ix]
        fixing[i,:m]=[bool(rules.get(r.candidates[j]).sources) for j in ix]
        supported[i,:m]=[f[j][0] for j in ix];missing[i,:m]=[sum(f[j][1:4]) for j in ix]
        names.append(tuple(r.candidates[j] for j in ix))
        chosen[i]=ix.index(r.chosen);picks[i]=k;draft[i]=imap[r.source];train[i]=r.event_time<=cut
        if tuple(grade(p))!=tuple(min(95,math.floor(95*v/max(p)+.5)) for v in p):raise ValueError('linear grade parity')
    br,ba,bl,bd,by,bg=pair_rows(z,np.isfinite(z),chosen,q)
    fav=bl[br];p=q[br,ba]/(q[br,ba]+q[br,fav])
    di=draft[br];pk=picks[br];tr=train[br]
    refpack=~np.any((code>=0)&(code<layer.REFERENCE),axis=1)
    refpair=refpack[br]
    out={}
    for name,m in [('training',tr),('holdout',~tr)]:
        out[name]={'bands':cells(p,by,di,bg,pk,m),
            'reference_only_packs':cells(p,by,di,bg,pk,m&refpair),
            'layer_cell_packs':cells(p,by,di,bg,pk,m&~refpair)}
    # Recurring examples are descriptive, never inputs to the predeclared decision.
    patterns=pattern_report(ordered,names,z,fixing,supported,missing,chosen,picks,draft,train,br,ba,bl,bd,by,bg,p)
    return {'coverage':{'packs':n,'drafts':len(imap),'training_packs':int(train.sum()),'holdout_packs':int((~train).sum()),
        'favorite_chosen':int((chosen==bl).sum()),'off_favorite_chosen':int((chosen!=bl).sum()),
        'comparisons':len(br),'pick_counts':dict(Counter(map(int,picks)))},'partitions':out,'patterns':patterns}

def measure(sid,prior_path,wpath,rpath,output):
    w,d=inputs(wpath,rpath)
    prior=rv.frozen_prior(prior_path,sid)
    e,o,metadata,_,prov,_,_,_=refit.prepare(sid,exp.directory(sid)/'manifest.json',prior,'residual')
    if prov['phase']!='residual' or any(len(rs)!=prior['fit'][c]['decisions'] for c,rs in zip(COHORTS,(e,o))):
        raise ValueError('residual source count mismatch')
    info=w['formats'][sid]['input_identity']
    if (digest(prov)!=info['provenance_sha256'] or prov['sources']!=info['sources'] or prov['windows']!=info['windows']):
        raise ValueError('layer fit archive provenance mismatch')
    tr,te,cut=split(e,o);r=d['reports'][sid]
    if cut!=r['split'] or r['metadata_sha256']!=prov['sources']['metadata'] or not r['training_only_model_artifact']:
        raise ValueError('post-gate shared split/source mismatch')
    models={c:r['training_models'][c]['rarity'] for c in COHORTS}
    if any(models[c]['optimizer']['decisions']!=len(tr[c]) for c in COHORTS):
        raise ValueError('training-fit cohort mismatch')
    # Lock the single candidate coefficient BEFORE evaluating any holdout.
    rules=mana.index(metadata);rv2=v2.index(metadata)
    if sid==CUBE:
        candidate={'coefficient':0.,'training':None,'holdout_elite':None,'holdout_control':None}
    else:
        a=candidate_arrays(tr['elite'],rules,rv2,models)
        b=fit_candidate(a)
        training=candidate_metrics(a,b)
        del a
        candidate={'coefficient':b,'training':training,
            'holdout_elite':candidate_metrics(candidate_arrays(te['elite'],rules,rv2,models),b),
            'holdout_control':candidate_metrics(candidate_arrays(te['control'],rules,rv2,models),b)}
    report=audit(sid,e,metadata,cut['cutoff_inclusive'],w['pooled_regular']['vector'])
    report.update(protocol=PROTOCOL,set=sid,phase='residual',release_allowed=False,split=cut,
        weights_sha256=WEIGHTS_SHA,rarity_sha256=sha256(rpath),feature_sha256=FEATURE_SHA,
        code_sha256=sha256(Path(__file__)),layer_applied=sid!=CUBE,candidate=candidate,
        selected_fit_sha256=digest(models))
    exp.write(output,report)
    print(json.dumps({'set':sid,'coverage':report['coverage'],'candidate':candidate},allow_nan=False),flush=True)

def combine_candidate(rows,key,metric):
    return estimate(combine_moments([r['candidate'][key][metric] for r in rows if r['candidate'][key] is not None]))
def decision(rows,strict,legacy):
    tr=combine_candidate(rows,'training','signed_target_gap')
    te=combine_candidate(strict,'holdout_elite','pack_delta')
    le=combine_candidate(legacy,'holdout_elite','pack_delta')
    pair=combine_candidate(strict,'holdout_elite','pair_delta')
    ctl=combine_candidate(rows,'holdout_control','pack_delta')
    before=combine_candidate(strict,'holdout_elite','signed_target_gap')
    after=combine_candidate(strict,'holdout_elite','signed_target_gap_after')
    sign=1 if (tr['mean'] or 0)>0 else -1
    repeat=sum(1 for r in rows if r['candidate']['training'] is not None and
        (x:=estimate(r['candidate']['training']['signed_target_gap']))['n']>=100 and sign*x['mean']>=.03)
    worst=max([estimate(r['candidate']['holdout_elite']['pack_delta'])['mean'] for r in rows if r['candidate']['holdout_elite'] is not None],default=math.inf)
    def upper(x,b):return x['ci95'] is not None and x['ci95'][1]<=b
    checks={'training_gap_ge_3pp_cluster_ci_excludes_zero':tr['ci95'] is not None and sign*tr['mean']>=.03 and min(sign*x for x in tr['ci95'])>0,
        'training_same_direction_ge_3_formats':repeat>=3,
        'strict_elite_pack_loss_upper_lt_zero':te['ci95'] is not None and te['ci95'][1]<0,
        'strict_elite_pair_loss_upper_lt_zero':pair['ci95'] is not None and pair['ci95'][1]<0,
        'legacy_elite_pack_loss_upper_le_0_001':upper(le,.001),
        'all_regular_control_pack_loss_upper_le_0_001':upper(ctl,.001),
        'max_format_elite_delta_le_0_002':worst<=.002,
        'strict_target_signed_gap_improves':before['mean'] is not None and after['mean'] is not None and abs(after['mean'])<abs(before['mean'])}
    return {'adopt':all(checks.values()),'checks':checks,'training_gap':tr,'training_formats':repeat,
        'strict_elite_pack_delta':te,'legacy_elite_pack_delta':le,'strict_elite_pair_delta':pair,
        'ordinary_pack_delta':ctl,'strict_target_before':before,'strict_target_after':after,
        'worst_format':worst if math.isfinite(worst) else None,'feature':CANDIDATE,
        'fit_rule':'per-format fixed grid [-.5,.5] step .05, minimize first-70% applied conditional log loss + .01*b^2, tie toward zero; no Cube; final refit only if all frozen gates pass'}

def aggregate(folder,wpath,rpath,out):
    w,d=inputs(wpath,rpath);rr={}
    for f in sorted(folder.rglob('calibrated-audit.json')):
        r=read_json(f);s=r['set']
        if (s in rr or s not in exp.SETS or r['protocol']!=PROTOCOL or r['phase']!='residual' or r['release_allowed']
            or r['weights_sha256']!=WEIGHTS_SHA or r['rarity_sha256']!=sha256(rpath) or r['feature_sha256']!=FEATURE_SHA
            or r['code_sha256']!=sha256(Path(__file__)) or r['split']!=d['reports'][s]['split']
            or r['layer_applied']!=(s!=CUBE) or r['selected_fit_sha256']!=digest({c:d['reports'][s]['training_models'][c]['rarity'] for c in COHORTS})):
            raise ValueError('incompatible audit report '+s)
        rr[s]=r
    if set(rr)!=set(exp.SETS):raise ValueError('incomplete 31-format audit')
    scopes={}
    for label,ids in {**d['groups'],'Regular pooled':sorted(set(rr)-{CUBE}),'All':sorted(rr)}.items():
        reports=[rr[s] for s in ids];first=reports[0]['partitions'];scopes[label]={}
        for part in first:
            scopes[label][part]={k:{p:{b:pool_cell([r['partitions'][part][k][p][b] for r in reports])
                for b in first[part][k][p]} for p in first[part][k]} for k in first[part]}
    regular=[rr[s] for s in sorted(set(rr)-{CUBE})]
    dec=decision(regular,[rr[s] for s in d['groups']['Strict']],[rr[s] for s in d['groups']['Legacy']])
    exp.write(out,{'protocol':PROTOCOL,'phase':'residual','release_allowed':False,'weights_sha256':WEIGHTS_SHA,
        'rarity_sha256':sha256(rpath),'split_registry_sha256':SPLIT_SHA,'feature_sha256':FEATURE_SHA,'scopes':scopes,
        'per_format':rr,'decision':dec,'note':'Calibrated baseline is v6 support x frozen full-residual layer weights, no Cube layer. Full-weight residual metrics are descriptive, not independent layer acceptance. Candidate is evaluated only on packs with no layer cells, against training-only selected contrast, so full-residual layer fitting cannot leak into candidate predictions. Uniform generosity gaps and second-colour cells are report-only. No original validation or combined refit.'})
    print(json.dumps({'decision':dec,'regular_holdout_bands':scopes['Regular pooled']['holdout']['bands']['all'],
        'cube_holdout_bands':scopes['Powered Cube']['holdout']['bands']['all']},allow_nan=False),flush=True)

def self_test():
    from pool_aware_v7_partial_credit_gap import self_test as pair_test
    pair_test()
    z=np.log(np.array([[.6,.3,.1],[.5,.4,.1]]));a=(z,np.zeros_like(z),np.array([[0.,1.,0.],[1.,0.,0.]]),np.array([0,1]),np.array([0,1]))
    assert np.allclose(predict(a,0),z)
    assert predict(a,.2)[0,1]>z[0,1] and predict(a,.2)[0,0]<z[0,0]
    assert candidate_metrics(a,0.)['pack_delta'][1]==0.
    print('Calibrated residual audit pair, candidate scale and zero parity passed.')

def main():
    p=argparse.ArgumentParser(description=__doc__);p.add_argument('--self-test',action='store_true')
    p.add_argument('--stage',choices=['check','measure','aggregate']);p.add_argument('--set',choices=sorted(exp.SETS))
    for k in ('prior','weights','rarity','folder','output'):p.add_argument('--'+k,type=Path)
    a=p.parse_args()
    if a.self_test:self_test()
    elif a.stage=='check':
        w,d=inputs(a.weights,a.rarity);print('Verified weights, layer source identity, 31-format rarity decision, A/B dropped, Cube identity.')
    elif a.stage=='measure':measure(a.set,a.prior,a.weights,a.rarity,a.output)
    elif a.stage=='aggregate':aggregate(a.folder,a.weights,a.rarity,a.output)
    else:p.error('stage required; no validation CLI')
if __name__=='__main__':main()
