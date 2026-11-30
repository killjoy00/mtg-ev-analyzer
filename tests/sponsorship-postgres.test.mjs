// Run on the repository's dedicated LOCAL pack1 fixture database only:
// PACK1_TEST_DATABASE_URL=... node --test tests/sponsorship-postgres.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {randomUUID} from 'node:crypto';

test('candidate schema rejects conflicting concurrent reservations atomically',{skip:!process.env.PACK1_TEST_DATABASE_URL},async()=>{
  const {fixturePool}=await import('./support/postgres-fixture.mjs');
  const pool=fixturePool();
  const client=await pool.connect();
  let created=false;
  const sql=readFileSync(new URL('./support/sponsorship-schema.sql',import.meta.url),'utf8');
  const begin='2026-12-01T00:00:00Z',end='2026-12-31T00:00:00Z';
  const insert=(slot,start=begin,finish=end,state='scheduled')=>pool.query(
    `INSERT INTO public.pack1_sponsorship_campaigns(id,state,sponsor,message,cta,destination,logo_path,starts_at,ends_at,inventory,price_cents)
     VALUES($1,$2,'Fixture Cards','','Visit sponsor','https://example.com/','/assets/sponsors/fixture.webp',$3,$4,ARRAY[$5]::text[],4900) RETURNING id`,
    [randomUUID(),state,start,finish,slot]);
  try{
    // Never alter or drop a preexisting table, even on the local fixture.
    const {rows}=await client.query("SELECT to_regclass('public.pack1_sponsorship_campaigns') AS campaigns,to_regclass('public.pack1_sponsorship_campaign_events') AS events");
    assert.equal(rows[0].campaigns,null);assert.equal(rows[0].events,null);
    await client.query('BEGIN');
    try{await client.query(sql);await client.query('COMMIT');created=true;}
    catch(error){await client.query('ROLLBACK');throw error;}
    const competing=await Promise.allSettled([insert('format_home:powered-cube'),insert('format_home:powered-cube')]);
    assert.equal(competing.filter(r=>r.status==='fulfilled').length,1);
    assert.equal(competing.find(r=>r.status==='rejected').reason.code,'23P01');
    await insert('home_banner');
    await insert('daily_result:powered-cube');
    await insert('format_home:mixed');
    await insert('format_home:latest');
    await insert('format_home:powered-cube',end,'2027-01-30T00:00:00Z');
    await insert('format_home:powered-cube',begin,end,'draft');
    await assert.rejects(insert('format_home:powered-cube',begin,end),{code:'23P01'});
    const count=await pool.query('SELECT count(*)::int n FROM public.pack1_sponsorship_campaigns');
    assert.equal(count.rows[0].n,7);
  }finally{
    try{if(created)await client.query('DROP TABLE public.pack1_sponsorship_campaign_events, public.pack1_sponsorship_campaigns');}
    finally{client.release();await pool.end();}
  }
});
