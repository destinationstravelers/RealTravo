-- Keep attractions independently bookable with ticket and facility options, but never rooms.
begin;

alter table public.bookings
  add column if not exists local_adults integer not null default 0 check (local_adults >= 0),
  add column if not exists local_children integer not null default 0 check (local_children >= 0),
  add column if not exists foreign_adults integer not null default 0 check (foreign_adults >= 0),
  add column if not exists foreign_children integer not null default 0 check (foreign_children >= 0);

alter table public.listing_prices drop constraint if exists listing_prices_audience_check;
alter table public.listing_prices
  add constraint listing_prices_audience_check
  check (audience in ('adult','child','foreigner','resident','local_adult','local_child','foreign_adult','foreign_child','group','vip','vvip','regular'));

delete from public.listing_prices p
using public.listings l
where p.listing_id = l.id and l.category = 'attraction' and p.kind = 'room';

update public.listings
set accommodation_available = false,
    rooms_count = null
where category = 'attraction'
  and (accommodation_available or rooms_count is not null);

create or replace function public.check_listing_price_availability()
returns trigger
language plpgsql security definer
set search_path = public
as $$
declare
  item public.listing_prices;
  listing_category_value public.listing_category;
  booking public.bookings;
  used integer;
  day date;
begin
  if new.price_id is null then return new; end if;
  select * into item from public.listing_prices where id = new.price_id for update;
  if item.id is null then raise exception 'Booking option no longer exists'; end if;
  if not item.is_available then raise exception 'This option is no longer available'; end if;
  select category into listing_category_value from public.listings where id = item.listing_id;
  if listing_category_value = 'attraction' and item.kind = 'room' then
    raise exception 'Attractions cannot offer accommodation';
  end if;
  if item.kind <> 'room' then return new; end if;

  select * into booking from public.bookings where id = new.booking_id;
  if booking.id is null then raise exception 'Booking not found'; end if;
  if item.max_guests is not null and new.quantity * item.max_guests < booking.guests then
    raise exception 'Select enough rooms for your group';
  end if;
  if item.available_units is null or booking.start_date is null then return new; end if;

  for day in select generate_series(booking.start_date, coalesce(booking.end_date, booking.start_date), interval '1 day')::date loop
    select coalesce(sum(bi.quantity), 0) into used
    from public.booking_items bi
    join public.bookings b on b.id = bi.booking_id
    where bi.price_id = new.price_id
      and b.id <> new.booking_id
      and b.status in ('pending','accepted','completed')
      and b.start_date <= day and coalesce(b.end_date, b.start_date) >= day;
    if used + new.quantity > item.available_units then
      raise exception 'Only % rooms of this type remain on %', greatest(item.available_units - used, 0), day;
    end if;
  end loop;
  return new;
end
$$;

notify pgrst, 'reload schema';
commit;
