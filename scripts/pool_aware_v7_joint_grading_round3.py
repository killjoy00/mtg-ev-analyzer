#!/usr/bin/env python3
"""Round-3 development only. Same pair/grade rules as round-2 audit."""
import argparse, io, json, zipfile
from pathlib import Path
import numpy as np
ARMS=('J1','J1-no-pair','J2','J2-s1','J1-aux-as','J2-S')
MAP_ARMS=('J2','J2-S')
BANDS=('0-19','20-39','40-59','60-79','80-89','90-95')
CUT=[20,40,60,80,90]
ALL=set('blb bro dft dmu dsk ecl eoe fdn fin fra hbg hob ktk lci ltr mh3 mkm mom msh neo one otj pio powered-cube sir snc sos tdm tla tmt woe'.split())
EXCLUDE={'hbg','pio','sir'}
KEYS=('rows','draft','pick','cohort','chosen','cand_offsets','card','v6_probability')
def grade(r):return np.floor(95*np.clip(r,0,1)+.5).astype(np.int16)
def prob(r):return r/(1+r)
def extract(z,p):
    off=z['cand_offsets'];size=np.diff(off);n=len(size);card=z['card'];chosen=z['chosen'];cohort=z['cohort'];pick=z['pick']
    if (off[0]!=0 or off[-1]!=len(p) or len(card)!=len(p) or np.any(size<2) or len(chosen)!=n or np.any(chosen<0) or np.any(chosen>=size) or len(cohort)!=n or len(pick)!=n or len(z['draft'])!=n or len(np.unique(z['rows']))!=n or not np.isin(cohort,[0,1]).all() or not np.isfinite(p).all() or np.any(p<0) or not np.allclose(np.add.reduceat(p,off[:-1]),1,atol=1e-7)):raise ValueError('invalid export')
    row=np.repeat(np.arange(n),size);ix=np.arange(len(p));c=off[:-1]+chosen
    order=np.lexsort((card,-p,row));lead=order[off[:-1]];second=order[off[:-1]+1]
    r=np.clip(p/p[lead[row]],0,1);strong=cohort==0
    mask=strong[row]&(ix!=lead[row])&(p>0)&((c[row]==lead[row])|(ix==c[row]))
    _,ids=np.unique(z['draft'][strong],return_inverse=True);rowids=np.full(n,-1,dtype=np.int64);rowids[strong]=ids
    return dict(actual=r[c[strong]],runner=r[second[strong]],r=r[mask],y=(ix[mask]==c[row[mask]]).astype(np.int8),draft=rowids[row[mask]],pick=pick[row[mask]],ndraft=len(np.unique(ids)),n=int(strong.sum()),top1=int((c[strong]==lead[strong]).sum()),loss=float(-np.log(np.maximum(p[c[strong]],1e-300)).sum()))
def load(path):
    f={}
    for p in sorted(path.glob('*.zip')):
        with zipfile.ZipFile(p) as z:
            names=z.namelist();ds=[x for x in names if Path(x).name=='development.json']
            if not ds:continue
            if len(ds)!=1:raise ValueError('ambiguous artifact')
            prefix=ds[0][:-len('development.json')];d=json.loads(z.read(ds[0]));s=d['set']
            if s in EXCLUDE:continue
            if s not in ALL or s in f or d.get('protocol')!='v7-joint-v1' or d.get('validation_opened') is not False or not d.get('tables_sha256'):raise ValueError('not unique development format')
            data={};base=None
            for a in ARMS:
                with np.load(io.BytesIO(z.read(prefix+f'holdout-probabilities-{a}.npz')),allow_pickle=False) as q:
                    keys={k:q[k] for k in KEYS}
                    if base is None:
                        base=keys
                        if np.any(base['pick']<1) or np.any(base['pick']>(11 if s=='powered-cube' else 10)):raise ValueError('pick slice')
                        data['v6']=extract(base,base['v6_probability'])
                    elif any(not np.array_equal(keys[k],base[k]) for k in KEYS):raise ValueError('unpaired export '+s+' '+a)
                    data[a]=extract(base,q['probability'])
            with np.load(io.BytesIO(z.read(prefix+'draft-losses.npz')),allow_pickle=False) as q:
                losses={}
                for a,x in data.items():
                    e=d['arms'][a]['holdout_strong'];losses[a]=q[a+'__loss'].sum(axis=0)
                    if x['n']!=d['rows']['holdout_strong'] or x['n']!=e['decisions'] or x['n']!=int(q[a+'__n'].sum()) or not np.isclose(x['loss']/x['n'],e['log_loss'],atol=1e-8):raise ValueError('parity '+s+' '+a)
                    x['official_top1']=int(q[a+'__hits'].sum())
            f[s]=(d,data,losses);print('verified',s,data['v6']['n'],flush=True)
    return f
def pool(f,sets,a):
    xs=[f[s][1][a] for s in sets];d={k:np.concatenate([x[k] for x in xs]) for k in ('actual','runner','r','y','pick')};d['draft']=np.concatenate([x['draft']+sum(z['ndraft'] for z in xs[:i]) for i,x in enumerate(xs)]);d['n']=sum(x['n'] for x in xs);d['ndraft']=sum(x['ndraft'] for x in xs);d['top1_tie_rule_delta']=sum(x['top1']-x['official_top1'] for x in xs);return d
def cell(p,y,ids):
    n=len(y)
    if not n:return dict(n=0,expected_sum=0.,observed_sum=0,oe=None,gap=None,gap_ci95=None)
    e=float(p.sum());o=int(y.sum());gap=(o-e)/n;counts=np.bincount(ids);res=np.bincount(ids,weights=y-p,minlength=len(counts));g=int(np.count_nonzero(counts));se=np.sqrt(np.sum((res-gap*counts)**2)*g/(g-1))/n if g>1 else None
    return dict(n=n,drafts=g,expected_sum=e,observed_sum=o,expected=e/n,observed=o/n,oe=o/e if e else None,gap=gap,gap_ci95=[gap-1.96*se,gap+1.96*se] if se is not None else None)
def bands(x,g,expected,mask=None):
    b=np.digitize(g,CUT);mask=np.ones(len(b),dtype=bool) if mask is None else mask;return {name:cell(expected[m],x['y'][m],x['draft'][m]) for i,name in enumerate(BANDS) for m in [mask&(b==i)]}
def audit(x,a):
    r=x['r'];p=prob(r**a);g=grade(r**a);return dict(all=bands(x,g,p),p1_8=bands(x,g,p,x['pick']<=8),by_pick={str(k):bands(x,g,p,x['pick']==k) for k in np.unique(x['pick'])},fixed_raw_bands=bands(x,grade(r),p))
def fit_b(r,target):
    c=np.sort(np.log(r[(r>0)&(r<1)])/np.log(24.5/95))
    if not len(c):return 1.
    u=np.unique(c);tau=np.r_[u[0]/2,(u[:-1]+u[1:])/2,u[-1]*2,1.];count=len(c)-np.searchsorted(c,tau,side='right')+np.count_nonzero(r==0);count[-1]=np.count_nonzero(grade(r)<25);i=np.lexsort((tau,abs(tau-1),abs(count-target)))[0];return float(tau[i])
def fit_c(x):
    r,y=x['r'],x['y'];best=None
    for tau in np.arange(10,321)/40:
        m=r**(1/tau);b=np.digitize(grade(m),CUT);e=np.bincount(b,weights=prob(m),minlength=6)[1:4];o=np.bincount(b,weights=y,minlength=6)[1:4]
        if np.any(e<20):continue
        key=(float(np.sum((o/e-1)**2)),abs(tau-1),float(tau))
        if best is None or key<best:best=key
    return None if best is None else dict(tau=best[2],objective=best[0])
def metrics(x,tau,a=None):
    r=x['r'];m=r**(1/tau);g=grade(m);actual=grade(x['actual']**(1/tau));result=dict(tau=tau,below25=float(np.mean(actual<25)),below40=float(np.mean(actual<40)),mean_grade=float(actual.mean()),runner_ge80=float(np.mean(grade(x['runner']**(1/tau))>=80)),current_floor_fail=float(np.mean(grade(x['actual'])<20)),mapped_floor_fail=float(np.mean(actual<20)),grade_implied_oe=bands(x,g,prob(m)),raw_model_oe=bands(x,g,prob(r)))
    if a is not None:result['tempered_model_oe']=bands(x,g,prob(r**a))
    return result
def dispersion(v):
    t=np.array([x for x in v.values() if x is not None]);return dict(per_format=v,n=len(t),min=float(t.min()),q25=float(np.quantile(t,.25)),median=float(np.median(t)),q75=float(np.quantile(t,.75)),max=float(t.max()),sd=float(t.std())) if len(t) else dict(per_format=v,n=0)
def difficulty(v,j):
    def one(r):
        b=np.digitize(np.floor(100*r+.5).astype(int),[50,80]);return dict(quantiles=dict(zip(['p10','p25','p50','p75','p90'],map(float,np.quantile(r,[.1,.25,.5,.75,.9])))),mean=float(r.mean()),band_shares=dict(zip(['easy','medium','hard'],(np.bincount(b,minlength=3)/len(b)).tolist())))
    return dict(v6=one(v),joint=one(j),paired_mean_delta=float((j-v).mean()))
def analyze(f,official=None):
    scopes={'strict':sorted(s for s in f if s!='powered-cube' and f[s][0]['evidence_class']=='strict_game_time'),'legacy':sorted(s for s in f if s!='powered-cube' and f[s][0]['evidence_class']!='strict_game_time'),'powered-cube':['powered-cube'] if 'powered-cube' in f else []}
    if official is not None:
        if official.get('protocol')!='v7-joint-v1' or official.get('phase')!='development' or official.get('validation_opened') is not False or set(official['formats'])!=ALL or set(f)!=ALL-EXCLUDE or any(scopes[s]!=sorted(official['scopes'][s]) for s in scopes):raise ValueError('complete official round-3 coverage required')
    out=dict(phase='development',validation_opened=False,release_allowed=False,temperature_source='raw only' if official is None else 'explicit complete round-3 pooled.json',missing_formats=sorted(ALL-EXCLUDE-set(f)),scopes={},table_digests={s:d[0]['tables_sha256'] for s,d in f.items()})
    for scope,sets in scopes.items():
        if not sets:continue
        print('scope',scope,sets,flush=True);xs={a:pool(f,sets,a) for a in ('v6',*ARMS)};v=xs['v6'];ts={}
        if official is not None:
            for a,x in xs.items():
                m=official['arms'][a][scope];grids={tuple(f[s][0]['grid']) for s in sets}
                if len(grids)!=1:raise ValueError('inconsistent temperature grids')
                loss=sum(f[s][2][a] for s in sets);t=float(next(iter(grids))[int(np.argmin(loss))])
                if m['decisions']!=x['n'] or not np.isclose(t,m['temperature_exponent']):raise ValueError('official count or temperature mismatch')
                ts[a]=t
        q=dict(formats=sets,n=v['n'],drafts=v['ndraft'],temperatures=ts,v6=metrics(v,1.,ts.get('v6')),arms={})
        for a,x in xs.items():
            z=dict(raw=audit(x,1.),top1_tie_rule_delta=x['top1_tie_rule_delta'])
            if a in ts:z['tempered']=audit(x,ts[a])
            if a in ARMS:z['linear']=metrics(x,1.,ts.get(a));z['difficulty']=difficulty(v['runner'],x['runner'])
            if a in MAP_ARMS:
                print('fit',scope,a,flush=True);target=int(np.count_nonzero(grade(v['actual'])<25));b=fit_b(x['actual'],target);c=fit_c(x);z['maps']={'a':z['linear'],'b':metrics(x,b,ts.get(a)),'c':metrics(x,c['tau'],ts.get(a)) if c else None};z['maps']['b']['tail_delta']=z['maps']['b']['below25']-q['v6']['below25']
                if c:z['maps']['c']['objective']=c['objective']
                b_local={};c_local={}
                for s in sets:
                    v0,j0=f[s][1]['v6'],f[s][1][a];b_local[s]=fit_b(j0['actual'],int(np.count_nonzero(grade(v0['actual'])<25)));c0=fit_c(j0);c_local[s]=c0['tau'] if c0 else None
                z['tau_dispersion']={'a':dispersion({s:1. for s in sets}),'b':dispersion(b_local),'c':dispersion(c_local)}
            q['arms'][a]=z
        out['scopes'][scope]=q
    return out
def main():
    p=argparse.ArgumentParser(description=__doc__);p.add_argument('--input',type=Path,required=True);p.add_argument('--output',type=Path,required=True);p.add_argument('--run-id',type=int,required=True);p.add_argument('--mom-run-id',type=int);p.add_argument('--pooled',type=Path);a=p.parse_args()
    if a.pooled and not a.mom_run_id:p.error('complete companion run ID required with official pooled file')
    f=load(a.input);o=analyze(f,json.loads(a.pooled.read_text()) if a.pooled else None);o.update(run_id=a.run_id,mom_run_id=a.mom_run_id);a.output.write_text(json.dumps(o,indent=2,allow_nan=False)+'\n');print('wrote',a.output,flush=True)
if __name__=='__main__':main()
