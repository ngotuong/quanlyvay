import assert from "node:assert/strict";
import test from "node:test";
import { receiveHeartbeat } from "../../src/lib/notifications/ops-heartbeat.mjs";
const key = "test-credential-only".repeat(2);
const good = {kind:"backup",ok:true};
const send = (data,token=key,handler=()=>true) => receiveHeartbeat(new Request("https://local.test/",{
  method:"POST",headers:{"content-type":"application/json",authorization:"Bearer "+token},body:JSON.stringify(data),
}),key,handler);

test("C136 unauthorized heartbeat never reaches database",async()=>{
  for (const token of ["",key+"1","x".repeat(key.length)]) {
    let called = false;
    assert.equal((await send(good,token,()=>{ called = true; })).status,401);
    assert.equal(called,false);
  }
});
test("C136 accepts only external jobs with matched fixed error codes",async()=>{
  for (const data of [null,{}, {kind:"notification_runner",ok:true},{kind:"unknown",ok:true},
    {...good,code:"BACKUP_FAILED"},{...good,ok:"yes"},{...good,path:"x".repeat(600)},
    {kind:"google_sync",ok:false,code:"BACKUP_FAILED"},{kind:"backup",ok:false,code:"data"}])
    assert.equal((await send(data)).status,400);
  const args=[];
  assert.equal((await send({kind:"google_sync",ok:false,code:"SYNC_FAILED"},key,(...a)=>args.push(a))).status,204);
  assert.deepEqual(args,[["google_sync",false,"SYNC_FAILED"]]);
  assert.equal((await send(good)).status,204);
  assert.equal((await send(good,key,()=>false)).status,503);
});
