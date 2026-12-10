import assert from "node:assert/strict";
import test from "node:test";
import worker, { calculateTotal } from "./qpay-worker.mjs";

const origin = "https://okoonamuun808-jpg.github.io";

function createEnv(orders = new Map()) {
  return {
    QPAY_BASE_URL: "https://sandbox-quickqr.qpay.mn",
    QPAY_USERNAME: "test-user",
    QPAY_PASSWORD: "test-password",
    QPAY_TERMINAL_ID: "test-terminal",
    QPAY_INVOICE_CODE: "NAMUUNSTUDIO_INVOICE",
    QPAY_RECEIVER_CODE: "test-receiver",
    QPAY_SITE_ORIGIN: origin,
    ORDERS: {
      get: async key => orders.get(key) || null,
      put: async (key, value) => orders.set(key, value),
    },
  };
}

test("calculates totals from server-side prices, including delivery", () => {
  assert.equal(calculateTotal([{ sku: "product:light", qty: 1 }], true), 37000);
  assert.equal(calculateTotal([{ sku: "figure:15:unpainted", qty: 2 }], false), 50000);
});

test("rejects unknown products and invalid quantities", () => {
  assert.throws(() => calculateTotal([{ sku: "forged", qty: 1 }], false));
  assert.throws(() => calculateTotal([{ sku: "product:light", qty: 0 }], false));
});

test("creates invoices using server totals and verifies QPay payment status", async t => {
  const orders = new Map();
  const calls = [];
  const originalFetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = originalFetch; });
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), init });
    if (String(url).endsWith("/v2/auth/token")) {
      return Response.json({ access_token: "test-token", expires_in: Math.floor(Date.now() / 1000) + 3600 });
    }
    if (String(url).endsWith("/v2/invoice")) {
      return Response.json({ invoice_id: "invoice-1", qr_image: "dGVzdA==", urls: [] });
    }
    if (String(url).endsWith("/v2/payment/check")) {
      return Response.json({ payment_status: "PAID", paid_amount: 37000 });
    }
    throw new Error(`Unexpected QPay URL: ${url}`);
  };

  const createRequest = new Request("https://worker.example/api/invoice", {
    method: "POST",
    headers: { Origin: origin, "Content-Type": "application/json" },
    body: JSON.stringify({
      items: [{ sku: "product:light", qty: 1, price: 1 }],
      delivery: true,
    }),
  });
  const createdResponse = await worker.fetch(createRequest, createEnv(orders));
  assert.equal(createdResponse.status, 200);
  const created = await createdResponse.json();
  assert.equal(created.amount, 37000);
  assert.ok(created.sender_invoice_no);

  const invoiceCall = calls.find(call => call.url.endsWith("/v2/invoice"));
  const invoiceBody = JSON.parse(invoiceCall.init.body);
  assert.equal(invoiceBody.amount, 37000);
  assert.equal(invoiceBody.invoice_code, "NAMUUNSTUDIO_INVOICE");
  assert.equal(invoiceBody.sender_invoice_no, created.sender_invoice_no);
  assert.ok(orders.has(created.sender_invoice_no));

  const statusRequest = new Request("https://worker.example/api/status", {
    method: "POST",
    headers: { Origin: origin, "Content-Type": "application/json" },
    body: JSON.stringify({ order_no: created.sender_invoice_no }),
  });
  const statusResponse = await worker.fetch(statusRequest, createEnv(orders));
  assert.equal(statusResponse.status, 200);
  assert.deepEqual(await statusResponse.json(), { paid: true, amount: 37000 });
});
