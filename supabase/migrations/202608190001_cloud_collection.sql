-- Japanese Lexical Tutor v3 private cloud collection.
-- Run with the Supabase migration service role. Browser clients receive only
-- owner-scoped reads and the three validated RPC entry points below.

create table if not exists public.jlt_collections (
  id uuid primary key,
  owner_id uuid not null unique references auth.users(id) on delete cascade,
  bootstrap_complete boolean not null default false,
  generation bigint not null default 1 check (generation > 0),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.jlt_entities (
  collection_id uuid not null references public.jlt_collections(id) on delete cascade,
  entity_type text not null check (entity_type in ('metadata', 'settings', 'deck', 'note_type', 'note', 'card', 'activation', 'migration', 'media')),
  entity_id text not null check (length(entity_id) between 1 and 512),
  revision bigint not null check (revision > 0),
  payload jsonb not null default '{}'::jsonb check (jsonb_typeof(payload) = 'object'),
  deleted boolean not null default false,
  updated_at timestamptz not null default now(),
  primary key (collection_id, entity_type, entity_id)
);

create table if not exists public.jlt_review_events (
  collection_id uuid not null references public.jlt_collections(id) on delete cascade,
  event_id text not null check (length(event_id) between 1 and 512),
  card_id text not null check (length(card_id) between 1 and 512),
  reviewed_at timestamptz not null,
  payload jsonb not null check (jsonb_typeof(payload) = 'object'),
  created_at timestamptz not null default now(),
  primary key (collection_id, event_id)
);

create index if not exists jlt_review_events_card_time_idx
  on public.jlt_review_events(collection_id, card_id, reviewed_at, event_id);

create table if not exists public.jlt_changes (
  sequence bigint generated always as identity primary key,
  collection_id uuid not null references public.jlt_collections(id) on delete cascade,
  change_type text not null check (change_type in ('entity', 'review')),
  entity_type text,
  entity_id text,
  revision bigint,
  payload jsonb not null default '{}'::jsonb check (jsonb_typeof(payload) = 'object'),
  deleted boolean not null default false,
  created_at timestamptz not null default now(),
  check (
    (change_type = 'entity' and entity_type is not null and entity_id is not null and revision is not null)
    or (change_type = 'review' and entity_type is null and entity_id is not null and revision is null)
  )
);

create index if not exists jlt_changes_collection_sequence_idx
  on public.jlt_changes(collection_id, sequence);

create table if not exists public.jlt_mutation_receipts (
  collection_id uuid not null references public.jlt_collections(id) on delete cascade,
  mutation_id text not null check (length(mutation_id) between 1 and 512),
  device_id uuid not null,
  result jsonb not null check (jsonb_typeof(result) = 'object'),
  created_at timestamptz not null default now(),
  primary key (collection_id, mutation_id)
);

alter table public.jlt_collections enable row level security;
alter table public.jlt_entities enable row level security;
alter table public.jlt_review_events enable row level security;
alter table public.jlt_changes enable row level security;
alter table public.jlt_mutation_receipts enable row level security;

create or replace function public.jlt_owns_collection(p_collection_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.jlt_collections
    where id = p_collection_id and owner_id = (select auth.uid())
  );
$$;

revoke all on function public.jlt_owns_collection(uuid) from public, anon;
grant execute on function public.jlt_owns_collection(uuid) to authenticated;

drop policy if exists jlt_collections_owner_select on public.jlt_collections;
create policy jlt_collections_owner_select on public.jlt_collections
  for select to authenticated using (owner_id = (select auth.uid()));

drop policy if exists jlt_entities_owner_select on public.jlt_entities;
create policy jlt_entities_owner_select on public.jlt_entities
  for select to authenticated using (public.jlt_owns_collection(collection_id));

drop policy if exists jlt_review_events_owner_select on public.jlt_review_events;
create policy jlt_review_events_owner_select on public.jlt_review_events
  for select to authenticated using (public.jlt_owns_collection(collection_id));

drop policy if exists jlt_changes_owner_select on public.jlt_changes;
create policy jlt_changes_owner_select on public.jlt_changes
  for select to authenticated using (public.jlt_owns_collection(collection_id));

drop policy if exists jlt_mutation_receipts_owner_select on public.jlt_mutation_receipts;
create policy jlt_mutation_receipts_owner_select on public.jlt_mutation_receipts
  for select to authenticated using (public.jlt_owns_collection(collection_id));

revoke insert, update, delete, truncate on public.jlt_collections, public.jlt_entities,
  public.jlt_review_events, public.jlt_changes, public.jlt_mutation_receipts from anon, authenticated;
grant select on public.jlt_collections, public.jlt_entities, public.jlt_review_events,
  public.jlt_changes, public.jlt_mutation_receipts to authenticated;

create or replace function public.jlt_reject_review_mutation()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  -- Preserve immutability for every ordinary operation while still allowing
  -- the collection/auth-user foreign-key cascade to remove an entire account.
  if tg_op = 'DELETE' and not exists (
    select 1 from public.jlt_collections where id = old.collection_id
  ) then
    return old;
  end if;
  raise exception 'Review history is immutable';
end;
$$;

drop trigger if exists jlt_review_events_immutable on public.jlt_review_events;
create trigger jlt_review_events_immutable
before update or delete on public.jlt_review_events
for each row execute function public.jlt_reject_review_mutation();

create or replace function public.jlt_ensure_collection(p_collection_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user_id uuid := auth.uid();
  v_row public.jlt_collections%rowtype;
begin
  if v_user_id is null then raise exception 'Authentication required'; end if;
  if p_collection_id is null then raise exception 'Collection id is required'; end if;

  insert into public.jlt_collections(id, owner_id)
  values (p_collection_id, v_user_id)
  on conflict (owner_id) do nothing;

  select * into v_row from public.jlt_collections where owner_id = v_user_id;
  if v_row.id <> p_collection_id and v_row.bootstrap_complete then
    raise exception 'This account already owns a different canonical collection';
  end if;

  return jsonb_build_object(
    'id', v_row.id,
    'bootstrap_complete', v_row.bootstrap_complete,
    'generation', v_row.generation,
    'updated_at', v_row.updated_at
  );
end;
$$;

revoke all on function public.jlt_ensure_collection(uuid) from public, anon;
grant execute on function public.jlt_ensure_collection(uuid) to authenticated;

create or replace function public.jlt_finalize_bootstrap(p_collection_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not public.jlt_owns_collection(p_collection_id) then raise exception 'Collection access denied'; end if;
  if not exists (
    select 1 from public.jlt_entities
    where collection_id = p_collection_id and entity_type = 'metadata' and entity_id = 'collection' and not deleted
  ) then raise exception 'Cannot finalize an empty collection'; end if;
  update public.jlt_collections
  set bootstrap_complete = true, updated_at = now()
  where id = p_collection_id;
end;
$$;

revoke all on function public.jlt_finalize_bootstrap(uuid) from public, anon;
grant execute on function public.jlt_finalize_bootstrap(uuid) to authenticated;

create or replace function public.jlt_apply_sync_batch(
  p_collection_id uuid,
  p_device_id uuid,
  p_mutations jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_mutation jsonb;
  v_event jsonb;
  v_kind text;
  v_mutation_id text;
  v_entity_type text;
  v_entity_id text;
  v_card_id text;
  v_base_revision bigint;
  v_current_revision bigint;
  v_new_revision bigint;
  v_sequence bigint;
  v_inserted integer;
  v_result jsonb;
  v_results jsonb := '[]'::jsonb;
  v_server public.jlt_entities%rowtype;
  v_existing_result jsonb;
begin
  if auth.uid() is null then raise exception 'Authentication required'; end if;
  if not public.jlt_owns_collection(p_collection_id) then raise exception 'Collection access denied'; end if;
  if p_device_id is null then raise exception 'Device id is required'; end if;
  if jsonb_typeof(p_mutations) <> 'array' or jsonb_array_length(p_mutations) > 250 then
    raise exception 'Mutations must be an array of at most 250 entries';
  end if;

  for v_mutation in select value from jsonb_array_elements(p_mutations)
  loop
    v_kind := v_mutation ->> 'kind';
    v_mutation_id := v_mutation ->> 'mutationId';
    if v_mutation_id is null or length(v_mutation_id) not between 1 and 512 then
      raise exception 'Every mutation requires a bounded mutationId';
    end if;

    select result into v_existing_result
    from public.jlt_mutation_receipts
    where collection_id = p_collection_id and mutation_id = v_mutation_id;
    if found then
      v_results := v_results || jsonb_build_array(
        case when v_existing_result ->> 'status' = 'applied'
          then v_existing_result || jsonb_build_object('status', 'duplicate', 'mutationId', v_mutation_id)
          else v_existing_result
        end
      );
      continue;
    end if;

    if v_kind = 'entity' then
      v_entity_type := v_mutation ->> 'entityType';
      v_entity_id := v_mutation ->> 'entityId';
      v_base_revision := coalesce((v_mutation ->> 'baseRevision')::bigint, 0);
      if v_entity_type not in ('metadata', 'settings', 'deck', 'note_type', 'note', 'card', 'activation', 'migration', 'media')
        or v_entity_id is null or length(v_entity_id) not between 1 and 512
        or jsonb_typeof(v_mutation -> 'payload') <> 'object'
        or v_base_revision < 0 then
        v_result := jsonb_build_object('mutationId', v_mutation_id, 'status', 'rejected', 'message', 'Invalid entity mutation');
      else
        select * into v_server from public.jlt_entities
        where collection_id = p_collection_id and entity_type = v_entity_type and entity_id = v_entity_id
        for update;
        v_current_revision := case when found then v_server.revision else 0 end;
        if v_current_revision <> v_base_revision then
          v_result := jsonb_build_object(
            'mutationId', v_mutation_id,
            'status', 'conflict',
            'message', 'Entity revision changed on another device',
            'serverEntity', case when v_current_revision = 0 then null else jsonb_build_object(
              'entity_type', v_server.entity_type,
              'entity_id', v_server.entity_id,
              'revision', v_server.revision,
              'payload', v_server.payload,
              'deleted', v_server.deleted,
              'updated_at', v_server.updated_at
            ) end
          );
        else
          v_new_revision := v_current_revision + 1;
          insert into public.jlt_entities(collection_id, entity_type, entity_id, revision, payload, deleted, updated_at)
          values (
            p_collection_id, v_entity_type, v_entity_id, v_new_revision,
            v_mutation -> 'payload', coalesce((v_mutation ->> 'deleted')::boolean, false), now()
          )
          on conflict (collection_id, entity_type, entity_id) do update
          set revision = excluded.revision, payload = excluded.payload, deleted = excluded.deleted, updated_at = excluded.updated_at;

          insert into public.jlt_changes(collection_id, change_type, entity_type, entity_id, revision, payload, deleted)
          values (
            p_collection_id, 'entity', v_entity_type, v_entity_id, v_new_revision,
            v_mutation -> 'payload', coalesce((v_mutation ->> 'deleted')::boolean, false)
          ) returning sequence into v_sequence;
          v_result := jsonb_build_object(
            'mutationId', v_mutation_id, 'status', 'applied', 'sequence', v_sequence, 'revision', v_new_revision
          );
        end if;
      end if;

    elsif v_kind = 'review_batch' then
      v_card_id := v_mutation ->> 'cardId';
      v_base_revision := coalesce((v_mutation ->> 'baseRevision')::bigint, 0);
      if v_card_id is null or jsonb_typeof(v_mutation -> 'events') <> 'array'
        or jsonb_array_length(v_mutation -> 'events') = 0
        or jsonb_array_length(v_mutation -> 'events') > 100
        or jsonb_typeof(v_mutation -> 'finalCard') <> 'object'
        or (v_mutation -> 'finalCard' ->> 'id') is distinct from v_card_id then
        v_result := jsonb_build_object('mutationId', v_mutation_id, 'status', 'rejected', 'message', 'Invalid review batch');
      elsif exists (
        select 1 from jsonb_array_elements(v_mutation -> 'events') event
        where event ->> 'source' = 'web_test' or event ->> 'cardId' <> v_card_id
          or event ->> 'eventId' is null
          or coalesce(event ->> 'gradedAt', event ->> 'reviewedAt') is null
      ) or exists (
        select 1 from jsonb_array_elements(v_mutation -> 'events') event
        group by event ->> 'eventId' having count(*) > 1
      ) then
        v_result := jsonb_build_object('mutationId', v_mutation_id, 'status', 'rejected', 'message', 'Test or mismatched review event was refused');
      elsif exists (
        select 1
        from jsonb_array_elements(v_mutation -> 'events') event
        join public.jlt_review_events prior
          on prior.collection_id = p_collection_id and prior.event_id = event ->> 'eventId'
      ) then
        v_result := jsonb_build_object('mutationId', v_mutation_id, 'status', 'rejected', 'message', 'Review event id was already used by another mutation');
      else
        select * into v_server from public.jlt_entities
        where collection_id = p_collection_id and entity_type = 'card' and entity_id = v_card_id and not deleted
        for update;
        if not found then
          v_result := jsonb_build_object('mutationId', v_mutation_id, 'status', 'conflict', 'message', 'Card does not exist in the canonical collection');
        elsif v_server.revision <> v_base_revision then
          v_result := jsonb_build_object(
            'mutationId', v_mutation_id,
            'status', 'conflict',
            'message', 'Card was reviewed or changed on another device',
            'serverEntity', jsonb_build_object(
              'entity_type', v_server.entity_type,
              'entity_id', v_server.entity_id,
              'revision', v_server.revision,
              'payload', v_server.payload,
              'deleted', v_server.deleted,
              'updated_at', v_server.updated_at
            )
          );
        else
          for v_event in select value from jsonb_array_elements(v_mutation -> 'events')
          loop
            insert into public.jlt_review_events(collection_id, event_id, card_id, reviewed_at, payload)
            values (
              p_collection_id,
              v_event ->> 'eventId',
              v_card_id,
              coalesce(v_event ->> 'gradedAt', v_event ->> 'reviewedAt')::timestamptz,
              v_event
            );
            insert into public.jlt_changes(collection_id, change_type, entity_id, payload)
            values (p_collection_id, 'review', v_event ->> 'eventId', v_event)
            returning sequence into v_sequence;
          end loop;

          v_new_revision := v_server.revision + 1;
          update public.jlt_entities
          set revision = v_new_revision, payload = v_mutation -> 'finalCard', deleted = false, updated_at = now()
          where collection_id = p_collection_id and entity_type = 'card' and entity_id = v_card_id;
          insert into public.jlt_changes(collection_id, change_type, entity_type, entity_id, revision, payload, deleted)
          values (p_collection_id, 'entity', 'card', v_card_id, v_new_revision, v_mutation -> 'finalCard', false)
          returning sequence into v_sequence;
          v_result := jsonb_build_object(
            'mutationId', v_mutation_id, 'status', 'applied', 'sequence', v_sequence, 'revision', v_new_revision
          );
        end if;
      end if;

    elsif v_kind = 'history' then
      if jsonb_typeof(v_mutation -> 'events') <> 'array' or jsonb_array_length(v_mutation -> 'events') > 500 then
        v_result := jsonb_build_object('mutationId', v_mutation_id, 'status', 'rejected', 'message', 'Invalid history batch');
      elsif exists (
        select 1 from jsonb_array_elements(v_mutation -> 'events') event
        where event ->> 'source' = 'web_test' or event ->> 'eventId' is null or event ->> 'cardId' is null
          or coalesce(event ->> 'gradedAt', event ->> 'reviewedAt') is null
      ) or exists (
        select 1 from jsonb_array_elements(v_mutation -> 'events') event
        group by event ->> 'eventId' having count(*) > 1
      ) then
        v_result := jsonb_build_object('mutationId', v_mutation_id, 'status', 'rejected', 'message', 'Test or invalid history event was refused');
      else
        v_sequence := null;
        for v_event in select value from jsonb_array_elements(v_mutation -> 'events')
        loop
          insert into public.jlt_review_events(collection_id, event_id, card_id, reviewed_at, payload)
          values (
            p_collection_id,
            v_event ->> 'eventId',
            v_event ->> 'cardId',
            coalesce(v_event ->> 'gradedAt', v_event ->> 'reviewedAt')::timestamptz,
            v_event
          ) on conflict (collection_id, event_id) do nothing;
          get diagnostics v_inserted = row_count;
          if v_inserted = 1 then
            insert into public.jlt_changes(collection_id, change_type, entity_id, payload)
            values (p_collection_id, 'review', v_event ->> 'eventId', v_event)
            returning sequence into v_sequence;
          end if;
        end loop;
        v_result := jsonb_strip_nulls(jsonb_build_object(
          'mutationId', v_mutation_id, 'status', 'applied', 'sequence', v_sequence
        ));
      end if;
    else
      v_result := jsonb_build_object('mutationId', v_mutation_id, 'status', 'rejected', 'message', 'Unknown mutation kind');
    end if;

    insert into public.jlt_mutation_receipts(collection_id, mutation_id, device_id, result)
    values (p_collection_id, v_mutation_id, p_device_id, v_result);
    v_results := v_results || jsonb_build_array(v_result);
  end loop;

  update public.jlt_collections set updated_at = now() where id = p_collection_id;
  return v_results;
end;
$$;

revoke all on function public.jlt_apply_sync_batch(uuid, uuid, jsonb) from public, anon;
grant execute on function public.jlt_apply_sync_batch(uuid, uuid, jsonb) to authenticated;

insert into storage.buckets(id, name, public, file_size_limit, allowed_mime_types)
values (
  'jlt-media',
  'jlt-media',
  false,
  26214400,
  array['audio/mpeg', 'audio/mp4', 'audio/aac', 'audio/ogg', 'audio/wav', 'audio/webm', 'audio/flac',
        'image/jpeg', 'image/png', 'image/gif', 'image/webp', 'image/svg+xml', 'application/octet-stream']
)
on conflict (id) do update
set public = false, file_size_limit = excluded.file_size_limit, allowed_mime_types = excluded.allowed_mime_types;

drop policy if exists jlt_media_owner_select on storage.objects;
create policy jlt_media_owner_select on storage.objects
  for select to authenticated
  using (bucket_id = 'jlt-media' and (storage.foldername(name))[1] = (select auth.uid())::text);

drop policy if exists jlt_media_owner_insert on storage.objects;
create policy jlt_media_owner_insert on storage.objects
  for insert to authenticated
  with check (bucket_id = 'jlt-media' and (storage.foldername(name))[1] = (select auth.uid())::text);

-- Media paths are content-addressed and immutable. Deletion is deliberately not
-- exposed to browser clients; use an audited service-role maintenance job for GC.
