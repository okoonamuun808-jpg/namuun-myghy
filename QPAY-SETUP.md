# QPay Quick QR setup

The GitHub Pages site stays static. `qpay-worker.mjs` is a separate Cloudflare Worker that keeps QPay credentials private, creates invoices using server-calculated prices, and verifies payment through QPay before the site marks an order paid.

## Before deploying

- The QPay password previously pasted into chat should be revoked and replaced. Do not put credentials in `index.html`, GitHub, or this file.
- Confirm with QPay that the issued credentials are for the **Quick QR** host and obtain the production `terminal_id` and `invoice_receiver_code`. Do not use sample/test values.
- The worker currently uses the Quick QR sandbox. Switch to production only after QPay confirms production access and testing is complete.

## Cloudflare setup

1. Sign in to Cloudflare and install Wrangler locally with `npm install --save-dev wrangler`.
2. Create the KV namespace: `npx wrangler kv namespace create ORDERS`.
3. Copy the returned namespace ID into `wrangler.toml` in place of `REPLACE_WITH_ORDERS_KV_NAMESPACE_ID`.
4. Save the new QPay values as Cloudflare secrets:

   ```text
   npx wrangler secret put QPAY_USERNAME
   npx wrangler secret put QPAY_PASSWORD
   npx wrangler secret put QPAY_TERMINAL_ID
   npx wrangler secret put QPAY_RECEIVER_CODE
   ```

   Enter each value only at Wrangler's hidden prompt. Do not paste the password into chat or source files.
5. Deploy from this directory: `npx wrangler deploy`.
6. Copy the Worker URL printed by Wrangler (for example `https://namuun-studio-qpay.<account>.workers.dev`).
7. Set `QPAY_WORKER_URL` in the `CONFIG` object near the top of `index.html` to that URL, then upload the updated `index.html` to the root of the GitHub Pages repository and commit it.
8. Test with QPay sandbox first. Once QPay confirms production access, change `QPAY_BASE_URL` in `wrangler.toml` to `https://quickqr.qpay.mn`, then deploy again.

The `QPAY_RECEIVER_CODE` and `QPAY_TERMINAL_ID` are intentionally not guessed. The sample values in API documentation may be test data and must not be used for a live merchant.

## API

- `POST /api/invoice` accepts SKU and quantity only. The Worker calculates product prices and delivery fee; it does not trust a browser-supplied amount.
- `POST /api/status` checks the stored invoice with QPay and reports paid only when QPay confirms the expected amount.
- `POST /api/qpay/callback` re-checks status with QPay; the callback itself is not treated as proof of payment.

The Worker stores invoice IDs, amounts, and payment state in KV for 24 hours. It does not store customer names, phone numbers, addresses, or QPay tokens in KV.
