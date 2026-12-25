import { dlopen } from "bun:ffi";

const NAMES = ["http_proxy", "HTTP_PROXY", "all_proxy", "ALL_PROXY"];

/**
 * The LiveKit library sends what is meant for this computer itself to the owner's web proxy, whatever `no_proxy`
 * says, and the token for the room with it. So those settings go from this program's environment. What Bun changes
 * there does not reach the library. `https_proxy` stays, for the relay's API.
 */
export function withoutWebProxy(): void {
  if (!NAMES.some((n) => process.env[n])) return;
  try {
    const { symbols, close } = dlopen(process.platform === "darwin" ? "libSystem.B.dylib" : "libc.so.6", { unsetenv: { args: ["cstring"], returns: "int" } });
    for (const n of NAMES) {
      symbols.unsetenv(Buffer.from(`${n}\0`));
      delete process.env[n];
    }
    close();
  } catch (e) {
    console.error(`voice: unset ${NAMES[0]} to use a relay: ${(e as Error).message}`);
  }
}
