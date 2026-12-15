import { hexToBytes, isBytes32, type Hex } from "./protocol.ts";

/** Nibbles are counted from the least significant bit, matching Solidity `uint256(dna) >> (i*4) & 0xf`. */
export function nibbleLsb(dna: Uint8Array, index: number): number {
  const byte = dna[31 - (index >> 1)] ?? 0;
  return (index & 1) === 0 ? byte & 0x0f : byte >> 4;
}

export type Palette = { name: string; bg: string; ink: string; accent: string };

export const PALETTES: readonly Palette[] = [
  { name: "Obsidian", bg: "#141210", ink: "#f3efe6", accent: "#1f8a70" },
  { name: "Lampblack", bg: "#0e0e0e", ink: "#f0ece4", accent: "#d15a45" },
  { name: "Bone", bg: "#efe6d6", ink: "#1c1915", accent: "#1f6f5b" },
  { name: "Verdigris", bg: "#102824", ink: "#e7f4ef", accent: "#e4bc78" },
  { name: "Oxide", bg: "#2c1612", ink: "#f6e6da", accent: "#e07a3d" },
  { name: "Brine", bg: "#101820", ink: "#e4eef3", accent: "#7eb0c4" },
  { name: "Soot", bg: "#24211e", ink: "#f3efe6", accent: "#e4bc78" },
  { name: "Parchment", bg: "#e6d7bc", ink: "#2a2118", accent: "#7a3e2e" },
  { name: "Ember", bg: "#24110e", ink: "#f8e8dc", accent: "#e26a3a" },
  { name: "Nightglass", bg: "#10141c", ink: "#dbe4f0", accent: "#8eafd4" },
  { name: "Copper", bg: "#2a1c14", ink: "#f6eadc", accent: "#e0a15a" },
  { name: "Ash", bg: "#1e1c1a", ink: "#eeeae4", accent: "#a39c92" },
  { name: "Ink", bg: "#0e141c", ink: "#e7eef6", accent: "#e4bc78" },
  { name: "Patina", bg: "#16302a", ink: "#e6f3ee", accent: "#8fd0bf" },
  { name: "Goldleaf", bg: "#241e12", ink: "#f8f1dc", accent: "#e4bc78" },
  { name: "Voidwell", bg: "#090908", ink: "#e6e1d8", accent: "#1f8a70" },
];

const BODIES = [
  "Serpent", "Coil", "Wyrm", "Ribbon", "Ring", "Scale", "Knot", "Spine",
  "Hoop", "Braid", "Lattice", "Spiral", "Band", "Arc", "Helix", "Ouro",
] as const;
const EYES = [
  "Closed", "Slit", "Ring", "Twin", "Hollow", "Gilded", "Pale", "Ember",
  "Void", "Facet", "Pearl", "Ink", "Split", "Lunar", "Solar", "Prism",
] as const;
const MOUTHS = [
  "Sealed", "Bite", "Fang", "Grin", "Open", "Tongue", "Hook", "Spiral",
  "Line", "Kiss", "Tear", "Needle", "Split", "Gilt", "Ash", "Whisper",
] as const;
const CROWNS = [
  "Bare", "Crest", "Halo", "Horn", "Crown", "Mask", "Hood", "Antenna",
  "Disc", "Thorn", "Laurel", "Visor", "Ring", "Plume", "Shard", "Eclipse",
] as const;
const WEAPONS = [
  "None", "Fang", "Needle", "Key", "Blade", "Staff", "Chain", "Orb",
  "Quill", "Claw", "Spear", "Lens", "Bell", "Dart", "Seal", "Scythe",
] as const;
const AURAS = [
  "None", "Dust", "Heat", "Frost", "Static", "Smoke", "Gilt", "Pulse",
  "Veil", "Rain", "Spark", "Halo", "Shadow", "Bloom", "Ion", "Chorus",
] as const;
const PATTERNS = [
  "Plain", "Bands", "Check", "Wave", "Scale", "Rune", "Hatch", "Dot",
  "Spiral", "Circuit", "Grain", "Chevron", "Mesh", "Ring", "Fracture", "Script",
] as const;
const MUTATION_FIELDS = [
  "Drift", "Shear", "Invert", "Phase", "Slip", "Fold", "Skew", "Glint",
  "Rift", "Wane", "Surge", "Still", "Knot", "Flicker", "Turn",
] as const;

export type MutationRank = "field" | "echo" | "fixed-point";

export type TraitSet = {
  background: number;
  body: number;
  eyes: number;
  mouth: number;
  crown: number;
  weapon: number;
  aura: number;
  pattern: number;
  mutationNibble: number;
  mutationByte: number;
  bearing: number;
  slot: number;
  rank: MutationRank;
  palette: Palette;
};

export type TraitRow = {
  key: string;
  label: string;
  bits: string;
  value: string;
  odds: string;
};

export function readTraits(dna: Hex): TraitSet {
  if (!isBytes32(dna)) throw new Error("DNA is not 32 bytes");
  const bytes = hexToBytes(dna);
  const background = nibbleLsb(bytes, 0);
  const body = nibbleLsb(bytes, 1);
  const eyes = nibbleLsb(bytes, 2);
  const mouth = nibbleLsb(bytes, 3);
  const crown = nibbleLsb(bytes, 4);
  const weapon = nibbleLsb(bytes, 5);
  const aura = nibbleLsb(bytes, 6);
  const pattern = nibbleLsb(bytes, 7);
  const mutationNibble = nibbleLsb(bytes, 8);
  const mutationHigh = nibbleLsb(bytes, 9);
  const bearing = bytes[26] ?? 0;
  const mutationByte = bytes[27] ?? 0;
  const rank: MutationRank =
    mutationByte === 0 ? "fixed-point" : mutationNibble === 0 ? "echo" : "field";
  return {
    background,
    body,
    eyes,
    mouth,
    crown,
    weapon,
    aura,
    pattern,
    mutationNibble,
    mutationByte,
    bearing,
    slot: bearing >> 4,
    rank,
    palette: PALETTES[background] ?? PALETTES[0]!,
  };
}

export function mutationName(traits: TraitSet): string {
  if (traits.rank === "fixed-point") return "Fixed point";
  if (traits.rank === "echo") return "Echo";
  return MUTATION_FIELDS[traits.mutationNibble - 1] ?? "Drift";
}

export function traitRows(dna: Hex): TraitRow[] {
  const t = readTraits(dna);
  const uniform = "1 in 16. Uniform over the nibble.";
  return [
    { key: "background", label: "Background", bits: "0–3", value: t.palette.name, odds: uniform },
    { key: "body", label: "Body", bits: "4–7", value: BODIES[t.body] ?? "Serpent", odds: uniform },
    { key: "eyes", label: "Eyes", bits: "8–11", value: EYES[t.eyes] ?? "Closed", odds: uniform },
    { key: "mouth", label: "Mouth", bits: "12–15", value: MOUTHS[t.mouth] ?? "Sealed", odds: uniform },
    { key: "crown", label: "Crown", bits: "16–19", value: CROWNS[t.crown] ?? "Bare", odds: uniform },
    { key: "weapon", label: "Weapon", bits: "20–23", value: WEAPONS[t.weapon] ?? "None", odds: uniform },
    { key: "aura", label: "Aura", bits: "24–27", value: AURAS[t.aura] ?? "None", odds: uniform },
    { key: "pattern", label: "Pattern", bits: "28–31", value: PATTERNS[t.pattern] ?? "Plain", odds: uniform },
    {
      key: "mutation",
      label: "Mutation",
      bits: "32–39",
      value: mutationName(t),
      odds:
        t.rank === "fixed-point"
          ? "1 in 256. Bits 32–39 are zero."
          : t.rank === "echo"
            ? "15 in 256. Bits 32–35 are zero, 36–39 are not."
            : "15 in 16. Named by bits 32–35.",
    },
    {
      key: "bearing",
      label: "Bearing",
      bits: "40–47",
      value: `Slot ${t.slot} · ${t.bearing}`,
      odds: "Head slot is the high 4 bits. 1 in 16 positions.",
    },
  ];
}

export function sealLabel(dna: Hex): string {
  const rows = traitRows(dna);
  const bg = rows[0]?.value ?? "Seal";
  const eyes = rows[2]?.value ?? "";
  const mutation = rows[8]?.value ?? "";
  return `${bg} seal, ${eyes} eyes, ${mutation} mutation`;
}

export const TRAIT_FILTERS: { key: string; label: string; values: readonly string[] }[] = [
  { key: "background", label: "Background", values: PALETTES.map((p) => p.name) },
  { key: "body", label: "Body", values: BODIES },
  { key: "eyes", label: "Eyes", values: EYES },
  { key: "mouth", label: "Mouth", values: MOUTHS },
  { key: "crown", label: "Crown", values: CROWNS },
  { key: "weapon", label: "Weapon", values: WEAPONS },
  { key: "aura", label: "Aura", values: AURAS },
  { key: "pattern", label: "Pattern", values: PATTERNS },
  { key: "mutation", label: "Mutation", values: ["Fixed point", "Echo", ...MUTATION_FIELDS] },
];
