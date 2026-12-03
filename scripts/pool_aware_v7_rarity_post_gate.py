#!/usr/bin/env python3
"""Apply the owner gate's surviving features, then the original rarity comparison.
No new stage choice, penalties, split, rarity objective, metrics or margins.
"""
import argparse
from collections import Counter
import json
from pathlib import Path
import numpy as np

import pool_aware_v7_per_change_gate as gate
import pool_aware_v7_rarity_shrinkage_ab as rarity
import pool_aware_v7_context_stage_ab as stage
import pool_aware_v7_second_color_ab as ab
import pool_aware_v7_second_color_switches as switches
import pool_aware_gold_second_color_diagnostic as gold
import pool_aware_skill_expansion as exp
import pool_aware_skill_reviewed_validation as reviewed
import pool_aware_v7_refit as refit
import pool_aware_mana_final as mana
from pool_aware_archive import read_json,sha256

PROTOCOL='v7-rarity-post-per-change-gate-v1'
GATE_RUN=46208605290
GATE_HEAD='9b43330053980c78e389ff265f04b5a48b014d32'

def gate_input(path):
    g=read_json(path)
    expected={'protocol':gate.PROTOCOL,'predeclaration':gate.PREDECLARATION,'phase':'residual',
              'partition':'last_30_percent','release_allowed':False,'draws':gold.DRAWS,
              'split_registry_sha256':rarity.SPLIT_SHA,'stage_report_sha256':rarity.STAGE_SHA,
              'feature_sha256':rarity.FEATURE_SHA,'runner_sha256':sha256(Path(gate.__file__)),
              'switches_sha256':sha256(Path(switches.__file__)),
              'diagnostic_sha256':sha256(Path(gold.__file__))}
    if any(g.get(k)!=v for k,v in expected.items()):
        raise ValueError('invalid gate artifact identity')
    if set(g['format_fit_identities'])!=set(exp.SETS):
        raise ValueError('incomplete gate evidence')
    splits={s:r['split'] for s,r in sorted(g['format_fit_identities'].items())}
    if gate.digest(splits)!=rarity.SPLIT_SHA:
        raise ValueError('gate split registry mismatch')
    decision=gate.decide({arm:g['tables']['Strict'][arm]['elite'] for arm in gate.ARMS})
    if decision!=g['decision'] or decision['status']!='decided':
        raise ValueError('unresolved or inconsistent owner gate')
    return g,decision['survivors']

def selected_feature(survivors):
    if all(survivors.values()):
        return rarity.FEATURE_SHA
    # Hash includes both exact code identity and selected switch configuration.
    return gate.digest({'module_sha256':sha256(Path(switches.__file__)),'survivors':survivors})

def authenticate_unchanged(r,sid,g,reference,retained_path=None):
    expected={'protocol':rarity.PROTOCOL,'phase':'residual','set':sid,'release_allowed':False,
              'code_sha256':sha256(Path(rarity.__file__)),'stage_run':rarity.STAGE_RUN,
              'stage_decision_sha256':rarity.STAGE_SHA,'feature_sha256':rarity.FEATURE_SHA,
              'split_registry_sha256':rarity.SPLIT_SHA,'context_structure':'single',
              'split':reference['split'],'card_penalty':reference['card_penalty'],
              'eligible_cards':reference['eligible_cards'],'rarity_snapshot_sha256':rarity.SNAPSHOT_SHA,
              'training_only_model_artifact':True}
    if any(r.get(k)!=v for k,v in expected.items()):raise ValueError('original A+B report identity mismatch')
    fit_info=g['format_fit_identities'][sid]
    if retained_path is not None:
        if fit_info['baseline_source']['type']!='existing rarity zero training model' or sha256(retained_path)!=fit_info['baseline_source']['report_sha256']:
            raise ValueError('retained comparison not the exact file used for the owner gate')
    for c in rarity.COHORTS:
        z=r['training_models'][c]['zero']
        actual=gate.digest((z['context'][0],z['effects'],z['optimizer']))
        if actual!=fit_info['fits'][c]['fit_sha256']:
            raise ValueError('unchanged A+B rarity baseline does not reproduce gate fit '+c)

def changed_measure(sid,prior_folder,stage_path,snapshot_path,survivors):
    ref=rarity.stage_input(stage_path)['formats'][sid]
    if sha256(snapshot_path)!=rarity.SNAPSHOT_SHA:raise ValueError('rarity metadata hash mismatch')
    snap=read_json(snapshot_path)
    if snap.get('protocol')!=rarity.SNAPSHOT_PROTOCOL or set(snap['sets'])!=set(exp.SETS):
        raise ValueError('rarity metadata identity')
    prior=reviewed.frozen_prior(prior_folder,sid)
    e,o,metadata,_,prov,_,_,_=refit.prepare(sid,exp.directory(sid)/'manifest.json',prior,'residual')
    if prov['phase']!='residual' or any(len(rs)!=prior['fit'][c]['decisions'] for c,rs in zip(rarity.COHORTS,(e,o))):
        raise ValueError('residual cohort mismatch')
    train,test,split=stage.split(e,o)
    if split!=ref['split'] or prov!=ref['provenance']:raise ValueError('locked split/source mismatch')
    names={n for c in rarity.COHORTS for r,_,_ in train[c]+test[c] for n in r.candidates}
    pairs={n:rarity.group_for(sid,n,metadata,snap['sets'][sid]) for n in sorted(names)}
    groups={n:v[0] for n,v in pairs.items()};sources={n:v[1] for n,v in pairs.items()}
    rules=mana.index(metadata)
    old=stage.final
    try:
        switches.configure(survivors['A'],survivors['B'])
        stage.final=switches
        # Both arms refit using the original objective, seed and training-only mask.
        models,eligible,penalty=rarity.fit_models(train,rules,groups,False,sid)
        if len(eligible)!=ref['eligible_cards'] or penalty!=ref['card_penalty']:
            raise ValueError('training-only eligibility/penalty parity')
        if not survivors['A']:
            for c in rarity.COHORTS:
                for arm in rarity.ARMS:
                    if abs(models[c][arm]['context'][0][6])>1e-12:
                        raise ValueError('disabled established support unexpectedly active')
        banks={};score_bank=[]
        for c in rarity.COHORTS:
            banks[c],rows=rarity.measure_cohort(sid,c,test[c],rules,models)
            score_bank.extend(rows)
        return {'protocol':rarity.PROTOCOL,'phase':'residual','set':sid,'release_allowed':False,
                'code_sha256':sha256(Path(rarity.__file__)),'stage_run':rarity.STAGE_RUN,
                'stage_decision_sha256':rarity.STAGE_SHA,'context_structure':'single','split':split,
                'evidence_class':ref['evidence_class'],'feature_sha256':selected_feature(survivors),
                'split_registry_sha256':rarity.SPLIT_SHA,
                'features':list(ab.CONTEXT_FEATURES if survivors['A'] else ab.CONTEXT_FEATURES[:6]),
                'context_storage_features':list(ab.CONTEXT_FEATURES),'card_penalty':penalty,
                'eligible_cards':len(eligible),'draws':rarity.DRAWS,
                'rarity_snapshot_sha256':rarity.SNAPSHOT_SHA,'rarity_snapshot_revision':snap['revision'],
                'metadata_sha256':prov['sources']['metadata'],'rarity_provenance':dict(Counter(sources.values())),
                'group_means':{c:models[c]['rarity']['means'] for c in rarity.COHORTS},
                'optimizers':{c:{a:models[c][a]['optimizer'] for a in rarity.ARMS} for c in rarity.COHORTS},
                'rarity_contrast':rarity.rarity_summary(groups,sources,eligible,models),
                'cohorts':banks,'profile_auc':rarity.profile_auc(sid,score_bank),
                'training_models':models,'training_only_model_artifact':True}
    finally:
        stage.final=old
        switches.configure(True,True)

def measure(sid,prior_folder,stage_path,snapshot_path,gate_path,retained_path,output):
    g,survivors=gate_input(gate_path)
    reference=rarity.stage_input(stage_path)['formats'][sid]
    if g['format_fit_identities'][sid]['split']!=reference['split']:
        raise ValueError('gate/stage split parity failure')
    if all(survivors.values()):
        if retained_path:
            r=read_json(retained_path)
            authenticate_unchanged(r,sid,g,reference,retained_path)
            source='reuse authenticated original comparison'
        else:
            tmp=output.parent/'original-rarity-report.json'
            rarity.measure(sid,prior_folder,stage_path,snapshot_path,tmp)
            r=read_json(tmp)
            authenticate_unchanged(r,sid,g,reference)
            tmp.unlink()
            source='complete missing original comparison; exact baseline fit parity'
    else:
        r=changed_measure(sid,prior_folder,stage_path,snapshot_path,survivors)
        source='refit both frozen rarity arms with dropped feature(s) disabled'
    r.update({'post_gate_protocol':PROTOCOL,'post_gate_runner_sha256':sha256(Path(__file__)),
              'per_change_gate_run':GATE_RUN,'per_change_gate_sha256':sha256(gate_path),
              'surviving_changes':survivors,'feature_sha256':selected_feature(survivors),
              'comparison_source':source})
    exp.write(output,r)
    print(json.dumps({'set':sid,'surviving_changes':survivors,'comparison_source':source}),flush=True)

def aggregate(folder,output,summary,gate_path,stage_path):
    g,survivors=gate_input(gate_path)
    stage_result=rarity.stage_input(stage_path)
    reports={}
    for p in sorted(folder.rglob('rarity-report.json')):
        r=read_json(p);sid=r['set']
        expected={'post_gate_protocol':PROTOCOL,'post_gate_runner_sha256':sha256(Path(__file__)),
                  'per_change_gate_run':GATE_RUN,'per_change_gate_sha256':sha256(gate_path),
                  'surviving_changes':survivors,'feature_sha256':selected_feature(survivors),
                  'protocol':rarity.PROTOCOL,'phase':'residual','release_allowed':False,
                  'stage_run':rarity.STAGE_RUN,'stage_decision_sha256':rarity.STAGE_SHA,
                  'split_registry_sha256':rarity.SPLIT_SHA,'context_structure':'single',
                  'rarity_snapshot_sha256':rarity.SNAPSHOT_SHA,'training_only_model_artifact':True}
        if sid in reports or sid not in exp.SETS or any(r.get(k)!=v for k,v in expected.items()):
            raise ValueError('incompatible post-gate rarity report '+sid)
        ref=stage_result['formats'][sid]
        if r['split']!=ref['split'] or r['eligible_cards']!=ref['eligible_cards'] or r['card_penalty']!=ref['card_penalty'] or r['evidence_class']!=ref['evidence_class']:
            raise ValueError('post-gate rarity source/split/eligibility mismatch')
        reports[sid]=r
    if set(reports)!=set(exp.SETS):raise ValueError('missing formats')
    groups=g['groups']
    if [len(groups[k]) for k in ('Strict','Legacy','Powered Cube')]!=[22,8,1]:
        raise ValueError('scope mismatch')
    pooled={k:rarity.pool([reports[s] for s in ids]) for k,ids in groups.items()}
    formats={s:rarity.pool([r]) for s,r in sorted(reports.items())}
    decision=rarity.decide(pooled['Strict'])
    exp.write(output,{'protocol':rarity.PROTOCOL,'post_gate_protocol':PROTOCOL,'phase':'residual',
        'release_allowed':False,'per_change_gate_run':GATE_RUN,'per_change_gate_sha256':sha256(gate_path),
        'surviving_changes':survivors,'stage_run':rarity.STAGE_RUN,'stage_decision_sha256':rarity.STAGE_SHA,
        'feature_sha256':selected_feature(survivors),'split_registry_sha256':rarity.SPLIT_SHA,
        'context_structure':'single','features':list(ab.CONTEXT_FEATURES if survivors['A'] else ab.CONTEXT_FEATURES[:6]),
        'context_storage_features':list(ab.CONTEXT_FEATURES),'rarity_snapshot_sha256':rarity.SNAPSHOT_SHA,
        'selected_training_arm':'rarity' if decision['adopt'] else 'zero','groups':groups,
        'pooled':pooled,'formats':formats,'reports':reports,'decision':decision})
    lines=['# Rarity comparison on owner gate-selected features','',
           'Surviving changes: '+json.dumps(survivors),'Gate SHA256: '+sha256(gate_path),
           'Decision: '+json.dumps(decision),
           'Disabled established_support is a structural zero column with zero fitted coefficient; no stage change.',
           'Original rarity metrics, pooling, bootstrap and margins unchanged.',
           '', '| Scope | Strong zero | Strong rarity | Strong delta [95% CI] | Ordinary zero | Ordinary rarity | Ordinary delta [95% CI] | AUC method | AUC zero | AUC rarity | AUC delta [95% CI] |',
           '|---|---:|---:|---|---:|---:|---|---|---:|---:|---|']
    def cell(x):return f"{x['zero']:.6f} | {x['rarity']:.6f} | {x['delta']:+.6f} [{x['ci95'][0]:+.6f}, {x['ci95'][1]:+.6f}]"
    for scope,v in list(pooled.items())+list(formats.items()):
        e,o=[v['cohorts'][c]['raw_contrast_log_loss'] for c in rarity.COHORTS];a=v['separation']
        lines.append(f"| {scope} | {cell(e)} | {cell(o)} | {a['method']} | {cell(a)} |")
    for sid,r in sorted(reports.items()):
        lines+=['','## '+sid,'Comparison source: '+r['comparison_source'],
                'Rarity provenance: '+json.dumps(r['rarity_provenance']),
                'Cohort group means: '+json.dumps(r['group_means']),
                'Mean contrast, equal card weighting: '+json.dumps(r['rarity_contrast']),
                'Unscaled own-cohort likelihood: '+json.dumps({c:r['cohorts'][c]['summary']['unscaled_own_cohort_log_loss'] for c in rarity.COHORTS})]
    summary.parent.mkdir(parents=True,exist_ok=True)
    summary.write_text('\n'.join(lines)+'\n',encoding='utf8')
    print(json.dumps({'surviving_changes':survivors,'rarity_decision':decision}),flush=True)

def main():
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument('--gate',type=Path);p.add_argument('--stage-decision',type=Path)
    p.add_argument('--set',choices=sorted(exp.SETS));p.add_argument('--prior',type=Path)
    p.add_argument('--rarity-snapshot',type=Path);p.add_argument('--retained',type=Path)
    p.add_argument('--aggregate',type=Path);p.add_argument('--output',type=Path);p.add_argument('--summary',type=Path)
    p.add_argument('--check-gate',action='store_true')
    a=p.parse_args()
    if a.check_gate:
        _,s=gate_input(a.gate)
        print(json.dumps({'surviving_changes':s,'feature_sha256':selected_feature(s)}))
    elif a.aggregate:aggregate(a.aggregate,a.output,a.summary,a.gate,a.stage_decision)
    elif a.set:measure(a.set,a.prior,a.stage_decision,a.rarity_snapshot,a.gate,a.retained,a.output)
    else:p.error('gate-dependent residual comparison required')

if __name__=='__main__':main()
