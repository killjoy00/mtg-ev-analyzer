import assert from 'node:assert/strict';
import {chromium} from 'playwright';

const base=process.env.PACK1_E2E_URL||'http://127.0.0.1:4173';
const browser=await chromium.launch(process.env.CI?{headless:true,channel:'chrome'}:{headless:true});
let page;
const errors=[];

const accountUser={id:'22222222-2222-4222-8222-222222222222',email:'qa@example.invalid',name:'QA Player'};
const disconnected={configured:true,connected:false,membership:null,capabilities:[],support_url:'https://www.patreon.com/c/PackOne'};
const elite={configured:true,connected:true,membership:{effective_state:'elite_entitled',sync_pending:false},capabilities:['custom_corpus','unlimited_cube_practice'],support_url:'https://www.patreon.com/c/PackOne'};
const supporter={configured:true,connected:true,ad_free:true,ads_allowed:false,membership:{effective_state:'active_non_elite',sync_pending:false},capabilities:[],support_url:'https://www.patreon.com/c/PackOne'};
const pending={configured:true,connected:true,membership:{effective_state:'active_non_elite',sync_pending:true},capabilities:[],support_url:'https://www.patreon.com/c/PackOne'};
const notEntitled={configured:true,connected:true,membership:{effective_state:'not_entitled',sync_pending:false},capabilities:[],support_url:'https://www.patreon.com/c/PackOne'};

let signed=false;
let verificationRequired=false;
let patreonStatus=disconnected;
let connectCalls=0;
let linkCalls=0;
let eventNames=[];
let accountSessionRequests=0;

// Each scenario installs its mocks on a distinct browser context. A storage-only
// reset on a reused page can preserve stale auth state across navigations.
async function attachFixtureRoutes(page){
page.on('pageerror',error=>errors.push(error.message));
await page.route('**/leaderboard-config.js',async route=>{
  // Delay module config to expose the site-nav/patreon-page startup race.
  // It must still make a first-party session request before rendering signed-out.
  if(route.request().resourceType()==='script')
    await new Promise(resolve=>setTimeout(resolve,180));
  return route.fulfill({
  status:200,
  contentType:'application/javascript',
  body:`window.PACK1_API={
    firstParty:true,
    authBase:'https://ep-lively-river-b5tky50l.neonauth.c-7.us-east-2.aws.neon.tech/neondb/auth',
    url:'https://api.packone.pro/legacy',
    growthUrl:'https://api.packone.pro/growth',
    draftRunUrl:'https://api.packone.pro/draft'
  };`,
});
});

await page.route('https://api.packone.pro/growth/**',async route=>{
  const path=new URL(route.request().url()).pathname.replace(/^\/growth/,'');
  let body={ok:true},status=200;
  if(path==='/v1/player/session')body={ok:true};
  else if(path==='/v1/account/session'){
    accountSessionRequests++;
    status=signed?200:401;
    body=signed?{user:accountUser,session:{expiresAt:'2099-01-01T00:00:00Z'}}:{error:'Account session required.'};
  } else if(path==='/v1/account/signin'){
    signed=true;body={ok:true,user:accountUser,session:{expiresAt:'2099-01-01T00:00:00Z'}};
  } else if(path==='/v1/account/signup'){
    const input=route.request().postDataJSON();
    if(verificationRequired)body={ok:true,verificationRequired:true,user:{...accountUser,email:input.email,name:'Pack One Player'}};
    else {signed=true;body={ok:true,user:{...accountUser,email:input.email,name:'Pack One Player'},session:{expiresAt:'2099-01-01T00:00:00Z'}};}
  } else if(path==='/v1/account/link-browser'){
    linkCalls++;body={ok:true,merged:false,displayName:'QA Player'};
  } else if(path==='/v1/account/migrate'){
    signed=true;body={ok:true};
  } else if(path==='/v1/patreon/status'){
    body=patreonStatus;
  } else if(path==='/v1/patreon/connect'){
    connectCalls++;
    body={url:'https://www.patreon.com/oauth2/authorize?response_type=code&client_id=fixture&redirect_uri=https%3A%2F%2Fexample.invalid%2Fcallback&scope=identity&state='+String(connectCalls).padStart(64,'a')};
  } else if(path==='/v1/events'){
    const input=route.request().postDataJSON();
    const events=Array.isArray(input?.events)?input.events:[input];
    eventNames.push(...events.map(event=>event?.name).filter(Boolean));
    body={ok:true,accepted:events.length};
  } else if(path==='/v1/profile/me'){
    body={player:{claimed:true,profile_public:false,display_name:'QA Player'},summary:{games:1},achievements:[],by_set:[],best_environments:[],daily_history:[],recent:[],trend:[]};
  }
  await route.fulfill({status,contentType:'application/json',body:JSON.stringify(body)});
});

await page.route('https://ep-lively-river-b5tky50l.neonauth.c-7.us-east-2.aws.neon.tech/**',async route=>{
  const path=new URL(route.request().url()).pathname;
  if(path.endsWith('/sign-in/social'))return route.fulfill({status:200,contentType:'application/json',body:JSON.stringify({url:'https://accounts.google.test/fixture'})});
  if(path.endsWith('/get-session'))return route.fulfill({status:200,contentType:'application/json',body:JSON.stringify({session:{token:'google-session'},user:accountUser})});
  return route.fulfill({status:404,contentType:'application/json',body:JSON.stringify({error:'Not found.'})});
});

await page.route('https://accounts.google.test/**',route=>route.fulfill({contentType:'text/html',body:'<!doctype html><title>Google fixture</title><p>Google</p>'}));
await page.context().route('https://www.patreon.com/**',route=>route.fulfill({contentType:'text/html',body:'<!doctype html><title>Patreon fixture</title><p>Patreon</p>'}));
}

async function reset({isSigned=false,status=disconnected,verify=false}={}){
  signed=isSigned;verificationRequired=verify;patreonStatus=status;connectCalls=0;linkCalls=0;eventNames=[];accountSessionRequests=0;
  const previousContext=page?.context();
  if(page)await page.close();
  // browser.newPage() creates a fresh browser context, isolating cookies,
  // storage, navigation history and account bootstrap for this scenario.
  page=await browser.newPage({viewport:{width:390,height:844}});
  if(previousContext)assert.notEqual(page.context(),previousContext,'scenario must use a fresh browser context');
  await attachFixtureRoutes(page);
  // Some callback scenarios seed sessionStorage before entering the app.
  // Establish the first-party origin without initializing the app or sharing state.
  await page.goto(base+'/leaderboard-config.js');
}

async function fill(kind){
  await page.locator('#account-signin,#account-signup').first().waitFor();
  if(await page.locator('#account-'+kind).count()===0)await page.locator('#account-mode-toggle').click();
  const form=page.locator('#account-'+kind);await form.waitFor();
  await form.locator('[name="email"]').fill('qa@example.invalid');
  await form.locator('[name="password"]').fill('fixture-password-123');
  await form.getByRole('button',{name:kind==='signup'?'Create account':'Sign in',exact:true}).click();
}

try {
  // Visitors see benefits and prices before the separate account connection panel.
  await reset();
  await page.goto(base+'/patreon/?from=nav#connect');
  await page.waitForURL(base+'/elite/?from=nav#connect');
  await page.getByRole('heading',{name:'Sign in to check your membership',exact:true}).waitFor();
  assert.ok(accountSessionRequests>0,'signed-out scenario must request account session');
  assert.equal(await page.getByRole('button',{name:'Sign in to Pack One',exact:true}).count(),1);
  assert.equal(await page.locator('.patreon-troubleshooting').count(),1);
  await page.screenshot({path:'artifacts/ui-patreon-page-signed-out-390.png',fullPage:true});
  assert.equal(await page.locator('.membership-plans article').count(),3);
  assert.match(await page.locator('.membership-plans').textContent(), /\$7\s*\/ month[\s\S]*\$3\s*\/ month/);
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
  assert.equal(await page.locator('#account-signup').count(),0);
  const creatorLink=page.getByRole('link',{name:'Visit Pack One on Patreon',exact:true});
  const [creatorTab,creatorEvent]=await Promise.all([
    page.waitForEvent('popup'),
    page.waitForResponse(response=>new URL(response.url()).pathname==='/growth/v1/events'
      && response.request().postDataJSON()?.events?.some(event=>event.name==='membership_creator_clicked')),
    creatorLink.click(),
  ]);
  await creatorTab.waitForURL('https://www.patreon.com/cw/PackOne');
  assert.ok((await creatorEvent.json()).accepted>=1,'guest creator click is accepted');
  const creatorClicks=creatorEvent.request().postDataJSON().events.filter(event=>event.name==='membership_creator_clicked');
  assert.equal(creatorClicks.length,1);
  assert.equal(creatorClicks[0].props.source,'nav');
  assert.equal(creatorClicks[0].props.context,'web');
  assert.ok(!eventNames.some(name=>['membership_purchase_clicked','membership_checkout_started','membership_provider_opened'].includes(name)));
  assert.equal(connectCalls,0);
  await creatorTab.close();

  // The Supporter purchase goes to its existing tier, separately from linking.
  await reset({isSigned:true,status:disconnected});
  await page.goto(base+'/elite/');
  await page.getByRole('heading',{name:'Connect Patreon to check your membership benefits',exact:true}).waitFor();
  await page.getByRole('button',{name:'Become a Supporter',exact:true}).click();
  await page.waitForURL('https://www.patreon.com/checkout/PackOne?rid=29631835');
  assert.ok(eventNames.includes('membership_checkout_started'));
  assert.equal(connectCalls,0);

  // Apple-backed Elite never sees another purchase or Patreon billing action.
  await reset({isSigned:true,status:{...disconnected,account_capabilities:['custom_corpus','unlimited_cube_practice'],apple_subscription_active:true,ad_free:true,ads_allowed:false}});
  await page.goto(base+'/elite/');
  await page.getByRole('heading',{name:'Elite is active',exact:true}).waitFor();
  assert.equal(await page.locator('[data-membership-purchase]:visible').count(),0);
  assert.equal(await page.locator('[data-patreon-offsite]:visible').count(),0);
  assert.match(await page.locator('[data-patreon-status]').textContent(),/through Apple/);

  // Static archives keep their card art and published evidence for every membership,
  // without marketplace actions for guests or paying members.
  for(const [isSigned,status] of [[false,disconnected],[true,supporter],[true,elite]]) {
    await reset({isSigned,status});
    await page.goto(base+'/sets/msh/');
    await page.locator('.market-card img').first().waitFor({state:'visible'});
    assert.equal(await page.locator('.market-card').count(),5);
    assert.equal(await page.locator('[data-tcgplayer-card],.market-card a,.affiliate-note').count(),0);
  }


  await reset({isSigned:true,status:disconnected});
  await page.goto(base+'/elite/');
  await page.getByRole('heading',{name:'Connect Patreon to check your membership benefits',exact:true}).waitFor();
  assert.ok(accountSessionRequests>0,'fresh signed-in scenario must request account session');
  assert.equal(await page.getByRole('button',{name:'Connect Patreon',exact:true}).count(),1);
  assert.equal(await page.getByRole('link',{name:'View Patreon membership',exact:true}).count(),1);
  assert.doesNotMatch((await page.locator('#app').textContent())||'',/Joining Patreon and connecting Patreon to Pack One are two separate steps/i);
  await page.screenshot({path:'artifacts/ui-patreon-page-unconnected-390.png',fullPage:true});

  await reset({isSigned:true,status:elite});
  await page.goto(base+'/elite/');
  await page.getByRole('heading',{name:'Elite is active',exact:true}).waitFor();
  assert.equal(await page.getByRole('button',{name:'Open Practice',exact:true}).count(),1);
  assert.equal(await page.getByRole('link',{name:'Manage Patreon membership',exact:true}).count(),1);
  await page.setViewportSize({width:1440,height:900});
  await page.screenshot({path:'artifacts/ui-patreon-page-elite-desktop.png',fullPage:true});
  await page.setViewportSize({width:390,height:844});

  // Password auth keeps a separate activation marker through account auth and Patreon OAuth.
  await reset();
  await page.goto(base+'/?patreon=activate');
  await page.locator('#account-signup').waitFor();
  assert.equal((await page.locator('.account-page h1').textContent())?.trim(),'Connect your membership');
  assert.equal(await page.evaluate(()=>Boolean(sessionStorage.getItem('pack1-patreon-activation-v1'))),true);
  await fill('signin');
  await page.waitForURL(/https:\/\/www\.patreon\.com\/oauth2\/authorize/);
  assert.equal(connectCalls,1);
  assert.ok(linkCalls>0);
  assert.ok(eventNames.includes('patreon_activation_started'));
  assert.ok(eventNames.includes('patreon_activation_oauth_started'));
  patreonStatus=elite;
  await page.goto(base+'/?patreon=connected');
  await page.getByText('Elite is active.',{exact:true}).waitFor();
  // Events flush on a 180 ms batch timer and then post asynchronously; a fixed
  // 250 ms wait left too little margin on a loaded runner.
  for(let waited=0;!eventNames.includes('patreon_activation_succeeded')&&waited<5000;waited+=50)await page.waitForTimeout(50);
  assert.ok(eventNames.includes('patreon_activation_succeeded'),'activation success event was not sent within 5 seconds');
  assert.equal(await page.getByRole('link',{name:'Choose your sets',exact:true}).count(),1);
  assert.equal(await page.getByRole('link',{name:'Start Powered Cube practice',exact:true}).count(),1);
  assert.equal(await page.evaluate(()=>sessionStorage.getItem('pack1-patreon-activation-v1')),null,'terminal success clears activation intent');
  await page.screenshot({path:'artifacts/ui-patreon-activation-success-390.png',fullPage:true});

  // Account creation does not bypass verification and retains activation for the eventual verified return.
  await reset({verify:true});
  await page.goto(base+'/?patreon=activate');
  await fill('signup');
  await page.getByText(/We sent a verification link/).waitFor();
  assert.equal(signed,false);
  assert.equal(connectCalls,0);
  assert.equal(await page.evaluate(()=>Boolean(sessionStorage.getItem('pack1-patreon-activation-v1'))),true);

  // Google consumes its one-shot auth flow but the Patreon activation marker survives into Patreon and back.
  await reset();
  await page.goto(base+'/?patreon=activate');
  await page.locator('#account-google').click();
  await page.waitForURL('https://accounts.google.test/fixture');
  await page.goto(base+'/?auth=google&neon_auth_session_verifier=fixture');
  await page.waitForURL(/https:\/\/www\.patreon\.com\/oauth2\/authorize/);
  assert.equal(connectCalls,1);
  patreonStatus=disconnected;
  await page.goto(base+'/?patreon=expired');
  await page.getByText('Your Patreon sign-in expired.',{exact:true}).waitFor();
  assert.equal(await page.evaluate(()=>Boolean(sessionStorage.getItem('pack1-patreon-activation-v1'))),true,'recoverable OAuth result keeps activation intent');
  await page.getByRole('link',{name:'Back to Pack One',exact:true}).click();
  await page.waitForURL(base+'/');
  assert.equal(await page.evaluate(()=>sessionStorage.getItem('pack1-patreon-activation-v1')),null,'deliberate exit clears activation intent');

  // A signed-in, unconnected member starts the authoritative Patreon activation directly.
  await reset({isSigned:true,status:disconnected});
  await page.goto(base+'/?patreon=activate');
  await page.waitForURL(/https:\/\/www\.patreon\.com\/oauth2\/authorize/);
  assert.equal(connectCalls,1);

  // Provider-unavailable and generic callback errors stay distinct and recoverable.
  for(const [result,heading] of [
    ['unavailable','Couldn’t reach Patreon.'],
    ['error','Couldn’t connect Patreon.'],
  ]) {
    await reset({isSigned:true,status:disconnected});
    await page.evaluate(()=>sessionStorage.setItem('pack1-patreon-activation-v1',JSON.stringify({source:'oauth_return'})));
    await page.goto(base+'/?patreon='+result);
    await page.getByText(heading,{exact:true}).waitFor();
    assert.equal(await page.getByRole('button',{name:'Check Patreon again',exact:true}).count(),1);
    assert.equal(connectCalls,0);
  }

  // Already Elite is terminal success and never starts unnecessary OAuth.
  await reset({isSigned:true,status:elite});
  await page.goto(base+'/?patreon=activate');
  await page.getByText('Elite is active.',{exact:true}).waitFor();
  assert.equal(connectCalls,0);
  assert.equal(await page.evaluate(()=>sessionStorage.getItem('pack1-patreon-activation-v1')),null);

  // Supporter gets an unambiguous success, without an Elite purchase claim.
  await reset({isSigned:true,status:supporter});
  await page.goto(base+'/?patreon=activate');
  await page.getByRole('heading',{name:'Supporter is active.',exact:true}).waitFor();
  assert.equal(connectCalls,0);
  assert.equal(await page.evaluate(()=>sessionStorage.getItem('pack1-patreon-activation-v1')),null);
  assert.equal(await page.getByRole('link',{name:'Play the Dailies',exact:true}).count(),1);

  // Real sync_pending is pending even if the last authoritative row was a Supporter.
  await reset({isSigned:true,status:pending});
  await page.goto(base+'/?patreon=activate');
  await page.getByText('Waiting for Patreon to confirm your membership.',{exact:true}).waitFor();
  assert.equal(connectCalls,0);

  // Authoritative non-entitlement is truthful and is not mislabeled pending.
  await reset({isSigned:true,status:notEntitled});
  await page.goto(base+'/?patreon=activate');
  await page.getByText('Patreon is connected, but Elite isn’t active.',{exact:true}).waitFor();
  assert.doesNotMatch((await page.locator('.patreon-activation-page').textContent())||'',/Waiting for Patreon to confirm your membership/i);

  // Provider identity uniqueness gets a safe focused result with no other-account details.
  await reset({isSigned:true,status:disconnected});
  await page.evaluate(()=>sessionStorage.setItem('pack1-patreon-activation-v1',JSON.stringify({source:'oauth_return'})));
  await page.goto(base+'/?patreon=conflict');
  const conflict=(await page.locator('.patreon-activation-page').textContent())||'';
  assert.match(conflict,/already connected to another Pack One account/i);
  assert.doesNotMatch(conflict,/qa@example\.invalid|22222222-2222-4222-8222-222222222222/i);
  assert.equal(connectCalls,0);
  assert.equal(await page.evaluate(()=>sessionStorage.getItem('pack1-patreon-activation-v1')),null,'identity conflict is terminal for this activation attempt');

  // A different Patreon identity cannot silently replace the account's existing provider link.
  await reset({isSigned:true,status:supporter});
  await page.evaluate(()=>sessionStorage.setItem('pack1-patreon-activation-v1',JSON.stringify({source:'oauth_return'})));
  await page.goto(base+'/?patreon=identity-mismatch');
  await page.getByText('This Pack One account is already connected to a different Patreon account.',{exact:true}).waitFor();
  assert.equal(connectCalls,0);
  assert.equal(await page.evaluate(()=>sessionStorage.getItem('pack1-patreon-activation-v1')),null,'identity mismatch is terminal for this activation attempt');

  assert.deepEqual(errors,[]);
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=document.documentElement.clientWidth+1));
  console.log('Patreon activation browser contract passed: auth continuation, two-hop OAuth resume, classification, recovery, conflict safety and terminal cleanup.');
} finally {
  await browser.close();
}
