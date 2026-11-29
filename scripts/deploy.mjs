// Copies dist/ to Home Assistant over SSH and registers (or cache-busts) the
// dashboard resource through the WebSocket API.
// Run with: npm run deploy   (reads .env.local; see that file for settings)
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const env = (name, fallback) => {
  const value = process.env[name] || fallback;
  if (value === undefined) throw new Error(`Set ${name} in .env.local`);
  return value;
};

const HA_URL = env("HA_URL").replace(/\/$/, "");
const HA_TOKEN = env("HA_TOKEN");
const SSH_HOST = env("HA_SSH_HOST");
const SSH_PORT = env("HA_SSH_PORT", "22");
const SSH_USER = env("HA_SSH_USER", "root");
const SSH_KEY = env("HA_SSH_KEY", "~/.ssh/homeassistant").replace(/^~/, homedir());
const CONFIG_DIR = env("HA_CONFIG_DIR", "/config");

const FOLDER = "weatherglass-card";
const BUNDLE = "weatherglass-card.js";
const REMOTE_DIR = `${CONFIG_DIR}/www/${FOLDER}`;
const RESOURCE_PATH = `/local/${FOLDER}/${BUNDLE}`;
// Where the bundle was served from before the rename: a resource still
// pointing there is moved to the new path rather than left loading the old build.
const OLD_RESOURCE_PATH = "/local/ha-rive-cards/ha-rive-cards.js";

const sshArgs = ["-p", SSH_PORT, "-i", SSH_KEY, "-o", "IdentitiesOnly=yes", "-o", "BatchMode=yes", "-o", "ConnectTimeout=10"];
const target = `${SSH_USER}@${SSH_HOST}`;

// 1. Copy files.
const files = readdirSync("dist").map((f) => join("dist", f));
if (!files.some((f) => f.endsWith(BUNDLE))) throw new Error("dist/ is empty; run the build first");

console.log(`Copying ${files.length} files to ${target}:${REMOTE_DIR}`);
execFileSync("ssh", [...sshArgs, target, `mkdir -p '${REMOTE_DIR}'`], { stdio: "inherit" });
execFileSync("scp", ["-r", "-P", SSH_PORT, ...sshArgs.slice(2), "-q", ...files, `${target}:${REMOTE_DIR}/`], {
  stdio: "inherit",
});

// 2. Register the resource with a content hash so browsers load the new build.
const hash = createHash("sha256").update(readFileSync(join("dist", BUNDLE))).digest("hex").slice(0, 10);
const resourceUrl = `${RESOURCE_PATH}?v=${hash}`;

const ws = new WebSocket(`${HA_URL.replace(/^http/, "ws")}/api/websocket`);
let nextId = 1;
const pending = new Map();
const call = (msg) =>
  new Promise((resolve, reject) => {
    const id = nextId++;
    pending.set(id, { resolve, reject });
    ws.send(JSON.stringify({ id, ...msg }));
  });

await new Promise((resolve, reject) => {
  ws.addEventListener("error", () => reject(new Error(`Cannot connect to ${HA_URL}`)));
  ws.addEventListener("message", (event) => {
    const msg = JSON.parse(event.data);
    if (msg.type === "auth_required") ws.send(JSON.stringify({ type: "auth", access_token: HA_TOKEN }));
    else if (msg.type === "auth_invalid") reject(new Error("HA rejected HA_TOKEN"));
    else if (msg.type === "auth_ok") resolve();
    else if (msg.type === "result" && pending.has(msg.id)) {
      const { resolve: ok, reject: fail } = pending.get(msg.id);
      pending.delete(msg.id);
      msg.success ? ok(msg.result) : fail(new Error(msg.error?.message ?? "HA call failed"));
    }
  });
});

const resources = await call({ type: "lovelace/resources" });
const existing = resources.find((r) => r.url.split("?")[0] === RESOURCE_PATH)
  ?? resources.find((r) => r.url.split("?")[0] === OLD_RESOURCE_PATH);
if (!existing) {
  await call({ type: "lovelace/resources/create", res_type: "module", url: resourceUrl });
  console.log(`Registered resource ${resourceUrl}`);
} else if (existing.url !== resourceUrl) {
  await call({ type: "lovelace/resources/update", resource_id: existing.id, res_type: "module", url: resourceUrl });
  console.log(`Updated resource to ${resourceUrl}`);
} else {
  console.log(`Resource already at ${resourceUrl}`);
}
ws.close();
console.log("Done. Reload the dashboard in your browser.");
