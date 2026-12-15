import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import test from "node:test";
import { PGlite } from "@electric-sql/pglite";

const pg = new PGlite();
await pg.waitReady;
const files = (await readdir("migrations")).filter((name) => name.endsWith(".sql")).sort();
for (const name of files) {
  await pg.exec(await readFile(`migrations/${name}`, "utf8"));
}

// Same single-flight queue the preview database uses. Overlapping queries on one
// WASM connection throw, which is a crash when many people mint at once.
let queue: Promise<unknown> = Promise.resolve();
function sql<T>(strings: TemplateStringsArray, ...values: unknown[]): Promise<T[]> {
  let text = strings[0] ?? "";
  for (let i = 0; i < values.length; i += 1) text += `$${i + 1}${strings[i + 1] ?? ""}`;
  const run = queue.then(
    () => pg.query<T>(text, values),
    () => pg.query<T>(text, values),
  );
  queue = run.then(
    () => undefined,
    () => undefined,
  );
  return run.then((result) => result.rows);
}

function hex(n: number): string {
  return `0x${n.toString(16).padStart(64, "0")}`;
}

async function claimSeat(tokenId: number, challenge: string, salt: number): Promise<boolean> {
  const dna = hex(salt);
  const rows = await sql<{ token_id: number | null }>`
    with head as (
      select next_id, challenge
      from coil
      where id = 1
      for update
    ),
    gate as (
      select 1 as ok
      from head
      where next_id = ${tokenId}
        and lower(challenge) = lower(${challenge})
    ),
    ins as (
      insert into discoveries (
        token_id, generation, difficulty, nonce, scan_origin, embryo, dna, echo, challenge,
        extra_zeros, local_attempts, elapsed_ms, commitment, finder, claimed_at_ms,
        toll_cents, toll_wei, eth_usd, toll_status, tx_hash
      )
      select
        ${tokenId},
        1,
        16,
        '1',
        '1',
        ${hex(1)},
        ${dna},
        ${hex(2)},
        ${challenge},
        0,
        1,
        1,
        ${hex(3)},
        '0x1111111111111111111111111111111111111111',
        ${Date.now()},
        0,
        '0',
        '3200',
        'settled',
        ${hex(salt)}
      from gate
      where not exists (
        select 1 from discoveries d where lower(d.dna) = lower(${dna})
      )
      returning token_id
    ),
    upd as (
      update coil
      set next_id = ${tokenId + 1},
          challenge = ${hex(tokenId + 1)},
          anchor_motes = 128,
          last_mint_ms = ${Date.now()},
          minted = ${tokenId}
      where id = 1
        and exists (select 1 from ins)
      returning next_id
    )
    select ins.token_id
    from ins
    join upd on true
  `;
  return rows.some((row) => Number(row.token_id) === tokenId);
}

test("a crowd cannot take the same seal twice", async () => {
  const challenge = hex(1);
  await sql`delete from discoveries`;
  await sql`
    update coil
    set next_id = 1,
        challenge = ${challenge},
        anchor_motes = 128,
        last_mint_ms = 0,
        minted = 0,
        contract_address = null
    where id = 1
  `;
  const readers = Array.from({ length: 32 }, async () => {
    for (let turn = 0; turn < 6; turn += 1) {
      await sql`select next_id, minted from coil where id = 1`;
      await sql`select count(*)::int as n from discoveries`;
    }
  });
  const results = await Promise.all([
    ...Array.from({ length: 48 }, (_, index) => claimSeat(1, challenge, 10_000 + index)),
    ...readers,
  ]);
  const claims = results.slice(0, 48) as boolean[];
  assert.equal(claims.filter(Boolean).length, 1);
  const [count] = await sql<{ n: number }>`select count(*)::int as n from discoveries`;
  assert.equal(Number(count?.n), 1);
});

test("a crowd minting onward leaves one continuous chain", async () => {
  const target = 60;
  let salt = 100_000;
  async function worker() {
    for (let turn = 0; turn < 160; turn += 1) {
      const [head] = await sql<{ next_id: number; challenge: string }>`
        select next_id, challenge from coil where id = 1
      `;
      if (!head || Number(head.next_id) > target) return;
      salt += 1;
      await claimSeat(Number(head.next_id), head.challenge, salt);
    }
  }
  async function visitor() {
    for (let turn = 0; turn < 40; turn += 1) {
      await sql`select next_id, challenge, minted from coil where id = 1`;
      await sql`select token_id from discoveries order by token_id desc limit 1`;
    }
  }
  await Promise.all([
    ...Array.from({ length: 24 }, () => worker()),
    ...Array.from({ length: 12 }, () => visitor()),
  ]);
  const rows = await sql<{ token_id: number }>`select token_id from discoveries order by token_id asc`;
  const ids = rows.map((row) => Number(row.token_id));
  assert.equal(ids.length, target);
  assert.deepEqual(
    ids,
    Array.from({ length: target }, (_, index) => index + 1),
  );
});
