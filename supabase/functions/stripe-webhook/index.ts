import Stripe from "https://esm.sh/stripe@15.12.0?target=deno";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.45.4?target=deno";
import { serve } from "https://deno.land/std@0.224.0/http/server.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers":
    "authorization, x-client-info, apikey, content-type, stripe-signature",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

function jsonResponse(
  body: unknown,
  init: ResponseInit = {},
): Response {
  return new Response(JSON.stringify(body), {
    ...init,
    headers: {
      "Content-Type": "application/json",
      ...corsHeaders,
      ...(init.headers ?? {}),
    },
  });
}

function requireEnv(name: string): string {
  const value = Deno.env.get(name);
  if (!value) throw new Error(`Missing env: ${name}`);
  return value;
}

serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (req.method !== "POST") return jsonResponse({ error: "Method not allowed" }, { status: 405 });

  try {
    const stripeSecretKey = requireEnv("STRIPE_SECRET_KEY");
    const stripeWebhookSecret = requireEnv("STRIPE_WEBHOOK_SECRET");
    const supabaseUrl = requireEnv("SUPABASE_URL");
    const supabaseServiceRoleKey = requireEnv("SUPABASE_SERVICE_ROLE_KEY");

    const stripe = new Stripe(stripeSecretKey, {
      apiVersion: "2024-06-20",
      httpClient: Stripe.createFetchHttpClient(),
    });

    const supabase = createClient(supabaseUrl, supabaseServiceRoleKey, {
      auth: { persistSession: false },
    });

    const signature = req.headers.get("stripe-signature");
    if (!signature) return jsonResponse({ error: "Missing stripe-signature" }, { status: 400 });

    const payload = await req.text();
    const event = stripe.webhooks.constructEvent(
      payload,
      signature,
      stripeWebhookSecret,
    );

    if (event.type === "checkout.session.completed") {
      const session = event.data.object as Stripe.Checkout.Session;
      const sessionId = session.id;
      const paymentStatus = session.payment_status ?? null;
      const currency = session.currency ?? null;
      const amountTotal = session.amount_total ?? null;
      const mode = session.mode ?? null;
      const subscriptionId = typeof session.subscription === "string"
        ? session.subscription
        : null;
      const paymentIntentId = typeof session.payment_intent === "string"
        ? session.payment_intent
        : null;
      const customerEmail = session.customer_details?.email ?? null;

      const updatePayload = {
        status: "paid",
        stripe_payment_status: paymentStatus,
        stripe_currency: currency,
        stripe_amount_total: amountTotal,
        stripe_mode: mode,
        stripe_subscription_id: subscriptionId,
        stripe_payment_intent_id: paymentIntentId,
        stripe_customer_email: customerEmail,
        stripe_event: event as unknown,
      };

      const { data: updated, error: updateError } = await supabase
        .from("donations")
        .update(updatePayload)
        .eq("stripe_checkout_session_id", sessionId)
        .select("id")
        .maybeSingle();

      if (updateError) return jsonResponse({ error: "DB update failed" }, { status: 500 });

      if (!updated) {
        const { error: insertError } = await supabase.from("donations").insert({
          amount_cents: amountTotal ?? 0,
          currency: currency ?? "unknown",
          interval: mode === "subscription" ? "monthly" : "once",
          dedicate: false,
          status: "paid",
          stripe_checkout_session_id: sessionId,
          stripe_payment_status: paymentStatus,
          stripe_currency: currency,
          stripe_amount_total: amountTotal,
          stripe_mode: mode,
          stripe_subscription_id: subscriptionId,
          stripe_payment_intent_id: paymentIntentId,
          stripe_customer_email: customerEmail,
          stripe_event: event as unknown,
        });

        if (insertError) return jsonResponse({ error: "DB insert failed" }, { status: 500 });
      }
    }

    return jsonResponse({ received: true });
  } catch (err) {
    const message = err instanceof Error ? err.message : "Unknown error";
    return jsonResponse({ error: message }, { status: 400 });
  }
});
