import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ScrollView, Text, Alert, View, TouchableOpacity, Modal, ActivityIndicator } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';
import { supabase } from '../lib/supabase';
import { useAuth } from '../lib/AuthContext';
import { Btn, Card, Input, Label, Muted, Chip, Stepper, Loader } from '../components/ui';
import CountryPicker from '../components/CountryPicker';
import DateField from '../components/DateField';
import TimeField from '../components/TimeField';
import RoutePreview from '../components/RoutePreview';
import Img from '../components/Img';
import { pickLocation } from '../lib/pickBus';
import { getPosition, matchRegion, reverseInfo } from '../lib/geo';
import { ymd, scheduleProblem, transferPrice } from '../lib/pricing';
import { addDays } from '../lib/schedule';
import { choosePayment } from '../lib/payments';
import { C } from '../lib/theme';

const GAP = 30; // minutes between two activities
const PAGE_SIZE = 8;
const STAY = ['hotel', 'resort', 'campsite', 'airbnb'];
const VENUE_CATS = ['hotel', 'resort', 'campsite', 'attraction'];
const ACTIVITY_CATS = ['activity', 'guide', 'event', ...VENUE_CATS];
const STAY_CATS = ['hotel', 'resort', 'campsite', 'airbnb', 'activity', 'guide', 'event'];
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const PHONE = /^\+?[0-9][0-9\s-]{6,14}$/;
const SAFETY_NOTES = {
  activity: ['Check the activity requirements and conditions with the provider before you go.', 'Follow staff instructions and posted signs, and keep emergency contact details with you.'],
  facility: ['Confirm opening hours, availability, and accessibility with the provider.', 'Follow on-site instructions and locate exits or staff if you need help.'],
  accommodation: ['Confirm the address and check-in details with the provider before arrival.', 'On arrival, note the exits and emergency contact information, and secure your belongings.'],
};

// Remove rows that share the same id, so React never sees two children with the same key.
const uniq = (arr) => { const seen = new Set(); return (arr || []).filter((r) => r && !seen.has(r.id) && seen.add(r.id)); };

const CATS = {
  all: { label: 'All', cats: [] },
  hotel: { label: '🏨 Hotels', cats: ['hotel'] },
  campsite: { label: '🏕️ Campsites', cats: ['campsite'] },
  airbnb: { label: '🏠 Airbnb', cats: ['airbnb'] },
  resort: { label: '🌴 Resorts', cats: ['resort'] },
  attraction: { label: '📷 Attractions', cats: ['attraction'] },
  activity: { label: '🎯 Activities', cats: ['activity'] },
  guide: { label: '🧭 Guides', cats: ['guide'] },
  event: { label: '🎟️ Events', cats: ['event'] },
  tour: { label: '🚌 Tours & trips', cats: ['activity', 'guide'], tour: true },
};
const CAT_BADGE = {
  hotel: '🏨 Hotel', resort: '🏕️ Resort', campsite: '🏕️ Campsite', attraction: '🎯 Attraction', airbnb: '🏠 Airbnb · Accommodation',
  activity: '🎯 Activity', guide: '🧭 Guide', event: '🎟️ Event',
};
// The price rows that make up the "main" price of each category
const MAIN_KINDS = {
  activity: ['entrance', 'ticket'],
  resort: ['room'],
  guide: ['guide'],
};
// People first, then place. Pickup is the LAST step: it needs every stay/activity chosen before it.
const STEPS = ['People & place', 'Activities', 'Accommodation', 'Review', 'Pickup & pay'];
const ts = (d, t) => new Date(`${d}T${t}:00`).getTime() / 60000;
const ready = (c) => !!c.date && !!c.time;           // the user must choose date AND time (nothing is auto-selected)
const isStay = (c) => !!c.stay;
const isDaily = (p) => ['per_night', 'per_day'].includes(p.unit);
const endOf = (c) => (c.nights > 1 ? addDays(c.date, c.nights - 1) : c.date);
const lengthTxt = (c) => (c.stay ? ` · ${c.nights} night(s)` : c.nights > 1 ? ` · ${c.nights} day(s)` : '');
const blk = (c) => { const s = ts(c.date, c.time); return { label: `“${c.l.title}”`, s, e: isStay(c) ? s + c.nights * 1440 - 180 : s + (c.info?.duration_minutes || 120) }; };
const selectedPriceOptions = (c, p) => {
  if (c.options?.some((x) => x.id === p.id)) return c.options.filter((x) => c.items.some((item) => item.id === x.id));
  if (c.extras?.some((x) => x.id === p.id)) return c.extras.filter((x) => c.items.some((item) => item.id === x.id));
  return c.items.filter((item) => item.kind === p.kind);
};
const priceQuantity = (p, adults, children, selectedOptions, roomCount = 1) => {
  if (p.kind === 'room') return roomCount;
  if (p.unit === 'per_group') return 1;
  const hasAdultPrice = selectedOptions.some((x) => x.audience !== 'child');
  const hasChildPrice = selectedOptions.some((x) => x.audience === 'child');
  if (p.audience === 'child') return hasAdultPrice ? children : adults + children;
  return hasChildPrice ? adults : adults + children;
};
const lineTotal = (c, adults, children) => {
  return c.items.reduce((s, p) => s + Number(p.price) * priceQuantity(p, adults, children, selectedPriceOptions(c, p), c.roomCount) * (isDaily(p) ? c.nights : 1), 0);
};
const mainPrices = (category, prices, stay = STAY.includes(category)) => {
  const all = uniq(prices);
  const pool = all.filter((p) => (stay ? p.kind === 'room' : (MAIN_KINDS[category] || []).includes(p.kind)));
  return (pool.length ? pool : all).slice().sort((a, b) => Number(a.price) - Number(b.price));
};
const cardFrom = (x) => {
  const stay = x.category !== 'attraction' && (STAY.includes(x.category) || !!x.accommodation_available);
  const prices = mainPrices(x.category, (x.listing_prices || []).filter((p) => p.is_available !== false), stay);
  const adult = prices.find((p) => p.audience !== 'child');
  return adult ? Number(adult.price) : prices.length ? Number(prices[0].price) : null;
};
const UNIT_TXT = { per_night: ' / night', per_person: ' / person', per_group: ' / group', per_day: ' / day' };

// Same-kind items may not overlap: no two stays at the same time, no two activities at the same time.
function clashes(list) {
  const out = [];
  [[true, 0], [false, GAP]].forEach(([stay, gap]) => {
    const b = list.filter((c) => ready(c) && isStay(c) === stay).map(blk).sort((a, c) => a.s - c.s);
    let prev = null;
    b.forEach((x) => {
      if (prev && x.s < prev.e + gap) out.push(stay ? `${prev.label} and ${x.label} overlap. You cannot book two stays at the same time.` : `${prev.label} and ${x.label} are too close. Leave ${GAP} minutes between activities.`);
      if (!prev || x.e > prev.e) prev = x;
    });
  });
  return out;
}

export default function CustomTrip({ navigation }) {
  const { session, profile, formatMoney } = useAuth();
  const insets = useSafeAreaInsets();
  const scrollRef = useRef(null); const listY = useRef(0); const reqId = useRef(0); const keyRef = useRef('');
  const [step, setStep] = useState(0); const [busy, setBusy] = useState(false); const [feePct, setFeePct] = useState(20);
  // 1 people, then place
  const [adults, setAdults] = useState(1); const [children, setChildren] = useState(0); const people = adults + children;
  const [country, setCountry] = useState(''); const [region, setRegion] = useState(''); const [regions, setRegions] = useState([]); const [mine, setMine] = useState(null);
  const [destination, setDestination] = useState(null);
  // 2 / 3 choose (every item has its own date and time, chosen by the user)
  const [cat, setCat] = useState('all'); const [list, setList] = useState(null); const [listError, setListError] = useState(''); const [total, setTotal] = useState(0); const [page, setPage] = useState(0); const [chosen, setChosen] = useState({}); const [reload, setReload] = useState(0);
  const [editingId, setEditingId] = useState(null); const [originalItem, setOriginalItem] = useState(null); const [editorLoading, setEditorLoading] = useState(false);
  const [safetyItem, setSafetyItem] = useState(null);
  // 5 pickup (last step). Off by default: only used if the user selects it.
  const [mode, setMode] = useState('none'); // none | oneway | return
  const [pickup, setPickup] = useState(null); const [pickupTime, setPickupTime] = useState(''); const [vehicles, setVehicles] = useState([]); const [vid, setVid] = useState(null); const [km, setKm] = useState(null);
  const [pickupDate, setPickupDate] = useState(null); const [returnDate, setReturnDate] = useState(null); const [returnTime, setReturnTime] = useState(''); const [returnKm, setReturnKm] = useState(null);
  const accountEmail = session?.user?.email || session?.user?.user_metadata?.email || '';
  const [contactEmail, setContactEmail] = useState(accountEmail);
  const bookingEmail = accountEmail || contactEmail.trim();
  // phone is only asked when the profile has no phone number
  const hasProfilePhone = !!profile?.phone;
  const [phone, setPhone] = useState('');
  const phoneForBooking = hasProfilePhone ? profile.phone : phone.trim();

  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const today = ymd(new Date());

  useEffect(() => {
    supabase.from('profiles').select('*').eq('id', session.user.id).maybeSingle().then(({ data }) => { if (data) { setMine({ country: data.country, region: data.region || data.city }); if (data.country) setCountry((c) => c || data.country); } });
    supabase.from('vehicles').select('*').eq('active', true).order('max_passengers').order('id').then(({ data }) => setVehicles(uniq(data)));
    supabase.from('app_settings').select('custom_cancel_fee_percent').eq('id', 1).maybeSingle().then(({ data }) => data && setFeePct(Number(data.custom_cancel_fee_percent ?? 20)));
  }, []);
  useEffect(() => { setRegion(''); if (!country) return setRegions([]);
    supabase.from('country_divisions').select('id,name, countries!inner(name)').eq('countries.name', country).eq('active', true).order('name').order('id').then(({ data }) => setRegions(uniq(data))); }, [country]);

  useEffect(() => {
    if (!destination?.parts?.length || destination.country !== country || !regions.length) return;
    const match = matchRegion(destination.parts, regions.map((r) => r.name));
    if (match) setRegion(match);
  }, [destination, country, regions]);

  // load one page of listings (filters change -> back to page 1)
  useEffect(() => {
    if (step !== 1 && step !== 2) return;
    const accommodation = step === 2;
    const key = [step, cat, country, region].join('|');
    if (keyRef.current !== key) { keyRef.current = key; if (page !== 0) { setPage(0); return; } }
    const id = ++reqId.current; setList(null); setListError('');
    const g = CATS[cat];
    const categories = cat === 'all' ? (accommodation ? STAY_CATS : ACTIVITY_CATS) : g.cats;
    let q = supabase.from('listings')
      .select('id,title,category,region,country,location_name,lat,lng,photos,facilities,accommodation_available,rating_avg,rating_count,entrance_fee_free,schedule_type,starts_on,ends_on,event_date,open_time,pickup_times,meeting_point,meeting_point_lat,meeting_point_lng,pickup_from_guest_location,listing_prices(id,kind,label,price,unit,audience,is_optional,is_available,available_units,max_guests)', { count: 'exact' })
      .eq('status', 'approved').is('deleted_at', null).in('category', categories);
    if (g.tour) q = q.eq('schedule_type', 'tour');
    if (accommodation) q = q.or('category.in.(hotel,resort,campsite,airbnb),accommodation_available.eq.true').neq('category', 'attraction');
    if (country) q = q.eq('country', country);
    if (region) q = q.eq('region', region);
    // "id" is the tie-breaker so listings with the same title keep a stable order between pages
    q.order('title').order('id').range(page * PAGE_SIZE, page * PAGE_SIZE + PAGE_SIZE - 1).then(({ data, count, error }) => {
      if (id !== reqId.current) return; // an older request finished late
      if (error) { setList([]); setTotal(0); setListError(error.message); return; }
      setList(uniq((data || []).filter((item) => !accommodation || item.category !== 'attraction'))); setTotal(count || 0);
    });
  }, [step, cat, country, region, page, reload]);

  const goPage = (n) => { setPage(n); scrollRef.current?.scrollTo({ y: Math.max(0, listY.current - 8), animated: true }); };

  const sortKey = (c) => (ready(c) ? ts(c.date, c.time) : Number.MAX_SAFE_INTEGER);
  const items = Object.values(chosen).sort((a, b) => sortKey(a) - sortKey(b));
  // pickup is planned around ALL chosen items: picked up before the earliest, returned after the one that ends last
  const first = items[0];
  const last = items.filter(ready).reduce((m, c) => (!m || blk(c).e > blk(m).e ? c : m), null);
  const pickupDay = pickupDate ? ymd(pickupDate) : '';
  const returnDay = returnDate ? ymd(returnDate) : '';
  const isReturn = mode === 'return';
  const v = vehicles.find((x) => x.id === vid && x.max_passengers >= people);
  const returnPrice = isReturn && v && returnKm != null ? transferPrice(v, returnKm) : 0;
  const tprice = mode !== 'none' && v && km != null ? transferPrice(v, km) + returnPrice : 0;
  const itemsTotal = items.reduce((s, c) => s + lineTotal(c, c.adults, c.children), 0);
  const grand = itemsTotal + tprice;
  const clash = useMemo(() => clashes(items), [chosen]);
  useEffect(() => { setKm(null); setReturnKm(null); }, [mode, pickup?.lat, pickup?.lng, first?.l.id, last?.l.id]);

  const openListing = async (x) => {
    const existing = chosen[x.id];
    if (existing) { setOriginalItem(existing); setEditingId(x.id); return; }
    setOriginalItem(null); setEditingId(x.id); setEditorLoading(true);
    try {
      const [priceResult, listingResult] = await Promise.all([
        supabase.from('listing_prices').select('*').eq('listing_id', x.id),
        supabase.from('listings').select('id,title,category,opening_hours,event_date,schedule_type,starts_on,ends_on,open_time,duration_minutes,pickup_times,meeting_point,meeting_point_lat,meeting_point_lng,pickup_from_guest_location').eq('id', x.id).single(),
      ]);
      if (priceResult.error) throw priceResult.error;
      if (listingResult.error) throw listingResult.error;
      const pr = (priceResult.data || []).filter((price) => price.is_available !== false
        && !(x.category === 'attraction' && price.kind === 'room'));
      const info = listingResult.data;
      const activityOnly = step === 1 && VENUE_CATS.includes(x.category) && x.category !== 'attraction';
      const stay = !activityOnly && (STAY.includes(x.category) || !!x.accommodation_available);
      const options = activityOnly ? [] : mainPrices(x.category, pr, stay);
      const required = activityOnly
        ? pr.filter((p) => !p.is_optional && ['activity', 'facility', 'entrance', 'ticket'].includes(p.kind))
        : [...options.filter((p) => !p.is_optional), ...pr.filter((p) => !p.is_optional && !options.some((option) => option.id === p.id))];
      const adultOption = options.find((p) => p.audience !== 'child');
      const childOption = children > 0 ? options.find((p) => p.audience === 'child') : null;
      const picked = [...required];
      if (!picked.some((p) => p.audience !== 'child') && adultOption) picked.push(adultOption);
      if (childOption && !picked.some((p) => p.audience === 'child')) picked.push(childOption);
      if (!picked.length && options.length) picked.push(options[0]);
      const selectedRoom = picked.find((p) => p.kind === 'room');
      const extras = activityOnly
        ? pr.filter((p) => ['facility', 'activity', 'entrance', 'ticket'].includes(p.kind) && !required.some((item) => item.id === p.id))
        : pr.filter((p) => p.is_optional && ['entrance', 'ticket', 'facility', 'activity'].includes(p.kind) && !options.some((option) => option.id === p.id));
      // Only events / fixed tours have a fixed date + time set by the host. Everything else: the USER chooses date and time.
      const fixedDate = (x.category === 'event' || info.schedule_type === 'one_time') && info.event_date
        ? new Date(info.event_date)
        : info.schedule_type === 'tour' && info.starts_on
          ? new Date(`${info.starts_on}T${(info.open_time || '08:00').slice(0, 5)}:00`)
          : null;
      const slot = fixedDate
        ? { date: ymd(fixedDate), time: `${String(fixedDate.getHours()).padStart(2, '0')}:${String(fixedDate.getMinutes()).padStart(2, '0')}` }
        : { date: '', time: '' };
      setChosen((current) => ({
        ...current,
        [x.id]: {
          l: x, info, options, extras, items: picked, stay, activityOnly,
          date: slot.date, time: slot.time, nights: 1, adults, children,
          roomCount: selectedRoom ? Math.max(1, Math.ceil((adults + children) / (Number(selectedRoom.max_guests) || 1))) : 1,
          fixed: !!fixedDate,
          meetingMode: 'meet',
          meetingPoint: info.meeting_point || x.location_name || x.region || '',
          meetingLat: info.meeting_point_lat ?? null,
          meetingLng: info.meeting_point_lng ?? null,
          pickupPoint: null,
          pickupTime: '',
          meetingTime: '',
        },
      }));
    } catch (error) {
      setEditingId(null); setOriginalItem(null);
      Alert.alert('Could not load booking options', error.message);
    } finally { setEditorLoading(false); }
  };
  const setField = (id, patch) => setChosen((c) => ({ ...c, [id]: { ...c[id], ...patch } }));
  const setItemPeople = (id, field, value) => setChosen((current) => {
    const item = current[id];
    if (!item) return current;
    const count = { adults: item.adults, children: item.children, [field]: value };
    const childOptions = item.options.filter((p) => p.audience === 'child');
    const selected = count.children === 0
      ? item.items.filter((p) => !childOptions.some((option) => option.id === p.id))
      : childOptions.length && !item.items.some((p) => childOptions.some((option) => option.id === p.id))
        ? [...item.items, childOptions[0]]
        : item.items;
    const room = selected.find((price) => price.kind === 'room');
    const roomCount = room ? Math.max(1, Math.ceil((count.adults + count.children) / (Number(room.max_guests) || 1))) : item.roomCount;
    return { ...current, [id]: { ...item, ...count, roomCount, items: selected } };
  });
  const setAdultsCount = (count) => {
    setAdults(count);
    setChosen((current) => Object.fromEntries(Object.entries(current).map(([id, item]) => {
      const adultsForItem = Math.min(item.adults, count);
      const room = item.items.find((price) => price.kind === 'room');
      const roomCount = room ? Math.max(1, Math.ceil((adultsForItem + item.children) / (Number(room.max_guests) || 1))) : item.roomCount;
      return [id, { ...item, adults: adultsForItem, roomCount }];
    })));
  };
  const setChildCount = (count) => {
    setChildren(count);
    setChosen((current) => Object.fromEntries(Object.entries(current).map(([id, c]) => {
      const childOptions = c.options.filter((p) => p.audience === 'child');
      const childrenForItem = Math.min(c.children, count);
      const its = childrenForItem === 0
        ? c.items.filter((p) => !childOptions.some((option) => option.id === p.id))
        : childOptions.length && !c.items.some((p) => childOptions.some((option) => option.id === p.id))
          ? [...c.items, childOptions[0]]
          : c.items;
      const room = its.find((price) => price.kind === 'room');
      const roomCount = room ? Math.max(1, Math.ceil((c.adults + childrenForItem) / (Number(room.max_guests) || 1))) : c.roomCount;
      return [id, { ...c, children: childrenForItem, roomCount, items: its }];
    })));
  };
  const pickPrice = (id, p) => setChosen((current) => {
    const item = current[id];
    if (!item) return current;
    const main = item.options.some((x) => x.id === p.id);
    if (!main) {
      const selected = item.items.some((x) => x.id === p.id);
      return { ...current, [id]: { ...item, items: selected ? item.items.filter((x) => x.id !== p.id) : [...item.items, p] } };
    }
    const its = item.stay
      ? [...item.items.filter((x) => !item.options.some((o) => o.id === x.id)), p]
      : [...item.items.filter((x) => !item.options.some((o) => o.id === x.id) || (x.audience === 'child') !== (p.audience === 'child')), p];
    const roomCount = p.kind === 'room'
      ? Math.max(1, Math.ceil((item.adults + item.children) / (Number(p.max_guests) || 1)))
      : item.roomCount;
    return { ...current, [id]: { ...item, items: its, roomCount } };
  });
  const closeEditor = (save) => {
    if (editingId && !save) setChosen((current) => {
      if (originalItem) return { ...current, [editingId]: originalItem };
      const { [editingId]: removed, ...rest } = current;
      return rest;
    });
    setEditingId(null); setOriginalItem(null); setEditorLoading(false);
  };
  const saveEditor = () => {
    const c = chosen[editingId];
    if (!c) return;
    if (!c.date) return Alert.alert('Choose a date', 'Select the date you want to visit.');
    if (!c.time) return Alert.alert('Choose a time', 'Select the time you want to visit.');
    if (c.activityOnly && !c.items.some((p) => ['activity', 'facility'].includes(p.kind)))
      return Alert.alert('Choose an activity', 'Select at least one activity or facility at this venue.');
    if (!c.items.length && !c.l.entrance_fee_free)
      return Alert.alert('No available options', 'This listing has no available ticket, activity, or room options to book.');
    if (c.stay) {
      const room = c.items.find((p) => p.kind === 'room');
      if (!room) return Alert.alert('Choose a room type', 'Select the room type you want to book.');
      if (c.roomCount * (Number(room.max_guests) || 1) < c.adults + c.children)
        return Alert.alert('Room capacity', 'Choose enough rooms for everyone in your group.');
      if (room.available_units && c.roomCount > Number(room.available_units))
        return Alert.alert('Room availability', `Only ${room.available_units} rooms of this type are listed.`);
    }
    if (['guide', 'activity'].includes(c.l.category) && c.meetingMode === 'pickup' && !c.pickupTime) return Alert.alert('Choose a pickup time', 'Select the time you want to be picked up.');
    closeEditor(true);
  };
  const removeEditingItem = () => {
    setChosen((current) => {
      const { [editingId]: removed, ...rest } = current;
      return rest;
    });
    setEditingId(null); setOriginalItem(null);
  };

  const problems = [...clash];
  items.forEach((c) => {
    if (!ready(c)) { problems.push(`${c.l.title}: choose a date and time.`); return; }
    const p = c.info ? scheduleProblem(c.info, c.date, c.time) : null; if (p) problems.push(`${c.l.title}: ${p}`);
    if (!c.fixed && c.date < today) problems.push(`${c.l.title}: choose a date that is not in the past.`);
    if (['guide', 'activity'].includes(c.l.category) && c.meetingMode === 'pickup' && !c.pickupPoint)
      problems.push(`${c.l.title}: choose your pickup location.`);
    if (['guide', 'activity'].includes(c.l.category) && c.meetingMode === 'pickup' && !c.pickupTime)
      problems.push(`${c.l.title}: choose your pickup time.`);
    if (c.stay) {
      const room = c.items.find((price) => price.kind === 'room');
      if (!room) problems.push(`${c.l.title}: choose a room type.`);
      else if (c.roomCount * (Number(room.max_guests) || 1) < c.adults + c.children)
        problems.push(`${c.l.title}: select enough rooms for everyone.`);
    }
    if (['guide', 'activity'].includes(c.l.category) && c.meetingMode !== 'pickup' && !c.meetingPoint)
      problems.push(`${c.l.title}: choose a meeting point.`);
  });
  const pickupProblems = [];
  if (mode !== 'none') {
    if (!pickup) pickupProblems.push('Choose your pickup place.');
    if (!v) pickupProblems.push('Choose a vehicle that fits your group.');
    if (!pickupDate) pickupProblems.push('Choose your pickup date.');
    if (!pickupTime) pickupProblems.push('Choose your pickup time.');
    if (pickup && v && km == null) pickupProblems.push('Calculating the route, please wait.');
    if (first && (first.l.lat == null || first.l.lng == null)) pickupProblems.push('The first place in your trip needs a map location to calculate pickup transport.');
    if (pickupDate && pickupTime) {
      if (first && ready(first) && ts(pickupDay, pickupTime) >= ts(first.date, first.time)) pickupProblems.push('Pickup must be before your first booking starts.');
      if (new Date(`${pickupDay}T${pickupTime}:00`).getTime() < Date.now() + 3600000) pickupProblems.push('Pickup must be at least 1 hour from now.');
    }
    if (isReturn) {
      if (!last || last.l.lat == null || last.l.lng == null) pickupProblems.push('The last place in your trip needs a map location to calculate return transport.');
      if (!returnDate) pickupProblems.push('Choose your return pickup date.');
      if (!returnTime) pickupProblems.push('Choose your return pickup time.');
      if (returnDate && returnTime) {
        if (last && ready(last) && ts(returnDay, returnTime) < blk(last).e) pickupProblems.push('Return pickup must be after your last booking ends.');
        if (new Date(`${returnDay}T${returnTime}:00`).getTime() < Date.now() + 3600000) pickupProblems.push('Return pickup must be at least 1 hour from now.');
      }
      if (last && pickup && v && returnKm == null) pickupProblems.push('Calculating the return route, please wait.');
    }
  }

  const next = () => {
    if (step === 0 && !country) return Alert.alert('Where do you want to go?', 'Pick a country to find available places.');
    if (step === 2) {
      if (!items.length) return Alert.alert('Add at least one stay, tour or activity');
      if (problems.length) return Alert.alert('Please check', problems.join('\n'));
    }
    if (step === 3 && problems.length) return Alert.alert('Please check', problems.join('\n'));
    if (step === 1) setCat('all');
    setStep((current) => current + 1);
    scrollRef.current?.scrollTo({ y: 0, animated: false });
  };
  const back = () => {
    if (step === 0) navigation.goBack();
    else { if (step === 2) setCat('all'); setStep((current) => current - 1); }
    scrollRef.current?.scrollTo({ y: 0, animated: false });
  };

  const useMine = async () => { const p = await getPosition(); if (!p) return; const i = await reverseInfo(p.lat, p.lng); setPickup({ lat: p.lat, lng: p.lng, label: i.label }); };
  const onMap = async () => { const r = await pickLocation(navigation, 'Choose your pickup location'); if (r) setPickup(r); };
  const onDestinationMap = async () => {
    const r = await pickLocation(navigation, 'Choose your destination');
    if (!r) return;
    const info = await reverseInfo(r.lat, r.lng);
    setDestination({ ...r, label: info.label || r.label, country: info.country, parts: info.parts });
    setRegion('');
    if (info.country) setCountry(info.country);
  };
  const selectCountry = (value) => { setCountry(value); setRegion(''); setDestination(null); };

  const pay = async (payNow = true) => {
    if (!EMAIL.test(bookingEmail)) return Alert.alert('Email address', 'Enter a valid contact email address to continue.');
    if (!hasProfilePhone && !PHONE.test(phone.trim())) return Alert.alert('Phone number', 'Enter a valid phone number to continue.');
    if (problems.length || pickupProblems.length) return Alert.alert('Please check', [...problems, ...pickupProblems].join('\n'));
    setBusy(true); let pkgId = null;
    try {
      for (const c of items) {
        const guests = c.adults + c.children;
        const { data: left, error: availabilityError } = await supabase.rpc('get_availability', { p_listing: c.l.id, p_start: c.date, p_end: endOf(c) });
        if (availabilityError) throw availabilityError;
        if (typeof left === 'number' && left < guests) throw new Error(`${c.l.title} has only ${left} places left for that date.`);
        const room = c.items.find((price) => price.kind === 'room');
        if (room) {
          const roomAvailability = await supabase.rpc('get_price_availability', { p_price: room.id, p_start: c.date, p_end: endOf(c) });
          if (roomAvailability.error) throw roomAvailability.error;
          if (typeof roomAvailability.data === 'number' && roomAvailability.data < c.roomCount)
            throw new Error(`${room.label} has only ${roomAvailability.data} rooms available for those dates.`);
        }
      }
      // the package runs from the earliest item to the latest one (or the return day if later)
      const tripStart = items.map((c) => c.date).sort()[0];
      let tripEnd = items.map(endOf).sort().pop();
      if (isReturn && returnDay > tripEnd) tripEnd = returnDay;
      const pickAt = mode !== 'none' ? new Date(`${pickupDay}T${pickupTime}:00`).toISOString() : null;
      const r = await supabase.from('trip_packages').insert({ user_id: session.user.id, is_custom: true, people, adults, children, start_date: tripStart, end_date: tripEnd, trip_type: mode === 'none' ? null : mode,
        pickup_location: pickup?.label || null, pickup_lat: pickup?.lat || null, pickup_lng: pickup?.lng || null, pickup_time: pickAt,
        dropoff_location: isReturn ? pickup?.label || null : null, dropoff_lat: isReturn ? pickup?.lat || null : null, dropoff_lng: isReturn ? pickup?.lng || null : null,
        return_date: isReturn ? returnDay : null, return_time: isReturn ? returnTime + ':00' : null,
        contact_phone: phoneForBooking, contact_email: bookingEmail, vehicle_id: mode !== 'none' ? v.id : null,
        pickup_people: mode !== 'none' ? people : null, distance_km: mode !== 'none' ? km : null, transfer_price: tprice, total: grand }).select().single();
      if (r.error) throw r.error; pkgId = r.data.id;
      for (const c of items) {
        const guests = c.adults + c.children;
        const total = lineTotal(c, c.adults, c.children); const stay = isStay(c);
        const b = await supabase.from('bookings').insert({ user_id: session.user.id, listing_id: c.l.id, package_id: pkgId, guests, start_date: c.date, end_date: endOf(c),
          adults: c.adults, children: c.children, nights: stay || c.nights > 1 ? c.nights : 1,
          contact_phone: phoneForBooking, contact_email: bookingEmail, trip_type: mode === 'none' ? null : mode,
          pickup_location: c.meetingMode === 'pickup' ? c.pickupPoint?.label || null : (c.meetingPoint || null),
          pickup_lat: c.meetingMode === 'pickup' ? c.pickupPoint?.lat ?? null : c.meetingLat,
          pickup_lng: c.meetingMode === 'pickup' ? c.pickupPoint?.lng ?? null : c.meetingLng,
          pickup_time: c.meetingMode === 'pickup' ? (c.pickupTime || c.time) + ':00' : c.time + ':00',
          start_time: c.meetingMode === 'pickup' ? (c.pickupTime || c.time) + ':00' : (c.meetingTime || c.time) + ':00',
          meeting_point: c.meetingMode === 'pickup' ? (c.pickupPoint?.label || null) : c.meetingPoint,
          return_date: isReturn ? returnDay : null, return_time: isReturn ? returnTime + ':00' : null, subtotal: total, total }).select().single();
        if (b.error) throw b.error;
        if (c.items.length) {
          const bi = await supabase.from('booking_items').insert(c.items.map((p) => {
            const quantity = priceQuantity(p, c.adults, c.children, selectedPriceOptions(c, p), c.roomCount);
            return { booking_id: b.data.id, price_id: p.id, label: p.label, quantity, unit_price: p.price,
              amount: Number(p.price) * quantity * (isDaily(p) ? c.nights : 1) };
          }));
          if (bi.error) throw bi.error;
        }
      }
      if (!payNow) {
        Alert.alert('Trip saved', 'Your custom trip is pending payment. You can find it under My Trips → Pending.');
        navigation.popToTop();
        navigation.navigate('Tabs', { screen: 'Trips', params: { tab: 'pending', ts: Date.now() } });
        return;
      }
      // the whole total (items + transport) goes to the payment screen (Paystack).
      // expectedTotal lets the server check that Paystack charges exactly this amount.
      choosePayment(navigation, { purpose: 'package', packageId: pkgId, expectedTotal: grand });
    } catch (e) {
      if (pkgId) { await supabase.from('bookings').delete().eq('package_id', pkgId); await supabase.from('trip_packages').delete().eq('id', pkgId); }
      Alert.alert('Could not book', e.message);
    } finally { setBusy(false); }
  };

  const optLabel = (p) => `${p.label && p.label !== p.kind ? p.label : p.audience}${p.label && p.label !== p.kind ? ` · ${p.audience}` : ''} · ${Number(p.price) === 0 ? 'Free' : formatMoney(p.price)}${UNIT_TXT[p.unit] || ''}`;
  const editorItem = editingId ? chosen[editingId] : null;

  return (
    <View style={{ flex: 1, backgroundColor: '#F6F7F5' }}>
    <ScrollView ref={scrollRef} keyboardShouldPersistTaps="handled" style={{ backgroundColor: '#F6F7F5' }} contentContainerStyle={{ paddingBottom: 150 }}>
      <View style={{ backgroundColor: C.primary, padding: 18, paddingTop: 22, paddingBottom: 26, borderBottomLeftRadius: 28, borderBottomRightRadius: 28 }}>
        <Text style={{ color: '#fff', fontSize: 24, fontWeight: '800' }}>Plan your trip</Text>
        <Text style={{ color: '#fff', opacity: 0.85, marginTop: 4 }}>Choose who is travelling, then your accommodation, tours and activities. You pick the date and time of each one.</Text>
        <View style={{ flexDirection: 'row', marginTop: 16 }}>
          {STEPS.map((s, i) => (<View key={s} style={{ flex: 1, alignItems: 'center' }}>
            <View style={{ height: 4, alignSelf: 'stretch', borderRadius: 2, marginHorizontal: 3, backgroundColor: i <= step ? '#fff' : 'rgba(255,255,255,0.3)' }} />
            <Text style={{ color: '#fff', fontSize: 11, marginTop: 4, fontWeight: i === step ? '800' : '400', opacity: i <= step ? 1 : 0.6 }}>{i + 1}. {s}</Text></View>))}
        </View>
      </View>

      <View style={{ padding: 12 }}>
        {/* ---------------- STEP 1: PEOPLE, THEN PLACE ---------------- */}
        {step === 0 && <>
          <Text style={{ fontSize: 18, fontWeight: '800', marginTop: 8 }}>Who is travelling?</Text>
          <Card style={{ marginHorizontal: 0, marginTop: 8 }}>
            <Text style={{ fontWeight: '800', marginBottom: 6 }}>Number of people</Text>
            <Stepper label="Adults" value={adults} onChange={setAdultsCount} min={1} max={500} />
            <Stepper label="Children" value={children} onChange={setChildCount} min={0} max={500} />
            <Muted>{people} {people === 1 ? 'person' : 'people'}{region ? ` · ${region}` : ''}{country ? `, ${country}` : ''}</Muted>
          </Card>

          <Text style={{ fontSize: 18, fontWeight: '800', marginTop: 16 }}>Where do you want to go?</Text>
          {mine?.country ? <Card onPress={() => { selectCountry(mine.country); if (mine.region) setRegion(mine.region); }} style={{ marginHorizontal: 0, backgroundColor: '#EAF3EE' }}>
            <Text style={{ fontWeight: '800' }}>⭐ Suggested for you</Text><Muted>{mine.region ? `${mine.region}, ` : ''}{mine.country} (from your profile). Tap to use.</Muted></Card> : null}
          <Label>Country</Label><CountryPicker value={country} onChange={selectCountry} />
          <View style={{ flexDirection: 'row', marginTop: 4 }}>
            <Btn style={{ flex: 1 }} kind="ghost" title="🗺️ Choose a place on the map" onPress={onDestinationMap} />
          </View>
          {destination && <Card style={{ marginHorizontal: 0, backgroundColor: '#EAF3EE' }}>
            <Text style={{ fontWeight: '700' }}>📍 Map destination</Text><Muted>{destination.label}{destination.country ? ` · ${destination.country}` : ''}</Muted>
          </Card>}
          {regions.length > 0 && <><Label>Region (optional)</Label>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap' }}>
              <View style={{ marginBottom: 6 }}><Chip label="All regions" active={!region} onPress={() => setRegion('')} /></View>
              {regions.map((r) => <View key={r.id} style={{ marginBottom: 6 }}><Chip label={r.name} active={region === r.name} onPress={() => setRegion(r.name)} /></View>)}
            </View></>}
        </>}

        {/* ---------------- STEP 2/3: ACTIVITIES AND ACCOMMODATION ---------------- */}
        {(step === 1 || step === 2) && <>
          <View onLayout={(e) => { listY.current = e.nativeEvent.layout.y; }}>
            <Text style={{ fontSize: 18, fontWeight: '800', marginTop: 8 }}>{step === 1 ? 'Activities, guided trips & facilities' : 'Accommodation'}</Text>
            <Muted>{step === 1
              ? `${people} ${people === 1 ? 'person' : 'people'}. Choose activities, tours, and on-site facilities. You choose the date and time of each one.`
              : 'Choose a hotel, resort, campsite, or Airbnb. You choose the date and number of nights.'}</Muted>
            <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ marginTop: 8, marginBottom: 4 }}>
              {(step === 1 ? ['all', 'activity', 'attraction', 'guide', 'event', 'tour', 'hotel', 'resort', 'campsite'] : ['all', 'hotel', 'resort', 'campsite', 'airbnb'])
                .map((k) => <Chip key={k} label={k === 'all' ? (step === 1 ? 'All activities' : 'All accommodation') : CATS[k].label} active={cat === k} onPress={() => { setCat(k); setPage(0); }} />)}
            </ScrollView>
            {list !== null && <Muted style={{ marginBottom: 4 }}>{total} {total === 1 ? 'place' : 'places'} found</Muted>}
          </View>

          {list === null ? <Loader /> : listError ? <Card style={{ marginHorizontal: 0 }}><Muted>{listError}</Muted><Btn kind="ghost" title="Try again" onPress={() => setReload((n) => n + 1)} /></Card> : !list.length ? <Muted style={{ textAlign: 'center', margin: 24 }}>Nothing here yet. Try another region or category.</Muted> :
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between' }}>{list.map((x) => { const c = chosen[x.id]; const from = cardFrom(x); const cover = x.photos?.[0] || null; return (
              <Card key={x.id} style={{ width: '49%', marginHorizontal: 0, padding: 0, overflow: 'hidden', borderWidth: 2, borderColor: c ? C.primary : '#E5E7EB', backgroundColor: c ? '#F3F9F5' : '#fff' }}>
                <TouchableOpacity activeOpacity={0.85} onPress={() => openListing(x)}>
                <View>
                  <Img uri={cover} category={x.category} style={{ height: 105 }} />
                  <View style={{ position: 'absolute', left: 10, top: 10, backgroundColor: 'rgba(16,34,46,0.78)', borderRadius: 12, paddingHorizontal: 10, paddingVertical: 4 }}>
                    <Text style={{ color: '#fff', fontSize: 12, fontWeight: '700' }}>{CAT_BADGE[x.category] || x.category}</Text></View>
                  <View style={{ position: 'absolute', right: 10, top: 10, width: 28, height: 28, borderRadius: 14, backgroundColor: c ? C.primary : 'rgba(255,255,255,0.9)', alignItems: 'center', justifyContent: 'center' }}>
                    <Text style={{ color: c ? '#fff' : C.muted, fontWeight: '800' }}>{c ? '✓' : '+'}</Text></View>
                </View>
                <View style={{ padding: 12 }}>
                  <Text numberOfLines={2} style={{ fontWeight: '800', fontSize: 15 }}>{x.title}</Text>
                  <Muted numberOfLines={2}>📍 {x.location_name || x.region}, {x.country}</Muted>
                  <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginTop: 6 }}>
                    <Text style={{ color: C.muted }}>⭐ {Number(x.rating_avg || 0).toFixed(1)} ({x.rating_count || 0})</Text>
                    <Text style={{ fontWeight: '800', color: C.primary }}>{x.entrance_fee_free || from === 0 ? 'Free' : from != null ? `From ${formatMoney(from)}${(STAY.includes(x.category) || x.accommodation_available) ? ' / night' : ''}` : 'On request'}</Text>
                  </View>
                    {!!x.accommodation_available && x.category !== 'attraction' && !STAY.includes(x.category) && <Muted>🛏️ Accommodation available at this place</Muted>}
                    {!!x.facilities?.length && <Muted numberOfLines={2}>Amenities: {x.facilities.join(' · ')}</Muted>}
                  {c && ready(c) && <View style={{ marginTop: 8, paddingTop: 8, borderTopWidth: 1, borderTopColor: '#E5E7EB' }}>
                    <Text style={{ fontWeight: '700', color: C.primary }}>✓ Added · {c.adults} adults{c.children ? ` + ${c.children} children` : ''}</Text>
                    <Muted>{c.date} · {c.time}{lengthTxt(c)}</Muted>
                    <Text style={{ fontWeight: '800', marginTop: 4 }}>{formatMoney(lineTotal(c, c.adults, c.children))} · Tap to edit</Text>
                  </View>}
                </View>
                </TouchableOpacity>
                <TouchableOpacity onPress={() => setSafetyItem(x)} style={{ flexDirection: 'row', alignItems: 'center', paddingHorizontal: 12, paddingVertical: 9, borderTopWidth: 1, borderTopColor: '#E5E7EB' }}>
                  <Ionicons name="shield-checkmark-outline" size={17} color={C.primary} />
                  <Text style={{ color: C.primary, fontWeight: '700', marginLeft: 6 }}>Safety & visit info</Text>
                </TouchableOpacity>
              </Card>); })}</View>}

          {/* pagination */}
          {total > PAGE_SIZE && <View style={{ flexDirection: 'row', alignItems: 'center', marginVertical: 10 }}>
            <Btn style={{ flex: 1 }} kind="ghost" title="← Previous" disabled={page === 0 || list === null} onPress={() => goPage(page - 1)} />
            <View style={{ paddingHorizontal: 12, alignItems: 'center' }}>
              <Text style={{ fontWeight: '800' }}>Page {page + 1} of {totalPages}</Text></View>
            <Btn style={{ flex: 1 }} kind="ghost" title="Next →" disabled={page + 1 >= totalPages || list === null} onPress={() => goPage(page + 1)} />
          </View>}

          {items.length > 0 && <Card style={{ marginHorizontal: 0, backgroundColor: '#EAF3EE' }}>
            <Text style={{ fontWeight: '800' }}>Your list ({items.length})</Text>
            {items.filter(ready).map((c) => <Muted key={c.l.id}>{c.date} {c.time} · {c.l.title} · {c.adults} adults{c.children ? ` + ${c.children} children` : ''}{lengthTxt(c)}</Muted>)}
            <Text style={{ fontWeight: '800', marginTop: 4 }}>Total so far: {formatMoney(itemsTotal)}</Text>
            <Muted>Pickup and return transport are chosen at the end, after you have picked everything.</Muted>
          </Card>}
          {problems.map((p, i) => <Text key={i} style={{ color: C.danger, fontWeight: '700', marginTop: 4 }}>⚠️ {p}</Text>)}
        </>}

        {/* ---------------- STEP 4: REVIEW ---------------- */}
        {step === 3 && <>
          <Text style={{ fontSize: 18, fontWeight: '800', marginTop: 8 }}>Review your trip</Text>
          <Muted>{adults} adults{children ? ` · ${children} children` : ''} · {people} {people === 1 ? 'person' : 'people'}</Muted>
          {items.map((c) => <Card key={c.l.id} style={{ marginHorizontal: 0 }}><View style={{ flexDirection: 'row' }}>
            <View style={{ flex: 1 }}><Text style={{ fontWeight: '700' }}>{c.l.title}</Text><Muted>{CAT_BADGE[c.l.category] || c.l.category} · {c.date} · {c.time}{lengthTxt(c)}</Muted>
              <Muted>{c.adults} adults{c.children ? ` · ${c.children} children` : ''}</Muted>
              {c.items.map((p) => <Muted key={p.id}>{p.label} · {p.audience}</Muted>)}</View>
            <Text style={{ fontWeight: '800' }}>{formatMoney(lineTotal(c, c.adults, c.children))}</Text></View></Card>)}
          <Card style={{ marginHorizontal: 0, backgroundColor: '#FFF8E6' }}>
            <Text style={{ fontWeight: '800' }}>About cancelling</Text>
            <Muted>The whole booking cannot be cancelled. You can cancel single items later in My trips; a {feePct}% cancellation fee applies to each item you cancel.</Muted></Card>
          <Text style={{ fontWeight: '800', marginTop: 4 }}>Items total: {formatMoney(itemsTotal)}</Text>
          <Muted>Next you can add optional pickup and return transport.</Muted>
          {problems.map((p, i) => <Text key={i} style={{ color: C.danger, fontWeight: '700', marginTop: 4 }}>⚠️ {p}</Text>)}
        </>}

        {/* ---------------- STEP 5: PICKUP (LAST) + PAY ---------------- */}
        {step === 4 && <>
          <Text style={{ fontSize: 18, fontWeight: '800', marginTop: 8 }}>Do you need transport?</Text>
          <Muted>Transport is optional and off unless you select it. You are picked up before your first booking and, if you want, returned after your last one.</Muted>
          {[['none', '🚶 No pickup', 'I will get there myself'], ['oneway', '🚐 Pickup only', 'Pick me up before my first booking'], ['return', '🚐 Pickup and return', 'Return after your last booking to your pickup place']].map(([k, t, s]) => (
            <Card key={k} onPress={() => setMode(k)} style={{ marginHorizontal: 0, borderWidth: 2, borderColor: mode === k ? C.primary : '#E5E7EB' }}><Text style={{ fontWeight: '800' }}>{t}</Text><Muted>{s}</Muted></Card>))}
          {mode !== 'none' && <>
            <Label>Where should we pick you up?</Label>
            <View style={{ flexDirection: 'row' }}>
              <Btn style={{ flex: 1, marginRight: 4 }} kind="ghost" title="📍 My location" onPress={useMine} />
              <Btn style={{ flex: 1, marginLeft: 4 }} kind="ghost" title="🗺️ Search / map" onPress={onMap} />
            </View>
            {pickup ? <Muted>📍 {pickup.label}</Muted> : null}
            <Label>Pickup date and time</Label>
            <View style={{ flexDirection: 'row', alignItems: 'center' }}>
              <DateField style={{ flex: 1, marginRight: 8 }} value={pickupDate}
                minimumDate={new Date()} maximumDate={first && ready(first) ? new Date(`${first.date}T23:00:00`) : undefined} onChange={setPickupDate} />
              <TimeField value={pickupTime} onChange={setPickupTime} />
            </View>
            <RoutePreview from={pickup} to={first && first.l.lat != null && first.l.lng != null ? { lat: first.l.lat, lng: first.l.lng } : null} onKm={setKm} />
            {isReturn && <>
              <Label>Return pickup date and time</Label>
              <View style={{ flexDirection: 'row', alignItems: 'center' }}>
                <DateField style={{ flex: 1, marginRight: 8 }} value={returnDate}
                  minimumDate={new Date(`${last && ready(last) ? endOf(last) : today}T00:00:00`)} onChange={setReturnDate} />
                <TimeField value={returnTime} onChange={setReturnTime} />
              </View>
              {last?.l.lat != null && last?.l.lng != null && pickup && <RoutePreview from={{ lat: last.l.lat, lng: last.l.lng }} to={pickup} onKm={setReturnKm} />}
            </>}
            <Label>Vehicle</Label>
            {vehicles.map((x) => { const fits = x.max_passengers >= people; const price = km != null && (!isReturn || returnKm != null) ? transferPrice(x, km) + (isReturn ? transferPrice(x, returnKm) : 0) : null; return (
              <Card key={x.id} onPress={() => fits && setVid(x.id)} style={{ marginHorizontal: 0, opacity: fits ? 1 : 0.4, borderWidth: 2, borderColor: vid === x.id ? C.primary : '#E5E7EB', flexDirection: 'row', alignItems: 'center' }}>
                <View style={{ flex: 1 }}><Text style={{ fontWeight: '800' }}>{x.name}</Text><Muted>Up to {x.max_passengers} passengers</Muted></View>
                <Text style={{ fontWeight: '800', color: C.primary }}>{price != null ? formatMoney(price) : '—'}</Text></Card>); })}
            {pickupDay && pickupTime ? <Muted>{isReturn && returnDay && returnTime ? `Pickup: ${pickupDay} ${pickupTime} · Return: ${returnDay} ${returnTime}` : `Pickup: ${pickupDay} ${pickupTime}`}</Muted> : null}
            {pickupProblems.map((p, i) => <Text key={i} style={{ color: C.danger, fontWeight: '700', marginTop: 4 }}>⚠️ {p}</Text>)}
          </>}

          <Card style={{ marginHorizontal: 0, marginTop: 12 }}>
            <Text style={{ fontWeight: '800' }}>Booking contact</Text>
            <Muted>Your booking details will be saved with this email address.</Muted>
            {accountEmail
              ? <Muted>{accountEmail}</Muted>
              : <><Label>Contact email</Label><Input value={contactEmail} onChangeText={setContactEmail} placeholder="name@example.com" autoCapitalize="none" autoCorrect={false} keyboardType="email-address" /></>}
            {!hasProfilePhone && <>
              <Label>Phone number</Label>
              <Muted>Your profile has no phone number. Enter one so hosts can reach you.</Muted>
              <Input value={phone} onChangeText={setPhone} placeholder="+254 700 000 000" keyboardType="phone-pad" autoCorrect={false} />
            </>}
          </Card>

          <Card style={{ marginHorizontal: 0, backgroundColor: '#EAF3EE' }}>
            <Text style={{ fontWeight: '800' }}>Total</Text>
            <Muted>Stays, tours & activities: {formatMoney(itemsTotal)}</Muted>
            {mode !== 'none' && <Muted>🚐 {isReturn ? 'Pickup and return' : 'Pickup only'}{v ? ` · ${v.name}` : ''}: {formatMoney(tprice)}</Muted>}
            <Text style={{ color: C.primary, fontSize: 22, fontWeight: '800', marginTop: 4 }}>{formatMoney(grand)}</Text>
            <Muted>This is exactly the amount you will pay. Tap Pay to continue to secure payment.</Muted>
          </Card>
        </>}
      </View>
    </ScrollView>
    <View style={{ position: 'absolute', left: 0, right: 0, bottom: 0, backgroundColor: '#fff', borderTopWidth: 1, borderTopColor: C.border,
      paddingTop: 10, paddingHorizontal: 14, paddingBottom: Math.max(insets.bottom, 12), elevation: 16, shadowColor: '#000', shadowOpacity: 0.08, shadowRadius: 8, shadowOffset: { width: 0, height: -2 } }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', marginBottom: 6 }}>
        <View style={{ flex: 1 }}>
          <Muted>{people} {people === 1 ? 'person' : 'people'} · {items.length} selected</Muted>
          <Text style={{ color: C.primary, fontSize: 20, fontWeight: '800' }}>{formatMoney(step >= 3 ? grand : itemsTotal)}</Text>
        </View>
      </View>
      <View style={{ flexDirection: 'row' }}>
        <Btn style={{ flex: 1, marginHorizontal: 4, marginVertical: 0 }} kind="ghost" title="Back" onPress={back} disabled={busy} />
        <Btn style={{ flex: 1, marginHorizontal: 4, marginVertical: 0 }} title={step === 4 ? (busy ? 'Please wait…' : `Pay ${formatMoney(grand)}`) : 'Continue'}
          onPress={step === 4 ? pay : next} disabled={busy} />
      </View>
      {step === 4 && <Btn kind="ghost" title="Pay later (saved in My Trips)" onPress={() => pay(false)} disabled={busy} />}
    </View>
    <Modal visible={!!editingId} animationType="slide" transparent onRequestClose={() => { if (!editorLoading) closeEditor(false); }}>
      <View style={{ flex: 1, justifyContent: 'flex-end', backgroundColor: 'rgba(0,0,0,0.38)' }}>
        <View style={{ maxHeight: '92%', backgroundColor: '#F6F7F5', borderTopLeftRadius: 22, borderTopRightRadius: 22, overflow: 'hidden' }}>
          <View style={{ backgroundColor: '#fff', paddingHorizontal: 18, paddingVertical: 14, borderBottomWidth: 1, borderBottomColor: C.border, flexDirection: 'row', alignItems: 'center' }}>
            <Text style={{ flex: 1, fontSize: 18, fontWeight: '800' }}>{editorItem?.l.title || 'Choose booking details'}</Text>
            <TouchableOpacity disabled={editorLoading} onPress={() => closeEditor(false)}><Text style={{ color: C.primary, fontWeight: '800', padding: 6 }}>Close</Text></TouchableOpacity>
          </View>
          {editorLoading || !editorItem ? <ActivityIndicator color={C.primary} size="large" style={{ margin: 40 }} /> : <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={{ padding: 12, paddingBottom: 20 }}>
            <Muted>{CAT_BADGE[editorItem.l.category] || editorItem.l.category} · {editorItem.l.location_name || editorItem.l.region}, {editorItem.l.country}</Muted>
            {!!editorItem.l.facilities?.length && <Muted style={{ marginTop: 4 }}>Amenities: {editorItem.l.facilities.join(' · ')}</Muted>}
            <Card style={{ marginHorizontal: 0 }}>
              <Text style={{ fontWeight: '800' }}>People, date and time for this booking</Text>
              <Stepper label="Adults" value={editorItem.adults} onChange={(n) => setItemPeople(editingId, 'adults', n)} min={1} max={adults} />
              <Stepper label="Children" value={editorItem.children} onChange={(n) => setItemPeople(editingId, 'children', n)} min={0} max={children} />
              <Label>Visit date (required)</Label>
              <DateField value={editorItem.date ? new Date(`${editorItem.date}T12:00:00`) : null} disabled={editorItem.fixed} suffix={editorItem.fixed ? ' (fixed date)' : ''}
                minimumDate={new Date()} onChange={(d) => setField(editingId, { date: ymd(d) })} />
              <Label>Visit time (required)</Label>
              <View style={{ flexDirection: 'row', alignItems: 'center' }}>
                {editorItem.fixed ? <Text style={{ fontWeight: '700' }}>Fixed time · {editorItem.time}</Text> : <TimeField value={editorItem.time} onChange={(t) => setField(editingId, { time: t })} />}
              </View>
              {editorItem.stay && <>
                <Stepper label="Nights" value={editorItem.nights} onChange={(n) => setField(editingId, { nights: n })} min={1} max={30} />
                <Label>Final booked night</Label>
                <DateField
                  value={editorItem.date ? new Date(`${endOf(editorItem)}T12:00:00`) : null}
                  disabled={!editorItem.date}
                  minimumDate={editorItem.date ? new Date(`${editorItem.date}T12:00:00`) : new Date()}
                  onChange={(d) => setField(editingId, { nights: Math.max(1, Math.round((d.getTime() - new Date(`${editorItem.date}T12:00:00`).getTime()) / 86400000) + 1) })}
                />
                {editorItem.items.find((price) => price.kind === 'room') && <Stepper
                  label="Rooms"
                  value={editorItem.roomCount}
                  onChange={(n) => setField(editingId, { roomCount: n })}
                  min={1}
                  max={Number(editorItem.items.find((price) => price.kind === 'room').available_units) || 99}
                />}
              </>}
            </Card>
            {['guide', 'activity'].includes(editorItem.l.category) && <Card style={{ marginHorizontal: 0 }}>
              <Text style={{ fontWeight: '800', marginBottom: 6 }}>Meeting point and time</Text>
              <View style={{ flexDirection: 'row', flexWrap: 'wrap' }}>
                <Chip label="Meet at host point" active={editorItem.meetingMode !== 'pickup'} onPress={() => setField(editingId, { meetingMode: 'meet' })} />
                {editorItem.info?.pickup_from_guest_location && <Chip label="Pickup from my location" active={editorItem.meetingMode === 'pickup'} onPress={() => setField(editingId, { meetingMode: 'pickup' })} />}
              </View>
              {editorItem.meetingMode !== 'pickup'
                ? <>
                  <Muted style={{ marginTop: 6 }}>📍 {editorItem.meetingPoint || 'Meet at the location shown by the host'}</Muted>
                  {editorItem.fixed
                    ? <Muted>Fixed meeting time · {editorItem.meetingTime || editorItem.time}</Muted>
                    : <TimeField label="Meeting time" value={editorItem.meetingTime || editorItem.time} onChange={(t) => setField(editingId, { meetingTime: t })} />}
                </>
                : <>
                  <Btn kind="ghost" title="📍 Choose my pickup location on the map" onPress={async () => {
                    const r = await pickLocation(navigation, 'Choose your pickup location');
                    if (r) setField(editingId, { pickupPoint: r });
                  }} />
                  {editorItem.pickupPoint ? <Muted>📍 {editorItem.pickupPoint.label}</Muted> : <Muted>Choose the exact pickup point.</Muted>}
                  {editorItem.info?.pickup_times?.length
                    ? <View style={{ flexDirection: 'row', flexWrap: 'wrap', marginTop: 6 }}>{editorItem.info.pickup_times.map((t) => <Chip key={t} label={`🕒 ${t}`} active={editorItem.pickupTime === t} onPress={() => setField(editingId, { pickupTime: t })} />)}</View>
                    : <TimeField label="Pickup time" value={editorItem.pickupTime} onChange={(t) => setField(editingId, { pickupTime: t })} />}
                </>}
            </Card>}
            {!!editorItem.options?.length && <Card style={{ marginHorizontal: 0 }}>
              <Text style={{ fontWeight: '800', marginBottom: 6 }}>{editorItem.stay ? 'Choose a room or stay option' : 'Choose the ticket or activity price'}</Text>
              <View style={{ flexDirection: 'row', flexWrap: 'wrap' }}>
                {editorItem.options.map((p) => <View key={p.id} style={{ marginBottom: 6 }}><Chip label={`${optLabel(p)}${p.kind === 'room' ? ` · ${p.max_guests || 1} guests/room · ${p.available_units ?? 'unlimited'} available` : ''}`} active={editorItem.items.some((i) => i.id === p.id)} onPress={() => pickPrice(editingId, p)} /></View>)}
              </View>
            </Card>}
            {!!editorItem.extras?.length && <Card style={{ marginHorizontal: 0 }}>
              <Text style={{ fontWeight: '800', marginBottom: 6 }}>On-site facilities and activities</Text>
              <View style={{ flexDirection: 'row', flexWrap: 'wrap' }}>
                {editorItem.extras.map((p) => <View key={p.id} style={{ marginBottom: 6 }}><Chip label={`${editorItem.items.some((i) => i.id === p.id) ? '✓ ' : '+ '}${optLabel(p)}`} active={editorItem.items.some((i) => i.id === p.id)} onPress={() => pickPrice(editingId, p)} /></View>)}
              </View>
              {editorItem.items.filter((p) => editorItem.extras.some((extra) => extra.id === p.id) && p.description).map((p) => <Muted key={`detail-${p.id}`}>{p.label}: {p.description}</Muted>)}
            </Card>}
            <Card style={{ marginHorizontal: 0, backgroundColor: '#EAF3EE' }}>
              <Text style={{ fontWeight: '800' }}>Booking total</Text>
              <Text style={{ color: C.primary, fontSize: 22, fontWeight: '800', marginTop: 4 }}>{formatMoney(lineTotal(editorItem, editorItem.adults, editorItem.children))}</Text>
              <Muted>{editorItem.adults} adults{editorItem.children ? ` + ${editorItem.children} children` : ''}</Muted>
            </Card>
          </ScrollView>}
          <View style={{ flexDirection: 'row', backgroundColor: '#fff', borderTopWidth: 1, borderTopColor: C.border, padding: 12 }}>
            {editorItem && <Btn style={{ flex: 1, marginHorizontal: 4, marginVertical: 0 }} kind="ghost" title="Remove" onPress={removeEditingItem} />}
            <Btn style={{ flex: 1, marginHorizontal: 4, marginVertical: 0 }} kind="ghost" title="Cancel" onPress={() => closeEditor(false)} disabled={editorLoading} />
            <Btn style={{ flex: 1, marginHorizontal: 4, marginVertical: 0 }} title={originalItem ? 'Save changes' : 'Add to trip'} onPress={saveEditor} disabled={!editorItem || editorLoading} />
          </View>
        </View>
      </View>
    </Modal>
    <Modal visible={!!safetyItem} animationType="fade" transparent onRequestClose={() => setSafetyItem(null)}>
      <View style={{ flex: 1, justifyContent: 'center', padding: 20, backgroundColor: 'rgba(0,0,0,0.42)' }}>
        <View style={{ maxHeight: '80%', backgroundColor: '#fff', borderRadius: 18, overflow: 'hidden' }}>
          <View style={{ flexDirection: 'row', alignItems: 'center', padding: 16, borderBottomWidth: 1, borderBottomColor: C.border }}>
            <Ionicons name="shield-checkmark-outline" size={22} color={C.primary} />
            <Text style={{ flex: 1, fontSize: 18, fontWeight: '800', marginLeft: 8 }}>Safety & visit info</Text>
            <TouchableOpacity onPress={() => setSafetyItem(null)}><Text style={{ color: C.primary, fontWeight: '800', padding: 6 }}>Close</Text></TouchableOpacity>
          </View>
          {safetyItem && <ScrollView contentContainerStyle={{ padding: 16 }}>
            <Text style={{ fontWeight: '800', fontSize: 16 }}>{safetyItem.title}</Text>
            <Muted style={{ marginTop: 3 }}>{safetyItem.location_name || safetyItem.region}{safetyItem.country ? `, ${safetyItem.country}` : ''}</Muted>
            <Text style={{ fontWeight: '800', marginTop: 16, marginBottom: 6 }}>
              {STAY.includes(safetyItem.category) || safetyItem.accommodation_available ? 'Accommodation' : 'Activity'}
            </Text>
            {(STAY.includes(safetyItem.category) || safetyItem.accommodation_available ? SAFETY_NOTES.accommodation : SAFETY_NOTES.activity)
              .map((note) => <Muted key={note} style={{ marginBottom: 7 }}>• {note}</Muted>)}
            <Text style={{ fontWeight: '800', marginTop: 12, marginBottom: 6 }}>Facilities</Text>
            <Muted>{safetyItem.facilities?.length ? safetyItem.facilities.join(' · ') : 'Ask the provider which facilities are available during your visit.'}</Muted>
            {SAFETY_NOTES.facility.map((note) => <Muted key={note} style={{ marginTop: 7 }}>• {note}</Muted>)}
            <Muted style={{ marginTop: 16 }}>General reminders only; this place has not been safety-verified, and no safe zone is marked on the map. Contact the provider for current information.</Muted>
          </ScrollView>}
        </View>
      </View>
    </Modal>
  </View>
  );
}