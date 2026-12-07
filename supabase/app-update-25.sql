begin;

-- Keep archived Airbnb records for booking history, but prevent creating new ones.
create or replace function public.reject_new_airbnb_category() returns trigger
language plpgsql set search_path = public as $$
begin
  if new.category::text = 'airbnb' then
    if tg_op = 'INSERT' or old.category::text is distinct from 'airbnb' then
      raise exception 'Airbnb listings and providers are no longer supported';
    end if;
  end if;
  return new;
end $$;

drop trigger if exists providers_reject_airbnb on public.providers;
create trigger providers_reject_airbnb before insert or update of category on public.providers
for each row execute function public.reject_new_airbnb_category();

drop trigger if exists listings_reject_airbnb on public.listings;
create trigger listings_reject_airbnb before insert or update of category on public.listings
for each row execute function public.reject_new_airbnb_category();

drop policy if exists providers_read on public.providers;
create policy providers_read on public.providers for select using (
  user_id = auth.uid() or is_admin() or (verification = 'approved' and category::text <> 'airbnb')
);

-- Do not expose archived Airbnb listings, or accommodation listings without activities.
create or replace function public.user_has_booking_for_listing(p_listing uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from public.bookings b
    where b.listing_id = p_listing and b.user_id = auth.uid()
  );
$$;
revoke all on function public.user_has_booking_for_listing(uuid) from public;
grant execute on function public.user_has_booking_for_listing(uuid) to anon, authenticated;

create or replace function public.listing_has_available_activity(p_listing uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from public.listing_prices p
    where p.listing_id = p_listing and p.kind = 'activity' and p.is_available
  );
$$;
revoke all on function public.listing_has_available_activity(uuid) from public;
grant execute on function public.listing_has_available_activity(uuid) to anon, authenticated;

drop policy if exists listings_read on public.listings;
create policy listings_read on public.listings for select using (
  (category::text <> 'airbnb' and status = 'approved' and deleted_at is null
    and (category::text not in ('hotel','resort','campsite') or public.listing_has_available_activity(id)))
  or owner_id = auth.uid()
  or is_admin()
  or public.user_has_booking_for_listing(id)
);

drop policy if exists prices_read on public.listing_prices;
create policy prices_read on public.listing_prices for select using (
  exists (
    select 1 from public.listings l
    where l.id = listing_id and (
      (l.category::text <> 'airbnb' and l.status = 'approved' and l.deleted_at is null
        and (l.category::text not in ('hotel','resort','campsite') or public.listing_has_available_activity(l.id)))
      or l.owner_id = auth.uid()
      or is_admin()
      or public.user_has_booking_for_listing(l.id)
    )
  )
);

create or replace function public.require_venue_activity() returns trigger
language plpgsql set search_path = public as $$
begin
  if new.status = 'approved' and new.category in ('hotel','resort','campsite')
    and not exists (
      select 1 from public.listing_prices p
      where p.listing_id = new.id and p.kind = 'activity' and p.is_available
    ) then
    raise exception 'Add at least one available activity before publishing this listing';
  end if;
  return new;
end $$;
drop trigger if exists listings_require_venue_activity on public.listings;
create trigger listings_require_venue_activity before insert or update of status, category on public.listings
for each row execute function public.require_venue_activity();

create or replace function public.preserve_venue_activity() returns trigger
language plpgsql set search_path = public as $$
begin
  if old.kind = 'activity' and old.is_available then
    perform pg_advisory_xact_lock(hashtext(old.listing_id::text));
  end if;
  if old.kind = 'activity' and old.is_available
    and (tg_op = 'DELETE' or not new.is_available or new.kind <> 'activity' or new.listing_id <> old.listing_id)
    and exists (
      select 1 from public.listings l
      where l.id = old.listing_id and l.status = 'approved'
        and l.category in ('hotel','resort','campsite')
    )
    and not exists (
      select 1 from public.listing_prices p
      where p.listing_id = old.listing_id and p.kind = 'activity' and p.is_available
        and p.id <> old.id
    ) then
    raise exception 'A published hotel, resort or campsite must keep at least one available activity';
  end if;
  if tg_op = 'DELETE' then return old; end if;
  return new;
end $$;
drop trigger if exists listing_prices_preserve_venue_activity on public.listing_prices;
create trigger listing_prices_preserve_venue_activity
before delete or update of is_available, kind, listing_id on public.listing_prices
for each row execute function public.preserve_venue_activity();

create or replace view public.listing_cards with (security_invoker = true) as
select l.id, l.category, l.title, l.country, l.region, l.location_name, l.lat, l.lng,
       l.photos[1] as cover, l.rating_avg, l.rating_count, l.is_prioritized, l.event_date,
       (select min(p.price) from public.listing_prices p where p.listing_id = l.id and p.is_available) as from_price,
       l.accommodation_available, l.parent_listing_id, l.rooms_count, l.facilities,
       coalesce((
         select array_agg(p.label order by p.label) from public.listing_prices p
         where p.listing_id = l.id and p.kind = 'activity' and p.is_available
       ), '{}'::text[]) as activity_names
from public.listings l
where l.status = 'approved' and l.deleted_at is null and l.category::text <> 'airbnb'
  and (l.category::text not in ('hotel','resort','campsite') or exists (
    select 1 from public.listing_prices p
    where p.listing_id = l.id and p.kind = 'activity' and p.is_available
  ))
  and (l.parent_listing_id is null or exists (
    select 1 from public.listings venue
    where venue.id = l.parent_listing_id and venue.status = 'approved'
      and venue.deleted_at is null and venue.category::text <> 'airbnb'
      and (venue.category::text not in ('hotel','resort','campsite') or exists (
        select 1 from public.listing_prices p
        where p.listing_id = venue.id and p.kind = 'activity' and p.is_available
      ))
  ));

-- Retain historical trip records while removing the retired products from client access.
drop policy if exists custom_trips_admin_page_read on public.custom_trip_requests;
drop policy if exists custom_trips_admin_page_update on public.custom_trip_requests;
drop policy if exists custom_trips_admin_read on public.custom_trip_requests;
drop policy if exists custom_trips_admin_update on public.custom_trip_requests;
drop policy if exists custom_trips_user_read on public.custom_trip_requests;
drop policy if exists custom_trips_user_insert on public.custom_trip_requests;
drop policy if exists custom_trips_user_update on public.custom_trip_requests;
drop policy if exists custom_trips_user_delete on public.custom_trip_requests;
drop policy if exists transfers_own on public.airport_transfers;
drop policy if exists airport_transfers_own on public.airport_transfers;
alter table public.custom_trip_requests enable row level security;
alter table public.airport_transfers enable row level security;
do $$
declare existing_policy record;
begin
  for existing_policy in
    select schemaname, tablename, policyname
    from pg_policies
    where schemaname = 'public' and tablename in ('custom_trip_requests','airport_transfers')
  loop
    execute format('drop policy %I on %I.%I',
      existing_policy.policyname, existing_policy.schemaname, existing_policy.tablename);
  end loop;
end $$;

create or replace function public.reject_custom_trip_packages() returns trigger
language plpgsql set search_path = public as $$
begin
  if new.is_custom then
    if tg_op = 'INSERT' or old.is_custom is distinct from true then
      raise exception 'Custom trip packages are no longer supported';
    end if;
  end if;
  return new;
end $$;
drop trigger if exists trip_packages_reject_custom on public.trip_packages;
create trigger trip_packages_reject_custom before insert or update of is_custom on public.trip_packages
for each row execute function public.reject_custom_trip_packages();

alter table public.bookings add column if not exists cancel_requested boolean not null default false;
alter table public.bookings add column if not exists cancel_reason text;

create or replace function public.host_request_cancel(p_booking uuid, p_reason text) returns void
language plpgsql security definer set search_path = public as $$
declare b public.bookings; host_user uuid; listing_title text;
begin
  select * into b from public.bookings where id = p_booking for update;
  if b.id is null then raise exception 'Booking not found'; end if;
  select owner_id, title into host_user, listing_title from public.listings where id = b.listing_id;
  if host_user is distinct from auth.uid() then raise exception 'Not allowed'; end if;
  if b.status not in ('pending','accepted') or b.payment_status <> 'paid' then
    raise exception 'Only paid, pending or accepted bookings can be cancelled by the host';
  end if;
  if b.cancel_requested then raise exception 'A cancellation request is already awaiting the guest'; end if;
  update public.bookings set cancel_requested = true,
    cancel_reason = coalesce(nullif(btrim(p_reason), ''), 'The host requested cancellation')
    where id = b.id;
  insert into public.notifications(user_id,title,body,urgent,channel,data)
  values (b.user_id,'Host requested cancellation',
    format('Your host asked to cancel %s. Approve to receive a refund, or keep the booking.',
      coalesce(listing_title, 'your booking')),
    b.urgent,'{in_app,email}',jsonb_build_object('type','host_cancel_requested','booking_id',b.id));
end $$;

create or replace function public.respond_cancel_request(p_booking uuid, p_accept boolean) returns void
language plpgsql security definer set search_path = public as $$
declare b public.bookings; host_user uuid;
begin
  if p_accept is null then raise exception 'Choose whether to approve the cancellation'; end if;
  select * into b from public.bookings
  where id = p_booking and user_id = auth.uid() for update;
  if b.id is null then raise exception 'Booking not found'; end if;
  if not b.cancel_requested then raise exception 'There is no cancellation request to respond to'; end if;
  if b.status not in ('pending','accepted') then raise exception 'This booking can no longer be changed'; end if;
  select owner_id into host_user from public.listings where id = b.listing_id;
  if p_accept then
    update public.bookings set status = 'cancelled',
      payment_status = case when payment_status = 'paid' then 'refunded' else payment_status end,
      cancel_requested = false
      where id = b.id;
    if b.payment_status = 'paid' then
      update public.profiles set balance = balance + b.total where id = b.user_id;
    end if;
    insert into public.notifications(user_id,title,body,channel,data)
    values (host_user,'Cancellation approved',
      'The guest approved the cancellation and the booking total was refunded to their balance.',
      '{in_app,email}',jsonb_build_object('type','host_cancel_approved','booking_id',b.id));
  else
    update public.bookings set cancel_requested = false, cancel_reason = null where id = b.id;
    insert into public.notifications(user_id,title,body,channel,data)
    values (host_user,'Cancellation declined','The guest chose to keep the booking.',
      '{in_app,email}',jsonb_build_object('type','host_cancel_declined','booking_id',b.id));
  end if;
end $$;

revoke all on function public.host_request_cancel(uuid,text), public.respond_cancel_request(uuid,boolean)
  from public, anon;
grant execute on function public.host_request_cancel(uuid,text), public.respond_cancel_request(uuid,boolean)
  to authenticated;

notify pgrst, 'reload schema';
commit;
