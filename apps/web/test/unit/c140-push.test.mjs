import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { buildPushPayload } from "../../src/lib/notifications/payload.mjs";

const scope = "a".repeat(32);
const origin = "https://tindung.vercel.app";
const state = { scope, revision: "9007199254740993", privatePush: true };
const payload = buildPushPayload({ title: "Sensitive", body: "Test 50000", unreadCount: 3, origin,
  path: "/loans/fake", tag: "opaque", state });
const script = name => readFileSync(new URL("../../public/"+name,import.meta.url),"utf8");
function worker() {
  const calls = [], events = {}, badges = [], shown = [];
  const self = { navigator:{ setAppBadge: async value => badges.push(value) }, location: { origin },
    registration:{ showNotification:async (title,options) => shown.push({title,...options}), pushManager:{} },
    addEventListener:(name,fn)=>{events[name]=fn;} };
  const ctx = vm.createContext({self, URL, AbortController, setTimeout, clearTimeout,
    fetch:async (url,options)=>{calls.push({url,...options});return {ok:true};} });
  vm.runInContext(script("badge-order.js"),ctx);
  vm.runInContext(script("sw.js"),ctx);
  async function send(type, values) {
    let done;
    events[type]({...values,waitUntil:promise=>{done=promise;}});
    await done;
  }
  return { send, calls, badges, shown, reserve:ctx.qlvBadgeOrder };
}

test("C140 only neutral text and an opaque revision reach both notification formats", () => {
  assert.equal(payload.notification.title,"Có khoản đến hạn cần xử lý");
  assert.equal(payload.body,"");
  assert.equal(payload.notification.body,"");
  assert.equal(payload.url,"/notifications");
  assert.doesNotMatch(JSON.stringify(payload),/Sensitive|50000|loans\/fake/);
  assert.equal(payload.notification.data.badge.revision,state.revision);
  assert.equal(payload.revision,state.revision);
  assert.equal(payload.mutable,true);
});
test("C140 orders large revisions across worker, layout, logout and another user", async () => {
  const {send,badges,shown,reserve} = worker();
  const push = data => send("push",{data:{json:()=>data}});
  await push(payload);
  await push({...payload,revision:"9007199254740992",app_badge:"0"});
  await push({...payload,revision:"-5",app_badge:"0"});
  await push({title:"Late legacy",badgeCount:0});
  assert.deepEqual(badges,[3]);
  assert.equal(shown[0].body,"");
  await send("push",{notification:{data:{badge:{...state,count:5,revision:"9007199254740994"}}}});
  await push(payload);
  assert.deepEqual(badges,[3,5]);
  await reserve(null,"logout",async()=>badges.push(0));
  await push({...payload,revision:"9007199254740995"});
  assert.deepEqual(badges,[3,5,0]);
  const different = {scope:"b".repeat(32),revision:"0",count:1};
  assert.equal(await reserve(different,"layout",async()=>badges.push(1)),true);
  await push(payload);
  assert.deepEqual(badges,[3,5,0,1]);
});
test("C140 subscription rotation uses same-origin credentials and never prompts on missing consent", async () => {
  const {send,calls} = worker();
  const oldSubscription={endpoint:"https://fcm.googleapis.com/old"};
  const newSubscription={endpoint:"https://fcm.googleapis.com/new",toJSON:()=>({keys:{p256dh:"x",auth:"y"}})};
  await send("pushsubscriptionchange",{newSubscription});
  assert.equal(calls.length,0);
  await send("pushsubscriptionchange",{oldSubscription,newSubscription});
  assert.equal(calls.length,1);
  assert.equal(calls[0].url,"/api/notifications/device");
  assert.equal(calls[0].credentials,"same-origin");
  assert.equal(calls[0].redirect,"error");
  assert.deepEqual(JSON.parse(calls[0].body),{oldEndpoint:oldSubscription.endpoint,endpoint:newSubscription.endpoint,p256dh:"x",auth:"y"});
});
