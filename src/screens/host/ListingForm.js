import React, { useEffect, useState } from 'react';
import { ScrollView, View, Text, Alert, Image, Switch, ActivityIndicator, TouchableOpacity } from 'react-native';
import { getPosition } from '../../lib/geo';
import { ymd } from '../../lib/pricing';
import TimeField from '../../components/TimeField';
import PickerSheet from '../../components/PickerSheet';
import { pickLocation } from '../../lib/pickBus';
import { supabase } from '../../lib/supabase';
import { useAuth } from '../../lib/AuthContext';
import { pickAndUploadPhotos } from '../../lib/uploadMany';
import { C } from '../../lib/theme';
import { Btn, Card, Input, Label, Chip, Muted } from '../../components/ui';
import CountryPicker from '../../components/CountryPicker';
import SelectField from '../../components/SelectField';
import PhoneField from '../../components/PhoneField';
import { DAYS, DAY_NAMES, AMENITIES, audienceLabel } from '../../lib/categories';

const AUD = ['adult', 'child', 'foreigner', 'resident', 'local_adult', 'local_child', 'foreign_adult', 'foreign_child', 'group', 'vip', 'vvip', 'regular'];
const TICKET_AUD = ['local_adult', 'local_child', 'foreign_adult', 'foreign_child'];
const KINDS = ['entrance', 'facility', 'activity', 'ticket', 'room', 'guide'];
const UNITS = ['per_person', 'per_group', 'per_night', 'per_day'];
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
const MAX_PHOTOS = 6;
const MAX_EXTRA_PHOTOS = 6;
const MIN_OPTION_PHOTOS = 5;

// Remove rows that share the same id, so React never sees two children with the same key.
const uniqById = (arr) => { const seen = new Set(); return (arr || []).filter((r) => r && !seen.has(r.id) && seen.add(r.id)); };

// what each kind of host may list.
const CAT_OPTS = {
  hotel: ['hotel', 'resort', 'event'],
  campsite: ['campsite', 'event'],
  attraction: ['attraction', 'event'],
  activity: ['activity', 'guide'],
};
const CAT_LABEL = { hotel: 'Hotel', resort: 'Resort', campsite: 'Campsite', attraction: 'Attraction', activity: 'Activity', event: 'Event', guide: 'Trips & tours' };
const PROV_LABEL = { hotel: 'Hotel / Resort', campsite: 'Campsite', attraction: 'Attraction', activity: 'Company / business' };
const VENUE_CATEGORIES = ['hotel', 'resort', 'campsite', 'attraction'];

// The "main" price each category must have
const MAIN = { hotel: 'room', resort: 'room', campsite: 'room', guide: 'guide' }; // everything else = entrance
const MAIN_TXT = {
  entrance: { title: 'Entrance fee', hint: 'Set custom ticket rates for local adults, local children, foreign adults, and foreign children.' },
  room: { title: 'Room price', hint: 'Price per night in USD. Add a row for each room type.' },
  guide: { title: 'Guide fee', hint: 'What guests pay for the guide, in USD.' },
};
const UNIT_FOR = { room: 'per_night', guide: 'per_day' };

const blank = (kind, price = '0') => ({ kind, label: '', audience: ['entrance', 'ticket'].includes(kind) ? 'local_adult' : 'adult', unit: UNIT_FOR[kind] || 'per_person', price, is_optional: kind === 'facility' || kind === 'activity', is_available: true, available_units: '', max_guests: '', description: '', photo_url: null, photo_urls: [] });

const hoursFrom = (l) => Object.fromEntries(DAYS.map((d) => [d, l?.opening_hours?.[d] ?? (l ? (l.open_days?.includes(d) ? { open: l.open_time?.slice(0, 5) || '08:00', close: l.close_time?.slice(0, 5) || '18:00' } : { closed: true }) : { open: '08:00', close: '18:00' })]));

export default function ListingForm({ route, navigation }) {
  const { session } = useAuth(); const { listing, providers: rawProviders = [] } = route.params || {};
  const providers = uniqById(rawProviders);
  const approved = providers.filter((p) => p.verification === 'approved');
  const [providerId, setProviderId] = useState(listing?.provider_id || approved[0]?.id);
  const provider = providers.find((p) => p.id === providerId);
  const catLocked = !!listing; // category can never be changed once the listing exists
  const old = listing?.facilities || [];

  const allOpts = CAT_OPTS[provider?.category] || [];
  const [ownListings, setOwnListings] = useState([]);
  const [parentVenues, setParentVenues] = useState([]);
  const [listingRulesLoaded, setListingRulesLoaded] = useState(false);
  const [listingRulesError, setListingRulesError] = useState(false);
  const [parentListingId, setParentListingId] = useState(listing?.parent_listing_id || '');
  const existingVenue = ownListings.find((x) => VENUE_CATEGORIES.includes(x.category));
  const approvedVenue = parentVenues.find((x) => x.status === 'approved' && x.provider_id === providerId);
  const catOptions = listing ? allOpts : !listingRulesLoaded || listingRulesError ? [] : allOpts.filter((c) => {
    if (VENUE_CATEGORIES.includes(c)) return !existingVenue;
    if (c === 'event') return !!approvedVenue && ['hotel', 'campsite', 'attraction'].includes(provider?.category);
    return true;
  });

  const [f, setF] = useState({ category: listing?.category || allOpts[0] || 'hotel', title: listing?.title || '', description: listing?.description || '',
    country: listing?.country || provider?.country || '', region: listing?.region || provider?.region || '', location_name: listing?.location_name || '',
    lat: listing?.lat, lng: listing?.lng, google_place_id: listing?.google_place_id, hours: hoursFrom(listing),
    entrance_fee_free: !!listing?.entrance_fee_free,
    accommodation_available: listing
      ? (listing.accommodation_available ?? ['hotel', 'resort', 'campsite'].includes(listing.category))
      : ['hotel', 'resort', 'campsite'].includes(allOpts[0] || 'hotel'),
    amenities: old.filter((a) => AMENITIES.includes(a)), other: old.filter((a) => !AMENITIES.includes(a)).join(', '),
    photos: [...new Set(listing?.photos || [])].slice(0, MAX_PHOTOS), event_date: listing?.event_date, schedule_type: listing?.schedule_type || 'always', starts_on: listing?.starts_on || '', ends_on: listing?.ends_on || '',
    tour_time: listing?.open_time ? listing.open_time.slice(0, 5) : '08:00', one_date: listing?.event_date ? ymd(new Date(listing.event_date)) : '',
    one_time: listing?.event_date ? `${String(new Date(listing.event_date).getHours()).padStart(2, '0')}:${String(new Date(listing.event_date).getMinutes()).padStart(2, '0')}` : '18:00', daily_limit: listing?.daily_limit ? String(listing.daily_limit) : '', pickup_times: listing?.pickup_times || [],
    meeting_point: listing?.meeting_point || '', meeting_point_lat: listing?.meeting_point_lat ?? null, meeting_point_lng: listing?.meeting_point_lng ?? null,
    pickup_from_guest_location: !!listing?.pickup_from_guest_location, pickup_fee: String(listing?.pickup_fee ?? 0) });

  const [prices, setPrices] = useState([]); const [pricesLoaded, setPricesLoaded] = useState(!listing);
  const [newPT, setNewPT] = useState('08:00');
  const [contact, setContact] = useState({ email: provider?.contact_email || '', phone: provider?.contact_phone || '', whatsapp: provider?.contact_whatsapp || '' });
  const [dpick, setDpick] = useState(null);
  const [regions, setRegions] = useState([]); const [sameWa, setSameWa] = useState(true);
  const [busy, setBusy] = useState(null); // text while general photos are picking/uploading
  const [rowBusy, setRowBusy] = useState(null); // index of the price row whose photo is uploading
  const [savingPrice, setSavingPrice] = useState(null);
  const set = (k) => (v) => setF((x) => ({ ...x, [k]: v }));
  const setCategory = (category) => {
    setF((x) => ({ ...x, category, accommodation_available: category !== 'attraction' && ['hotel', 'resort', 'campsite'].includes(category) }));
    if (category !== 'event') setParentListingId('');
  };

  const mainKind = MAIN[f.category] || 'entrance';
  const canBeFree = mainKind === 'entrance';
  const isFree = canBeFree && f.entrance_fee_free;
  const needsSpecificListingPhotos = ['activity', 'guide'].includes(f.category);

  useEffect(() => { if (!f.country) return setRegions([]); supabase.from('country_divisions').select('name, countries!inner(name)').eq('countries.name', f.country).eq('active', true).order('name').then(({ data }) => setRegions([...new Set((data || []).map((r) => r.name))])); }, [f.country]);
  useEffect(() => {
    let active = true;
    (async () => {
      const { data, error } = await supabase.from('listings')
        .select('id,title,provider_id,category,status,deleted_at,country,region,location_name,lat,lng,google_place_id,opening_hours,open_days,open_time,close_time,facilities')
        .eq('owner_id', session.user.id)
        .is('deleted_at', null);
      if (!active) return;
      if (error) {
        setListingRulesError(true);
        Alert.alert('Could not load venue restrictions', error.message);
        setListingRulesLoaded(true);
        return;
      }
      const rows = data || [];
      setOwnListings(rows);
      setParentVenues(rows.filter((x) => VENUE_CATEGORIES.includes(x.category) && x.status === 'approved'));
      setListingRulesLoaded(true);
    })();
    return () => { active = false; };
  }, [session.user.id]);
  useEffect(() => { if (!listing) return;
    supabase.from('listing_prices').select('*').eq('listing_id', listing.id).then(({ data }) => {
      setPrices(uniqById(data).map((price) => ({
        ...price,
        unit: price.kind === 'room' ? 'per_night' : price.unit,
        photo_urls: ['room', 'facility', 'activity'].includes(price.kind)
          ? (price.photo_urls?.length ? price.photo_urls.slice(0, MAX_EXTRA_PHOTOS) : (price.photo_url ? [price.photo_url] : []))
          : [],
        is_available: price.is_available !== false,
        available_units: price.available_units != null ? String(price.available_units) : price.kind === 'room' ? String(listing.rooms_count || 1) : '',
        max_guests: price.max_guests != null ? String(price.max_guests) : price.kind === 'room' ? String(price.capacity || listing.daily_limit || 1) : '',
      })));
      setPricesLoaded(true);
    });
    supabase.from('listing_contacts').select('*').eq('listing_id', listing.id).maybeSingle().then(({ data }) => data && setContact(data)); }, []);

  // always keep one (empty) main price row ready so the host has to fill in the entrance / room / guide price
  useEffect(() => {
    if (!pricesLoaded) return;
    setPrices((p) => {
      const kept = p.filter((x) => !(x.seed && x.kind !== mainKind)); // drop untouched rows of the previous category
      if (isFree || kept.some((x) => x.kind === mainKind)) return kept;
      return [{ ...blank(mainKind, ''), seed: true }, ...kept];
    });
  }, [mainKind, isFree, pricesLoaded]);

  const here = async () => { const p = await getPosition(); if (p) setF((x) => ({ ...x, lat: p.lat, lng: p.lng })); };
  const onMap = async () => { const r = await pickLocation(navigation, 'Choose the place on the map', { hideSearch: true }); if (r) setF((x) => ({ ...x, lat: r.lat, lng: r.lng, location_name: r.label })); };
  const onMeetingMap = async () => {
    const r = await pickLocation(navigation, 'Choose the meeting or pickup point', { hideSearch: true });
    if (r) setF((x) => ({ ...x, meeting_point: r.label, meeting_point_lat: r.lat, meeting_point_lng: r.lng }));
  };

  const setDay = (d, patch) => setF((x) => ({ ...x, hours: { ...x.hours, [d]: patch } }));
  const sched = f.category === 'event' ? 'one_time' : ['activity', 'guide'].includes(f.category) ? f.schedule_type : 'always'; const showHours = !['tour', 'one_time'].includes(sched);
  const copyToAll = () => { const first = DAYS.map((d) => f.hours[d]).find((h) => !h.closed); if (first) setF((x) => ({ ...x, hours: Object.fromEntries(DAYS.map((d) => [d, { ...first }])) })); };
  const toggleAmenity = (a) => set('amenities')(f.amenities.includes(a) ? f.amenities.filter((x) => x !== a) : [...f.amenities, a]);

  const addPrice = (kind) => setPrices((p) => [...p, blank(kind)]);
  const addMainPrice = () => setPrices((p) => {
    const used = p.filter((x) => x.kind === mainKind).map((x) => x.audience);
    const audiences = mainKind === 'entrance' ? TICKET_AUD : AUD;
    return [...p, { ...blank(mainKind, ''), audience: audiences.find((a) => !used.includes(a)) || 'adult' }];
  });
  const updPrice = (i, k, v) => setPrices((p) => p.map((x, j) => (j === i
    ? { ...x, [k]: v, ...(k === 'kind' && v === 'room' ? { unit: 'per_night' } : {}), ...(k === 'photo_urls' ? { photo_url: v[0] || null } : {}), seed: false }
    : x)));
  const cycle = (arr, cur) => arr[(arr.indexOf(cur) + 1) % arr.length];
  const audienceOptions = (kind) => ['entrance', 'ticket'].includes(kind) ? [...TICKET_AUD, ...AUD.filter((a) => !TICKET_AUD.includes(a))] : AUD;
  const needsDetails = (k) => k === 'facility' || k === 'activity';
  const needsOptionPhotos = (k) => ['room', 'facility', 'activity'].includes(k);
  const isVenueAttraction = f.category === 'attraction';

  // ---- photos: several at once, with a visible loading state ----
  const addPhotos = async () => {
    if (busy) return;
    const room = MAX_PHOTOS - f.photos.length;
    if (room <= 0) return Alert.alert('Photos', `You can add up to ${MAX_PHOTOS} photos.`);
    setBusy('Opening your gallery…');
    try {
      const urls = await pickAndUploadPhotos(session.user.id, {
        limit: room,
        onStart: (n) => setBusy(`Processing and uploading 0 of ${n}…`),
        onProgress: (d, n) => setBusy(`Processing and uploading ${d} of ${n}…`),
      });
      // the same photo can never be added twice
      if (urls.length) setF((x) => ({ ...x, photos: [...new Set([...x.photos, ...urls])].slice(0, MAX_PHOTOS) }));
    } catch (e) { Alert.alert('Upload failed', e.message); } finally { setBusy(null); }
  };
  const addRowPhotos = async (i) => {
    if (rowBusy !== null) return;
    const current = prices[i]?.photo_urls?.length ? prices[i].photo_urls : (prices[i]?.photo_url ? [prices[i].photo_url] : []);
    const room = MAX_EXTRA_PHOTOS - current.length;
    if (room <= 0) return Alert.alert('Photos', `Each option can have up to ${MAX_EXTRA_PHOTOS} photos.`);
    setRowBusy(i);
    try {
      const urls = await pickAndUploadPhotos(session.user.id, { limit: room });
      if (urls.length) updPrice(i, 'photo_urls', [...new Set([...current, ...urls])].slice(0, MAX_EXTRA_PHOTOS));
    }
    catch (e) { Alert.alert('Upload failed', e.message); } finally { setRowBusy(null); }
  };
  const renderOptionPhotos = (i, p) => {
    const photoUrls = p.photo_urls?.length ? p.photo_urls : (p.photo_url ? [p.photo_url] : []);
    const minimum = p.kind === 'facility' ? 1 : MIN_OPTION_PHOTOS;
    return (
      <>
        <Muted>{`Add at least ${minimum} photos for this ${p.kind === 'room' ? 'accommodation type' : p.kind}.`}</Muted>
        <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ marginVertical: 6 }}>
          {photoUrls.slice(0, MAX_EXTRA_PHOTOS).map((url, photoIndex) => (
            <View key={`${url}-${photoIndex}`} style={{ marginRight: 8 }}>
              <Image source={{ uri: url }} style={{ width: 120, height: 80, borderRadius: 10 }} />
              {photoIndex === 0 && <View style={{ position: 'absolute', left: 5, bottom: 5, backgroundColor: C.ink, borderRadius: 5, paddingHorizontal: 5, paddingVertical: 2 }}><Text style={{ color: '#fff', fontSize: 9, fontWeight: '700' }}>Profile photo</Text></View>}
              <TouchableOpacity
                onPress={() => updPrice(i, 'photo_urls', photoUrls.filter((_, j) => j !== photoIndex))}
                style={{ position: 'absolute', right: 4, top: 4, width: 24, height: 24, borderRadius: 12, backgroundColor: 'rgba(16,34,46,0.8)', alignItems: 'center', justifyContent: 'center' }}
              >
                <Text style={{ color: '#fff', fontWeight: '800', fontSize: 12 }}>✕</Text>
              </TouchableOpacity>
            </View>
          ))}
          {rowBusy === i && <View style={{ width: 120, height: 80, borderRadius: 10, backgroundColor: C.primarySoft, alignItems: 'center', justifyContent: 'center' }}><ActivityIndicator color={C.primary} /></View>}
        </ScrollView>
        <Btn
          kind="ghost"
          disabled={rowBusy !== null || photoUrls.length >= MAX_EXTRA_PHOTOS}
          title={rowBusy === i ? 'Uploading…' : `＋ Add photos (${photoUrls.length}/${MAX_EXTRA_PHOTOS})`}
          onPress={() => addRowPhotos(i)}
        />
      </>
    );
  };

  const pricePayload = (p) => ({
    ...(p.id ? { id: p.id } : {}),
    listing_id: listing.id,
    kind: p.kind,
    label: p.label || p.kind,
    audience: p.audience,
    unit: p.kind === 'room' ? 'per_night' : p.unit,
    price: Number(p.price) || 0,
    is_optional: p.is_optional,
    is_available: p.is_available !== false,
    available_units: p.kind === 'room' ? Number(p.available_units) : null,
    max_guests: p.kind === 'room' ? Number(p.max_guests) : null,
    capacity: p.kind === 'room' ? Number(p.max_guests) : null,
    description: needsOptionPhotos(p.kind) ? (p.description || null) : null,
    photo_url: needsOptionPhotos(p.kind) ? (p.photo_urls?.[0] || p.photo_url || null) : null,
    photo_urls: needsOptionPhotos(p.kind) ? (p.photo_urls?.length ? p.photo_urls.slice(0, MAX_EXTRA_PHOTOS) : (p.photo_url ? [p.photo_url] : [])) : [],
  });
  const validatePrice = (p) => {
    const photoCount = p.photo_urls?.length || (p.photo_url ? 1 : 0);
    if (needsDetails(p.kind) && (!p.label || !p.description)) return 'Every facility and activity needs a name and a description.';
    if (needsOptionPhotos(p.kind) && (!p.label || photoCount < (p.kind === 'facility' ? 1 : MIN_OPTION_PHOTOS)))
      return `Each ${p.kind === 'room' ? 'accommodation type' : p.kind} needs a name and at least ${p.kind === 'facility' ? 1 : MIN_OPTION_PHOTOS} photos.`;
    if (p.kind === 'room' && (!Number.isInteger(Number(p.available_units)) || Number(p.available_units) < 1))
      return 'Enter the number of rooms available for this room type.';
    if (p.kind === 'room' && (!Number.isInteger(Number(p.max_guests)) || Number(p.max_guests) < 1))
      return 'Enter the maximum number of guests allowed in each room.';
    if (!Number.isFinite(Number(p.price)) || Number(p.price) < 0) return 'Enter a valid price.';
    return null;
  };
  const savePrice = async (index) => {
    if (!listing) return Alert.alert('Save the listing first', 'Create the listing before saving individual options.');
    const p = prices[index];
    if (!p) return;
    const invalid = validatePrice(p);
    if (invalid) return Alert.alert('Check this option', invalid);
    setSavingPrice(p.id || `new-${index}`);
    try {
      const { data, error } = await supabase.from('listing_prices').upsert(pricePayload(p)).select().single();
      if (error) return Alert.alert('Could not save option', error.message);
      setPrices((current) => current.map((item, i) => i === index ? { ...item, ...data, seed: false } : item));
    } catch (error) {
      Alert.alert('Could not save option', error.message);
    } finally {
      setSavingPrice(null);
    }
  };
  const removePrice = async (index) => {
    const p = prices[index];
    if (p?.id) {
      const { error } = await supabase.from('listing_prices').delete().eq('id', p.id).eq('listing_id', listing.id);
      if (error) return Alert.alert('Could not remove option', error.message);
    }
    setPrices((current) => current.filter((_, i) => i !== index));
  };

  const save = async () => {
    if (!providerId) return Alert.alert('Your provider registration must be approved first');
    if (!catOptions.includes(f.category)) return Alert.alert('Category', 'Your registration cannot list this type.');
    if (listing && !pricesLoaded) return Alert.alert('Options are still loading', 'Wait for listing options to finish loading, then try again.');
    const needsParent = f.category === 'event';
    if (needsParent && !parentListingId) return Alert.alert('Venue required', 'Choose your approved hotel, campsite, or attraction first.');
    const parentVenue = parentVenues.find((x) => x.id === parentListingId);
    if (!f.title || (parentVenue?.lat ?? f.lat) == null) return Alert.alert('Title and a map location are required');
    if (needsSpecificListingPhotos && f.photos.length < MIN_OPTION_PHOTOS)
      return Alert.alert('Listing photos', `Add at least ${MIN_OPTION_PHOTOS} photos for this activity.`);
    if (['guide', 'activity'].includes(f.category) && (!f.meeting_point || f.meeting_point_lat == null || f.meeting_point_lng == null))
      return Alert.alert('Meeting point', 'Choose a meeting or pickup point on the map.');
    if (['guide', 'activity'].includes(f.category) && (!Number.isFinite(Number(f.pickup_fee)) || Number(f.pickup_fee) < 0))
      return Alert.alert('Pickup fee', 'Enter a valid non-negative host pickup fee.');
    if (!isFree && !prices.some((p) => p.kind === mainKind && Number(p.price) > 0)) return Alert.alert(MAIN_TXT[mainKind].title, `Enter the ${MAIN_TXT[mainKind].title.toLowerCase()} (more than 0)${canBeFree ? ', or switch on "Free entrance"' : ''}.`);
    if (['hotel', 'resort', 'campsite'].includes(f.category)) {
      const activity = prices.find((p) => p.kind === 'activity' && p.is_available !== false);
      if (!activity) return Alert.alert('Activities required', 'Add at least one available activity before listing this accommodation.');
      const invalid = validatePrice(activity);
      if (invalid) return Alert.alert('Activity required', invalid);
    }
    if (!listing && f.accommodation_available) {
      const roomOptions = prices.filter((p) => p.kind === 'room');
      if (f.accommodation_available && !roomOptions.some((p) => Number(p.price) > 0))
        return Alert.alert('Accommodation price', 'Add at least one room type with a nightly price.');
      for (const p of roomOptions) {
        const invalid = validatePrice(p);
        if (invalid) return Alert.alert('Accommodation type', invalid);
      }
    }
    for (const d of DAYS) { const h = f.hours[d]; if (!h.closed && (!TIME.test(h.open || '') || !TIME.test(h.close || '') || h.close <= h.open)) return Alert.alert('Opening hours', `${DAY_NAMES[d]}: use HH:MM (24h) and closing after opening, or mark it closed.`); }
    const openDays = DAYS.filter((d) => !f.hours[d].closed); if (!openDays.length) return Alert.alert('Opening hours', 'Open at least one day.');
    if (!listing) {
      for (const p of prices) {
        const invalid = validatePrice(p);
        if (invalid) return Alert.alert('Listing option', invalid);
      }
    }
    const first = f.hours[openDays[0]];
    const amenities = [...f.amenities, ...f.other.split(',').map((s) => s.trim()).filter(Boolean)];
    if (sched === 'range' || sched === 'tour') {
      if (!f.starts_on || !f.ends_on) return Alert.alert('Dates', 'Choose the start date and the end date.');
      if (f.ends_on < f.starts_on) return Alert.alert('Dates', 'The end date must not be before the start date.');
      if (f.ends_on < ymd(new Date())) return Alert.alert('Dates', 'The end date is already in the past.');
      if (sched === 'tour' && !TIME.test(f.tour_time)) return Alert.alert('Departure time', 'Choose the departure time.');
    }
    let eventIso = null;
    if (sched === 'one_time') { if (!f.one_date) return Alert.alert('Date', 'Choose the date.'); const at = new Date(`${f.one_date}T${f.one_time}:00`); if (at.getTime() < Date.now()) return Alert.alert('Date', 'Choose a date and time in the future.'); eventIso = at.toISOString(); }
    const row = { provider_id: providerId, owner_id: session.user.id, city: provider?.city || listing?.city || null, category: f.category, title: f.title, description: f.description, country: parentVenue?.country || f.country, region: parentVenue?.region || f.region, location_name: parentVenue?.location_name || f.location_name, lat: parentVenue?.lat ?? f.lat, lng: parentVenue?.lng ?? f.lng, google_place_id: parentVenue?.google_place_id || f.google_place_id,
      parent_listing_id: f.category === 'event' ? parentListingId || null : null,
      rooms_count: null,
      opening_hours: parentVenue?.opening_hours || f.hours, open_days: parentVenue?.open_days || openDays, open_time: parentVenue?.open_time || (sched === 'tour' ? f.tour_time : first.open), close_time: parentVenue?.close_time || first.close, entrance_fee_free: isFree, accommodation_available: isVenueAttraction ? false : f.accommodation_available, facilities: parentVenue?.facilities || amenities, photos: f.photos, event_date: eventIso, schedule_type: sched, starts_on: (sched === 'range' || sched === 'tour') ? f.starts_on : null, ends_on: (sched === 'range' || sched === 'tour') ? f.ends_on : null,
      daily_limit: f.daily_limit ? Number(f.daily_limit) : null,
      pickup_times: ['guide', 'activity'].includes(f.category) ? f.pickup_times : [],
      meeting_point: ['guide', 'activity'].includes(f.category) ? (f.meeting_point.trim() || null) : null,
      meeting_point_lat: ['guide', 'activity'].includes(f.category) ? f.meeting_point_lat : null,
      meeting_point_lng: ['guide', 'activity'].includes(f.category) ? f.meeting_point_lng : null,
      pickup_from_guest_location: ['guide', 'activity'].includes(f.category) ? f.pickup_from_guest_location : false,
      pickup_fee: ['guide', 'activity'].includes(f.category) && f.pickup_from_guest_location ? Number(f.pickup_fee) : 0,
      status: ['approved', 'hidden'].includes(listing?.status) ? listing.status : 'pending', admin_note: null };
    const q = listing ? supabase.from('listings').update(row).eq('id', listing.id).select().single() : supabase.from('listings').insert(row).select().single();
    const { data, error } = await q; if (error) return Alert.alert('Cannot save', error.message);
    const toSave = listing ? [] : prices.filter((p) => !(isFree && p.kind === mainKind));
    if (toSave.length) {
      const { error: pricesError } = await supabase.from('listing_prices').insert(toSave.map((p) => ({
        listing_id: data.id, kind: p.kind, label: p.label || p.kind, audience: p.audience, unit: p.kind === 'room' ? 'per_night' : p.unit, price: Number(p.price) || 0, is_optional: p.is_optional,
        is_available: p.is_available !== false,
        available_units: p.kind === 'room' ? Number(p.available_units) : null,
        max_guests: p.kind === 'room' ? Number(p.max_guests) : null,
        capacity: p.kind === 'room' ? Number(p.max_guests) : null,
        description: needsOptionPhotos(p.kind) ? (p.description || null) : null,
        photo_url: needsOptionPhotos(p.kind) ? (p.photo_urls?.[0] || p.photo_url || null) : null,
        photo_urls: needsOptionPhotos(p.kind) ? (p.photo_urls?.length ? p.photo_urls.slice(0, MAX_EXTRA_PHOTOS) : (p.photo_url ? [p.photo_url] : [])) : [],
      })));
      if (pricesError) return Alert.alert('Cannot save prices', pricesError.message);
    }
    const { error: contactError } = await supabase.from('listing_contacts').upsert({ listing_id: data.id, ...contact, whatsapp: sameWa ? contact.phone : contact.whatsapp });
    if (contactError) return Alert.alert('Listing saved, but contact details were not saved', contactError.message);
    Alert.alert(listing?.status === 'approved' ? 'Saved' : 'Submitted', listing?.status === 'approved' ? 'Your changes are live.' : 'Admin will verify this listing before it goes live.'); navigation.goBack();
  };

  const providerNote = !provider ? null
    : ['hotel', 'campsite', 'attraction'].includes(provider.category) ? 'You can create one main venue. After it is approved, you can add linked accommodation and multiple events.'
    : 'Company hosts can list activities and guided tours. Events must belong to an approved venue.';
  const selectableParentVenues = f.category === 'event'
    ? parentVenues.filter((x) => x.provider_id === providerId)
    : parentVenues;

  const renderMainRow = (p, i, count) => (
    <View key={i} style={{ marginBottom: 10 }}>
      {mainKind === 'room' && <>
        <Input placeholder="Accommodation type (e.g. Standard room, Family suite)" value={p.label} onChangeText={(v) => updPrice(i, 'label', v)} />
        <Input multiline placeholder="Accommodation type details" value={p.description || ''} onChangeText={(v) => updPrice(i, 'description', v)} />
        {renderOptionPhotos(i, p)}
      </>}
      <View style={{ flexDirection: 'row', alignItems: 'center' }}>
        <Chip label={audienceLabel(p.audience)} onPress={() => updPrice(i, 'audience', cycle(audienceOptions(mainKind), p.audience))} />
        <Chip label={p.unit.replace('_', ' ')} onPress={mainKind === 'room' ? undefined : () => updPrice(i, 'unit', cycle(UNITS, p.unit))} />
      </View>
      <View style={{ flexDirection: 'row', alignItems: 'center' }}>
        <Text style={{ fontWeight: '800', color: C.ink, marginRight: 6 }}>$</Text>
        <Input style={{ flex: 1 }} placeholder="0.00" keyboardType="decimal-pad" value={String(p.price)} onChangeText={(v) => updPrice(i, 'price', v)} />
        {count > 1 && <Btn style={{ marginLeft: 8 }} kind="danger" title="✕" disabled={rowBusy !== null || savingPrice !== null} onPress={() => removePrice(i)} />}
      </View>
      {mainKind === 'room' && <>
        <Label>Rooms of this type available</Label>
        <Input keyboardType="number-pad" placeholder="e.g. 5" value={String(p.available_units ?? '')} onChangeText={(v) => updPrice(i, 'available_units', v)} />
        <Label>Maximum guests per room</Label>
        <Input keyboardType="number-pad" placeholder="e.g. 2" value={String(p.max_guests ?? '')} onChangeText={(v) => updPrice(i, 'max_guests', v)} />
      </>}
      <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
        <Text style={{ fontWeight: '700' }}>Available to book</Text>
        <Switch value={p.is_available !== false} onValueChange={(v) => updPrice(i, 'is_available', v)} />
      </View>
      {listing && <Btn title={savingPrice === (p.id || `new-${i}`) ? 'Saving…' : 'Save this option'} disabled={savingPrice !== null || rowBusy !== null} onPress={() => savePrice(i)} />}
    </View>
  );
  const renderExtraRow = ({ p, i }) => (
    <Card key={p.id || `price-${i}`} style={{ marginHorizontal: 0 }}>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap' }}>
        <Chip label={p.kind} onPress={() => updPrice(i, 'kind', cycle(KINDS, p.kind))} /><Chip label={audienceLabel(p.audience)} onPress={() => updPrice(i, 'audience', cycle(audienceOptions(p.kind), p.audience))} />
        <Chip label={p.unit.replace('_', ' ')} onPress={p.kind === 'room' ? undefined : () => updPrice(i, 'unit', cycle(UNITS, p.unit))} /><Chip label={p.is_optional ? 'optional' : 'required'} onPress={() => updPrice(i, 'is_optional', !p.is_optional)} />
      </View>
      <Input placeholder={p.kind === 'room' ? 'Accommodation type (e.g. lodge, family room, tent)' : needsDetails(p.kind) ? 'Name (e.g. Boat ride, game drive)' : 'Label (e.g. Parking, camera pass)'} value={p.label} onChangeText={(v) => updPrice(i, 'label', v)} />
      {(needsDetails(p.kind) || p.kind === 'room') && <Input multiline placeholder={p.kind === 'room' ? 'Accommodation type details' : 'Details: what is included, duration, what to bring'} value={p.description || ''} onChangeText={(v) => updPrice(i, 'description', v)} />}
      {needsOptionPhotos(p.kind) && renderOptionPhotos(i, p)}
      {p.kind === 'room' && <>
        <Label>Rooms of this type available</Label>
        <Input keyboardType="number-pad" placeholder="e.g. 5" value={String(p.available_units ?? '')} onChangeText={(v) => updPrice(i, 'available_units', v)} />
        <Label>Maximum guests per room</Label>
        <Input keyboardType="number-pad" placeholder="e.g. 2" value={String(p.max_guests ?? '')} onChangeText={(v) => updPrice(i, 'max_guests', v)} />
      </>}
      <Input placeholder="Price USD (0 = free)" keyboardType="decimal-pad" value={String(p.price)} onChangeText={(v) => updPrice(i, 'price', v)} />
      <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginVertical: 6 }}>
        <Text style={{ flex: 1, fontWeight: '700' }}>Available for booking</Text>
        <Switch value={p.is_available !== false} onValueChange={(v) => updPrice(i, 'is_available', v)} />
      </View>
      {listing && <Btn title={savingPrice === (p.id || `new-${i}`) ? 'Saving…' : 'Save this option'} disabled={savingPrice !== null || rowBusy !== null} onPress={() => savePrice(i)} />}
      <Btn kind="danger" title="Remove" disabled={rowBusy !== null || savingPrice !== null} onPress={() => removePrice(i)} />
    </Card>
  );

  const mainRows = prices.map((p, i) => ({ p, i })).filter(({ p }) => p.kind === mainKind);
  const extraRows = prices.map((p, i) => ({ p, i })).filter(({ p }) => p.kind !== mainKind);
  const accommodationRows = extraRows.filter(({ p }) => p.kind === 'room');
  const activityRows = extraRows.filter(({ p }) => p.kind === 'activity');
  const facilityRows = extraRows.filter(({ p }) => p.kind === 'facility');
  const otherPriceRows = extraRows.filter(({ p }) => !['room', 'activity', 'facility'].includes(p.kind));

  return (
    <ScrollView contentContainerStyle={{ padding: 12 }} keyboardShouldPersistTaps="handled">
      {!approved.length && <Text style={{ color: '#D64545' }}>No approved provider profile yet.</Text>}
      {!listing && approved.length > 1 && <><Label>Hosting as</Label><View style={{ flexDirection: 'row', flexWrap: 'wrap' }}>{approved.map((p) => <View key={p.id} style={{ marginBottom: 6 }}><Chip label={`${PROV_LABEL[p.category] || p.category} · ${p.business_name}`} active={providerId === p.id} onPress={() => { const category = (CAT_OPTS[p.category] || [])[0] || f.category; setProviderId(p.id); setF((x) => ({ ...x, category, accommodation_available: category !== 'attraction' && ['hotel', 'resort', 'campsite'].includes(category) })); setParentListingId(''); }} /></View>)}</View></>}
      {providerNote && <Muted>{providerNote}</Muted>}

      <Label>What are you listing?</Label>
      {catLocked
        ? <><View style={{ flexDirection: 'row' }}><Chip label={CAT_LABEL[f.category] || f.category} active /></View><Muted>🔒 The type cannot be changed after the listing is created.</Muted></>
        : catOptions.length
          ? <View style={{ flexDirection: 'row', flexWrap: 'wrap' }}>{catOptions.map((c) => <View key={c} style={{ marginBottom: 6 }}><Chip label={CAT_LABEL[c] || c} active={f.category === c} onPress={() => setCategory(c)} /></View>)}</View>
          : <Muted>{listingRulesError ? 'Venue restrictions could not be loaded. Close and reopen this form to try again.' : listingRulesLoaded && existingVenue && existingVenue.status !== 'approved' ? 'Your venue is still under review. You can add linked accommodation or events after it is approved.' : listingRulesLoaded ? 'You have already listed everything this registration allows.' : 'Checking your listing eligibility…'}</Muted>}
      {f.category === 'event' && parentVenues.length > 0 && <>
        <Label>Event venue</Label>
        <SelectField
          value={parentListingId}
          options={selectableParentVenues.map((x) => ({ value: x.id, label: `${x.title} · ${CAT_LABEL[x.category] || x.category}` }))}
          onChange={setParentListingId}
          placeholder="Choose an approved venue"
          title="Choose venue"
        />
        {parentListingId && <Muted>This listing will use the venue's location, amenities, and opening hours.</Muted>}
      </>}
      <Label>{f.category === 'resort' ? 'Resort name' : f.category === 'hotel' ? 'Hotel name' : 'Title'}</Label><Input value={f.title} onChangeText={set('title')} />
      <Label>Description</Label><Input multiline value={f.description} onChangeText={set('description')} />
      <Label>Country</Label>{listing ? <Muted>{f.country || 'Not set'}</Muted> : <CountryPicker value={f.country} onChange={set('country')} />}
      <Label>Region</Label>{listing
        ? <Muted>{f.region || 'Not set'}</Muted>
        : regions.length
          ? <SelectField value={f.region} options={regions.map((r) => ({ value: r, label: r }))} onChange={set('region')} placeholder="Select region" title="Region" />
          : <Input value={f.region} onChangeText={set('region')} />}
      {listing && <Muted>Country and region cannot be changed after the listing is created.</Muted>}

      <Label>Location</Label>
      {parentVenues.some((x) => x.id === parentListingId)
        ? <Muted>{`📍 ${parentVenues.find((x) => x.id === parentListingId)?.location_name || parentVenues.find((x) => x.id === parentListingId)?.title || ''}`}</Muted>
        : <><Btn kind="ghost" title="🗺️ Choose on map (tap to place a pin)" onPress={onMap} />
          <Btn kind="ghost" title="Use my current location" onPress={here} />
          <Muted>{f.lat ? `📍 ${f.location_name || ''} (${f.lat.toFixed(4)}, ${f.lng.toFixed(4)})` : 'No location chosen'}</Muted></>}

      {showHours && <>
      <Label>Opening hours (24h, HH:MM)</Label>
      {DAYS.map((d) => { const h = f.hours[d]; return (
        <View key={d} style={{ flexDirection: 'row', alignItems: 'center', marginVertical: 2 }}>
          <Text style={{ width: 44, fontWeight: '600' }}>{d.toUpperCase()}</Text>
          <Switch value={!h.closed} onValueChange={(on) => setDay(d, on ? { open: '08:00', close: '18:00' } : { closed: true })} />
          {h.closed ? <Muted style={{ marginLeft: 12 }}>Closed</Muted> : <>
            <Input style={{ flex: 1, marginHorizontal: 6 }} value={h.open} onChangeText={(v) => setDay(d, { ...h, open: v })} placeholder="08:00" />
            <Input style={{ flex: 1 }} value={h.close} onChangeText={(v) => setDay(d, { ...h, close: v })} placeholder="18:00" /></>}
        </View>); })}
      <Btn kind="ghost" title="Copy first open day to every day" onPress={copyToAll} />
      </>}

      {['activity', 'guide', 'event'].includes(f.category) && (<>
        <Label>When does it happen?</Label>
        <View style={{ flexDirection: 'row', flexWrap: 'wrap' }}>
          {(f.category === 'event' ? [['one_time', 'Event date & time']] : [['always', 'Ongoing (no end date)'], ['range', 'Activity with an end date'], ['tour', 'Tour / trip with start & end date'], ['one_time', 'Happens once (date & time)']]).map(([k, l]) => <View key={k} style={{ marginBottom: 6 }}><Chip label={l} active={sched === k} onPress={() => set('schedule_type')(k)} /></View>)}</View>
        {(sched === 'range' || sched === 'tour') && <>
          <Btn kind="ghost" title={`📅 Starts: ${f.starts_on || 'pick a date'}`} onPress={() => setDpick('start')} />
          <Btn kind="ghost" title={`🏁 Ends: ${f.ends_on || 'pick a date'}`} onPress={() => setDpick('end')} />
          {sched === 'tour' && <TimeField label="Departure time" value={f.tour_time} onChange={set('tour_time')} />}
          <Muted>{sched === 'tour' ? 'Guests book the whole trip from the start date to the end date.' : 'Guests can book any day from the start date until the end date, during the opening hours.'}</Muted></>}
        {sched === 'one_time' && <>
          <Btn kind="ghost" title={`📅 Date: ${f.one_date || 'pick a date'}`} onPress={() => setDpick('one')} />
          <TimeField label="Time" value={f.one_time} onChange={set('one_time')} /></>}
        <PickerSheet visible={!!dpick} mode="date" value={new Date(((dpick === 'start' ? f.starts_on : dpick === 'end' ? (f.ends_on || f.starts_on) : f.one_date) || ymd(new Date())) + 'T12:00:00')}
          minimumDate={dpick === 'end' && f.starts_on ? new Date(f.starts_on + 'T00:00:00') : new Date()}
          onCancel={() => setDpick(null)} onDone={(d) => { const w = dpick; setDpick(null); set(w === 'start' ? 'starts_on' : w === 'end' ? 'ends_on' : 'one_date')(ymd(d)); }} />
      </>)}

      {/* ---------- main price: entrance / accommodation / guide ---------- */}
      <Label>{mainKind === 'room' ? 'Accommodation types' : MAIN_TXT[mainKind].title}</Label>
      <Card style={{ marginHorizontal: 0 }}>
        {canBeFree && <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}><Text style={{ fontWeight: '700' }}>Free entrance</Text><Switch value={f.entrance_fee_free} onValueChange={set('entrance_fee_free')} /></View>}
        {isFree
          ? <Muted>Guests get in for free.</Muted>
          : <>
              <Muted>{MAIN_TXT[mainKind].hint}</Muted>
              <View style={{ height: 8 }} />
              {mainRows.map(({ p, i }) => renderMainRow(p, i, mainRows.length))}
              <Btn kind="ghost" title={mainKind === 'room' ? '＋ Add accommodation type' : '＋ Add another price'} onPress={addMainPrice} />
            </>}
      </Card>

      {!isVenueAttraction && mainKind !== 'room' && <View style={{ flexDirection: 'row', alignItems: 'center', marginTop: 10 }}>
        <Text style={{ flex: 1, fontWeight: '700' }}>Overnight accommodation is available here</Text>
        <Switch value={f.accommodation_available} onValueChange={set('accommodation_available')} disabled={['hotel', 'resort', 'campsite'].includes(f.category)} />
      </View>}
      {!isVenueAttraction && mainKind !== 'room' && (f.accommodation_available || accommodationRows.length > 0) && <>
        <Label>Accommodation types</Label>
        <Muted>Each type has its own name, photos, and bookable nightly price.</Muted>
        {accommodationRows.map(renderExtraRow)}
        {f.accommodation_available && <Btn kind="ghost" title="＋ Add accommodation type" onPress={() => addPrice('room')} />}
      </>}

      <Label>{['hotel', 'resort', 'campsite'].includes(f.category) ? `${f.category[0].toUpperCase()}${f.category.slice(1)} activities` : 'Activities'}</Label>
      <Muted>Each activity has its own name, details, photos, and availability setting.</Muted>
      {activityRows.map(renderExtraRow)}
      <Btn kind="ghost" title="＋ Add activity" onPress={() => addPrice('activity')} />

      <Label>Facilities and amenities</Label>
      <Muted>Each facility or amenity has its own details, photos, and availability setting.</Muted>
      {facilityRows.map(renderExtraRow)}
      <Btn kind="ghost" title="＋ Add facility" onPress={() => addPrice('facility')} />

      <>
        <Label>Additional tickets and fees</Label>
        {otherPriceRows.map(renderExtraRow)}
        <Btn kind="ghost" title="＋ Add ticket or fee" onPress={() => addPrice('ticket')} />
      </>

      <Label>Daily limit (max guests per day, optional)</Label><Input keyboardType="number-pad" value={f.daily_limit} onChangeText={set('daily_limit')} />
      <Label>Facilities and amenities (choose from the list)</Label>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap' }}>{AMENITIES.map((a) => <View key={a} style={{ marginBottom: 6 }}><Chip label={a} active={f.amenities.includes(a)} onPress={() => toggleAmenity(a)} /></View>)}</View>
      <Label>Custom facilities or amenities (comma separated)</Label><Input value={f.other} onChangeText={set('other')} placeholder="e.g. Rooftop bar, Bicycle hire" />

      {['guide', 'activity'].includes(f.category) && <>
        <Label>Meeting or pickup point</Label>
        <Muted>Choose one point within the selected location. Guests can meet here or request pickup from their own location if enabled below.</Muted>
        <Btn kind="ghost" title="📍 Choose meeting/pickup point on map" onPress={onMeetingMap} />
        {f.meeting_point ? <Muted>📍 {f.meeting_point} ({f.meeting_point_lat?.toFixed(4)}, {f.meeting_point_lng?.toFixed(4)})</Muted> : <Muted>No meeting point selected</Muted>}
        <View style={{ flexDirection: 'row', alignItems: 'center', marginTop: 8 }}>
          <Text style={{ flex: 1, fontWeight: '700' }}>Allow pickup from the guest's location</Text>
          <Switch value={f.pickup_from_guest_location} onValueChange={set('pickup_from_guest_location')} />
        </View>
        {f.pickup_from_guest_location && <>
          <Label>Host pickup fee (one way, per booking)</Label>
          <Muted>This fee is charged only when a guest chooses host-arranged pickup from their location to your meeting point. It is paid to you with the booking; no app vehicle is used.</Muted>
          <Input value={f.pickup_fee} onChangeText={set('pickup_fee')} keyboardType="decimal-pad" placeholder="0" />
        </>}
        <Label>Fixed pickup times (optional)</Label>
        <Muted>Add two or more times if guests are picked up at set times (for example 06:00 and 09:00). Guests choose one. Leave empty to let guests choose any time.</Muted>
        <View style={{ flexDirection: 'row', flexWrap: 'wrap' }}>{f.pickup_times.map((t) => <View key={t} style={{ marginBottom: 6 }}><Chip label={`🕒 ${t}  ✕`} onPress={() => set('pickup_times')(f.pickup_times.filter((x) => x !== t))} /></View>)}</View>
        <View style={{ flexDirection: 'row', alignItems: 'center' }}><View style={{ flex: 1 }}><TimeField label="New time" value={newPT} onChange={setNewPT} /></View><Btn style={{ marginLeft: 8 }} kind="ghost" title="＋ Add" onPress={() => { if (!f.pickup_times.includes(newPT)) set('pickup_times')([...f.pickup_times, newPT].sort()); }} /></View>
      </>}

      {/* ---------- photos: multi-select ---------- */}
      <Label>{needsSpecificListingPhotos ? `Photos (${f.photos.length}/${MAX_PHOTOS}; at least ${MIN_OPTION_PHOTOS} required)` : `Photos (${f.photos.length}/${MAX_PHOTOS})`}</Label>
      <Muted>Select several photos at once. The first image is the cover / profile photo.</Muted>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ marginVertical: 6 }}>
        {f.photos.map((u, idx) => (
          <View key={`${u}-${idx}`} style={{ marginRight: 8 }}>
            <Image source={{ uri: u }} style={{ width: 132, height: 88, borderRadius: 12 }} />
            {idx === 0 && <View style={{ position: 'absolute', left: 6, bottom: 6, backgroundColor: C.ink, borderRadius: 6, paddingHorizontal: 6, paddingVertical: 2 }}><Text style={{ color: '#fff', fontSize: 10, fontWeight: '700' }}>{needsSpecificListingPhotos ? 'Profile photo' : 'Cover photo'}</Text></View>}
            <TouchableOpacity onPress={() => set('photos')(f.photos.filter((_, j) => j !== idx))} style={{ position: 'absolute', right: 4, top: 4, width: 24, height: 24, borderRadius: 12, backgroundColor: 'rgba(16,34,46,0.8)', alignItems: 'center', justifyContent: 'center' }}>
              <Text style={{ color: '#fff', fontWeight: '800', fontSize: 12 }}>✕</Text>
            </TouchableOpacity>
          </View>
        ))}
        {busy && <View style={{ width: 132, height: 88, borderRadius: 12, backgroundColor: C.primarySoft, alignItems: 'center', justifyContent: 'center' }}><ActivityIndicator color={C.primary} /></View>}
      </ScrollView>
      {busy && <View style={{ flexDirection: 'row', alignItems: 'center', backgroundColor: C.primarySoft, borderRadius: 12, padding: 10, marginBottom: 6 }}><ActivityIndicator color={C.primary} /><Text style={{ marginLeft: 10, color: C.primary, fontWeight: '700' }}>{busy}</Text></View>}
      <Btn kind="ghost" disabled={!!busy} title={busy ? 'Please wait…' : '＋ Add photos'} onPress={addPhotos} />

      {listing && <Muted>Save each room type, ticket, activity, or facility with its own Save button. Listing details are saved separately below.</Muted>}

      <Label>Contact (hidden until guest books or subscribes)</Label>
      <Input placeholder="Email" autoCapitalize="none" value={contact.email || ''} onChangeText={(v) => setContact({ ...contact, email: v })} />
      <PhoneField country={f.country} value={contact.phone || ''} onChange={(v) => setContact((c) => ({ ...c, phone: v }))} />
      <View style={{ flexDirection: 'row', alignItems: 'center' }}><Text style={{ flex: 1 }}>WhatsApp is the same number</Text><Switch value={sameWa} onValueChange={setSameWa} /></View>
      {!sameWa && <PhoneField country={f.country} value={contact.whatsapp || ''} onChange={(v) => setContact((c) => ({ ...c, whatsapp: v }))} />}
      <Btn disabled={!!busy || rowBusy !== null || savingPrice !== null} title={listing ? (listing.status === 'approved' ? 'Save listing details' : 'Resubmit listing details') : 'Submit for review'} onPress={save} />
      <View style={{ height: 40 }} />
    </ScrollView>
  );
}