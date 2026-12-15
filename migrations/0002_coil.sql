create table if not exists coil (
  id integer primary key,
  next_id integer not null,
  challenge text not null,
  anchor_motes integer not null,
  last_mint_ms bigint not null,
  minted integer not null
);

insert into coil (id, next_id, challenge, anchor_motes, last_mint_ms, minted)
values (1, 1, '', 112, 0, 0)
on conflict (id) do nothing;

create table if not exists discoveries (
  token_id integer primary key,
  generation integer not null,
  difficulty integer not null,
  nonce text not null,
  scan_origin text not null,
  embryo text not null,
  dna text not null unique,
  echo text not null,
  challenge text not null,
  extra_zeros integer not null,
  local_attempts integer not null,
  elapsed_ms integer not null,
  commitment text not null,
  finder text not null,
  claimed_at_ms bigint not null,
  toll_cents integer not null,
  toll_wei text not null,
  eth_usd text not null,
  toll_status text not null,
  tx_hash text
);
