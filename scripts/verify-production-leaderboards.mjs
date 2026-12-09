// Read-only, private live board parity check. Never log board rows, names,
 // player identifiers, database connection strings or raw error responses.
import {pathToFileURL} from 'node:url';
import {draftRunLeaderboardRows, DRAFT_RUN_LEADERBOARD_ENVIRONMENTS} from '../worker/draft-run-season.mjs';
import {seasonRatingPolicy} from '../worker/season-rating.mjs';

const fail=message=>{throw new Error(message);};
const origin='https://api.packone.pro';
const periodList=['daily','week','season'];
const date=v=>typeof v==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(v);
const bounded=n=>typeof n==='number'&&Number.isFinite(n)&&n>=0&&n<=100;
function monday(day){
  const d=new Date(day+'T12:00:00Z');
  d.setUTCDate(d.getUTCDate()-((d.getUTCDay()+6)%7));
  return d.toISOString().slice(0,10);
}
export function validateBoard(board,environment,period,today,season){
  if(board?.environment!==environment||board?.period!==period||
     !date(board.today)||board.today!==today||!date(board.start)||
     !Array.isArray(board.rows)||board.rows.length>100)fail('Board metadata mismatch');
  const start=period==='daily'?today:period==='week'?monday(today):season?.start_date;
  if(!start||board.start!==start||board.best_of!==(period==='week'?3:null))
    fail('Board date or aggregation mismatch');
  if(period==='season'&&(board.season?.id!==season.id||board.season?.start_date!==start))
    fail('Season metadata mismatch');
  const seen=new Set();
  let lastRank=0,lastScore=Infinity;
  for(const row of board.rows){
    if(typeof row.player_id!=='string'||!row.player_id||seen.has(row.player_id)||
      !Number.isSafeInteger(row.rank)||row.rank<1||row.rank<lastRank||
      !Number.isSafeInteger(row.days)||row.days<1||!bounded(row.score)||
      !bounded(row.average_score)||row.score>lastScore||
      (period==='daily'&&(row.days!==1||row.score!==row.average_score))||
      (period==='season'&&(!bounded(row.rating)||Math.abs(row.rating-row.score)>.051)))
      fail('Board row invariant failed');
    seen.add(row.player_id);lastRank=row.rank;lastScore=row.score;
  }
}
export function sameStandings(actual,expected,period){
  if(actual.length!==expected.length)return false;
  const byId=new Map(expected.map(row=>[row.player_id,row]));
  return actual.every(row=>{
    const e=byId.get(row.player_id);
    return e&&row.rank===e.rank&&row.days===e.days&&
      Math.abs(row.score-e.score)<1e-8&&Math.abs(row.average_score-e.average_score)<1e-8&&
      (period!=='season'||Math.abs(row.rating-e.rating)<1e-8);
  });
}
async function get(path){
  const response=await fetch(origin+path,{
    headers:{accept:'application/json',origin:'https://packone.pro','cache-control':'no-cache'},
    cache:'no-store',redirect:'error',signal:AbortSignal.timeout(30000),
  });
  if(response.status!==200)fail('Live HTTP status mismatch');
  if(!String(response.headers.get('cache-control')||'').includes('no-store'))
    fail('Live cache control mismatch');
  return response.json();
}
async function verifyMarkers(expected){
  for(const service of ['growth','draft','legacy']){
    const data=await get('/'+service+'/health?quick=1');
    if(data.ok!==true||data.release_commit!==expected)fail('Live revision mismatch');
  }
}
async function readBoard(client,environment,period,board){
  // This query executes inside a READ ONLY transaction. The public endpoint
  // may reconcile its own current season; the verifier itself never does.
  await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
  try{
    const now=(await client.query("SELECT (now() AT TIME ZONE 'America/Los_Angeles')::date::text today")).rows[0].today;
    const season=period==='season'?(await client.query(
      'SELECT id,start_date::text FROM draft_run_seasons WHERE start_date<=$1::date AND (end_date IS NULL OR end_date>=$1::date) ORDER BY start_date DESC LIMIT 1',[now])).rows[0]:null;
    validateBoard(board,environment,period,now,season);
    const rows=await draftRunLeaderboardRows((...a)=>client.query(...a),{
      start:board.start,end:now,environment,limit:100,
      bestOf:period==='week'?3:null,
      ratingPolicy:period==='season'?seasonRatingPolicy(environment,board.start):null,
    });
    if(!sameStandings(board.rows,rows,period))fail('Live board differs from production standings');
    await client.query('COMMIT');
  }catch(error){await client.query('ROLLBACK');throw error;}
}
async function main(){
  const expected=process.env.EXPECTED_RELEASE||'';
  if(expected&&!/^[a-f0-9]{40}$/.test(expected))fail('Invalid expected revision');
  if(!process.env.DATABASE_URL)fail('Private production connection required');
  const {Client}=await import('pg');
  const client=new Client({connectionString:process.env.DATABASE_URL,
    options:'-c default_transaction_read_only=on',
    connectionTimeoutMillis:30000,statement_timeout:30000});
  try{
    await client.connect();
    const bound=(await client.query("SELECT current_database()='pack1' AND current_user='pack1_owner' AND current_setting('transaction_read_only')='on' AND EXISTS(SELECT 1 FROM settings WHERE key='mobile_minimum_supported_versions_v1') bound")).rows[0];
    if(bound?.bound!==true)fail('Read-only production database binding failed');
    if(expected)await verifyMarkers(expected);
    for(const environment of DRAFT_RUN_LEADERBOARD_ENVIRONMENTS){
      for(const period of periodList){
        let passed=false;
        for(let attempt=0;attempt<3&&!passed;attempt++){
          try{
            const board=await get('/draft/v1/leaderboard?period='+period+'&environment='+environment);
            await readBoard(client,environment,period,board);passed=true;
          }catch{
            if(attempt<2)await new Promise(resolve=>setTimeout(resolve,2500));
          }
        }
        if(!passed)fail('Leaderboard readback did not converge: '+environment+' '+period);
      }
    }
    if(expected)await verifyMarkers(expected);
    console.log('All nine live leaderboard views match production standings.');
  }finally{await client.end();}
}
if(process.argv[1]&&pathToFileURL(process.argv[1]).href===import.meta.url){
  main().catch(()=>{console.error('Live leaderboard verification failed; no private response details logged.');process.exitCode=1;});
}
