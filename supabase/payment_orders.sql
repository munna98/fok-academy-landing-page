create extension if not exists pgcrypto;

create table if not exists public.payment_orders (
  order_id text primary key,
  hdfc_order_ref text,
  customer_id text not null,
  customer_name text,
  customer_email text,
  customer_phone text,
  customer_country text,
  customer_state text,
  customer_district text,
  traffic_source text,
  utm_source text,
  utm_medium text,
  utm_campaign text,
  utm_content text,
  utm_term text,
  fbclid text,
  referrer_url text,
  landing_page text,
  amount numeric(12,2) not null,
  currency text not null default 'INR',
  status text not null default 'PENDING',
  transaction_id text,
  payment_method_type text,
  verified boolean not null default false,
  verification_source text,
  gateway_response jsonb,
  gateway_status_response jsonb,
  paid_at timestamptz,
  created_at timestamptz not null default timezone('utc', now()),
  updated_at timestamptz not null default timezone('utc', now())
);

-- Migration: add location columns if upgrading an existing database
alter table public.payment_orders add column if not exists customer_country text;
alter table public.payment_orders add column if not exists customer_state text;
alter table public.payment_orders add column if not exists customer_district text;

-- Migration: add marketing & traffic attribution columns
alter table public.payment_orders add column if not exists traffic_source text;
alter table public.payment_orders add column if not exists utm_source text;
alter table public.payment_orders add column if not exists utm_medium text;
alter table public.payment_orders add column if not exists utm_campaign text;
alter table public.payment_orders add column if not exists utm_content text;
alter table public.payment_orders add column if not exists utm_term text;
alter table public.payment_orders add column if not exists fbclid text;
alter table public.payment_orders add column if not exists referrer_url text;
alter table public.payment_orders add column if not exists landing_page text;

-- Migration: add email notification tracking columns
alter table public.payment_orders add column if not exists email_sent_type text;
alter table public.payment_orders add column if not exists email_sent_at timestamptz;
alter table public.payment_orders add column if not exists email_message_id text;

create unique index if not exists payment_orders_transaction_id_key
  on public.payment_orders (transaction_id)
  where transaction_id is not null;

create index if not exists payment_orders_customer_id_idx
  on public.payment_orders (customer_id);

create index if not exists payment_orders_status_idx
  on public.payment_orders (status);

create index if not exists payment_orders_traffic_source_idx
  on public.payment_orders (traffic_source);

create or replace function public.set_payment_orders_updated_at()
returns trigger
language plpgsql
as $$
begin
  new.updated_at = timezone('utc', now());
  return new;
end;
$$;

drop trigger if exists payment_orders_set_updated_at on public.payment_orders;

create trigger payment_orders_set_updated_at
before update on public.payment_orders
for each row
execute function public.set_payment_orders_updated_at();
