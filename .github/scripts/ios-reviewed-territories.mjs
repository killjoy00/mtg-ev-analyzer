import {createHash} from 'node:crypto';

// The owner authorized this update in the app's existing storefronts.
// This is a read-only precondition. There is no availability write path.
export function territoryFingerprint(request,inventory,available){
  if(request.version!=='1.9.1'||request.build!=='101557'||
     !['submit','status','release'].includes(request.operation))
    throw Error('Unexpected storefront verification target.');
  const all=new Set(inventory);
  if(inventory.length!==175||all.size!==inventory.length||
     !inventory.every(id=>typeof id==='string'&&/^[A-Z]{3}$/.test(id))||
     available.length!==83||new Set(available).size!==83||
     !available.every(id=>all.has(id))||!available.includes('USA')||!available.includes('CAN'))
    throw Error('Storefront inventory differs from the approved release scope.');
  const digest=createHash('sha256').update([...available].sort().join(',')).digest('hex');
  if((request.operation==='release'||Object.hasOwn(request,'territory_digest'))&&
     request.territory_digest!==digest)throw Error('Storefront set differs from submission.');
  return digest;
}
