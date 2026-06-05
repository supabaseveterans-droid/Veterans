import Stripe from "https://esm.sh/stripe@15.12.0?target=deno";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.45.4?target=deno";
import { serve } from "https://deno.land/std@0.224.0/http/server.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers":
    "authorization, x-client-info, apikey, content-type",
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

function normalizeCurrency(input: string): string {
  return input.trim().toLowerCase();
}

function toAmountCents(amount: number): number {
  return Math.round(amount * 100);
}

serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (req.method !== "POST") return jsonResponse({ error: "Method not allowed" }, { status: 405 });

  try {
    const stripeSecretKey = requireEnv("STRIPE_SECRET_KEY");
    const supabaseUrl = requireEnv("SUPABASE_URL");
    const supabaseServiceRoleKey = requireEnv("SUPABASE_SERVICE_ROLE_KEY");
    const publicSiteUrl = Deno.env.get("PUBLIC_SITE_URL") ?? "";

    const stripe = new Stripe(stripeSecretKey, {
      apiVersion: "2024-06-20",
      httpClient: Stripe.createFetchHttpClient(),
    });

    const supabase = createClient(supabaseUrl, supabaseServiceRoleKey, {
      auth: { persistSession: false },
    });

    const payload = await req.json().catch(() => ({}));
    const amount = Number(payload.amount);
    const currency = normalizeCurrency(String(payload.currency ?? "brl"));
    const interval = String(payload.interval ?? "once");
    const dedicate = Boolean(payload.dedicate ?? false);

    const allowedCurrencies = new Set(["brl", "usd", "eur"]);
    if (!allowedCurrencies.has(currency)) {
      return jsonResponse({ error: "Unsupported currency" }, { status: 400 });
    }

    if (!Number.isFinite(amount) || amount <= 0) {
      return jsonResponse({ error: "Invalid amount" }, { status: 400 });
    }

    const amountCents = toAmountCents(amount);
    if (amountCents < 100) {
      return jsonResponse({ error: "Minimum amount is 1.00" }, { status: 400 });
    }

    if (amountCents > 10_000_000) {
      return jsonResponse({ error: "Amount too large" }, { status: 400 });
    }

    const origin = req.headers.get("origin") ?? publicSiteUrl;
    if (!origin) {
      return jsonResponse({ error: "Missing site origin" }, { status: 400 });
    }

    const successUrl = `${origin}?success=1&session_id={CHECKOUT_SESSION_ID}`;
    const cancelUrl = `${origin}?canceled=1`;

    const isMonthly = interval === "monthly";
    const mode: "payment" | "subscription" = isMonthly ? "subscription" : "payment";

    const session = await stripe.checkout.sessions.create({
      mode,
      success_url: successUrl,
      cancel_url: cancelUrl,
      line_items: [
        isMonthly
          ? {
            quantity: 1,
            price_data: {
              currency,
              unit_amount: amountCents,
              recurring: { interval: "month" },
              product_data: {
                name: "Donation (Monthly)",
              },
            },
          }
          : {
            quantity: 1,
            price_data: {
              currency,
              unit_amount: amountCents,
              product_data: {
                name: "Donation",
              },
            },
          },
      ],
      metadata: {
        dedicate: dedicate ? "true" : "false",
        interval: isMonthly ? "monthly" : "once",
      },
    });

    const { error: insertError } = await supabase.from("donations").insert({
      amount_cents: amountCents,
      currency,
      interval: isMonthly ? "monthly" : "once",
      dedicate,
      status: "checkout_created",
      stripe_checkout_session_id: session.id,
      stripe_mode: mode,
    });

    if (insertError) {
      return jsonResponse({ error: "Failed to store donation" }, { status: 500 });
    }

    return jsonResponse({ url: session.url, id: session.id });
  } catch (err) {
    const message = err instanceof Error ? err.message : "Unknown error";
    return jsonResponse({ error: message }, { status: 500 });
  }
});
