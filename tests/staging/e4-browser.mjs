// E4 integrated staging acceptance: 4 roles, school/parent projections, portal XSS safety,
// device registration, cross-tenant denials and fake callback rejection.
// No credentials, tokens, screenshots, traces or student PII are serialized.
import { chromium } from 'playwright';
import { TOTP, Secret } from 'otpauth';
import { randomBytes, createHash, randomUUID } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { nativeCallback } from './native-callback.mjs';
import { safeFailure } from './diagnostics.mjs';
import { IdentityClient } from '../../apps/mobile/src/identity.ts';

const fixture = JSON.parse(readFileSync(0, 'utf8'));
const providerOrigin = 'https://retiro-e1-028364485203.auth.us-east-1.amazoncognito.com';
const clients = [];
const checks = [];
const otpUsed = new Map();
let browser;
let step = 'launch';
let minimumSequence = 0;
let passed = false;
let failure = {};

const assert = value => {
  if (!value) throw new Error('E4 acceptance assertion failed');
};

async function submit(page) {
  await page.locator('button[type="submit"]:visible,input[type="submit"]:visible').first().click({ noWaitAfter: true });
}

async function cognitoSignIn(page, name, user) {
  await page.waitForURL(value => value.origin === providerOrigin);
  await page.locator('input[name="username"]:visible,input[autocomplete="username"]:visible').first().fill(name);
  const password = page.locator('input[type="password"]:visible').first();
  if (!(await password.isVisible())) await submit(page);
  assert(new URL(page.url()).origin === providerOrigin);
  await password.fill(user.password);
  await submit(page);
  const otp = page.locator(
    'input[autocomplete="one-time-code"]:visible,input[name="totpCode"]:visible,input[name="code"]:visible,input[name="softwareTokenMfaCode"]:visible,input[name="mfaCode"]:visible',
  ).first();
  await otp.waitFor({ state: 'visible' });
  const totp = new TOTP({ algorithm: 'SHA1', digits: 6, period: 30, secret: Secret.fromBase32(user.totp_seed) });
  let value = totp.generate();
  if (otpUsed.get(name) === value) {
    await page.waitForTimeout(31000 - (Date.now() % 30000));
    value = totp.generate();
  }
  otpUsed.set(name, value);
  assert(new URL(page.url()).origin === providerOrigin);
  await otp.fill(value);
  await submit(page);
}

function mobileClient(name) {
  const user = fixture.users[name];
  let saved = null;
  const client = new IdentityClient({
    apiUrl: fixture.origin,
    redirectUri: fixture.mobile_redirect,
    request: (url, options) => fetch(url, options),
    readRefresh: async () => saved,
    writeRefresh: async value => { saved = value; },
    clearRefresh: async () => { saved = null; },
    pkce: async () => {
      const verifier = randomBytes(32).toString('base64url');
      return { verifier, challenge: createHash('sha256').update(verifier).digest('base64url') };
    },
    browser: async (url, redirect) => {
      const context = await browser.newContext();
      try {
        const page = await context.newPage();
        const capture = await nativeCallback(page, redirect);
        try {
          await page.goto(url);
          await cognitoSignIn(page, name, user);
          return await capture.callback;
        } finally {
          await capture.dispose();
        }
      } finally {
        await context.close();
      }
    },
  });
  clients.push(client);
  return client;
}

async function webSession(name) {
  const user = fixture.users[name];
  const context = await browser.newContext();
  const page = await context.newPage();
  const response = await page.goto(`${fixture.origin}/auth/login`);
  assert(response?.status() === 200);
  await page.getByRole('button', { name: 'Ingresar con MFA' }).click();
  await cognitoSignIn(page, name, user);
  await page.waitForURL(value => value.origin === fixture.origin && value.pathname.startsWith('/portal'));
  return { context, page };
}

try {
  browser = await chromium.launch({
    headless: true,
    ...(process.env.E1_CHROMIUM_PATH ? { executablePath: process.env.E1_CHROMIUM_PATH } : {}),
  });

  step = 'capabilities';
  const cap = await fetch(`${fixture.origin}/v1/operations/capabilities`, { cache: 'no-store' });
  assert(cap.status === 200);
  assert((await cap.json()).operations_enabled === true);
  checks.push('operations_capabilities_enabled');

  step = 'fake_callback_denied';
  const fakeCallback = await fetch(`${fixture.origin}/v1/notifications/callback`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ ticket: 'forged', status: 'ok' }),
  });
  assert(fakeCallback.status === 404);
  checks.push('public_provider_callback_absent_404');

  step = 'parent_history_and_device';
  const parentName = fixture.parent_username || 'e1-a-s1';
  const parent = mobileClient(parentName);
  assert((await parent.login()) === 'PADRE');
  const history = await parent.familyRequest('/v1/me/pickups?limit=10');
  assert(Array.isArray(history.records));
  for (const row of history.records) {
    if (Number.isSafeInteger(row.sequence)) minimumSequence = Math.max(minimumSequence, row.sequence);
  }
  const fakeToken = `ExponentPushToken[${randomBytes(12).toString('base64url')}]`;
  const enrolled = await parent.familyRequest('/v1/me/notification-device', { token: fakeToken, enabled: true }, randomUUID());
  assert(enrolled.registered === true);
  const removed = await parent.familyRequest('/v1/me/notification-device', { token: fakeToken, enabled: false }, randomUUID());
  assert(removed.registered === false);
  checks.push('parent_history_and_own_device_lifecycle');

  step = 'school_admin_portal_and_isolation';
  const schoolA = await webSession('e1-a-admin');
  try {
    const htmlA = await schoolA.page.content();
    assert(htmlA.includes('Portal escolar') && !htmlA.includes('<script>'));
    const recA = await schoolA.page.evaluate(async () => {
      const r = await fetch('/v1/school/pickup-records?limit=25', { cache: 'no-store' });
      return { status: r.status, body: r.ok ? await r.json() : null };
    });
    assert(recA.status === 200 && Array.isArray(recA.body?.records));
    for (const row of recA.body.records) {
      if (Number.isSafeInteger(row.sequence)) minimumSequence = Math.max(minimumSequence, row.sequence);
    }
    const deniedSystem = await schoolA.page.evaluate(async () => {
      const r = await fetch('/v1/system/school-access-records', { cache: 'no-store' });
      return r.status;
    });
    assert(deniedSystem === 403);
  } finally {
    await schoolA.context.close();
  }

  const schoolB = await webSession('e1-b-admin');
  try {
    const recB = await schoolB.page.evaluate(async () => {
      const r = await fetch('/v1/school/pickup-records?limit=25', { cache: 'no-store' });
      return { status: r.status, body: r.ok ? await r.json() : null };
    });
    assert(recB.status === 200 && Array.isArray(recB.body?.records));
    const schoolAStudents = new Set((fixture.school_a_student_ids || []));
    assert(recB.body.records.every(row => !schoolAStudents.has(row.student_id)));
  } finally {
    await schoolB.context.close();
  }
  checks.push('school_admin_portal_and_cross_school_isolation');

  step = 'system_admin_boundary';
  const sysAdmin = await webSession('e1-system');
  try {
    const allowedAccess = await sysAdmin.page.evaluate(async () => {
      const r = await fetch('/v1/system/school-access-records?limit=10', { cache: 'no-store' });
      return { status: r.status, body: r.ok ? await r.json() : null };
    });
    assert(allowedAccess.status === 200 && Array.isArray(allowedAccess.body?.records));
    const deniedSchool = await sysAdmin.page.evaluate(async () => {
      const r = await fetch('/v1/school/pickup-records?limit=10', { cache: 'no-store' });
      return r.status;
    });
    assert(deniedSchool === 403);
    const deniedParent = await sysAdmin.page.evaluate(async () => {
      const r = await fetch('/v1/me/pickups?limit=10', { cache: 'no-store' });
      return r.status;
    });
    assert(deniedParent === 403);
  } finally {
    await sysAdmin.context.close();
  }
  checks.push('system_admin_denied_child_and_pickup_data');

  passed = true;
} catch (error) {
  passed = false;
  failure = safeFailure(error);
} finally {
  for (const client of clients) await client.logout().catch(() => {});
  if (browser) await browser.close();
  writeFileSync(
    'work/e4-browser-acceptance.json',
    `${JSON.stringify(
      {
        sha: process.env.E2_RELEASE_SHA ?? process.env.GITHUB_SHA,
        trial_id: fixture.trial_id,
        passed,
        step,
        checks,
        minimum_sequence: minimumSequence,
        e4_accepted: false,
        ...failure,
        scope:
          'Real synthetic E4 staging gate (roles, projections, portal, device lifecycle). Final E4 acceptance also requires independent WORM verification and physical Android push receipt.',
      },
      null,
      2,
    )}\n`,
  );
}
if (!passed) {
  process.stderr.write(`BLOCKED: E4 synthetic acceptance failed at ${step}\n`);
  process.exitCode = 2;
}
