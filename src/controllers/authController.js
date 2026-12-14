import { historicalReadOnly, historicalWritesReady } from '../ai/historicalReadiness.js';
import crypto from 'crypto';
import { issueStepUpGrant } from '../utils/stepUp.js';
import RefreshToken from '../models/RefreshToken.js';
import StepUpFail from '../models/StepUpFail.js';
import User from '../models/User.js';
import jwt from 'jsonwebtoken';
import logger from '../utils/logger.js';

export const hashToken = (token) => crypto.createHash('sha256').update(String(token)).digest('hex');

const REFRESH_TOKEN_TTL_MS = parseInt(process.env.REFRESH_TOKEN_TTL_MS || String(30 * 24 * 60 * 60 * 1000), 10);
// Active sessions per user. Rotation keeps one active token per device, so this
// is really a device cap: too low, and a sign-in on a sixth device evicts the
// oldest device's token - and presenting that evicted token used to nuke every
// session (the recurring "the app logged me out" report). 50 gives headroom.
const REFRESH_TOKEN_LIMIT = parseInt(process.env.REFRESH_TOKEN_LIMIT || '50', 10);
// Grace window that separates a legitimate concurrent-refresh race from a
// replayed stolen token; see the refresh handler below.
const REUSE_GRACE_MS = parseInt(process.env.REFRESH_REUSE_GRACE_MS || '30000', 10);

// A refresh token is only replaced once it is this old. Replacing it on every 10-minute renewal made every renewal a chance for a
// client that was closed or killed before saving the new token to come back with a stale one, several rotations behind.
const rotateAfterMs = () => { const n = Number.parseInt(process.env.REFRESH_ROTATE_AFTER_MS ?? '', 10); return Number.isFinite(n) && n >= 0 ? n : 24 * 60 * 60 * 1000; };
// Lost-response recovery is bounded: at most this many replacements ahead of the presented token, and only within this long after it was
// replaced. Beyond that the presenter must sign in again and only that token chain is revoked (never the user's other devices).
const CHAIN_MAX_STEPS = 2;
const CHAIN_RECOVERY_WINDOW_MS = parseInt(process.env.REFRESH_CHAIN_WINDOW_MS || String(48 * 60 * 60 * 1000), 10);
const isShell = (req) => ['android', 'desktop'].includes(req.body?.shell);

const createRefreshToken = async (userId, opts = {}) => {
  const token = crypto.randomBytes(48).toString('hex');
  const jti = crypto.randomBytes(12).toString('hex');
  const expiresAt = new Date(Date.now() + REFRESH_TOKEN_TTL_MS);
  const doc = await RefreshToken.create({
    jti,
    tokenHash: hashToken(token),
    user: userId,
    ip: opts.ip,
    userAgent: opts.userAgent,
    expiresAt,
  });
  // The raw token is returned to the caller exactly once (cookie/replacement
  // chain) and is never persisted - only its hash is stored.
  doc.token = token;

  // enforce limit of active tokens per user
  const activeTokens = await RefreshToken.find({ user: userId, revoked: false }).sort({ createdAt: -1 });
  if (activeTokens.length > REFRESH_TOKEN_LIMIT) {
    const tokensToRevoke = activeTokens.slice(REFRESH_TOKEN_LIMIT);
    const ids = tokensToRevoke.map((t) => t._id);
    await RefreshToken.updateMany({ _id: { $in: ids } }, { revoked: true, revokedReason: 'eviction' });
  }

  return doc;
};

// The access JWT carries the user's auth version (av). A password reset
// increments the version atomically with the password write, and protect
// rejects any token whose av is stale - so a reset kills live access tokens
// immediately, with no reliance on clock comparison.
const generateAccessToken = (user) => {
  return jwt.sign({ id: user._id, av: user.authVersion || 0 }, process.env.JWT_SECRET, { expiresIn: process.env.JWT_EXPIRES_IN || '1h' });
};

export const refreshToken = async (req, res) => {
  // The Android shell's own copy (sent in the body) is authoritative: its
  // cookie jar is the unreliable half and can hold a stale, long-rotated
  // cookie. Treating that cookie as the presented token misreads the shell's
  // fresh session as a replay and nukes every session of the account, so on
  // shell requests the body token wins. Browser clients only have the cookie.
  const shellBody = isShell(req) && req.body.refreshToken ? String(req.body.refreshToken) : '';
  const candidates = [shellBody, req.cookies?.refreshToken, req.body?.refreshToken].filter((x) => typeof x === 'string' && x);
  if (!candidates.length) {
    logger.info('refresh rejected: no token presented (cookie jar empty and no body token)');
    return res.status(401).json({ message: 'פג תוקף החיבור. התחברו שוב.' });
  }
  // Hash lookup first; the plaintext fallback keeps sessions issued before the hashing change valid until they age out.
  // A LIVE presented token always wins over a revoked one: a stale shell copy or
  // stale cookie must never reach the revoked-token paths below (they can end
  // every session of the account) while the same request carries a live session.
  // Only when nothing live was presented do we take the first known revoked
  // candidate, to tell a race / missed rotation / replay apart.
  let incoming = candidates[0]; let tokenDoc = null; let deadDoc = null; let deadIncoming = '';
  for (const c of candidates) {
    const d = await RefreshToken.findOne({ tokenHash: hashToken(c) }) || await RefreshToken.findOne({ token: c });
    if (!d || d.expiresAt < new Date()) continue;
    if (!d.revoked) { incoming = c; tokenDoc = d; break; }
    if (!deadDoc) { deadDoc = d; deadIncoming = c; }
  }
  if (!tokenDoc && deadDoc) { tokenDoc = deadDoc; incoming = deadIncoming; }
  if (!tokenDoc) {
    logger.info('refresh rejected: token unknown to the server or expired');
    return res.status(401).json({ message: 'פג תוקף החיבור. התחברו שוב.' });
  }
  // A revoked token presented again is either a race (two near-simultaneous
  // refreshes from clients sharing one cookie jar) or a replay of a stolen
  // token. Within REUSE_GRACE_MS of the revocation we assume a race and only
  // reject; past it we assume theft and revoke every active session of the
  // user, forcing a fresh sign-in on all devices. Expired-only tokens are
  // never treated as replay (handled above).
  if (tokenDoc.revoked) {
    // A revoked token that WAS rotated (has a replacement) whose replacement
    // is still live is almost always a legitimate client that missed the
    // rotation response: an app killed mid-refresh, a lost Set-Cookie, or two
    // contexts racing one cookie jar. Nuking every session there punishes the
    // account owner for his own devices (production showed hundreds of dead
    // sessions from exactly this). Rotate forward instead: retire the live
    // replacement and hand the presenter a fresh token. Tokens revoked WITHOUT
    // a replacement and without a server-side reason (logout, manual
    // revocation) keep the strict theft response below.
    if (tokenDoc.replacedByToken) {
      // Follow the replacement chain to the live head: a client that missed several rotations still holds a legitimate token.
      let head = null; let nextHash = tokenDoc.replacedByToken; let steps = 0;
      const withinWindow = Date.now() - new Date(tokenDoc.updatedAt || 0).getTime() <= CHAIN_RECOVERY_WINDOW_MS;
      while (withinWindow && nextHash && steps < CHAIN_MAX_STEPS) {
        const n = await RefreshToken.findOne({ tokenHash: nextHash }); steps += 1;
        if (!n || n.expiresAt <= new Date()) break;
        if (!n.revoked) { head = n; break; }
        nextHash = n.replacedByToken;
      }
      const user = head ? await User.findById(tokenDoc.user) : null;
      if (head && user) {
        logger.info(`refresh: forward-rotation for user ${tokenDoc.user} after ${steps} step(s) (missed rotation response or context race)`);
        head.revoked = true;
        const newRefresh = await createRefreshToken(user._id, { ip: req.ip, userAgent: req.get('User-Agent') });
        head.replacedByToken = newRefresh.tokenHash;
        await head.save();
        res.cookie('refreshToken', newRefresh.token, {
          httpOnly: true,
          secure: process.env.NODE_ENV === 'production',
          sameSite: 'lax',
          maxAge: REFRESH_TOKEN_TTL_MS,
        });
        const out = { token: generateAccessToken(user) };
        if (isShell(req)) out.refreshToken = newRefresh.token;
        return res.json(out);
      }
      // Out of bounds (too many replacements, too old, or the chain is broken): refuse, and retire only this token's own chain.
      // The retired head is marked 'nuke' too: the device still holding it is a
      // legitimate one that missed the retirement, and its next refresh must get
      // a plain 401, not trigger an account-wide revocation.
      let live = 0; let h = tokenDoc.replacedByToken;
      for (let i = 0; h && i < 50; i += 1) {
        const n = await RefreshToken.findOne({ tokenHash: h });
        if (!n) break;
        if (!n.revoked) { n.revoked = true; n.revokedReason = 'nuke'; await n.save(); live += 1; break; }
        h = n.replacedByToken;
      }
      logger.warn(`refresh: stale token outside the recovery bounds for user ${tokenDoc.user} (steps=${steps}, withinWindow=${withinWindow}); chain revoked (${live} live), other sessions untouched`);
      return res.status(401).json({ message: 'פג תוקף החיבור. התחברו שוב.' });
    }
    if (tokenDoc.revokedReason === 'eviction' || tokenDoc.revokedReason === 'nuke') {
      // Retired by the session cap on an old device, or already killed by an
      // earlier replay response: just refuse; the other sessions stay
      // untouched. A nuke victim presented again must NOT nuke again - every
      // device logged out by the first nuke still holds its dead copy, and
      // treating those copies as fresh replays loops the account through a
      // logout on every app open (production, Dec 10).
      logger.info(`refresh: ${tokenDoc.revokedReason} token presented for user ${tokenDoc.user}, refusing without revoking other sessions`);
      return res.status(401).json({ message: 'פג תוקף החיבור. התחברו שוב.' });
    }
    const revokedForMs = Date.now() - new Date(tokenDoc.updatedAt).getTime();
    if (revokedForMs > REUSE_GRACE_MS) {
      logger.warn(`refresh replay past grace for user ${tokenDoc.user}: revoking all sessions`);
      // Victims are marked 'nuke' so a device re-presenting its dead copy later
      // gets a plain 401 instead of triggering another account-wide revocation.
      await RefreshToken.updateMany({ user: tokenDoc.user, revoked: false }, { revoked: true, revokedReason: 'nuke' });
    } else {
      logger.info(`refresh of just-rotated token within grace window for user ${tokenDoc.user}`);
    }
    return res.status(401).json({ message: 'פג תוקף החיבור. התחברו שוב.' });
  }

  const user = await User.findById(tokenDoc.user);
  if (!user) {
    logger.warn('refresh rejected: the token owner no longer exists');
    return res.status(401).json({ message: 'המשתמש אינו קיים עוד. התחברו מחדש.' });
  }

  // Young token: keep it. The caller gets a fresh access token and the same refresh token stays valid.
  if (Date.now() - new Date(tokenDoc.createdAt || 0).getTime() < rotateAfterMs()) {
    const out = { token: generateAccessToken(user) };
    if (isShell(req)) out.refreshToken = incoming;
    return res.json(out);
  }
  // rotate: revoke current, issue a new refresh token
  // revoke current and record replacement
  tokenDoc.revoked = true;
  const newRefresh = await createRefreshToken(user._id, { ip: req.ip, userAgent: req.get('User-Agent') });
  tokenDoc.replacedByToken = newRefresh.tokenHash;
  await tokenDoc.save();

  // set rotated cookie
  res.cookie('refreshToken', newRefresh.token, {
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
    sameSite: 'lax',
    maxAge: REFRESH_TOKEN_TTL_MS,
  });

  const accessToken = generateAccessToken(user);
  // The Android shell (TWA) identifies itself with a `shell: 'android'` body
  // flag and also receives the rotated refresh token in the JSON (over HTTPS):
  // it keeps its own copy so a wiped cookie jar does not force a re-login.
  // Browser clients never get the token in a body - theirs stays httpOnly-only.
  const out = { token: accessToken };
  if (isShell(req)) out.refreshToken = newRefresh.token;
  return res.json(out);
};

// Step-up for sensitive actions (AI-triggered deletes, role changes, ...):
// the client re-checks the password here and receives a short-lived,
// single-use, action-scoped token; the action endpoint verifies it via
// requireStepUp. Passwords never ride along with the action itself.
// Wrong-password attempts are bounded twice: the route's loginLimiter per IP,
// and this per-user counter so rotating IPs cannot keep guessing against one
// account. STEPUP_WINDOW is implicit in the StepUpFail TTL (~15 minutes); a
// successful step-up clears the count.
const STEPUP_MAX_FAILURES = parseInt(process.env.STEPUP_MAX_FAILURES || '5', 10);
export const stepUp = async (req, res) => {
  const { password, action, scope } = req.body;
  if (action === 'ai:history') {
    if (req.user.role !== 'Admin' || !req.user.aiEnabled) return res.status(403).json({ message: 'אין הרשאה לפעולה זו.' });
    if (!(await historicalWritesReady())) return historicalReadOnly(res);
  }
  const failures = await StepUpFail.countDocuments({ userId: req.user._id });
  if (failures >= STEPUP_MAX_FAILURES) {
    return res.status(429).json({ message: 'יותר מדי ניסיונות. המתינו כמה דקות ונסו שוב.' });
  }
  // req.user is password-stripped by protect; fetch the full record to check.
  const user = await User.findById(req.user._id);
  if (!(await user.comparePassword(String(password || '')))) {
    await StepUpFail.create({ userId: req.user._id });
    return res.status(401).json({ message: 'סיסמה שגויה.' });
  }
  await StepUpFail.deleteMany({ userId: req.user._id });
  const { token, expiresIn } = await issueStepUpGrant(user, String(action), scope);
  res.json({ stepUpToken: token, expiresIn });
};

export const logout = async (req, res) => {
  // Same precedence as the refresh handler: the Android shell's body copy
  // names the real session; its cookie jar can hold a stale token, and
  // revoking that one would leave the actual session alive after "logout".
  const shellBody = isShell(req) && req.body.refreshToken ? String(req.body.refreshToken) : '';
  const incoming = shellBody || req.cookies?.refreshToken || req.body.refreshToken;
  if (!incoming) {
    return res.status(204).send();
  }
  const doc = await RefreshToken.findOne({ tokenHash: hashToken(incoming) })
    || await RefreshToken.findOne({ token: incoming });
  if (doc) {
    doc.revoked = true;
    if (req.user) {
      doc.revokedBy = req.user._id;
    }
    await doc.save();
  }
  res.clearCookie('refreshToken', { httpOnly: true, secure: process.env.NODE_ENV === 'production' });
  logger.info('User logged out and refresh token revoked');
  return res.status(204).send();
};

export const issueTokensForUser = async (res, user, opts = {}) => {
  const accessToken = generateAccessToken(user);
  const refreshDoc = await createRefreshToken(user._id);
  // set httpOnly cookie with secure attributes
  res.cookie('refreshToken', refreshDoc.token, {
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
    sameSite: 'lax',
    path: '/',
    maxAge: REFRESH_TOKEN_TTL_MS,
  });
  const out = { token: accessToken };
  if (opts.exposeRefreshToken) out.refreshToken = refreshDoc.token;
  return out;
};

export const getSessionsForUser = async (req, res) => {
  const userId = req.user._id;
  const tokens = await RefreshToken.find({ user: userId }).sort({ createdAt: -1 });
  const out = tokens.map((t) => ({ id: t._id, jti: t.jti, createdAt: t.createdAt, expiresAt: t.expiresAt, revoked: t.revoked, ip: t.ip, userAgent: t.userAgent, replacedByToken: t.replacedByToken }));
  res.json(out);
};

export const revokeSession = async (req, res) => {
  const userId = req.user._id;
  const tokenId = req.params.id;
  const doc = await RefreshToken.findById(tokenId);
  if (!doc) return res.status(404).json({ message: 'ההתחברות המבוקשת לא נמצאה.' });
  if (String(doc.user) !== String(userId)) return res.status(403).json({ message: 'אין לכם הרשאה לבצע את הפעולה הזו.' });
  doc.revoked = true;
  doc.revokedBy = userId;
  await doc.save();
  res.status(204).send();
};

export const cleanupExpiredRefreshTokens = async () => {
  try {
    const result = await RefreshToken.deleteMany({ expiresAt: { $lt: new Date() } });
    logger.info(`Cleaned up ${result.deletedCount || 0} expired refresh tokens`);
  } catch (err) {
    logger.error(`Error cleaning refresh tokens: ${err.message}`);
  }
};
