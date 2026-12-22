// Requires a running, signed-in WebUI on localhost.

const base='http://127.0.0.1:8899';
const response=await fetch(`${base}/api/account`,{cache:'no-store'});
const account=await response.json();
const keys=Object.keys(account).sort();
const expected=['avatarUrl','displayName','initials','planType','type'];
const result={status:response.status,keys,hasDisplayName:Boolean(account.displayName),avatarUrl:account.avatarUrl||null};
if(response.ok&&account.avatarUrl){
  const avatar=await fetch(`${base}${account.avatarUrl}`,{cache:'no-store',redirect:'error'});
  result.avatar={status:avatar.status,contentType:avatar.headers.get('content-type'),length:(await avatar.arrayBuffer()).byteLength};
}
const foreignHostResponse=await fetch(`${base}/api/account`,{headers:{'x-forwarded-for':'192.0.2.1'},cache:'no-store'});
result.foreignHostStatus=foreignHostResponse.status;
const blockedRpc=await fetch(base+'/api/rpc', {
  method:'POST', headers:{'content-type':'application/json'},
  body:JSON.stringify({id:991,method:'account/read',params:{}}),
}).then(response=>response.json());
result.blockedRpc=blockedRpc;
console.log(JSON.stringify(result,null,2));
if(response.status!==200||JSON.stringify(keys)!==JSON.stringify(expected)||!account.displayName||'email' in account||'imageUrl' in account||JSON.stringify(account).toLowerCase().includes('token')||(account.avatarUrl&&(!result.avatar?.status||!result.avatar.contentType?.startsWith('image/')||!result.avatar.length))||result.foreignHostStatus!==401||blockedRpc.type!=='rpc/error')process.exit(1);
