begin;

alter table public.listings
  add column if not exists pickup_fee numeric not null default 0
    check (pickup_fee >= 0);

alter table public.bookings
  add column if not exists meeting_mode text
    check (meeting_mode is null or meeting_mode in ('pickup', 'meet', 'self'));

notify pgrst, 'reload schema';
commit;
