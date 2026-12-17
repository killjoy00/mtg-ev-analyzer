import assert from 'node:assert/strict';
import fs from 'node:fs';
import {gunzipSync} from 'node:zlib';
import {choosePracticeSets} from '../scripts/launch-load-practice-picker.mjs';
import {chromium} from 'playwright';
import {publicDraftRunPuzzle,interestingDraftRunPuzzle} from '../draft-run.mjs';
const fixture=JSON.parse(gunzipSync(fs.readFileSync('corpus/draft-run/hob.json.gz'))).find(p=>p.pick_number===1&&interestingDraftRunPuzzle(p));
const browser=await chromium.launch(process.env.CI?{headless:true,channel:'chrome'}:{headless:true});
const page=await browser.newPage({viewport:{width:390,height:844}});
let selected=null,sentFilters=null,currentPracticeSet={set_id:'hob',set_name:'The Hobbit'};
await page.route('**/*.neon.tech/**',async route=>{
 const path=new URL(route.request().url()).pathname;let body={ok:true},status=200;
 if(path==='/v1/session')body={token:'practice-browser'};
 if(path.endsWith('/v1/set-catalog')&&new URL(route.request().url()).searchParams.get('practice')==='1')body={current_practice_set:currentPracticeSet};
 if(path==='/v1/practice-sets')body={sets:[{set_id:'hob',set_name:'The Hobbit',release_date:'2026-08-14'},{set_id:'msh',set_name:'Marvel Super Heroes',release_date:'2026-06-26'},{set_id:'sos',set_name:'Secrets of Strixhaven',release_date:'2026-04-24'}]};
 if(path==='/v1/practice-filters/count'){
   const {filters}=route.request().postDataJSON();
   body=filters.packRarity?{matchingPicks:5,unknownPicks:0,playable:false}:{matchingPicks:1284,unknownPicks:0,playable:true};
 }
 if(path==='/v1/runs'){
   const request=route.request().postDataJSON();selected=request.setIds;sentFilters=request.filters??null;
   if(!selected){status=403;body={error:'A free account is required for regular practice.',capability:'unlimited_regular_practice'};}
   else body={id:'11111111-1111-4111-8111-111111111111',environment:'mixed',run_length:8,round:1,revision:0,answers:[],rerolls:{set:0,pack:2},custom_set_ids:selected,current:publicDraftRunPuzzle(fixture)};
 }
 await route.fulfill({status,contentType:'application/json',body:JSON.stringify(body)});
});
try{
 const base=process.env.PACK1_E2E_URL||'http://127.0.0.1:4173';
 await page.goto(base+'/practice/');
 await page.getByText('Now includes The Hobbit.',{exact:true}).waitFor();
 currentPracticeSet={set_id:'new',set_name:'Fixture New Set'};
 await page.reload();
 await page.getByText('Now includes Fixture New Set.',{exact:true}).waitFor();
 currentPracticeSet=null;
 await Promise.all([page.waitForResponse(r=>new URL(r.url()).searchParams.get('practice')==='1'),page.reload()]);
 assert.equal(await page.locator('[data-practice-new-set]').isVisible(),false);
 await page.goto(base+'/?game=draft-run');
 await page.getByRole('heading',{name:'Keep drafting with a free account'}).waitFor();
 assert.equal(await page.getByRole('button',{name:'Sign in or create an account'}).count(),1);
 assert.equal(await page.getByRole('link',{name:'Back to Dailies'}).count(),1);
 assert.equal(await page.locator('.message-card .button-row').count(),1);
 const signInBox=await page.getByRole('button',{name:'Sign in or create an account'}).boundingBox();
 const backBox=await page.getByRole('link',{name:'Back to Dailies'}).boundingBox();
 assert.ok(signInBox&&backBox);
 const separated=backBox.x>=signInBox.x+signInBox.width-1||backBox.y>=signInBox.y+signInBox.height-1;
 assert.ok(separated,'Practice gate actions must not overlap');
 await page.goto(base+'/?game=draft-run&custom=1');
 await page.getByRole('heading',{name:'Custom Practice'}).waitFor();
 // The latest set leads; the full list stays in the Choose sets dialog.
 assert.equal(await page.locator('[data-set-summary]').textContent(),'The Hobbit');
 assert.equal(await page.locator('[data-set-note]').textContent(),'Latest set');
 assert.equal(await page.getByLabel('Marvel Super Heroes').isVisible(),false);
 assert.equal(await page.getByRole('button',{name:'Latest set only'}).isVisible(),false);
 await page.getByRole('button',{name:'Choose other sets'}).click();
 const dialog=page.getByRole('dialog',{name:'Choose sets'});
 await dialog.waitFor();
 assert.equal(await dialog.locator('input:checked').count(),1);
 // Many sets: search narrows the list, and All sets / Clear change every box.
 await dialog.getByLabel('Search sets').fill('marvel');
 assert.equal(await dialog.locator('[data-set-name]:visible').count(),1);
 await dialog.getByLabel('Search sets').fill('');
 await dialog.getByRole('button',{name:'All sets',exact:true}).click();
 assert.equal(await page.locator('[data-set-summary]').textContent(),'All sets (3)');
 assert.equal(await dialog.locator('[data-chosen-count]').textContent(),'3 sets chosen');
 await dialog.getByRole('button',{name:'Clear',exact:true}).click();
 assert.equal(await page.locator('[data-set-summary]').textContent(),'None chosen');
 await page.getByRole('status').filter({hasText:'Choose at least one set.'}).waitFor();
 await dialog.getByLabel('The Hobbit').check();
 await dialog.getByLabel('Marvel Super Heroes').check();
 await dialog.getByRole('button',{name:'Done'}).click();
 await dialog.waitFor({state:'hidden'});
 assert.equal(await page.locator('[data-set-summary]').textContent(),'The Hobbit, Marvel Super Heroes');
 assert.equal(await page.getByRole('button',{name:'Change sets'}).count(),1);
 // Latest set only returns to the default, and the picker reopens on the full list.
 await page.getByRole('button',{name:'Latest set only'}).click();
 assert.equal(await page.locator('[data-set-summary]').textContent(),'The Hobbit');
 await page.getByRole('button',{name:'Choose other sets'}).click();
 assert.equal(await dialog.getByLabel('Search sets').inputValue(),'');
 await dialog.getByLabel('Marvel Super Heroes').check();
 await page.keyboard.press('Escape');
 await dialog.waitFor({state:'hidden'});
 const status=page.getByRole('status');
 const start=page.getByRole('button',{name:'Start practice',exact:true});
 await status.filter({hasText:'No filters chosen'}).waitFor();
 // Too few matches: a plain explanation, and Start waits for a change.
 await page.getByText('Pack Composition').click();
 await page.getByLabel('Rarity').selectOption({label:'Commons only'});
 await status.filter({hasText:'Not enough picks match these filters.'}).waitFor();
 assert.ok(await start.isDisabled());
 await page.getByLabel('Rarity').selectOption({label:'Any'});
 // A preset fills in its filters and shows the live count.
 await page.getByRole('button',{name:'Expert Mode'}).click();
 assert.equal(await page.getByRole('button',{name:'Expert Mode'}).getAttribute('aria-pressed'),'true');
 await status.filter({hasText:'1,284 picks match'}).waitFor();
 assert.ok(await page.getByLabel('Hard',{exact:true}).isChecked());
 assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=document.documentElement.clientWidth+1));
 await page.screenshot({path:'artifacts/custom-sets-mobile.png',fullPage:true});
 await start.click();
 await page.locator('.run-cards').waitFor();assert.deepEqual([...selected].sort(),['hob','msh']);
 assert.deepEqual(sentFilters,{difficulty:['hard']});
 assert.equal(await page.locator('[data-reroll="set"]').count(),0);
 assert.ok(await page.locator('[data-reroll="pack"]').isVisible());
 assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=document.documentElement.clientWidth+1));
 for(const size of [3,1]){
   await page.goto(base+'/?game=draft-run&custom=1');
   await page.locator('#practice-sets [data-clear]').click();
   const submit=await choosePracticeSets(page,size);
   await submit.click();
   await page.locator('.run-cards').waitFor();
   assert.deepEqual(selected,['hob','msh','sos'].slice(0,size));
   assert.equal(sentFilters,null);
 }
 console.log('Practice access and custom corpus mobile flow passed.');
}finally{await browser.close();}
