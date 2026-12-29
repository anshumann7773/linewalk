create table if not exists factory (
  id text primary key, name text not null, currency text not null, clock timestamptz, data_version int not null default 0);

-- Every row we were ever given, untouched. Everything else points back here.
create table if not exists record (
  id bigserial primary key, factory text not null references factory, source text not null, key text not null,
  place text not null, raw json not null, version int not null default 1, gone boolean not null default false,
  read_at timestamptz not null default now(), unique (factory, source, key));

create table if not exists source_run (
  id bigserial primary key, factory text not null references factory, source text not null, ok boolean not null,
  rows int, changed int, tries int not null, error text, at timestamptz not null default now());

-- The shared model. `record` is the row that said so.
create table if not exists orders (
  factory text not null, id text not null, customer text, product text, qty int, value numeric, due timestamptz, shipped timestamptz,
  note text, record bigint not null references record, primary key (factory, id));
create table if not exists batches (
  factory text not null, id text not null, product text, machine text, lot text, qty int, plan_start timestamptz, plan_end timestamptz,
  start timestamptz, finish timestamptz, record bigint not null references record, primary key (factory, id));
create table if not exists lots (
  factory text not null, id text not null, supplier text, material text, due timestamptz, received timestamptz,
  record bigint not null references record, primary key (factory, id));
create table if not exists parts (
  factory text not null, "order" text not null, batch text not null, qty int, how text not null, record bigint not null references record);
create table if not exists inspections (
  factory text not null, id text not null, at timestamptz, batch text, typed text, how text not null, result text, defect text, machine text,
  product text, record bigint not null references record, primary key (factory, id));
create table if not exists tickets (
  factory text not null, id text not null, machine text, kind text, opened timestamptz, closed timestamptz, text text,
  record bigint not null references record, primary key (factory, id));
create table if not exists readings (
  factory text not null, machine text not null, at timestamptz not null, vibration real, record bigint not null references record);
create table if not exists manual_pages (
  factory text not null, manual text not null, page int not null, text text not null, machines text[] not null, "limit" real,
  record bigint not null references record, primary key (factory, manual, page));

create table if not exists problems (
  factory text not null, id text not null, kind text not null, text text not null, field text, typed text, suggestion text,
  choices text[] not null default '{}', record bigint references record, primary key (factory, id));

-- What people decided. These survive every new import.
create table if not exists decisions (
  factory text not null, source text not null, key text not null, value text, person text not null, at timestamptz not null default now(),
  primary key (factory, source, key));
create table if not exists actions (
  id bigserial primary key, factory text not null references factory, kind text not null, target text not null, title text not null, reason text not null,
  evidence jsonb not null, status text not null default 'waiting', asked_by text not null, asked_at timestamptz not null default now(),
  decided_by text, decided_at timestamptz, works_from timestamptz, note text, sent_as text, outcome jsonb);
create unique index if not exists one_open_action on actions (factory, kind, target) where status in ('waiting', 'approved');
create table if not exists answers (
  id bigserial primary key, factory text not null references factory, person text not null, question text not null, answer jsonb not null,
  helpful boolean, comment text, at timestamptz not null default now());

create index if not exists readings_by_machine on readings (factory, machine, at);

-- People may only see their own factories. The database enforces it, not the code above it.
do $$
declare t text;
begin
  if not exists (select from pg_roles where rolname = 'linewalk_reader') then create role linewalk_reader; end if;
  foreach t in array array['record','source_run','orders','batches','lots','parts','inspections','tickets','readings','manual_pages',
                           'problems','decisions','actions','answers'] loop
    execute format('alter table %I enable row level security', t);
    execute format('drop policy if exists own_factory on %I', t);
    execute format('create policy own_factory on %I using (factory = any (string_to_array(current_setting(''app.factories'', true), '','')))', t);
  end loop;
end $$;
alter table factory enable row level security;
drop policy if exists own_factory on factory;
create policy own_factory on factory using (id = any (string_to_array(current_setting('app.factories', true), ',')));
grant select on all tables in schema public to linewalk_reader;
grant insert, update on decisions, actions, answers to linewalk_reader;
grant usage on all sequences in schema public to linewalk_reader;
