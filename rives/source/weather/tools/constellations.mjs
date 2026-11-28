// Writes the constellation tables for clouds.wgsl (the block between its
// "constellations: generated" markers) from real star positions:
//   node tools/constellations.mjs
// Each star: right ascension (hours), declination (degrees), magnitude, and
// optionally `warm` for the orange giants. Lines join stars by name.
// Positions are projected flat around each constellation's middle, as seen
// in the sky (north up, east to the left), at PT_PER_DEG points per degree.
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const PT_PER_DEG = 5.2;
const MAX_STARS = 9;
const MAX_LINES = 9;

const CONSTELLATIONS = [
  { name: "Ursa Major (the Plough)", stars: { Dubhe: [11.062, 61.75, 1.8], Merak: [11.031, 56.38, 2.4], Phecda: [11.897, 53.69, 2.4],
      Megrez: [12.257, 57.03, 3.3], Alioth: [12.9, 55.96, 1.8], Mizar: [13.399, 54.93, 2.2], Alkaid: [13.792, 49.31, 1.9] },
    lines: "Dubhe-Merak Merak-Phecda Phecda-Megrez Megrez-Dubhe Megrez-Alioth Alioth-Mizar Mizar-Alkaid" },
  { name: "Orion", stars: { Betelgeuse: [5.919, 7.41, 0.5, "warm"], Rigel: [5.242, -8.2, 0.1], Bellatrix: [5.419, 6.35, 1.6],
      Saiph: [5.796, -9.67, 2.1], Alnitak: [5.679, -1.94, 1.8], Alnilam: [5.604, -1.2, 1.7], Mintaka: [5.533, -0.3, 2.2],
      Meissa: [5.585, 9.93, 3.4] },
    lines: "Betelgeuse-Bellatrix Betelgeuse-Alnitak Bellatrix-Mintaka Alnitak-Alnilam Alnilam-Mintaka Alnitak-Saiph Mintaka-Rigel Meissa-Betelgeuse Meissa-Bellatrix" },
  { name: "Cassiopeia", stars: { Caph: [0.153, 59.15, 2.3], Schedar: [0.675, 56.54, 2.2, "warm"], Gamma: [0.945, 60.72, 2.2],
      Ruchbah: [1.43, 60.24, 2.7], Segin: [1.907, 63.67, 3.4] },
    lines: "Caph-Schedar Schedar-Gamma Gamma-Ruchbah Ruchbah-Segin" },
  { name: "Cygnus", stars: { Deneb: [20.69, 45.28, 1.3], Sadr: [20.37, 40.26, 2.2], Gienah: [20.77, 33.97, 2.5],
      Delta: [19.75, 45.13, 2.9], Albireo: [19.512, 27.96, 3.1, "warm"] },
    lines: "Deneb-Sadr Sadr-Albireo Gienah-Sadr Sadr-Delta" },
  { name: "Leo", stars: { Regulus: [10.139, 11.97, 1.4], Eta: [10.122, 16.76, 3.5], Algieba: [10.333, 19.84, 2.0, "warm"],
      Adhafera: [10.278, 23.42, 3.4], Rasalas: [9.879, 26.01, 3.9], Epsilon: [9.764, 23.77, 3.0], Chertan: [11.237, 15.43, 3.3],
      Zosma: [11.235, 20.52, 2.6], Denebola: [11.818, 14.57, 2.1] },
    lines: "Regulus-Eta Eta-Algieba Algieba-Adhafera Adhafera-Rasalas Rasalas-Epsilon Algieba-Zosma Zosma-Denebola Denebola-Chertan Chertan-Regulus" },
  { name: "Scorpius", stars: { Acrab: [16.091, -19.81, 2.6], Dschubba: [16.006, -22.62, 2.3], Pi: [15.981, -26.11, 2.9],
      Antares: [16.49, -26.43, 1.0, "warm"], Tau: [16.598, -28.22, 2.8], Epsilon: [16.836, -34.29, 2.3], Mu: [16.864, -38.05, 3.0],
      Sargas: [17.622, -43.0, 1.9], Shaula: [17.56, -37.1, 1.6] },
    lines: "Acrab-Dschubba Dschubba-Pi Dschubba-Antares Antares-Tau Tau-Epsilon Epsilon-Mu Mu-Sargas Sargas-Shaula" },
  { name: "Lyra", stars: { Vega: [18.616, 38.78, 0.0], Epsilon: [18.739, 39.67, 4.6], Zeta: [18.746, 37.61, 4.3],
      Delta: [18.908, 36.9, 4.3], Sulafat: [18.982, 32.69, 3.2], Sheliak: [18.835, 33.36, 3.5] },
    lines: "Vega-Zeta Zeta-Delta Delta-Sulafat Sulafat-Sheliak Sheliak-Zeta Vega-Epsilon" },
  { name: "Gemini", stars: { Castor: [7.577, 31.89, 1.6], Pollux: [7.755, 28.03, 1.1, "warm"], Alhena: [6.629, 16.4, 1.9],
      Mebsuta: [6.732, 25.13, 3.0], Tejat: [6.383, 22.51, 2.9], Wasat: [7.335, 21.98, 3.5], Propus: [6.248, 22.51, 3.3] },
    lines: "Castor-Mebsuta Mebsuta-Tejat Tejat-Propus Pollux-Wasat Wasat-Alhena Castor-Pollux" },
];

const f = (n) => { const s = (Math.round(n * 10) / 10).toFixed(1); return s === "-0.0" ? "0.0" : s; };
const stars = [];
const lines = [];
for (const c of CONSTELLATIONS) {
  const names = Object.keys(c.stars);
  if (names.length > MAX_STARS) throw new Error(`${c.name}: more than ${MAX_STARS} stars`);
  const ras = names.map((n) => c.stars[n][0]);
  const decs = names.map((n) => c.stars[n][1]);
  const ra0 = (Math.min(...ras) + Math.max(...ras)) / 2;
  const dec0 = (Math.min(...decs) + Math.max(...decs)) / 2;
  const shrink = Math.cos((dec0 * Math.PI) / 180);
  for (let i = 0; i < MAX_STARS; i++) {
    const s = c.stars[names[i]];
    if (!s) { stars.push("vec4(0.0, 0.0, 0.0, 0.0)"); continue; }
    const x = -(s[0] - ra0) * 15 * shrink * PT_PER_DEG;      // east is to the left
    const y = (s[1] - dec0) * PT_PER_DEG;                    // north is up
    const brightness = Math.min(1, Math.max(0.3, 1.02 - 0.16 * s[2]));
    stars.push(`vec4(${f(x)}, ${f(y)}, ${brightness.toFixed(2)}, ${s[3] === "warm" ? "1.0" : "0.0"})`);
  }
  const pairs = c.lines.split(" ").map((pair) => pair.split("-").map((n) => {
    const i = names.indexOf(n);
    if (i < 0) throw new Error(`${c.name}: no star ${n}`);
    return i;
  }));
  if (pairs.length > MAX_LINES) throw new Error(`${c.name}: more than ${MAX_LINES} lines`);
  for (let i = 0; i < MAX_LINES; i++) lines.push(pairs[i] ? `vec2(${pairs[i][0]}, ${pairs[i][1]})` : "vec2(-1, -1)");
  stars[stars.length - MAX_STARS] = `// ${c.name}\n    ${stars[stars.length - MAX_STARS]}`;
}
const rows = (items, per) => {
  const out = [];
  for (let i = 0; i < items.length; i += per) out.push("    " + items.slice(i, i + per).join(", ") + ",");
  return out.join("\n");
};
const block = `const CON_COUNT: i32 = ${CONSTELLATIONS.length};
const CON_STARS: i32 = ${MAX_STARS};
const CON_LINES: i32 = ${MAX_LINES};
// Per star: x to the right, y up (points from the constellation's middle),
// brightness 0..1 (0: no star), 1 for a warm (orange) star.
const CON_STAR: array<vec4<f32>, ${stars.length}> = array<vec4<f32>, ${stars.length}>(
${stars.map((s) => "    " + s + ",").join("\n")}
);
// Per line: the two stars it joins (-1: none).
const CON_LINE: array<vec2<i32>, ${lines.length}> = array<vec2<i32>, ${lines.length}>(
${rows(lines, MAX_LINES)}
);
`;
const path = fileURLToPath(new URL("../clouds.wgsl", import.meta.url));
const START = "// >>> constellations: generated by tools/constellations.mjs\n";
const END = "// <<< constellations: generated\n";
const text = readFileSync(path, "utf8");
const a = text.indexOf(START);
const b = text.indexOf(END);
if (a < 0 || b < 0) throw new Error("clouds.wgsl: constellation markers not found");
writeFileSync(path, text.slice(0, a + START.length) + block + text.slice(b));
console.log(`wrote ${CONSTELLATIONS.length} constellations to clouds.wgsl`);
