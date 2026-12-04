// Issue #1863: the PostgreSQL fixture in the declared v7 rollout state.
//
// In the generated v7 rollout commit, scripts/prepare-test-database.mjs applies
// the owner-gated migration 0089 after the release plan, as the v7 release stage
// does in production. Production records its migration ledger long before that
// stage, so a database that holds 0089 never meets the first-ledger baseline
// check. The release-ledger suite still proves that first-ledger path, so in the
// declared state it returns the schema to its state just before 0089, runs the
// real release plan, then applies 0089 again exactly as the v7 release stage
// does (psql, one transaction). Schema definitions only; no row is copied.
//
// The definitions live in the non-public schema pack1_fixture, which the
// baseline schema evidence (public only) never reads.
import {execFileSync} from 'node:child_process';

export const V7_MIGRATION='migrations/0089_v7_findability_serving_policies.sql';
export const V7_DIFFICULTY_MIGRATION='migrations/0090_v7_difficulty_quantiles.sql';

const definitions=`
  SELECT 'function' kind,p.oid::regprocedure::text object,NULL::text relation,pg_get_functiondef(p.oid) definition
  FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
  WHERE n.nspname='public' AND p.prokind='f' AND NOT EXISTS
    (SELECT 1 FROM pg_depend d WHERE d.objid=p.oid AND d.classid='pg_proc'::regclass AND d.deptype='e')
  UNION ALL SELECT 'constraint',x.conname,x.conrelid::regclass::text,pg_get_constraintdef(x.oid)
  FROM pg_constraint x JOIN pg_class c ON c.oid=x.conrelid JOIN pg_namespace n ON n.oid=c.relnamespace
  WHERE n.nspname='public' AND x.contype='c' AND c.relname<>'pack1_applied_migrations'
  UNION ALL SELECT 'trigger',t.tgname,t.tgrelid::regclass::text,pg_get_triggerdef(t.oid)
  FROM pg_trigger t JOIN pg_class c ON c.oid=t.tgrelid JOIN pg_namespace n ON n.oid=c.relnamespace
  WHERE n.nspname='public' AND NOT t.tgisinternal`;

// Called by prepare-test-database.mjs with stage 'before' just before 0089 and
// 'after' just after it.
export async function recordV7Schema(query,stage) {
  await query('CREATE SCHEMA IF NOT EXISTS pack1_fixture');
  await query(`CREATE TABLE IF NOT EXISTS pack1_fixture.v7_schema(stage text NOT NULL CHECK(stage IN ('before','after')),
    kind text NOT NULL,object text NOT NULL,relation text,definition text NOT NULL)`);
  await query('DELETE FROM pack1_fixture.v7_schema WHERE stage=$1',[stage]);
  await query(`INSERT INTO pack1_fixture.v7_schema SELECT $1,* FROM (${definitions}) d`,[stage]);
}

// What differs between a recorded stage and the live schema.
async function differences(query,stage) {
  return (await query(`WITH live AS (${definitions}),saved AS (SELECT kind,object,relation,definition FROM pack1_fixture.v7_schema WHERE stage=$1)
    SELECT coalesce(s.kind,l.kind) kind,coalesce(s.object,l.object) object,coalesce(s.relation,l.relation) relation,
      s.definition saved,l.definition live
    FROM saved s FULL JOIN live l ON l.kind=s.kind AND l.object=s.object AND l.relation IS NOT DISTINCT FROM s.relation
    WHERE s.definition IS DISTINCT FROM l.definition ORDER BY 1,2`,[stage])).rows;
}

// Returns the schema to its recorded state just before 0089. Functions and
// check constraints take their earlier definitions back (0089's constraints,
// like those it replaces, are NOT VALID, so no row is rescanned); triggers 0089
// added are dropped. Objects 0089 added that the baseline evidence ignores (its
// table, column, helper functions and new constraints) stay in place.
export async function restorePreV7Schema(query) {
  const changed=await differences(query,'before'),restored=[];
  const ident=name=>'"'+name.replaceAll('"','""')+'"';
  for(const d of changed) {
    if(d.kind==='function'&&d.saved) await query(d.saved);
    else if(d.kind==='constraint'&&d.saved) {
      if(d.live) await query(`ALTER TABLE ${d.relation} DROP CONSTRAINT ${ident(d.object)}`);
      await query(`ALTER TABLE ${d.relation} ADD CONSTRAINT ${ident(d.object)} ${d.saved}`);
    } else if(d.kind==='trigger'&&!d.saved) await query(`DROP TRIGGER ${ident(d.object)} ON ${d.relation}`);
    else continue;
    restored.push(d.kind+':'+d.object);
  }
  // Only additions the baseline evidence ignores may remain: new functions and
  // new check constraints.
  const remaining=(await differences(query,'before')).filter(d=>d.saved!==null||d.kind==='trigger');
  if(remaining.length)throw Error('Pre-0089 schema not restored: '+remaining.map(d=>d.kind+':'+d.object).join(', '));
  return restored;
}

// Applies 0089 again as the v7 release stage does, then proves the schema equals
// the one the fixture held after 0089.
export async function reapplyV7Migration(query,databaseUrl) {
  execFileSync('psql',[databaseUrl,'-X','-v','ON_ERROR_STOP=1','--single-transaction','-q','-f',V7_MIGRATION,'-f',V7_DIFFICULTY_MIGRATION],{stdio:['ignore','ignore','inherit']});
  const changed=await differences(query,'after');
  if(changed.length)throw Error('The v7 migrations did not restore the staged schema: '+changed.map(d=>d.kind+':'+d.object).join(', '));
}
