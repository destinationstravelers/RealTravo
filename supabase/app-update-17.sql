-- Link event and Airbnb listings to their parent venue and record Airbnb room count.
alter table public.listings
  add column if not exists parent_listing_id uuid references public.listings(id) on delete set null,
  add column if not exists rooms_count integer;

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conrelid = 'public.listings'::regclass and conname = 'listings_rooms_count_positive'
  ) then
    alter table public.listings
      add constraint listings_rooms_count_positive check (rooms_count is null or rooms_count > 0);
  end if;
end
$$;

create index if not exists listings_parent_listing_idx
  on public.listings(parent_listing_id) where parent_listing_id is not null;

create or replace function public.enforce_listing_rules()
returns trigger
language plpgsql security definer
set search_path = public
as $$
declare
  p public.providers;
  o public.profiles;
  venue public.listings;
  parent_changed boolean;
begin
  select * into p from public.providers where id = new.provider_id;
  select * into o from public.profiles where id = new.owner_id;
  if p.id is null or p.user_id <> new.owner_id then raise exception 'Provider mismatch'; end if;

  parent_changed := tg_op = 'INSERT' or new.parent_listing_id is distinct from old.parent_listing_id;

  if not public.admin_can_manage('listings') then
    if p.verification <> 'approved' then raise exception 'Your provider registration is not verified yet'; end if;

    if new.category in ('hotel','resort','campsite','attraction') then
      if (new.category in ('hotel','resort') and p.category <> 'hotel')
        or (new.category in ('campsite','attraction') and p.category <> new.category) then
        raise exception 'Your registration is for %, not %', p.category, new.category;
      end if;
      if p.tra_number is null or p.registration_number is null or p.registration_document_url is null then
        raise exception 'TRA number, registration number and registration document are required for %', new.category;
      end if;
      if new.deleted_at is null and (tg_op = 'INSERT' or new.category is distinct from old.category or old.deleted_at is not null) then
        perform pg_advisory_xact_lock(hashtext(new.owner_id::text));
        if exists (
          select 1 from public.listings existing
          where existing.owner_id = new.owner_id
            and existing.id is distinct from new.id
            and existing.deleted_at is null
            and existing.category in ('hotel','resort','campsite','attraction')
        ) then
          raise exception 'You can host only one hotel, campsite, or attraction. Delete the existing venue before creating another.';
        end if;
      end if;
    end if;

    if new.category = 'event' and parent_changed then
      if new.parent_listing_id is null then raise exception 'Events must be linked to an approved hotel, campsite, or attraction'; end if;
      select * into venue from public.listings
      where id = new.parent_listing_id and owner_id = new.owner_id
        and category in ('hotel','resort','campsite','attraction')
        and status = 'approved' and deleted_at is null;
      if venue.id is null then raise exception 'Events can only be created for your approved hotel, campsite, or attraction'; end if;
      if venue.provider_id <> new.provider_id then raise exception 'Create this event using the provider for its venue'; end if;
    elsif new.category = 'event' and new.parent_listing_id is null then
      raise exception 'Events must be linked to an approved hotel, campsite, or attraction';
    end if;

    if new.category = 'airbnb' then
      if (tg_op = 'INSERT' or new.category is distinct from old.category) and coalesce(new.rooms_count, 0) < 1 then
        raise exception 'Enter the number of rooms in this accommodation';
      end if;
      if parent_changed and new.parent_listing_id is not null then
        select * into venue from public.listings
        where id = new.parent_listing_id and owner_id = new.owner_id
          and category in ('hotel','resort','campsite','attraction')
          and status = 'approved' and deleted_at is null;
        if venue.id is null then raise exception 'Accommodation can only be linked to your approved hotel, campsite, or attraction'; end if;
      elsif parent_changed and p.category in ('hotel','campsite','attraction') then
        raise exception 'Link this accommodation to your approved venue';
      end if;
    elsif new.parent_listing_id is not null then
      raise exception 'Only events and accommodation can be linked to a venue';
    end if;

    if new.category = 'guide' and p.category not in ('activity','guide') then
      raise exception 'Your registration is for %, not %', p.category, new.category;
    end if;
    if new.category = 'guide' and p.category = 'guide'
      and (p.tra_number is null or p.registration_number is null or p.registration_document_url is null) then
      raise exception 'TRA number, registration number and registration document are required for guided tours';
    end if;
    if new.category = 'guide' and p.category = 'activity'
      and (p.registration_number is null or p.registration_document_url is null) then
      raise exception 'A business registration number and document are required for guided tours';
    end if;
    if new.category in ('airbnb','activity','guide') and not o.is_bnb_verified
      and not (new.category = 'airbnb' and new.parent_listing_id is not null) then
      raise exception 'Only verified hosts can list %', new.category;
    end if;
  end if;

  new.updated_at := now();
  return new;
end
$$;

create or replace function public.cascade_linked_listing_visibility()
returns trigger
language plpgsql security definer
set search_path = public
as $$
begin
  if old.status = 'approved' and new.status <> 'approved' then
    update public.listings set status = 'hidden'
    where parent_listing_id = new.id and status = 'approved';
  end if;
  if old.deleted_at is null and new.deleted_at is not null then
    update public.listings
    set deleted_at = new.deleted_at, status = 'hidden'
    where parent_listing_id = new.id and deleted_at is null;
  end if;
  return new;
end
$$;

drop trigger if exists listings_linked_visibility on public.listings;
create trigger listings_linked_visibility
after update of status, deleted_at on public.listings
for each row execute function public.cascade_linked_listing_visibility();

create or replace view public.listing_cards with (security_invoker = true) as
select l.id, l.category, l.title, l.country, l.region, l.location_name, l.lat, l.lng,
       l.photos[1] as cover, l.rating_avg, l.rating_count, l.is_prioritized, l.event_date,
       (select min(price) from public.listing_prices p where p.listing_id = l.id) as from_price,
       l.accommodation_available, l.parent_listing_id, l.rooms_count
from public.listings l
where l.status = 'approved' and l.deleted_at is null
  and (l.parent_listing_id is null or exists (
    select 1 from public.listings venue
    where venue.id = l.parent_listing_id and venue.status = 'approved' and venue.deleted_at is null
  ));

notify pgrst, 'reload schema';
