import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { X509Certificate } from "node:crypto";

export const productionRef = "hmfxnstrqfqpvsgfmjmd";
export const postgresImage = "ghcr.io/supabase/postgres@sha256:3866d94d8426927e8db3f1c5d790752292bfbe27b5f1f46e199ae1b7d3c1710b";
const caFile = fileURLToPath(new URL("../certs/supabase-prod-ca-2021.crt", import.meta.url));
const caFingerprint = "CE:0E:FC:EA:51:5B:10:4C:22:2E:F0:F1:06:1D:73:32:39:6D:BD:78:05:64:27:CD:70:77:9B:FD:31:03:A9:6C";

// Decode only literal shell double-quoted strings. Never execute CLI-generated shell code.
function literal(value) {
  let decoded = "";
  for (let index = 0; index < value.length; index++) {
    const char = value[index];
    if (char === "\\") {
      const next = value[++index];
      if (!next || !'\\"$`'.includes(next)) throw new Error("Unsupported CLI export encoding");
      decoded += next;
    } else {
      if ('"$`'.includes(char) || char === "\0") throw new Error("Non-literal CLI export");
      decoded += char;
    }
  }
  return decoded;
}

export function parseDumpEnvironment(script, projectRef = productionRef) {
  const fields = {};
  for (const line of script.split(/\r?\n/).filter(line => /^export PG/.test(line))) {
    const match = line.match(/^export (PGHOST|PGPORT|PGUSER|PGPASSWORD|PGDATABASE)="(.*)"$/);
    if (!match || Object.hasOwn(fields, match[1])) throw new Error("Unexpected CLI database exports");
    fields[match[1]] = literal(match[2]);
  }
  if (Object.keys(fields).length !== 5 || !fields.PGPASSWORD || fields.PGPORT !== "5432" || fields.PGDATABASE !== "postgres") {
    throw new Error("Incomplete or non-session database configuration");
  }
  const direct = fields.PGHOST === `db.${projectRef}.supabase.co` && ["postgres", "cli_login_postgres"].includes(fields.PGUSER);
  const pool = /^aws-[a-z0-9-]+\.pooler\.supabase\.com$/.test(fields.PGHOST)
    && ["postgres", "cli_login_postgres"].some(role => fields.PGUSER === `${role}.${projectRef}`);
  if (!direct && !pool) throw new Error("Database target does not match approved project");
  return { ...fields, PGSSLMODE: "verify-full", PGSSLROOTCERT: "/qlv-ca.crt", PGCONNECT_TIMEOUT: "10" };
}

export function safeCommand(command, args, options = {}) {
  const result = spawnSync(command, args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: 30000, ...options });
  // No raw stderr/output in exceptions: they can contain credentials or database row details.
  if (result.status !== 0) throw new Error(`Backup preflight command failed: ${command}`);
  return result.stdout.trim();
}

export function backupKey() {
  const key = safeCommand("security", ["find-generic-password", "-s", "com.ngotuong.quanlyvay.backup", "-w"]);
  if (Buffer.from(key, "base64").length !== 32) throw new Error("Invalid existing backup key");
  return key;
}

export function approvedDumpRole(script) {
  if (!/--role\s+["']postgres["']/.test(script)) throw new Error("CLI dump role contract changed");
  return ["--role=postgres"];
}

export function assertOfflineRestoreContainer(config) {
  if (config.Config?.Labels?.["qlv.checkpoint"] !== "C128" || config.HostConfig?.NetworkMode !== "none"
    || !config.HostConfig?.Tmpfs?.["/var/lib/postgresql/data"] || config.HostConfig?.LogConfig?.Type !== "none"
    || (config.Mounts ?? []).some(mount => mount.Type !== "tmpfs")) throw new Error("Unsafe restore container configuration");
}

export function productionTransport(repositoryRoot) {
  if (readFileSync(resolve(repositoryRoot, "supabase/.temp/project-ref"), "utf8").trim() !== productionRef) {
    throw new Error("Linked project mismatch");
  }
  const token = safeCommand("security", ["find-generic-password", "-s", "Supabase CLI", "-a", "supabase", "-w"]);
  const script = safeCommand("supabase", ["db", "dump", "--linked", "--dry-run", "--schema", "auth,private,public,supabase_migrations"], {
    cwd: repositoryRoot, env: { ...process.env, SUPABASE_ACCESS_TOKEN: token, SUPABASE_NO_KEYRING: "1",
      SUPABASE_PROFILE: "supabase", SUPABASE_TELEMETRY_DISABLED: "1" },
  });
  // CLI uses a short-lived login role and explicitly SET ROLEs to the already-authorized postgres role.
  const roleArgs = approvedDumpRole(script);
  const pg = parseDumpEnvironment(script);
  if (new X509Certificate(readFileSync(caFile)).fingerprint256 !== caFingerprint) throw new Error("Backup CA fingerprint mismatch");
  return { command: "docker", args: ["run", "--rm", "--pull=never", "--mount", `type=bind,source=${caFile},target=/qlv-ca.crt,readonly`,
    ...Object.keys(pg).flatMap(name => ["--env", name]), postgresImage, "pg_dump", ...roleArgs], env: { ...process.env, ...pg } };
}
