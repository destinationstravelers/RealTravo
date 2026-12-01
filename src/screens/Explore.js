import React, { useEffect, useRef, useState, useCallback } from 'react';
import { View, FlatList, ScrollView, TouchableOpacity, Text, Keyboard, TextInput } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import * as Localization from 'expo-localization';
import { Ionicons } from '@expo/vector-icons';
import { supabase, PAGE_SIZE } from '../lib/supabase';
import { useAuth } from '../lib/AuthContext';
import { getPosition } from '../lib/geo';
import { on } from '../lib/events';
import ScreenHeader from '../components/ScreenHeader';
import { SkeletonList, SkeletonMini } from '../components/Skeleton';
import { ListingCard, MiniCard, Pager, Btn, Muted } from '../components/ui';
import { CATS, catIcon, catColor } from '../lib/categories';
import { tr } from '../i18n';
import { C } from '../lib/theme';

const RECENT = 'recent_searches';
const PER_ROW = 5;

// Round category button: 5 fit per row (each takes an equal share of the width)
const CategoryItem = ({ c, active, onPress }) => {
  const col = c.color;
  return (
    <TouchableOpacity onPress={onPress} activeOpacity={0.8} style={{ flex: 1, alignItems: 'center', paddingVertical: 6 }}>
      <View style={{
        width: 52, height: 52, borderRadius: 26,
        backgroundColor: active ? col : col + '1F',
        alignItems: 'center', justifyContent: 'center',
        borderWidth: active ? 0 : 1, borderColor: col + '55',
        shadowColor: active ? col : 'transparent', shadowOpacity: active ? 0.35 : 0, shadowRadius: 6, shadowOffset: { width: 0, height: 3 }, elevation: active ? 4 : 0,
      }}>
        <Ionicons name={c.icon} size={24} color={active ? '#fff' : col} />
      </View>
      <Text numberOfLines={1} style={{ marginTop: 5, fontSize: 11, fontWeight: '800', color: active ? col : C.text, textAlign: 'center' }}>{tr(c.key)}</Text>
    </TouchableOpacity>
  );
};

// Wide service card: two of these fill the full row
const ServiceCard = ({ icon, title, subtitle, color, onPress }) => (
  <TouchableOpacity onPress={onPress} activeOpacity={0.88} style={{
    flex: 1, flexDirection: 'row', alignItems: 'center', backgroundColor: color, borderRadius: 18,
    paddingVertical: 14, paddingHorizontal: 14,
    shadowColor: color, shadowOpacity: 0.3, shadowRadius: 8, shadowOffset: { width: 0, height: 4 }, elevation: 4,
  }}>
    <View style={{ width: 40, height: 40, borderRadius: 20, backgroundColor: 'rgba(255,255,255,0.22)', alignItems: 'center', justifyContent: 'center' }}>
      <Ionicons name={icon} size={22} color="#fff" />
    </View>
    <View style={{ flex: 1, marginLeft: 10 }}>
      <Text numberOfLines={1} style={{ color: '#fff', fontWeight: '800', fontSize: 14 }}>{title}</Text>
      {subtitle ? <Text numberOfLines={1} style={{ color: 'rgba(255,255,255,0.85)', fontSize: 11, marginTop: 1 }}>{subtitle}</Text> : null}
    </View>
    <Ionicons name="chevron-forward" size={18} color="rgba(255,255,255,0.9)" />
  </TouchableOpacity>
);

// split CATS into rows of PER_ROW (last row padded so items stay aligned)
const catRows = (() => {
  const rows = [];
  for (let i = 0; i < CATS.length; i += PER_ROW) {
    const chunk = CATS.slice(i, i + PER_ROW);
    rows.push({ chunk, pad: PER_ROW - chunk.length });
  }
  return rows;
})();

export default function Explore({ navigation, route, onInitialLoadComplete }) {
  const { ensureLogin, profile } = useAuth();
  const [text, setText] = useState(''); const [q, setQ] = useState(''); const [cat, setCat] = useState(null);
  const [rows, setRows] = useState([]); const [page, setPage] = useState(0);
  const [hasMore, setHasMore] = useState(false); const [loading, setLoading] = useState(true);
  const [listError, setListError] = useState('');
  const [focus, setFocus] = useState(false); const [sugg, setSugg] = useState([]); const [scrolled, setScrolled] = useState(false);
  const [recent, setRecent] = useState([]); const [popular, setPopular] = useState([]); const [locs, setLocs] = useState([]); const [places, setPlaces] = useState([]);
  const [place, setPlace] = useState(null); const [top, setTop] = useState(null); const [where, setWhere] = useState('');
  const [locTick, setLocTick] = useState(0);
  const initialLoadReported = useRef(false);
  useEffect(() => on('location-granted', () => setLocTick((t) => t + 1)), []);
  useEffect(() => { if (route?.params?.cat !== undefined) setCat(route.params.cat); }, [route?.params?.cat]); // menu shortcuts

  // ---------- top rated (all categories) near the user's location, else in the user's country ----------
  useEffect(() => { let active = true;
    (async () => {
      try {
        const pos = await getPosition({ silent: true });
        if (pos) { if (active) setPlace(pos); return; }
        let country = profile?.country;
        if (!country) {
          const code = Localization.getLocales?.()[0]?.regionCode;
          if (code) { const { data } = await supabase.from('countries').select('name').eq('code', code).maybeSingle(); country = data?.name; }
        }
        if (active) setPlace(country ? { country } : {});
      } catch (e) {
        if (active) setPlace(profile?.country ? { country: profile.country } : {});
      }
    })();
    return () => { active = false; };
  }, [profile?.country, locTick]);

  useEffect(() => { (async () => {
    if (!place) return;
    try {
      if (place.lat != null) {
        const { data, error } = await supabase.rpc('top_rated_near', { p_lat: place.lat, p_lng: place.lng, p_radius_km: 300, lim: 80 });
        if (error) throw error;
        if (data?.length) { setTop(data); setWhere('near you'); return; }
      }
      const country = place.country || profile?.country;
      let query = supabase.from('listing_cards').select('*').order('rating_avg', { ascending: false }).limit(80);
      if (country) query = query.eq('country', country);
      const { data, error } = await query;
      if (error) throw error;
      setTop(data || []); setWhere(country ? `in ${country}` : '');
    } catch (e) {
      console.warn('Could not load top-rated listings:', e.message);
      setTop([]);
    }
  })(); }, [place]);

  useEffect(() => {
    if (!initialLoadReported.current) {
      initialLoadReported.current = true;
      onInitialLoadComplete?.();
    }
  }, [onInitialLoadComplete]);

  // ---------- search suggestions ----------
  useEffect(() => { if (!focus) return;
    AsyncStorage.getItem(RECENT).then((v) => setRecent(v ? JSON.parse(v) : []));
    supabase.rpc('popular_searches', { lim: 6 }).then(({ data }) => setPopular((data || []).map((x) => x.term)));
    supabase.rpc('popular_locations', { lim: 8 }).then(({ data }) => setLocs((data || []).map((x) => x.label)));
    supabase.from('listing_cards').select('id,title,category,region').order('rating_avg', { ascending: false }).limit(5).then(({ data }) => setPlaces(data || []));
  }, [focus]);
  useEffect(() => {
    const t = text.trim();
    if (t.length < 2) return setSugg([]);
    const h = setTimeout(async () => { const { data } = await supabase.rpc('search_suggestions', { q: t, lim: 10 }); setSugg(data || []); }, 200);
    return () => clearTimeout(h);
  }, [text]);

  const addRecent = async (t) => {
    const term = t.trim(); if (term.length < 2) return;
    const cur = JSON.parse((await AsyncStorage.getItem(RECENT)) || '[]');
    const next = [term, ...cur.filter((x) => x.toLowerCase() !== term.toLowerCase())].slice(0, 8);
    AsyncStorage.setItem(RECENT, JSON.stringify(next)); supabase.rpc('log_search', { p_term: term });
  };
  const closeSearch = () => { Keyboard.dismiss(); setFocus(false); };
  const pickTerm = (t) => { setText(t); setQ(t); addRecent(t); closeSearch(); };
  const pickListing = (id, title) => { addRecent(title); closeSearch(); navigation.navigate('ListingDetail', { id }); };
  const submit = () => { setQ(text); addRecent(text); closeSearch(); };
  const clearRecent = () => { AsyncStorage.removeItem(RECENT); setRecent([]); };

  // ---------- main list ----------
  const load = useCallback(async () => {
    setLoading(true);
    setListError('');
    let query = supabase.from('listing_cards').select('*').order('is_prioritized', { ascending: false }).order('rating_avg', { ascending: false })
      .range(page * PAGE_SIZE, page * PAGE_SIZE + PAGE_SIZE);
    if (cat === 'accommodation') query = query.or('category.eq.airbnb,accommodation_available.eq.true').neq('category', 'attraction');
    else if (cat === 'activity') query = query.in('category', ['activity', 'attraction']);
    else if (cat === 'hotel') query = query.eq('category', 'hotel');
    else if (cat === 'campsite') query = query.in('category', ['campsite', 'resort']);
    else if (cat) query = query.eq('category', cat);
    if (q.trim()) { const t = q.trim().replace(/[,()%]/g, ' '); query = query.or(`title.ilike.%${t}%,region.ilike.%${t}%,country.ilike.%${t}%,location_name.ilike.%${t}%`); }
    try {
      const { data, error } = await query;
      if (error) throw error;
      setHasMore((data || []).length > PAGE_SIZE); setRows((data || []).slice(0, PAGE_SIZE));
    } catch (error) {
      console.warn('Could not load listings:', error.message);
      setRows([]); setHasMore(false); setListError(error.message || 'Please try again.');
    } finally {
      setLoading(false);
    }
  }, [q, cat, page]);
  useEffect(() => { load(); }, [load]);
  useEffect(() => setPage(0), [q, cat]);

  const go = (screen) => { if (ensureLogin(navigation, 'book')) navigation.navigate(screen); };
  const onScroll = (e) => { const down = e.nativeEvent.contentOffset.y > 70; setScrolled((s) => (s === down ? s : down)); };

  const Row = ({ icon, label, sub, onPress }) => (
    <TouchableOpacity onPress={onPress} style={{ flexDirection: 'row', alignItems: 'center', paddingVertical: 11 }}>
      <Ionicons name={icon} size={19} color={C.muted} style={{ width: 28 }} />
      <Text style={{ flex: 1, color: C.text }}>{label}</Text>{sub ? <Text style={{ color: C.muted, fontSize: 12 }}>{sub}</Text> : null}
    </TouchableOpacity>);
  const Section = ({ title, action, children }) => (
    <View style={{ marginBottom: 14 }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', borderBottomWidth: 1, borderColor: C.border, paddingBottom: 4 }}>
        <Text style={{ flex: 1, fontWeight: '800', color: C.text }}>{title}</Text>{action}
      </View>{children}
    </View>);

  const typing = text.trim().length >= 2;
  const panel = (
    <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={{ padding: 16 }}>
      {!typing ? (<>
        {recent.length > 0 && <Section title="Recent searches" action={<Text onPress={clearRecent} style={{ color: C.primary }}>Clear</Text>}>
          {recent.map((t) => <Row key={t} icon="time-outline" label={t} onPress={() => pickTerm(t)} />)}</Section>}
        {popular.length > 0 && <Section title="Most searched">{popular.map((t) => <Row key={t} icon="trending-up-outline" label={t} onPress={() => pickTerm(t)} />)}</Section>}
        {locs.length > 0 && <Section title="Locations">{locs.map((t) => <Row key={t} icon="location-outline" label={t} onPress={() => pickTerm(t)} />)}</Section>}
        {places.length > 0 && <Section title="Places">{places.map((p) => <Row key={p.id} icon={catIcon(p.category)} label={p.title} sub={p.region} onPress={() => pickListing(p.id, p.title)} />)}</Section>}
      </>) : (<>
        {sugg.some((s) => s.kind !== 'listing') && <Section title="Locations">
          {sugg.filter((s) => s.kind !== 'listing').map((s, i) => <Row key={i} icon={s.kind === 'destination' ? 'earth-outline' : 'location-outline'} label={s.label} onPress={() => pickTerm(s.label)} />)}</Section>}
        {sugg.some((s) => s.kind === 'listing') && <Section title="Places">
          {sugg.filter((s) => s.kind === 'listing').map((s, i) => <Row key={i} icon={catIcon(s.category)} label={s.label} sub={s.category ? tr(s.category) : ''} onPress={() => pickListing(s.listing_id, s.label)} />)}</Section>}
        {sugg.length === 0 && <Muted style={{ textAlign: 'center', margin: 20 }}>No suggestions — press search to look for “{text}”.</Muted>}
      </>)}
    </ScrollView>
  );

  const railTitle = (title, icon, color) => (
    <View style={{ flexDirection: 'row', alignItems: 'center', margin: 12, marginBottom: 8 }}><Ionicons name={icon} size={18} color={color || C.primary} /><Text style={{ fontSize: 17, fontWeight: '800', marginLeft: 6, color: C.text }}>{title}</Text></View>
  );
  // a row of top-rated cards
  const rail = (title, icon, data, color) => (
    <View key={title}>
      {railTitle(title, icon, color)}
      <FlatList horizontal data={data} keyExtractor={(i) => i.id} showsHorizontalScrollIndicator={false} contentContainerStyle={{ paddingHorizontal: 12 }}
        renderItem={({ item }) => <MiniCard item={item} onPress={() => navigation.navigate('ListingDetail', { id: item.id })} />} />
    </View>);
  // same row, but grey pulsing placeholders (used while loading AND when a section has nothing)
  const railSkeleton = (title, icon, color) => (
    <View key={title}>
      {railTitle(title, icon, color)}
      <View style={{ flexDirection: 'row', paddingHorizontal: 12 }}><SkeletonMini /><SkeletonMini /></View>
    </View>);
  const suffix = where ? ` ${where}` : '';
  const rails = () => {
    if (q) return null;
    if (cat === 'accommodation') return null;
    if (top === null) return railSkeleton('Top rated', 'star');
    if (cat) {
      const d = top.filter((x) => cat === 'activity'
        ? ['activity', 'attraction'].includes(x.category)
        : cat === 'hotel' ? x.category === 'hotel'
        : cat === 'campsite' ? ['campsite', 'resort'].includes(x.category)
          : cat === 'accommodation' ? x.category === 'airbnb' || x.accommodation_available
            : x.category === cat).slice(0, 10);
      const title = `Top rated ${tr(cat)}${suffix}`;
      return d.length ? rail(title, catIcon(cat), d, catColor(cat)) : railSkeleton(title, catIcon(cat), catColor(cat));
    }
    return (<>
      {top.length > 0 ? rail(`Top rated${suffix}`, 'star', top.slice(0, 10)) : railSkeleton(`Top rated${suffix}`, 'star')}
      {CATS.map((c) => {
        const d = top.filter((x) => c.key === 'activity'
          ? ['activity', 'attraction'].includes(x.category)
          : c.key === 'hotel' ? x.category === 'hotel'
          : c.key === 'campsite' ? ['campsite', 'resort'].includes(x.category)
            : c.key === 'accommodation' ? x.category === 'airbnb' || x.accommodation_available
              : x.category === c.key).slice(0, 10);
        const title = `${tr(c.key)} · top rated${suffix}`;
        return d.length ? rail(title, c.icon, d, c.color) : railSkeleton(title, c.icon, c.color);
      })}
    </>);
  };

  // the search bar is the first thing in the list, so it scrolls away; the header then shows a search icon
  const header = (
    <View>
      <TouchableOpacity activeOpacity={0.9} onPress={() => setFocus(true)} style={{ marginHorizontal: 12, marginTop: 12, flexDirection: 'row', alignItems: 'center', backgroundColor: '#fff', borderRadius: 25, height: 50, paddingHorizontal: 16, borderWidth: 1, borderColor: C.border }}>
        <Ionicons name="search" size={20} color={C.muted} /><Text numberOfLines={1} style={{ flex: 1, marginLeft: 8, color: q ? C.text : C.muted }}>{q || `${tr('search')} — place, region, country`}</Text>
        {q ? <TouchableOpacity onPress={() => { setText(''); setQ(''); }}><Ionicons name="close-circle" size={20} color={C.muted} /></TouchableOpacity> : null}
      </TouchableOpacity>

      {/* categories: 5 per row */}
      <View style={{ paddingHorizontal: 8, paddingTop: 12 }}>
        {catRows.map((r, ri) => (
          <View key={ri} style={{ flexDirection: 'row' }}>
            {r.chunk.map((c) => (
              <CategoryItem key={c.key} c={c} active={cat === c.key} onPress={() => setCat(cat === c.key ? null : c.key)} />
            ))}
            {Array.from({ length: r.pad }).map((_, i) => <View key={`pad${i}`} style={{ flex: 1 }} />)}
          </View>
        ))}
      </View>

      {/* services: two wide cards filling the full row */}
      <View style={{ flexDirection: 'row', paddingHorizontal: 12, marginTop: 12, marginBottom: 4 }}>
        <ServiceCard icon="car-outline" title={tr('transfer')} subtitle="Airport pickup" color="#0B4F6C" onPress={() => go('AirportTransfer')} />
        <View style={{ width: 10 }} />
        <ServiceCard icon="map-outline" title={tr('custom')} subtitle="Plan your trip" color="#E8890C" onPress={() => go('CustomTrip')} />
      </View>

      {rails()}
      <Text style={{ fontSize: 18, fontWeight: '800', margin: 12, marginBottom: 0, color: C.text }}>{q ? `Results for “${q}”` : cat ? tr(cat) : 'All places'}</Text>
    </View>
  );

  return (
    <View style={{ flex: 1, backgroundColor: C.bg }}>
      <ScreenHeader onSearch={scrolled && !focus ? () => setFocus(true) : undefined} />
      {focus ? (<>
        <View style={{ flexDirection: 'row', alignItems: 'center', paddingHorizontal: 12, paddingTop: 10 }}>
          <View style={{ flex: 1, flexDirection: 'row', alignItems: 'center', backgroundColor: '#fff', borderRadius: 25, height: 50, paddingHorizontal: 16, borderWidth: 1, borderColor: C.border }}>
            <Ionicons name="search" size={20} color={C.muted} />
            <TextInput autoFocus style={{ flex: 1, marginLeft: 8, color: C.text }} placeholder={`${tr('search')} — place, region, country`} placeholderTextColor={C.muted}
              value={text} onChangeText={(v) => { setText(v); if (!v) setQ(''); }} onSubmitEditing={submit} returnKeyType="search" />
            {text.length > 0 && <TouchableOpacity onPress={() => { setText(''); setQ(''); }}><Ionicons name="close-circle" size={20} color={C.muted} /></TouchableOpacity>}
          </View>
          <TouchableOpacity onPress={closeSearch} style={{ paddingLeft: 12 }}><Text style={{ color: C.primary, fontWeight: '700' }}>Cancel</Text></TouchableOpacity>
        </View>
        {panel}
      </>) : loading ? (<ScrollView onScroll={onScroll} scrollEventThrottle={16}>{header}<SkeletonList n={3} /></ScrollView>) : (
        <FlatList data={rows} keyExtractor={(i) => i.id} keyboardShouldPersistTaps="handled" ListHeaderComponent={header} onScroll={onScroll} scrollEventThrottle={16}
          ListEmptyComponent={listError ? <View style={{ alignItems: 'center', margin: 30 }}><Muted style={{ textAlign: 'center' }}>Could not load places: {listError}</Muted><Btn title="Try again" kind="ghost" onPress={load} /></View> : <Muted style={{ textAlign: 'center', margin: 30 }}>No places found.</Muted>}
          renderItem={({ item }) => <ListingCard item={item} onPress={() => navigation.navigate('ListingDetail', { id: item.id })} />}
          ListFooterComponent={<Pager page={page} setPage={setPage} hasMore={hasMore} />} />
      )}
    </View>
  );
}