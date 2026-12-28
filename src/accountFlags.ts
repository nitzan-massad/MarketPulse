// Feature flags by signed-in account (featureFlags.ts is the ?ff= URL kind). The repo is public, so accounts are listed as SHA-256
// hashes of the lowercased email, never the email itself.
// ponytail: a client-side gate only hides the UI — the RTDB path stays open to any signed-in
// user. Fine for a preview; to open a feature to everyone, delete its entry here.

export type Flag = "savedFilters" | "push";

const PREVIEW = [
  "b79da741024495155a1b573fe3cd7d096d822ec2f80cd785f2887629cbd2a788",
  "e33223565a4c73b52493ed60e005cb62d4147aa96b7a2cd1279c65793930b839",
  "c7ffc1b57b8cba75a2c28b625d8863303556c55afa4dfa27b2ebdcf123cd3ef7", // localhost dev user
];
const TESTERS: Record<Flag, string[]> = { savedFilters: PREVIEW, push: PREVIEW };

export async function emailHash(email: string): Promise<string> {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(email.trim().toLowerCase()));
  return Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, "0")).join("");
}

export async function hasFlag(flag: Flag, email: string | null | undefined): Promise<boolean> {
  if (!email) return false;
  return TESTERS[flag].includes(await emailHash(email));
}
