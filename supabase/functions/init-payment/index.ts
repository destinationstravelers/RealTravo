// init-payment: starts a Paystack (card / M-Pesa), Stripe (Google Pay) or account-balance payment.
// Amounts are ALWAYS computed server-side from the database.
// Secrets: PAYSTACK_SECRET_KEY, STRIPE_SECRET_KEY, STRIPE_MERCHANT_COUNTRY.
import { createClient } from 'npm:@supabase/supabase-js@2';

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};

const json = (b: unknown, s = 200) =>
  new Response(JSON.stringify(b), { status: s, headers: { ...cors, 'Content-Type': 'application/json' } });

// Returns an error response AND logs it, so the reason shows up in
// Supabase -> Edge Functions -> init-payment -> Logs.
const fail = (message: string, status = 400, details?: unknown) => {
  console.error(`init-payment ${status}: ${message}`, details ?? '');
  return json({ error: message }, status);
};

// Supabase errors are plain objects, so String(e) would print "[object Object]".
const errText = (e: unknown) => {
  if (e instanceof Error) return e.message;
  const o = e as any;
  if (o?.message) return `${o.message}${o.details ? ` (${o.details})` : ''}`;
  return JSON.stringify(e);
};

const zeroDecimalCurrencies = new Set([
  'BIF', 'CLP', 'DJF', 'GNF', 'JPY', 'KMF', 'KRW', 'MGA', 'PYG', 'RWF', 'UGX', 'VND', 'VUV', 'XAF', 'XOF', 'XPF',
]);

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });

  try {
    const url = Deno.env.get('SUPABASE_URL')!;
    const admin = createClient(url, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!);

    // 1. Who is paying?
    const token = (req.headers.get('Authorization') || '').replace('Bearer ', '');
    const { data: u } = await admin.auth.getUser(token);
    const user = u?.user;
    if (!user) return fail('Not signed in', 401);

    // 2. Request body
    let input: any;
    try {
      input = await req.json();
    } catch {
      return fail('Invalid request body');
    }
    const {
      purpose, bookingId, packageId, transferId, listingId,
      paymentMethod = 'card', useBalance = false,
    } = input;
    console.log('init-payment request', { purpose, paymentMethod, useBalance, bookingId, packageId, transferId, listingId });

    const { data: settings } = await admin.from('app_settings').select('*').eq('id', 1).maybeSingle();
    const { data: profile } = await admin.from('profiles').select('country').eq('id', user.id).maybeSingle();

    if (!['card', 'mpesa', 'google_pay', 'balance'].includes(paymentMethod)) {
      return fail('Choose a supported payment method');
    }
    if (paymentMethod === 'balance' && purpose !== 'booking') {
      return fail('Account balance can only pay for a booking');
    }

    // 3. Work out the amount from the database
    let amount = 0;
    let subaccount: string | undefined;
    let commission = 0;
    let paymentEmail = user.email || null;

    if (purpose === 'booking') {
      const { data: b } = await admin
        .from('bookings').select('*').eq('id', bookingId).eq('user_id', user.id).maybeSingle();
      if (!b) return fail('Booking not found for this user', 400, { bookingId });
      if (b.payment_status !== 'unpaid' || !['pending', 'accepted'].includes(b.status)) {
        return fail(`Booking not payable (status: ${b.status}, payment: ${b.payment_status})`);
      }
      amount = Number(b.total);
      commission = Number(b.commission);
      paymentEmail = b.contact_email || paymentEmail;

      // Pay from account balance
      if (paymentMethod === 'balance' || useBalance) {
        const { data: p } = await admin.from('profiles').select('balance').eq('id', user.id).single();
        if (Number(p?.balance || 0) < amount) {
          return fail('Your account balance is not enough to pay for this booking');
        }
        const { error: balanceError } = await admin
          .from('profiles').update({ balance: Number(p!.balance) - amount }).eq('id', user.id);
        if (balanceError) throw balanceError;

        const { error: bookingError } = await admin
          .from('bookings').update({ payment_status: 'paid' }).eq('id', bookingId);
        if (bookingError) throw bookingError;

        const { error: paymentError } = await admin.from('payments').insert({
          user_id: user.id, booking_id: bookingId, purpose, provider: 'balance',
          reference: `bal_${crypto.randomUUID()}`, amount, status: 'success',
        });
        if (paymentError) throw paymentError;
        return json({ paid_with_balance: true });
      }

      // Money goes direct to the host's bank, platform keeps commission
      const { data: l } = await admin.from('listings').select('owner_id').eq('id', b.listing_id).maybeSingle();
      if (!l) return fail('Listing for this booking was not found', 400, { listing_id: b.listing_id });
      const { data: ps } = await admin
        .from('provider_payment_settings').select('paystack_subaccount')
        .eq('provider_user_id', l.owner_id).maybeSingle();
      subaccount = ps?.paystack_subaccount || undefined;

    } else if (purpose === 'package') {
      const { data: pkg } = await admin
        .from('trip_packages').select('*').eq('id', packageId).eq('user_id', user.id).maybeSingle();
      if (!pkg) return fail('Trip package not found for this user', 400, { packageId });
      paymentEmail = pkg.contact_email || paymentEmail;
      const { data: bs } = await admin.from('bookings').select('total').eq('package_id', packageId);
      amount = (bs || []).reduce((a, x) => a + Number(x.total), 0) + Number(pkg.transfer_price || 0);
      console.log('init-payment package', { bookings: (bs || []).length, transfer_price: pkg.transfer_price, amount });
      await admin.from('trip_packages').update({ total: amount }).eq('id', packageId);

    } else if (purpose === 'transfer') {
      const { data: t } = await admin
        .from('airport_transfers').select('*').eq('id', transferId).eq('user_id', user.id).maybeSingle();
      if (!t) return fail('Transfer not found for this user', 400, { transferId });
      amount = Number(t.price);

    } else if (purpose === 'subscription') {
      amount = Number(settings?.subscription_price);

    } else if (purpose === 'prioritization') {
      amount = 15;

    } else {
      return fail(`Unknown purpose: ${purpose}`);
    }

    if (!(amount > 0)) return fail(`Nothing to pay (purpose: ${purpose}, amount: ${amount})`);

    const currency = String(profile?.country || '').trim().toLowerCase() === 'kenya' ? 'KES' : 'USD';
    const configuredRate = Number(settings?.kes_per_usd);
    const kesPerUsd = Number.isFinite(configuredRate) && configuredRate > 0 ? configuredRate : 130;
    const chargeAmount = currency === 'KES' ? Math.round(amount * kesPerUsd) : amount;
    if (input.expectedTotal != null) {
      const expectedTotal = Number(input.expectedTotal);
      if (!Number.isFinite(expectedTotal) || Math.abs(amount - expectedTotal) > 0.01) {
        return fail('The booking total changed. Please review the booking and try again.', 409, { expectedTotal: input.expectedTotal, actualTotal: amount });
      }
    }

    // 4a. Google Pay through Stripe
    if (paymentMethod === 'google_pay') {
      const stripeSecret = Deno.env.get('STRIPE_SECRET_KEY');
      if (!stripeSecret) return fail('Google Pay is not configured yet', 503);
      const merchantCountryCode = String(Deno.env.get('STRIPE_MERCHANT_COUNTRY') || 'KE').toUpperCase();
      if (!/^[A-Z]{3}$/.test(currency) || !/^[A-Z]{2}$/.test(merchantCountryCode)) {
        return fail('Stripe currency or merchant country configuration is invalid', 500);
      }

      const minorAmount = Math.round(chargeAmount * (zeroDecimalCurrencies.has(currency) ? 1 : 100));
      const form = new URLSearchParams({
        amount: String(minorAmount),
        currency: currency.toLowerCase(),
        'metadata[user_id]': user.id,
        'metadata[purpose]': purpose,
        'metadata[booking_id]': bookingId || '',
        'metadata[package_id]': packageId || '',
        'metadata[transfer_id]': transferId || '',
        'metadata[listing_id]': listingId || '',
      });
      const response = await fetch('https://api.stripe.com/v1/payment_intents', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${stripeSecret}`,
          'Content-Type': 'application/x-www-form-urlencoded',
        },
        body: form,
      });
      const intent = await response.json();
      if (!response.ok || !intent.client_secret) {
        return fail(intent.error?.message || 'Stripe could not initialize the payment', 400, intent);
      }

      const { error: saveError } = await admin.from('payments').insert({
        user_id: user.id,
        booking_id: bookingId || null,
        package_id: packageId || null,
        purpose,
        provider: 'stripe',
        reference: intent.id,
        amount: chargeAmount,
        currency,
      });
      if (saveError) {
        await fetch(`https://api.stripe.com/v1/payment_intents/${encodeURIComponent(intent.id)}/cancel`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${stripeSecret}` },
        });
        throw saveError;
      }
      return json({
        client_secret: intent.client_secret,
        currency,
        merchant_country_code: merchantCountryCode,
      });
    }

    // 4b. Card or M-Pesa through Paystack
    const paystackKey = Deno.env.get('PAYSTACK_SECRET_KEY');
    if (!paystackKey) return fail('PAYSTACK_SECRET_KEY is not set', 500);
    if (!paymentEmail) return fail('Your account has no email address, which Paystack requires');

    const reference = `ta_${crypto.randomUUID().replace(/-/g, '')}`;
    const body: Record<string, unknown> = {
      email: paymentEmail,
      amount: Math.round(chargeAmount * 100),
      currency,
      reference,
      callback_url: 'travelapp://paid',
      channels: [paymentMethod === 'mpesa' ? 'mobile_money' : 'card'],
      metadata: { purpose, bookingId, packageId, transferId, listingId, user_id: user.id },
    };
    if (subaccount) {
      body.subaccount = subaccount;
      body.transaction_charge = Math.round((currency === 'KES' ? Math.round(commission * kesPerUsd) : commission) * 100);
    }

    const res = await fetch('https://api.paystack.co/transaction/initialize', {
      method: 'POST',
      headers: { Authorization: `Bearer ${paystackKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    const r = await res.json().catch(() => null);
    if (!r?.status) {
      return fail(r?.message || `Paystack error (HTTP ${res.status})`, 400, { paystack: r, sent: { ...body, email: '[hidden]' } });
    }

    const { error: saveError } = await admin.from('payments').insert({
      user_id: user.id,
      booking_id: bookingId || null,
      package_id: packageId || null,
      purpose,
      reference,
      amount: chargeAmount,
      currency,
    });
    if (saveError) throw saveError;

    return json({ authorization_url: r.data.authorization_url, reference });
  } catch (e) {
    console.error('init-payment crashed', e);
    return json({ error: errText(e) }, 500);
  }
});