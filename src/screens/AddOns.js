import React, { useEffect, useState } from 'react';
import { ScrollView, View, Text, Alert, TouchableOpacity } from 'react-native';
import { supabase } from '../lib/supabase';
import { useAuth } from '../lib/AuthContext';
import { Btn, Card, Muted, Chip, H, Loader, Stepper } from '../components/ui';
import TimeField from '../components/TimeField';
import DateField from '../components/DateField';
import { scheduleProblem, ymd } from '../lib/pricing';
import { abs, durationOf, hhmm, addDays, mainBlocks, addonClashes, overlapsBase, STAY } from '../lib/schedule';
import { choosePayment } from '../lib/payments';
import { C } from '../lib/theme';
import ListingInfoModal from '../components/ListingInfoModal';
import { nearbyAvailableListings } from '../lib/nearbyAvailability';
import { pickLocation } from '../lib/pickBus';
import Img from '../components/Img';

// Last step (also reachable from My Trips): accommodation, activities and events.
// App vehicle transfers belong to the main booking; activity listings can arrange their own host pickup.
const GROUPS = {
  all: { label: '🌍 All', cats: ['hotel', 'resort', 'campsite', 'activity', 'event', 'guide'] },
  stay: { label: '🛏️ Stays & accommodation', cats: ['hotel', 'resort', 'campsite'] },
  facilities: { label: '🏕️ Facilities', cats: ['hotel', 'resort', 'campsite', 'activity'] },
  activities: { label: '🎯 Activities', cats: ['activity', 'guide', 'event'] },
};
const GAP = 30; // minutes between add-ons
const PAGE_SIZE = 8;
const CAT_BADGE = {
  hotel: '🏨 Hotel', resort: '🌴 Resort', campsite: '🏕️ Campsite',
  activity: '🎯 Activity', guide: '🧭 Trips & tours', event: '🎟️ Event',
};

export default function AddOns({ route, navigation }) {
  const { session, profile, formatMoney } = useAuth();
  const { listing, draft, main } = route.params;          // draft = not saved yet, main = already saved booking
  const contactPhone = draft?.contactPhone || main?.contact_phone || profile?.phone || null;
  const contactEmail = session?.user?.email || session?.user?.user_metadata?.email || null;
  const guests = draft?.guests || main.guests; const date = draft?.start || main.start_date; const endDate = draft?.end || main.end_date; const nights = draft?.days || main.nights || 1;
  const guestFields = {
    adults: draft?.adults ?? main?.adults ?? guests,
    children: draft?.children ?? main?.children ?? 0,
    local_adults: draft?.localAdults ?? main?.local_adults ?? 0,
    local_children: draft?.localChildren ?? main?.local_children ?? 0,
    foreign_adults: draft?.foreignAdults ?? main?.foreign_adults ?? 0,
    foreign_children: draft?.foreignChildren ?? main?.foreign_children ?? 0,
  };
  const hasGuestBreakdown = ['hotel', 'resort', 'campsite', 'attraction'].includes(listing.category);
  const audienceGuests = {
    adult: guestFields.adults,
    child: guestFields.children,
    foreigner: guestFields.foreign_adults + guestFields.foreign_children,
    resident: guestFields.local_adults + guestFields.local_children,
    local_adult: guestFields.local_adults,
    local_child: guestFields.local_children,
    foreign_adult: guestFields.foreign_adults,
    foreign_child: guestFields.foreign_children,
  };
  const lineItemQuantity = (price) => hasGuestBreakdown && price.unit === 'per_person' && audienceGuests[price.audience] != null
    ? audienceGuests[price.audience]
    : guests;
  const mainTime = draft?.time || (main?.start_time ? main.start_time.slice(0, 5) : '10:00');
  const useBalance = draft?.useBalance;
  const t = draft
    ? draft.transfer || (draft.meetingMode === 'pickup' ? { pickupTime: draft.meetingPickupTime } : null)
    : (main?.pickup_time ? { pickupTime: main.pickup_time.slice(0, 5), returnDate: main.return_date || null, returnTime: main.return_time ? main.return_time.slice(0, 5) : null } : null);
  const lastDay = t?.returnDate && t.returnDate > endDate ? t.returnDate : endDate;
  const { blocks: baseBlocks } = mainBlocks(listing, date, endDate, mainTime, t);   // main booking, pickup, return trip

  const [group, setGroup] = useState('all'); const [near, setNear] = useState(null); const [chosen, setChosen] = useState({}); const [busy, setBusy] = useState(false);
  const [page, setPage] = useState(0); const [hasMore, setHasMore] = useState(false); const [detailItem, setDetailItem] = useState(null);
  useEffect(() => { let active = true; setNear(null);
    nearbyAvailableListings({ listing, categories: GROUPS[group].cats, date, guests, page, pageSize: PAGE_SIZE, group })
      .then(({ listings, hasMore: more }) => {
        if (!active) return;
        setNear(listings); setHasMore(more);
      }).catch((error) => { console.warn('Could not load nearby add-ons:', error.message); if (active) { setNear([]); setHasMore(false); } });
    return () => { active = false; };
  }, [listing, group, page, date, guests]);

  const blockOf = (c) => { const s = abs(c.date, c.time); return { label: `“${c.l.title}”`, s, e: s + durationOf(c.info || c.l) }; };

  const toggle = async (l) => {
    if (chosen[l.id]) return setChosen(({ [l.id]: _, ...rest }) => rest);           // untick
    const { data: prices, error: priceError } = await supabase.from('listing_prices').select('*').eq('listing_id', l.id);
    if (priceError) return Alert.alert('Could not load add-on', priceError.message);
    const activePrices = (prices || []).filter((p) => p.is_available !== false
      && !(l.category === 'attraction' && p.kind === 'room'));
    const { data: info, error: infoError } = await supabase.from('listings').select('id,title,category,opening_hours,event_date,schedule_type,starts_on,ends_on,open_time,duration_minutes,accommodation_available,pickup_times,meeting_point,meeting_point_lat,meeting_point_lng,pickup_from_guest_location,pickup_fee').eq('id', l.id).single();
    if (infoError) return Alert.alert('Could not load add-on', infoError.message);
    const ev = info && (info.category === 'event' || info.schedule_type === 'one_time') && info.event_date ? new Date(info.event_date) : null;
    const slot = ev ? { date: ymd(ev), time: hhmm(ev.getHours() * 60 + ev.getMinutes()) } : { date, time: '' };
    const isStay = l.category !== 'attraction' && (STAY.includes(l.category) || info.accommodation_available);
    const roomOptions = activePrices.filter((p) => p.kind === 'room').sort((a, b) => Number(a.price) - Number(b.price));
    const selectedRoom = isStay ? roomOptions.find((p) => (Number(p.max_guests) || 1) * (Number(p.available_units) || 1) >= guests) || roomOptions[0] : null;
    const required = activePrices.filter((p) => !p.is_optional && (!isStay || p.kind !== 'room'));
    const picked = isStay ? [...required, ...(selectedRoom ? [selectedRoom] : [])]
      : required.length ? required : activePrices.slice().sort((a, b) => a.price - b.price).slice(0, 1);
    const optional = isStay ? roomOptions.filter((p) => p.id !== selectedRoom?.id)
      : activePrices.filter((p) => p.is_optional && ['entrance', 'ticket', 'facility', 'activity'].includes(p.kind));
    setChosen((c) => ({
      ...c,
      [l.id]: {
        l, info, items: picked, optional, date, time: slot.time, nights: 1,
        rooms: selectedRoom ? Math.max(1, Math.ceil(guests / (Number(selectedRoom.max_guests) || 1))) : 1,
        fixed: !!ev,
        meetingMode: 'meet',
        meetingPoint: info.meeting_point || l.location_name || l.region || null,
        meetingLat: info.meeting_point_lat ?? null,
        meetingLng: info.meeting_point_lng ?? null,
        pickupPoint: null,
        pickupTime: '',
      },
    }));
  };
  const setField = (id, patch) => setChosen((c) => ({ ...c, [id]: { ...c[id], ...patch } }));
  const togglePrice = (id, price) => setChosen((c) => {
    const item = c[id]; const selected = item.items.some((p) => p.id === price.id);
    const items = selected
      ? item.items.filter((p) => p.id !== price.id)
      : price.kind === 'room'
        ? [...item.items.filter((p) => p.kind !== 'room'), price]
        : [...item.items, price];
    return { ...c, [id]: { ...item, items, ...(price.kind === 'room' ? { rooms: Math.max(1, Math.ceil(guests / (Number(price.max_guests) || 1))) } : {}) } };
  });
  const pickupFee = (c) => c.meetingMode === 'pickup' ? Number(c.info?.pickup_fee) || 0 : 0;
  const lineTotal = (c) => c.items.reduce((s, p) => s + Number(p.price) * (p.kind === 'room' ? c.rooms : p.unit === 'per_group' ? 1 : lineItemQuantity(p)) * (['per_night', 'per_day'].includes(p.unit) ? c.nights : 1), 0) + pickupFee(c);
  const extras = Object.values(chosen);
  const extrasTotal = extras.reduce((s, c) => s + lineTotal(c), 0);
  const transferPrice = t?.price || 0;
  const grand = (draft?.total || 0) + transferPrice + extrasTotal;

  /* ---------- checks: dates, opening hours, and add-ons not clashing with each other ---------- */
  const problems = [];
  extras.forEach((c) => {
    if (!c.time) problems.push(`${c.l.title}: choose a time.`);
    const p = c.info ? scheduleProblem(c.info, c.date, c.time) : null; if (p) problems.push(`${c.l.title}: ${p}`);
    if (c.date !== date) problems.push(`${c.l.title}: add-ons must use the main booking date (${date}).`);
    const room = c.items.find((price) => price.kind === 'room');
    if (STAY.includes(c.l.category) || (c.info?.accommodation_available && c.l.category !== 'attraction')) {
      if (!room) problems.push(`${c.l.title}: choose a room type.`);
      else if (c.rooms * (Number(room.max_guests) || 1) < guests) problems.push(`${c.l.title}: select enough rooms for everyone.`);
    }
    if (['guide', 'activity'].includes(c.l.category) && c.meetingMode === 'pickup' && !c.pickupPoint)
      problems.push(`${c.l.title}: choose the activity pickup location.`);
    if (['guide', 'activity'].includes(c.l.category) && c.meetingMode === 'pickup' && !c.pickupTime)
      problems.push(`${c.l.title}: choose the activity pickup time.`);
    if (['guide', 'activity'].includes(c.l.category) && c.meetingMode === 'pickup' && c.pickupTime && c.time) {
      const { problems: pickupProblems } = mainBlocks(c.info || c.l, c.date, c.date, c.time, { pickupTime: c.pickupTime });
      pickupProblems.forEach((problem) => problems.push(`${c.l.title}: ${problem}`));
    }
    if (['guide', 'activity'].includes(c.l.category) && c.meetingMode === 'meet' && !c.meetingPoint)
      problems.push(`${c.l.title}: choose the host meeting point.`);
  });
  addonClashes(baseBlocks, extras.map(blockOf), GAP).forEach((m) => problems.push(m));

  const toTrips = () => { navigation.popToTop(); navigation.navigate('Tabs', { screen: 'Trips', params: { tab: 'pending', ts: Date.now() } }); };

  const save = async (payNow) => {
    if (problems.length) return Alert.alert('Please check', problems.join('\n'));
    const needPkg = extras.length > 0 || !!t?.vehicle;
    if (!draft && !needPkg) return navigation.popToTop();
    setBusy(true);
    try {
      const toCheck = [...(draft ? [{ l: listing, from: date, to: endDate }] : []), ...extras.map((c) => ({ l: c.l, from: c.date, to: c.nights > 1 ? addDays(c.date, c.nights - 1) : c.date }))];
      let mainRoomItem = null;
      if (draft && draft.items.length) {
        const { data: selectedPrices, error: selectedPricesError } = await supabase.from('listing_prices')
          .select('id,kind,label').in('id', draft.items.map((item) => item.price_id));
        if (selectedPricesError) throw selectedPricesError;
        const roomPrice = (selectedPrices || []).find((price) => price.kind === 'room');
        mainRoomItem = roomPrice ? draft.items.find((item) => item.price_id === roomPrice.id) : null;
      }
      for (const x of toCheck) {
        const { data: left, error: availabilityError } = await supabase.rpc('get_availability', { p_listing: x.l.id, p_start: x.from, p_end: x.to });
        if (availabilityError) throw availabilityError;
        if (typeof left === 'number' && left < guests) throw new Error(`${x.l.title} has only ${left} places left for those dates.`);
        const chosen = extras.find((item) => item.l.id === x.l.id);
        const room = chosen?.items.find((price) => price.kind === 'room');
        const selectedRoomQuantity = x.l.id === listing.id ? mainRoomItem?.quantity : chosen?.rooms;
        const roomPriceId = room?.id || (x.l.id === listing.id && mainRoomItem ? mainRoomItem.price_id : null);
        if (roomPriceId) {
          const roomAvailability = await supabase.rpc('get_price_availability', { p_price: roomPriceId, p_start: x.from, p_end: x.to });
          if (roomAvailability.error) throw roomAvailability.error;
          if (typeof roomAvailability.data === 'number' && roomAvailability.data < selectedRoomQuantity)
            throw new Error(`${x.l.title} has only ${roomAvailability.data} rooms of this type available for those dates.`);
        }
      }
      let pkg = null;
      if (needPkg) {
        let pickAt = null; if (t) { const [h, m] = t.pickupTime.split(':').map(Number); const pt = new Date(`${date}T00:00:00`); pt.setHours(h, m, 0, 0); pickAt = pt.toISOString(); }
        const r = await supabase.from('trip_packages').insert({ user_id: session.user.id, people: guests, adults: guestFields.adults, children: guestFields.children,
          start_date: date, end_date: endDate, contact_phone: contactPhone, contact_email: contactEmail,
          trip_type: t?.tripType || null,
          pickup_location: t?.pickup?.label || null, pickup_lat: t?.pickup?.lat ?? null, pickup_lng: t?.pickup?.lng ?? null, pickup_time: pickAt,
          dropoff_location: t?.dropoff?.label || null, dropoff_lat: t?.dropoff?.lat ?? null, dropoff_lng: t?.dropoff?.lng ?? null,
          return_date: t?.returnDate || null, return_time: t?.returnTime ? t.returnTime + ':00' : null,
          vehicle_id: t?.vehicle?.id || null, pickup_people: t?.vehicle ? guests : null, distance_km: t?.km ?? null, transfer_price: transferPrice, total: grand }).select().single();
        if (r.error) throw r.error; pkg = r.data;
      }
      let mainRow = main;
      if (draft) {
        const r = await supabase.from('bookings').insert({ user_id: session.user.id, listing_id: listing.id, package_id: pkg?.id || null, urgent: draft.urgent, guests, ...guestFields, start_date: date, end_date: endDate, nights,
          start_time: mainTime + ':00', note: draft.note, contact_phone: contactPhone, contact_email: contactEmail, subtotal: draft.subtotal, discount: draft.discount, total: draft.total,
          // pickup, drop-off and return are saved on the main booking only
          trip_type: t?.tripType || null,
          meeting_mode: draft.meetingMode || null,
          pickup_location: draft.meetingMode === 'pickup' ? (draft.meetingPickup?.label || null) : (draft.meetingMode === 'meet' ? draft.meetingPoint || null : null),
          meeting_point: draft.meetingMode === 'pickup' ? (draft.meetingPickup?.label || null) : (draft.meetingMode === 'meet' ? draft.meetingPoint || null : null),
          pickup_lat: draft.meetingMode === 'pickup' ? (draft.meetingPickup?.lat ?? null) : (draft.meetingMode === 'meet' ? draft.meetingLat ?? null : null),
          pickup_lng: draft.meetingMode === 'pickup' ? (draft.meetingPickup?.lng ?? null) : (draft.meetingMode === 'meet' ? draft.meetingLng ?? null : null),
          pickup_time: draft.meetingMode === 'pickup'
            ? (draft.meetingPickupTime || mainTime) + ':00'
            : draft.meetingMode === 'meet' ? mainTime + ':00' : null,
          return_date: t?.returnDate || null, return_time: t?.returnTime ? t.returnTime + ':00' : null }).select().single();
        if (r.error) throw r.error; mainRow = r.data;
        if (t?.dropoff) { const dr = await supabase.from('booking_dropoffs').insert({ booking_id: mainRow.id, user_id: session.user.id, dropoff_location: t.dropoff.label, dropoff_lat: t.dropoff.lat, dropoff_lng: t.dropoff.lng }); if (dr.error) throw dr.error; }
        const mainItems = draft.items.map((i) => ({ ...i, booking_id: mainRow.id }));
        if (draft.pickupFee > 0) mainItems.push({ booking_id: mainRow.id, label: 'Host pickup fee', quantity: 1, unit_price: draft.pickupFee, amount: draft.pickupFee });
        if (mainItems.length) {
          const itemsResult = await supabase.from('booking_items').insert(mainItems);
          if (itemsResult.error) throw itemsResult.error;
        }
      }
      for (const c of extras) {
        const total = lineTotal(c); const end = c.nights > 1 ? addDays(c.date, c.nights - 1) : c.date;
        const r = await supabase.from('bookings').insert({ user_id: session.user.id, listing_id: c.l.id, package_id: pkg.id, parent_booking_id: mainRow.id, guests, ...guestFields, start_date: c.date, end_date: end, nights: c.nights,
          start_time: c.meetingMode === 'pickup' ? (c.pickupTime || c.time) + ':00' : c.time + ':00',
          meeting_mode: ['guide', 'activity'].includes(c.l.category) ? c.meetingMode : null,
          pickup_location: c.meetingMode === 'pickup' ? c.pickupPoint?.label || null : c.meetingMode === 'meet' ? c.meetingPoint : null,
          pickup_lat: c.meetingMode === 'pickup' ? c.pickupPoint?.lat ?? null : c.meetingMode === 'meet' ? c.meetingLat : null,
          pickup_lng: c.meetingMode === 'pickup' ? c.pickupPoint?.lng ?? null : c.meetingMode === 'meet' ? c.meetingLng : null,
          pickup_time: c.meetingMode === 'pickup' ? (c.pickupTime || c.time) + ':00' : c.meetingMode === 'meet' ? c.time + ':00' : null,
          meeting_point: c.meetingMode === 'pickup' ? c.pickupPoint?.label || null : c.meetingMode === 'meet' ? c.meetingPoint : null,
          contact_phone: contactPhone, contact_email: contactEmail, subtotal: total, total }).select().single();
        if (r.error) throw r.error;
        const itemRows = c.items.map((p) => {
          const quantity = p.kind === 'room' ? c.rooms : p.unit === 'per_group' ? 1 : lineItemQuantity(p);
          return { booking_id: r.data.id, price_id: p.id, label: p.label, quantity, unit_price: p.price,
            amount: Number(p.price) * quantity * (['per_night', 'per_day'].includes(p.unit) ? c.nights : 1) };
        }).filter((item) => item.quantity > 0);
        const pickup = pickupFee(c);
        if (pickup > 0) itemRows.push({ booking_id: r.data.id, label: 'Host pickup fee', quantity: 1, unit_price: pickup, amount: pickup });
        if (itemRows.length) {
          const bookingItems = await supabase.from('booking_items').insert(itemRows);
          if (bookingItems.error) throw bookingItems.error;
        }
      }
      if (!payNow) { Alert.alert('Booking pending', 'Open My bookings → Pending and tap Pay now to complete your booking before it expires.'); toTrips(); return; }
      choosePayment(navigation, pkg
        ? { purpose: 'package', packageId: pkg.id, expectedTotal: grand }
        : { purpose: 'booking', bookingId: mainRow.id, useBalance, expectedTotal: grand });
    } catch (e) { Alert.alert('Could not save', e.message); } finally { setBusy(false); }
  };

  return (
    <ScrollView keyboardShouldPersistTaps="handled">
      <H>Complete your travel</H>
      <Muted style={{ marginHorizontal: 12 }}>Main booking: {listing.title} on {date} at {mainTime}{t ? `, pickup at ${t.pickupTime}` : ''}{t?.returnDate ? `, return ${t.returnDate} at ${t.returnTime}` : ''}. Tick what you want and untick to remove. ℹ️ Add-ons can happen during your main booking (for example, going out while you stay), but not at the same time as each other. Leave {GAP} minutes between add-ons.</Muted>

      <View style={{ flexDirection: 'row', paddingHorizontal: 12, flexWrap: 'wrap' }}>{Object.entries(GROUPS).map(([k, g]) => <Chip key={k} label={g.label} active={group === k} onPress={() => { setGroup(k); setPage(0); }} />)}</View>
      <Muted style={{ marginHorizontal: 12, marginTop: 6 }}>Within 40 km of {listing.title}. Available places are checked for {date}; add-on dates are locked to this booking day.</Muted>
      {near === null ? <Loader /> : near.length === 0 ? <Muted style={{ textAlign: 'center', margin: 20 }}>Nothing nearby yet.</Muted> :
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between' }}>{near.map((l) => { const c = chosen[l.id]; return (
          <Card key={l.id} style={{ width: '49%', marginHorizontal: 0, padding: 0, overflow: 'hidden', borderWidth: 2, borderColor: c ? C.primary : C.border }}>
            <TouchableOpacity onPress={() => toggle(l)} activeOpacity={0.75}>
              <View>
                <Img uri={l.photos?.[0] || null} category={l.category} style={{ height: 105 }} />
                <View style={{ position: 'absolute', left: 10, top: 10, backgroundColor: 'rgba(16,34,46,0.78)', borderRadius: 12, paddingHorizontal: 10, paddingVertical: 4 }}>
                  <Text style={{ color: '#fff', fontSize: 12, fontWeight: '700' }}>{CAT_BADGE[l.category] || l.category}</Text>
                </View>
                <View style={{ position: 'absolute', right: 10, top: 10, width: 28, height: 28, borderRadius: 14, backgroundColor: c ? C.primary : 'rgba(255,255,255,0.9)', alignItems: 'center', justifyContent: 'center' }}>
                  <Text style={{ color: c ? '#fff' : C.muted, fontWeight: '800' }}>{c ? '✓' : '+'}</Text>
                </View>
              </View>
              <View style={{ padding: 12 }}>
                <Text numberOfLines={2} style={{ fontWeight: '800', fontSize: 15 }}>{l.title}</Text>
                <Muted numberOfLines={2}>{l.location_name || l.region}{l.country ? `, ${l.country}` : ''}</Muted>
                <Muted>{l.distance_km != null ? `${Number(l.distance_km).toFixed(1)} km away · ` : ''}From {l.from_price != null ? formatMoney(l.from_price) : 'On request'}</Muted>
              </View>
            </TouchableOpacity>
            {c && <>
              <View style={{ flexDirection: 'row', alignItems: 'center' }}>
                <DateField style={{ flex: 1, marginRight: 8 }} value={c.date ? new Date(c.date + 'T12:00:00') : null} disabled suffix=" (booking date)" />
                {c.fixed ? <Text style={{ fontWeight: '700' }}>🕒 {c.time}</Text> : <TimeField value={c.time} onChange={(x) => setField(l.id, { time: x })} />}
              </View>
              {(STAY.includes(l.category) || (c.info?.accommodation_available && l.category !== 'attraction')) && <>
                <Stepper label="Nights" value={c.nights} onChange={(n) => setField(l.id, { nights: n })} min={1} max={30} />
                <Label>Final booked night</Label>
                <DateField
                  value={new Date(`${addDays(c.date, c.nights - 1)}T12:00:00`)}
                  minimumDate={new Date(`${c.date}T12:00:00`)}
                  onChange={(d) => setField(l.id, { nights: Math.max(1, Math.round((d.getTime() - new Date(`${c.date}T12:00:00`).getTime()) / 86400000) + 1) })}
                />
                {c.items.find((price) => price.kind === 'room') && <Stepper
                  label="Rooms"
                  value={c.rooms}
                  onChange={(n) => setField(l.id, { rooms: n })}
                  min={1}
                  max={Number(c.items.find((price) => price.kind === 'room').available_units) || 99}
                />}
              </>}
              {['guide', 'activity'].includes(l.category) && (
                <View style={{ marginTop: 8 }}>
                  <Muted>Meeting point and time</Muted>
                  <View style={{ flexDirection: 'row', flexWrap: 'wrap' }}>
                    <Chip label="Meeting point" active={c.meetingMode === 'meet'} onPress={() => setField(l.id, { meetingMode: 'meet' })} />
                    {c.info?.pickup_from_guest_location && <Chip label="Pickup from my location" active={c.meetingMode === 'pickup'} onPress={() => setField(l.id, { meetingMode: 'pickup' })} />}
                    <Chip label="I will travel myself" active={c.meetingMode === 'self'} onPress={() => setField(l.id, { meetingMode: 'self' })} />
                  </View>
                  {c.meetingMode === 'pickup'
                    ? <>
                        <Btn kind="ghost" title="📍 Choose pickup location" onPress={async () => {
                          const r = await pickLocation(navigation, 'Choose your activity pickup location');
                          if (r) setField(l.id, { pickupPoint: r });
                        }} />
                        {c.pickupPoint ? <Muted>📍 {c.pickupPoint.label}</Muted> : <Muted>Choose the exact pickup location.</Muted>}
                        {c.info?.pickup_times?.length
                          ? <View style={{ flexDirection: 'row', flexWrap: 'wrap' }}>{c.info.pickup_times.map((t) => <Chip key={t} label={`🕒 ${t}`} active={c.pickupTime === t} onPress={() => setField(l.id, { pickupTime: t })} />)}</View>
                          : <TimeField value={c.pickupTime} onChange={(t) => setField(l.id, { pickupTime: t })} />}
                        <Muted>Host vehicle · one-way pickup fee: {formatMoney(Number(c.info?.pickup_fee) || 0)} per booking</Muted>
                      </>
                    : c.meetingMode === 'meet'
                      ? <Muted>📍 {c.meetingPoint || 'Host meeting point'} · 🕒 {c.time}</Muted>
                      : <Muted>Travel to the activity yourself. No pickup fee applies.</Muted>}
                </View>
              )}
              {!!c.optional.length && <View style={{ marginTop: 6 }}>
                <Muted>Optional rooms, facilities and activities</Muted>
                <View style={{ flexDirection: 'row', flexWrap: 'wrap' }}>{c.optional.map((p) => <Chip key={p.id} label={`${c.items.some((item) => item.id === p.id) ? '✓ ' : '+ '}${p.label} · ${formatMoney(p.price)}${p.kind === 'room' ? ` · ${p.max_guests || 1} guests/room` : ''}`} active={c.items.some((item) => item.id === p.id)} onPress={() => togglePrice(l.id, p)} />)}</View>
              </View>}
              <Muted>{formatMoney(lineTotal(c))} for {guests} {guests === 1 ? 'guest' : 'guests'}</Muted>
              {overlapsBase(blockOf(c), baseBlocks) && <Muted style={{ color: C.ok }}>ℹ️ This is during your main booking. That's allowed.</Muted>}
            </>}
            <View style={{ flexDirection: 'row', marginTop: 6 }}>
              <Btn style={{ flex: 1, marginHorizontal: 3, marginVertical: 0 }} kind="ghost" title="Details" onPress={() => setDetailItem(l)} />
              <Btn style={{ flex: 1, marginHorizontal: 3, marginVertical: 0 }} title={c ? 'Remove' : 'Add'} onPress={() => toggle(l)} />
            </View>
          </Card>); })}</View>}
      {near !== null && (page > 0 || hasMore) && <View style={{ flexDirection: 'row', alignItems: 'center', marginHorizontal: 12, marginBottom: 8 }}>
        <Btn style={{ flex: 1 }} kind="ghost" title="← Previous" disabled={page === 0} onPress={() => setPage((n) => Math.max(0, n - 1))} />
        <Text style={{ paddingHorizontal: 10, fontWeight: '700' }}>Page {page + 1}</Text>
        <Btn style={{ flex: 1 }} kind="ghost" title="Next →" disabled={!hasMore} onPress={() => setPage((n) => n + 1)} />
      </View>}

      <View style={{ margin: 12 }}>
        {problems.map((p, i) => <Text key={i} style={{ color: C.danger, fontWeight: '700', marginBottom: 4 }}>⚠️ {p}</Text>)}
        {draft && <Text>Main booking: {formatMoney(draft.total - (draft.pickupFee || 0))}</Text>}
        {draft?.pickupFee > 0 && <Text>Host pickup fee: {formatMoney(draft.pickupFee)}</Text>}
        {transferPrice > 0 && <Text>Transfer: {formatMoney(transferPrice)}</Text>}
        <Text>Add-ons: {formatMoney(extrasTotal)}</Text>
        <Muted>Transport and pickup are optional; you can book without them.</Muted>
        <Text style={{ fontSize: 22, fontWeight: '800', marginVertical: 6 }}>Total: {formatMoney(grand)}</Text>
        <Btn title="Pay now" onPress={() => save(true)} disabled={busy || problems.length > 0} />
        <Btn kind="ghost" title="Pay later (saved in My Trips)" onPress={() => save(false)} disabled={busy || problems.length > 0} />
        <Muted style={{ marginTop: 4 }}>If you leave this screen without choosing, nothing is saved.</Muted>
      </View>
      <View style={{ height: 30 }} />
      <ListingInfoModal listing={detailItem} onClose={() => setDetailItem(null)} formatMoney={formatMoney} />
    </ScrollView>
  );
}
