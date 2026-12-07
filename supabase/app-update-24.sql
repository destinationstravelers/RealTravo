-- Email hosts and the relevant admins when new verification/listing work arrives,
-- and email each listing owner when a new booking is created.
begin;

create or replace function public.queue_admin_submission_notice(
  p_page text,
  p_title text,
  p_body text,
  p_data jsonb
)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  insert into public.notifications(user_id, title, body, channel, data)
  select p.id, p_title, p_body, array['in_app', 'email'], p_data
  from public.profiles p
  where p.role = 'admin'
    and (
      p.is_super_admin
      or exists (
        select 1
        from public.admin_page_permissions a
        where a.user_id = p.id
          and a.page_key = p_page
          and (a.can_view or a.can_manage)
      )
    );
end;
$$;

revoke all on function public.queue_admin_submission_notice(text, text, text, jsonb)
  from public, anon, authenticated;
grant execute on function public.queue_admin_submission_notice(text, text, text, jsonb)
  to service_role;

create or replace function public.notify_host_identity_submitted()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if new.status <> 'pending' then return new; end if;
  if tg_op = 'UPDATE' and old.status = 'pending' then return new; end if;

  insert into public.notifications(user_id, title, body, channel, data)
  values (
    new.user_id,
    'Identity verification received',
    'We received your host identity verification. We will email you when it has been reviewed.',
    array['in_app', 'email'],
    jsonb_build_object('type', 'host_identity_submitted', 'verification_id', new.id)
  );
  perform public.queue_admin_submission_notice(
    'host_ids',
    'Host identity verification submitted',
    format('%s submitted identity documents for review.', coalesce(nullif(btrim(new.legal_name), ''), 'A host')),
    jsonb_build_object('type', 'host_identity_submission_review', 'verification_id', new.id)
  );
  return new;
end;
$$;

drop trigger if exists host_verifications_notify_submission on public.host_verifications;
create trigger host_verifications_notify_submission
after insert or update of status on public.host_verifications
for each row execute function public.notify_host_identity_submitted();

create or replace function public.notify_provider_submitted()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if new.verification <> 'pending' then return new; end if;
  if tg_op = 'UPDATE' and old.verification = 'pending' then return new; end if;

  insert into public.notifications(user_id, title, body, channel, data)
  values (
    new.user_id,
    'Host registration received',
    format('Your %s registration for %s was received and is awaiting review.', new.category, new.business_name),
    array['in_app', 'email'],
    jsonb_build_object('type', 'provider_submitted', 'provider_id', new.id)
  );
  perform public.queue_admin_submission_notice(
    'providers',
    'Host registration needs review',
    format('A %s registration for %s was submitted.', new.category, new.business_name),
    jsonb_build_object('type', 'provider_submission_review', 'provider_id', new.id)
  );
  return new;
end;
$$;

drop trigger if exists providers_notify_submission on public.providers;
create trigger providers_notify_submission
after insert or update of verification on public.providers
for each row execute function public.notify_provider_submitted();

create or replace function public.notify_listing_submitted()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if new.status <> 'pending' then return new; end if;
  if tg_op = 'UPDATE' and old.status = 'pending' then return new; end if;

  insert into public.notifications(user_id, title, body, channel, data)
  values (
    new.owner_id,
    'Listing submitted',
    format('%s was submitted for review. We will email you when a decision is made.', new.title),
    array['in_app', 'email'],
    jsonb_build_object('type', 'listing_submitted', 'listing_id', new.id)
  );
  perform public.queue_admin_submission_notice(
    'listings',
    'Listing needs review',
    format('%s was submitted for review.', new.title),
    jsonb_build_object('type', 'listing_submission_review', 'listing_id', new.id)
  );
  return new;
end;
$$;

drop trigger if exists listings_notify_submission on public.listings;
create trigger listings_notify_submission
after insert or update of status on public.listings
for each row execute function public.notify_listing_submitted();

create or replace function public.notify_host_new_booking()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  listing_title text;
  listing_owner uuid;
begin
  if new.status <> 'pending' then return new; end if;

  select title, owner_id into listing_title, listing_owner
  from public.listings
  where id = new.listing_id;
  if listing_owner is null then return new; end if;

  insert into public.notifications(user_id, title, body, urgent, channel, data)
  values (
    listing_owner,
    'New host booking',
    format('A new booking request for %s on %s was received.',
      coalesce(listing_title, 'your listing'),
      coalesce(to_char(new.start_date, 'Mon DD, YYYY'), 'the selected date')),
    new.urgent,
    array['in_app', 'email'],
    jsonb_build_object('type', 'host_booking_submitted', 'booking_id', new.id)
  );
  return new;
end;
$$;

drop trigger if exists bookings_notify_host_new on public.bookings;
create trigger bookings_notify_host_new
after insert on public.bookings
for each row execute function public.notify_host_new_booking();

notify pgrst, 'reload schema';
commit;
