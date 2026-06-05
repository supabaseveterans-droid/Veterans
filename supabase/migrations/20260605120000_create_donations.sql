create extension if not exists pgcrypto;

create table if not exists public.donations (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),

  amount_cents integer not null,
  currency text not null,
  interval text not null,
  dedicate boolean not null default false,
  status text not null default 'checkout_created',

  stripe_checkout_session_id text unique,
  stripe_payment_intent_id text,
  stripe_subscription_id text,
  stripe_customer_email text,
  stripe_payment_status text,
  stripe_currency text,
  stripe_amount_total integer,
  stripe_mode text,
  stripe_event jsonb
);

alter table public.donations enable row level security;
