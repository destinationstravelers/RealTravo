-- Notify the guest and host when a booking is paid or its status changes.
begin;

create or replace function public.notify_pending_booking()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  listing_title text;
begin
  if new.parent_booking_id is not null then return new; end if;
  if new.package_id is not null and exists (
    select 1 from public.bookings
    where package_id = new.package_id and id <> new.id
  ) then return new; end if;

  select title into listing_title from public.listings where id = new.listing_id;
  insert into public.notifications(user_id, title, body, channel, data)
  values (
    new.user_id,
    'Booking saved — payment needed',
    format('Your booking for %s on %s is pending. Open RealTravo → My Trips → Pending, then choose Pay now to complete it.',
      coalesce(listing_title, 'your selected place'),
      coalesce(to_char(new.start_date, 'Mon DD, YYYY'), 'your selected date')),
    array['in_app', 'email'],
    jsonb_build_object('type', 'booking_pending_payment', 'booking_id', new.id, 'package_id', new.package_id, 'email', new.contact_email)
  );
  return new;
end;
$$;

update public.notifications
set body = replace(body, 'My bookings → Pending', 'My Trips → Pending')
where data->>'type' = 'booking_pending_payment'
  and body like '%My bookings → Pending%';

create or replace function public.notify_booking_changes()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  listing_title text;
  listing_owner uuid;
begin
  select title, owner_id into listing_title, listing_owner
  from public.listings
  where id = new.listing_id;

  if listing_owner is null then
    return new;
  end if;

  if old.payment_status is distinct from new.payment_status and new.payment_status = 'paid' then
    insert into public.notifications(user_id, title, body, urgent, channel, data)
    values (
      listing_owner,
      'New paid booking',
      format('%s has a new paid booking. Please respond by %s.',
        coalesce(listing_title, 'Your listing'),
        coalesce(to_char(new.respond_by, 'Mon DD, YYYY HH12:MI AM'), 'the response deadline')),
      new.urgent,
      array['in_app', 'email'],
      jsonb_build_object('type', 'new_paid_booking', 'booking_id', new.id)
    );

    if new.parent_booking_id is null
      and (new.package_id is null or new.id = (
        select b.id from public.bookings b
        where b.package_id = new.package_id
        order by b.created_at, b.id
        limit 1
      )) then
      insert into public.notifications(user_id, title, body, urgent, channel, data)
      values (
        new.user_id,
        'Payment received',
        format('Payment for %s was received. Open My Trips to view your booking.',
          coalesce(listing_title, 'your booking')),
        new.urgent,
        array['in_app', 'email'],
        jsonb_build_object('type', 'booking_payment_received', 'booking_id', new.id, 'email', new.contact_email)
      );
    end if;
  end if;

  if old.status is distinct from new.status then
    if new.status = 'accepted' then
      insert into public.notifications(user_id, title, body, urgent, channel, data)
      values (
        new.user_id, 'Booking confirmed',
        format('Your host confirmed %s.', coalesce(listing_title, 'your booking')),
        new.urgent, array['in_app', 'email'],
        jsonb_build_object('type', 'booking_confirmed', 'booking_id', new.id, 'email', new.contact_email)
      );
    elsif new.status = 'declined' then
      insert into public.notifications(user_id, title, body, urgent, channel, data)
      values (
        new.user_id, 'Booking declined',
        concat(
          coalesce(nullif(new.decline_reason, ''), 'Your host could not accept this booking.'),
          case when new.payment_status = 'refunded'
            then ' The booking amount was returned to your RealTravo balance.'
            else '' end
        ),
        new.urgent, array['in_app', 'email'],
        jsonb_build_object('type', 'booking_declined', 'booking_id', new.id, 'email', new.contact_email)
      );
    elsif new.status = 'cancelled' and new.no_show_resolution is distinct from 'pending' then
      insert into public.notifications(user_id, title, body, urgent, channel, data)
      values (
        new.user_id, 'Booking cancelled',
        concat(
          format('%s was cancelled.', coalesce(listing_title, 'Your booking')),
          case when new.payment_status = 'refunded'
            then ' The booking amount was returned to your RealTravo balance.'
            else '' end
        ),
        new.urgent, array['in_app', 'email'],
        jsonb_build_object('type', 'booking_cancelled', 'booking_id', new.id, 'email', new.contact_email)
      );
      insert into public.notifications(user_id, title, body, urgent, channel, data)
      values (
        listing_owner, 'Booking cancelled',
        format('A booking for %s was cancelled.', coalesce(listing_title, 'your listing')),
        new.urgent, array['in_app', 'email'],
        jsonb_build_object('type', 'booking_cancelled', 'booking_id', new.id)
      );
    end if;
  end if;

  return new;
end;
$$;

drop trigger if exists bookings_notify_changes on public.bookings;
create trigger bookings_notify_changes
after update of status, payment_status on public.bookings
for each row
when (old.status is distinct from new.status or old.payment_status is distinct from new.payment_status)
execute function public.notify_booking_changes();

-- Status notifications are generated by the trigger so RPCs and admin updates behave alike.
create or replace function public.respond_booking(p_booking uuid, p_accept boolean, p_reason text default null)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  b public.bookings;
  listing_owner uuid;
begin
  select * into b from public.bookings where id = p_booking for update;
  if b.id is null then raise exception 'Booking not found'; end if;
  select owner_id into listing_owner from public.listings where id = b.listing_id;
  if listing_owner is distinct from auth.uid() and not public.is_admin() then
    raise exception 'Not allowed';
  end if;
  if b.status <> 'pending' then raise exception 'Booking already handled'; end if;

  if p_accept then
    update public.bookings set status = 'accepted' where id = p_booking;
  else
    update public.bookings
    set status = 'declined',
        decline_reason = p_reason,
        payment_status = case when payment_status = 'paid' then 'refunded' else payment_status end
    where id = p_booking;
    if b.payment_status = 'paid' then
      update public.profiles set balance = balance + b.total where id = b.user_id;
    end if;
  end if;
end;
$$;

create or replace function public.expire_pending_bookings()
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  b public.bookings;
  expired_count integer := 0;
begin
  for b in
    select * from public.bookings
    where status = 'pending' and respond_by < now()
    for update skip locked
  loop
    update public.bookings
    set status = 'declined',
        decline_reason = 'Host did not respond in time',
        payment_status = case when payment_status = 'paid' then 'refunded' else payment_status end
    where id = b.id;
    if b.payment_status = 'paid' then
      update public.profiles set balance = balance + b.total where id = b.user_id;
    end if;
    expired_count := expired_count + 1;
  end loop;
  return expired_count;
end;
$$;

create or replace function public.notify_listing_review()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if old.status is not distinct from new.status or new.status not in ('approved', 'rejected') then
    return new;
  end if;

  insert into public.notifications(user_id, title, body, channel, data)
  values (
    new.owner_id,
    case when new.status = 'approved' then 'Listing approved' else 'Listing needs changes' end,
    case when new.status = 'approved'
      then format('%s is approved and can now be booked.', new.title)
      else format('%s was not approved. %s', new.title, coalesce(nullif(new.admin_note, ''), 'Please review the admin note and update your listing.'))
    end,
    array['in_app', 'email'],
    jsonb_build_object('type', case when new.status = 'approved' then 'listing_approved' else 'listing_rejected' end, 'listing_id', new.id)
  );
  return new;
end;
$$;

drop trigger if exists listings_notify_review on public.listings;
create trigger listings_notify_review
after update of status on public.listings
for each row execute function public.notify_listing_review();

create or replace function public.notify_provider_review()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if old.verification is not distinct from new.verification or new.verification not in ('approved', 'rejected') then
    return new;
  end if;

  insert into public.notifications(user_id, title, body, channel, data)
  values (
    new.user_id,
    case when new.verification = 'approved' then 'Host registration approved' else 'Host registration needs changes' end,
    case when new.verification = 'approved'
      then format('Your %s host registration for %s is approved.', new.category, new.business_name)
      else format('Your %s host registration for %s was not approved. %s',
        new.category, new.business_name, coalesce(nullif(new.admin_note, ''), 'Please review your registration and resubmit.'))
    end,
    array['in_app', 'email'],
    jsonb_build_object('type', case when new.verification = 'approved' then 'provider_approved' else 'provider_rejected' end, 'provider_id', new.id)
  );
  return new;
end;
$$;

drop trigger if exists providers_notify_review on public.providers;
create trigger providers_notify_review
after update of verification on public.providers
for each row execute function public.notify_provider_review();

create or replace function public.notify_host_identity_review()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if old.status is not distinct from new.status or new.status not in ('approved', 'rejected') then
    return new;
  end if;

  insert into public.notifications(user_id, title, body, channel, data)
  values (
    new.user_id,
    case when new.status = 'approved' then 'Host identity approved' else 'Host identity needs changes' end,
    case when new.status = 'approved'
      then 'Your identity verification is approved.'
      else format('Your identity verification was not approved. %s',
        coalesce(nullif(new.rejection_reason, ''), 'Please review the reason and resubmit your documents.'))
    end,
    array['in_app', 'email'],
    jsonb_build_object('type', case when new.status = 'approved' then 'host_identity_approved' else 'host_identity_rejected' end)
  );
  return new;
end;
$$;

do $$
begin
  if to_regclass('public.host_verifications') is not null then
    execute 'drop trigger if exists host_verifications_notify_review on public.host_verifications';
    execute 'create trigger host_verifications_notify_review
      after update of status on public.host_verifications
      for each row execute function public.notify_host_identity_review()';
  end if;
end;
$$;

notify pgrst, 'reload schema';
commit;
