/* Idempotent schema. Embedded as a string so the serverless bundle needs no extra files. */
export const SCHEMA = `
-- !Xchange schema. Idempotent: safe to run on every cold start.
-- Money is integer kobo (bigint) in the ledger; rates are whole naira per $1.

create extension if not exists pgcrypto;

create table if not exists admins (
  id uuid primary key default gen_random_uuid(),
  email text not null unique,
  name text not null,
  password_hash text not null,
  roles text[] not null default '{}',
  totp_secret text,
  totp_enabled boolean not null default false,
  telegram_user_id bigint unique,
  disabled boolean not null default false,
  created_at timestamptz not null default now(),
  last_login_at timestamptz
);

create table if not exists sessions (
  id uuid primary key default gen_random_uuid(),
  admin_id uuid not null references admins(id) on delete cascade,
  token_hash text not null unique,
  ip text, user_agent text,
  created_at timestamptz not null default now(),
  last_seen_at timestamptz not null default now(),
  expires_at timestamptz not null,
  revoked_at timestamptz
);

create table if not exists invites (
  id uuid primary key default gen_random_uuid(),
  email text not null, name text not null, roles text[] not null,
  token_hash text not null unique,
  invited_by uuid references admins(id),
  expires_at timestamptz not null,
  used_at timestamptz
);

create table if not exists login_attempts (
  id bigserial primary key,
  email text, ip text, ok boolean not null,
  at timestamptz not null default now()
);
create index if not exists login_attempts_recent on login_attempts (at);

create table if not exists settings (
  key text primary key,
  value jsonb not null,
  updated_at timestamptz not null default now()
);

create table if not exists tiers (
  id text primary key,            -- t1..t4
  label text not null,
  min_usd numeric not null,
  max_usd numeric,                -- null = no upper bound
  sort int not null
);

create table if not exists assets (
  code text primary key,          -- USDT, USDC, BTC…
  name text not null,
  coingecko_id text not null,
  networks text[] not null,
  min_usd numeric not null default 5,
  enabled boolean not null default true,
  paused boolean not null default false,
  paused_reason text,
  sort int not null default 0
);

create table if not exists rate_versions (
  id bigserial primary key,
  status text not null check (status in ('pending','published','rejected','superseded')),
  note text,
  created_by uuid references admins(id),
  approved_by uuid references admins(id),
  max_change_pct numeric,
  market_ref jsonb,               -- market ngn-per-usd per asset at creation
  created_at timestamptz not null default now(),
  decided_at timestamptz
);

create table if not exists rates (
  version_id bigint not null references rate_versions(id) on delete cascade,
  asset text not null references assets(code),
  tier text not null references tiers(id),
  rate_ngn int not null check (rate_ngn > 0),
  primary key (version_id, asset, tier)
);

create table if not exists market_snapshots (
  id bigserial primary key,
  source text not null,
  data jsonb not null,            -- { USDT: { usd, ngnPerUsd }, … }
  at timestamptz not null default now()
);

create table if not exists customers (
  id uuid primary key default gen_random_uuid(),
  at_id text not null unique,
  legal_name text not null,
  phone text, email text,
  kyc_tier int not null default 0,
  status text not null default 'active' check (status in ('active','frozen')),
  frozen_reason text,
  risk_score int not null default 0,
  autopilot boolean not null default false,
  default_bank jsonb,
  referrer_id uuid references customers(id),
  created_at timestamptz not null default now()
);

create table if not exists kyc_cases (
  id uuid primary key default gen_random_uuid(),
  customer_id uuid not null references customers(id) on delete cascade,
  type text not null,             -- BVN, NIN, LIVENESS, ADDRESS, DOCUMENT
  target_tier int not null,
  status text not null default 'pending' check (status in ('pending','approved','rejected')),
  match_score int,
  reason text,
  reviewed_by uuid references admins(id),
  created_at timestamptz not null default now(),
  reviewed_at timestamptz
);

create table if not exists trades (
  id uuid primary key default gen_random_uuid(),
  ref text not null unique,
  customer_id uuid not null references customers(id),
  asset text not null references assets(code),
  network text not null,
  amount numeric not null,
  usd_value numeric not null,
  tier text not null,
  rate_ngn int not null,
  ngn_amount bigint not null,
  stage text not null default 'awaiting_deposit'
    check (stage in ('awaiting_deposit','confirming','screening','credited','paying','paid','held','failed')),
  stage_times jsonb not null default '{}',
  tx_hash text,
  risk_score int not null default 0,
  hold_reason text,
  sla_alerted jsonb not null default '{}',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists trades_stage on trades (stage);
create index if not exists trades_created on trades (created_at desc);

create table if not exists payouts (
  id uuid primary key default gen_random_uuid(),
  customer_id uuid not null references customers(id),
  trade_id uuid references trades(id),
  amount_ngn bigint not null,
  fee_ngn bigint not null default 0,
  bank jsonb not null,
  status text not null check (status in ('pending_approval','sent','paid','failed','rejected')),
  reason text,
  idempotency_key text not null unique,
  approved_by uuid references admins(id),
  provider_ref text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists ledger_entries (
  id bigserial primary key,
  txn_id uuid not null,
  account text not null,          -- user:<uuid>:ngn, house:inventory, provider:payout, house:fees, expense:referrals
  amount_kobo bigint not null,    -- +credit / -debit; sum per txn_id must be 0
  memo text,
  ref_type text, ref_id text,
  created_at timestamptz not null default now()
);
create index if not exists ledger_account on ledger_entries (account);
create index if not exists ledger_txn on ledger_entries (txn_id);

create table if not exists chats (
  id uuid primary key default gen_random_uuid(),
  customer_id uuid not null references customers(id),
  trade_id uuid references trades(id),
  assignee_id uuid references admins(id),
  status text not null default 'open' check (status in ('open','waiting','resolved')),
  last_customer_at timestamptz,
  last_admin_at timestamptz,
  sla_alerted boolean not null default false,
  created_at timestamptz not null default now()
);

create table if not exists chat_messages (
  id bigserial primary key,
  chat_id uuid not null references chats(id) on delete cascade,
  sender text not null check (sender in ('customer','admin','system','note')),
  admin_id uuid references admins(id),
  body text not null,
  created_at timestamptz not null default now()
);

create table if not exists alerts (
  id bigserial primary key,
  kind text not null,
  severity text not null check (severity in ('info','warn','critical')),
  title text not null,
  body text not null,
  entity_ref text,
  telegram_sent boolean not null default false,
  telegram_error text,
  acked_by uuid references admins(id),
  acked_via text,
  acked_at timestamptz,
  created_at timestamptz not null default now()
);
create index if not exists alerts_open on alerts (acked_at, created_at desc);

create table if not exists referrals (
  id uuid primary key default gen_random_uuid(),
  referrer_id uuid not null references customers(id),
  referee_id uuid not null unique references customers(id),
  volume_usd numeric not null default 0,
  status text not null default 'progress' check (status in ('progress','qualified','paid','blocked')),
  paid_at timestamptz
);

create table if not exists audit_log (
  id bigserial primary key,
  actor_id uuid,
  actor_label text not null,
  action text not null,
  entity text not null,
  entity_id text,
  before jsonb, after jsonb,
  ip text,
  at timestamptz not null default now(),
  prev_hash text not null,
  hash text not null
);
`;
