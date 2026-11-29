// Builds the signed weather.riv (needs `rive login`) and copies it to
// rives/compiled/, where the Vite build picks it up.
//   npm run rive:build
import { execFileSync } from "node:child_process";
import { copyFileSync, cpSync, mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";

const PROJECT = "rives/source/weather";
// What is published leaves out the dev-only parts: the Playground and
// Preview artboards (the generator's --release) and the preview's feed
// scripts. Rive bundles every script it finds in the project folder, used
// or not, so the release is built from a staged copy without them.
const DEV_ONLY = new Set(["feed.luau", "preview_feed.luau"]);
const STAGE = `${PROJECT}/build/release`;

rmSync(STAGE, { recursive: true, force: true });
mkdirSync(STAGE, { recursive: true });
for (const name of readdirSync(PROJECT)) {
  if (name === "fonts") cpSync(`${PROJECT}/fonts`, `${STAGE}/fonts`, { recursive: true });
  else if (name === "rive.yaml" || (/\.(luau|wgsl)$/.test(name) && !DEV_ONLY.has(name))) copyFileSync(`${PROJECT}/${name}`, `${STAGE}/${name}`);
}
// scene.rml is generated; generate it afresh so it can't drift from the
// generator. (It is over a megabyte, past execFileSync's default output limit.)
writeFileSync(`${STAGE}/scene.rml`, execFileSync("node", [`${PROJECT}/tools/generate.mjs`, "--release"], {
  encoding: "utf8",
  maxBuffer: 64 * 1024 * 1024,
}));

execFileSync("rive", [STAGE, "--publish"], { stdio: "inherit" });

mkdirSync("rives/compiled", { recursive: true });
copyFileSync(`${STAGE}/build/weather.riv`, "rives/compiled/weather.riv");
console.log("rives/compiled/weather.riv updated");
