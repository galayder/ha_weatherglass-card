// Builds the signed weather.riv (needs `rive login`) and copies it to
// rives/compiled/, where the Vite build picks it up.
//   npm run rive:build
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, writeFileSync } from "node:fs";

const PROJECT = "rives/source/weather";

// scene.rml is generated; regenerate so it can't drift from the generator.
// (The scene is over a megabyte, past execFileSync's default output limit.)
const scene = execFileSync("node", [`${PROJECT}/tools/generate.mjs`], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
writeFileSync(`${PROJECT}/scene.rml`, scene);

execFileSync("rive", [PROJECT, "--publish"], { stdio: "inherit" });

mkdirSync("rives/compiled", { recursive: true });
copyFileSync(`${PROJECT}/build/weather.riv`, "rives/compiled/weather.riv");
console.log("rives/compiled/weather.riv updated");
