import React, { useState } from 'react';
import { Alert, ScrollView, Text, View } from 'react-native';
import { startPayment } from '../lib/payments';
import { supabase } from '../lib/supabase';
import { useAuth } from '../lib/AuthContext';
import { Btn, Card, H, Muted } from '../components/ui';
import { C } from '../lib/theme';

function PaymentMethods({ route, navigation }) {
  const params = route.params || {};
  const { formatMoney } = useAuth();
  const [selected, setSelected] = useState(params.useBalance && params.purpose === 'booking' ? 'balance' : 'card');
  const [busy, setBusy] = useState(false);
  const allowBalance = params.useBalance && params.purpose === 'booking';

  const finish = async (message) => {
    let bookingId = params.bookingId;
    if (!bookingId && params.packageId) {
      const { data, error } = await supabase.from('bookings').select('id')
        .eq('package_id', params.packageId).order('start_date').limit(1).maybeSingle();
      if (!error) bookingId = data?.id;
    }
    navigation.popToTop();
    if (bookingId) {
      navigation.navigate('BookingDetail', { id: bookingId, promptDownload: true });
    } else {
      navigation.navigate('Tabs', { screen: 'Trips', params: { tab: 'pending', ts: Date.now() } });
      Alert.alert('Payment received', `${message} Open My Trips to view your booking.`);
    }
  };

  const pay = async () => {
    setBusy(true);
    try {
      const method = selected === 'balance' ? 'balance' : selected;
      const result = await startPayment({
        ...params,
        paymentMethod: method,
        useBalance: method === 'balance',
      });
      if (result.paid_with_balance) {
        await finish('Paid from your account balance.');
      } else if (result.authorization_url) {
        navigation.replace('Pay', { url: result.authorization_url, bookingId: params.bookingId, packageId: params.packageId });
      } else {
        throw new Error('The payment provider did not return a checkout link.');
      }
    } catch (error) {
      Alert.alert('Could not start payment', error.message || 'Please try again.');
    } finally {
      setBusy(false);
    }
  };

  const methodCard = (key, title, detail, icon, disabled = false) => (
    <Card
      key={key}
      onPress={() => !disabled && setSelected(key)}
      style={{
        borderColor: selected === key ? C.primary : C.border,
        borderWidth: selected === key ? 2 : 1,
        opacity: disabled ? 0.55 : 1,
      }}
    >
      <View style={{ flexDirection: 'row', alignItems: 'center' }}>
        <Text style={{ color: C.primary, fontSize: 24, marginRight: 12 }}>{icon}</Text>
        <View style={{ flex: 1 }}>
          <Text style={{ color: C.text, fontSize: 16, fontWeight: '800' }}>{title}</Text>
          <Muted>{detail}</Muted>
        </View>
        <Text style={{ color: selected === key ? C.primary : C.muted, fontSize: 18 }}>
          {selected === key ? '●' : '○'}
        </Text>
      </View>
    </Card>
  );

  return (
    <ScrollView contentContainerStyle={{ paddingBottom: 24 }}>
      <H>Choose a payment method</H>
      <Muted style={{ marginHorizontal: 12 }}>Your payment details are handled securely by the payment provider.</Muted>
      {params.expectedTotal != null && Number.isFinite(Number(params.expectedTotal)) && <Card style={{ backgroundColor: '#EAF3EE' }}>
        <Text style={{ fontWeight: '700' }}>Payment total</Text>
        <Text style={{ color: C.primary, fontSize: 22, fontWeight: '800', marginTop: 4 }}>{formatMoney(Number(params.expectedTotal))}</Text>
        <Muted>The payment request will use this same total.</Muted>
      </Card>}
      {methodCard('card', 'Card', 'Pay securely with a debit or credit card through Paystack.', '💳')}
      {methodCard('mpesa', 'M-Pesa', 'Pay with M-Pesa through Paystack mobile money.', '📱')}
      {allowBalance && methodCard('balance', 'Account balance', 'Use your RealTravo balance for this booking.', '👛')}
      <View style={{ marginHorizontal: 12, marginTop: 12 }}>
        <Btn
          title={busy ? 'Preparing payment…' : selected === 'mpesa' ? 'Continue to M-Pesa' : selected === 'balance' ? 'Pay with balance' : 'Continue to card payment'}
          disabled={busy}
          onPress={pay}
        />
      </View>
    </ScrollView>
  );
}

export default PaymentMethods;
