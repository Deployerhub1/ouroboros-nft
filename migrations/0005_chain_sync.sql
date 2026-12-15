-- Chain-is-truth sync (additive only; nothing is deleted or reset).
-- Discoveries are upserted from SealMinted logs of the pinned contract.
alter table discoveries add column if not exists contract_address text;
alter table discoveries add column if not exists block_number bigint;
alter table discoveries add column if not exists anchor_after_motes integer;

-- Head cache + log-sync cursor for the pinned contract.
alter table coil add column if not exists contract_address text;
alter table coil add column if not exists chain_id integer;
alter table coil add column if not exists last_synced_block bigint not null default 0;
