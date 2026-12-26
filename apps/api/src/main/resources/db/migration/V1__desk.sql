-- Each store is deployed in its own database. Never accept shop_id from a request.
create table environment (singleton boolean primary key default true check(singleton), name text not null, fixed_at timestamptz, paused boolean default false, experiment text default 'full');
create table account(id text primary key, name text not null, role text not null, enabled boolean default true);
create table orders(id text primary key, owner_id text references account, signed_at timestamptz, ordered_at timestamptz not null);
create index owned_orders on orders(owner_id,ordered_at desc);
create table stock(sku text primary key, product text, color text, size text, price bigint not null check(price>=0), on_hand int not null, held int default 0 not null check(held between 0 and on_hand),version int default 1);
create table order_line(id text primary key,order_id text references orders,sku text references stock,paid_fen bigint not null check(paid_fen>=0),bought int not null check(bought>0),active int default 0 not null, done int default 0 not null,version int default 1, check(active>=0 and done>=0 and active+done<=bought));
create table conversation(id text primary key,owner_id text references account,title text,updated_at timestamptz default now());
create table agent_run(id text primary key,conversation_id text references conversation,owner_id text references account, state text not null default 'QUEUED', intent_rev int default 1, epoch int default 0, worker text, lease_token text,lease_until timestamptz,next_at timestamptz default now(),attempts int default 0,wakes int default 0, budget jsonb default '{}', memory jsonb default '{}',assignee text references account, version int default 1, last_seq int default 0, linked_ticket text,trace_id text,created_at timestamptz default now());
create index due_runs on agent_run(state,next_at);
create index leased on agent_run(lease_until) where state='RUNNING';
create table message(seq bigserial primary key,conversation_id text references conversation,run_id text references agent_run,sender text,content text,created_at timestamptz not null);
create index messages on message(conversation_id,seq);
create table run_checkpoint(run_id text references agent_run,epoch int,intent_rev int,snapshot jsonb,last_seq int,primary key(run_id,epoch));
create table run_event(run_id text references agent_run,seq int,type text,data jsonb,created_at timestamptz default now(), primary key(run_id,seq));
create table evidence(run_id text references agent_run,intent_rev int,ref text,source text,facts jsonb,primary key(run_id,intent_rev,ref));
create table preview(id text primary key,run_id text references agent_run,intent_rev int,snapshot jsonb,expires_at timestamptz);
create table proposal(id text primary key,run_id text references agent_run,revision int,intent_rev int,preview_id text references preview,snapshot jsonb,status text,expires_at timestamptz,reason text,created_at timestamptz,unique(run_id,revision));
create unique index open_offer on proposal(run_id) where status in ('WAIT_CONFIRM','WAIT_REVIEW');
create table decision(proposal_id text references proposal,stage text,actor text references account,verdict text,reason text,created_at timestamptz, primary key(proposal_id,stage));
create table handoff(id bigserial primary key,run_id text references agent_run,summary text,evidence jsonb,pending text,reason text,assignee text,result text,resolved_at timestamptz);
create unique index open_handoff on handoff(run_id) where resolved_at is null;
create table ticket(id text primary key,run_id text references agent_run unique,proposal_id text references proposal unique,owner_id text references account,line_id text references order_line,action text,qty int check(qty>0),target_sku text references stock,amount_fen bigint check(amount_fen>=0),state text,assignee text,version int default 1,created_at timestamptz,due_at timestamptz,receipt text unique,problem text,resume_state text);
create index owned_tickets on ticket(owner_id,state);
create table shipment(ticket_id text references ticket,direction text,carrier text,tracking_no text,state text,last_event_at timestamptz,primary key(ticket_id,direction));
create table operation(op_key text primary key,ticket_id text references ticket,kind text,state text,payload jsonb,receipt jsonb,unique(ticket_id,kind));
create table outbox(op_key text primary key references operation,attempt int default 0,next_at timestamptz default now(),lookup boolean default false);
create index due_ops on outbox(next_at);
create table inbox(source text,event_id text,op_key text,ticket_id text references ticket,payload jsonb,processed boolean default false,primary key(source,event_id));
create table request_log(actor text,route text,request_key text,fingerprint text,response jsonb,primary key(actor,route,request_key));
create table submission(id text primary key,run_id text references agent_run,epoch int,fingerprint text,response jsonb);
create table policy_version(id text primary key,revision serial unique,status text,author text,reviewer text,starts_at timestamptz,ends_at timestamptz,window_hours int check(window_hours>0),review_fen bigint check(review_fen>=0),markdown text,source text,category text default '服饰',embedding_model text default 'zh-bigram-256');
create unique index active_policy on policy_version(category) where status='PUBLISHED';
create table clause(policy_id text references policy_version,clause_id text,action text,body text,embedding vector(256),primary key(policy_id,clause_id));
create table preference(owner_id text references account,key text,value text,source text,expires_at timestamptz,primary key(owner_id,key));
create table case_note(id text primary key,ticket_id text references ticket,body text,author text,reviewer text,review_state text,revision int);
create table audit_log(seq bigserial primary key,trace_id text,run_id text,actor text,action text,object_id text,details jsonb,created_at timestamptz default now());
create index trace_runs on audit_log(run_id,seq);
create table eval_run(id text primary key,report jsonb,created_at timestamptz default now());
do $$
declare t text;
begin
  for t in select tablename from pg_tables where schemaname='public' and tablename not in ('flyway_schema_history','environment')
  loop
    execute format('alter table %I add column shop_id text not null default ''S1'' check(shop_id=''S1'')', t);
    execute format('alter table %I add column if not exists created_at timestamptz default now(), add column if not exists updated_at timestamptz default now()', t);
  end loop;
end $$;
create function stamp() returns trigger language plpgsql as $$ begin new.updated_at=now();return new;end; $$;
do $$ declare t text; begin
for t in select tablename from pg_tables where schemaname='public' and tablename not in ('flyway_schema_history','environment','audit_log')
loop execute format('create trigger set_stamp before update on %I for each row execute function stamp()', t); end loop;
end $$;
create sequence ticket_number start 900;
