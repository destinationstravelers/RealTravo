-- Prevent provider contact details and business registration numbers from being reused.
begin;

-- Clear the confirmed shared test contact values while preserving provider records.
update public.providers
set contact_email = case
      when lower(btrim(contact_email)) = 'info@sample.invalid' then null
      else contact_email
    end,
    contact_phone = case
      when regexp_replace(contact_phone, '[^0-9]', '', 'g') = '255000000000' then null
      else contact_phone
    end
where lower(btrim(contact_email)) = 'info@sample.invalid'
   or regexp_replace(contact_phone, '[^0-9]', '', 'g') = '255000000000';

do $$
begin
  if exists (
    select 1
    from public.providers
    where nullif(btrim(contact_email), '') is not null
    group by lower(btrim(contact_email))
    having count(*) > 1
  ) then
    raise exception 'Duplicate provider contact emails exist. Resolve them before applying this update.';
  end if;

  if exists (
    select 1
    from public.providers
    where nullif(regexp_replace(contact_phone, '[^0-9]', '', 'g'), '') is not null
    group by regexp_replace(contact_phone, '[^0-9]', '', 'g')
    having count(*) > 1
  ) then
    raise exception 'Duplicate provider contact phone numbers exist. Resolve them before applying this update.';
  end if;

  if exists (
    select 1
    from public.providers
    where nullif(btrim(registration_number), '') is not null
    group by upper(regexp_replace(registration_number, '[[:space:]]+', '', 'g'))
    having count(*) > 1
  ) then
    raise exception 'Duplicate business registration numbers exist. Resolve them before applying this update.';
  end if;
end
$$;

create unique index if not exists providers_contact_email_once
  on public.providers (lower(btrim(contact_email)))
  where nullif(btrim(contact_email), '') is not null;

create unique index if not exists providers_contact_phone_once
  on public.providers (regexp_replace(contact_phone, '[^0-9]', '', 'g'))
  where nullif(regexp_replace(contact_phone, '[^0-9]', '', 'g'), '') is not null;

create unique index if not exists providers_registration_number_once
  on public.providers (upper(regexp_replace(registration_number, '[[:space:]]+', '', 'g')))
  where nullif(btrim(registration_number), '') is not null;

commit;
