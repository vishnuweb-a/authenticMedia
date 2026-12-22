-- Indiplex (UPI intent) gateway.
-- Check whether the target database already has these objects before applying.
-- (supabase/manual/20261222_preflight.sql and _postcheck.sql bracket a run.)
--
-- ADDITIVE ONLY: two CHECK constraints widened, one nullable column, four
-- partial unique indexes, three new functions. No row is rewritten and no
-- Airpay or ISGPay object is changed. Indiplex orders reuse orders /
-- order_items / payments and orders.gateway_environment / app_user_id.

begin;

alter table public.orders drop constraint if exists orders_payment_method_check;
alter table public.orders
  add constraint orders_payment_method_check
  check (payment_method in ('mock', 'airpay', 'isgpay', 'indiplex'));

alter table public.payments drop constraint if exists payments_provider_check;
alter table public.payments
  add constraint payments_provider_check
  check (provider in ('mock', 'airpay', 'isgpay', 'indiplex'));

alter table public.orders add column if not exists gateway_order_id text;
comment on column public.orders.gateway_order_id is
  'Indiplex only: the order id Indiplex returned at intent registration.';

create unique index if not exists orders_indiplex_gateway_order_key
  on public.orders (gateway_order_id)
  where payment_method = 'indiplex' and gateway_order_id is not null;

-- One bank transaction can never settle two orders.
create unique index if not exists payments_indiplex_transaction_key
  on public.payments (provider_payment_id)
  where provider = 'indiplex' and provider_payment_id is not null;

create unique index if not exists orders_indiplex_live_pending_guest_key
  on public.orders (guest_token)
  where payment_method = 'indiplex' and gateway_environment = 'production' and status = 'pending_payment';

create unique index if not exists orders_indiplex_live_pending_user_key
  on public.orders (app_user_id)
  where payment_method = 'indiplex' and gateway_environment = 'production' and status = 'pending_payment'
    and app_user_id is not null;

create or replace function public.create_indiplex_order(
  p_service_slugs       text[],
  p_order_ref           text,
  p_guest_token         uuid,
  p_gateway_environment text,
  p_contact_name        text default null,
  p_contact_email       text default null,
  p_contact_phone       text default null,
  p_app_user_id         uuid default null
)
returns table (id uuid, reference text, total_inr integer, access_token uuid)
language plpgsql
security definer
set search_path = public
as $$
declare
  v_order_id uuid;
  v_total integer;
  v_key bigint;
  v_earlier text;
begin
  if p_gateway_environment is null or p_gateway_environment not in ('uat', 'production') then
    raise exception 'create_indiplex_order: invalid gateway environment';
  end if;
  if p_service_slugs is null or array_length(p_service_slugs, 1) is null then
    raise exception 'create_indiplex_order: no services supplied';
  end if;
  if p_guest_token is null then
    raise exception 'create_indiplex_order: guest token required';
  end if;
  if p_order_ref !~ '^IPX[0-9A-Z]{8}[0-9A-F]{16}$' then
    raise exception 'create_indiplex_order: invalid reference';
  end if;

  select coalesce(sum(s.price_inr), 0) into v_total
    from public.services s
   where s.slug = any (p_service_slugs)
     and s.is_active;

  if v_total <= 0 then
    raise exception 'create_indiplex_order: no active services matched';
  end if;

  -- Live duplicate-payment guard. Takes the SAME lock keys as
  -- create_isgpay_order, so the two cannot race, and also refuses while an
  -- ISGPay order of this shopper is unresolved.
  if p_gateway_environment = 'production' then
    for v_key in
      select distinct k from unnest(array[
        hashtextextended('isgpay-live:guest:' || p_guest_token::text, 0),
        hashtextextended('isgpay-live:user:' || p_app_user_id::text, 0)  -- NULL when signed out
      ]) as k where k is not null order by k
    loop
      perform pg_advisory_xact_lock(v_key);
    end loop;

    select o.reference into v_earlier
      from public.orders o
     where o.payment_method in ('isgpay', 'indiplex')
       and o.gateway_environment = 'production'
       and o.status = 'pending_payment'
       and (o.guest_token = p_guest_token or (p_app_user_id is not null and o.app_user_id = p_app_user_id))
     order by o.created_at
     limit 1;

    if v_earlier is not null then
      raise exception 'create_indiplex_order: unresolved live payment'
        using errcode = 'IG409', detail = v_earlier;
    end if;
  end if;

  insert into public.orders (
    reference, status, subtotal_inr, total_inr, currency, payment_method, guest_token,
    gateway_environment, contact_name, contact_email, contact_phone, app_user_id
  )
  values (
    p_order_ref, 'pending_payment', v_total, v_total, 'INR', 'indiplex', p_guest_token,
    p_gateway_environment, p_contact_name, p_contact_email, p_contact_phone, p_app_user_id
  )
  returning orders.id into v_order_id;

  insert into public.order_items (
    order_id, service_id, service_slug, title, icon, unit_price_inr, quantity, subtotal_inr
  )
  select v_order_id, s.id, s.slug, s.title, s.icon, s.price_inr, 1, s.price_inr
    from public.services s
   where s.slug = any (p_service_slugs)
     and s.is_active;

  insert into public.payments (order_id, provider, status, amount_inr, currency)
  values (v_order_id, 'indiplex', 'pending', v_total, 'INR');

  return query
    select o.id, o.reference, o.total_inr, o.access_token
      from public.orders o
     where o.id = v_order_id;
end;
$$;

create or replace function public.attach_indiplex_order(p_order_ref text, p_gateway_order_id text)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
begin
  update public.orders
     set gateway_order_id = p_gateway_order_id,
         updated_at       = now()
   where reference = p_order_ref
     and payment_method = 'indiplex'
     and status = 'pending_payment'
     and (gateway_order_id is null or gateway_order_id = p_gateway_order_id);
  return found;
end;
$$;

-- The ONE Indiplex settlement write. Only a pending order in the matching
-- environment moves; anything else returns null (already settled).
create or replace function public.settle_indiplex_order(
  p_order_ref           text,
  p_payment_status      text,
  p_gateway_ref         text,
  p_gateway_environment text
)
returns text
language plpgsql
security definer
set search_path = public
as $$
declare
  v_order_id uuid;
  v_status text := p_payment_status;
  v_ref text := p_gateway_ref;
begin
  if p_payment_status not in ('succeeded', 'failed', 'requires_review') then
    raise exception 'settle_indiplex_order: unsupported payment status';
  end if;
  if p_gateway_environment is null or p_gateway_environment not in ('uat', 'production') then
    raise exception 'settle_indiplex_order: invalid gateway environment';
  end if;
  if p_payment_status = 'succeeded' and coalesce(p_gateway_ref, '') = '' then
    raise exception 'settle_indiplex_order: a paid order needs a transaction id';
  end if;

  select o.id into v_order_id
    from public.orders o
   where o.reference = p_order_ref
     and o.payment_method = 'indiplex'
     and o.gateway_environment = p_gateway_environment
     and o.status = 'pending_payment'
     for update;

  if v_order_id is null then
    return null;
  end if;

  -- A transaction id already recorded on another order is never proof of payment.
  if v_ref is not null and exists (
    select 1 from public.payments p
     where p.provider = 'indiplex' and p.provider_payment_id = v_ref and p.order_id <> v_order_id
  ) then
    v_status := 'requires_review';
    v_ref := null;
  end if;

  update public.orders
     set status         = case v_status when 'succeeded' then 'paid' else v_status end,
         ap_verified_at = case v_status when 'failed' then ap_verified_at else now() end,
         updated_at     = now()
   where id = v_order_id;

  update public.payments
     set status              = v_status,
         provider_payment_id = coalesce(v_ref, provider_payment_id),
         failure_reason      = case v_status when 'failed' then 'no_intent_delivered' else failure_reason end,
         updated_at          = now()
   where order_id = v_order_id
     and provider = 'indiplex'
     and status = 'pending';

  return v_order_id::text;
end;
$$;

revoke all on function public.create_indiplex_order(text[], text, uuid, text, text, text, text, uuid)
  from public, anon, authenticated;
revoke all on function public.attach_indiplex_order(text, text) from public, anon, authenticated;
revoke all on function public.settle_indiplex_order(text, text, text, text) from public, anon, authenticated;

grant execute on function public.create_indiplex_order(text[], text, uuid, text, text, text, text, uuid) to service_role;
grant execute on function public.attach_indiplex_order(text, text) to service_role;
grant execute on function public.settle_indiplex_order(text, text, text, text) to service_role;

commit;
