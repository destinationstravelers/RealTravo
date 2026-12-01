-- Store extra provider data such as Airbnb stay details.
begin;

alter table public.providers
  add column if not exists details jsonb;

notify pgrst, 'reload schema';
commit;
