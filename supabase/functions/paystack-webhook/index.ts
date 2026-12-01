// Paystack webhook (deploy with verify_jwt = false). Set the URL in Paystack dashboard > Settings > API & Webhooks.
import { createClient } from 'npm:@supabase/supabase-js@2';

async function hmac512(secret: string, data: string) {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-512' }, false, ['sign']);
  const sig = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(data));
  return Array.from(new Uint8Array(sig)).map(b => b.toString(16).padStart(2, '0')).join('');
}
Deno.serve(async (req) => {
  const raw = await req.text();
  const sig = req.headers.get('x-paystack-signature');
  const secret = Deno.env.get('PAYSTACK_SECRET_KEY');
  if (!secret) return new Response('payment provider not configured', { status: 500 });
  if (!sig || sig !== await hmac512(secret, raw)) return new Response('bad signature', { status: 401 });
  let ev: any;
  try { ev = JSON.parse(raw); } catch { return new Response('invalid event', { status: 400 }); }
  if (ev.event !== 'charge.success') return new Response('ignored');
  const admin = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!);
  const ref = ev.data.reference;
  const { data: pay, error: paymentError } = await admin.from('payments').select('*').eq('reference', ref).maybeSingle();
  if (paymentError) return new Response('payment lookup failed', { status: 500 });
  if (!pay) return new Response('payment record not found', { status: 500 });
  if (pay.status === 'success' || pay.status === 'processing') return new Response('ok');
  if (Number(ev.data.amount) !== Math.round(Number(pay.amount) * 100) || ev.data.currency !== pay.currency) {
    console.error('Paystack amount or currency mismatch', { reference: ref, currency: ev.data.currency });
    return new Response('payment amount mismatch', { status: 400 });
  }

  const { data: claimed, error: claimError } = await admin.from('payments')
    .update({ status: 'processing' }).eq('id', pay.id).in('status', ['pending', 'failed']).select('*').maybeSingle();
  if (claimError) return new Response('payment could not be claimed', { status: 500 });
  if (!claimed) return new Response('ok');

  try {
    if (claimed.purpose === 'booking' && claimed.booking_id) {
      const { error } = await admin.from('bookings').update({ payment_status: 'paid' })
        .eq('id', claimed.booking_id).eq('user_id', claimed.user_id);
      if (error) throw error;
    } else if (claimed.purpose === 'package' && claimed.package_id) {
      const { error: packageError } = await admin.from('trip_packages').update({ payment_status: 'paid' })
        .eq('id', claimed.package_id).eq('user_id', claimed.user_id);
      if (packageError) throw packageError;
      const { error } = await admin.from('bookings').update({ payment_status: 'paid' })
        .eq('package_id', claimed.package_id).eq('user_id', claimed.user_id);
      if (error) throw error;
    } else if (claimed.purpose === 'transfer') {
      const transferId = ev.data.metadata?.transferId || ev.data.metadata?.transfer_id;
      if (!transferId) throw new Error('Paystack payment is missing its transfer reference');
      const { error } = await admin.from('airport_transfers').update({ payment_status: 'paid' })
        .eq('id', transferId).eq('user_id', claimed.user_id);
      if (error) throw error;
    } else if (claimed.purpose === 'subscription') {
      const { data: p, error } = await admin.from('profiles').select('subscription_until').eq('id', claimed.user_id).single();
      if (error) throw error;
      const base = p.subscription_until && new Date(p.subscription_until) > new Date() ? new Date(p.subscription_until) : new Date();
      base.setDate(base.getDate() + 30);
      const { error: updateError } = await admin.from('profiles').update({ subscription_until: base.toISOString() }).eq('id', claimed.user_id);
      if (updateError) throw updateError;
    } else if (claimed.purpose === 'prioritization') {
      const listingId = ev.data.metadata?.listingId || ev.data.metadata?.listing_id;
      if (!listingId) throw new Error('Paystack payment is missing its listing reference');
      const until = new Date(); until.setDate(until.getDate() + 14);
      const { error } = await admin.from('listings').update({ is_prioritized: true, priority_until: until.toISOString() }).eq('id', listingId);
      if (error) throw error;
    } else {
      throw new Error(`Unsupported payment purpose: ${claimed.purpose}`);
    }

    const { error } = await admin.from('payments').update({ status: 'success' }).eq('id', claimed.id);
    if (error) throw error;
  } catch (error) {
    const { error: resetError } = await admin.from('payments').update({ status: 'pending' })
      .eq('id', claimed.id).eq('status', 'processing');
    if (resetError) console.error('Could not reset Paystack payment after fulfillment failure:', resetError.message);
    console.error('Paystack payment fulfillment failed:', error);
    return new Response('payment received but fulfillment failed', { status: 500 });
  }
  return new Response('ok');
});
