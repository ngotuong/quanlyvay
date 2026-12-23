import assert from "node:assert/strict";
import test from "node:test";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { mkdtemp, mkdir, writeFile, readFile, readdir, rm, symlink } from "node:fs/promises";
import { downloadedMirror, mirrorVerified, reportBackup, runMonitored, driveFolder } from "./lib/ops-mirror.mjs";

await mkdir(join(process.cwd(), ".cache"), { recursive: true });

test("C136 verified mirror retries missing files, rejects corruption, symlinks and wrong account", async t => {
  const root = await mkdtemp(join(process.cwd(),".cache/c136-test-"));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const config = {mount:"GoogleDrive-example@gmail.com",drive:"My Drive",folder:"Tin Dung - Encrypted Backups",marker:"b".repeat(64)};
  const target = join(root,"Library","CloudStorage",config.mount,config.drive,config.folder);
  await assert.rejects(driveFolder(config,root));
  await mkdir(target,{recursive:true});
  await writeFile(join(target,"qlv-mirror.txt"),config.marker);
  await assert.rejects(driveFolder({...config,marker:"a".repeat(64)},root));
  assert.equal(await driveFolder(config,root),target);
  const name = "database-complete.sql.qlvbak";
  const data = Buffer.from("synthetic ciphertext");
  const source = join(root,"primary");
  const manifest = {backupId:"qlv-prod-20261223T110000Z",dumpLayout:"SINGLE_PG_DUMP_V1",
    files:[{path:name,sha256:createHash("sha256").update(data).digest("hex")}]};
  const entry = {path:join(source,"backup.manifest.json"),manifest};
  await mkdir(source);
  await writeFile(entry.path,JSON.stringify(manifest));
  await writeFile(join(source,name),data);
  await writeFile(join(source,"extra"),"must never be mirrored");
  const out = await mirrorVerified(entry,target);
  assert.deepEqual((await readdir(out)).sort(),["backup.manifest.json",name]);
  await rm(join(out,"backup.manifest.json"));
  assert.equal(await mirrorVerified(entry,target),out);
  await writeFile(join(out,name),"broken");
  await assert.rejects(mirrorVerified(entry,target));
  assert.equal(await readFile(join(out,name),"utf8"),"broken");
  await rm(join(out,name));
  await symlink(join(source,name),join(out,name));
  await assert.rejects(mirrorVerified(entry,target));
});

test("C136 backup failures are redacted, and a check cannot advance last success", async()=>{
  const sent=[];
  let verified;
  const jobs = {
    command:"ensure", backup:async (command,cb)=>cb({manifest:{backupId:"sample"}}),
    mirror:async()=>{}, notify:async code=>sent.push(code), previous:()=>verified,remember:id=>{verified=id;},
  };
  assert.deepEqual(await runMonitored(jobs),{ok:true});
  assert.deepEqual(await runMonitored(jobs),{ok:true});
  assert.deepEqual(sent,[null]);
  const fail=async()=>{throw new Error("private diagnostic");};
  assert.deepEqual(await runMonitored({...jobs,backup:fail}),{ok:false,code:"BACKUP_FAILED"});
  assert.deepEqual(await runMonitored({...jobs,mirror:fail}),{ok:false,code:"MIRROR_FAILED"});
  assert.deepEqual(await runMonitored({...jobs,notify:fail}),{ok:false,code:"HEARTBEAT_FAILED"});
  assert.deepEqual(await runMonitored(jobs),{ok:true});
  assert.deepEqual(sent,[null,"BACKUP_FAILED","MIRROR_FAILED",null]);
});

test("C136 heartbeat uses only fixed metadata, rejects failed request",async()=>{
  const key=()=>"a".repeat(64);
  await reportBackup(null,async (url,options)=>{
    assert.equal(url,"https://tindung.vercel.app/api/ops/heartbeat");
    assert.equal(options.redirect,"error");
    assert.deepEqual(JSON.parse(options.body),{kind:"backup",ok:true});
    return {status:204};
  },key);
  await assert.rejects(reportBackup("BACKUP_FAILED",async()=>({status:401}),key));
});

test("C136 restore requires a separate download with matching manifest and investment counts", async t => {
  const root = await mkdtemp(join(process.cwd(), ".cache/c136-download-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const id = "qlv-prod-20261223T110000Z";
  const name = "database-complete.sql.qlvbak";
  const primary = join(root, id);
  const target = join(root, ".c136-download");
  const remote = join(target, id);
  const manifest = { backupId: id, files: [{ path: name }], dumpLayout: "SINGLE_PG_DUMP_V1" };
  await mkdir(primary);
  await mkdir(target);
  await mkdir(remote);
  await writeFile(join(remote, name), "fixture");
  const save = dir => writeFile(join(dir, "backup.manifest.json"), JSON.stringify(manifest));
  await save(primary);
  await save(remote);
  await assert.rejects(downloadedMirror(root, id), /Incomplete mirror/);
  manifest.rowCounts = { "private.investment_entries": 0 };
  await save(primary);
  await assert.rejects(downloadedMirror(root, id), /manifest mismatch/);
  await save(remote);
  assert.equal((await downloadedMirror(root, id)).path, join(remote, "backup.manifest.json"));
  await rm(join(remote, name));
  await symlink(join(primary, name), join(remote, name));
  await assert.rejects(downloadedMirror(root, id), /Incomplete mirror/);
  await assert.rejects(downloadedMirror(root, "../" + id), /Invalid mirror ID/);
});
