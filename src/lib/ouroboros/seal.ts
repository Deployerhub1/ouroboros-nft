import type { Hex } from "./protocol.ts";
import { readTraits } from "./traits.ts";

/** Head centers on a radius-150 ring. Shared with the contract's reduced seal. */
const HEADS: readonly (readonly [number, number])[] = [
  [240, 90],
  [297, 101],
  [346, 134],
  [379, 183],
  [390, 240],
  [379, 297],
  [346, 346],
  [297, 379],
  [240, 390],
  [183, 379],
  [134, 346],
  [101, 297],
  [90, 240],
  [101, 183],
  [134, 134],
  [183, 101],
];

const CROWNS: readonly (readonly [number, number])[] = [
  [240, 52],
  [312, 66],
  [373, 107],
  [414, 168],
  [428, 240],
  [414, 312],
  [373, 373],
  [312, 414],
  [240, 428],
  [168, 414],
  [107, 373],
  [66, 312],
  [52, 240],
  [66, 168],
  [107, 107],
  [168, 66],
];

const TANGENTS: readonly (readonly [number, number])[] = [
  [36, 0],
  [33, 14],
  [25, 25],
  [14, 33],
  [0, 36],
  [-14, 33],
  [-25, 25],
  [-33, 14],
  [-36, 0],
  [-33, -14],
  [-25, -25],
  [-14, -33],
  [0, -36],
  [14, -33],
  [25, -25],
  [33, -14],
];

const DASHES = [
  "",
  "10 8",
  "2 8",
  "16 7",
  "6 4 2 4",
  "1 7",
  "12 5",
  "4 4",
  "20 8",
  "3 5",
  "8 8",
  "14 4 2 4",
  "2 5",
  "18 10",
  "5 3",
  "9 6",
];

function inward(x: number, y: number): [number, number] {
  return [240 + Math.trunc(((x - 240) * 118) / 150), 240 + Math.trunc(((y - 240) * 118) / 150)];
}

/** Canonical seal. Same DNA always returns the same SVG. Token id is not an input. */
export function renderSeal(dna: Hex): string {
  const t = readTraits(dna);
  const { bg, ink, accent } = t.palette;
  const slot = t.slot & 15;
  const head = HEADS[slot] ?? HEADS[0]!;
  const crownAt = CROWNS[slot] ?? CROWNS[0]!;
  const tan = TANGENTS[slot] ?? TANGENTS[0]!;
  const [hx, hy] = head;
  const width = 8 + (t.body % 9);
  const dash = DASHES[t.body] ?? "";
  const headR = 15 + (t.body % 5) * 2;
  const parts: string[] = [];
  parts.push(
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 480 480" width="100%" height="100%" role="img">`,
  );
  parts.push(`<rect width="480" height="480" fill="${bg}"/>`);
  parts.push(`<rect x="16" y="16" width="448" height="448" fill="none" stroke="${ink}" stroke-opacity="0.35"/>`);

  if (t.pattern > 0) {
    const lines: string[] = [];
    const count = t.pattern;
    const step = Math.floor(400 / count);
    for (let i = 0; i < count; i++) {
      const p = 40 + i * step;
      if (t.pattern % 2 === 0) lines.push(`<path d="M40 ${p}H440" stroke="${ink}" stroke-opacity="0.14"/>`);
      else lines.push(`<path d="M${p} 40V440" stroke="${ink}" stroke-opacity="0.14"/>`);
    }
    if (t.pattern % 4 === 3) {
      for (let i = 0; i < count; i++) {
        const p = 40 + i * step;
        lines.push(`<path d="M40 ${p}H440" stroke="${ink}" stroke-opacity="0.1"/>`);
      }
    }
    parts.push(lines.join(""));
  }

  parts.push(`<circle cx="240" cy="240" r="214" fill="none" stroke="${ink}" stroke-opacity="0.28" stroke-width="1.5"/>`);
  parts.push(`<circle cx="240" cy="240" r="196" fill="none" stroke="${accent}" stroke-opacity="0.45"/>`);
  if (t.aura > 0) {
    parts.push(
      `<circle cx="240" cy="240" r="178" fill="none" stroke="${accent}" stroke-width="2" stroke-dasharray="${t.aura * 3} ${6 + (t.aura % 5)}" stroke-opacity="0.85"/>`,
    );
  }
  if (t.rank === "echo") {
    parts.push(`<circle cx="240" cy="240" r="164" fill="none" stroke="${accent}" stroke-opacity="0.55" stroke-dasharray="2 6"/>`);
  }
  parts.push(`<circle cx="240" cy="240" r="108" fill="${ink}" fill-opacity="0.05"/>`);
  parts.push(
    `<circle cx="240" cy="240" r="150" fill="none" stroke="${ink}" stroke-width="${width}"${dash ? ` stroke-dasharray="${dash}"` : ""} stroke-linecap="round"/>`,
  );

  for (let i = 0; i < 16; i++) {
    if (Math.abs(i - slot) <= 1 || Math.abs(i - slot) >= 15) continue;
    const at = HEADS[i]!;
    const inner = inward(at[0], at[1]);
    parts.push(
      `<line x1="${inner[0]}" y1="${inner[1]}" x2="${at[0]}" y2="${at[1]}" stroke="${ink}" stroke-opacity="0.45"/>`,
    );
  }

  if (t.rank === "fixed-point") {
    parts.push(`<polygon points="240,214 262,240 240,266 218,240" fill="${accent}"/>`);
  }

  parts.push(`<circle cx="${hx}" cy="${hy}" r="${headR}" fill="${ink}"/>`);

  if (t.eyes === 0) {
    const x1 = hx - Math.trunc(tan[0] / 3);
    const y1 = hy - Math.trunc(tan[1] / 3);
    const x2 = hx + Math.trunc(tan[0] / 3);
    const y2 = hy + Math.trunc(tan[1] / 3);
    parts.push(`<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" stroke="${bg}" stroke-width="2"/>`);
  } else {
    const er = 3 + (t.eyes % 5);
    const fill = t.eyes % 2 === 0 ? accent : bg;
    const twin = t.eyes >= 8;
    if (twin) {
      parts.push(`<circle cx="${hx - 4}" cy="${hy}" r="${Math.max(2, er - 1)}" fill="${fill}"/>`);
      parts.push(`<circle cx="${hx + 4}" cy="${hy}" r="${Math.max(2, er - 1)}" fill="${fill}"/>`);
    } else {
      parts.push(`<circle cx="${hx}" cy="${hy}" r="${er}" fill="${fill}"/>`);
    }
  }

  if (t.mouth > 0) {
    const mx = hx + Math.trunc(((240 - hx) * (8 + (t.mouth % 5))) / 80);
    const my = hy + Math.trunc(((240 - hy) * (8 + (t.mouth % 5))) / 80);
    parts.push(`<circle cx="${mx}" cy="${my}" r="${2 + (t.mouth % 3)}" fill="${bg}"/>`);
  }

  if (t.crown > 0) {
    const cr = 4 + (t.crown % 4);
    parts.push(
      `<circle cx="${crownAt[0]}" cy="${crownAt[1]}" r="${cr}" fill="${t.crown > 8 ? accent : "none"}" stroke="${accent}" stroke-width="1.5"/>`,
    );
  }

  if (t.weapon > 0) {
    const x2 = hx + Math.trunc((tan[0] * t.weapon) / 8);
    const y2 = hy + Math.trunc((tan[1] * t.weapon) / 8);
    parts.push(
      `<line x1="${hx}" y1="${hy}" x2="${x2}" y2="${y2}" stroke="${accent}" stroke-width="2" stroke-linecap="round"/>`,
    );
  }

  parts.push(`</svg>`);
  return parts.join("");
}
