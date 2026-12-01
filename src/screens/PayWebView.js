import React, { useRef } from 'react';
import { WebView } from 'react-native-webview';
import { Alert } from 'react-native';
import { supabase } from '../lib/supabase';

export default function PayWebView({ route, navigation }) {
  const done = useRef(false);
  const finish = async () => {
    const params = route.params || {};
    let bookingId = params.bookingId;
    if (!bookingId && params.packageId) {
      const { data, error } = await supabase.from('bookings').select('id')
        .eq('package_id', params.packageId).order('start_date').limit(1).maybeSingle();
      if (!error) bookingId = data?.id;
    }
    navigation.popToTop();
    if (bookingId) navigation.navigate('BookingDetail', { id: bookingId, promptDownload: true });
    else {
      navigation.navigate('Tabs', { screen: 'Trips', params: { tab: 'pending', ts: Date.now() } });
      Alert.alert('Payment received', 'We are confirming your payment. Your booking will update shortly.');
    }
  };
  return <WebView source={{ uri: route.params.url }} onNavigationStateChange={(s) => {
    if (!done.current && /callback|trxref=|reference=/.test(s.url) && /travelapp|paystack\.co\/close|callback/.test(s.url)) {
      done.current = true;
      finish().catch((error) => Alert.alert('Payment received', `We could not open your booking: ${error.message}`));
    }
  }} />;
}
