import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { lstat, mkdir, readFile, realpath, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join, resolve } from "node:path";

const digest = bytes => createHash("sha256").update(bytes).digest("hex");
const manifestName = "backup.manifest.json";
const cipher = "database-complete.sql.qlvbak";

// Never create a replacement Google Drive mount if the provider is unavailable.
export async function driveFolder(config, home = homedir()) {
  const { mount, drive, folder, marker } = config;
  if (!/^GoogleDrive-[a-zA-Z0-9.+_-]+@gmail\.com$/.test(mount) ||
      !["My Drive","Drive của tôi"].includes(drive.normalize()) || folder !== "Tin Dung - Encrypted Backups" ||
      !/^[a-f0-9]{64}$/.test(marker)) throw new Error("MIRROR_FAILED");
  const target = join(home,"Library","CloudStorage",mount,drive,folder);
  if ((await realpath(target)).normalize() !== target.normalize() ||
      (await readFile(join(target,"qlv-mirror.txt"),"utf8")).trim() !== marker) throw new Error("MIRROR_FAILED");
  return target;
}

async function regular(path) {
  if (!(await lstat(path)).isFile()) throw new Error("MIRROR_FAILED");
  return readFile(path);
}

// Compare a fresh download with the local manifest before decrypting any data.
// The caller must still run verifyBackup on this path (checksum, GCM and SQL metadata).
export async function downloadedMirror(backups, id) {
  if (!/^qlv-prod-\d{8}T\d{6}Z$/.test(id)) throw new Error("Invalid mirror ID");
  const directory = join(backups, ".c136-download", id);
  if ((await realpath(directory)).normalize() !== resolve(directory).normalize()) {
    throw new Error("Unexpected mirror directory");
  }
  const path = join(directory, manifestName);
  const original = await regular(join(backups, id, manifestName));
  if (!original.equals(await regular(path))) throw new Error("Mirror manifest mismatch");
  const manifest = JSON.parse(original);
  if (manifest.backupId !== id || manifest.files.length !== 1 || manifest.files[0].path !== cipher ||
      !Number.isSafeInteger(manifest.rowCounts?.["private.investment_entries"]) ||
      !(await lstat(join(directory, cipher))).isFile()) throw new Error("Incomplete mirror");
  return { path, manifest };
}

// Called only inside the backup lock, after verifyBackup authenticated this exact entry.
export async function mirrorVerified(entry, target) {
  const { manifest, path } = entry;
  const name = manifest.backupId;
  if (!/^qlv-prod-\d{8}T\d{6}Z$/.test(name) || manifest.dumpLayout !== "SINGLE_PG_DUMP_V1" ||
      manifest.files.length !== 1 || manifest.files[0].path !== cipher) throw new Error("MIRROR_FAILED");
  const source = resolve(path,"..");
  const destination = join(target,name);
  if (source.normalize() === resolve(destination).normalize() ||
      !(await lstat(target)).isDirectory() || !(await lstat(source)).isDirectory()) throw new Error("MIRROR_FAILED");
  const payload = await regular(join(source,cipher));
  if (digest(payload) !== manifest.files[0].sha256) throw new Error("MIRROR_FAILED");
  const metadata = await regular(path);
  if (JSON.stringify(JSON.parse(metadata)) !== JSON.stringify(manifest)) throw new Error("MIRROR_FAILED");
  try { await mkdir(destination,{mode:0o700}); }
  catch (error) { if (error.code !== "EEXIST" || !(await lstat(destination)).isDirectory()) throw error; }
  // Publish metadata last. A retry can fill a missing file, but cannot replace a conflicting one.
  for (const [name, bytes] of [[cipher,payload],[manifestName,metadata]]) {
    const file = join(destination,name);
    try { await writeFile(file,bytes,{flag:"wx",mode:0o600}); }
    catch (error) { if (error.code !== "EEXIST") throw error; }
    if (digest(await regular(file)) !== digest(bytes)) throw new Error("MIRROR_FAILED");
  }
  return destination;
}

export async function reportBackup(code, request = fetch, getSecret = () => execFileSync("/usr/bin/security",
  ["find-generic-password","-s","com.ngotuong.quanlyvay.ops","-w"],{encoding:"utf8",stdio:"pipe"}).trim()) {
  const key = getSecret();
  if (!/^[a-f0-9]{64}$/.test(key)) throw new Error("HEARTBEAT_FAILED");
  const response = await request("https://tindung.vercel.app/api/ops/heartbeat", {
    method:"POST", redirect:"error", signal:AbortSignal.timeout(10000),
    headers:{Authorization:"Bearer "+key,"content-type":"application/json"},
    body:JSON.stringify(code ? {kind:"backup",ok:false,code} : {kind:"backup",ok:true}),
  });
  if (response.status !== 204) throw new Error("HEARTBEAT_FAILED");
}

export async function runMonitored({ command, backup, mirror, notify, previous, remember }) {
  let code = "BACKUP_FAILED";
  try {
    await backup(command, async entry => {
      code = "MIRROR_FAILED";
      await mirror(entry);
      const id = entry.manifest.backupId;
      code = "HEARTBEAT_FAILED";
      // Hourly verification of the same snapshot must not advance last_ok_at.
      if (await previous() !== id) {
        await notify(null);
        await remember(id);
      }
    });
    return {ok:true};
  } catch {
    if (command !== "check" && code !== "HEARTBEAT_FAILED") {
      try { await remember("failed"); } catch { /* No raw filesystem diagnostics. */ }
      try { await notify(code); } catch { return {ok:false,code,reported:false}; }
    }
    return {ok:false,code};
  }
}
