-- SQL Migration for Auto-Email Settings & Templates in Supabase Database
-- Run this in Supabase SQL Editor to persist admin email templates in Supabase DB

create table if not exists public.email_settings (
  id text primary key default 'default',
  success_enabled boolean not null default true,
  failure_enabled boolean not null default true,
  whatsapp_support_link text,
  success_subject text,
  success_body text,
  failure_subject text,
  failure_body text,
  updated_at timestamptz not null default timezone('utc', now())
);

alter table public.email_settings add column if not exists success_enabled boolean not null default true;
alter table public.email_settings add column if not exists failure_enabled boolean not null default true;
alter table public.email_settings add column if not exists whatsapp_support_link text;
alter table public.email_settings add column if not exists success_subject text;
alter table public.email_settings add column if not exists success_body text;
alter table public.email_settings add column if not exists failure_subject text;
alter table public.email_settings add column if not exists failure_body text;
alter table public.email_settings add column if not exists updated_at timestamptz not null default timezone('utc', now());

alter table public.email_settings enable row level security;

create policy "Allow service role full access to email settings"
  on public.email_settings for all
  using (true);
