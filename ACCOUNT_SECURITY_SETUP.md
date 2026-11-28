# Account safety update — setup (about 10 minutes)

Everything here was tested with 12 server tests and 49 phone-browser checks. The database part could not be run
here (Prisma's engine cannot be downloaded in my sandbox), so the **last step validates it on your computer**.

## 1. Copy the files (replace / add)
New:      routes/account.js · lib/security.js · public/account-security.js · tests/account.test.mjs · tests/fakePrisma.mjs
Replace:  routes/auth.js · middleware/auth.js · public/index.html · public/sherz-modern.css · public/i18n.js
(`routes/auth.js` and `middleware/auth.js` are the files you sent me, with the security changes added.)

## 2. prisma/schema.prisma — two additions (nothing else changes)

**2a.** In `model User`, find these two lines:
```
  googleId     String? @unique
  avatarUrl    String?
```
and add this block right after them:
```
  // ✅ Age (13+): only month + year are kept; the exact birthday is never asked
  birthYear      Int?
  birthMonth     Int?
  ageConfirmedAt DateTime?

  // ✅ Account security
  devices        UserDevice[]
  securityEvents SecurityEvent[]
```

**2b.** Paste this at the very end of the file:
```
// ─────────────────────────────────────────────────────────────────────────────
// Account security: the devices an account is signed in on, a short history of
// what happened, and sessions that were signed out remotely.
// ─────────────────────────────────────────────────────────────────────────────

model UserDevice {
  id          String   @id @default(cuid())
  userId      String
  user        User     @relation(fields: [userId], references: [id], onDelete: Cascade)
  deviceId    String // random id the app generates once per install
  sessionId   String? // the current sign-in on this device (changes at every fresh sign-in)
  label       String   @default("Unknown device")
  platform    String   @default("web") // android | ios | web | desktop
  ipHash      String? // keyed hash, never the raw address
  firstSeenAt DateTime @default(now())
  lastSeenAt  DateTime @default(now())

  @@unique([userId, deviceId])
  @@index([userId, lastSeenAt])
}

model SecurityEvent {
  id          String    @id @default(cuid())
  userId      String
  user        User      @relation(fields: [userId], references: [id], onDelete: Cascade)
  kind        String // signup | login | google_login | login_failed | login_locked | login_after_failures | new_device | device_signed_out | data_export | age_confirmed
  alert       Boolean   @default(false) // true = worth telling the person about
  seenAt      DateTime? // when the person opened the alert
  deviceId    String?
  deviceLabel String?
  ipHash      String?
  meta        Json?
  createdAt   DateTime  @default(now())

  @@index([userId, createdAt])
  @@index([userId, alert, seenAt])
}

model RevokedSession {
  sid       String   @id
  userId    String
  expiresAt DateTime
  createdAt DateTime @default(now())

  @@index([expiresAt])
}
```

## 3. server.js — three small edits

**3a.** Find:
```
import { authRouter }  from './routes/auth.js';
```
Replace with:
```
import { authRouter }  from './routes/auth.js';
import { accountRouter } from './routes/account.js';              // account safety: devices, security log, export, delete
import { initSecurity, isSessionRevoked } from './lib/security.js';
```

**3b.** Find:
```
app.use('/api/auth', authRouter(prisma));
```
Replace with:
```
app.use('/api/auth', authRouter(prisma));
app.use('/api/account', accountRouter(prisma));
initSecurity(prisma);                                                    // loads signed-out sessions, then refreshes every minute
```

**3c.** In `voiceVerifyToken`, find:
```
    if (token) { const d = jwt.verify(token, process.env.JWT_SECRET); return d?.id ? d : null; }
```
Replace with:
```
    if (token) { const d = jwt.verify(token, process.env.JWT_SECRET); if (d?.sid && isSessionRevoked(d.sid)) return null; return d?.id ? d : null; }   // a signed-out device stops talking too
```

## 4. Database (run on your computer, in the project folder)
```
npx prisma validate
npx prisma migrate dev --name account_security
```
`validate` must say the schema is valid. If your project does not use migrations, use `npx prisma db push` instead.
Prisma also writes the exact SQL, so you can read it before it runs. The change only ADDS 3 columns and 3 tables.
Existing users keep working: the new columns are empty, and the app asks them for their birth month and year once.

## 5. Check
```
node --test tests/account.test.mjs
```
Then start the server, rebuild the app, and open Menu → your account → **Security & data**.

## What it does
* **13+**: birth month and year are asked (never the day). Under 13: nothing is saved and the app closes. Existing users are asked once.
* **Wrong passwords**: 5 wrong tries lock that email from that address for 15 minutes; the owner sees an alert.
* **Devices**: every sign-in registers the device; a new device raises an alert; any device can be signed out (works within a minute, voice included).
* **Security log**: sign-ups, sign-ins, new devices, wrong-password bursts, exports.
* **Download my data / Delete my account** (typed word + password for password accounts). Delete also removes a cloned voice at ElevenLabs.
* Only a keyed hash of the network address is stored, never the raw address.

## Not included yet (needs a paid store account)
App-integrity checks (rooted or modified phone, tampered APK) use Google's Play Integrity API and Apple's App Attest.
Both need the developer accounts, so they come with the store step.

## Note on the schema
Your schema file has `url = env("DATABASE_URL")` only. If you want migrations to use the direct Neon connection,
add `directUrl = env("DIRECT_URL")` under it in `datasource db`.
