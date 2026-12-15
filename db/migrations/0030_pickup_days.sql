-- 0030 — pickup only on certain weekdays (Mochi Cheesecake: Wednesday and Sunday).
--
-- Target: the XOXO Pastry database, Supabase project xlicuyemmiapundcqqqf
-- (NOT the HappyMax CRM project fujjzktpumaxnyofsszy — check before running).
--
-- Owner's request (15.12.2026): Mochi Cheesecake is made for the farmers' market at
-- Windward Mall (Wednesday and Sunday), so on other days it may not be ready — the site
-- must take Mochi orders only for a Wednesday or Sunday pickup.
--
-- What it adds (only additions; place_order is NOT changed, no order row is touched):
--
--   products.pickup_days smallint[] — weekdays a product can be picked up, Postgres
--     numbering (0 = Sunday, 1 = Monday … 3 = Wednesday … 6 = Saturday).
--     NULL = any day (every existing product stays that way, except the six below).
--   The six Mochi Cheesecake products get {0,3} (Sunday, Wednesday).
--   order_items_check_pickup_day — BEFORE INSERT trigger on order_items, next to the
--     Sold out one: place_order writes the order (with needed_date) first, then each
--     item; an item whose product has pickup_days not containing that date's weekday
--     raises DAY_UNAVAILABLE (hint = product id) and the whole order rolls back.
--     The website's order-form.js shows that as a message on the row; the date picker
--     already greys out other days when such a product is in the order.
--   Admins can set the days in admin.html → Menu → Edit order form option.
--
-- Order of a safe run (Supabase dashboard → SQL editor):
--   1. before:  select count(*) from orders; select count(*) from order_items;
--               select count(*) from products;
--   2. dry run: begin; <this file>; <checks below>; rollback;
--   3. apply this file.
--   4. after:   the three counts are unchanged;
--               select id, pickup_days from products where pickup_days is not null;  -- 6 rows, {0,3}
--   5. then push the website code (order-form.js, datepicker.js, admin-menu.js).
--      The code also works before this file is applied (it falls back to "any day"),
--      but the restriction only exists once both are in.
--
-- Checks for the dry run (inside the same begin … rollback):
--   do $t$ declare r jsonb; begin
--     -- a Mochi on a Monday must be refused
--     begin
--       perform public.place_order(jsonb_build_object(
--         'customer_name','TEST dry run','customer_phone','8085550100','fulfillment','pickup',
--         'needed_date', (current_date + ((7 - extract(dow from current_date)::int) % 7 + 1))::text,
--         'items', jsonb_build_array(jsonb_build_object('product_id','mochi-cheesecake-mochi-cheesecake-lemon--2eu3','quantity',2))));
--       raise exception 'FAIL: Monday Mochi was accepted';
--     exception when others then
--       if sqlerrm <> 'DAY_UNAVAILABLE' then raise; end if;
--     end;
--     -- the same Mochi on a Wednesday + a Christmas Box must go through
--     r := public.place_order(jsonb_build_object(
--         'customer_name','TEST dry run','customer_phone','8085550100','fulfillment','pickup',
--         'needed_date', (current_date + ((3 - extract(dow from current_date)::int + 7) % 7) + 7)::text,
--         'items', jsonb_build_array(
--            jsonb_build_object('product_id','mochi-cheesecake-mochi-cheesecake-lemon--2eu3','quantity',2),
--            jsonb_build_object('product_id','christmas-dessert-box-christmas-box-x06p','quantity',1))));
--     raise notice 'Wednesday order ok: %', r;
--   end $t$;
--   (Everything, including the Telegram send that pg_net would queue, is undone by rollback.)

-- ---------- 1. the column ----------
alter table public.products
  add column if not exists pickup_days smallint[];

alter table public.products
  drop constraint if exists products_pickup_days_valid;
alter table public.products
  add constraint products_pickup_days_valid check (
    pickup_days is null
    or (cardinality(pickup_days) between 1 and 7
        and pickup_days <@ array[0,1,2,3,4,5,6]::smallint[])
  );

comment on column public.products.pickup_days is
  'Weekdays this product can be picked up (0 = Sunday … 6 = Saturday). NULL = any day. '
  'Enforced by the order_items_check_pickup_day trigger; set in admin.html → Menu.';

-- ---------- 2. Mochi Cheesecake: Wednesday and Sunday ----------
do $$
declare n int;
begin
  update public.products
     set pickup_days = array[0,3]::smallint[]
   where id like 'mochi-cheesecake-%';
  get diagnostics n = row_count;
  if n <> 6 then
    raise exception 'expected 6 Mochi Cheesecake products, found %', n;
  end if;
end $$;

-- ---------- 3. the order path ----------
create or replace function public.order_items_check_pickup_day()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_days smallint[];
  v_date date;
begin
  select p.pickup_days into v_days from public.products p where p.id = new.product_id;
  if v_days is null then
    return new;
  end if;
  select o.needed_date into v_date from public.orders o where o.id = new.order_id;
  if v_date is not null and not (extract(dow from v_date)::smallint = any (v_days)) then
    raise exception 'DAY_UNAVAILABLE' using hint = new.product_id;
  end if;
  return new;
end;
$$;

drop trigger if exists order_items_check_pickup_day on public.order_items;
create trigger order_items_check_pickup_day before insert on public.order_items
  for each row execute function public.order_items_check_pickup_day();

revoke all on function public.order_items_check_pickup_day() from public, anon, authenticated;

-- ---------- 4. admins set the days in the Menu tab ----------
-- (RLS on products already limits writes to is_admin(); this only opens the column.)
grant insert (pickup_days), update (pickup_days) on public.products to authenticated;
