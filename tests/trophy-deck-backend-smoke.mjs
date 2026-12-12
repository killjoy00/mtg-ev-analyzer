// Owned-run and locked-pick authorization against an isolated database.
import fs from 'node:fs';
import assert from 'node:assert/strict';
import {decodeTrophyDeckCatalog} from '../worker/trophy-decks.mjs';
import {gateway} from '../edge/gateway.mjs';
import {withPracticeAccess} from './practice-access-fixture.mjs';
import {catalogLoaders} from '../corpus/trophy-decks/index.mjs';
import {corpusMembership} from '../worker/corpus-components.mjs';
import {DRAFT_RUN_CORPUS_VERSION,DRAFT_RUN_SCORING_VERSION} from '../draft-run.mjs';
if(!process.argv.includes('--dev-fixtures'))throw Error('Use an isolated database and --dev-fixtures.');
process.env.DATABASE_URL=fs.readFileSync(process.argv[2],'utf8').trim();
const {default:growth,query}=await import('../worker/growth-function.js');
const {default:api}=await import('../worker/draft-run-function.mjs');
async function call(service,path,body,token,status=200) {
  const request=new Request('https://packone.pro'+path,{method:body===undefined?'GET':'POST',headers:{'content-type':'application/json',...(token?{authorization:'Bearer '+token}:{})},body:body===undefined?undefined:JSON.stringify(body)});
  const result=await withPracticeAccess(request,query,r=>service.fetch(r));
  const value=await result.json();assert.equal(result.status,status,path+' HTTP status');return value;
}
// The real ingress and real owning-run handler are wired together in-process
// against this isolated database. No external gateway or production calls.
const ingressEnv={MODE:'production',NEON_BRANCH_ID:'br-orange-feather-ayps8kep',QUOTA_KEY:'d'.repeat(64),
  NETWORK_QUOTA:{idFromName:n=>n,get:()=>({fetch:async()=>new Response(null,{status:204})})}};
async function nativeDeck(runId,round,token,platform,status=200) {
  const request=new Request(`https://api.packone.pro/draft/v1/runs/${runId}/deck?round=${round}`,{
    headers:{'cf-connecting-ip':'192.0.2.1','x-pack1-mobile-session':token,'x-pack1-client-platform':platform},
  });
  const result=await gateway(request,ingressEnv,async(url,options)=>{
    const parsed=new URL(url);
    const upstream=new Request('https://packone.pro'+parsed.pathname+parsed.search,{method:options.method,headers:options.headers});
    return withPracticeAccess(upstream,query,r=>api.fetch(r));
  });
  assert.equal(result.status,status,platform+' deck read through real ingress and owning-run handler');
  return result.json();
}
const owner=await call(growth,'/v1/session',{displayName:'QA deck owner'});
const other=await call(growth,'/v1/session',{displayName:'QA deck other'});
for(const set of ['fra','hob','powered-cube']) {
const {encoded}=await catalogLoaders[set](),catalog=decodeTrophyDeckCatalog(encoded);
const rows=(await query(`SELECT p.puzzle_id,p.source_draft_hash FROM draft_run_verified_puzzles p WHERE p.set_id=$3 AND p.source_draft_hash IN(SELECT jsonb_array_elements_text($1::jsonb)) AND ${corpusMembership({parameter:2})} LIMIT 8`,[JSON.stringify(Object.keys(catalog.sources)),DRAFT_RUN_CORPUS_VERSION,set])).rows;
assert.equal(rows.length,8,'Real source fixtures are available for '+set);
// Seed only this isolated session. Deck authorization does not depend on the
// mutable selection cache left by other integration suites.
let run=(await query(`INSERT INTO draft_run_sessions(player_id,seed,corpus_version,scoring_version,puzzle_ids,seen_sources,measurement_qa)
 VALUES($1::uuid,'qa-trophy-decks',$2,$3,$4::jsonb,$5::jsonb,true) RETURNING id`,[owner.playerId,DRAFT_RUN_CORPUS_VERSION,DRAFT_RUN_SCORING_VERSION,JSON.stringify(rows.map(row=>row.puzzle_id)),JSON.stringify(rows.map(row=>row.source_draft_hash))])).rows[0];
run=await call(api,`/v1/runs/${run.id}`,undefined,owner.token);
assert.equal(run.answers.length,0);assert.equal(run.current.deckAvailable,undefined);
await call(api,`/v1/runs/${run.id}/deck?round=0`,undefined,owner.token,403);
await call(api,`/v1/runs/${run.id}/deck?round=0`,undefined,other.token,404);
run=await call(api,`/v1/runs/${run.id}/pick`,{revision:run.revision,round:0,puzzleId:run.current.puzzle_id,cardId:run.current.candidates[0].id},owner.token);
assert.equal(run.answers[0].deckAvailable,true);assert.equal(run.answers[0].deck,undefined);
const deck=await call(api,`/v1/runs/${run.id}/deck?round=0`,undefined,owner.token);
assert.equal(deck.deck.reduce((sum,card)=>sum+card.count,0),deck.size);
assert.ok(deck.size>=40);
const expected=catalog.decks[catalog.sources[rows[0].source_draft_hash]];
assert.equal(deck.source.draft_url,expected.draft_url);
assert.deepEqual(deck.deck,expected.deck.map(([card,count])=>({...catalog.cards[card],count})));
assert.deepEqual(deck.sideboard,expected.sideboard.map(([card,count])=>({...catalog.cards[card],count})));
for(const platform of ['ios','android']) {
  assert.deepEqual(await nativeDeck(run.id,0,owner.token,platform),deck);
  await nativeDeck(run.id,1,owner.token,platform,403);
  await nativeDeck(run.id,0,other.token,platform,404);
}
await call(api,`/v1/runs/${run.id}/deck?round=1`,undefined,owner.token,403);
await call(api,`/v1/runs/${run.id}/deck?round=-1`,undefined,owner.token,400);
await call(api,`/v1/runs/${run.id}/deck?round=0`,undefined,other.token,404);
}
console.log('FRA, Hobbit and Cube decks verified: owner-only access, locked-round gating, exact main/sideboard counts, and lazy payloads.');
