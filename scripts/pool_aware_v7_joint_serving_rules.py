#!/usr/bin/env python3
"""Offline strong-player development decisions only; not served inventory."""
import argparse, hashlib, io, itertools, json, zipfile
from pathlib import Path
import numpy as np

MAIN=46284666821
ARMS=('v6','J2','J2-S')
ALL=set('blb bro dft dmu dsk ecl eoe fdn fin fra hbg hob ktk lci ltr mh3 mkm mom msh neo one otj pio powered-cube sir snc sos tdm tla tmt woe'.split())
SELECTABLE={'hbg','pio','sir'}
KEYS=('rows','draft','pick','cohort','chosen','cand_offsets','card','v6_probability')
LABEL='strong development decision proxy; not served inventory'

def grade(r, cap=95):
    return np.floor(cap*np.clip(r,0,1)+.5).astype(int)

def fit_b(r,target):
    # Exact grading-agent round-3 interval search and tie-break.
    c=np.sort(np.log(r[(r>0)&(r<1)])/np.log(24.5/95))
    if not len(c): return 1.
    u=np.unique(c); t=np.r_[u[0]/2,(u[:-1]+u[1:])/2,u[-1]*2,1.]
    n=len(c)-np.searchsorted(c,t,side='right')+np.count_nonzero(r==0)
    n[-1]=np.count_nonzero(grade(r)<25)
    return float(t[np.lexsort((t,abs(t-1),abs(n-target)))[0]])

def extract(z,p):
    o=z['cand_offsets']; size=np.diff(o); n=len(size); c=z['chosen']; mask=z['cohort']==0
    if o[0]!=0 or o[-1]!=len(p) or np.any(size<2) or len(c)!=n or np.any(c<0) or np.any(c>=size) or not np.isin(z['cohort'],[0,1]).all() or len(np.unique(z['rows']))!=n or not np.isfinite(p).all() or np.any(p<0) or not np.allclose(np.add.reduceat(p,o[:-1]),1,atol=1e-7): raise ValueError('invalid export')
    row=np.repeat(np.arange(n),size); order=np.lexsort((z['card'],-p,row)); lead=p[order[o[:-1]]]; second=p[order[o[:-1]+1]]; actual=p[o[:-1]+c]
    return {'actual':(actual/lead)[mask],'runner':(second/lead)[mask],'loss':float(-np.log(np.maximum(actual[mask],1e-300)).sum())}

def load(root,manifest,companion):
    f={}
    for s,(run,artifact,digest) in sorted(manifest.items()):
        if s not in ALL or (run!=MAIN and (not companion or run!=companion or s!='mom')): raise ValueError('unapproved source')
        path=root/f'joint-r3-{s}.zip'
        if hashlib.file_digest(path.open('rb'),'sha256').hexdigest()!=digest: raise ValueError('artifact digest mismatch')
        with zipfile.ZipFile(path) as z:
            # Never extract archives or read any non-holdout table.
            d=json.loads(z.read('development.json'))
            if d['set']!=s or d.get('protocol')!='v7-joint-v1' or d.get('validation_opened') is not False or not d.get('tables_sha256'): raise ValueError('not development')
            base=None; data={}
            for a in ARMS[1:]:
                with np.load(io.BytesIO(z.read(f'holdout-probabilities-{a}.npz')),allow_pickle=False) as q:
                    keys={k:q[k] for k in KEYS}
                    if base is None: base=keys; data['v6']=extract(base,base['v6_probability'])
                    elif any(not np.array_equal(keys[k],base[k]) for k in KEYS): raise ValueError('unpaired arms')
                    data[a]=extract(base,q['probability'])
            mask=base['cohort']==0; n=int(mask.sum()); pick=base['pick'][mask]; draft=base['draft'][mask]
            if np.any(pick<1) or np.any(pick>(11 if s=='powered-cube' else 10)) or n!=d['rows']['holdout_strong']: raise ValueError('wrong slice')
            with np.load(io.BytesIO(z.read('draft-losses.npz')),allow_pickle=False) as q:
                grid=np.array(d['grid']); losses={}
                for a,v in data.items():
                    m=d['arms'][a]['holdout_strong']; losses[a]=q[a+'__loss'].sum(axis=0)
                    if m['decisions']!=n or int(q[a+'__n'].sum())!=n or not np.isclose(v['loss']/n,m['log_loss'],atol=1e-8) or not np.isclose(losses[a][np.where(grid==1)[0][0]],v['loss'],rtol=1e-7): raise ValueError('loss parity')
            f[s]=dict(data=data,pick=pick,draft=draft,n=n,grid=grid,losses=losses,scope='powered-cube' if s=='powered-cube' else 'selectable-only' if s in SELECTABLE else 'strict' if d['evidence_class']=='strict_game_time' else 'legacy',source=[run,artifact,digest,d['tables_sha256']])
    return f

def views(x,tau):
    out={}
    for a,v in x['data'].items():
        for name,t in [('v6',1.)] if a=='v6' else [(a+' raw',1.),(a+' B',tau[a])]:
            out[name]=(grade(v['actual']**(1/t))>=20,np.digitize(grade(v['runner']**(1/t),100),[50,80]))
    return out

def table(v):
    base,bb=v['v6']; n=len(base); out={}
    for a,(ok,b) in v.items():
        out[a]=dict(n=n,fail=int((~ok).sum()),new_fail=int((base&~ok).sum()),new_pass=int((~base&ok).sum()),bands=np.bincount(b,minlength=3).tolist(),matrix=np.bincount(3*bb+b,minlength=9).reshape(3,3).tolist(),eligible_bands=np.bincount(b[ok],minlength=3).tolist())
    return out

def match(groups):
    assigned={}
    def place(i,seen):
        for d in groups[i]:
            if d not in seen:
                seen.add(d)
                if d not in assigned or place(assigned[d],seen): assigned[d]=i; return True
        return False
    return all(place(i,set()) for i in sorted(range(len(groups)),key=lambda i:len(groups[i])))

def supply(s,x,v):
    p=x['pick']; d=x['draft']; windows=list(range(2,10)) if s=='powered-cube' else [2,2,3,4,5,6,7,8] if p.min()==2 else list(range(1,9)); out={}
    for a,(ok,b) in v.items():
        groups={(k,j):set(d[ok&(p==k)&(b==j)]) for k in set(windows) for j in range(3)}
        fills=fallback=0
        for e,h,l in itertools.product(range(5),range(5),range(5,8)):
            if e==h: continue
            bands=[0 if i==e else 2 if i in (h,l) else 1 for i in range(8)]
            g=[groups[k,j] for k,j in zip(windows,bands)]
            exact=match(g); fills+=exact
            g[e]=g[e]|groups[windows[e],1]; fallback+=exact or match(g)
        out[a]=dict(hard=int((ok&(b==2)).sum()),by_pick={str(k):int((ok&(p==k)&(b==2)).sum()) for k in range(1,12 if s=='powered-cube' else 11)},hard_drafts_by_window=[len(groups[k,2]) for k in windows],exact_mix=fills,with_easy_fallback=fallback,patterns=60,windows=windows)
    return out

def analyze(f):
    groups={k:[s for s,x in f.items() if x['scope']==k] for k in ('strict','legacy','powered-cube','selectable-only')}
    def pooled(sets,a,key): return np.concatenate([f[s]['data'][a][key] for s in sets])
    def taus(sets):
        target=int((grade(pooled(sets,'v6','actual'))<25).sum())
        return {a:fit_b(pooled(sets,a,'actual'),target) for a in ARMS[1:]}
    regular=groups['strict']+groups['legacy']; t={'regular':taus(regular),'powered-cube':taus(groups['powered-cube'])}
    vs={s:views(x,t['powered-cube' if s=='powered-cube' else 'regular']) for s,x in f.items()}
    o=dict(label=LABEL,phase='development',validation_opened=False,assessment_opened=False,production_accessed=False,missing=sorted(ALL-set(f)),tau=t,scopes={},formats={})
    for k,sets in groups.items():
        if not sets: continue
        v={a:tuple(np.concatenate([vs[s][a][i] for s in sets]) for i in (0,1)) for a in vs[sets[0]]}; n=len(v['v6'][0]); grid=f[sets[0]]['grid']; display={}
        for a in ARMS:
            if any(not np.array_equal(f[s]['grid'],grid) for s in sets): raise ValueError('grid mismatch')
            loss=sum(f[s]['losses'][a] for s in sets)/n; i=int(np.argmin(loss)); old=np.flatnonzero(np.isin(grid,[1,1.25,1.5,1.75,2,2.25,2.5,3])); j=old[np.argmin(loss[old])]; display[a]=dict(exponent=float(grid[i]),loss=float(loss[i]),raw_loss=float(loss[grid==1][0]),loss_175=float(loss[grid==1.75][0]),historical_grid=float(grid[j]))
        o['scopes'][k]=dict(label=LABEL,formats=sets,n=n,table=table(v),scope_local_tau=taus(sets),display=display)
    for s,x in f.items(): o['formats'][s]=dict(label=LABEL,scope=x['scope'],source=x['source'],n=x['n'],table=table(vs[s]),supply=supply(s,x,vs[s]))
    return o

def self_test():
    assert grade(np.array([19.49,19.5,20])/95).tolist()==[19,20,20]
    assert np.digitize(grade(np.array([.4949,.495,.7949,.795]),100),[50,80]).tolist()==[0,1,1,2]
    assert match([{1,2},{1}]) and not match([{1},{1}])
    r=np.array([.01,.1,.2,.5,1]); assert (grade(r**(1/fit_b(r,2)))<25).sum()==2
    print('synthetic boundaries, tail fit and distinct-source matching passed')

if __name__=='__main__':
    p=argparse.ArgumentParser(description=__doc__); p.add_argument('--input',type=Path); p.add_argument('--manifest',type=Path); p.add_argument('--output',type=Path); p.add_argument('--mom-run-id',type=int); p.add_argument('--self-test',action='store_true'); a=p.parse_args()
    if a.self_test: self_test()
    else:
        if not all([a.input,a.manifest,a.output]): p.error('input, manifest, output required')
        a.output.write_text(json.dumps(analyze(load(a.input,json.loads(a.manifest.read_text()),a.mom_run_id)),indent=2,allow_nan=False)+'\n')
