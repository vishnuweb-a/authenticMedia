-- Rollback of 20261222_indiplex_gateway.sql. Prefer switching the INDIPLEX_*
-- flags off instead. This REFUSES to run once any Indiplex order exists: money
-- records are never deleted.
begin;

do $$
begin
  if exists (select 1 from public.orders where payment_method = 'indiplex') then
    raise exception 'Indiplex orders exist: do not roll back, disable the flags instead';
  end if;
end $$;

drop function if exists public.create_indiplex_order(text[], text, uuid, text, text, text, text, uuid);
drop function if exists public.attach_indiplex_order(text, text);
drop function if exists public.settle_indiplex_order(text, text, text, text);
drop function if exists public.create_indiplex_test_order(text, uuid);
drop index if exists public.orders_indiplex_gateway_order_key;
drop index if exists public.payments_indiplex_transaction_key;
drop index if exists public.orders_indiplex_live_pending_guest_key;
drop index if exists public.orders_indiplex_live_pending_user_key;
alter table public.orders drop column if exists gateway_order_id;

alter table public.orders drop constraint if exists orders_payment_method_check;
alter table public.orders
  add constraint orders_payment_method_check check (payment_method in ('mock', 'airpay', 'isgpay'));
alter table public.payments drop constraint if exists payments_provider_check;
alter table public.payments
  add constraint payments_provider_check check (provider in ('mock', 'airpay', 'isgpay'));

commit;
