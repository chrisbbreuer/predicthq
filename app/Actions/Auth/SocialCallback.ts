import { Database } from '../../Support/db'
import { Action } from '@stacksjs/actions'
import { attributeReferral, Auth, authCookie } from '@stacksjs/auth'
import { config } from '@stacksjs/config'
import { log } from '@stacksjs/logging'
import { response } from '@stacksjs/router'
import { socialHandoffRedirect } from '@stacksjs/socials'
import { oauthContextCookie, readSignupContext } from '../../Support/signup-context'
import { nameContainsLink } from '../../Support/signup-guard'
import { socialProvider } from '../../Support/auth'

/**
 * GET or POST /auth/{provider}/callback - finish an OAuth sign-in.
 *
 * Both methods, because Apple mandates `response_mode=form_post` whenever
 * scopes are requested, so its callback arrives as a cross-site POST while
 * everyone else redirects with a GET. `request.get()` reads query string
 * and form body alike, so the body of this action does not care which one
 * it was handed.
 *
 * Matching is by email, deliberately. Someone who signed up with a
 * password and later clicks "Continue with Google" is the same person, and
 * creating a second account for them is how you end up with two histories
 * and no way to merge them.
 *
 * The provider is the one attesting to the email, so it is trusted here.
 * That trust is the reason `socialProvider` refuses to build an
 * unconfigured provider: an attacker-supplied provider name must never
 * reach this.
 */

/**
 * Apple's one and only chance to tell us a name.
 *
 * It is never in the id_token, so `SocialUser.name` from that driver is
 * always empty. It arrives once, on the first authorisation only, as a
 * JSON `user` field in the form_post body. Miss it and the name is gone
 * for good, which is why it is read here rather than left to the driver.
 */
function nameFromCallbackBody(request: any): string {
  const raw = request.get('user')
  if (!raw)
    return ''

  try {
    const parsed = typeof raw === 'string' ? JSON.parse(raw) : raw
    const first = String(parsed?.name?.firstName ?? '').trim()
    const last = String(parsed?.name?.lastName ?? '').trim()
    return [first, last].filter(Boolean).join(' ')
  }
  catch {
    // A malformed body is not worth failing a sign-in over. The email
    // local-part fallback below is a perfectly good display name.
    return ''
  }
}

export default new Action({
  name: 'SocialCallback',
  description: 'Exchange an OAuth code for a session.',

  async handle(request: any) {
    const name = String(request.getParam('provider') ?? '').toLowerCase()
    const provider = socialProvider(name)

    if (!provider)
      return response.json({ message: 'Unknown sign-in provider.' }, 404)

    const state = String(request.get('state') ?? '')
    const expectedState = String(request.cookie?.(`oauth-state-${name}`) ?? request.cookies?.get?.(`oauth-state-${name}`) ?? '')
    if (!state || !expectedState || state !== expectedState)
      return oauthFailure(name, 'state')

    const context = readSignupContext(request.cookie?.(`oauth-context-${name}`) ?? request.cookies?.get?.(`oauth-context-${name}`), state)
    const code = String(request.get('code') ?? '')
    if (!code) {
      // The user declined at the provider, or the request was tampered
      // with. Either way there is nothing to exchange.
      return oauthFailure(name, 'cancelled')
    }

    let profile: any
    try {
      if (name === 'google')
        profile = await exchangeGoogleCode(code)
      else {
        const token = await provider.getAccessToken(code)
        profile = await provider.getUserByToken(token)
      }
    }
    catch (error) {
      log.warn(`[auth] ${name} profile exchange failed: ${error instanceof Error ? error.message : String(error)}`)
      return oauthFailure(name, 'provider')
    }

    const email = String(profile?.email ?? '').trim().toLowerCase()
    if (!email) {
      // Apple lets the user hide their address behind a relay, and only
      // releases it on the FIRST authorisation. Without one there is no safe
      // key to match on, so we say so rather than inventing one.
      return oauthFailure(name, 'noemail')
    }

    // A link in the name is how signup spam reaches other people through an
    // app's own pages and mail. Apple's name arrives unsigned in the callback
    // body, so it is not the provider's word either: fall back to the address.
    const offeredName = String(profile?.name || profile?.nickname || nameFromCallbackBody(request) || '')
    const displayName = String(
      (nameContainsLink(offeredName) ? '' : offeredName) || email.split('@')[0],
    ).slice(0, 60)
    const db = new Database()

    try {
      const existing = await db.prepare<{ id: number }>('SELECT id FROM users WHERE lower(email) = ?').get(email)
      const now = new Date().toISOString()
      let userId = existing?.id ?? 0

      if (!existing) {
        // No password is set. This account can only be reached through the
        // provider until the user chooses one, which is the correct state
        // rather than a placeholder hash somebody could guess.
        userId = await db.transaction(async (transaction) => {
          const created = await transaction.prepare(
          `INSERT INTO users (name, email, password, created_at, updated_at)
          VALUES (?, ?, '', ?, ?)`,
        ).run(displayName, email, now, now)
        const id = Number(created.lastInsertRowid)
          if (context.referralCode) await attributeReferral(id, context.referralCode, transaction)
          return id
        })
      }

      // Creating or matching a user is only half a sign-in. Mint the same
      // token pack as password authentication, hand it to the browser through
      // the framework-owned URL fragment format, and keep the access token in
      // a secure ambient cookie for server-rendered requests. The fragment is
      // consumed and removed by useAuth().completeSocialLogin() on /positions.
      const login = await Auth.loginUsingId(userId)
      if (!login)
        return oauthFailure(name, 'provider')

      const result = oauthSuccess({
        token: login.token,
        refreshToken: login.refreshToken,
        expiresIn: login.expiresIn,
        user: { id: userId, email, name: displayName },
      }, context.invite ? `/groups?invite=${context.invite}` : '/positions')
      result.headers.append('Set-Cookie', expiredOauthStateCookie(name))
      result.headers.append('Set-Cookie', oauthContextCookie(name, null, 0))
      return result
    }
    finally {
      db.close()
    }
  },
})

interface GoogleSettings {
  clientId: string
  clientSecret: string
  redirectUrl: string
}

interface FetchLike {
  (input: string | URL | Request, init?: RequestInit): Promise<Response>
}

/**
 * Exchange Google's code using the OAuth wire format directly.
 *
 * The generic social driver delegates this to an HTTP wrapper whose body
 * encoding varies between runtime releases. Google's token endpoint is
 * explicitly form encoded, so owning these two requests keeps production
 * sign-in independent of that wrapper detail.
 */
export async function exchangeGoogleCode(
  code: string,
  settings: GoogleSettings = (config as any).services.google,
  request: FetchLike = fetch,
): Promise<Record<string, unknown>> {
  const tokenResponse = await request('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: settings.clientId,
      client_secret: settings.clientSecret,
      code,
      redirect_uri: settings.redirectUrl,
      grant_type: 'authorization_code',
    }),
    signal: AbortSignal.timeout(20_000),
  })
  const token = await tokenResponse.json().catch(() => ({})) as { access_token?: string, error?: string, error_description?: string }
  if (!tokenResponse.ok || !token.access_token)
    throw new Error(`Google token exchange failed (${tokenResponse.status}): ${token.error_description || token.error || 'missing access token'}`)

  const profileResponse = await request('https://openidconnect.googleapis.com/v1/userinfo', {
    headers: { Authorization: `Bearer ${token.access_token}` },
    signal: AbortSignal.timeout(20_000),
  })
  const profile = await profileResponse.json().catch(() => ({})) as Record<string, unknown>
  if (!profileResponse.ok || !profile.email)
    throw new Error(`Google profile lookup failed (${profileResponse.status})`)

  return profile
}

function oauthFailure(provider: string, error: string): Response {
  const redirect = response.redirect(`/login?error=${encodeURIComponent(error)}`, 302)
  const headers = new Headers(redirect.headers)
  headers.append('Set-Cookie', expiredOauthStateCookie(provider))
  headers.append('Set-Cookie', oauthContextCookie(provider, null, 0))
  return new Response(redirect.body, { status: redirect.status, statusText: redirect.statusText, headers })
}

interface BrowserSession {
  token: string
  refreshToken?: string
  expiresIn?: number
  user?: unknown
}

export function oauthSuccess(session: BrowserSession, redirectTo = '/positions'): Response {
  const redirect = socialHandoffRedirect(session, { redirectTo })
  redirect.headers.append('Set-Cookie', accessTokenCookie(session.token, session.expiresIn ?? 3600))
  return redirect
}

export function expiredOauthStateCookie(provider: string): string {
  return `oauth-state-${provider}=; Path=/api/auth/${provider}/callback; HttpOnly; Secure; SameSite=None; Max-Age=0`
}

/** Cookie contract consumed by the framework Auth middleware. */
export function accessTokenCookie(token: string, expiresIn: number): string {
  const maxAge = Math.max(1, Math.floor(Number(expiresIn) || 1))
  return authCookie(token, {
    maxAge,
    path: '/',
    secure: true,
    sameSite: 'Lax',
  })
}
