import React, { useEffect, useRef, useState } from 'react';
import { BackHandler, ScrollView, View, Text, Linking, Alert, Dimensions, TouchableOpacity } from 'react-native';
import MapView, { Marker } from '../components/SafeMap';
import { Ionicons } from '@expo/vector-icons';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useVideoPlayer, VideoView } from 'expo-video';
import { supabase } from '../lib/supabase';
import { useAuth } from '../lib/AuthContext';
import { Btn, Card, H, Muted, Loader, SaveButton } from '../components/ui';
import ShareButton from '../components/ShareButton';
import Img from '../components/Img';
import { bestOffer, ymd } from '../lib/pricing';
import { DAYS, DAY_NAMES } from '../lib/categories';
import { tr } from '../i18n';
import { C } from '../lib/theme';

const W = Dimensions.get('window').width;
const BAR_KINDS = { hotel: ['room'], resort: ['room'], airbnb: ['room'], campsite: ['entrance'], attraction: ['entrance', 'ticket', 'activity'], activity: ['entrance', 'activity', 'ticket'], event: ['ticket'], guide: ['guide'] };
const PER = { per_night: '/ night', per_person: '/ person', per_group: '/ group', per_day: '/ day' };
const CAT_LABEL = { hotel: '🏨 Hotel', resort: '🌴 Resort', campsite: '⛺ Campsite', attraction: '📷 Attraction', airbnb: '🏡 Airbnb · Accommodation', activity: '🎯 Activity', guide: '🧭 Guide', event: '🎟️ Event' };
const ROOM_CATS = ['hotel', 'resort', 'campsite', 'airbnb'];

function ListingVideo({ uri }) {
  const player = useVideoPlayer(uri);
  return <VideoView player={player} style={{ width: '100%', height: 210 }} contentFit="cover" nativeControls />;
}

// What the fixed bottom bar shows: price, entrance fee or tickets, depending on the category
function barInfo(l, prices, formatMoney) {
  const activePrices = prices.filter((p) => p.is_available !== false
    && !(l.category === 'attraction' && ['room', 'facility'].includes(p.kind)));
  let pool = activePrices.filter((p) => (BAR_KINDS[l.category] || []).includes(p.kind));
  if (!pool.length) pool = activePrices;
  const min = pool.length ? Math.min(...pool.map((p) => Number(p.price))) : null;
  const per = PER[pool.find((p) => Number(p.price) === min)?.unit] || '';
  if (['campsite', 'attraction'].includes(l.category)) {
    if (l.entrance_fee_free || min === 0) return { label: 'Entrance fee', value: 'Free', per: '' };
    return min === null ? { label: 'Entrance fee', value: 'On request', per: '' } : { label: 'Entrance from', value: formatMoney(min), per };
  }
  if (min === null) return { label: 'Price', value: 'On request', per: '' };
  const label = l.category === 'event' ? 'Tickets from' : ROOM_CATS.includes(l.category) ? 'Room from' : 'From';
  return { label, value: min === 0 ? 'Free' : formatMoney(min), per };
}
const today = () => ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'][new Date().getDay()];

export default function ListingDetail({ route, navigation }) {
  const { id, priceId } = route.params; const { session, ensureLogin, isProvider, formatMoney } = useAuth(); const insets = useSafeAreaInsets();
  const [l, setL] = useState(null); const [venue, setVenue] = useState(null); const [prices, setPrices] = useState([]); const [offers, setOffers] = useState([]);
  const [pricesLoaded, setPricesLoaded] = useState(false);
  const [reviews, setReviews] = useState([]); const [contact, setContact] = useState(null);
  const [slide, setSlide] = useState(0); const [left, setLeft] = useState(null);
  const [galleryOpen, setGalleryOpen] = useState(false); const [galleryIndex, setGalleryIndex] = useState(0);
  const galleryRef = useRef(null);

  useEffect(() => {
    (async () => {
      const [a, b, c, d] = await Promise.all([
        supabase.from('listings').select('*, providers(business_name)').eq('id', id).single(),
        supabase.from('listing_prices').select('*').eq('listing_id', id).order('kind'),
        supabase.from('offers').select('*').eq('listing_id', id),
        supabase.from('reviews').select('rating,comment,created_at').eq('listing_id', id).order('created_at', { ascending: false }).limit(10)]);
      if (a.error) { Alert.alert('Could not load listing', a.error.message); return; }
      let linkedVenue = null;
      if (a.data.parent_listing_id) {
        const { data, error } = await supabase.from('listings')
          .select('id,title,category,description,country,region,location_name,lat,lng,facilities,opening_hours,open_days,open_time,close_time')
          .eq('id', a.data.parent_listing_id).maybeSingle();
        if (error) Alert.alert('Could not load venue details', error.message);
        else linkedVenue = data;
      }
      setVenue(linkedVenue);
      setL(a.data); setPrices(b.data || []); setPricesLoaded(true); setOffers(c.data || []); setReviews(d.data || []);
      const day = ymd(new Date());
      supabase.rpc('get_availability', { p_listing: id, p_start: day, p_end: day }).then(({ data }) => setLeft(data));
      if (session) { const r = await supabase.rpc('get_listing_contact', { p_listing: id }); if (!r.error) setContact(r.data); }
    })();
  }, [id, session?.user?.id]);

  useEffect(() => {
    if (!galleryOpen) return undefined;
    const subscription = BackHandler.addEventListener('hardwareBackPress', () => {
      setGalleryOpen(false);
      return true;
    });
    return () => subscription.remove();
  }, [galleryOpen]);

  const book = (initialPriceId) => {
    const selected = initialPriceId ? prices.find((price) => price.id === initialPriceId) : null;
    if (initialPriceId && !selected) return Alert.alert('Option unavailable', 'This accommodation or activity is no longer available.');
    if (selected && l.category === 'attraction' && ['room', 'facility'].includes(selected.kind))
      return Alert.alert('Option unavailable', 'Attractions do not offer accommodation or facilities.');
    if (selected?.is_available === false) return Alert.alert('Option unavailable', 'This option is currently unavailable for booking.');
    const requiredAdmission = selected && ['facility', 'activity'].includes(selected.kind)
      ? prices.filter((price) => ['entrance', 'ticket'].includes(price.kind) && !price.is_optional && Number(price.price) > 0)
      : [];
    const activePrices = prices.filter((price) => price.is_available !== false
      && !(l.category === 'attraction' && ['room', 'facility'].includes(price.kind)));
    const bookingPrices = selected
      ? [selected, ...requiredAdmission.filter((price) => price.id !== selected.id && price.is_available !== false)]
      : activePrices;
    if (ensureLogin(navigation, 'book')) navigation.navigate('Booking', { listing: l, prices: bookingPrices, offers, initialPriceId });
  };

  if (!l || (priceId && !pricesLoaded)) return <Loader />;
  const displayPrices = prices.filter((price) => !(l.category === 'attraction' && ['room', 'facility'].includes(price.kind)));
  const selectedPrice = priceId ? displayPrices.find((price) => price.id === priceId) : null;
  if (priceId && !selectedPrice) return <View style={{ flex: 1, justifyContent: 'center', padding: 20, backgroundColor: C.bg }}>
    <Muted>This accommodation or activity is no longer available.</Muted>
    <Btn kind="ghost" title="Go back" onPress={() => navigation.goBack()} />
  </View>;
  const offer = bestOffer(offers);
  const optionCategory = selectedPrice?.kind === 'room' ? 'Accommodation' : selectedPrice?.kind === 'activity' ? 'Activity' : 'Facility';
  const optionTitle = selectedPrice?.label && selectedPrice.label !== selectedPrice.kind
    ? selectedPrice.label
    : selectedPrice?.kind === 'room' ? 'Accommodation' : optionCategory;
  const bar = selectedPrice
    ? { label: optionCategory, value: Number(selectedPrice.price) === 0 ? 'Free' : formatMoney(selectedPrice.price), per: PER[selectedPrice.unit] || '' }
    : barInfo(l, displayPrices, formatMoney);
  const displayPlace = venue || l;
  const galleryPhotos = selectedPrice
    ? (selectedPrice.photo_urls?.length ? selectedPrice.photo_urls : (selectedPrice.photo_url ? [selectedPrice.photo_url] : [])).filter(Boolean).slice(0, 6)
    : (l.photos || []).filter(Boolean).slice(0, 6);
  const photos = galleryPhotos.length ? galleryPhotos : (selectedPrice ? [] : [null]);
  const hasRooms = !selectedPrice && l.category !== 'attraction' && (ROOM_CATS.includes(l.category) || !!l.accommodation_available || displayPrices.some((p) => p.kind === 'room'));
  const rooms = hasRooms ? displayPrices.filter((p) => p.kind === 'room').sort((a, b) => Number(a.price) - Number(b.price)) : [];
  const extras = displayPrices.filter((p) => ['facility', 'activity'].includes(p.kind));
  const plain = selectedPrice ? [] : displayPrices.filter((p) => !['facility', 'activity'].includes(p.kind) && !(hasRooms && p.kind === 'room'));
  const hours = (d) => displayPlace.opening_hours?.[d] ?? (displayPlace.open_days?.includes(d) ? { open: displayPlace.open_time?.slice(0, 5), close: displayPlace.close_time?.slice(0, 5) } : { closed: true });
  const hoursTitle = ['hotel', 'resort'].includes(displayPlace.category) ? 'Reception hours' : 'Opening hours';

  const fmt = (x) => new Date(x + 'T12:00:00').toDateString();
  const goToGalleryPhoto = (index) => {
    const next = Math.max(0, Math.min(index, galleryPhotos.length - 1));
    setGalleryIndex(next);
    galleryRef.current?.scrollTo({ x: next * W, animated: true });
  };
  const sched = l.category === 'event' || l.schedule_type === 'one_time' ? { t: 'Happens once', v: l.event_date ? new Date(l.event_date).toLocaleString() : 'Date to be announced' }
    : l.schedule_type === 'tour' && l.starts_on ? { t: 'Tour / trip', v: `${fmt(l.starts_on)} → ${fmt(l.ends_on || l.starts_on)}${l.open_time ? ` · departs ${l.open_time.slice(0, 5)}` : ''}` }
    : l.schedule_type === 'range' && l.starts_on ? { t: 'Available between', v: `${fmt(l.starts_on)} → ${fmt(l.ends_on || l.starts_on)}` } : null;
  const scheduleCard = sched ? <Card><View style={{ flexDirection: 'row', alignItems: 'center' }}><Ionicons name="calendar" size={20} color={C.primary} /><Text style={{ fontWeight: '800', marginLeft: 8 }}>{sched.t}</Text></View><Text style={{ marginTop: 4 }}>{sched.v}</Text></Card> : null;
  const priceLine = (p) => `${Number(p.price) === 0 ? 'Free' : formatMoney(p.price)} · ${p.audience} · ${p.unit.replace('_', ' ')}`;
  return (
    <View style={{ flex: 1, backgroundColor: C.bg }}>
      <ScrollView contentContainerStyle={{ paddingBottom: 110 + insets.bottom }}>
        <View>
          {selectedPrice && !photos.length
            ? <View style={{ width: W, height: 240, alignItems: 'center', justifyContent: 'center', backgroundColor: C.primarySoft }}><Muted>No photos have been added for this option.</Muted></View>
            : <ScrollView horizontal pagingEnabled showsHorizontalScrollIndicator={false} onMomentumScrollEnd={(e) => setSlide(Math.round(e.nativeEvent.contentOffset.x / W))}>
              {photos.map((u, i) => <Img key={i} uri={u} category={l.category} style={{ width: W, height: 240 }} />)}
            </ScrollView>}
          {!selectedPrice && <><SaveButton id={l.id} /><ShareButton item={l} /></>}
          <View style={{ position: 'absolute', left: 12, bottom: 28, backgroundColor: 'rgba(16,34,46,0.8)', borderRadius: 14, paddingHorizontal: 12, paddingVertical: 5 }}>
            <Text style={{ color: '#fff', fontWeight: '700', fontSize: 12 }}>{selectedPrice ? `${optionCategory} · ${optionTitle}` : CAT_LABEL[l.category] || l.category}</Text></View>
          {!!galleryPhotos.length && <TouchableOpacity
            onPress={() => { setGalleryIndex(0); setGalleryOpen(true); }}
            style={{ position: 'absolute', right: 12, bottom: 24, backgroundColor: 'rgba(16,34,46,0.85)', borderRadius: 10, paddingHorizontal: 11, paddingVertical: 8 }}
          >
            <Text style={{ color: '#fff', fontWeight: '700', fontSize: 12 }}>See all images ({galleryPhotos.length})</Text>
          </TouchableOpacity>}
          {photos.length > 1 && <View style={{ position: 'absolute', bottom: 12, left: 0, right: 0, flexDirection: 'row', justifyContent: 'center' }}>
            {photos.map((_, i) => <View key={i} style={{ width: i === slide ? 20 : 7, height: 7, borderRadius: 4, marginHorizontal: 3, backgroundColor: i === slide ? '#fff' : 'rgba(255,255,255,0.55)' }} />)}</View>}
        </View>
        {!selectedPrice && l.video_url && <Card style={{ padding: 0, overflow: 'hidden' }}><ListingVideo uri={l.video_url} /></Card>}
        <H>{selectedPrice ? optionTitle : l.title}</H>
        <View style={{ flexDirection: 'row', alignItems: 'center', marginHorizontal: 12, marginBottom: 2 }}><Ionicons name="person-circle-outline" size={20} color={C.primary} /><Text style={{ marginLeft: 6, color: C.muted }}>Hosted by <Text style={{ fontWeight: '800', color: C.text }}>{l.providers?.business_name || 'Host'}</Text></Text></View>
        <Muted style={{ marginHorizontal: 12 }}>{selectedPrice ? `${optionCategory} · ${displayPlace.title || l.title}` : CAT_LABEL[l.category] || l.category} · {displayPlace.location_name || displayPlace.region}, {displayPlace.country}{!selectedPrice ? ` · ⭐ ${Number(l.rating_avg).toFixed(1)} (${l.rating_count})` : ''}</Muted>
        {offer && <Card style={{ backgroundColor: '#FFF4E5' }}><Text style={{ fontWeight: '700' }}>🔥 {offer.title}: {offer.percent_off}% off</Text></Card>}
        {(selectedPrice ? selectedPrice.description : l.description) ? <Card><Text>{selectedPrice ? selectedPrice.description : l.description}</Text></Card> : null}
        {selectedPrice?.video_url && <Card style={{ padding: 0, overflow: 'hidden' }}><ListingVideo uri={selectedPrice.video_url} /></Card>}
        {selectedPrice && <Card>
          <Text style={{ fontWeight: '800' }}>Available at {l.title}</Text>
          <Muted>{CAT_LABEL[l.category] || l.category} · {displayPlace.location_name || displayPlace.region}, {displayPlace.country}</Muted>
        </Card>}
        {venue && <Card>
          <Text style={{ fontWeight: '800', marginBottom: 4 }}>Located at {venue.title}</Text>
          <Muted>{CAT_LABEL[venue.category] || venue.category} · {venue.location_name || venue.region}, {venue.country}</Muted>
          {!!venue.description && <Text style={{ marginTop: 6 }}>{venue.description}</Text>}
          <Btn kind="ghost" title={`View ${CAT_LABEL[venue.category] || venue.category}`} onPress={() => navigation.navigate('ListingDetail', { id: venue.id })} />
        </Card>}

        {/* rooms for hotels, resorts and Airbnbs */}
        {!selectedPrice && l.category === 'airbnb' && l.rooms_count != null && <Card>
          <Text style={{ fontWeight: '800' }}>Rooms in this accommodation</Text>
          <Text style={{ color: C.primary, fontSize: 18, fontWeight: '800', marginTop: 4 }}>{l.rooms_count}</Text>
        </Card>}
        {rooms.length > 0 && <View>
          <H>Accommodation types</H>
          {rooms.map((p) => (
            <Card key={p.id} style={{ flexDirection: 'row', alignItems: 'center' }}>
              {(p.photo_urls?.[0] || p.photo_url) && <Img uri={p.photo_urls?.[0] || p.photo_url} category="airbnb" style={{ width: 52, height: 52, borderRadius: 10 }} />}
              <View style={{ flex: 1, marginLeft: 10 }}>
                <Text style={{ fontWeight: '800', fontSize: 15 }}>{p.label && p.label !== 'room' ? p.label : 'Room'}</Text>
                <Muted>{p.max_guests || 1} guests per room · {p.is_available === false ? 'Not available' : `${p.available_units ?? 'Unlimited'} rooms available`}</Muted>
              </View>
              <Text style={{ fontWeight: '800', fontSize: 18, color: C.primary }}>{Number(p.price) === 0 ? 'Free' : formatMoney(p.price)}</Text>
              <Btn kind="ghost" title={p.is_available === false ? 'Unavailable' : 'Details'} disabled={p.is_available === false} onPress={() => navigation.push('ListingDetail', { id: l.id, priceId: p.id })} />
            </Card>))}
        </View>}

        {(venue?.facilities?.length || l.facilities?.length) > 0 && <Card><Text style={{ fontWeight: '800', marginBottom: 8 }}>{venue || selectedPrice ? 'Venue amenities' : 'Amenities'}</Text>
          <View style={{ flexDirection: 'row', flexWrap: 'wrap' }}>{(venue?.facilities?.length ? venue.facilities : l.facilities).map((a) => (
            <View key={a} style={{ flexDirection: 'row', alignItems: 'center', backgroundColor: '#E3EDE8', borderRadius: 16, paddingHorizontal: 10, paddingVertical: 5, margin: 3 }}>
              <Ionicons name="checkmark-circle" size={15} color={C.primary} /><Text style={{ marginLeft: 4 }}>{a}</Text></View>))}</View></Card>}

        {scheduleCard}
        {['guide', 'activity'].includes(l.category) && (l.meeting_point || l.pickup_from_guest_location) && <Card>
          <View style={{ flexDirection: 'row', alignItems: 'center' }}>
            <Ionicons name="location" size={20} color={C.primary} />
            <Text style={{ fontWeight: '800', marginLeft: 8 }}>Meeting and pickup</Text>
          </View>
          {l.meeting_point && <Text style={{ marginTop: 6 }}>Meet at: {l.meeting_point}</Text>}
          {l.pickup_from_guest_location && <Text style={{ marginTop: 4 }}>Pickup from your location may be available.</Text>}
          {l.meeting_point_lat != null && l.meeting_point_lng != null && <Text style={{ color: C.primary, marginTop: 4 }}>The meeting point is shown on the map below.</Text>}
        </Card>}
        {l.pickup_times?.length > 0 && <Card><View style={{ flexDirection: 'row', alignItems: 'center' }}><Ionicons name="car" size={20} color={C.primary} /><Text style={{ fontWeight: '800', marginLeft: 8 }}>Pickup times</Text></View><Text style={{ marginTop: 4 }}>{l.pickup_times.join('  ·  ')}</Text></Card>}
        {!['tour', 'one_time'].includes(l.schedule_type) && l.category !== 'event' && <Card>
          <Text style={{ fontWeight: '800', marginBottom: 6 }}>{hoursTitle}</Text>
          {DAYS.map((d) => { const h = hours(d); const t = d === today();
            return (<View key={d} style={{ flexDirection: 'row', justifyContent: 'space-between', paddingVertical: 4 }}>
              <Text style={{ fontWeight: t ? '800' : '400' }}>{DAY_NAMES[d]}{t ? ' (today)' : ''}</Text>
              <Text style={{ fontWeight: t ? '800' : '400', color: h.closed ? C.danger : C.text }}>{h.closed ? 'Closed' : `${h.open} – ${h.close}`}</Text></View>); })}
          {l.entrance_fee_free && <Text style={{ color: C.ok, fontWeight: '700', marginTop: 6 }}>Free entrance</Text>}
        </Card>}

        {plain.length > 0 && <Card><Text style={{ fontWeight: '800', marginBottom: 6 }}>Prices</Text>
          {plain.map((p) => <View key={p.id} style={{ flexDirection: 'row', justifyContent: 'space-between', paddingVertical: 4 }}>
            <Text style={{ flex: 1 }}>{p.label} · {p.audience} · {p.unit.replace('_', ' ')}{p.is_available === false ? ' · unavailable' : ''}</Text><Text style={{ fontWeight: '700' }}>{Number(p.price) === 0 ? 'Free' : formatMoney(p.price)}</Text></View>)}</Card>}

        {!selectedPrice && ['facility', 'activity'].map((k) => { const items = extras.filter((p) => p.kind === k); if (!items.length) return null;
          return (<View key={k}><H>{k === 'facility' ? 'Facilities' : 'Activities'}</H>
            {items.map((p) => (
              <Card key={p.id} style={{ padding: 0, overflow: 'hidden' }}>
                <ScrollView horizontal pagingEnabled showsHorizontalScrollIndicator={false}>
                  {(p.photo_urls?.length ? p.photo_urls : (p.photo_url ? [p.photo_url] : [])).slice(0, 4).map((uri, index) => (
                    <Img key={`${uri}-${index}`} uri={uri} category={l.category} style={{ width: W - 52, height: 150 }} />
                  ))}
                </ScrollView>
                <View style={{ padding: 12 }}>
                  <Text style={{ fontWeight: '800', fontSize: 16 }}>{p.label}</Text>
                  {p.description ? <Text style={{ marginVertical: 4 }}>{p.description}</Text> : null}
                  <Text style={{ color: C.primary, fontWeight: '700' }}>{priceLine(p)}{p.is_optional ? ' · optional' : ''}</Text>
                  {p.is_available === false && <Muted>Currently unavailable</Muted>}
                  <Btn kind="ghost" title={`View ${k === 'activity' ? 'activity' : 'facility'} details`} style={{ marginTop: 8 }} onPress={() => navigation.push('ListingDetail', { id: l.id, priceId: p.id })} />
                  <Btn title={p.is_available === false ? 'Currently unavailable' : `Book ${p.label}`} disabled={p.is_available === false} style={{ marginTop: 8 }} onPress={() => book(p.id)} />
                </View>
              </Card>))}</View>); })}

        {displayPlace.lat && <View style={{ height: 200, marginHorizontal: 12, borderRadius: 14, overflow: 'hidden', marginTop: 8 }}>
          <MapView style={{ flex: 1 }} initialRegion={{ latitude: displayPlace.lat, longitude: displayPlace.lng, latitudeDelta: 0.05, longitudeDelta: 0.05 }}>
            <Marker coordinate={{ latitude: displayPlace.lat, longitude: displayPlace.lng }} title={displayPlace.title} />
            {l.meeting_point_lat != null && l.meeting_point_lng != null && <Marker coordinate={{ latitude: l.meeting_point_lat, longitude: l.meeting_point_lng }} title={l.meeting_point || 'Meeting point'} pinColor="#E8890C" />}
          </MapView></View>}
        {displayPlace.lat && <Btn kind="ghost" title="🧭 Navigate in the app" style={{ marginHorizontal: 12 }} onPress={() => navigation.navigate('TravelMap', { dest: { lat: displayPlace.lat, lng: displayPlace.lng, title: displayPlace.title } })} />}

        <Card>
          <Text style={{ fontWeight: '800' }}>Contact</Text>
          {contact ? <>
            <Text onPress={() => Linking.openURL(`mailto:${contact.email}`)}>✉️ {contact.email}</Text>
            <Text onPress={() => Linking.openURL(`tel:${contact.phone}`)}>📞 {contact.phone}</Text>
            <Text onPress={() => Linking.openURL(`https://wa.me/${(contact.whatsapp || '').replace(/\D/g, '')}`)}>💬 WhatsApp {contact.whatsapp}</Text></>
            : !session ? <><Muted>🔒 Sign in to contact the host.</Muted><Btn kind="ghost" title={tr('login')} onPress={() => navigation.navigate('Auth', { reason: 'inquiry' })} /></>
            : <><Muted>🔒 Contact details unlock after you book.</Muted></>}
        </Card>
        <Btn kind="ghost" title="Ask the host about availability or pricing" style={{ marginHorizontal: 12 }} onPress={() => { if (ensureLogin(navigation, 'inquiry')) navigation.navigate('Inquiry', { listing: l }); }} />
        {!selectedPrice && <>
          <H>Reviews</H>
          {reviews.length === 0 && <Muted style={{ marginHorizontal: 12 }}>No reviews yet.</Muted>}
          {reviews.map((r, i) => <Card key={i}><Text>{'⭐'.repeat(r.rating)}</Text><Text>{r.comment}</Text></Card>)}
        </>}
      </ScrollView>

      {/* fixed bottom bar */}
      <View style={{ position: 'absolute', left: 0, right: 0, bottom: 0, backgroundColor: '#fff', borderTopWidth: 1, borderTopColor: C.border, paddingTop: 12, paddingHorizontal: 16,
        paddingBottom: Math.max(insets.bottom, 12), flexDirection: 'row', alignItems: 'center', elevation: 16, shadowColor: '#000', shadowOpacity: 0.08, shadowRadius: 8, shadowOffset: { width: 0, height: -2 } }}>
        <View style={{ flex: 1 }}>
          <Text style={{ color: C.muted, fontSize: 12 }}>{bar.label}</Text>
          <Text><Text style={{ fontSize: 22, fontWeight: '800', color: C.text }}>{bar.value}</Text><Text style={{ color: C.muted }}> {bar.per}</Text></Text>
          {typeof left === 'number' && <Text style={{ color: left === 0 ? C.danger : C.ok, fontSize: 12, fontWeight: '700' }}>{left === 0 ? 'Fully booked today' : `${left} left today`}</Text>}
        </View>
        <TouchableOpacity onPress={() => book(selectedPrice?.id)} style={{ backgroundColor: C.primary, borderRadius: 26, paddingVertical: 14, paddingHorizontal: 34 }}>
          <Text style={{ color: '#fff', fontWeight: '800', fontSize: 16 }}>{selectedPrice ? 'Book now' : tr('book')}</Text>
        </TouchableOpacity>
      </View>
      {galleryOpen && <View style={{ position: 'absolute', top: 0, left: 0, right: 0, bottom: 90 + insets.bottom, zIndex: 30, elevation: 30, backgroundColor: '#101820' }}>
        <View style={{ height: 52, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 16 }}>
          <Text style={{ color: '#fff', fontWeight: '800', fontSize: 16 }}>Photo gallery</Text>
          <TouchableOpacity onPress={() => setGalleryOpen(false)} hitSlop={{ top: 12, bottom: 12, left: 12, right: 12 }}>
            <Ionicons name="close" size={28} color="#fff" />
          </TouchableOpacity>
        </View>
        <ScrollView
          ref={galleryRef}
          horizontal
          pagingEnabled
          showsHorizontalScrollIndicator={false}
          onMomentumScrollEnd={(event) => setGalleryIndex(Math.round(event.nativeEvent.contentOffset.x / W))}
          style={{ flex: 1 }}
        >
          {galleryPhotos.map((uri, index) => (
            <View key={`${uri}-${index}`} style={{ width: W, flex: 1, alignItems: 'center', justifyContent: 'center' }}>
              <Img uri={uri} category={l.category} style={{ width: W, height: '100%' }} resizeMode="contain" />
            </View>
          ))}
        </ScrollView>
        <View style={{ height: 58, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 18 }}>
          <TouchableOpacity disabled={galleryIndex === 0} onPress={() => goToGalleryPhoto(galleryIndex - 1)} hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}>
            <Ionicons name="chevron-back" size={26} color={galleryIndex === 0 ? '#63717B' : '#fff'} />
          </TouchableOpacity>
          <Text style={{ color: '#fff', fontWeight: '700' }}>{galleryIndex + 1} / {galleryPhotos.length}</Text>
          <TouchableOpacity disabled={galleryIndex >= galleryPhotos.length - 1} onPress={() => goToGalleryPhoto(galleryIndex + 1)} hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}>
            <Ionicons name="chevron-forward" size={26} color={galleryIndex >= galleryPhotos.length - 1 ? '#63717B' : '#fff'} />
          </TouchableOpacity>
        </View>
      </View>}
    </View>
  );
}