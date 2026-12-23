import "server-only";
import { headers } from "next/headers";

const localSupabaseUrls = ["http://127.0.0.1:55321", "http://127.0.0.1:54321"];

/** Opt-in fault injection for local E2E only; inert unless the app points at local Supabase. */
export async function e2eFaultRequested(name: "notifications-count") {
  if (process.env.E2E_AUTH_DELAY_ENABLED !== "true") return false;
  if (!localSupabaseUrls.includes(process.env.NEXT_PUBLIC_SUPABASE_URL ?? "")) return false;
  return (await headers()).get("x-e2e-fault") === name;
}
