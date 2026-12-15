-- Collection pagination / snapshot / count queries filter by the pinned
-- contract and order by token id; without this they scan every discovery
-- row (10,000 at full mint, plus any legacy-contract rows kept in the DB).
create index if not exists discoveries_contract_token_idx
  on discoveries (lower(contract_address), token_id);
