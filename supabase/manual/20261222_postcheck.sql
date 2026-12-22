-- POST-MIGRATION check for 20261222_indiplex_gateway.sql — READ-ONLY.
-- Every row's `ok` must be true; the counts must match preflight unless the
-- shop took orders in between.
with sig(s) as (values
  ('public.create_indiplex_order(text[], text, uuid, text, text, text, text, uuid)'),
  ('public.attach_indiplex_order(text, text)'),
  ('public.settle_indiplex_order(text, text, text, text)')
)
select 'constraint ' || conname as check_name,
       pg_get_constraintdef(oid) like '%indiplex%' as ok,
       pg_get_constraintdef(oid) as value
  from pg_constraint where conname in ('orders_payment_method_check', 'payments_provider_check')
union all
select 'orders.gateway_order_id', count(*) = 1, null
  from information_schema.columns
 where table_schema = 'public' and table_name = 'orders' and column_name = 'gateway_order_id'
union all
select '4 Indiplex unique indexes', count(*) = 4, string_agg(indexname, ',')
  from pg_indexes
 where schemaname = 'public'
   and indexname in ('orders_indiplex_gateway_order_key', 'payments_indiplex_transaction_key',
                     'orders_indiplex_live_pending_guest_key', 'orders_indiplex_live_pending_user_key')
union all
select '3 functions, SECURITY DEFINER, pinned search_path',
       count(*) = 3 and bool_and(prosecdef and proconfig @> array['search_path=public']), count(*)::text
  from pg_proc where proname in ('create_indiplex_order', 'attach_indiplex_order', 'settle_indiplex_order')
union all
select 'service_role can execute', bool_and(has_function_privilege('service_role', s, 'execute')), null from sig
union all
select 'anon/authenticated/PUBLIC cannot execute',
       not bool_or(has_function_privilege('anon', s, 'execute')
                or has_function_privilege('authenticated', s, 'execute')
                or has_function_privilege('public', s, 'execute')), null from sig
union all
select 'orders by method', true, string_agg(payment_method || '=' || n, ' ')
  from (select payment_method, count(*) n from public.orders group by 1 order by 1) t
union all
select 'payments by provider', true, string_agg(provider || '=' || n, ' ')
  from (select provider, count(*) n from public.payments group by 1 order by 1) t;
