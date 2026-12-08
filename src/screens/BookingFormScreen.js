import React, { useEffect, useState } from 'react';
import { ScrollView, Text, Alert, View, TouchableOpacity, Modal, ActivityIndicator } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { supabase } from '../lib/supabase';
import { useAuth } from '../lib/AuthContext';
import { Btn, Card, Input, Label, Muted, Stepper, Loader, Chip } from '../components/ui';
import { Skel } from '../components/Skeleton';
import TimeField from '../components/TimeField';
import DateField from '../components/DateField';
import PickupTimeField from '../components/PickupTimeField';
import RoutePreview from '../components/RoutePreview';
import Img from '../components/Img';
import { getPosition, reverseInfo } from '../lib/geo';
import { pickLocation } from '../lib/pickBus';
import { ymd, scheduleProblem, transferPrice } from '../lib/pricing';
import { abs, durationOf, hhmm, addDays, mainBlocks, addonClashes, overlapsBase, STAY } from '../lib/schedule';
import { choosePayment } from '../lib/payments';
import { C } from '../lib/theme';
import ListingInfoModal from '../components/ListingInfoModal';
import { nearbyAvailableListings } from '../lib/nearbyAvailability';

const GAP = 30; // minutes between add-ons
const ADDON_PAGE_SIZE = 8;
const PHONE = /^\+?[0-9][0-9\s-]{6,14}$/;
const CAT_BADGE = {
  hotel: '🏨 Hotel', resort: '🌴 Resort', campsite: '🏕️ Campsite', attraction: '📷 Attraction',
  activity: '🎯 Activity', guide: '🧭 Trips & tours', event: '🎟️ Event',
};
const UNIT_TXT = { per_night: ' / night', per_person: ' / person', per_group: ' / group', per_day: ' / day' };
const isDaily = (p) => ['per_night', 'per_day'].includes(p.unit);
// A "number of days" is only asked for accommodation and for facilities that are priced per day / night

// Add-on rules:
//  - main = accommodation (hotel/resort/campsite)  -> add-ons are ONLY facilities, activities, guides, events
//  - main = anything else (event, facility, activity, guide, tour) -> add-ons are ONLY accommodation
const addonGroups = (listing) => (listing.category !== 'attraction' && (STAY.includes(listing.category) || !!listing.accommodation_available)
  ? {
    all: { label: '🌍 All', cats: ['activity', 'guide', 'event'], api: 'all' },
    facilities: { label: '🏕️ Facilities', cats: ['activity'], api: 'facilities' },
    activities: { label: '🎯 Activities & events', cats: ['activity', 'guide', 'event'], api: 'activities' },
  }
  : {
    stay: { label: '🛏️ All accommodation', cats: ['hotel', 'resort', 'campsite'], api: 'stay' },
    hotel: { label: '🏨 Hotels', cats: ['hotel'], api: 'stay' },
    resort: { label: '🌴 Resorts', cats: ['resort'], api: 'stay' },
    campsite: { label: '🏕️ Campsites', cats: ['campsite'], api: 'stay' },
  });
const isStayListing = (x, info) => x.category !== 'attraction' && (STAY.includes(x.category) || !!(info?.accommodation_available ?? x.accommodation_available));

const AddonCardSkeleton = () => (
  <View style={{ width: '49%', marginBottom: 8, backgroundColor: '#fff', borderRadius: 14, borderWidth: 1, borderColor: '#E5E7EB', overflow: 'hidden' }}>
    <Skel h={105} r={0} />
    <View style={{ padding: 12 }}>
      <Skel w="82%" h={16} />
      <Skel w="62%" h={12} style={{ marginTop: 8 }} />
      <Skel w="45%" h={12} style={{ marginTop: 8 }} />
      <Skel w="35%" h={14} style={{ marginTop: 12 }} />
    </View>
  </View>
);

const Check = ({ on, onPress, disabled, children }) => (
  <TouchableOpacity disabled={disabled} onPress={onPress} style={{ flexDirection: 'row', alignItems: 'center', paddingVertical: 6, opacity: disabled ? 0.7 : 1 }}>
    <Text style={{ fontSize: 22, marginRight: 8 }}>{on ? '☑️' : '⬜'}</Text><View style={{ flex: 1 }}>{children}</View>
  </TouchableOpacity>
);
const Seg = ({ options, value, onChange }) => (
  <View style={{ flexDirection: 'row', marginVertical: 6 }}>
    {options.map(([k, label]) => <Btn key={k} style={{ flex: 1, marginRight: 6 }} kind={value === k ? undefined : 'ghost'} title={label} onPress={() => onChange(k)} />)}
  </View>
);

// A host's booking form opened from a link (travelapp://form/<code>)
export default function BookingFormScreen({ route, navigation }) {
  const { slug } = route.params; const { session, profile, ensureLogin, formatMoney } = useAuth();
  const [form, setForm] = useState(undefined); const [l, setL] = useState(null);
  // number of people first, then the visit date and time. Nothing is auto-selected.
  const [guestCount, setGuestCount] = useState(1);
  const [localAdults, setLocalAdults] = useState(1); const [localChildren, setLocalChildren] = useState(0);
  const [foreignAdults, setForeignAdults] = useState(0); const [foreignChildren, setForeignChildren] = useState(0);
  const [date, setDate] = useState(null); const [time, setTime] = useState('');
  const [note, setNote] = useState(''); const [busy, setBusy] = useState(false);
  // phone is only asked when the profile has no phone number
  const [phone, setPhone] = useState('');

  // meeting point for activities / guides
  const [meetingMode, setMeetingMode] = useState('meet'); const [meetLoc, setMeetLoc] = useState(null); const [meetTime, setMeetTime] = useState('');

  // add-ons
  const [group, setGroup] = useState(''); const [near, setNear] = useState(null); const [chosen, setChosen] = useState({});
  const [addonPage, setAddonPage] = useState(0); const [addonHasMore, setAddonHasMore] = useState(false); const [detailItem, setDetailItem] = useState(null);
  const [draftId, setDraftId] = useState(null); const [draft, setDraft] = useState(null); const [draftLoading, setDraftLoading] = useState(false);

  // pickup / drop-off / return: LAST section of the page. Off unless the user ticks it.
  const [transfer, setTransfer] = useState(false); const [transferOpen, setTransferOpen] = useState(true); const [tripType, setTripType] = useState('oneway');
  const [pickupLoc, setPickupLoc] = useState(null); const [pickupTime, setPickupTime] = useState('');
  const [sameDrop, setSameDrop] = useState(true); const [dropLoc, setDropLoc] = useState(null);
  const [returnDate, setReturnDate] = useState(null); const [returnTime, setReturnTime] = useState('');
  const [vehicles, setVehicles] = useState([]); const [vid, setVid] = useState(null);
  const [km, setKm] = useState(null); const [kmDrop, setKmDrop] = useState(null);

  useEffect(() => { (async () => {
    const { data: f } = await supabase.from('provider_booking_forms').select('*').eq('slug', slug).eq('active', true).maybeSingle();
    setForm(f || null); if (!f) return;
    const { data: li } = await supabase.from('listings').select('*, providers(business_name)').eq('id', f.listing_id).single(); setL(li);
    // only an event has a date and time set by the host; everything else is chosen by the user
    if (li?.category === 'event' && li.event_date) {
      const d = new Date(li.event_date); setDate(d); setTime(`${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`);
    }
  })(); }, [slug]);

  // load add-ons (only after the user has chosen the visit date)
  useEffect(() => {
    if (!l) return undefined;
    if (!date) { setNear([]); setAddonHasMore(false); return undefined; }
    let active = true; setNear(null);
    const groups = addonGroups(l); const g = groups[group] || groups[Object.keys(groups)[0]];
    nearbyAvailableListings({ listing: l, categories: g.cats, date: ymd(date), guests, page: addonPage, pageSize: ADDON_PAGE_SIZE, group: g.api })
      .then(({ listings, hasMore }) => {
        if (!active) return;
        setNear((listings || []).filter((x) => g.cats.includes(x.category))); setAddonHasMore(hasMore);
      }).catch((error) => { console.warn('Could not load booking add-ons:', error.message); if (active) { setNear([]); setAddonHasMore(false); } });
    return () => { active = false; };
  }, [l, group, addonPage, date, guests]);

  // the route changes whenever the places change
  useEffect(() => { setKm(null); setKmDrop(null); }, [transfer, tripType, pickupLoc?.lat, pickupLoc?.lng, dropLoc?.lat, dropLoc?.lng, sameDrop, chosen, l?.id]);

  const isEvent = !!l && l.category === 'event' && !!l.event_date;
  const needsMeeting = !!l && ['guide', 'activity'].includes(l.category);
  useEffect(() => {
    if (!needsMeeting) return;
    setTransfer(false);
  }, [needsMeeting]);
  useEffect(() => {
    if (!l || needsMeeting) return;
    supabase.from('vehicles').select('*').eq('active', true).order('max_passengers').then(({ data }) => setVehicles(data || []));
  }, [l?.category, needsMeeting]);
  const hasGuestBreakdown = !!l && ['hotel', 'resort', 'campsite', 'attraction'].includes(l.category);
  const guests = hasGuestBreakdown ? localAdults + localChildren + foreignAdults + foreignChildren : guestCount;
  const adults = hasGuestBreakdown ? localAdults + foreignAdults : guests;
  const children = hasGuestBreakdown ? localChildren + foreignChildren : 0;
  const audienceGuests = {
    adult: adults,
    child: children,
    foreigner: foreignAdults + foreignChildren,
    resident: localAdults + localChildren,
    local_adult: localAdults,
    local_child: localChildren,
    foreign_adult: foreignAdults,
    foreign_child: foreignChildren,
  };
  const lineItemQuantity = (price) => hasGuestBreakdown && price.unit === 'per_person' && audienceGuests[price.audience] != null
    ? audienceGuests[price.audience]
    : guests;
  const isReturn = transfer && tripType === 'return';
  const startDay = date ? ymd(date) : '';
  const groups = l ? addonGroups(l) : {};
  const groupKey = groups[group] ? group : Object.keys(groups)[0];

  if (form === undefined) return <Loader />;
  if (!form || !l) return <Muted style={{ margin: 24 }}>This booking form is not available any more.</Muted>;

  const hasProfilePhone = !!profile?.phone;
  const phoneForBooking = hasProfilePhone ? profile.phone : phone.trim();
  const bookingEmail = session?.user?.email || session?.user?.user_metadata?.email || null;

  const mine = async (set) => { const p = await getPosition(); if (!p) return; const i = await reverseInfo(p.lat, p.lng); set({ lat: p.lat, lng: p.lng, label: i.label }); };
  const onMap = async (set, title) => { const r = await pickLocation(navigation, title); if (r) set(r); };

  /* ---------- totals ---------- */
  const pickupFee = (c) => c.meetingMode === 'pickup' ? Number(c.info?.pickup_fee) || 0 : 0;
  const lineTotal = (c) => c.items.reduce((s, p) => s + Number(p.price) * (p.unit === 'per_group' ? 1 : lineItemQuantity(p)) * (isDaily(p) ? c.nights : 1), 0) + pickupFee(c);
  const extras = Object.values(chosen);
  const extrasTotal = extras.reduce((s, c) => s + lineTotal(c), 0);
  const mainTotal = Number(form.price) * guests;
  const hostPickupFee = needsMeeting && meetingMode === 'pickup' ? Number(l.pickup_fee) || 0 : 0;
  const v = transfer && !needsMeeting ? vehicles.find((x) => x.id === vid && x.max_passengers >= guests) : null;
  const ready = !!date && !!time;

  // times of the main booking and every add-on: pickup is before the earliest, return is after the latest end
  const mainStart = ready ? abs(startDay, time) : null;
  const allTimes = [
    ...(ready ? [{ s: mainStart, e: mainStart + durationOf(l) }] : []),
    ...extras.map((c) => { const s = abs(c.date, c.time); return { s, e: s + (isStayListing(c.l, c.info) ? c.nights * 1440 - 180 : durationOf(c.info || c.l)) }; }),
  ];
  const firstStart = allTimes.length ? Math.min(...allTimes.map((x) => x.s)) : null;
  const lastEnd = allTimes.length ? Math.max(...allTimes.map((x) => x.e)) : null;
  const mainIsFirst = ready && firstStart === mainStart;

  const dest = sameDrop ? pickupLoc : dropLoc;
  const placePoint = l.lat != null && l.lng != null ? { lat: l.lat, lng: l.lng } : null;
  const tprice = transfer && v && km != null ? transferPrice(v, km) + (isReturn && kmDrop != null ? transferPrice(v, kmDrop) : 0) : 0;
  const grand = mainTotal + hostPickupFee + tprice + extrasTotal;

  /* ---------- checks ---------- */
  const problems = [];
  if (guests < 1) problems.push('Choose at least one guest.');
  if (!date) problems.push('Choose your visit date.');
  if (!time) problems.push('Choose your visit time.');
  if (ready) { const mp = scheduleProblem(l, startDay, time); if (mp) problems.push(mp); }
  if (!hasProfilePhone && !PHONE.test(phone.trim())) problems.push('Enter a valid phone number.');
  if (needsMeeting && meetingMode === 'meet' && !l.meeting_point) problems.push('This activity has no host meeting point.');
  if (meetingMode === 'pickup' && !l.pickup_from_guest_location) problems.push('Guest pickup is not available for this activity.');
  if (meetingMode === 'pickup' && !meetLoc) problems.push('Choose your activity pickup location.');
  if (meetingMode === 'pickup' && !meetTime) problems.push('Choose your activity pickup time.');
  const t = transfer && pickupTime ? { pickupTime, returnDate: isReturn && returnDate ? ymd(returnDate) : null, returnTime: isReturn && returnDate ? returnTime : null } : null;
  const scheduleT = t || (needsMeeting && meetingMode === 'pickup' ? { pickupTime: meetTime } : null);
  const mb = ready ? mainBlocks(l, startDay, startDay, time, scheduleT) : { blocks: [], problems: [] };
  mb.problems.forEach((m) => problems.push(m));

  const blockOf = (c) => { const s = abs(c.date, c.time); return { label: `“${c.l.title}”`, s, e: s + durationOf(c.info || c.l) }; };
  extras.forEach((c) => {
    const p = c.info ? scheduleProblem(c.info, c.date, c.time) : null; if (p) problems.push(`${c.l.title}: ${p}`);
    if (c.date !== startDay) problems.push(`${c.l.title}: add-ons must use the main booking date (${startDay}).`);
    if (['guide', 'activity'].includes(c.l.category) && c.meetingMode === 'pickup' && (!c.pickupPoint || !c.pickupTime))
      problems.push(`${c.l.title}: choose the host pickup location and time.`);
    if (['guide', 'activity'].includes(c.l.category) && c.meetingMode === 'pickup' && c.pickupTime && c.time) {
      const { problems: pickupProblems } = mainBlocks(c.info || c.l, c.date, c.date, c.time, { pickupTime: c.pickupTime });
      pickupProblems.forEach((problem) => problems.push(`${c.l.title}: ${problem}`));
    }
    if (['guide', 'activity'].includes(c.l.category) && c.meetingMode === 'meet' && !c.meetingPoint)
      problems.push(`${c.l.title}: choose the host meeting point.`);
  });
  addonClashes(mb.blocks, extras.map(blockOf), GAP).forEach((m) => problems.push(m));   // add-ons only checked against each other

  if (transfer) {
    if (!pickupLoc) problems.push('Choose where you will be picked up.');
    if (isReturn && !sameDrop && !dropLoc) problems.push('Choose your drop-off place.');
    if (!v) problems.push('Choose a vehicle that fits your group.');
    if (!pickupTime) problems.push('Choose your pickup time.');
    if (isReturn && !returnDate) problems.push('Choose your return date.');
    if (isReturn && !returnTime) problems.push('Choose your return time.');
    if (!placePoint) problems.push('This place needs a map location to calculate transport.');
    if (v && pickupLoc && placePoint && km == null) problems.push('Calculating the pickup distance, please wait.');
    if (isReturn && v && dest && placePoint && kmDrop == null) problems.push('Calculating the return distance, please wait.');
    if (ready && pickupTime) {
      if (mainIsFirst && l.pickup_times?.length && !l.pickup_times.includes(pickupTime)) problems.push('Choose one of the host pickup times.');
      if (firstStart != null && abs(startDay, pickupTime) >= firstStart) problems.push('Pickup must be before your first booking starts.');
      if (new Date(`${startDay}T${pickupTime}:00`).getTime() < Date.now() + 3600000) problems.push('Pickup must be at least 1 hour from now.');
    }
    if (isReturn && returnDate && returnTime) {
      if (lastEnd != null && abs(ymd(returnDate), returnTime) < lastEnd) problems.push('Return pickup must be after your last booking ends.');
      if (new Date(`${ymd(returnDate)}T${returnTime}:00`).getTime() < Date.now() + 3600000) problems.push('Return must be at least 1 hour from now.');
    }
  }
  const problem = problems[0];

  /* ---------- add-on editor ---------- */
  const openAddon = async (x) => {
    if (!date) return Alert.alert('Choose your visit date first', 'Select the date and time of your main booking, then add more.');
    if (chosen[x.id]) { setDraftId(x.id); setDraft(chosen[x.id]); return; }
    setDraftId(x.id); setDraft(null); setDraftLoading(true);
    try {
      const { data: prices, error: priceError } = await supabase.from('listing_prices').select('*').eq('listing_id', x.id);
      if (priceError) throw priceError;
      const { data: info, error: infoError } = await supabase.from('listings').select('id,title,category,opening_hours,event_date,schedule_type,starts_on,ends_on,open_time,duration_minutes,accommodation_available,pickup_times,meeting_point,meeting_point_lat,meeting_point_lng,pickup_from_guest_location,pickup_fee').eq('id', x.id).single();
      if (infoError) throw infoError;
      const all = prices || [];
      const req = all.filter((p) => !p.is_optional);
      const picked = req.length ? req : all.slice().sort((a, b) => a.price - b.price).slice(0, 1);
      const stay = isStayListing(x, info);
      const optional = all.filter((p) => p.is_optional && (stay ? p.kind === 'room' : ['entrance', 'ticket', 'facility', 'activity'].includes(p.kind)));
      const ev = info && (info.category === 'event' || info.schedule_type === 'one_time') && info.event_date ? new Date(info.event_date) : null;
      setDraft({
        l: x, info, items: picked, optional, stay,
        date: ev ? ymd(ev) : startDay,                                   // add-ons are locked to the main booking day
        time: ev ? hhmm(ev.getHours() * 60 + ev.getMinutes()) : '',      // the user chooses the time
        nights: 1, fixed: !!ev,
        meetingMode: 'meet', meetingPoint: info.meeting_point || null,
        meetingLat: info.meeting_point_lat ?? null, meetingLng: info.meeting_point_lng ?? null,
        pickupPoint: null, pickupTime: '',
      });
    } catch (error) {
      setDraftId(null); setDraft(null);
      Alert.alert('Could not load add-on', error.message);
    } finally { setDraftLoading(false); }
  };
  const setDraftField = (patch) => setDraft((d) => (d ? { ...d, ...patch } : d));
  const toggleDraftPrice = (price) => setDraft((d) => {
    if (!d) return d;
    const selected = d.items.some((p) => p.id === price.id);
    return { ...d, items: selected ? d.items.filter((p) => p.id !== price.id) : [...d.items, price] };
  });
  const closeDraft = () => { setDraftId(null); setDraft(null); setDraftLoading(false); };
  const saveDraft = () => {
    if (!draft) return;
    if (!draft.time) return Alert.alert('Choose a time', 'Select the time you want to visit.');
    if (['guide', 'activity'].includes(draft.l.category) && draft.meetingMode === 'pickup' && (!draft.pickupPoint || !draft.pickupTime))
      return Alert.alert('Pickup details', 'Choose the pickup location and time.');
    if (['guide', 'activity'].includes(draft.l.category) && draft.meetingMode === 'meet' && !draft.meetingPoint)
      return Alert.alert('Meeting point', 'This listing has no host meeting point.');
    setChosen((c) => ({ ...c, [draftId]: draft }));
    closeDraft();
  };
  const removeDraft = () => { setChosen(({ [draftId]: _, ...rest }) => rest); closeDraft(); };
  const optLabel = (p) => `${p.label || p.kind} · ${Number(p.price) === 0 ? 'Free' : formatMoney(p.price)}${UNIT_TXT[p.unit] || ''}`;
  const lengthTxt = (c) => (c.stay ? ` · ${c.nights} night(s)` : c.nights > 1 ? ` · ${c.nights} day(s)` : '');

  /* ---------- save ---------- */
  const save = async (payNow) => {
    if (!ensureLogin(navigation, 'book')) return;
    if (problems.length) return Alert.alert('Please check', problems.join('\n'));
    setBusy(true);
    let pkgId = null; let mainId = null;
    try {
      const lastDay = isReturn ? ymd(returnDate) : startDay;
      const checks = [{ l, from: startDay, to: startDay }, ...extras.map((c) => ({ l: c.l, from: c.date, to: c.nights > 1 ? addDays(c.date, c.nights - 1) : c.date }))];
      for (const x of checks) {
        const { data: left, error: availabilityError } = await supabase.rpc('get_availability', { p_listing: x.l.id, p_start: x.from, p_end: x.to });
        if (availabilityError) throw availabilityError;
        if (typeof left === 'number' && left < guests) throw new Error(`${x.l.title} has only ${left} places left for those dates.`);
      }
      const drop = isReturn ? (sameDrop ? pickupLoc : dropLoc) : null;
      const needPkg = extras.length > 0 || (transfer && !!v);
      let pkg = null;
      if (needPkg) {
        let pickAt = null; if (transfer) { const [h, m] = pickupTime.split(':').map(Number); const pt = new Date(`${startDay}T00:00:00`); pt.setHours(h, m, 0, 0); pickAt = pt.toISOString(); }
        const r = await supabase.from('trip_packages').insert({ user_id: session.user.id, people: guests, adults, children,
          start_date: startDay, end_date: lastDay, contact_phone: phoneForBooking, contact_email: bookingEmail,
          trip_type: transfer ? tripType : null,
          pickup_location: transfer ? pickupLoc.label : null, pickup_lat: transfer ? pickupLoc.lat : null, pickup_lng: transfer ? pickupLoc.lng : null, pickup_time: pickAt,
          dropoff_location: drop?.label || null, dropoff_lat: drop?.lat ?? null, dropoff_lng: drop?.lng ?? null,
          return_date: isReturn ? ymd(returnDate) : null, return_time: isReturn ? returnTime + ':00' : null,
          vehicle_id: transfer ? v?.id || null : null, pickup_people: transfer && v ? guests : null, distance_km: transfer ? km ?? null : null, transfer_price: tprice, total: grand }).select().single();
        if (r.error) throw r.error; pkg = r.data; pkgId = pkg.id;
      }
      // main booking
      const { data: b, error } = await supabase.from('bookings').insert({ user_id: session.user.id, listing_id: l.id, booking_form_id: form.id, package_id: pkg?.id || null,
        guests, adults, children, local_adults: hasGuestBreakdown ? localAdults : 0, local_children: hasGuestBreakdown ? localChildren : 0,
        foreign_adults: hasGuestBreakdown ? foreignAdults : 0, foreign_children: hasGuestBreakdown ? foreignChildren : 0,
        start_date: startDay, end_date: startDay, nights: 1, start_time: time + ':00', note: note || null,
        contact_phone: phoneForBooking, contact_email: bookingEmail,
        trip_type: transfer ? tripType : null,
        meeting_mode: needsMeeting ? meetingMode : null,
        pickup_location: needsMeeting ? meetingMode === 'pickup' ? meetLoc?.label : meetingMode === 'meet' ? l.meeting_point || null : null : null,
        meeting_point: needsMeeting ? meetingMode === 'pickup' ? meetLoc?.label : meetingMode === 'meet' ? l.meeting_point || null : null : null,
        pickup_lat: needsMeeting ? meetingMode === 'pickup' ? meetLoc?.lat ?? null : meetingMode === 'meet' ? l.meeting_point_lat ?? null : null : null,
        pickup_lng: needsMeeting ? meetingMode === 'pickup' ? meetLoc?.lng ?? null : meetingMode === 'meet' ? l.meeting_point_lng ?? null : null : null,
        pickup_time: needsMeeting ? meetingMode === 'pickup' ? meetTime + ':00' : meetingMode === 'meet' ? time + ':00' : null : null,
        return_date: isReturn ? ymd(returnDate) : null, return_time: isReturn ? returnTime + ':00' : null,
        subtotal: mainTotal + hostPickupFee, total: mainTotal + hostPickupFee }).select().single();
      if (error) throw error;
      mainId = b.id;
      if (drop) { const dr = await supabase.from('booking_dropoffs').insert({ booking_id: b.id, user_id: session.user.id, dropoff_location: drop.label, dropoff_lat: drop.lat, dropoff_lng: drop.lng }); if (dr.error) throw dr.error; }
      const mainItems = [{ booking_id: b.id, label: form.title, quantity: guests, unit_price: form.price, amount: mainTotal }];
      if (hostPickupFee > 0) mainItems.push({ booking_id: b.id, label: 'Host pickup fee', quantity: 1, unit_price: hostPickupFee, amount: hostPickupFee });
      const mi = await supabase.from('booking_items').insert(mainItems);
      if (mi.error) throw mi.error;

      for (const c of extras) {
        const total = lineTotal(c); const end = c.nights > 1 ? addDays(c.date, c.nights - 1) : c.date;
        const r = await supabase.from('bookings').insert({ user_id: session.user.id, listing_id: c.l.id, package_id: pkg.id, parent_booking_id: b.id, guests,
          adults, children, local_adults: hasGuestBreakdown ? localAdults : 0, local_children: hasGuestBreakdown ? localChildren : 0,
          foreign_adults: hasGuestBreakdown ? foreignAdults : 0, foreign_children: hasGuestBreakdown ? foreignChildren : 0,
          start_date: c.date, end_date: end, nights: c.nights, start_time: c.time + ':00',
          meeting_mode: ['guide', 'activity'].includes(c.l.category) ? c.meetingMode : null,
          pickup_location: c.meetingMode === 'pickup' ? c.pickupPoint?.label || null : c.meetingMode === 'meet' ? c.meetingPoint : null,
          pickup_lat: c.meetingMode === 'pickup' ? c.pickupPoint?.lat ?? null : c.meetingMode === 'meet' ? c.meetingLat : null,
          pickup_lng: c.meetingMode === 'pickup' ? c.pickupPoint?.lng ?? null : c.meetingMode === 'meet' ? c.meetingLng : null,
          pickup_time: c.meetingMode === 'pickup' ? c.pickupTime + ':00' : c.meetingMode === 'meet' ? c.time + ':00' : null,
          meeting_point: c.meetingMode === 'pickup' ? c.pickupPoint?.label || null : c.meetingMode === 'meet' ? c.meetingPoint : null,
          contact_phone: phoneForBooking, contact_email: bookingEmail, subtotal: total, total }).select().single();
        if (r.error) throw r.error;
        const addonItemRows = c.items.map((p) => {
          const quantity = p.unit === 'per_group' ? 1 : lineItemQuantity(p);
          return { booking_id: r.data.id, price_id: p.id, label: p.label, quantity, unit_price: p.price,
            amount: Number(p.price) * quantity * (isDaily(p) ? c.nights : 1) };
        }).filter((item) => item.quantity > 0);
        const addonPickupFee = pickupFee(c);
        if (addonPickupFee > 0) addonItemRows.push({ booking_id: r.data.id, label: 'Host pickup fee', quantity: 1, unit_price: addonPickupFee, amount: addonPickupFee });
        if (addonItemRows.length) {
          const ai = await supabase.from('booking_items').insert(addonItemRows);
          if (ai.error) throw ai.error;
        }
      }

      if (!payNow) { Alert.alert('Booking pending', 'Open My bookings → Pending and tap Pay now to complete your booking before it expires.'); navigation.popToTop(); navigation.navigate('Tabs', { screen: 'Trips', params: { tab: 'pending', ts: Date.now() } }); return; }
      // the grand total (main + add-ons + transport) goes to the payment screen (Paystack).
      // expectedTotal lets the server check that Paystack charges exactly this amount.
      choosePayment(navigation, pkg
        ? { purpose: 'package', packageId: pkg.id, expectedTotal: grand }
        : { purpose: 'booking', bookingId: b.id, expectedTotal: grand });
    } catch (e) {
      // do not leave half-saved bookings behind
      try {
        if (pkgId) { await supabase.from('bookings').delete().eq('package_id', pkgId); await supabase.from('trip_packages').delete().eq('id', pkgId); }
        if (mainId) await supabase.from('bookings').delete().eq('id', mainId);
      } catch (_) { /* ignore cleanup errors */ }
      Alert.alert('Could not book', e.message);
    } finally { setBusy(false); }
  };

  const LocBtns = ({ set, title, loc }) => (
    <>
      <View style={{ flexDirection: 'row' }}>
        <Btn style={{ flex: 1, marginRight: 4 }} kind="ghost" title="📍 My location" onPress={() => mine(set)} />
        <Btn style={{ flex: 1, marginLeft: 4 }} kind="ghost" title="🗺️ Search / map" onPress={() => onMap(set, title)} />
      </View>
      {loc ? <Muted>📍 {loc.label}</Muted> : null}
    </>
  );

  const addonTitle = STAY.includes(l.category) ? 'Add facilities, activities & events (optional)' : 'Add accommodation (optional)';
  const addonHint = STAY.includes(l.category)
    ? 'You booked accommodation, so you can add facilities, activities, trips and events.'
    : 'You booked an activity, event, facility or trip/tour, so you can add a place to stay.';

  return (
    <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={{ padding: 12 }}>
      <Text style={{ fontSize: 22, fontWeight: '800' }}>{form.title}</Text>
      <Muted>{l.title} · hosted by {l.providers?.business_name || 'Host'}</Muted>
      <Text style={{ fontSize: 20, fontWeight: '800', color: C.primary, marginVertical: 8 }}>{formatMoney(form.price)} per person</Text>

      {hasGuestBreakdown ? <>
        <Stepper label="Local adults" value={localAdults} onChange={setLocalAdults} min={0} max={Math.max(localAdults, 50 - (guests - localAdults))} />
        <Stepper label="Local children" value={localChildren} onChange={setLocalChildren} min={0} max={Math.max(localChildren, 50 - (guests - localChildren))} />
        <Stepper label="Foreign adults" value={foreignAdults} onChange={setForeignAdults} min={0} max={Math.max(foreignAdults, 50 - (guests - foreignAdults))} />
        <Stepper label="Foreign children" value={foreignChildren} onChange={setForeignChildren} min={0} max={Math.max(foreignChildren, 50 - (guests - foreignChildren))} />
        <Muted>{adults} adults · {children} children · {guests} total people</Muted>
      </> : <Stepper label="Number of people" value={guestCount} onChange={setGuestCount} min={1} max={50} />}

      <Label>Visit date and time (required)</Label>
      <View style={{ flexDirection: 'row' }}>
        <DateField style={{ flex: 1, marginRight: 8 }} value={date} disabled={isEvent} suffix={isEvent ? ' (event date)' : ''} minimumDate={new Date()}
          onChange={(d) => { setDate(d); setChosen({}); if (returnDate && returnDate < d) setReturnDate(null); }} />
        {isEvent ? <Text style={{ alignSelf: 'center', fontWeight: '700' }}>🕒 {time}</Text> : <TimeField value={time} onChange={setTime} />}
      </View>

      {needsMeeting && (
        <Card style={{ marginHorizontal: 0, marginTop: 10 }}>
          <Text style={{ fontWeight: '800' }}>How will you join?</Text>
          <Muted>Choose host-arranged pickup, the meeting point, or travel on your own.</Muted>
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', marginTop: 6 }}>
            {l.pickup_from_guest_location && <Chip label="Host pickup" active={meetingMode === 'pickup'} onPress={() => setMeetingMode('pickup')} />}
            <Chip label="Meeting point" active={meetingMode === 'meet'} onPress={() => setMeetingMode('meet')} />
            <Chip label="I will travel myself" active={meetingMode === 'self'} onPress={() => setMeetingMode('self')} />
          </View>
          {meetingMode === 'pickup'
            ? <>
                <Label>Your pickup location</Label>
                <LocBtns set={setMeetLoc} title="Choose your activity pickup location" loc={meetLoc} />
                <PickupTimeField times={l.pickup_times} value={meetTime} onChange={setMeetTime} />
                <Muted>One-way pickup to the host meeting point · host vehicle · {formatMoney(hostPickupFee)} per booking</Muted>
              </>
            : meetingMode === 'meet' ? <>
                <Muted style={{ marginTop: 8 }}>📍 {l.meeting_point || 'Host meeting point'}</Muted>
                <Muted>🕒 {time || 'Choose your visit time above'}</Muted>
              </> : <Muted>Make your own way to the activity. No pickup fee applies.</Muted>}
        </Card>
      )}

      {/* ---------------- ADD-ONS ---------------- */}
      <Label>{addonTitle}</Label>
      <Muted>{addonHint} Tap a place to choose its time and options. Add-ons use your visit date{startDay ? ` (${startDay})` : ''}. Leave {GAP} minutes between add-on activities.</Muted>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ marginTop: 8, marginBottom: 4 }}>
        {Object.entries(groups).map(([k, g]) => <Chip key={k} label={g.label} active={groupKey === k} onPress={() => { setGroup(k); setAddonPage(0); }} />)}
      </ScrollView>
      {!date ? <Muted style={{ textAlign: 'center', margin: 16 }}>Choose your visit date to see what you can add.</Muted>
        : near === null ? <View style={{ flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', marginTop: 8 }}><AddonCardSkeleton /><AddonCardSkeleton /></View>
        : near.length === 0 ? <Muted style={{ textAlign: 'center', margin: 16 }}>Nothing available nearby for this date yet.</Muted>
        : <View style={{ flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between' }}>{near.map((x) => {
          const c = chosen[x.id]; const cover = x.photos?.[0] || null; const stay = isStayListing(x);
          return (
            <Card key={x.id} style={{ width: '49%', marginHorizontal: 0, padding: 0, overflow: 'hidden', borderWidth: 2, borderColor: c ? C.primary : '#E5E7EB', backgroundColor: c ? '#F3F9F5' : '#fff' }}>
              <TouchableOpacity activeOpacity={0.85} onPress={() => openAddon(x)}>
                <View>
                  <Img uri={cover} category={x.category} style={{ height: 105 }} />
                  <View style={{ position: 'absolute', left: 10, top: 10, backgroundColor: 'rgba(16,34,46,0.78)', borderRadius: 12, paddingHorizontal: 10, paddingVertical: 4 }}>
                    <Text style={{ color: '#fff', fontSize: 12, fontWeight: '700' }}>{CAT_BADGE[x.category] || x.category}</Text></View>
                  <View style={{ position: 'absolute', right: 10, top: 10, width: 28, height: 28, borderRadius: 14, backgroundColor: c ? C.primary : 'rgba(255,255,255,0.9)', alignItems: 'center', justifyContent: 'center' }}>
                    <Text style={{ color: c ? '#fff' : C.muted, fontWeight: '800' }}>{c ? '✓' : '+'}</Text></View>
                </View>
                <View style={{ padding: 12 }}>
                  <Text numberOfLines={2} style={{ fontWeight: '800', fontSize: 15 }}>{x.title}</Text>
                  {!!(x.location_name || x.region) && <Muted numberOfLines={2}>📍 {x.location_name || x.region}{x.country ? `, ${x.country}` : ''}</Muted>}
                  {x.distance_km != null && <Muted>{Number(x.distance_km).toFixed(1)} km away</Muted>}
                  <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginTop: 6 }}>
                    {x.rating_avg != null ? <Text style={{ color: C.muted }}>⭐ {Number(x.rating_avg || 0).toFixed(1)} ({x.rating_count || 0})</Text> : <View />}
                    <Text style={{ fontWeight: '800', color: C.primary }}>{x.from_price != null ? (Number(x.from_price) === 0 ? 'Free' : `From ${formatMoney(x.from_price)}${stay ? ' / night' : ''}`) : 'On request'}</Text>
                  </View>
                  {!!x.facilities?.length && <Muted numberOfLines={2}>Facilities & amenities: {x.facilities.join(' · ')}</Muted>}
                  {c && <View style={{ marginTop: 8, paddingTop: 8, borderTopWidth: 1, borderTopColor: '#E5E7EB' }}>
                    <Text style={{ fontWeight: '700', color: C.primary }}>✓ Added · {guests} {guests === 1 ? 'person' : 'people'}</Text>
                    <Muted>{c.date} · {c.time}{lengthTxt(c)}</Muted>
                    <Text style={{ fontWeight: '800', marginTop: 4 }}>{formatMoney(lineTotal(c))} · Tap to edit</Text>
                  </View>}
                </View>
              </TouchableOpacity>
              <TouchableOpacity onPress={() => setDetailItem(x)} style={{ flexDirection: 'row', alignItems: 'center', paddingHorizontal: 12, paddingVertical: 9, borderTopWidth: 1, borderTopColor: '#E5E7EB' }}>
                <Ionicons name="shield-checkmark-outline" size={17} color={C.primary} />
                <Text style={{ color: C.primary, fontWeight: '700', marginLeft: 6 }}>Safety & visit info</Text>
              </TouchableOpacity>
            </Card>); })}</View>}
      {near !== null && (addonPage > 0 || addonHasMore) && <View style={{ flexDirection: 'row', alignItems: 'center', marginVertical: 8 }}>
        <Btn style={{ flex: 1 }} kind="ghost" title="← Previous" disabled={addonPage === 0} onPress={() => setAddonPage((n) => Math.max(0, n - 1))} />
        <Text style={{ paddingHorizontal: 10, fontWeight: '700' }}>Page {addonPage + 1}</Text>
        <Btn style={{ flex: 1 }} kind="ghost" title="Next →" disabled={!addonHasMore} onPress={() => setAddonPage((n) => n + 1)} />
      </View>}

      {extras.length > 0 && <Card style={{ marginHorizontal: 0, backgroundColor: '#EAF3EE' }}>
        <Text style={{ fontWeight: '800' }}>Your add-ons ({extras.length})</Text>
        {extras.map((c) => <Muted key={c.l.id}>{c.date} {c.time} · {c.l.title}{lengthTxt(c)} · {formatMoney(lineTotal(c))}</Muted>)}
        {overlapsBase(blockOf(extras[0]), mb.blocks) && <Muted>ℹ️ Some add-ons are during your main booking. That's allowed.</Muted>}
      </Card>}

      <Label>Other interests or requests for the host</Label><Input multiline value={note} onChangeText={setNote} placeholder="Anything else you are interested in or would like the host to know?" />

      {/* phone number: only asked when the profile has none */}
      {!hasProfilePhone && <Card style={{ marginHorizontal: 0, marginTop: 10 }}>
        <Text style={{ fontWeight: '800' }}>Contact phone</Text>
        <Muted>Your profile has no phone number. Enter one so the host can reach you.</Muted>
        <Input value={phone} onChangeText={setPhone} placeholder="+254 700 000 000" keyboardType="phone-pad" autoCorrect={false} />
      </Card>}

      {/* ---------------- PICKUP / DROP-OFF: LAST, after the add-ons. Off unless the user ticks it. ---------------- */}
      {!needsMeeting && <Card style={{ marginHorizontal: 0, marginTop: 10 }}>
        <Check on={transfer} onPress={() => setTransfer(!transfer)}>
          <Text style={{ fontWeight: '800' }}>🚐 Add pickup or drop-off (optional)</Text>
          <Muted>{transfer ? 'Choose where you will be picked up. Pickup is before your first booking; the return is after your last one.' : 'Transport is optional. You can book without it.'}</Muted>
        </Check>
        {transfer && <TouchableOpacity onPress={() => setTransferOpen((open) => !open)} style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', padding: 10, borderRadius: 10, backgroundColor: '#F2F8F5' }}>
          <Text style={{ color: C.primary, fontWeight: '700' }}>{transferOpen ? 'Hide transport details' : pickupLoc?.label || 'Choose pickup and drop-off details'}</Text>
          <Text style={{ color: C.primary }}>{transferOpen ? '⌃' : '⌄'}</Text>
        </TouchableOpacity>}
        {transfer && transferOpen && <>
          <Seg value={tripType} onChange={setTripType} options={[['oneway', 'Pickup only'], ['return', 'Pickup + drop-off']]} />
          <Label>Where should we pick you up?</Label>
          <LocBtns set={setPickupLoc} title="Choose your pickup location" loc={pickupLoc} />
          <Label>Pickup time</Label>
          <PickupTimeField times={mainIsFirst ? l.pickup_times : null} value={pickupTime} onChange={setPickupTime} />
          <RoutePreview from={pickupLoc} to={placePoint} onKm={setKm} />
          {isReturn && <>
            <Check on={sameDrop} onPress={() => setSameDrop(!sameDrop)}><Text>Drop me back at the pickup place</Text></Check>
            {!sameDrop && <><Label>Drop-off place</Label><LocBtns set={setDropLoc} title="Choose your drop-off location" loc={dropLoc} /></>}
            <Label>Return date and time</Label>
            <View style={{ flexDirection: 'row' }}>
              <DateField style={{ flex: 1, marginRight: 8 }} value={returnDate} minimumDate={date || new Date()} onChange={setReturnDate} />
              <TimeField value={returnTime} onChange={setReturnTime} />
            </View>
            {placePoint && dest && <RoutePreview from={placePoint} to={dest} onKm={setKmDrop} />}
          </>}
          <Label>Vehicle</Label>
          {vehicles.map((x) => { const fits = x.max_passengers >= guests; return (
            <Card key={x.id} onPress={() => fits && setVid(x.id)} style={{ marginHorizontal: 0, opacity: fits ? 1 : 0.4, borderWidth: 2, borderColor: vid === x.id ? C.primary : C.border }}>
              <Text>{x.name} · max {x.max_passengers}</Text><Muted>{formatMoney(x.price_per_km)}/km + {formatMoney(x.base_fee)}</Muted></Card>); })}
          <Text style={{ fontWeight: '700' }}>Transfer price{isReturn ? ' (both ways)' : ''}: {formatMoney(tprice)}{km != null ? ` (${km} km)` : ''}</Text>
        </>}
      </Card>}

      {problems.map((p, i) => <Text key={i} style={{ color: C.danger, fontWeight: '700', marginTop: 4 }}>⚠️ {p}</Text>)}

      <Card style={{ marginHorizontal: 0, backgroundColor: '#EAF3EE', marginTop: 10 }}>
        <Text style={{ fontWeight: '800' }}>Total</Text>
        <Muted>Main booking: {formatMoney(mainTotal)}</Muted>
        {hostPickupFee > 0 && <Muted>Host pickup fee: {formatMoney(hostPickupFee)}</Muted>}
        {extras.map((c) => <Muted key={c.l.id}>{c.l.title}: {formatMoney(lineTotal(c))}</Muted>)}
        {transfer ? <Muted>🚐 Transfer: {formatMoney(tprice)}</Muted> : null}
        <Text style={{ fontSize: 22, fontWeight: '800', marginTop: 6, color: C.primary }}>{formatMoney(grand)}</Text>
        <Muted>This is exactly the amount you will pay. Tap Pay now to continue to secure payment.</Muted>
      </Card>
      <Btn title={`Pay now · ${formatMoney(grand)}`} onPress={() => save(true)} disabled={busy || !!problem} />
      <Btn kind="ghost" title="Pay later (saved in My bookings)" onPress={() => save(false)} disabled={busy || !!problem} />
      <View style={{ height: 30 }} />
      <ListingInfoModal listing={detailItem} onClose={() => setDetailItem(null)} formatMoney={formatMoney} />

      {/* add-on editor */}
      <Modal visible={!!draftId} animationType="slide" transparent onRequestClose={() => { if (!draftLoading) closeDraft(); }}>
        <View style={{ flex: 1, justifyContent: 'flex-end', backgroundColor: 'rgba(0,0,0,0.38)' }}>
          <View style={{ maxHeight: '92%', backgroundColor: '#F6F7F5', borderTopLeftRadius: 22, borderTopRightRadius: 22, overflow: 'hidden' }}>
            <View style={{ backgroundColor: '#fff', paddingHorizontal: 18, paddingVertical: 14, borderBottomWidth: 1, borderBottomColor: C.border, flexDirection: 'row', alignItems: 'center' }}>
              <Text style={{ flex: 1, fontSize: 18, fontWeight: '800' }}>{draft?.l.title || 'Choose booking details'}</Text>
              <TouchableOpacity disabled={draftLoading} onPress={closeDraft}><Text style={{ color: C.primary, fontWeight: '800', padding: 6 }}>Close</Text></TouchableOpacity>
            </View>
            {draftLoading || !draft ? <ActivityIndicator color={C.primary} size="large" style={{ margin: 40 }} /> : <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={{ padding: 12, paddingBottom: 20 }}>
              <Muted>{CAT_BADGE[draft.l.category] || draft.l.category} · {draft.l.location_name || draft.l.region}{draft.l.country ? `, ${draft.l.country}` : ''}</Muted>
              {!!draft.l.facilities?.length && <Muted style={{ marginTop: 4 }}>Amenities: {draft.l.facilities.join(' · ')}</Muted>}
              <Card style={{ marginHorizontal: 0 }}>
                <Text style={{ fontWeight: '800' }}>Date and time for this add-on</Text>
                <Label>Date</Label>
                <DateField value={draft.date ? new Date(`${draft.date}T12:00:00`) : null} disabled suffix={draft.fixed ? ' (fixed date)' : ' (your visit date)'} />
                <Label>Time (required)</Label>
                <View style={{ flexDirection: 'row', alignItems: 'center' }}>
                  {draft.fixed ? <Text style={{ fontWeight: '700' }}>Fixed time · {draft.time}</Text> : <TimeField value={draft.time} onChange={(tm) => setDraftField({ time: tm })} />}
                </View>
                {draft.stay && <Stepper label="Nights" value={draft.nights} onChange={(n) => setDraftField({ nights: n })} min={1} max={30} />}
              </Card>
              {['guide', 'activity'].includes(draft.l.category) && <Card style={{ marginHorizontal: 0 }}>
                <Text style={{ fontWeight: '800' }}>How will you join?</Text>
                <View style={{ flexDirection: 'row', flexWrap: 'wrap', marginTop: 6 }}>
                  {draft.info?.pickup_from_guest_location && <Chip label="Host pickup" active={draft.meetingMode === 'pickup'} onPress={() => setDraftField({ meetingMode: 'pickup' })} />}
                  <Chip label="Meeting point" active={draft.meetingMode === 'meet'} onPress={() => setDraftField({ meetingMode: 'meet' })} />
                  <Chip label="I will travel myself" active={draft.meetingMode === 'self'} onPress={() => setDraftField({ meetingMode: 'self' })} />
                </View>
                {draft.meetingMode === 'pickup'
                  ? <>
                      <Label>Your pickup location</Label>
                      <LocBtns set={(pickupPoint) => setDraftField({ pickupPoint })} title="Choose the add-on pickup location" loc={draft.pickupPoint} />
                      <PickupTimeField times={draft.info?.pickup_times} value={draft.pickupTime} onChange={(pickupTime) => setDraftField({ pickupTime })} />
                      <Muted>Host vehicle · one-way pickup fee: {formatMoney(Number(draft.info?.pickup_fee) || 0)} per booking</Muted>
                    </>
                  : draft.meetingMode === 'meet'
                    ? <Muted style={{ marginTop: 8 }}>📍 {draft.meetingPoint || 'Host meeting point'}</Muted>
                    : <Muted>Make your own way to the activity. No pickup fee applies.</Muted>}
              </Card>}
              {draft.items.filter((p) => !draft.optional.some((o) => o.id === p.id)).length > 0 && <Card style={{ marginHorizontal: 0 }}>
                <Text style={{ fontWeight: '800', marginBottom: 4 }}>Included</Text>
                {draft.items.filter((p) => !draft.optional.some((o) => o.id === p.id)).map((p) => <Muted key={p.id}>{optLabel(p)}</Muted>)}
              </Card>}
              {!!draft.optional.length && <Card style={{ marginHorizontal: 0 }}>
                <Text style={{ fontWeight: '800', marginBottom: 6 }}>{draft.stay ? 'Choose a room or stay option' : 'On-site facilities and activities'}</Text>
                <View style={{ flexDirection: 'row', flexWrap: 'wrap' }}>
                  {draft.optional.map((p) => <View key={p.id} style={{ marginBottom: 6 }}><Chip label={`${draft.items.some((i) => i.id === p.id) ? '✓ ' : '+ '}${optLabel(p)}`} active={draft.items.some((i) => i.id === p.id)} onPress={() => toggleDraftPrice(p)} /></View>)}
                </View>
              </Card>}
              <Card style={{ marginHorizontal: 0, backgroundColor: '#EAF3EE' }}>
                <Text style={{ fontWeight: '800' }}>Add-on total</Text>
                <Text style={{ color: C.primary, fontSize: 22, fontWeight: '800', marginTop: 4 }}>{formatMoney(lineTotal(draft))}</Text>
                <Muted>{guests} {guests === 1 ? 'person' : 'people'}</Muted>
              </Card>
            </ScrollView>}
            <View style={{ flexDirection: 'row', backgroundColor: '#fff', borderTopWidth: 1, borderTopColor: C.border, padding: 12 }}>
              {draft && chosen[draftId] && <Btn style={{ flex: 1, marginHorizontal: 4, marginVertical: 0 }} kind="ghost" title="Remove" onPress={removeDraft} />}
              <Btn style={{ flex: 1, marginHorizontal: 4, marginVertical: 0 }} kind="ghost" title="Cancel" onPress={closeDraft} disabled={draftLoading} />
              <Btn style={{ flex: 1, marginHorizontal: 4, marginVertical: 0 }} title={chosen[draftId] ? 'Save changes' : 'Add to trip'} onPress={saveDraft} disabled={!draft || draftLoading} />
            </View>
          </View>
        </View>
      </Modal>
    </ScrollView>
  );
}