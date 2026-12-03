#!/usr/bin/env python3
"""#1863 partial-credit calibration discovery, selected residual structure.

Training side ONLY. No holdout metrics, no original validation labels, no
global temperature/exponent/support-scale or other correction. The discovery
report can motivate a separately frozen, context-specific hypothesis; any
subsequent correction must be trained here and checked on the exact shared
residual holdout across formats. No second correction for established color.
"""
import argparse
from collections import Counter, defaultdict
import hashlib
import json
import math
from pathlib import Path
import numpy as np
import pool_aware_v7_selected_structure as selected
import pool_aware_v7_context_stage_ab as stage
import pool_aware_v7_second_color_ab as ab
import pool_aware_mana_final as mana
import pool_aware_skill_reviewed_validation as rv
import pool_aware_v7_refit as refit
import pool_aware_skill_expansion as exp
import pool_aware_skill_contrast as skill
from pool_aware_refit import weights
from pool_aware_archive import read_json, sha256
from pool_aware_diagnostics import grade

PROTOCOL='v7-calibration-training-discovery-ab-v1'
BANDS=('0-19','20-39','40-59','60-79','80-89','90-95')
CUT=np.array([20,40,60,80,90])

def cluster(v,ids):
    """Sufficient moments for a whole-draft cluster-robust mean (not IID)."""
    if not len(v):return [0,0.,0,0.,0.,0.]
    n=np.bincount(ids);s=np.bincount(ids,weights=v,minlength=len(n))
    return [int(n.sum()),float(s.sum()),int(np.count_nonzero(n)),float(n@n),float(s@s),float(n@s)]

def combine_moments(rows):
    return np.sum(rows,axis=0).tolist() if rows else [0,0.,0,0.,0.,0.]

def estimate(m):
    n,s,g,nn,ss,ns=m
    if not n:return {'n':0,'drafts':0,'mean':None,'ci95':None}
    mean=s/n
    se=math.sqrt(max(0.,(ss-2*mean*ns+mean*mean*nn)*g/(g-1)))/n if g>1 else None
    return {'n':int(n),'drafts':int(g),'mean':mean,'ci95':[mean-1.96*se,mean+1.96*se] if se is not None else None}

def cell(p,y,ids):
    return {'expected_sum':float(p.sum()),'observed_sum':int(y.sum()),'gap':cluster(y-p,ids),'observed':cluster(y.astype(float),ids)}

def pool_cell(cells):
    m=estimate(combine_moments([x['gap'] for x in cells]))
    o=estimate(combine_moments([x['observed'] for x in cells]))
    n=m['n']
    return {'comparisons':n,'drafts':m['drafts'],'expected':sum(x['expected_sum'] for x in cells)/n if n else None,
            'observed':o['mean'],'observed_ci95':o['ci95'],'gap':m['mean'],'gap_ci95':m['ci95']}

def logistic(d):
    return np.exp(-np.logaddexp(0.,-d))

def pair_rows(z,valid,chosen,exact_q=None):
    if exact_q is None:
        w=np.exp(z-np.max(z,axis=1,keepdims=True))
        exact_q=w/w.sum(axis=1,keepdims=True)
    lead=np.argmax(exact_q,axis=1)
    mask=valid.copy()
    mask[np.arange(len(z)),lead]=False
    alt_row,alt=np.where(mask&((chosen==lead)[:,None]|(np.arange(z.shape[1])[None,:]==chosen[:,None])))
    d=z[alt_row,alt]-z[alt_row,lead[alt_row]]
    y=(chosen[alt_row]==alt).astype(int)
    g=np.floor(95*exact_q[alt_row,alt]/exact_q[alt_row,lead[alt_row]]+.5).astype(int).clip(0,95)
    return alt_row,alt,lead,d,y,g

def cells(p,y,ids,grades,picks,mask):
    out={}
    for scope,scope_mask in [('all',mask),('p1-8',mask&(picks<=8)),('40-69',mask&(grades>=40)&(grades<=69))]+[(f'p{k}',mask&(picks==k)) for k in range(1,12)]:
        if scope=='40-69':
            out[scope]={'40-69':cell(p[scope_mask],y[scope_mask],ids[scope_mask])}
            continue
        bins=np.digitize(grades,CUT)
        out[scope]={b:cell(p[q],y[q],ids[q]) for i,b in enumerate(BANDS) for q in [scope_mask&(bins==i)]}
    return out

def compact_cells(p,y,ids,g,mask):
    return {b:cell(p[q],y[q],ids[q]) for i,b in enumerate(BANDS) for q in [mask&(np.digitize(g,CUT)==i)]}


def audit(records,metadata,models):
    ordered=sorted(records,key=lambda t:(t[0].event_time,t[0].source,t[2]))
    imap={s:i for i,s in enumerate(sorted({r.source for r,_,_ in ordered}))}
    width=max(len(r.candidates) for r,_,_ in ordered)
    z=np.full((len(ordered),width),-np.inf);q=np.zeros_like(z)
    supported=np.zeros_like(z);missing=np.zeros_like(z);established=np.zeros_like(z)
    fixing=np.zeros_like(z,dtype=bool);classes=np.full(z.shape,'padding',dtype='<U12')
    chosen=np.empty(len(z),dtype=int);picks=chosen.copy();draft=chosen.copy()
    rules=mana.index(metadata);context,cards=selected.params(models)
    for i,(r,pool,k) in enumerate(ordered):
        raw=weights(ab.apply(r,pool,rules,context,cards),skill.APPLY)
        fs=ab.fit_features(r,pool,rules).features
        ix=sorted(range(len(r.candidates)),key=lambda j:r.candidates[j])
        n=len(ix)
        q[i,:n]=[raw[j] for j in ix];z[i,:n]=np.log(q[i,:n])
        supported[i,:n]=[fs[j][0] for j in ix]
        missing[i,:n]=[sum(fs[j][1:4]) for j in ix]
        established[i,:n]=[fs[j][6] for j in ix]
        fixing[i,:n]=[bool(rules.get(r.candidates[j]).sources) for j in ix]
        classes[i,:n]=['source' if rules.get(r.candidates[j]).sources else rules.get(r.candidates[j]).status for j in ix]
        chosen[i]=ix.index(r.chosen);picks[i]=k;draft[i]=imap[r.source]
        if tuple(grade(raw))!=tuple(min(95,math.floor(95*v/max(raw)+.5)) for v in raw):
            raise ValueError('linear raw-grade parity')
    br,ba,bl,bd,by,bg=pair_rows(z,np.isfinite(z),chosen,q)
    fav=bl[br]
    p=q[br,ba]/(q[br,ba]+q[br,fav]);di=draft[br];pk=picks[br]
    delta=supported[br,ba]-supported[br,fav]
    md=missing[br,ba]-missing[br,fav]
    fix=fixing[br,ba].astype(int)-fixing[br,fav].astype(int)
    contexts=np.where((delta>.05)|(md<-.05),'alt-more-mana-fit',
              np.where((delta<-.05)|(md>.05),'fav-more-mana-fit','similar-or-uncommitted'))
    contexts=np.where(fix>0,'alt-is-source',np.where(fix<0,'fav-is-source',contexts))
    stages=np.where(pk<=2,'p1-2',np.where(pk<=5,'p3-5','p6+'))
    groups={}
    for target,band in [('90-95',bg>=90),('40-69',(bg>=40)&(bg<=69))]:
        for st in ('p1-2','p3-5','p6+'):
            for c in ('alt-more-mana-fit','fav-more-mana-fit','similar-or-uncommitted','alt-is-source','fav-is-source'):
                m=band&(stages==st)&(contexts==c)
                groups['|'.join((target,st,c))]=cell(p[m],by[m],di[m])
        # Fixed, separate class and established-support diagnostics.
        for c in ('source','land','readable','unreadable'):
            m=band&(classes[br,ba]==c)
            groups['|'.join((target,'alt-class',c))]=cell(p[m],by[m],di[m])
        # Differences on established support are routed exclusively to A.
        for label,m in [('alt-established',established[br,ba]>established[br,fav]),
                        ('fav-established',established[br,ba]<established[br,fav]),
                        ('equal-established',established[br,ba]==established[br,fav])]:
            m=m&band
            groups['|'.join((target,'A-only-diagnostic',label))]=cell(p[m],by[m],di[m])
    return {'coverage':{'packs':len(ordered),'drafts':len(imap),'comparisons':len(br),'pick_counts':dict(Counter(map(int,picks)))},
            'baseline':cells(p,by,di,bg,pk,np.ones(len(br),dtype=bool)),
            'patterns':groups}

def measure(sid,prior_dir,decision_path,decision_sha,output):
    d=selected.load(decision_path,decision_sha)
    prior=rv.frozen_prior(prior_dir,sid)
    elite,ordinary,metadata,_,prov,_,_,_=refit.prepare(sid,exp.directory(sid)/'manifest.json',prior,'residual')
    train,holdout,cut=stage.split(elite,ordinary)
    models=selected.selected(d,sid,train,cut,prov)
    del elite,ordinary,holdout
    result=audit(train['elite'],metadata,models)
    result.update(protocol=PROTOCOL,set=sid,phase='residual',partition='first_70_percent_training_only',
        release_allowed=False,holdout_scored=False,correction_fitted=False,
        split=cut,split_registry_sha256=selected.SPLIT_SHA,feature_sha256=selected.FEATURE_SHA,
        rarity_decision_sha256=decision_sha,selected_training_arm=d['selected_training_arm'],
        fit_sha256=selected.fit_identity(models),code_sha256=sha256(Path(__file__)),
        evidence_class=d['reports'][sid]['evidence_class'])
    exp.write(output,result)
    print(json.dumps({'set':sid,'coverage':result['coverage'],
        'bands':{k:pool_cell([v]) for k,v in result['baseline']['all'].items()}},allow_nan=False),flush=True)

def aggregate(folder,decision_path,decision_sha,output):
    d=selected.load(decision_path,decision_sha)
    reports={}
    for path in sorted(folder.rglob('discovery.json')):
        r=read_json(path);sid=r['set']
        if (sid in reports or sid not in exp.SETS or r['protocol']!=PROTOCOL or r['phase']!='residual'
            or r['partition']!='first_70_percent_training_only' or r['release_allowed'] or r['holdout_scored']
            or r['correction_fitted'] or r['feature_sha256']!=selected.FEATURE_SHA
            or r['split_registry_sha256']!=selected.SPLIT_SHA or r['rarity_decision_sha256']!=decision_sha
            or r['selected_training_arm']!=d['selected_training_arm'] or r['code_sha256']!=sha256(Path(__file__))
            or r['split']!=d['reports'][sid]['split'] or r['fit_sha256']!=selected.fit_identity(
                {c:d['reports'][sid]['training_models'][c][d['selected_training_arm']] for c in stage.COHORTS})):
            raise ValueError('incompatible training discovery report '+sid)
        reports[sid]=r
    if set(reports)!=set(exp.SETS):raise ValueError('incomplete training discovery')
    scopes={'All formats':list(reports),'Strict':d['groups']['Strict'],'Legacy':d['groups']['Legacy'],
            'Powered Cube':d['groups']['Powered Cube']}
    output_scopes={}
    for label,ids in scopes.items():
        rr=[reports[s] for s in ids]
        bands={k:{b:pool_cell([r['baseline'][k][b] for r in rr]) for b in rr[0]['baseline'][k]} for k in rr[0]['baseline']}
        patterns={k:pool_cell([r['patterns'][k] for r in rr]) for k in rr[0]['patterns']}
        screen=[]
        # Preserve the existing >=3pp / >=3-format / CI-excludes-zero screen
        # as descriptive training-only evidence; not an adoption decision.
        for k,v in patterns.items():
            if 'A-only-diagnostic' in k or v['gap_ci95'] is None:continue
            direction=-1 if k.startswith('90-95|') else 1
            support=sum(1 for r in rr if (q:=pool_cell([r['patterns'][k]]))['comparisons']>=100 and direction*q['gap']>=.03)
            if support>=3 and direction*v['gap']>=.03 and min(direction*x for x in v['gap_ci95'])>0:
                screen.append({'pattern':k,'formats':support,'training_gap':v})
        output_scopes[label]={'bands':bands,'patterns':patterns,'training_screen':screen}
    exp.write(output,{'protocol':PROTOCOL,'phase':'residual','partition':'first_70_percent_training_only',
        'holdout_scored':False,'correction_fitted':False,'release_allowed':False,
        'feature_sha256':selected.FEATURE_SHA,'split_registry_sha256':selected.SPLIT_SHA,
        'rarity_decision_sha256':decision_sha,'selected_training_arm':d['selected_training_arm'],
        'scopes':output_scopes,'per_format':reports,
        'rule':'Report uniform generosity gaps to owner. No global correction. A-only patterns route exclusively to A. No correction selected from holdout; any distinct correction must be explicitly frozen and fitted on training before holdout is scored.'})
    print(json.dumps({k:{'bands':v['bands']['all'],'screen':v['training_screen']} for k,v in output_scopes.items()},allow_nan=False),flush=True)

def self_test():
    q=np.array([[.6,.3,.1],[.5,.4,.1],[.55,.25,.2]])
    z=np.log(q);rr,aa,ll,dd,yy,gg=pair_rows(z,np.isfinite(z),np.array([0,1,2]),q)
    assert rr.tolist()==[0,0,1,2] and aa.tolist()==[1,2,1,2]
    assert yy.tolist()==[0,0,1,1] and gg.tolist()==[48,16,76,35]
    c=pool_cell([cell(np.array([.3,.4,.5]),np.array([0,1,1]),np.array([0,0,1]))])
    assert c['comparisons']==3 and c['drafts']==2 and math.isclose(c['gap'],2/3-.4)
    print('Training discovery pair/grade and whole-draft moments contracts passed.')

def main():
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument('--self-test',action='store_true')
    p.add_argument('--stage',choices=('measure','aggregate'))
    p.add_argument('--set',choices=sorted(exp.SETS))
    for k in ('prior','decision','reports','output'):p.add_argument('--'+k,type=Path)
    p.add_argument('--decision-sha')
    a=p.parse_args()
    if a.self_test:self_test()
    elif a.stage=='measure':measure(a.set,a.prior,a.decision,a.decision_sha,a.output)
    elif a.stage=='aggregate':aggregate(a.reports,a.decision,a.decision_sha,a.output)
    else:p.error('stage required; no holdout or validation CLI')
if __name__=='__main__':main()
