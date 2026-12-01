-- Per-option availability and room-type inventory/capacity.
begin;

alter table public.listing_prices
  add column if not exists is_available boolean not null default true,
  add column if not exists available_units integer,
  add column if not exists max_guests integer;

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conrelid = 'public.listing_prices'::regclass
      and conname = 'listing_prices_available_units_positive'
  ) then
    alter table public.listing_prices
      add constraint listing_prices_available_units_positive
      check (available_units is null or available_units > 0);
  end if;
  if not exists (
    select 1 from pg_constraint
    where conrelid = 'public.listing_prices'::regclass
      and conname = 'listing_prices_max_guests_positive'
  ) then
    alter table public.listing_prices
      add constraint listing_prices_max_guests_positive
      check (max_guests is null or max_guests > 0);
  end if;
end
$$;

update public.listing_prices p
set available_units = coalesce(p.available_units, 1),
    max_guests = coalesce(p.max_guests, p.capacity, l.daily_limit, 1)
from public.listings l
where p.listing_id = l.id and p.kind = 'room';

delete from public.listing_prices p
using public.listings l
where p.listing_id = l.id and l.category = 'attraction' and p.kind in ('room','facility');

update public.listings
set accommodation_available = false,
    rooms_count = null,
    facilities = '{}'
where category = 'attraction'
  and (accommodation_available or rooms_count is not null or cardinality(facilities) > 0);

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
  if listing_category_value = 'attraction' and item.kind in ('room','facility') then
    raise exception 'Attractions cannot be booked as accommodation or facilities';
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

drop trigger if exists booking_items_check_price on public.booking_items;
create trigger booking_items_check_price
before insert or update of price_id, quantity on public.booking_items
for each row execute function public.check_listing_price_availability();

create or replace function public.get_price_availability(p_price uuid, p_start date, p_end date)
returns integer
language plpgsql stable security definer
set search_path = public
as $$
declare
  item public.listing_prices;
  day date;
  used integer;
  worst integer;
begin
  select p.* into item
  from public.listing_prices p
  join public.listings l on l.id = p.listing_id
  where p.id = p_price and l.status = 'approved' and l.deleted_at is null;
  if item.id is null or not item.is_available then return 0; end if;
  if item.kind <> 'room' or item.available_units is null then return null; end if;

  worst := item.available_units;
  for day in select generate_series(p_start, coalesce(p_end, p_start), interval '1 day')::date loop
    select coalesce(sum(bi.quantity), 0) into used
    from public.booking_items bi
    join public.bookings b on b.id = bi.booking_id
    where bi.price_id = p_price
      and b.status in ('pending','accepted','completed')
      and b.start_date <= day and coalesce(b.end_date, b.start_date) >= day;
    worst := least(worst, item.available_units - used);
  end loop;
  return greatest(worst, 0);
end
$$;

grant execute on function public.get_price_availability(uuid, date, date) to anon, authenticated;

-- Older deployments briefly blocked attractions at the trigger level.
do $$
declare
  definition text;
  updated_definition text;
begin
  select pg_get_functiondef('public.enforce_listing_rules()'::regprocedure) into definition;
  updated_definition := replace(
    definition,
    'if new.category = ''attraction'' then raise exception ''Attraction listings are no longer available''; end if;',
    ''
  );
  if updated_definition <> definition then execute updated_definition; end if;
end
$$;

create or replace view public.listing_cards with (security_invoker = true) as
select l.id, l.category, l.title, l.country, l.region, l.location_name, l.lat, l.lng,
       l.photos[1] as cover, l.rating_avg, l.rating_count, l.is_prioritized, l.event_date,
       (select min(p.price) from public.listing_prices p where p.listing_id = l.id and p.is_available) as from_price,
       l.accommodation_available, l.parent_listing_id, l.rooms_count
from public.listings l
where l.status = 'approved' and l.deleted_at is null
  and (l.parent_listing_id is null or exists (
    select 1 from public.listings venue
    where venue.id = l.parent_listing_id and venue.status = 'approved' and venue.deleted_at is null
  ));

create or replace function public.nearby_listings(
  p_lat float8, p_lng float8, p_radius_km float8,
  p_exclude public.listing_category, p_categories public.listing_category[], lim integer default 20
)
returns table(
  id uuid, category public.listing_category, title text, region text,
  lat float8, lng float8, cover text, rating_avg numeric, from_price numeric, distance_km float8
)
language sql stable set search_path = public as $$
  select * from (
    select l.id, l.category, l.title, l.region, l.lat, l.lng, l.photos[1], l.rating_avg,
      (select min(p.price) from public.listing_prices p where p.listing_id = l.id and p.is_available),
      6371 * 2 * asin(sqrt(
        power(sin(radians(l.lat - p_lat) / 2), 2)
        + cos(radians(p_lat)) * cos(radians(l.lat)) * power(sin(radians(l.lng - p_lng) / 2), 2)
      )) as distance
    from public.listings l
    where l.status = 'approved' and l.deleted_at is null and l.lat is not null
      and (p_exclude is null or l.category <> p_exclude)
      and (p_categories is null or l.category = any(p_categories))
  ) matches
  where distance <= p_radius_km
  order by distance
  limit lim
$$;

create or replace function public.top_rated_near(p_lat float8, p_lng float8, p_radius_km float8, lim integer default 10)
returns table(
  id uuid, category public.listing_category, title text, region text, country text,
  location_name text, lat float8, lng float8, cover text, rating_avg numeric,
  rating_count integer, from_price numeric, distance_km float8
)
language sql stable set search_path = public as $$
  select * from (
    select l.id, l.category, l.title, l.region, l.country, l.location_name,
      l.lat, l.lng, l.photos[1], l.rating_avg, l.rating_count,
      (select min(p.price) from public.listing_prices p where p.listing_id = l.id and p.is_available),
      6371 * 2 * asin(sqrt(
        power(sin(radians(l.lat - p_lat) / 2), 2)
        + cos(radians(p_lat)) * cos(radians(l.lat)) * power(sin(radians(l.lng - p_lng) / 2), 2)
      )) as distance
    from public.listings l
    where l.status = 'approved' and l.deleted_at is null and l.lat is not null
  ) matches
  where distance <= p_radius_km
  order by rating_avg desc, rating_count desc, distance
  limit lim
$$;

grant execute on function public.nearby_listings(float8, float8, float8, public.listing_category, public.listing_category[], integer),
  public.top_rated_near(float8, float8, float8, integer) to anon, authenticated;

notify pgrst, 'reload schema';
commit;
