#!/usr/bin/env python3
"""Exact artifact-level certification of the frozen J2-s1 module run.

No archive or DB access. Independent exact equality on native v6 control
grades, prediction cluster sums/draws, profile points/draws and Fisher-z
anchors. The authenticated direct-normalization export is not claimed
bit-identical to native reviewed softmax; the latter is used for scoring.
"""
import argparse
import gzip
import hashlib
import json
from pathlib import Path

MODULE_COMMIT='d124aaf613244fd956262075b38d1ae1ff304ac7'
RUN_COMMIT='499c91dec4ea585dafe691f5b90c12b5fbd1807e'
MODULE_SHA='b27a571495e6a24111443ecc733b700548deeb62b4ee380fd7f4a6051777fa5d'
RUN=46332423142
ARM='J2-s1'
SETS=set('blb bro dft dmu dsk ecl eoe fdn fin fra hbg hob ktk lci ltr mh3 mkm mom msh neo one otj pio powered-cube sir snc sos tdm tla tmt woe'.split())

def check(ok,msg):
    if not ok:raise ValueError(msg)

def sha(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()

def read(path):
    if path.suffix=='.gz':
        with gzip.open(path,'rt') as f:return json.load(f)
    return json.loads(path.read_text())

def certify(root,module,output):
    check(sha(module)==MODULE_SHA,'module bytes differ from executed digest')
    formats={}
    for f in sorted(root.rglob('report.json')):
        r=read(f)
        if r.get('protocol')!='v7-joint-reviewed-metrics-v3':continue
        s=r['set'];k=(r['grade_map'],r['metric_phase'])
        check(s in SETS and k not in formats.setdefault(s,{}),'duplicate/unrecognized format view')
        check(r['code_sha256']==MODULE_SHA and r['phase']=='development' and r['validation_opened'] is False
              and r['dry_run'] is True and r['read_audit']['verified'] is True
              and r['read_audit']['validation_pick_label_parses']==0
              and r['read_audit']['validation_outcome_parses']==0,'run/phase/parse audit mismatch '+s)
        check(r['run_id']==46284666821 and r['source_run_id']==(46316888773 if s=='mom' else 46310120996 if s=='woe' else 46284666821),
              'source run mismatch '+s)
        a=r['v6_representation_audit']
        check(a['rows']==sum(r['decisions'].values()) and
              (a['exact_direct_normalization']==a['rows'] or a['exact_reviewed_softmax']==a['rows']),
              'not all native v6 exports authenticated exactly '+s)
        bank=f.parent/'bank.json.gz'
        check(sha(bank)==r['bank_sha256'],'score-bank digest mismatch '+s)
        b=read(bank)
        check(b['set']==s,'bank set mismatch '+s)
        formats[s][k]=(r,b['rows'])
    check(set(formats)==SETS,'missing full 31-format artifacts '+str(sorted(SETS-set(formats))))
    counts={'regular':{'n':0,'v6':0,'J':0},'powered-cube':{'n':0,'v6':0,'J':0}}
    summary={}; configs=set();temps=set()
    for s,views in formats.items():
        check(set(views)=={('A','raw'),('A','tempered'),('B','raw'),('B','tempered')},'missing map/phase '+s)
        root_report,root_bank=views['B','raw']
        zero=[]
        for (m,phase),(r,bank) in views.items():
            configs.add(r['config_sha256']);temps.add(r['temperature_sha256'])
            check([b[:5] for b in bank]==[b[:5] for b in root_bank],'exact v6 grade/band/source bank parity '+s)
            check(r['v6_representation_audit']==root_report['v6_representation_audit'] and
                  r['probability_sha256']==root_report['probability_sha256'] and
                  r['split']==root_report['split'],'row identity mismatch '+s)
            for metric in ('loss','top1'):
                p=r['prediction_banks'][metric];p0=root_report['prediction_banks'][metric]
                i=p['names'].index('v6')+1;j=p0['names'].index('v6')+1
                check(p['total'][0]==p0['total'][0] and p['total'][i]==p0['total'][j]
                      and len(p['bootstrap'])==len(p0['bootstrap'])==400
                      and all(x[0]==y[0] and x[i]==y[j] for x,y in zip(p['bootstrap'],p0['bootstrap'])),
                      'nonexact reviewed v6 cluster sums/draws '+s+' '+metric)
                if phase=='raw':
                    z=p['names'].index('v6-control')+1
                    check(p['total'][i]==p['total'][z] and all(x[i]==x[z] for x in p['bootstrap']),
                          'nonzero v6 cluster control '+s+' '+metric)
                    check(r['prediction'][metric]['v6-control']['delta']==0 and
                          r['prediction'][metric]['v6-control']['ci95']==[0,0],'nonzero prediction control interval '+s)
            p=r['profile_auc'];p0=root_report['profile_auc']
            check(p['status']==p0['status'],'v6 profile availability mismatch '+s)
            if p['status']=='measured':
                check(p['point']['v6']==p0['point']['v6'] and len(p['bootstrap'])==len(p0['bootstrap'])==400,
                      'nonexact v6 profile point '+s)
                check(all((x is None and y is None) or (x is not None and y is not None and x['v6']==y['v6'])
                          for x,y in zip(p['bootstrap'],p0['bootstrap'])),'nonexact v6 profile draws '+s)
                if phase=='raw':
                    check(p['point']['v6']==p['point']['v6-control'] and
                          all(x is None or x['v6']==x['v6-control'] for x in p['bootstrap']),
                          'nonzero profile control '+s)
            if phase=='raw':
                col=5+r['bank_arms'].index('v6-control')
                check(all(b[4]==b[col] for b in bank),'nonexact native v6 control grade '+s)
                z=r['arms']['v6-control'];g=z['guard'];o=z['outcome_study']
                if g['status']=='measured':
                    check(g['v6_below_25']==g['candidate_below_25'] and g['severe_tail_delta']==0 and
                          all(g[k]['delta']==0 and g[k]['ci95']==[0,0] for k in ('raw_log_loss_delta','top1_delta')),
                          'nonzero reviewed guard control '+s)
                if o['status']=='complete':
                    check(o['fisher_sums'][0]==o['fisher_sums'][1] and
                          all(v is None or v[0]==v[1] for v in o['bootstrap_fisher_sums']),
                          'nonexact Fisher-z control '+s)
                    v=z['outcomes_vs_v6']
                    check(v['revised_vs_v6']==v['revised_vs_full']==0 and v['revised_vs_v6_ci95']==[0,0],
                          'nonzero outcome control '+s)
                zero.append({'map':m,'profile_status':p['status'],'outcome_status':o['status']})
        r,_=views['B','tempered'];g=r['arms'][ARM]['guard']
        check(g['status']=='measured','unavailable severe-tail metric '+s)
        k='powered-cube' if s=='powered-cube' else 'regular'
        v=counts[k];v['n']+=g['decisions'];v['v6']+=round(g['v6_below_25']*g['decisions']);v['J']+=round(g['candidate_below_25']*g['decisions'])
        summary[s]={'rows':r['v6_representation_audit']['rows'],
                    'v6_export':r['v6_representation_audit'],'zero_controls':zero}
    check(len(configs)==len(temps)==1,'mixed config or temperature digests')
    for scope,v in counts.items():
        check(v['v6']==v['J'],'agent Map B severe-tail count mismatch '+scope+': '+str(v))
    pooled={}
    for f in sorted(root.rglob('pooled.json')):
        r=read(f)
        if r.get('protocol')!='v7-joint-reviewed-metrics-v3':continue
        m=r['grade_map']
        check(m not in pooled and r['phase']=='development' and r['validation_opened'] is False
              and not r['partial'] and not any(r['missing_formats'].values()),'incomplete pooled report')
        pooled[m]=sha(f)
    check(set(pooled)=={'A','B'},'both pooled reports required')
    report={'certified':True,'run_id':RUN,'run_commit':RUN_COMMIT,'module_commit':MODULE_COMMIT,
            'file':'scripts/pool_aware_v7_joint_metrics.py','sha256':MODULE_SHA,'recipe':ARM,
            'formats':len(formats),'format_views':4*len(formats),'validation_opened':False,'archive_reads':0,
            'exact_native_v6_controls':True,'native_export_representation_distinction':True,
            'map_b_tail_counts':counts,'config_sha256':next(iter(configs)),'temperature_sha256':next(iter(temps)),
            'pooled_reports':pooled,'per_format':summary,'release_allowed':False}
    output.parent.mkdir(parents=True,exist_ok=True)
    output.write_text(json.dumps(report,indent=2,sort_keys=True)+'\n')
    print(json.dumps({k:v for k,v in report.items() if k!='per_format'},indent=2),flush=True)
    return report

def main():
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument('--input',type=Path,required=True);p.add_argument('--module',type=Path,required=True)
    p.add_argument('--output',type=Path,required=True);a=p.parse_args()
    certify(a.input,a.module,a.output)
if __name__=='__main__':main()
