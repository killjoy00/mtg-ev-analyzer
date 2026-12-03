import {readFileSync,writeFileSync} from 'node:fs';
import assert from 'node:assert/strict';

// This modifies only the disposable build checkout, never the tracked
// default. Signing/release workflows must have a separate reviewed opt-in.
assert.equal(process.env.PACKONE_GOOGLE_PLAY_BILLING_NATIVE,'1','Explicit Play Billing native build mode required');
assert.equal(process.env.PACKONE_BUILD_PROFILE,'production','Play Billing requires the store package identity');
const path=new URL('../package.json',import.meta.url);
const pkg=JSON.parse(readFileSync(path,'utf8'));
const exclude=pkg.expo?.autolinking?.android?.exclude;
assert.ok(Array.isArray(exclude)&&exclude.includes('expo-iap'),'Expected unmodified default exclusion');
pkg.expo.autolinking.android.exclude=exclude.filter(x=>x!=='expo-iap');
writeFileSync(path,JSON.stringify(pkg,null,2)+'\n');
console.log('Explicit isolated Play Billing build: expo-iap native autolinking enabled.');
