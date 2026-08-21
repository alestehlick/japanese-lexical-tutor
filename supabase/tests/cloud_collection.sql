begin;

create extension if not exists pgtap with schema extensions;
select plan(25);

select has_table('public', 'jlt_collections', 'collections table exists');
select has_table('public', 'jlt_entities', 'entities table exists');
select has_table('public', 'jlt_review_events', 'review history table exists');
select has_table('public', 'jlt_changes', 'incremental change table exists');
select has_table('public', 'jlt_mutation_receipts', 'idempotency table exists');
select has_function('public', 'jlt_ensure_collection', array['uuid'], 'ensure RPC exists');
select has_function('public', 'jlt_finalize_bootstrap', array['uuid'], 'finalize RPC exists');
select has_function('public', 'jlt_apply_sync_batch', array['uuid', 'uuid', 'jsonb'], 'sync RPC exists');
select has_trigger('public', 'jlt_review_events', 'jlt_review_events_immutable', 'review immutability trigger exists');
select is((select public from storage.buckets where id = 'jlt-media'), false, 'media bucket is private');
select ok(not has_table_privilege('authenticated', 'public.jlt_entities', 'INSERT'), 'authenticated cannot insert entities directly');
select ok(not has_table_privilege('authenticated', 'public.jlt_review_events', 'UPDATE'), 'authenticated cannot update reviews directly');

insert into auth.users (
  instance_id, id, aud, role, email, encrypted_password, email_confirmed_at,
  raw_app_meta_data, raw_user_meta_data, created_at, updated_at
) values
  ('00000000-0000-0000-0000-000000000000', '10000000-0000-4000-8000-000000000001', 'authenticated', 'authenticated', 'a@example.invalid', '', now(), '{}', '{}', now(), now()),
  ('00000000-0000-0000-0000-000000000000', '20000000-0000-4000-8000-000000000002', 'authenticated', 'authenticated', 'b@example.invalid', '', now(), '{}', '{}', now(), now());

select set_config('request.jwt.claim.sub', '10000000-0000-4000-8000-000000000001', true);
select set_config('request.jwt.claim.role', 'authenticated', true);

select is(
  public.jlt_ensure_collection('30000000-0000-4000-8000-000000000003')->>'id',
  '30000000-0000-4000-8000-000000000003',
  'owner creates canonical collection'
);

select is(
  public.jlt_apply_sync_batch(
    '30000000-0000-4000-8000-000000000003',
    '40000000-0000-4000-8000-000000000004',
    '[{"kind":"entity","mutationId":"metadata-1","entityType":"metadata","entityId":"collection","baseRevision":0,"payload":{"id":"collection"},"deleted":false}]'
  )->0->>'status',
  'applied',
  'initial metadata mutation applies'
);

select is(
  public.jlt_apply_sync_batch(
    '30000000-0000-4000-8000-000000000003',
    '40000000-0000-4000-8000-000000000004',
    '[{"kind":"entity","mutationId":"metadata-1","entityType":"metadata","entityId":"collection","baseRevision":0,"payload":{"id":"collection"},"deleted":false}]'
  )->0->>'status',
  'duplicate',
  'repeated mutation is idempotent'
);

select is(
  public.jlt_apply_sync_batch(
    '30000000-0000-4000-8000-000000000003',
    '40000000-0000-4000-8000-000000000004',
    '[{"kind":"entity","mutationId":"card-1","entityType":"card","entityId":"card-1","baseRevision":0,"payload":{"id":"card-1","dueAt":"2026-08-20T00:00:00Z"},"deleted":false}]'
  )->0->>'status',
  'applied',
  'card entity applies'
);

select is(
  public.jlt_apply_sync_batch(
    '30000000-0000-4000-8000-000000000003',
    '40000000-0000-4000-8000-000000000004',
    '[{"kind":"review_batch","mutationId":"review-1","cardId":"card-1","baseRevision":1,"events":[{"eventId":"event-1","cardId":"card-1","source":"web_live","gradedAt":"2026-08-19T12:00:00Z"}],"finalCard":{"id":"card-1","dueAt":"2026-08-25T00:00:00Z"}}]'
  )->0->>'status',
  'applied',
  'review and card update apply atomically'
);

select is((select count(*) from public.jlt_review_events where event_id = 'event-1'), 1::bigint, 'review was appended once');
select is((select revision from public.jlt_entities where entity_type = 'card' and entity_id = 'card-1'), 2::bigint, 'card revision advanced with review');

select is(
  public.jlt_apply_sync_batch(
    '30000000-0000-4000-8000-000000000003',
    '40000000-0000-4000-8000-000000000004',
    '[{"kind":"review_batch","mutationId":"review-stale","cardId":"card-1","baseRevision":1,"events":[{"eventId":"event-2","cardId":"card-1","source":"web_live","gradedAt":"2026-08-19T12:01:00Z"}],"finalCard":{"id":"card-1"}}]'
  )->0->>'status',
  'conflict',
  'stale card revision conflicts'
);

select is((select count(*) from public.jlt_review_events), 1::bigint, 'conflicted review did not append');
select throws_ok(
  $$update public.jlt_review_events set payload = '{}' where event_id = 'event-1'$$,
  'P0001',
  'Review history is immutable',
  'ordinary review mutation is rejected'
);

select set_config('request.jwt.claim.sub', '20000000-0000-4000-8000-000000000002', true);
set local role authenticated;
select is((select count(*) from public.jlt_entities), 0::bigint, 'other user cannot read entities');
select is((select count(*) from public.jlt_review_events), 0::bigint, 'other user cannot read history');
select is((select count(*) from public.jlt_changes), 0::bigint, 'other user cannot read changes');

select * from finish();
rollback;
