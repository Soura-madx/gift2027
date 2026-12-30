# LittleWorld Gifts — personalized gift SaaS

A Node.js application for the romantic 10-scene interactive gift. The customer's photos, voice recordings and optional background song are stored as database media, not as public uploads. One reusable gift template serves every order.

## Customer journey

1. Visit the homepage, complete the form (recipient, sender, messages, three wishes, year, WhatsApp contact), optionally add up to 12 photos, up to 4 voice notes and their own background song. The buyer confirms permission to upload their media.
2. A private management link is generated, with a high-entropy key after the `#`. Save this link privately. Buyers don't need a separate password account. The public permanent gift URL is reserved immediately, but does not expose any private gift content while locked.
3. Start the private preview. There is one active preview session, lasting up to 24 hours. It can be resumed before completion from the management page (resuming invalidates the old preview key). The preview ends automatically when the buyer reaches the final celebration. It also expires if the 24-hour session ends.
4. The management page moves to Payment required. Customer pays via the configured UPI ID or seller-arranged payment and submits the transaction reference/UTR. **Submitting a reference is not payment verification.**
5. Seller signs in at `/admin`, finds the order, checks their actual UPI/bank receipt independently, then confirms and unlocks the gift. The same permanent URL immediately opens the gift. A QR image, copy-link action and direct WhatsApp share link appear. WhatsApp opens the recipient chat/chooser; the buyer still taps Send.
6. The approval persists in the database and has no expiry. The public URL and QR are usable on any device until the service/domain/database is unavailable; there is no recurring customer payment.

The buyer's background song uses only the uploaded file, loops after the recipient's first interactive tap, pauses while the voice-note scene is open, and can be paused using the music control. Browsers restrict autoplay before a gesture. Microphone-based balloon activity has a manual tap fallback.

## Quick local setup (Windows PowerShell)

Requirements: Node.js **22.13 or later** (Node 24 recommended); npm. No separate database install is needed for SQLite mode.

```powershell
npm install
Copy-Item .env.example .env
node -e "console.log(require('node:crypto').randomBytes(48).toString('hex'))"
```

Open `.env` in VS Code. Set your own strong `ADMIN_PASSWORD` (at least 12 characters) and paste the generated random string into `SESSION_SECRET` (at least 32 characters). Set your actual UPI ID, UPI name, support WhatsApp number and selling price. For testing, payment details can remain blank; simulated approval is possible using a test transaction reference. **Do not enter a fake UPI ID for a live customer.**

```powershell
npm start
```

Open:
- Customer site: http://localhost:3000
- Owner dashboard: http://localhost:3000/admin

On a phone, the local `localhost` URL points to the phone, not your PC; production sharing requires a real HTTPS domain. A physical microphone generally needs HTTPS or localhost.

## Deployment with a persistent database

Deploy the project as a Node.js app, not as a static HTML site. The application listens on the platform-provided `PORT`; its start command is `npm start`. Install dependencies with `npm ci --omit=dev`.

For a single-server VPS with a persistent disk, SQLite works out of the box; set `SQLITE_PATH` to a durable writable location and back up the SQLite database consistently (including WAL, or use a SQLite backup). Do not use a disposable filesystem or multiple SQLite server replicas.

For a Hostinger plan that supports Node.js 22.13+ and a persistent MySQL database, create a MySQL database and user in the hosting control panel. Set:

```dotenv
NODE_ENV=production
PUBLIC_BASE_URL=https://gifts.yourdomain.com
TRUST_PROXY=1
ADMIN_PASSWORD=your-own-strong-password
SESSION_SECRET=your-own-random-secret
GIFT_PRICE_INR=149
UPI_ID=your-real-upi-id
UPI_NAME=Your business name
SUPPORT_WHATSAPP=your-international-whatsapp-digits
DB_DRIVER=mysql
DB_HOST=your-database-host
DB_PORT=3306
DB_NAME=your-database-name
DB_USER=your-database-user
DB_PASSWORD=your-database-password
```

The app creates its two tables and indexes automatically on first start. The DB user needs CREATE TABLE/INDEX and normal SELECT/INSERT/UPDATE rights. Use a stable domain and database. Configure HTTPS and trusted reverse proxy correctly; `TRUST_PROXY=1` assumes exactly one trusted proxy hop and must match your infrastructure. Allow request bodies of at least 34 MB, and ensure your MySQL maximum allowed packet is larger than an 8 MB individual media BLOB. Keep the database private; back up the database (including its media) regularly. Check your plan supports these capabilities before going live.

The MySQL adapter is included, but only the SQLite path was executed in the automated integration/browser tests in this workspace. Test the MySQL deployment and physical mobile microphones on your own hosting before selling to real customers.

## Payment configuration

The sample price of ₹149 is a configurable placeholder; adjust `GIFT_PRICE_INR` before launch. The amount is snapshotted per order so changing the price doesn't change existing orders. The app uses a UPI deeplink when a genuine `UPI_ID` is configured. UPI app behavior varies by browser/device; the displayed UPI details and contact information allow manual payment. There is no payment-gateway webhook or automated bank verification in this version. Always verify funds independently before pressing **Confirm & unlock permanently**.

## Data and security

- High-entropy random private management keys and preview keys are hashed in the database. They are bearer capabilities: keep private management links safe. There is no OTP/password reset service for buyers.
- The permanent public link does not include the private key. It is intentionally shareable once unlocked; anyone who receives it can view the gift. The server gates the gift HTML and media independently, including range requests for audio.
- Completion / expiry clears and invalidates the preview key. The recipient link remains locked until a protected admin action updates the persisted status.
- Preview HTML is delivered to the creator during a legitimate preview and can technically be photographed, saved or recorded then. The system protects access to the hosted link and media; it is not DRM and cannot prevent screenshots or copying of already-delivered content.
- Admin authentication uses a signed short-lived HttpOnly cookie and a strong environment-only password. Production requires HTTPS; admin actions require the session and a custom same-origin action header. Basic per-process login and creation rate limits are included. Configure external rate limits, monitoring, and backups before public scale.
- Uploads accept common image/audio formats with signature checks, at most 12 photos (3 MB per photo), 4 notes, and 1 song (8 MB per audio file); total 32 MB. Uploads use a known content length, and media is served inline with restricted content types. Never upload media without permission. Keep the database secured; establish user support/deletion and retention procedures, especially for abandoned unpaid orders.
- No live customer data, credentials, test transactions, or database files are included in the source ZIP.

## Tests

```sh
npm test
```

The bundled SQLite integration test checks creation, private order authentication, preview re-issue and revocation, locked public content/media, range streaming, reference submission, verified admin approval, QR output, and durable unlock after closing/reopening the database. A separate mobile-sized Chromium smoke test was also run in the development environment through the full buyer/preview/payment/admin/recipient flow with local simulated upload files; no actual money was transferred. The physical microphone, external WhatsApp delivery and live UPI payment are not part of this automated test.

## Project layout

- `server.mjs` — API, access control, media delivery, QR and manual approval
- `store.mjs` — SQLite and optional MySQL storage adapters
- `public/` — storefront/form, private order page, admin dashboard and lock pages
- `templates/gift.html` — reusable interactive 10-scene gift and background song player
- `test/flow.test.mjs` — integration tests
