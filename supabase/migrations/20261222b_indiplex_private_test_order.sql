-- Private Re 1 Indiplex payment test. Apply after 20261222_indiplex_gateway.sql.
--
-- ADDITIVE ONLY: one function. There is deliberately NO services row, so nothing
-- priced at Re 1 exists in the catalogue for a customer to see or name. The
-- price is fixed here; the only caller is the server, for a verified and
-- allowlisted tester. Settlement is the ordinary settle_indiplex_order.

begin;

create or replace function public.create_indiplex_test_order(p_order_ref text, p_app_user_id uuid)
returns table (total_inr integer, access_token uuid)
language plpgsql
security definer
set search_path = public
as $$
declare
  v_order_id uuid;
begin
  if p_app_user_id is null then
    raise exception 'create_indiplex_test_order: account required';
  end if;
  if p_order_ref !~ '^IPX[0-9A-Z]{8}[0-9A-F]{16}$' then
    raise exception 'create_indiplex_test_order: invalid reference';
  end if;

  insert into public.orders (
    reference, status, subtotal_inr, total_inr, currency, payment_method, guest_token,
    gateway_environment, app_user_id
  )
  values (
    p_order_ref, 'pending_payment', 1, 1, 'INR', 'indiplex', gen_random_uuid(),
    'production', p_app_user_id
  )
  returning id into v_order_id;

  insert into public.order_items (order_id, service_slug, title, icon, unit_price_inr, quantity, subtotal_inr)
  values (v_order_id, 'indiplex-private-test', 'Private payment test', 'card', 1, 1, 1);

  insert into public.payments (order_id, provider, status, amount_inr, currency)
  values (v_order_id, 'indiplex', 'pending', 1, 'INR');

  return query select o.total_inr, o.access_token from public.orders o where o.id = v_order_id;
end;
$$;

revoke all on function public.create_indiplex_test_order(text, uuid) from public, anon, authenticated;
grant execute on function public.create_indiplex_test_order(text, uuid) to service_role;

commit;
