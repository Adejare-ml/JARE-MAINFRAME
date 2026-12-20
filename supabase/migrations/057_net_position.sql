-- ============================================================================
-- 057_net_position.sql
--
-- Run after 055 (056 is reserved for another branch; this file does not
-- depend on it). Idempotent; safe to re-run.
--
-- Net position beside net worth in the daily snapshot. total_balance keeps
-- its meaning (every active wallet's balance, summed), so the 90-day
-- history and the forecast's backtest read it exactly as before. Four new
-- nullable columns sit beside it:
--
--   i_owe        what is still owed on open loans I owe
--   owed_to_me   what is still owed to me on open loans
--   in_cycles    what I have paid into open ajo / esusu rounds; the owner's
--                decision is that these contributions are savings he still
--                owns, not spending
--   net_position total_balance - i_owe + owed_to_me + in_cycles
--
-- The arithmetic is src/lib/debts.js debtTotals with paidTotals, which is
-- what Budget shows as "Net position" (src/lib/position.js netPosition):
--   a loan's outstanding = greatest(0, principal - (amount_paid + linked
--     repayments)), where a linked repayment is a non-voided transaction
--     with that debt_id in the repaying direction (debit for i_owe, credit
--     for owed_to_me);
--   a round's contribution = contribution * least(greatest(cycle_position
--     or 1, 1), cycle_size), and nothing when cycle_size is not positive.
--
-- Rows written before this file keep null in the new columns: there is no
-- history of the debts table to rebuild them from. The app reads none of
-- these columns before they exist (src/lib/schema.js).
-- ============================================================================


-- ---------------------------------------------------------------------------
-- 1. Columns
-- ---------------------------------------------------------------------------

alter table wallet_snapshots add column if not exists i_owe        numeric;
alter table wallet_snapshots add column if not exists owed_to_me   numeric;
alter table wallet_snapshots add column if not exists in_cycles    numeric;
alter table wallet_snapshots add column if not exists net_position numeric;


-- ---------------------------------------------------------------------------
-- 2. The debt totals, as debtTotals works them out
-- ---------------------------------------------------------------------------

create or replace function jare_debt_totals(p_owner uuid)
returns table (i_owe numeric, owed_to_me numeric, in_cycles numeric)
language sql
stable
as $$
  with open_debts as (
    select d.*
      from debts d
     where d.user_id = p_owner and d.settled is not true
  ), loans as (
    select d.direction,
           greatest(0, coalesce(d.principal, 0) - (
             coalesce(d.amount_paid, 0) + coalesce((
               select sum(t.amount)
                 from transactions t
                where t.debt_id = d.id
                  and t.voided is not true
                  and t.type = case when d.direction = 'owed_to_me' then 'credit' else 'debit' end
             ), 0)
           )) as left_to_pay
      from open_debts d
     where d.kind not in ('ajo', 'esusu')
  ), rounds as (
    select case
             when coalesce(d.cycle_size, 0) <= 0 then 0
             else coalesce(d.contribution, 0)
                  * least(greatest(coalesce(nullif(d.cycle_position, 0), 1), 1), d.cycle_size)
           end as contributed
      from open_debts d
     where d.kind in ('ajo', 'esusu')
  )
  select coalesce((select sum(left_to_pay) from loans where direction = 'i_owe'), 0),
         coalesce((select sum(left_to_pay) from loans where direction <> 'i_owe'), 0),
         coalesce((select sum(contributed) from rounds), 0);
$$;

revoke execute on function jare_debt_totals(uuid) from public, anon, authenticated;


-- ---------------------------------------------------------------------------
-- 3. The snapshot, extended (037's body, plus the debt columns)
-- ---------------------------------------------------------------------------

create or replace function snapshot_net_worth(p_date date default null) returns jsonb
language plpgsql
security invoker
as $$
declare
  v_owner uuid;
  v_date  date := coalesce(p_date, (now() at time zone 'Africa/Lagos')::date - 1);
  v_total numeric := 0;
  v_by    jsonb := '{}'::jsonb;
  v_count integer := 0;
  v_iowe  numeric := 0;
  v_owed  numeric := 0;
  v_cycle numeric := 0;
  v_net   numeric := 0;
begin
  begin
    v_owner := jare_sole_owner();

    -- A day with no active wallets still writes a ₦0 row: a flat day is
    -- data, a missing day is a gap the chart cannot tell from "did not run".
    select coalesce(sum(balance), 0),
           coalesce(jsonb_object_agg(id, balance), '{}'::jsonb),
           count(*)
      into v_total, v_by, v_count
      from wallets
     where user_id = v_owner and is_active is true;

    select i_owe, owed_to_me, in_cycles into v_iowe, v_owed, v_cycle from jare_debt_totals(v_owner);
    v_net := v_total - v_iowe + v_owed + v_cycle;

    insert into wallet_snapshots (user_id, snapshot_date, total_balance, by_wallet, i_owe, owed_to_me, in_cycles, net_position)
    values (v_owner, v_date, v_total, v_by, v_iowe, v_owed, v_cycle, v_net)
    on conflict (user_id, snapshot_date)
    do update set total_balance = excluded.total_balance, by_wallet = excluded.by_wallet,
                  i_owe = excluded.i_owe, owed_to_me = excluded.owed_to_me,
                  in_cycles = excluded.in_cycles, net_position = excluded.net_position;

    perform record_sync_run('snapshot-net-worth', true,
      format('%s wallet(s), total %s, net position %s, dated %s (pg_cron)', v_count, v_total, v_net, v_date));

    return jsonb_build_object('ok', true, 'date', v_date, 'wallets', v_count, 'total', v_total,
                              'net_position', v_net, 'i_owe', v_iowe, 'owed_to_me', v_owed, 'in_cycles', v_cycle);
  exception when others then
    begin
      perform record_sync_run('snapshot-net-worth', false, left(sqlerrm, 500));
    exception when others then
      null;
    end;
    return jsonb_build_object('ok', false, 'date', v_date, 'error', sqlerrm);
  end;
end
$$;

revoke execute on function snapshot_net_worth(date) from public, anon, authenticated;


-- ---------------------------------------------------------------------------
-- Verify
-- ---------------------------------------------------------------------------

do $$
declare
  owner_id uuid;
  probe    date := '2000-01-02';
  w        uuid;
  d_loan   uuid;
  d_owed   uuid;
  d_ajo    uuid;
  r        jsonb;
  snap     record;
  base     record;
begin
  if (select count(*) from information_schema.columns
       where table_name = 'wallet_snapshots' and column_name in ('i_owe', 'owed_to_me', 'in_cycles', 'net_position')) <> 4 then
    raise exception 'the net position columns were not added to wallet_snapshots';
  end if;
  if exists (select 1 from information_schema.columns
              where table_name = 'wallet_snapshots' and column_name = 'net_position' and is_nullable = 'NO') then
    raise exception 'net_position must be nullable: rows before 057 have none';
  end if;
  if not exists (select 1 from jare_owner) then
    raise notice 'net position: no pinned owner yet, function checks skipped';
    return;
  end if;
  owner_id := jare_sole_owner();

  -- What the owner already has, so the probe rows are measured on top of it.
  select * into base from jare_debt_totals(owner_id);

  insert into wallets (user_id, name, type, balance, is_active)
  values (owner_id, '__probe057__', 'bank', 0, true) returning id into w;
  insert into debts (user_id, direction, kind, counterparty, principal, amount_paid)
  values (owner_id, 'i_owe', 'loan', '__probe057 loan__', 100000, 20000) returning id into d_loan;
  insert into debts (user_id, direction, kind, counterparty, principal, amount_paid)
  values (owner_id, 'owed_to_me', 'loan', '__probe057 owed__', 25000, 0) returning id into d_owed;
  insert into debts (user_id, direction, kind, counterparty, contribution, cycle_size, cycle_position)
  values (owner_id, 'i_owe', 'ajo', '__probe057 ajo__', 10000, 6, 3) returning id into d_ajo;
  -- A linked repayment counts; a voided one and one in the wrong direction do not.
  insert into transactions (user_id, wallet_id, type, amount, source, transaction_id, category, transaction_date, debt_id, voided)
  values (owner_id, w, 'debit',  10000, 'manual', 'probe057-a', 'Loan Repayment', probe, d_loan, false),
         (owner_id, w, 'debit',   5000, 'manual', 'probe057-b', 'Loan Repayment', probe, d_loan, true),
         (owner_id, w, 'credit',  7000, 'manual', 'probe057-c', 'Loan Repayment', probe, d_loan, false);

  r := snapshot_net_worth(probe);
  if not (r->>'ok')::boolean then raise exception 'snapshot_net_worth failed: %', r; end if;
  select * into snap from wallet_snapshots where user_id = owner_id and snapshot_date = probe;
  if snap.i_owe - base.i_owe <> 70000 then raise exception 'i_owe: expected 70000 more, got %', snap.i_owe - base.i_owe; end if;
  if snap.owed_to_me - base.owed_to_me <> 25000 then raise exception 'owed_to_me: expected 25000 more, got %', snap.owed_to_me - base.owed_to_me; end if;
  if snap.in_cycles - base.in_cycles <> 30000 then raise exception 'in_cycles: expected 30000 more, got %', snap.in_cycles - base.in_cycles; end if;
  if snap.net_position <> snap.total_balance - snap.i_owe + snap.owed_to_me + snap.in_cycles then
    raise exception 'net_position does not add up';
  end if;
  if snap.total_balance <> (select coalesce(sum(balance), 0) from wallets where user_id = owner_id and is_active is true) then
    raise exception 'total_balance changed its meaning';
  end if;

  -- A settled debt drops out.
  update debts set settled = true where id = d_owed;
  r := snapshot_net_worth(probe);
  if (select owed_to_me from wallet_snapshots where user_id = owner_id and snapshot_date = probe) <> base.owed_to_me then
    raise exception 'a settled debt was still counted';
  end if;

  delete from transactions where transaction_id like 'probe057-%';
  delete from debts where id in (d_loan, d_owed, d_ajo);
  delete from wallets where id = w;
  delete from wallet_snapshots where user_id = owner_id and snapshot_date = probe;
  delete from sync_runs where job = 'snapshot-net-worth' and summary like '%dated ' || probe || '%';

  raise notice 'net position verified: debt columns filled as debtTotals counts them, total_balance unchanged';
end
$$;
