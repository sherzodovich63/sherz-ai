// routes/auth.js
// ─────────────────────────────────────────────────────────────────
// SHERZ AI — Authentication routes
//
// POST /api/auth/register  → create account, return JWT
// POST /api/auth/login     → verify credentials, return JWT
// GET  /api/auth/me        → return current user (requires JWT)
//
// All routes use the existing Prisma `User` model.
// Passwords are hashed with bcryptjs (cost factor 12).
// JWTs are signed with JWT_SECRET from .env (min 32 chars).
// Input is validated with Zod before any DB call.
// ─────────────────────────────────────────────────────────────────
import { Router }  from 'express';
import bcrypt      from 'bcryptjs';
import { z }       from 'zod';
import { OAuth2Client } from 'google-auth-library';
import { signJwt, authRequired, optionalAuth, verifyJwtWithGrace } from '../middleware/auth.js';
import { googleLogin } from '../lib/googleLogin.js';
import { NATIVE_STATE, isNativeState, nativeRedirectUrl, nativeHandoffHtml } from '../lib/nativeAuth.js'; // desktop / mobile apps
import { resolveRedirect, resolveClientId, maskId, buildAuthUrl, frontendBase } from '../lib/googleOAuthConfig.js'; // ✅ one source of truth for the redirect_uri
import { isGuestId } from '../lib/guestMerge.js';
import { MIN_AGE, parseBirth, isOldEnough, clientIp, isLoginLocked, recordLoginFail, clearLoginFails, recordEvent, recentFailures, isSessionRevoked } from '../lib/security.js';   // account security: 13+, wrong-password lock, security log

const googleClient = new OAuth2Client();
async function verifyGoogleIdToken(credential) {
  const ticket = await googleClient.verifyIdToken({
    idToken: credential,
    audience: process.env.GOOGLE_CLIENT_ID,
  });
  return ticket.getPayload();
}

// ── Zod schemas ────────────────────────────────────────────────
const RegisterSchema = z.object({
  name:     z.string().min(1, 'Ism kiritish shart').max(80).trim(),
  email:    z.string().email('Noto\'g\'ri email format').toLowerCase().trim(),
  password: z
    .string()
    .min(8, 'Parol kamida 8 ta belgi bo\'lishi kerak')
    .max(128, 'Parol juda uzun'),
  // 13+ : only the birth month and year are asked (never the exact day)
  birthYear:  z.coerce.number().int('Tug\'ilgan yilni kiriting'),
  birthMonth: z.coerce.number().int('Tug\'ilgan oyni kiriting').min(1).max(12),
});

const LoginSchema = z.object({
  email:    z.string().email().toLowerCase().trim(),
  password: z.string().min(1, 'Parol kiritish shart'),
});

// ── Helper: strip sensitive fields before sending user to client ─
function safeUser(user) {
  const { passwordHash: _pw, ...rest } = user;
  return rest;
}

// ── Helper: build the JWT payload ──────────────────────────────
function buildJwtPayload(user, session = {}) {
  return {
    id:    user.id,
    email: user.email,
    name:  user.name,
    ...(session.did ? { did: session.did } : {}),   // device + sign-in ids (set by POST /api/account/session) — they make "sign out this device" possible
    ...(session.sid ? { sid: session.sid } : {}),
  };
}

// ── Router ─────────────────────────────────────────────────────
export function authRouter(prisma) {
  const router = Router();

  // ──────────────────────────────────────────────────────────────
  // POST /api/auth/register
  // Body: { name, email, password }
  // ──────────────────────────────────────────────────────────────
  router.post('/register', async (req, res) => {
    // 1. Validate input
    const parsed = RegisterSchema.safeParse(req.body);
    if (!parsed.success) {
      const errors = parsed.error.errors.map(e => e.message);
      return res.status(400).json({ ok: false, errors });
    }

    const { name, email, password, birthYear, birthMonth } = parsed.data;

    // 13+ — checked before anything is stored
    if (!parseBirth(birthYear, birthMonth)) {
      return res.status(400).json({ ok: false, errors: ['Tug\'ilgan oy va yilni to\'g\'ri kiriting'] });
    }
    if (!isOldEnough(birthYear, birthMonth)) {
      return res.status(403).json({ ok: false, code: 'underage', error: `SHERZ ${MIN_AGE} yosh va undan katta foydalanuvchilar uchun` });
    }

    try {
      // 2. Check if email is already taken
      const existing = await prisma.user.findUnique({ where: { email } });
      if (existing) {
        return res.status(409).json({
          ok: false,
          error: 'Bu email allaqachon ro\'yxatdan o\'tgan',
        });
      }

      // 3. Hash the password (cost 12 ≈ 250ms — safe against brute force)
      const passwordHash = await bcrypt.hash(password, 12);

      // 4. Create user in DB
      const user = await prisma.user.create({
        data: { name, email, passwordHash, birthYear, birthMonth, ageConfirmedAt: new Date() },
      });
      recordEvent(prisma, user.id, 'signup', { req });

      // 5. Sign JWT
      const token = signJwt(buildJwtPayload(user));

      // 6. Respond
      return res.status(201).json({
        ok:    true,
        token,
        user:  safeUser(user),
      });

    } catch (err) {
      console.error('[auth/register] error:', err);
      return res.status(500).json({ ok: false, error: 'Ro\'yxatdan o\'tishda xatolik' });
    }
  });

  // ──────────────────────────────────────────────────────────────
  // POST /api/auth/login
  // Body: { email, password }
  // ──────────────────────────────────────────────────────────────
  router.post('/login', async (req, res) => {
    // 1. Validate input
    const parsed = LoginSchema.safeParse(req.body);
    if (!parsed.success) {
      const errors = parsed.error.errors.map(e => e.message);
      return res.status(400).json({ ok: false, errors });
    }

    const { email, password } = parsed.data;
    const ip = clientIp(req);

    // Too many wrong passwords from this address for this email → wait a few minutes
    if (isLoginLocked(email, ip)) {
      return res.status(429).json({ ok: false, code: 'locked', error: 'Juda ko\'p urinish. 15 daqiqadan keyin qayta urinib ko\'ring' });
    }

    try {
      // 2. Find user — always return same error for email OR password wrong
      //    (prevents email enumeration attacks)
      const user = await prisma.user.findUnique({ where: { email } });

      const INVALID = { ok: false, error: 'Email yoki parol noto\'g\'ri' };

      if (!user || !user.passwordHash) {
        // Run a dummy bcrypt compare to prevent timing attacks
        await bcrypt.compare(password, '$2b$12$invalidhashpaddingtopreventimingtim');
        recordLoginFail(email, ip);
        return res.status(401).json(INVALID);
      }

      // 3. Compare password
      const valid = await bcrypt.compare(password, user.passwordHash);
      if (!valid) {
        const n = recordLoginFail(email, ip);
        recordEvent(prisma, user.id, 'login_failed', { req });
        if (n === 5) recordEvent(prisma, user.id, 'login_locked', { req, alert: true });   // the owner is told: someone is guessing the password
        return res.status(401).json(INVALID);
      }

      // Signed in. If wrong passwords were tried on this account just before, the owner is told.
      clearLoginFails(email, ip);
      const failed = await recentFailures(prisma, user.id);
      if (failed >= 3) recordEvent(prisma, user.id, 'login_after_failures', { req, alert: true, meta: { failed } });
      recordEvent(prisma, user.id, 'login', { req });

      // 4. Sign JWT
      const token = signJwt(buildJwtPayload(user));

      // 5. Respond
      return res.json({
        ok:    true,
        token,
        user:  safeUser(user),
      });

    } catch (err) {
      console.error('[auth/login] error:', err);
      return res.status(500).json({ ok: false, error: 'Kirishda xatolik' });
    }
  });

  // ──────────────────────────────────────────────────────────────
  // GET /api/auth/me
  // Header: Authorization: Bearer <token>
  // Returns the current authenticated user's profile
  // ──────────────────────────────────────────────────────────────
  router.get('/me', authRequired, async (req, res) => {
    try {
      const user = await prisma.user.findUnique({
        where: { id: req.user.id },
        include: {
          profile: true,   // UserProfile (name prefs, tone, energy)
          _count: {
            select: {
              messages: true,
              facts:    true,
            },
          },
        },
      });

      if (!user) {
        return res.status(404).json({ ok: false, error: 'Foydalanuvchi topilmadi' });
      }

      return res.json({
        ok:   true,
        user: {
          ...safeUser(user),
          stats: {
            messageCount: user._count.messages,
            factCount:    user._count.facts,
          },
        },
      });

    } catch (err) {
      console.error('[auth/me] error:', err);
      return res.status(500).json({ ok: false, error: 'Profil yuklanmadi' });
    }
  });

  // ──────────────────────────────────────────────────────────────
  // POST /api/auth/refresh
  // Header: Authorization: Bearer <account token — may be expired by up to 30 days>
  // Silent session renewal on app start: returns a fresh 30-day token for a real account, so
  // a returning user stays signed in instead of falling back to a Guest. Guest tokens and
  // unknown users are refused.
  // ──────────────────────────────────────────────────────────────
  router.post('/refresh', async (req, res) => {
    try {
      const h = req.headers['authorization'] || '';
      if (!h.startsWith('Bearer ')) return res.status(401).json({ ok: false, error: 'Token kerak' });
      const decoded = verifyJwtWithGrace(h.slice(7));
      if (!decoded || !decoded.id || String(decoded.id).startsWith('guest_')) {
        return res.status(403).json({ ok: false, error: 'Token yaroqsiz' });
      }
      if (decoded.sid && isSessionRevoked(decoded.sid)) {          // this device was signed out remotely — no silent renewal
        return res.status(401).json({ ok: false, error: 'Bu qurilmadan chiqilgan', code: 'session_revoked' });
      }
      const user = await prisma.user.findUnique({ where: { id: decoded.id } });
      if (!user) return res.status(404).json({ ok: false, error: 'Foydalanuvchi topilmadi' });
      const token = signJwt(buildJwtPayload(user, { did: decoded.did, sid: decoded.sid }), '30d');
      return res.json({ ok: true, token, user: safeUser(user) });
    } catch (err) {
      if (String(err?.message || '').startsWith('JWT_SECRET')) {
        return res.status(500).json({ ok: false, error: 'Server auth is not configured' });
      }
      console.error('[auth/refresh] error:', err);
      return res.status(500).json({ ok: false, error: 'Sessiyani yangilab bo‘lmadi' });
    }
  });

  // ──────────────────────────────────────────────────────────────
  // POST /api/auth/google   (ID-token flow — used by "Sign in with Google")
  // Body: { credential }   Header (optional): Authorization: Bearer <guest JWT>
  // The page never navigates away, so the in-memory guest session survives and
  // its chat + facts are merged into the Google account in the same request.
  // ──────────────────────────────────────────────────────────────
  router.post('/google', optionalAuth, async (req, res) => {
    if (!process.env.GOOGLE_CLIENT_ID) {
      return res.status(503).json({ ok: false, error: 'Google sign-in not configured' });
    }
    try {
      // guestId comes ONLY from the verified guest JWT, never from the body
      const guestId = isGuestId(req.user?.id) ? req.user.id : null;
      const { status, body } = await googleLogin({
        prisma,
        verifyIdToken: verifyGoogleIdToken,
        signJwt,
        credential: req.body?.credential,
        guestId,
      });
      const gid = body?.user?.id || body?.id;
      if (status === 200 && gid) recordEvent(prisma, gid, 'google_login', { req });
      return res.status(status).json(body);
    } catch (err) {
      console.error('[auth/google] error:', err?.message || err);
      return res.status(500).json({ ok: false, error: 'Google sign-in failed' });
    }
  });

  // ──────────────────────────────────────────────────────────────
  // GET /api/auth/google  (legacy redirect flow — remove once the frontend uses
  // POST /google; a full-page redirect destroys the in-memory guest session)
  // Redirects the browser to Google's OAuth consent screen.
  // Frontend: window.location.href = '/api/auth/google'
  // ──────────────────────────────────────────────────────────────
  router.get('/google', (req, res) => {
    const clientId = resolveClientId();
    const { redirectUri, source, warnings } = resolveRedirect({ req });
    if (!clientId || !redirectUri) {
      console.error('[auth/google] not configured:', { hasClientId: !!clientId, warnings });
      return res.status(503).json({ ok: false, error: 'Google OAuth not configured', problems: warnings });
    }
    warnings.forEach((w) => console.warn('[auth/google] ⚠️', w));
    // Logged so the exact value Google receives is visible in Render's logs (client_id is public; no secret here)
    console.log(`[auth/google] redirecting to Google · redirect_uri=${redirectUri} (from ${source}) · client_id=${maskId(clientId)}`);
    res.redirect(buildAuthUrl({ clientId, redirectUri, state: req.query?.native ? NATIVE_STATE : '' }));   // ?native=1 → started from the desktop / mobile app
  });

  // GET /api/auth/google/debug — shows what we WOULD send to Google (no secrets). Open it in the browser to compare
  // `redirectUri` with the Authorized redirect URIs in Google Cloud Console — they must match character for character.
  router.get('/google/debug', (req, res) => {
    const clientId = resolveClientId();
    const r = resolveRedirect({ req });
    res.set('Cache-Control', 'no-store').json({
      ok: !!(clientId && r.redirectUri),
      redirectUri: r.redirectUri, source: r.source,
      rawEnvGOOGLE_REDIRECT: process.env.GOOGLE_REDIRECT == null ? null : JSON.stringify(process.env.GOOGLE_REDIRECT),
      clientIdMasked: maskId(clientId), clientIdLooksRight: /^\d+-[a-z0-9]+\.apps\.googleusercontent\.com$/.test(clientId || ''),
      hasClientSecret: !!process.env.GOOGLE_CLIENT_SECRET, frontendBase: frontendBase() || '(same origin)',
      warnings: r.warnings,
      mustBeInGoogleConsole: r.redirectUri,
    });
  });

  // ──────────────────────────────────────────────────────────────
  // GET /api/auth/google/callback   ← matches GOOGLE_REDIRECT in .env
  // Google redirects here after user approves. We:
  //   1. Exchange the auth code for tokens
  //   2. Fetch the user's Google profile (email, name, picture)
  //   3. Find the matching user (googleId first, email fallback) and
  //      create/update/link accordingly
  //   4. Sign a SHERZ JWT and redirect to the frontend with it as a query param
  // ──────────────────────────────────────────────────────────────
  router.get('/google/callback', async (req, res) => {
    const { code, error } = req.query;
    const fromApp = isNativeState(req.query?.state);         // the login was started inside the desktop / mobile app → hand the result back through sherz://
    if (fromApp) res.set('Cache-Control', 'no-store');        // the page carries the sign-in token → never cached
    const back = frontendBase();                          // e.g. https://sherz-ai.vercel.app — the token must land on the FRONTEND origin

    if (error || !code) {
      console.error('[google/callback] error from Google:', error);
      if (fromApp) return res.type('html').send(nativeHandoffHtml(nativeRedirectUrl({ error: error || 'no_code' })));
      return res.redirect(back + '/?auth_error=' + encodeURIComponent(error || 'no_code'));
    }

    const clientId     = resolveClientId();
    const clientSecret = String(process.env.GOOGLE_CLIENT_SECRET || '').trim();
    const redirectUri  = resolveRedirect({ req }).redirectUri;   // must equal the one sent in step 1

    try {
      // ── Step 1: Exchange code → access_token + id_token ──────
      const tokenRes = await fetch('https://oauth2.googleapis.com/token', {
        method:  'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          code,
          client_id:     clientId,
          client_secret: clientSecret,
          redirect_uri:  redirectUri,
          grant_type:    'authorization_code',
        }),
      });
      const tokenData = await tokenRes.json();
      if (tokenData.error) throw new Error(tokenData.error_description || tokenData.error);

      // ── Step 2: Fetch Google user profile ────────────────────
      const profileRes = await fetch('https://www.googleapis.com/oauth2/v3/userinfo', {
        headers: { Authorization: `Bearer ${tokenData.access_token}` },
      });
      const profile = await profileRes.json();
      if (!profile.email) throw new Error('Google did not return an email address');

      // ── Step 3: Find existing user — googleId first, email as fallback ──
      // ✅ FIX: upsert() can only key on ONE unique field, so "try googleId,
      // fall back to email" has to be an explicit two-step lookup instead.
      // googleId is checked first because it's the stable identifier — this
      // is what makes a returning user match correctly even if their Google
      // account's email has changed since last login. The email lookup only
      // exists to LINK an existing email/password account the first time
      // that same person logs in via Google.
      let isNewUser = false;
      let user = await prisma.user.findUnique({ where: { googleId: profile.sub } });

      if (!user) {
        user = await prisma.user.findUnique({ where: { email: profile.email } });
      }

      if (user) {
        // Existing user (found via either lookup) — refresh their googleId
        // (backfills it the first time an email/password user links Google;
        // no-op if already set) and sync their current name/email from Google.
        user = await prisma.user.update({
          where: { id: user.id },
          data: {
            googleId: profile.sub,
            name:     profile.name || user.name || profile.email.split('@')[0],
            email:    profile.email || user.email,
          },
        });
      } else {
        // Genuinely new user
        isNewUser = true;
        user = await prisma.user.create({
          data: {
            email:    profile.email,
            name:     profile.name || profile.email.split('@')[0],
            googleId: profile.sub,
            // passwordHash left null — Google users don't have a password
          },
        });
      }

      // ── Step 4: Sign SHERZ JWT ────────────────────────────────
      const token = signJwt({ id: user.id, email: user.email, name: user.name });
      recordEvent(prisma, user.id, isNewUser ? 'signup' : 'google_login', { req });

      // ── Step 5: Redirect to frontend with token ───────────────
      // The frontend catches ?token= on load and stores it in localStorage
      if (fromApp) return res.type('html').send(nativeHandoffHtml(nativeRedirectUrl({ token, name: user.name || '' })));
      res.redirect(`${back}/?token=${encodeURIComponent(token)}&name=${encodeURIComponent(user.name || '')}`);

    } catch (err) {
      console.error('[google/callback] error:', err.message);
      if (fromApp) return res.type('html').send(nativeHandoffHtml(nativeRedirectUrl({ error: err.message })));
      res.redirect(back + '/?auth_error=' + encodeURIComponent(err.message));
    }
  });


  return router;
}