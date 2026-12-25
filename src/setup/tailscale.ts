import type { Sys } from "./system";

/** The Mac app brings the command along but does not put it on the PATH. */
const PLACES = ["/Applications/Tailscale.app/Contents/MacOS/Tailscale", "/usr/local/bin/tailscale", "/opt/homebrew/bin/tailscale"];

export type Tailscale =
  | { state: "missing" }
  | { state: "stopped"; why: string }
  | { state: "up"; ip: string; name: string; /** an iPhone or iPad is on this network */ phone: boolean };

export async function tailscale(sys: Sys): Promise<Tailscale> {
  const command = sys.which("tailscale") ?? PLACES.find((p) => sys.exists(p));
  if (!command) return { state: "missing" };
  const r = await sys.run([command, "status", "--json"]);
  try {
    const s = JSON.parse(r.out);
    const ip = (s.Self?.TailscaleIPs ?? []).find((a: string) => /^\d+\.\d+\.\d+\.\d+$/.test(a));
    if (s.BackendState !== "Running" || !ip) return { state: "stopped", why: String(s.BackendState ?? "not running") };
    const phone = Object.values<any>(s.Peer ?? {}).some((p) => p?.OS === "iOS");
    return { state: "up", ip, name: String(s.Self.DNSName ?? "").replace(/\.$/, "") || String(s.Self.HostName ?? ""), phone };
  } catch {
    return { state: "stopped", why: r.err.trim().split("\n")[0] || "not running" };
  }
}
