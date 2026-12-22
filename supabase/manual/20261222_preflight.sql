-- PRE-MIGRATION check for 20261222_indiplex_gateway.sql — READ-ONLY.
-- Meaningful only before the first run: afterwards 'no Indiplex objects yet' is
-- false.
-- Every row's `ok` must be true. Keep the output: postcheck compares the counts.
select 'ISGPay migration 20261119 present' as check_name,
       count(*) = 2 as ok,
       string_agg(column_name, ',') as value
  from information_schema.columns
 where table_schema = 'public' and table_name = 'orders' and column_name in ('gateway_environment', 'app_user_id')
union all
select 'payments.failure_reason present', count(*) = 1, null
  from information_schema.columns
 where table_schema = 'public' and table_name = 'payments' and column_name = 'failure_reason'
union all
select 'no Indiplex objects yet', count(*) = 0, string_agg(proname, ',')
  from pg_proc where proname in ('create_indiplex_order', 'attach_indiplex_order', 'settle_indiplex_order')
union all
select 'current ' || conname, true, pg_get_constraintdef(oid)
  from pg_constraint where conname in ('orders_payment_method_check', 'payments_provider_check')
union all
select 'orders by method', true, string_agg(payment_method || '=' || n, ' ')
  from (select payment_method, count(*) n from public.orders group by 1 order by 1) t
union all
select 'payments by provider', true, string_agg(provider || '=' || n, ' ')
  from (select provider, count(*) n from public.payments group by 1 order by 1) t;
