const PRODUCT_PRICES = {
  "product:light": 30000,
  "product:skull-light": 25000,
  "product:sheep-light": 25000,
  "product:modern-light": 25000,
  "product:pony-light": 25000,
  "product:bedroom-light": 30000,
  "product:can-opener-keychain": 5000,
  "product:pet-collar": 15000,
  "product:swat-keychain": 5000,
  "product:brush-holder": 15000,
  "product:swat-pen-holder": 15000,
  "product:glass-holder": 15000,
  "product:candy-dish": 18000,
  "product:doctor-pen-holder": 15000,
  "product:chest": 25000,
  "product:phone-holder": 15000,
  "gift:g1": 38000,
  "gift:g2": 55000,
  "gift:g3": 50000,
  "photo-print": 35000,
};

for (const size of [10, 15, 20]) {
  const prices = { 10: 20000, 15: 30000, 20: 45000 };
  PRODUCT_PRICES[`figure:${size}:painted`] = prices[size];
  PRODUCT_PRICES[`figure:${size}:unpainted`] = prices[size] - 5000;
}

let tokenCache;

function json(data, status, origin) {
  const headers = {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type",
    "Vary": "Origin",
  };
  if (origin) headers["Access-Control-Allow-Origin"] = origin;
  return new Response(JSON.stringify(data), { status, headers });
}

function preflight(origin) {
  return new Response(null, {
    status: 204,
    headers: {
      "Access-Control-Allow-Origin": origin,
      "Access-Control-Allow-Methods": "POST, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type",
      "Access-Control-Max-Age": "86400",
      "Vary": "Origin",
    },
  });
}

async function readJson(request) {
  const text = await request.text();
  if (new TextEncoder().encode(text).length > 32768) throw new Error("Хүсэлтийн хэмжээ хэтэрсэн байна.");
  try {
    return JSON.parse(text);
  } catch {
    throw new Error("Хүсэлтийн JSON мэдээлэл буруу байна.");
  }
}

function normalizeBaseUrl(value) {
  const url = new URL(value);
  if (url.protocol !== "https:" || !["quickqr.qpay.mn", "sandbox-quickqr.qpay.mn"].includes(url.hostname)) {
    throw new Error("QPAY_BASE_URL must use an official QPay Quick QR host.");
  }
  return url.origin;
}

export function calculateTotal(items, delivery) {
  if (!Array.isArray(items) || items.length < 1 || items.length > 30) {
    throw new Error("Сагсны барааны мэдээлэл буруу байна.");
  }

  let total = delivery ? 7000 : 0;
  for (const item of items) {
    if (!item || typeof item.sku !== "string" || !Object.hasOwn(PRODUCT_PRICES, item.sku)) {
      throw new Error("Сагсанд QPay-д тохирохгүй бараа байна. Бараагаа дахин сонгоно уу.");
    }
    if (!Number.isInteger(item.qty) || item.qty < 1 || item.qty > 20) {
      throw new Error("Барааны тоо буруу байна.");
    }
    total += PRODUCT_PRICES[item.sku] * item.qty;
  }
  if (!Number.isSafeInteger(total) || total < 1000 || total > 5000000) {
    throw new Error("Төлбөрийн дүн зөвшөөрөгдөх хязгаараас гадуур байна.");
  }
  return total;
}

async function getAccessToken(env, baseUrl) {
  const now = Math.floor(Date.now() / 1000);
  if (tokenCache && tokenCache.expiresAt > now + 30) return tokenCache.value;

  const credentials = new TextEncoder().encode(`${env.QPAY_USERNAME}:${env.QPAY_PASSWORD}`);
  const basic = btoa(Array.from(credentials, byte => String.fromCharCode(byte)).join(""));
  const response = await fetch(`${baseUrl}/v2/auth/token`, {
    method: "POST",
    headers: {
      Authorization: `Basic ${basic}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ terminal_id: env.QPAY_TERMINAL_ID }),
  });
  if (!response.ok) throw new Error(`QPay authentication failed (${response.status}).`);

  const result = await response.json();
  const expiresAt = Number(result.expires_in);
  if (typeof result.access_token !== "string" || !Number.isFinite(expiresAt) || expiresAt <= now) {
    throw new Error("QPay returned an invalid access token or expiry.");
  }
  tokenCache = { value: result.access_token, expiresAt };
  return tokenCache.value;
}

async function qpayRequest(env, baseUrl, path, init) {
  for (let attempt = 0; attempt < 2; attempt++) {
    const token = await getAccessToken(env, baseUrl);
    const response = await fetch(`${baseUrl}${path}`, {
      ...init,
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
        ...(init && init.headers),
      },
    });
    if ((response.status === 401 || response.status === 403) && attempt === 0) {
      tokenCache = undefined;
      continue;
    }
    if (!response.ok) throw new Error(`QPay request failed (${response.status}).`);
    return response.json();
  }
  throw new Error("QPay authentication failed after refreshing the access token.");
}

function getPaidAmount(data) {
  const values = [data.paid_amount, data.payment_amount, data.amount_paid];
  for (const value of values) {
    if (value !== undefined && value !== null && Number.isFinite(Number(value))) return Number(value);
  }
  return null;
}

function isPaid(data, expectedAmount) {
  const status = String(data.payment_status || data.invoice_status || data.status || "").toUpperCase();
  const paidAmount = getPaidAmount(data);
  if (["PAID", "SUCCESS", "SUCCESSFUL"].includes(status)) {
    return paidAmount === null || paidAmount >= expectedAmount;
  }
  if (paidAmount !== null && paidAmount >= expectedAmount && Number(data.count) > 0) return true;
  return Array.isArray(data.payments) && data.payments.some(payment => {
    const paymentStatus = String(payment.payment_status || payment.status || "").toUpperCase();
    const amount = Number(payment.payment_amount || payment.amount || 0);
    return ["PAID", "SUCCESS", "SUCCESSFUL"].includes(paymentStatus) && amount >= expectedAmount;
  });
}

function verifyEnvironment(env) {
  const required = [
    "QPAY_BASE_URL",
    "QPAY_USERNAME",
    "QPAY_PASSWORD",
    "QPAY_TERMINAL_ID",
    "QPAY_INVOICE_CODE",
    "QPAY_RECEIVER_CODE",
    "QPAY_SITE_ORIGIN",
  ];
  const missing = required.filter(key => !env[key]);
  if (missing.length) throw new Error(`Worker тохиргоо дутуу байна: ${missing.join(", ")}`);
}

async function createInvoice(request, env, body) {
  verifyEnvironment(env);
  const baseUrl = normalizeBaseUrl(env.QPAY_BASE_URL);
  const amount = calculateTotal(body.items, body.delivery === true);
  const orderNo = `NS${Date.now()}${crypto.randomUUID().replaceAll("-", "").slice(0, 8).toUpperCase()}`;
  const callbackUrl = new URL("/api/qpay/callback", request.url);
  callbackUrl.searchParams.set("order_no", orderNo);

  const result = await qpayRequest(env, baseUrl, "/v2/invoice", {
    method: "POST",
    body: JSON.stringify({
      invoice_code: env.QPAY_INVOICE_CODE,
      sender_invoice_no: orderNo,
      invoice_receiver_code: env.QPAY_RECEIVER_CODE,
      invoice_description: `Namuun Studio захиалга ${orderNo}`,
      amount,
      callback_url: callbackUrl.toString(),
    }),
  });

  if (typeof result.invoice_id !== "string" || !result.invoice_id) {
    throw new Error("QPay invoice response did not contain an invoice_id.");
  }
  if (typeof result.qr_image !== "string" || !result.qr_image) {
    throw new Error("QPay invoice response did not contain a QR image.");
  }

  await env.ORDERS.put(orderNo, JSON.stringify({
    invoiceId: result.invoice_id,
    amount,
    createdAt: Date.now(),
    status: "PENDING",
  }), { expirationTtl: 86400 });

  return {
    invoice_id: result.invoice_id,
    sender_invoice_no: orderNo,
    amount,
    qr_image: result.qr_image,
    qr_text: typeof result.qr_text === "string" ? result.qr_text : "",
    urls: Array.isArray(result.urls) ? result.urls.filter(item => item && typeof item.link === "string") : [],
  };
}

async function checkPayment(orderNo, env) {
  if (!/^[A-Z0-9]{8,40}$/.test(orderNo)) throw new Error("Захиалгын дугаар буруу байна.");
  const stored = await env.ORDERS.get(orderNo);
  if (!stored) throw new Error("Захиалга олдсонгүй эсвэл хугацаа дууссан байна.");
  const order = JSON.parse(stored);
  if (order.status === "PAID") return { paid: true, amount: order.amount };

  const baseUrl = normalizeBaseUrl(env.QPAY_BASE_URL);
  const result = await qpayRequest(env, baseUrl, "/v2/payment/check", {
    method: "POST",
    body: JSON.stringify({ invoice_id: order.invoiceId }),
  });
  const paid = isPaid(result, order.amount);
  if (paid) {
    order.status = "PAID";
    order.paidAt = Date.now();
    await env.ORDERS.put(orderNo, JSON.stringify(order), { expirationTtl: 86400 });
  }
  return { paid, amount: order.amount };
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const origin = request.headers.get("Origin");

    if (url.pathname === "/api/qpay/callback" && request.method === "POST") {
      try {
        verifyEnvironment(env);
        const orderNo = url.searchParams.get("order_no");
        const result = await checkPayment(orderNo, env);
        return json({ success: true, paid: result.paid }, 200);
      } catch (error) {
        console.error("QPay callback verification failed:", error instanceof Error ? error.message : "unknown error");
        return json({ success: false }, 400);
      }
    }

    if (!origin || origin !== env.QPAY_SITE_ORIGIN) {
      return json({ error: "Зөвшөөрөгдөөгүй хүсэлт." }, 403);
    }
    if (request.method === "OPTIONS") return preflight(origin);

    try {
      if (request.method !== "POST") return json({ error: "Энэ хүсэлтийн арга зөвшөөрөгдөөгүй." }, 405, origin);
      if (Number(request.headers.get("Content-Length") || 0) > 32768) {
        return json({ error: "Хүсэлтийн хэмжээ хэтэрсэн байна." }, 413, origin);
      }
      verifyEnvironment(env);
      const body = await readJson(request);

      if (url.pathname === "/api/invoice") {
        const invoice = await createInvoice(request, env, body);
        return json(invoice, 200, origin);
      }
      if (url.pathname === "/api/status") {
        const { order_no: orderNo } = body;
        const result = await checkPayment(orderNo, env);
        return json(result, 200, origin);
      }
      return json({ error: "Хүссэн зам олдсонгүй." }, 404, origin);
    } catch (error) {
      const message = error instanceof Error ? error.message : "Төлбөрийн хүсэлт амжилтгүй боллоо.";
      const status = /Сагс|тоо|Төлбөрийн дүн|захиалгын дугаар|Захиалга олдсон|QPay-д тохирохгүй|JSON мэдээлэл/.test(message) ? 400 : /хэмжээ хэтэрсэн/.test(message) ? 413 : 502;
      return json({ error: message }, status, origin);
    }
  },
};
