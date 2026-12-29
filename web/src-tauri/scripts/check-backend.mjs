// Checks whether the local Sift backend is reachable on loopback without modifying it.
import process from "node:process";

const rawPort = process.env.SIFT_DESKTOP_BACKEND_PORT?.trim() || "8787";
if (!/^\d+$/.test(rawPort)) {
  console.error("Invalid SIFT_DESKTOP_BACKEND_PORT; expected integer 1..=65535.");
  process.exit(1);
}
const port = Number(rawPort);
if (!Number.isInteger(port) || port < 1 || port > 65535) {
  console.error("Invalid SIFT_DESKTOP_BACKEND_PORT; expected integer 1..=65535.");
  process.exit(1);
}

const url = `http://127.0.0.1:${port}/health`;
try {
  const res = await fetch(url, { signal: AbortSignal.timeout(3000) });
  const body = await res.json().catch(() => null);
  if (!res.ok || !body?.ok) {
    console.error(`Backend on 127.0.0.1:${port} returned unexpected status ${res.status}.`);
    process.exit(1);
  }
  console.log(`OK: ${body.service ?? "sift-backend"} reachable at 127.0.0.1:${port}`);
} catch {
  console.error(
    `Local Sift backend is not reachable at 127.0.0.1:${port}. Start it in backend/ with: npm run start`,
  );
  process.exit(1);
}
