-- Add optional, item-specific videos for accommodation, activities, and facilities.
alter table public.listing_prices
  add column if not exists video_url text;

notify pgrst, 'reload schema';
