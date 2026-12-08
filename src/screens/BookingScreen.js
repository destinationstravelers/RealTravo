import React, { useState, useMemo, useEffect } from 'react';
import { ScrollView, View, Text, Switch, Alert, TouchableOpacity, StyleSheet } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { supabase } from '../lib/supabase';
import { useAuth } from '../lib/AuthContext';
import { Btn, Input, Label, Muted, Stepper } from '../components/ui';
import TimeField from '../components/TimeField';
import DateField from '../components/DateField';
import PickupTimeField from '../components/PickupTimeField';
import PhoneField from '../components/PhoneField';
import RoutePreview from '../components/RoutePreview';
import { getPosition, reverseInfo, getDistanceKm } from '../lib/geo';
import { pickLocation } from '../lib/pickBus';
import { computeTotal, bestOffer, ymd, scheduleProblem, transferPrice } from '../lib/pricing';
import { mainBlocks, STAY } from '../lib/schedule';
import { tr } from '../i18n';
import { isValidContactPhone } from '../lib/phone';
import { C } from '../lib/theme';
import { audienceLabel } from '../lib/categories';

const CATEGORY_ICON = { hotel: 'bed', resort: 'sunny', campsite: 'bonfire', attraction: 'camera', event: 'ticket', guide: 'compass' };
const CATEGORY_LABEL = { guide: 'Trips & tours' };
const cap = (t) => (t ? String(t).charAt(0).toUpperCase() + String(t).slice(1) : '');

// Bookings that start within 12 hours are marked urgent automatically.
const URGENT_HOURS = 12;
const startsSoon = (day, t) => (new Date(`${day}T${t}:00`).getTime() - Date.now()) / 3600000 <= URGENT_HOURS;

/* ---------- small building blocks ---------- */
const Section = ({ icon, title, hint, right, children, style }) => (
  <View style={[s.section, style]}>
    <View style={s.sectionHead}>
      <View style={s.sectionIcon}><Ionicons name={icon} size={18} color={C.primary} /></View>
      <View style={{ flex: 1 }}>
        <Text style={s.sectionTitle}>{title}</Text>
        {hint ? <Text style={s.sectionHint}>{hint}</Text> : null}
      </View>
      {right}
    </View>
    {children}
  </View>
);

const Row = ({ label, children }) => (
  <View style={{ marginTop: 14 }}>
    <Text style={s.fieldLabel}>{label}</Text>
    {children}
  </View>
);

const Check = ({ on, onPress, disabled, children }) => (
  <TouchableOpacity disabled={disabled} onPress={onPress} activeOpacity={0.7} style={{ flexDirection: 'row', alignItems: 'center', paddingVertical: 8, opacity: disabled ? 0.7 : 1 }}>
    <Ionicons name={on ? 'checkbox' : 'square-outline'} size={24} color={on ? C.primary : '#9AA7A1'} style={{ marginRight: 10 }} />
    <View style={{ flex: 1 }}>{children}</View>
  </TouchableOpacity>
);

const Seg = ({ options, value, onChange }) => (
  <View style={s.seg}>
    {options.map(([k, label]) => (
      <TouchableOpacity key={k} onPress={() => onChange(k)} activeOpacity={0.8} style={[s.segItem, value === k && s.segItemOn]}>
        <Text style={[s.segText, value === k && s.segTextOn]}>{label}</Text>
      </TouchableOpacity>
    ))}
  </View>
);

const Pill = ({ icon, text, bg, fg }) => (
  <View style={[s.pill, { backgroundColor: bg }]}>
    <Ionicons name={icon} size={14} color={fg} />
    <Text style={[s.pillText, { color: fg }]}>{text}</Text>
  </View>
);

// Step 1: items, date, time, guests, nights, and pickup / drop-off / return. Nothing is saved yet.
export default function BookingScreen({ route, navigation }) {
  const { listing, prices, offers, pickup: pre, initialPriceId } = route.params; const { profile, formatMoney } = useAuth();
  const hasGuestBreakdown = ['hotel', 'resort', 'campsite', 'attraction'].includes(listing.category);
  const initialPrice = prices.find((price) => price.id === initialPriceId);
  const [sel, setSel] = useState(() => {
    if (!initialPriceId) return {};
    const initial = { [initialPriceId]: 1 };
    const selected = initialPrice;
    if (selected && ['facility', 'activity'].includes(selected.kind)) {
      prices.filter((price) => ['entrance', 'ticket'].includes(price.kind) && !price.is_optional && Number(price.price) > 0)
        .forEach((price) => { initial[price.id] = 1; });
    }
    return initial;
  });
  const [guestCount, setGuestCount] = useState(1);
  const [localAdults, setLocalAdults] = useState(1); const [localChildren, setLocalChildren] = useState(0);
  const [foreignAdults, setForeignAdults] = useState(0); const [foreignChildren, setForeignChildren] = useState(0);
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
  const priceSelection = useMemo(() => {
    if (!hasGuestBreakdown) return sel;
    const next = { ...sel };
    prices.forEach((price) => {
      if ((sel[price.id] || 0) > 0 && price.unit === 'per_person' && audienceGuests[price.audience] != null)
        next[price.id] = audienceGuests[price.audience];
    });
    return next;
  }, [sel, prices, hasGuestBreakdown, localAdults, localChildren, foreignAdults, foreignChildren]);
  const [days, setDays] = useState(() => (listing.schedule_type === 'tour' && listing.starts_on && listing.ends_on ? Math.max(1, Math.round((new Date(listing.ends_on) - new Date(listing.starts_on)) / 86400000) + 1) : 1));
  const fixedStart = (listing.category === 'event' || listing.schedule_type === 'one_time') ? (listing.event_date ? new Date(listing.event_date) : null) : (listing.schedule_type === 'tour' && listing.starts_on ? new Date(listing.starts_on + 'T12:00:00') : null);
  const isEvent = !!fixedStart; const isTour = listing.schedule_type === 'tour'; const isRange = listing.schedule_type === 'range' && !!listing.starts_on;
  const stayBooking = initialPrice ? initialPrice.kind === 'room' : STAY.includes(listing.category) || (listing.category !== 'attraction' && !!listing.accommodation_available);
  const rangeStart = isRange ? new Date(listing.starts_on + 'T00:00:00') : null;
  const [start, setStart] = useState(fixedStart);
  const [time, setTime] = useState(fixedStart && !isTour ? `${String(fixedStart.getHours()).padStart(2, '0')}:${String(fixedStart.getMinutes()).padStart(2, '0')}` : '');
  const [urgent, setUrgent] = useState(false); const [note, setNote] = useState(''); const [useBalance, setUseBalance] = useState(false);
  const [contactPhone, setContactPhone] = useState('');
  const [left, setLeft] = useState(undefined);
  const [roomAvailability, setRoomAvailability] = useState({});

  // Pickup / drop-off / return belong to the main booking only; the section stays closed unless preselected.
  const hostPickupListing = ['guide', 'activity'].includes(listing.category);
  const needsMeeting = !hostPickupListing;
  const [transfer, setTransfer] = useState(!hostPickupListing && !!pre?.loc); const [open, setOpen] = useState(!hostPickupListing && !!pre?.loc);
  const [tripType, setTripType] = useState('oneway');
  const [pickupLoc, setPickupLoc] = useState(pre?.loc || null); const [pickupTime, setPickupTime] = useState(pre?.time || null);
  const [sameDrop, setSameDrop] = useState(true); const [dropLoc, setDropLoc] = useState(null);
  const [returnDate, setReturnDate] = useState(null); const [returnTime, setReturnTime] = useState('');
  const [vehicles, setVehicles] = useState([]); const [vid, setVid] = useState(null);
  const [km, setKm] = useState(null); const [kmDrop, setKmDrop] = useState(null);
  const [meetingMode, setMeetingMode] = useState('meet');
  const [meetLoc, setMeetLoc] = useState(null); const [meetTime, setMeetTime] = useState('');

  const offer = bestOffer(offers, start);
  const calc = useMemo(() => computeTotal(priceSelection, prices, days, offer), [priceSelection, days, start]);
  const bump = (id, d) => {
    const price = prices.find((item) => item.id === id);
    setSel((current) => {
      const next = { ...current };
      if (hasGuestBreakdown && price?.unit === 'per_person' && audienceGuests[price.audience] != null) {
        next[id] = d < 0 ? 0 : next[id] ? 0 : 1;
        return next;
      }
      if (price?.kind === 'room') {
        prices.filter((item) => item.kind === 'room' && item.id !== id).forEach((item) => { next[item.id] = 0; });
        const available = roomAvailability[id] == null ? Number(price.available_units) || 99 : roomAvailability[id];
        next[id] = Math.max(0, Math.min(available, (next[id] || 0) + d));
      } else next[id] = Math.max(0, (next[id] || 0) + d);
      return next;
    });
  };
  const bal = Number(profile?.balance || 0);
  const endDate = () => { if (!start) return null; const e = new Date(start); e.setDate(e.getDate() + days - 1); return e; };
  const selectedRooms = prices.filter((price) => price.kind === 'room' && (sel[price.id] || 0) > 0);
  const roomCapacity = selectedRooms.reduce((sum, price) => sum + (sel[price.id] || 0) * (Number(price.max_guests) || 1), 0);
  const maxGuests = Math.max(1, Math.min(typeof left === 'number' ? left : 99, roomCapacity || 99));
  const isReturn = transfer && tripType === 'return';
  const retDate = returnDate && start && returnDate >= start ? returnDate : null;
  const startDay = start ? ymd(start) : ''; const endDay = endDate() ? ymd(endDate()) : '';
  const autoUrgent = !!(startDay && time && startsSoon(startDay, time));   // starts within 12 hours
  const isUrgent = urgent || autoUrgent;

  useEffect(() => { if (!contactPhone && profile?.phone) setContactPhone(profile.phone); }, [profile?.phone]);
  useEffect(() => {
    if (!needsMeeting) return;
    supabase.from('vehicles').select('*').eq('active', true).order('max_passengers').then(({ data }) => setVehicles(data || []));
  }, [needsMeeting]);
  useEffect(() => {
    if (!start) { setLeft(undefined); return; }
    supabase.rpc('get_availability', { p_listing: listing.id, p_start: ymd(start), p_end: ymd(endDate()) }).then(({ data }) => setLeft(data));
  }, [start, days]);
  useEffect(() => {
    if (start && endDate() < start) setDays(1);
  }, [start]);
  useEffect(() => {
    if (!start) { setRoomAvailability({}); return; }
    let active = true;
    Promise.all(prices.filter((price) => price.kind === 'room').map(async (price) => {
      const { data, error } = await supabase.rpc('get_price_availability', {
        p_price: price.id, p_start: ymd(start), p_end: ymd(endDate()),
      });
      if (error) throw error;
      return [price.id, data];
    })).then((entries) => { if (active) setRoomAvailability(Object.fromEntries(entries)); })
      .catch((error) => { if (active) Alert.alert('Could not check room availability', error.message); });
    return () => { active = false; };
  }, [start, days, prices]);
  useEffect(() => { if (!hasGuestBreakdown && guestCount > maxGuests) setGuestCount(maxGuests); }, [maxGuests, hasGuestBreakdown, guestCount]);
  useEffect(() => {
    if (!(isReturn && !sameDrop && dropLoc)) { setKmDrop(null); return; }
    getDistanceKm({ lat: listing.lat, lng: listing.lng }, dropLoc).then((r) => setKmDrop(r.km));
  }, [isReturn, sameDrop, dropLoc]);

  const mine = async (set) => { const p = await getPosition(); if (!p) return; const i = await reverseInfo(p.lat, p.lng); set({ lat: p.lat, lng: p.lng, label: i.label }); };
  const onMap = async (set, title) => { const r = await pickLocation(navigation, title); if (r) set(r); };

  const v = vehicles.find((x) => x.id === vid && x.max_passengers >= guests);
  const needVehicle = true;
  const tprice = transfer && v && km != null ? transferPrice(v, km) + (isReturn ? transferPrice(v, sameDrop ? km : (kmDrop ?? km)) : 0) : 0;
  const hostPickupFee = hostPickupListing && meetingMode === 'pickup' ? Number(listing.pickup_fee) || 0 : 0;
  const grandTotal = calc.total + tprice + hostPickupFee;

  /* ---------- checks ---------- */
  const problems = [];
  if (!start) problems.push('Choose your visit date.');
  if (!time) problems.push('Choose your visit time.');
  if (start && time) { const mp = scheduleProblem(listing, startDay, time); if (mp) problems.push(mp); }
  if (stayBooking && !selectedRooms.length) problems.push('Choose an accommodation type and the number of rooms.');
  if (guests < 1) problems.push('Choose at least one guest.');
  if (stayBooking && guests > roomCapacity) problems.push(`Your selected room${selectedRooms.length === 1 ? '' : 's'} can host up to ${roomCapacity} guests.`);
  selectedRooms.forEach((price) => {
    const available = roomAvailability[price.id];
    if (typeof available === 'number' && sel[price.id] > available)
      problems.push(`${price.label} has only ${available} room${available === 1 ? '' : 's'} available for these dates.`);
  });
  if (transfer) {
    if (!pickupLoc) problems.push('Choose your pickup place.');
    if (!pickupTime) problems.push('Choose your pickup time.');
    else if (listing.pickup_times?.length && !listing.pickup_times.includes(pickupTime)) problems.push('Choose one of the host pickup times.');
    if (isReturn && !sameDrop && !dropLoc) problems.push('Choose your drop-off place.');
    if (isReturn && !returnDate) problems.push('Choose your return date.');
    if (isReturn && !returnTime) problems.push('Choose your return time.');
    if (needVehicle && !v) problems.push('Choose a vehicle that fits your group.');
    if (v && pickupLoc && km == null) problems.push('Calculating the pickup distance, please wait.');
    if (pickupTime && new Date(`${startDay}T${pickupTime}:00`).getTime() < Date.now() + 3600000) problems.push('Pickup must be at least 1 hour from now.');
  }
  if (hostPickupListing) {
    if (meetingMode === 'pickup' && !listing.pickup_from_guest_location) problems.push('Guest pickup is not available for this activity.');
    if (meetingMode === 'pickup' && !meetLoc) problems.push('Choose your activity pickup location.');
    if (meetingMode === 'pickup' && !meetTime) problems.push('Choose your activity pickup time.');
    if (meetingMode === 'meet' && (!listing.meeting_point || listing.meeting_point_lat == null)) problems.push('This activity has no host meeting point.');
  }
  const schedulePickupTime = hostPickupListing && meetingMode === 'pickup' ? meetTime : pickupTime;
  const tdraft = schedulePickupTime ? { pickupTime: schedulePickupTime, returnDate: transfer && isReturn && retDate ? ymd(retDate) : null, returnTime: transfer && isReturn && retDate ? returnTime : null } : null;
  const mb = start && time ? mainBlocks(listing, startDay, endDay, time, tdraft) : { blocks: [], problems: [] };
  mb.problems.forEach((m) => problems.push(m));
  const problem = problems[0];

  const next = async () => {
    if (problem) return Alert.alert('Please check', problems.join('\n'));
    for (const price of selectedRooms) {
      const { data: available, error } = await supabase.rpc('get_price_availability', {
        p_price: price.id, p_start: startDay, p_end: endDay,
      });
      if (error) return Alert.alert('Could not check room availability', error.message);
      if (typeof available === 'number' && available < sel[price.id])
        return Alert.alert('Room availability', `${price.label} has only ${available} rooms available for these dates.`);
    }
    const phoneForBooking = profile?.phone || contactPhone;
    if (!profile?.phone && !isValidContactPhone(contactPhone)) return Alert.alert('Phone number', 'Enter a valid phone number to continue.');
    if (!calc.items.length && !listing.entrance_fee_free) return Alert.alert('Select at least one item (activities can be skipped, but pick entrance / room / ticket)');
    navigation.navigate('AddOns', { listing, draft: {
      guests, adults, children,
      localAdults: hasGuestBreakdown ? localAdults : null,
      localChildren: hasGuestBreakdown ? localChildren : null,
      foreignAdults: hasGuestBreakdown ? foreignAdults : null,
      foreignChildren: hasGuestBreakdown ? foreignChildren : null,
      start: startDay, end: endDay, days, time, urgent: urgent || startsSoon(startDay, time), note, contactPhone: phoneForBooking,
      meetingMode: hostPickupListing ? meetingMode : null,
      meetingPoint: ['guide', 'activity'].includes(listing.category) ? listing.meeting_point : null,
      meetingLat: ['guide', 'activity'].includes(listing.category) ? listing.meeting_point_lat : null,
      meetingLng: ['guide', 'activity'].includes(listing.category) ? listing.meeting_point_lng : null,
      meetingPickup: hostPickupListing && meetingMode === 'pickup' ? meetLoc : null,
      meetingPickupTime: hostPickupListing && meetingMode === 'pickup' ? meetTime : null,
      pickupFee: hostPickupFee,
      transfer: transfer ? { tripType, pickup: pickupLoc, pickupTime, dropoff: isReturn ? (sameDrop ? pickupLoc : dropLoc) : null,
        returnDate: isReturn ? ymd(retDate) : null, returnTime: isReturn ? returnTime : null,
        vehicle: v ? { id: v.id } : null, km, kmDrop: isReturn ? (sameDrop ? km : kmDrop) : null, price: tprice,
        meetingMode, meetingPoint: listing.meeting_point, meetingLat: listing.meeting_point_lat, meetingLng: listing.meeting_point_lng } : null,
      items: calc.items, subtotal: calc.subtotal + hostPickupFee, discount: calc.discount, total: calc.total + hostPickupFee, useBalance } });
  };

  const LocBtns = ({ set, title, loc }) => (
    <>
      <View style={{ flexDirection: 'row' }}>
        <TouchableOpacity style={[s.locBtn, { marginRight: 6 }]} onPress={() => mine(set)} activeOpacity={0.7}>
          <Ionicons name="locate" size={16} color={C.primary} /><Text style={s.locBtnText}>My location</Text>
        </TouchableOpacity>
        <TouchableOpacity style={[s.locBtn, { marginLeft: 6 }]} onPress={() => onMap(set, title)} activeOpacity={0.7}>
          <Ionicons name="map-outline" size={16} color={C.primary} /><Text style={s.locBtnText}>Search or map</Text>
        </TouchableOpacity>
      </View>
      {loc ? (
        <View style={s.locChosen}><Ionicons name="location" size={16} color={C.primary} /><Text style={s.locChosenText} numberOfLines={2}>{loc.label}</Text></View>
      ) : null}
    </>
  );

  const availability = left === undefined ? null
    : left === null ? <Pill icon="checkmark-circle" text="Available" bg="#E3F3EA" fg="#1E7A4C" />
    : left === 0 ? <Pill icon="close-circle" text="Fully booked for these dates" bg="#FBE7E5" fg={C.danger} />
    : <Pill icon="checkmark-circle" text={`${left} places left for these dates`} bg="#E3F3EA" fg="#1E7A4C" />;

  const picked = Object.values(sel).reduce((a, b) => a + b, 0);

  return (
    <View style={s.screen}>
      <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={{ paddingBottom: 24 }}>
        {/* ---------- Header ---------- */}
        <View style={s.hero}>
          <View style={s.steps}>
            {['Details', 'Add-ons', 'Payment'].map((label, i) => (
              <View key={label} style={{ flex: 1, marginRight: i < 2 ? 6 : 0 }}>
                <View style={[s.stepBar, i === 0 && s.stepBarOn]} />
                <Text style={[s.stepLabel, i === 0 && s.stepLabelOn]}>{label}</Text>
              </View>
            ))}
          </View>
          <View style={s.heroRow}>
            <View style={s.heroIcon}><Ionicons name={CATEGORY_ICON[listing.category] || 'location'} size={26} color="#fff" /></View>
            <View style={{ flex: 1 }}>
              <Text style={s.heroTitle} numberOfLines={2}>{initialPrice?.label || listing.title}</Text>
              <Text style={s.heroSub}>{initialPrice
                ? `${initialPrice.kind === 'room' ? 'Accommodation type' : initialPrice.kind === 'activity' ? 'Activity' : initialPrice.kind} · ${listing.title} · Choose your date`
                : `${listing.category ? `${CATEGORY_LABEL[listing.category] || cap(listing.category)} · ` : ''}Choose your items, date and pickup`}</Text>
            </View>
          </View>
        </View>

        <View style={{ paddingHorizontal: 14 }}>
          {offer && (
            <View style={s.offer}>
              <Ionicons name="flame" size={20} color="#B45309" />
              <View style={{ flex: 1, marginLeft: 10 }}>
                <Text style={s.offerTitle}>{offer.title}</Text>
                <Text style={s.offerSub}>{offer.percent_off}% off applied{calc.discount ? ` · you save ${formatMoney(calc.discount)}` : ''}</Text>
              </View>
            </View>
          )}

          {/* ---------- Items ---------- */}
          <Section icon="pricetags-outline" title={initialPrice ? (initialPrice.kind === 'room' ? 'Accommodation type' : initialPrice.kind === 'activity' ? 'Activity' : 'Booking item') : 'Select items'} hint={initialPrice ? 'This booking is for the selected option and any required admission fee.' : picked ? `${picked} selected` : 'Pick what you want to book'}>
            {prices.filter((price) => price.is_available !== false).map((p, i) => {
              const isGuestPrice = hasGuestBreakdown && p.unit === 'per_person' && audienceGuests[p.audience] != null;
              const q = isGuestPrice ? ((sel[p.id] || 0) ? priceSelection[p.id] || 0 : 0) : sel[p.id] || 0;
              const maxQuantity = p.kind === 'room'
                ? (roomAvailability[p.id] == null ? Number(p.available_units) || 99 : roomAvailability[p.id])
                : 99;
              return (
                <View key={p.id} style={[s.item, i > 0 && s.itemDivider]}>
                  <View style={{ flex: 1, paddingRight: 8 }}>
                    <Text style={s.itemTitle}>{p.label}</Text>
                    <Text style={s.itemMeta}>{p.kind === 'room'
                      ? `${p.max_guests || 1} guests per room · ${typeof roomAvailability[p.id] === 'number' ? `${roomAvailability[p.id]} rooms left` : roomAvailability[p.id] === null ? 'unlimited rooms' : 'checking rooms'}`
                      : `${audienceLabel(p.audience)} · ${p.unit.replace('_', ' ')}${p.is_optional ? ' · optional' : ''}`}</Text>
                    <Text style={s.itemPrice}>{Number(p.price) === 0 ? 'Free' : formatMoney(p.price)}</Text>
                  </View>
                  <View style={s.qty}>
                    <TouchableOpacity disabled={isGuestPrice && !sel[p.id]} onPress={() => bump(p.id, -1)} style={[s.qtyBtn, (isGuestPrice ? !sel[p.id] : q === 0) && { opacity: 0.4 }]} hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}>
                      <Ionicons name="remove" size={18} color={C.primary} />
                    </TouchableOpacity>
                    <Text style={s.qtyNum}>{q}</Text>
                    <TouchableOpacity disabled={isGuestPrice ? !!sel[p.id] : q >= maxQuantity || maxQuantity === 0} onPress={() => bump(p.id, 1)} style={[s.qtyBtn, s.qtyBtnOn, (isGuestPrice ? !!sel[p.id] : q >= maxQuantity || maxQuantity === 0) && { opacity: 0.4 }]} hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}>
                      <Ionicons name="add" size={18} color="#fff" />
                    </TouchableOpacity>
                  </View>
                </View>
              );
            })}
          </Section>

          {/* ---------- Date, guests ---------- */}
          <Section icon="calendar-outline" title={`${tr('date')} and guests`} right={availability}>
            <Row label={`${tr('date')} and time`}>
              <View style={{ flexDirection: 'row', alignItems: 'center' }}>
                <DateField style={{ flex: 1, marginRight: 8 }} value={start} disabled={isEvent} suffix={isEvent ? ' (fixed date)' : ''}
                  minimumDate={rangeStart && rangeStart > new Date() ? rangeStart : new Date()}
                  maximumDate={isRange && listing.ends_on ? new Date(listing.ends_on + 'T23:00:00') : undefined} onChange={setStart} />
                {isEvent
                  ? <View style={s.fixedTime}><Ionicons name="time-outline" size={16} color={C.primary} /><Text style={s.fixedTimeText}>{time}</Text></View>
                  : <TimeField value={time} onChange={setTime} />}
              </View>
            </Row>
            {stayBooking && <>
              <Row label="Final booked night">
                <DateField
                  value={endDate()}
                  minimumDate={start || new Date()}
                  onChange={(date) => {
                    if (!start) return;
                    const startAtNoon = new Date(`${ymd(start)}T12:00:00`);
                    const endAtNoon = new Date(`${ymd(date)}T12:00:00`);
                    setDays(Math.max(1, Math.round((endAtNoon.getTime() - startAtNoon.getTime()) / 86400000) + 1));
                  }}
                />
              </Row>
              <Stepper label={selectedRooms.length ? `Nights for ${selectedRooms[0].label}` : 'Nights'} value={days} onChange={setDays} min={1} max={30} />
            </>}
            {hasGuestBreakdown ? <>
              <Stepper label="Local adults" value={localAdults} onChange={setLocalAdults} min={0} max={Math.max(localAdults, maxGuests - (guests - localAdults))} />
              <Stepper label="Local children" value={localChildren} onChange={setLocalChildren} min={0} max={Math.max(localChildren, maxGuests - (guests - localChildren))} />
              <Stepper label="Foreign adults" value={foreignAdults} onChange={setForeignAdults} min={0} max={Math.max(foreignAdults, maxGuests - (guests - foreignAdults))} />
              <Stepper label="Foreign children" value={foreignChildren} onChange={setForeignChildren} min={0} max={Math.max(foreignChildren, maxGuests - (guests - foreignChildren))} />
              <Muted>{adults} adults · {children} children · {guests} total guests</Muted>
            </> : <Stepper label={tr('guests')} value={guestCount} onChange={setGuestCount} min={1} max={maxGuests} />}
          </Section>

          {/* ---------- Contact ---------- */}
          <Section icon="person-circle-outline" title="Contact details" hint="The host uses this to reach you about your booking">
            {!profile?.phone && <Row label="Contact phone number"><PhoneField country={profile?.country || ''} value={contactPhone} onChange={setContactPhone} /></Row>}
            <Row label="Other interests or requests for the host"><Input multiline value={note} onChangeText={setNote} placeholder="Anything else you are interested in or would like the host to know?" /></Row>
            <View style={s.switchRow}>
              <Ionicons name="flash-outline" size={20} color={isUrgent ? C.danger : C.primary} style={{ marginRight: 10 }} />
              <Text style={s.switchText}>{tr('urgent')}</Text>
              <Switch value={isUrgent} disabled={autoUrgent} onValueChange={setUrgent} trackColor={{ true: autoUrgent ? C.danger : C.primary }} />
            </View>
            {autoUrgent && (
              <View style={s.urgentNote}>
                <Ionicons name="flash" size={16} color={C.danger} />
                <Text style={s.urgentNoteText}>This booking starts within 12 hours, so it is marked urgent for the host automatically.</Text>
              </View>
            )}
            {bal > 0 && (
              <View style={s.switchRow}>
                <Ionicons name="wallet-outline" size={20} color={C.primary} style={{ marginRight: 10 }} />
                <Text style={s.switchText}>Use account balance ({formatMoney(bal)})</Text>
                <Switch value={useBalance} onValueChange={setUseBalance} trackColor={{ true: C.primary }} />
              </View>
            )}
          </Section>

          {/* ---------- Pickup and return (last section, unticked and closed until the guest ticks it) ---------- */}
          {hostPickupListing && (
            <Section icon="location-outline" title="How will you join?" hint="Choose host pickup, the host meeting point, or travel on your own">
              <Seg value={meetingMode} onChange={setMeetingMode} options={[
                ...(listing.pickup_from_guest_location ? [['pickup', 'Host pickup']] : []),
                ['meet', 'Meeting point'],
                ['self', 'I will travel myself'],
              ]} />
              {meetingMode === 'pickup'
                ? <>
                    <Row label="Your pickup location"><LocBtns set={setMeetLoc} title="Choose your activity pickup location" loc={meetLoc} /></Row>
                    <Row label="Pickup time"><PickupTimeField times={listing.pickup_times} value={meetTime || listing.pickup_times?.[0] || '08:00'} onChange={setMeetTime} /></Row>
                    <Text style={s.sectionHint}>One-way pickup to the host meeting point · host vehicle · {formatMoney(hostPickupFee)} per booking</Text>
                  </>
                : meetingMode === 'meet'
                  ? <><Row label="Host meeting point"><Muted>{listing.meeting_point || 'The host has not added a meeting point.'}</Muted></Row><Text style={s.sectionHint}>Meeting time: {time}</Text></>
                  : <Text style={s.sectionHint}>Make your own way to the activity. No pickup fee applies.</Text>}
            </Section>
          )}
          {needsMeeting && (
            <Section
              icon="car-outline"
              title="Pickup and drop-off (optional)"
              hint={transfer ? 'Choose pickup only or pickup with a return drop-off.' : 'Transport is optional. You can continue without choosing pickup.'}
              style={transfer ? { borderColor: C.primary, borderWidth: 1.5 } : null}
              right={<Switch value={transfer} onValueChange={(on) => { setTransfer(on); setOpen(on); }} trackColor={{ true: C.primary }} />}
            >
              {transfer && (
                <TouchableOpacity onPress={() => setOpen(!open)} activeOpacity={0.7} style={s.collapse}>
                  <Text style={s.collapseText} numberOfLines={1}>
                    {open ? 'Hide transfer details' : pickupLoc ? pickupLoc.label : 'Choose pickup place, time and vehicle'}
                    {!open && tprice > 0 ? ` · ${formatMoney(tprice)}` : ''}
                  </Text>
                  <Ionicons name={open ? 'chevron-up' : 'chevron-down'} size={18} color={C.primary} />
                </TouchableOpacity>
              )}
              {transfer && open && <>
                <Seg value={tripType} onChange={setTripType} options={[['oneway', 'Pickup only'], ['return', 'Pickup + drop-off']]} />
                <Row label="Pickup place"><LocBtns set={setPickupLoc} title="Choose your pickup location" loc={pickupLoc} /></Row>
                <Row label="Pickup time"><PickupTimeField times={listing.pickup_times} value={pickupTime} onChange={setPickupTime} /></Row>
                <View style={{ marginTop: 10 }}><RoutePreview from={pickupLoc} to={{ lat: listing.lat, lng: listing.lng }} onKm={setKm} /></View>
                {isReturn && <>
                  <Check on={sameDrop} onPress={() => setSameDrop(!sameDrop)}><Text style={{ color: '#14231C' }}>Drop me back at the pickup place</Text></Check>
                  {!sameDrop && <Row label="Drop-off place"><LocBtns set={setDropLoc} title="Choose your drop-off location" loc={dropLoc} /></Row>}
                  <Row label="Return date and time">
                    <View style={{ flexDirection: 'row' }}>
                      <DateField style={{ flex: 1, marginRight: 8 }} value={retDate} minimumDate={start || new Date()} onChange={setReturnDate} />
                      <TimeField value={returnTime} onChange={setReturnTime} />
                    </View>
                  </Row>
                </>}
                <Row label={needVehicle ? 'Vehicle' : 'Vehicle (optional)'}>
                  {vehicles.map((x) => {
                    const fits = x.max_passengers >= guests; const on = vid === x.id;
                    return (
                      <TouchableOpacity key={x.id} disabled={!fits} activeOpacity={0.8} onPress={() => setVid(on && !needVehicle ? null : x.id)}
                        style={[s.vehicle, on && s.vehicleOn, !fits && { opacity: 0.4 }]}>
                        <Ionicons name={on ? 'radio-button-on' : 'radio-button-off'} size={20} color={on ? C.primary : '#9AA7A1'} style={{ marginRight: 10 }} />
                        <View style={{ flex: 1 }}>
                          <Text style={s.itemTitle}>{x.name}</Text>
                          <Text style={s.itemMeta}>Up to {x.max_passengers} · {formatMoney(x.price_per_km)}/km + {formatMoney(x.base_fee)}</Text>
                        </View>
                      </TouchableOpacity>
                    );
                  })}
                </Row>
                <View style={s.transferPrice}>
                  <Text style={s.transferPriceLabel}>Transfer price{isReturn ? ' (both ways)' : ''}{km != null ? ` · ${km} km` : ''}</Text>
                  <Text style={s.transferPriceValue}>{formatMoney(tprice)}</Text>
                </View>
                <Text style={s.sectionHint}>The host sees the pickup, drop-off and return in the booking, email and notification.</Text>
              </>}
            </Section>
          )}

          {problems.length > 0 && (
            <View style={s.problems}>
              <Ionicons name="alert-circle" size={20} color={C.danger} style={{ marginRight: 10, marginTop: 1 }} />
              <View style={{ flex: 1 }}>
                <Text style={s.problemsTitle}>Fix before you continue</Text>
                {problems.map((p, i) => <Text key={i} style={s.problemsText}>{p}</Text>)}
              </View>
            </View>
          )}

          <Muted style={{ textAlign: 'center', marginTop: 6 }}>Next you can add accommodation, activities and events, then pay now or pay later.</Muted>
        </View>
      </ScrollView>

      {/* ---------- Sticky total bar ---------- */}
      <View style={s.footer}>
        <View style={{ flex: 1 }}>
          <Text style={s.footerLabel}>{tr('total')}</Text>
          <Text style={s.footerTotal}>{formatMoney(grandTotal)}</Text>
          <Text style={s.footerBreak} numberOfLines={1}>
            Booking {formatMoney(calc.total)}{transfer ? ` · Transfer ${formatMoney(tprice)}` : ''}{hostPickupFee > 0 ? ` · Host pickup ${formatMoney(hostPickupFee)}` : ''}
          </Text>
        </View>
        <View style={{ width: 150 }}>
          <Btn title="Continue" onPress={next} disabled={left === 0 || !!problem} />
        </View>
      </View>
    </View>
  );
}

const s = StyleSheet.create({
  screen: { flex: 1, backgroundColor: '#F6F8F7' },

  hero: { backgroundColor: C.primary, paddingHorizontal: 18, paddingTop: 16, paddingBottom: 26, borderBottomLeftRadius: 26, borderBottomRightRadius: 26, marginBottom: 14 },
  steps: { flexDirection: 'row', marginBottom: 18 },
  stepBar: { height: 4, borderRadius: 2, backgroundColor: 'rgba(255,255,255,0.28)' },
  stepBarOn: { backgroundColor: '#fff' },
  stepLabel: { color: 'rgba(255,255,255,0.65)', fontSize: 12, marginTop: 6 },
  stepLabelOn: { color: '#fff', fontWeight: '700' },
  heroRow: { flexDirection: 'row', alignItems: 'center' },
  heroIcon: { width: 52, height: 52, borderRadius: 16, backgroundColor: 'rgba(255,255,255,0.18)', alignItems: 'center', justifyContent: 'center', marginRight: 14 },
  heroTitle: { color: '#fff', fontSize: 22, fontWeight: '800', lineHeight: 27 },
  heroSub: { color: 'rgba(255,255,255,0.85)', fontSize: 13.5, marginTop: 3 },

  offer: { flexDirection: 'row', alignItems: 'center', backgroundColor: '#FEF3DC', borderRadius: 14, padding: 12, marginBottom: 12, borderWidth: 1, borderColor: '#F6DDA5' },
  offerTitle: { color: '#7A4A0B', fontWeight: '800', fontSize: 14 },
  offerSub: { color: '#9A6420', fontSize: 12.5, marginTop: 1 },

  section: { backgroundColor: '#fff', borderRadius: 18, padding: 16, marginBottom: 12, borderWidth: 1, borderColor: C.border },
  sectionHead: { flexDirection: 'row', alignItems: 'center' },
  sectionIcon: { width: 34, height: 34, borderRadius: 10, backgroundColor: '#E3EDE8', alignItems: 'center', justifyContent: 'center', marginRight: 10 },
  sectionTitle: { fontSize: 16, fontWeight: '800', color: '#14231C' },
  sectionHint: { fontSize: 12.5, color: '#6B7A73', marginTop: 2, lineHeight: 17 },
  fieldLabel: { fontSize: 13, fontWeight: '700', color: '#3B4A43', marginBottom: 6 },

  pill: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 9, paddingVertical: 5, borderRadius: 14, maxWidth: 150 },
  pillText: { fontSize: 11.5, fontWeight: '700', marginLeft: 4, flexShrink: 1 },

  item: { flexDirection: 'row', alignItems: 'center', paddingVertical: 12 },
  itemDivider: { borderTopWidth: StyleSheet.hairlineWidth, borderColor: C.border },
  itemTitle: { fontSize: 15, fontWeight: '700', color: '#14231C' },
  itemMeta: { fontSize: 12.5, color: '#6B7A73', marginTop: 2 },
  itemPrice: { fontSize: 14, fontWeight: '800', color: C.primary, marginTop: 4 },
  qty: { flexDirection: 'row', alignItems: 'center' },
  qtyBtn: { width: 32, height: 32, borderRadius: 16, borderWidth: 1.5, borderColor: C.primary, alignItems: 'center', justifyContent: 'center' },
  qtyBtnOn: { backgroundColor: C.primary },
  qtyNum: { minWidth: 30, textAlign: 'center', fontSize: 16, fontWeight: '800', color: '#14231C' },

  fixedTime: { flexDirection: 'row', alignItems: 'center', backgroundColor: '#E3EDE8', borderRadius: 10, paddingHorizontal: 12, paddingVertical: 10 },
  fixedTimeText: { color: C.primary, fontWeight: '800', marginLeft: 6 },

  switchRow: { flexDirection: 'row', alignItems: 'center', marginTop: 14 },
  switchText: { flex: 1, color: '#14231C', fontSize: 14.5 },

  collapse: { flexDirection: 'row', alignItems: 'center', backgroundColor: '#F2F8F5', borderRadius: 12, paddingHorizontal: 12, paddingVertical: 11, marginTop: 12 },
  collapseText: { flex: 1, color: C.primary, fontWeight: '700', fontSize: 13.5, marginRight: 8 },

  seg: { flexDirection: 'row', backgroundColor: '#EEF1EF', borderRadius: 12, padding: 3, marginTop: 14 },
  segItem: { flex: 1, paddingVertical: 9, borderRadius: 10, alignItems: 'center' },
  segItemOn: { backgroundColor: '#fff' },
  segText: { color: '#6B7A73', fontWeight: '600', fontSize: 13.5 },
  segTextOn: { color: C.primary, fontWeight: '800' },

  locBtn: { flex: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', paddingVertical: 11, borderRadius: 12, borderWidth: 1.5, borderColor: C.border, backgroundColor: '#fff' },
  locBtnText: { color: C.primary, fontWeight: '700', marginLeft: 6, fontSize: 13.5 },
  locChosen: { flexDirection: 'row', alignItems: 'center', marginTop: 8, backgroundColor: '#F2F8F5', borderRadius: 10, padding: 10 },
  locChosenText: { flex: 1, marginLeft: 6, color: '#14231C', fontSize: 13 },

  vehicle: { flexDirection: 'row', alignItems: 'center', padding: 12, borderRadius: 14, borderWidth: 1.5, borderColor: C.border, marginBottom: 8, backgroundColor: '#fff' },
  vehicleOn: { borderColor: C.primary, backgroundColor: '#F2F8F5' },
  transferPrice: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', backgroundColor: '#E3EDE8', borderRadius: 12, padding: 12, marginTop: 6, marginBottom: 8 },
  transferPriceLabel: { flex: 1, color: '#14231C', fontWeight: '600', fontSize: 13.5 },
  transferPriceValue: { color: C.primary, fontWeight: '800', fontSize: 16 },

  urgentNote: { flexDirection: 'row', alignItems: 'center', backgroundColor: '#FDF1F0', borderRadius: 10, padding: 10, marginTop: 10 },
  urgentNoteText: { flex: 1, marginLeft: 8, color: '#8A2B22', fontSize: 12.5, lineHeight: 17 },

  problems: { flexDirection: 'row', backgroundColor: '#FDF1F0', borderRadius: 14, padding: 12, borderWidth: 1, borderColor: '#F3C9C5', marginBottom: 10 },
  problemsTitle: { color: C.danger, fontWeight: '800', fontSize: 14, marginBottom: 2 },
  problemsText: { color: '#8A2B22', fontSize: 13, lineHeight: 18, marginTop: 2 },

  footer: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 16, paddingTop: 12, paddingBottom: 18, backgroundColor: '#fff', borderTopWidth: 1, borderColor: C.border },
  footerLabel: { fontSize: 12, color: '#6B7A73' },
  footerTotal: { fontSize: 22, fontWeight: '800', color: '#14231C' },
  footerBreak: { fontSize: 11.5, color: '#8A9892', marginTop: 1 },
});