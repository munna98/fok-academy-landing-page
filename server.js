const express = require('express');
const cors = require('cors');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const axios = require('axios');
require('dotenv').config();
const {
  DEFAULT_WHATSAPP_SUPPORT_LINK,
  DEFAULT_EMAIL_SETTINGS,
  renderEmailContent,
  getResendConfig,
  sendResendEmail
} = require('./lib/emailService');

const app = express();
const PORT = process.env.PORT || 5000;

// Middleware
app.use(cors());
app.use(express.json());
app.use(express.urlencoded({ extended: true }));

// Normalize request URL for Vercel serverless rewrites
app.use((req, res, next) => {
  const forwardedUrl = req.headers['x-forwarded-url'] || req.headers['x-matched-path'];
  if (forwardedUrl) {
    try {
      const parsed = new URL(forwardedUrl, 'http://localhost');
      req.url = parsed.pathname + parsed.search;
    } catch (e) {
      // ignore
    }
  }
  next();
});

// Prevent browser caching during local testing & development
app.use((req, res, next) => {
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
  res.setHeader('Pragma', 'no-cache');
  res.setHeader('Expires', '0');
  next();
});

// Serve static assets from public folder
app.use(express.static(path.join(__dirname, 'public')));

// Clean page routes for legal policies and main views
app.get('/terms', (req, res) => res.sendFile(path.join(__dirname, 'public', 'terms.html')));
app.get('/privacy', (req, res) => res.sendFile(path.join(__dirname, 'public', 'privacy.html')));
app.get('/refund-policy', (req, res) => res.sendFile(path.join(__dirname, 'public', 'refund-policy.html')));
app.get('/refund', (req, res) => res.sendFile(path.join(__dirname, 'public', 'refund-policy.html')));
app.get('/cancellation-policy', (req, res) => res.sendFile(path.join(__dirname, 'public', 'cancellation-policy.html')));
app.get('/cancellation', (req, res) => res.sendFile(path.join(__dirname, 'public', 'cancellation-policy.html')));
app.get('/faq', (req, res) => res.sendFile(path.join(__dirname, 'public', 'faq.html')));
app.get('/checkout', (req, res) => res.sendFile(path.join(__dirname, 'public', 'checkout.html')));

// In-memory order database for verification (In production, replace with DB like PostgreSQL/MongoDB)
const ordersDB = new Map();

const os = require('os');

// Shared local JSON persistence helper (repo file + /tmp fallback for serverless)
const readLocalJsonFiles = (primaryPath, tmpPath) => {
  for (const filePath of [primaryPath, tmpPath]) {
    try {
      if (fs.existsSync(filePath)) {
        return JSON.parse(fs.readFileSync(filePath, 'utf8'));
      }
    } catch (err) {
      // Ignore error and check next path
    }
  }
  return null;
};

const writeLocalJsonFiles = (primaryPath, tmpPath, payload) => {
  let written = false;
  const serialized = JSON.stringify(payload, null, 2);
  for (const filePath of [primaryPath, tmpPath]) {
    try {
      fs.writeFileSync(filePath, serialized, 'utf8');
      written = true;
    } catch (err) {
      // On serverless (Vercel/AWS Lambda), primaryPath is read-only; tmpPath may still succeed.
    }
  }
  return written;
};

// Persistent Workshop Batch Settings Storage
const BATCH_FILE_PATH = path.join(__dirname, 'batch-settings.json');
const TMP_BATCH_FILE_PATH = path.join(os.tmpdir(), 'fok-batch-settings.json');

const DEFAULT_BATCH_SETTINGS = {
  dates: 'Oct 3-4 (Sat-Sun)',
  month: 'October 2026 Batch',
  timing: '7:00 PM - 9:00 PM IST',
  mode: 'Live on Zoom',
  seatsText: 'Seats filling fast! Reserve yours today.',
  status: 'Enrollment Open',
  whatsappLink: 'https://chat.whatsapp.com/LgVD87ZZnFwJGzhhFqiv1M?s=sh&p=a&mlu=4&ilr=4&iam=2',
  updatedAt: new Date().toISOString()
};

let inMemoryBatchSettings = null;

const toDbBatchSettings = (settings) => ({
  id: 'default',
  dates: settings.dates,
  month: settings.month,
  timing: settings.timing,
  mode: settings.mode,
  seats_text: settings.seatsText,
  status: settings.status,
  whatsapp_link: settings.whatsappLink || DEFAULT_BATCH_SETTINGS.whatsappLink,
  updated_at: settings.updatedAt || new Date().toISOString()
});

const fromDbBatchSettings = (row) => {
  if (!row) return null;
  return {
    dates: row.dates || DEFAULT_BATCH_SETTINGS.dates,
    month: row.month || DEFAULT_BATCH_SETTINGS.month,
    timing: row.timing || DEFAULT_BATCH_SETTINGS.timing,
    mode: row.mode || DEFAULT_BATCH_SETTINGS.mode,
    seatsText: row.seats_text || DEFAULT_BATCH_SETTINGS.seatsText,
    status: row.status || DEFAULT_BATCH_SETTINGS.status,
    whatsappLink: row.whatsapp_link || DEFAULT_BATCH_SETTINGS.whatsappLink,
    updatedAt: row.updated_at || new Date().toISOString()
  };
};

const getBatchSettings = async () => {
  // In serverless deployments, POST and GET requests can run in different
  // warm instances. Always read Supabase when available so the public page
  // cannot remain stuck on an instance's old in-memory settings.
  if (isSupabaseConfigured()) {
    try {
      const response = await axios.get(`${supabaseTableUrl('batch_settings')}?id=eq.default&select=*`, {
        headers: supabaseHeaders(),
        timeout: 5000
      });
      const dbSettings = fromDbBatchSettings(response.data?.[0]);
      if (dbSettings) {
        inMemoryBatchSettings = dbSettings;
        writeLocalJsonFiles(BATCH_FILE_PATH, TMP_BATCH_FILE_PATH, dbSettings);
        return dbSettings;
      }
    } catch (err) {
      console.warn('[Supabase Batch Settings Warning]:', err.response?.data || err.message);
    }
  }

  if (inMemoryBatchSettings) return inMemoryBatchSettings;

  const localSettings = readLocalJsonFiles(BATCH_FILE_PATH, TMP_BATCH_FILE_PATH);
  if (localSettings) {
    inMemoryBatchSettings = localSettings;
    return localSettings;
  }

  inMemoryBatchSettings = { ...DEFAULT_BATCH_SETTINGS };
  return inMemoryBatchSettings;
};

const saveBatchSettings = async (newSettings) => {
  const current = await getBatchSettings();
  const updated = {
    ...current,
    ...newSettings,
    updatedAt: new Date().toISOString()
  };

  if (isSupabaseConfigured()) {
    try {
      const response = await axios.post(`${supabaseTableUrl('batch_settings')}?on_conflict=id`, toDbBatchSettings(updated), {
        headers: supabaseHeaders('resolution=merge-duplicates,return=representation'),
        timeout: 5000
      });
      const savedSettings = fromDbBatchSettings(response.data?.[0]);
      if (!savedSettings) {
        throw new Error('Supabase did not return the saved batch settings.');
      }
      inMemoryBatchSettings = savedSettings;
      writeLocalJsonFiles(BATCH_FILE_PATH, TMP_BATCH_FILE_PATH, savedSettings);
      console.log('[Supabase Batch Settings Saved OK]');
      return savedSettings;
    } catch (err) {
      console.warn('[Supabase Save Batch Settings Error]:', err.response?.data || err.message);
      throw new Error('Batch settings could not be saved to Supabase. Check the batch_settings table, its columns, and service role permissions.');
    }
  }

  if (!writeLocalJsonFiles(BATCH_FILE_PATH, TMP_BATCH_FILE_PATH, updated)) {
    throw new Error('Batch settings could not be saved to local storage. Configure Supabase for persistent storage.');
  }
  inMemoryBatchSettings = updated;
  return updated;
};

// Persistent Auto-Email Settings Storage
const EMAIL_FILE_PATH = path.join(__dirname, 'email-settings.json');
const TMP_EMAIL_FILE_PATH = path.join(os.tmpdir(), 'fok-email-settings.json');

let inMemoryEmailSettings = null;

const toDbEmailSettings = (settings) => ({
  id: 'default',
  success_enabled: settings.successEnabled !== false,
  failure_enabled: settings.failureEnabled !== false,
  whatsapp_support_link: settings.whatsappSupportLink || DEFAULT_WHATSAPP_SUPPORT_LINK,
  success_subject: settings.successSubject || DEFAULT_EMAIL_SETTINGS.successSubject,
  success_body: settings.successBody || DEFAULT_EMAIL_SETTINGS.successBody,
  failure_subject: settings.failureSubject || DEFAULT_EMAIL_SETTINGS.failureSubject,
  failure_body: settings.failureBody || DEFAULT_EMAIL_SETTINGS.failureBody,
  updated_at: settings.updatedAt || new Date().toISOString()
});

const fromDbEmailSettings = (row) => {
  if (!row) return null;
  return {
    successEnabled: typeof row.success_enabled === 'boolean' ? row.success_enabled : DEFAULT_EMAIL_SETTINGS.successEnabled,
    failureEnabled: typeof row.failure_enabled === 'boolean' ? row.failure_enabled : DEFAULT_EMAIL_SETTINGS.failureEnabled,
    whatsappSupportLink: row.whatsapp_support_link || DEFAULT_WHATSAPP_SUPPORT_LINK,
    successSubject: row.success_subject || DEFAULT_EMAIL_SETTINGS.successSubject,
    successBody: row.success_body || DEFAULT_EMAIL_SETTINGS.successBody,
    failureSubject: row.failure_subject || DEFAULT_EMAIL_SETTINGS.failureSubject,
    failureBody: row.failure_body || DEFAULT_EMAIL_SETTINGS.failureBody,
    updatedAt: row.updated_at || new Date().toISOString()
  };
};

const getEmailSettings = async () => {
  if (isSupabaseConfigured()) {
    try {
      const response = await axios.get(`${supabaseTableUrl('email_settings')}?id=eq.default&select=*`, {
        headers: supabaseHeaders(),
        timeout: 5000
      });
      const dbSettings = fromDbEmailSettings(response.data?.[0]);
      if (dbSettings) {
        inMemoryEmailSettings = dbSettings;
        writeLocalJsonFiles(EMAIL_FILE_PATH, TMP_EMAIL_FILE_PATH, dbSettings);
        return dbSettings;
      }
    } catch (err) {
      console.warn('[Supabase Email Settings Warning]:', err.response?.data || err.message);
    }
  }

  if (inMemoryEmailSettings) return inMemoryEmailSettings;

  const localSettings = readLocalJsonFiles(EMAIL_FILE_PATH, TMP_EMAIL_FILE_PATH);
  if (localSettings) {
    inMemoryEmailSettings = { ...DEFAULT_EMAIL_SETTINGS, ...localSettings };
    return inMemoryEmailSettings;
  }

  inMemoryEmailSettings = { ...DEFAULT_EMAIL_SETTINGS };
  return inMemoryEmailSettings;
};

const saveEmailSettings = async (newSettings) => {
  const current = await getEmailSettings();
  const updated = {
    ...DEFAULT_EMAIL_SETTINGS,
    ...current,
    ...newSettings,
    updatedAt: new Date().toISOString()
  };

  if (isSupabaseConfigured()) {
    try {
      const response = await axios.post(`${supabaseTableUrl('email_settings')}?on_conflict=id`, toDbEmailSettings(updated), {
        headers: supabaseHeaders('resolution=merge-duplicates,return=representation'),
        timeout: 5000
      });
      const savedSettings = fromDbEmailSettings(response.data?.[0]);
      if (!savedSettings) {
        throw new Error('Supabase did not return the saved email settings.');
      }
      inMemoryEmailSettings = savedSettings;
      writeLocalJsonFiles(EMAIL_FILE_PATH, TMP_EMAIL_FILE_PATH, savedSettings);
      console.log('[Supabase Email Settings Saved OK]');
      return savedSettings;
    } catch (err) {
      console.warn('[Supabase Save Email Settings Error]:', err.response?.data || err.message);
      throw new Error('Email settings could not be saved to Supabase. Run supabase/email_settings.sql in Supabase SQL Editor and check service role permissions.');
    }
  }

  if (!writeLocalJsonFiles(EMAIL_FILE_PATH, TMP_EMAIL_FILE_PATH, updated)) {
    throw new Error('Email settings could not be saved to local storage. Configure Supabase for persistent storage.');
  }
  inMemoryEmailSettings = updated;
  return updated;
};

// Helper: Authoritative Server-Side Price Whitelist & Tier Mapping (prevents parameter manipulation & amount tampering)
const getWhitelistedPrices = () => {
  const offerPrice = parseFloat(process.env.OFFER_PRICE || '499');
  const regularPrice = parseFloat(process.env.REGULAR_PRICE || '899');
  const auditPrice = parseFloat(process.env.AUDIT_PRICE || process.env.TEST_PRICE || '999');
  
  const planMap = {
    'tier_499': offerPrice,
    'tier_899': regularPrice,
    'tier_999': auditPrice,
    '499': offerPrice,
    '899': regularPrice,
    '999': auditPrice
  };

  const allowed = [offerPrice, regularPrice, auditPrice];
  if (process.env.TEST_PRICE && !isNaN(parseFloat(process.env.TEST_PRICE))) {
    allowed.push(parseFloat(process.env.TEST_PRICE));
  }

  const validSet = Array.from(
    new Set(allowed.filter((p) => typeof p === 'number' && !isNaN(p) && p > 0))
  );

  return {
    offerPrice,
    regularPrice,
    auditPrice,
    allowed: validSet,
    planMap
  };
};

// Helper: HDFC SmartGateway API Configuration
const getHdfcConfig = () => {
  const isSandbox = (process.env.HDFC_ENV || 'SANDBOX').toUpperCase() === 'SANDBOX';
  const baseUrl = isSandbox
    ? 'https://smartgateway.hdfcuat.bank.in'
    : 'https://smartgateway.hdfc.bank.in';
  
  return {
    baseUrl,
    merchantId: process.env.HDFC_MERCHANT_ID || 'FOK_MERCHANT_TEST',
    clientId: process.env.HDFC_CLIENT_ID || 'hdfcmaster',
    apiKey: process.env.HDFC_API_KEY || 'test_api_key',
    responseSecret: process.env.HDFC_RESPONSE_SECRET || '',
    isSandbox
  };
};

const buildGatewayReturnUrl = (appBaseUrl) => {
  const configuredReturnUrl = (process.env.RETURN_URL || '').trim();

  if (!configuredReturnUrl) {
    return `${appBaseUrl}/api/payment-return`;
  }

  // Payment gateways often POST back to the return URL, so route through
  // a backend endpoint before redirecting to the user-facing status page.
  if (configuredReturnUrl.endsWith('/payment-status.html')) {
    return configuredReturnUrl.replace(/\/payment-status\.html$/, '/api/payment-return');
  }

  return configuredReturnUrl;
};

const buildCustomerId = ({ email, phone }) => {
  const normalizedEmail = (email || '').trim().toLowerCase();
  const normalizedPhone = (phone || '').replace(/\D/g, '');
  const rawCustomerKey = `${normalizedEmail}|${normalizedPhone}`;
  const hash = crypto
    .createHash('sha256')
    .update(rawCustomerKey)
    .digest('hex')
    .slice(0, 18);

  return `cust_${hash}`;
};

const isSupabaseConfigured = () =>
  Boolean(process.env.SUPABASE_URL && process.env.SUPABASE_SERVICE_ROLE_KEY);

const isSupabaseAuthConfigured = () =>
  Boolean(process.env.SUPABASE_URL && process.env.SUPABASE_ANON_KEY);

const supabaseTableUrl = (table = 'payment_orders') =>
  `${process.env.SUPABASE_URL.replace(/\/$/, '')}/rest/v1/${table}`;

const supabaseAuthUrl = (path) =>
  `${process.env.SUPABASE_URL.replace(/\/$/, '')}/auth/v1${path}`;

const supabaseHeaders = (prefer = 'return=representation') => ({
  apikey: process.env.SUPABASE_SERVICE_ROLE_KEY,
  Authorization: `Bearer ${process.env.SUPABASE_SERVICE_ROLE_KEY}`,
  'Content-Type': 'application/json',
  Prefer: prefer
});

const supabaseAuthHeaders = () => ({
  apikey: process.env.SUPABASE_ANON_KEY,
  'Content-Type': 'application/json'
});

const parseCookies = (cookieHeader = '') =>
  cookieHeader
    .split(';')
    .map((chunk) => chunk.trim())
    .filter(Boolean)
    .reduce((acc, chunk) => {
      const separatorIndex = chunk.indexOf('=');
      if (separatorIndex === -1) return acc;
      const key = chunk.slice(0, separatorIndex).trim();
      const value = chunk.slice(separatorIndex + 1).trim();
      acc[key] = decodeURIComponent(value);
      return acc;
    }, {});

const getAdminTokenFromRequest = (req) =>
  parseCookies(req.headers.cookie || '').fok_admin_token || '';

const setAdminCookie = (res, accessToken) => {
  const parts = [
    `fok_admin_token=${encodeURIComponent(accessToken)}`,
    'HttpOnly',
    'Path=/',
    'SameSite=Lax',
    'Max-Age=28800',
    'Secure'
  ];

  res.setHeader('Set-Cookie', parts.join('; '));
};

const clearAdminCookie = (res) => {
  res.setHeader('Set-Cookie', 'fok_admin_token=; HttpOnly; Path=/; SameSite=Lax; Max-Age=0; Secure');
};

const getAdminUserFromRequest = async (req) => {
  if (!isSupabaseAuthConfigured()) return null;

  const accessToken = getAdminTokenFromRequest(req);
  if (!accessToken) return null;

  try {
    const response = await axios.get(supabaseAuthUrl('/user'), {
      headers: {
        ...supabaseAuthHeaders(),
        Authorization: `Bearer ${accessToken}`
      },
      timeout: 8000
    });

    return response.data || null;
  } catch (error) {
    console.warn('[Supabase Admin Auth Warning]:', error.response?.data || error.message);
    return null;
  }
};

const toDbOrder = (order) => ({
  order_id: order.orderId,
  hdfc_order_ref: order.hdfcOrderRef || null,
  customer_id: order.customerId || null,
  customer_name: order.customerName || null,
  customer_email: order.customerEmail || null,
  customer_phone: order.customerPhone || null,
  customer_country: order.customerCountry || null,
  customer_state: order.customerState || null,
  customer_district: order.customerDistrict || null,
  amount: order.amount ?? null,
  currency: order.currency || 'INR',
  status: order.status || 'PENDING',
  transaction_id: order.transactionId || null,
  payment_method_type: order.paymentMethodType || null,
  verified: typeof order.verified === 'boolean' ? order.verified : false,
  verification_source: order.verificationSource || null,
  gateway_response: order.gatewayResponse || null,
  gateway_status_response: order.hdfcDetails || null,
  paid_at: order.paidAt || null,
  traffic_source: order.trafficSource || null,
  utm_source: order.utmSource || null,
  utm_medium: order.utmMedium || null,
  utm_campaign: order.utmCampaign || null,
  utm_content: order.utmContent || null,
  utm_term: order.utmTerm || null,
  fbclid: order.fbclid || null,
  referrer_url: order.referrerUrl || null,
  landing_page: order.landingPage || null,
  email_sent_type: order.emailSentType || order.gatewayResponse?._emailNotification?.type || null,
  email_sent_at: order.emailSentAt || order.gatewayResponse?._emailNotification?.sentAt || null,
  email_message_id: order.emailMessageId || order.gatewayResponse?._emailNotification?.messageId || null,
  created_at: order.createdAt || new Date().toISOString(),
  updated_at: new Date().toISOString()
});

const fromDbOrder = (row) => {
  if (!row) return null;

  return {
    orderId: row.order_id,
    hdfcOrderRef: row.hdfc_order_ref,
    customerId: row.customer_id,
    customerName: row.customer_name,
    customerEmail: row.customer_email,
    customerPhone: row.customer_phone,
    customerCountry: row.customer_country || null,
    customerState: row.customer_state || null,
    customerDistrict: row.customer_district || null,
    amount: typeof row.amount === 'number' ? row.amount : parseFloat(row.amount || 0),
    currency: row.currency || 'INR',
    status: row.status || 'PENDING',
    transactionId: row.transaction_id || '',
    paymentMethodType: row.payment_method_type || '',
    verified: Boolean(row.verified),
    verificationSource: row.verification_source || '',
    gatewayResponse: row.gateway_response || null,
    hdfcDetails: row.gateway_status_response || null,
    paidAt: row.paid_at || null,
    trafficSource: row.traffic_source || null,
    utmSource: row.utm_source || null,
    utmMedium: row.utm_medium || null,
    utmCampaign: row.utm_campaign || null,
    utmContent: row.utm_content || null,
    utmTerm: row.utm_term || null,
    fbclid: row.fbclid || null,
    referrerUrl: row.referrer_url || null,
    landingPage: row.landing_page || null,
    emailSentType: row.email_sent_type || row.gateway_response?._emailNotification?.type || null,
    emailSentAt: row.email_sent_at || row.gateway_response?._emailNotification?.sentAt || null,
    emailMessageId: row.email_message_id || row.gateway_response?._emailNotification?.messageId || null,
    createdAt: row.created_at || null,
    updatedAt: row.updated_at || null
  };
};

const stripEmailTrackingColumns = (dbOrder) => {
  const copy = { ...dbOrder };
  delete copy.email_sent_type;
  delete copy.email_sent_at;
  delete copy.email_message_id;
  return copy;
};

const stripAttributionColumns = (dbOrder) => {
  const copy = { ...dbOrder };
  delete copy.traffic_source;
  delete copy.utm_source;
  delete copy.utm_medium;
  delete copy.utm_campaign;
  delete copy.utm_content;
  delete copy.utm_term;
  delete copy.fbclid;
  delete copy.referrer_url;
  delete copy.landing_page;
  return copy;
};

const saveOrder = async (order) => {
  ordersDB.set(order.orderId, order);

  if (!isSupabaseConfigured()) {
    console.warn(`[Supabase Save Skipped] Missing SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY for order ${order.orderId}`);
    return order;
  }

  const upsertOrder = (payload) =>
    axios.post(`${supabaseTableUrl()}?on_conflict=order_id`, payload, {
      headers: supabaseHeaders('resolution=merge-duplicates,return=representation')
    });

  const fullPayload = toDbOrder(order);

  try {
    const response = await upsertOrder(fullPayload);
    console.log(`[Supabase Save OK] Order ${order.orderId} persisted`);
    return fromDbOrder(response.data?.[0]) || order;
  } catch (error) {
    const errorMsg = error.response?.data?.message || '';
    const isMissingColumn = error.response?.data?.code === '42703' || errorMsg.includes('column');
    if (isMissingColumn) {
      // Retry without newer email tracking columns first so attribution columns are preserved
      const withoutEmail = stripEmailTrackingColumns(fullPayload);
      try {
        const resNoEmail = await upsertOrder(withoutEmail);
        return fromDbOrder(resNoEmail.data?.[0]) || order;
      } catch (emailFallbackErr) {
        try {
          const basicOrder = stripAttributionColumns(withoutEmail);
          const fallbackRes = await upsertOrder(basicOrder);
          return fromDbOrder(fallbackRes.data?.[0]) || order;
        } catch (fallbackErr) {
          console.error('[Supabase Fallback Save Error]:', fallbackErr.response?.data || fallbackErr.message);
        }
      }
    }
    console.error('[Supabase Save Order Error]:', error.response?.data || error.message);
    return order;
  }
};

const getStoredOrder = async (orderId) => {
  if (ordersDB.has(orderId)) {
    return ordersDB.get(orderId);
  }

  if (!isSupabaseConfigured()) {
    console.warn(`[Supabase Get Skipped] Missing SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY for order ${orderId}`);
    return null;
  }

  try {
    const response = await axios.get(`${supabaseTableUrl()}?order_id=eq.${encodeURIComponent(orderId)}&select=*`, {
      headers: supabaseHeaders()
    });

    const order = fromDbOrder(response.data?.[0]);
    if (order) {
      ordersDB.set(orderId, order);
      console.log(`[Supabase Get OK] Order ${orderId} loaded`);
    }
    return order;
  } catch (error) {
    console.error('[Supabase Get Order Error]:', error.response?.data || error.message);
    return null;
  }
};

const SUCCESS_ORDER_STATUSES = ['CHARGED', 'SUCCESS', 'COMPLETED'];
const FAILURE_ORDER_STATUSES = [
  'FAILED',
  'DECLINED',
  'REJECTED',
  'AUTHENTICATION_FAILED',
  'FAILURE',
  'CANCELLED',
  'USER_DROPPED',
  'ABORTED',
  'CANCEL',
  'EXPIRED'
];

const inFlightOrderEmails = new Map();

const resolveOrderEmailOutcome = (order) => {
  if (!order) return null;
  const normStatus = String(order.status || '').toUpperCase();
  if (SUCCESS_ORDER_STATUSES.includes(normStatus) && order.verified !== false) {
    return 'SUCCESS';
  }
  if (FAILURE_ORDER_STATUSES.includes(normStatus)) {
    return 'FAILURE';
  }
  return null;
};

/**
 * Automatically sends a confirmation or payment-assistance email via Resend
 * once an order reaches a terminal checkout outcome, with deduplication.
 */
const maybeSendOrderEmail = async (order) => {
  if (!order || !order.orderId) return { skipped: true, reason: 'Missing order' };

  const emailType = resolveOrderEmailOutcome(order);
  if (!emailType) return { skipped: true, reason: 'Order not in terminal email status' };

  if (!order.customerEmail) {
    return { skipped: true, reason: 'Order has no customerEmail' };
  }

  const alreadySentType = order.emailSentType || order.gatewayResponse?._emailNotification?.type || null;
  if (alreadySentType === 'SUCCESS' || alreadySentType === emailType) {
    return { skipped: true, reason: `Already sent ${alreadySentType} email` };
  }

  const lockKey = `${order.orderId}:${emailType}`;
  if (inFlightOrderEmails.has(lockKey)) {
    return inFlightOrderEmails.get(lockKey);
  }

  const sendPromise = (async () => {
    try {
      const [emailSettings, batch] = await Promise.all([getEmailSettings(), getBatchSettings()]);
      if (emailType === 'SUCCESS' && emailSettings.successEnabled === false) {
        return { skipped: true, reason: 'Success auto-email disabled in admin settings' };
      }
      if (emailType === 'FAILURE' && emailSettings.failureEnabled === false) {
        return { skipped: true, reason: 'Failure auto-email disabled in admin settings' };
      }

      const { subject, html, text } = renderEmailContent({
        type: emailType,
        order,
        batch,
        emailSettings
      });

      const sendResult = await sendResendEmail({
        to: order.customerEmail,
        subject,
        html,
        text
      });

      if (sendResult.sent) {
        const sentAt = new Date().toISOString();
        order.emailSentType = emailType;
        order.emailSentAt = sentAt;
        order.emailMessageId = sendResult.id || null;
        order.gatewayResponse = {
          ...(order.gatewayResponse && typeof order.gatewayResponse === 'object' ? order.gatewayResponse : {}),
          _emailNotification: {
            type: emailType,
            sentAt,
            messageId: sendResult.id || null
          }
        };
        await saveOrder(order);
        console.log(`[Resend Auto-Email Sent] ${emailType} email sent to ${order.customerEmail} for order ${order.orderId}`);
      } else {
        console.warn(`[Resend Auto-Email Skipped] Order ${order.orderId}: ${sendResult.reason}`);
      }

      return sendResult;
    } catch (err) {
      const errDetail = err.response?.data || err.message;
      console.error(`[Resend Auto-Email Error] Order ${order.orderId} (${emailType}):`, errDetail);
      return { sent: false, error: errDetail };
    } finally {
      inFlightOrderEmails.delete(lockKey);
    }
  })();

  inFlightOrderEmails.set(lockKey, sendPromise);
  return sendPromise;
};

const CHECKOUT_SESSION_SECRET = process.env.HDFC_RESPONSE_SECRET || process.env.SESSION_SECRET || 'fok_academy_checkout_hmac_secret_2026';

const createSignedCheckoutToken = (planId, amount) => {
  const payload = {
    planId,
    amount,
    expiresAt: Date.now() + 20 * 60 * 1000,
    nonce: crypto.randomBytes(8).toString('hex')
  };
  const encodedPayload = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const signature = crypto
    .createHmac('sha256', CHECKOUT_SESSION_SECRET)
    .update(encodedPayload)
    .digest('hex');

  return `${encodedPayload}.${signature}`;
};

const verifySignedCheckoutToken = (token) => {
  if (!token || typeof token !== 'string' || !token.includes('.')) {
    return { valid: false, reason: 'Malformed session token structure' };
  }

  const [encodedPayload, signature] = token.split('.');
  const expectedSignature = crypto
    .createHmac('sha256', CHECKOUT_SESSION_SECRET)
    .update(encodedPayload)
    .digest('hex');

  if (signature !== expectedSignature) {
    return { valid: false, reason: 'HMAC Signature Mismatch (Tampered Token)' };
  }

  try {
    const payload = JSON.parse(Buffer.from(encodedPayload, 'base64url').toString('utf8'));
    if (!payload.expiresAt || Date.now() > payload.expiresAt) {
      return { valid: false, reason: 'Checkout session token expired' };
    }
    return { valid: true, payload };
  } catch (e) {
    return { valid: false, reason: 'Invalid token payload format' };
  }
};

/**
 * POST /api/initiate-checkout-session
 * Issues an HMAC-signed, tamper-proof session token for the selected plan tier
 */
app.post('/api/initiate-checkout-session', (req, res) => {
  try {
    const { planMap, regularPrice, offerPrice } = getWhitelistedPrices();
    const requestedPlan = String(req.body.planId || req.body.plan || 'tier_499').trim();

    let amount = planMap[requestedPlan] || regularPrice;
    let planId = planMap[requestedPlan] ? requestedPlan : 'tier_899';

    if (req.body.isExpired && amount === offerPrice) {
      amount = regularPrice;
      planId = 'tier_899';
    }

    const sessionToken = createSignedCheckoutToken(planId, amount);

    return res.json({
      success: true,
      sessionToken,
      planId,
      amount,
      currency: 'INR'
    });
  } catch (error) {
    return res.status(500).json({ success: false, message: 'Could not initiate checkout session' });
  }
});

/**
 * 1. POST /api/create-payment-order
 * Creates an order session with HDFC SmartGateway (or mock fallback for local test mode)
 */
app.post('/api/create-payment-order', async (req, res) => {
  try {
    const { name, email, phone, country, state, district, isExpired, sessionToken, attribution = {} } = req.body;

    if (!name || !email || !phone) {
      return res.status(400).json({
        success: false,
        message: 'Name, Email, and Phone number are required.'
      });
    }

    // Extract all numeric digits from phone number (supports international and variable length numbers)
    const cleanPhone = phone.replace(/\D/g, '') || '9999999999';

    const { offerPrice, regularPrice, auditPrice, allowed, planMap } = getWhitelistedPrices();
    let amount;
    let planId;

    if (sessionToken) {
      const verification = verifySignedCheckoutToken(sessionToken);
      if (!verification.valid) {
        console.warn(`[SECURITY ALERT] Invalid/Tampered sessionToken received from email: ${email}. Reason: ${verification.reason}`);
        return res.status(400).json({
          success: false,
          message: 'Invalid or tampered checkout session. Transaction rejected.',
          errorCode: 'ERR_SESSION_TAMPERED'
        });
      }
      amount = verification.payload.amount;
      planId = verification.payload.planId;
      console.log(`[Cryptographic Session Verified] Plan: ${planId}, Amount: ${amount} INR for ${name}`);
    } else {
      // Server-Authoritative Fallback: Require explicit planId. NEVER trust user-supplied raw amount.
      const reqAmount = req.body.amount !== undefined && req.body.amount !== null ? parseFloat(req.body.amount) : null;
      planId = String(req.body.planId || req.body.selected_plan || req.body.plan || '').trim();

      if (process.env.TEST_PRICE && !isNaN(parseFloat(process.env.TEST_PRICE)) && parseFloat(process.env.TEST_PRICE) > 0 && String(process.env.STRICT_TEST_MODE).toLowerCase() === 'true') {
        amount = parseFloat(process.env.TEST_PRICE);
      } else if (planId && planMap[planId]) {
        amount = planMap[planId];
      } else {
        console.warn(`[SECURITY ALERT] Request missing valid planId or sessionToken! Rejecting raw parameter request from email: ${email}`);
        return res.status(400).json({
          success: false,
          message: 'Invalid or missing product tier plan ID. Transaction rejected.',
          errorCode: 'ERR_PARAM_TAMPERING'
        });
      }

      // Security Integrity Check: Reject if client passed a raw amount parameter that contradicts the authoritative plan price
      if (reqAmount !== null && !isNaN(reqAmount) && Math.abs(reqAmount - amount) > 0.01) {
        console.warn(`[SECURITY ALERT] Parameter tampering attempt! Client amount: ${reqAmount} does not match authoritative plan price: ${amount}`);
        return res.status(400).json({
          success: false,
          message: 'Request amount does not match selected product tier. Transaction rejected.',
          errorCode: 'ERR_PARAM_TAMPERING'
        });
      }
    }

    // Check offer timer expiration status: Reject ₹499 offer price requests after expiration
    if (isExpired && amount === offerPrice) {
      console.warn(`[SECURITY ALERT] Expired offer price ₹${offerPrice} requested after expiration from email: ${email}`);
      return res.status(400).json({
        success: false,
        message: `The ₹${offerPrice} introductory offer has expired. Please select regular price (₹${regularPrice}) or audit price (₹${auditPrice}).`,
        errorCode: 'ERR_OFFER_EXPIRED'
      });
    }

    // Generate unique order ID (must be alphanumeric, no special chars, < 21 chars)
    const randomSuffix = Math.floor(100 + Math.random() * 900);
    const orderId = `FOK${Date.now()}${randomSuffix}`.slice(0, 20);

    const appBaseUrl = process.env.APP_BASE_URL || `${req.protocol}://${req.get('host')}`;
    const returnUrl = buildGatewayReturnUrl(appBaseUrl);

    const config = getHdfcConfig();
    const customerId = buildCustomerId({ email, phone: cleanPhone });

    // Extract marketing & traffic attribution
    const sanitizeAttr = (v, len = 255) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, len) : null);
    const attr = (typeof attribution === 'object' && attribution !== null) ? attribution : {};

    const utmSource = sanitizeAttr(attr.utm_source || attr.utmSource || req.body.utm_source);
    const utmMedium = sanitizeAttr(attr.utm_medium || attr.utmMedium || req.body.utm_medium);
    const utmCampaign = sanitizeAttr(attr.utm_campaign || attr.utmCampaign || req.body.utm_campaign);
    const utmContent = sanitizeAttr(attr.utm_content || attr.utmContent || req.body.utm_content);
    const utmTerm = sanitizeAttr(attr.utm_term || attr.utmTerm || req.body.utm_term);
    const fbclid = sanitizeAttr(attr.fbclid || req.body.fbclid, 500);
    const referrerUrl = sanitizeAttr(attr.referrer_url || attr.referrerUrl || req.body.referrer_url, 1000);
    const landingPage = sanitizeAttr(attr.landing_page || attr.landingPage || req.body.landing_page, 1000);

    let trafficSource = sanitizeAttr(attr.traffic_source || attr.trafficSource || req.body.traffic_source);
    if (!trafficSource || trafficSource === 'Direct') {
      const isPaid = /^(meta_ad|cpc|paid|paid_social|ad|ads|sponsored|facebook_ad|instagram_ad)$/i.test(utmMedium || '');
      const isOrganicMedium = /^(bio|organic|story|reels|profile|dm|post)$/i.test(utmMedium || '');
      const isMetaSource = /^(meta|instagram|facebook|ig|fb)$/i.test(utmSource || '');
      const refLower = (referrerUrl || '').toLowerCase();

      if ((isMetaSource && isPaid) || (fbclid && !isOrganicMedium)) {
        trafficSource = (utmSource === 'instagram' || refLower.includes('instagram')) ? 'Meta Ads (Instagram)' : 'Meta Ads';
      } else if (utmSource === 'instagram' || utmSource === 'ig' || refLower.includes('instagram.com')) {
        trafficSource = utmMedium === 'bio' ? 'Instagram Bio' : 'Instagram Organic';
      } else if (utmSource === 'facebook' || utmSource === 'fb' || refLower.includes('facebook.com')) {
        trafficSource = 'Facebook Organic';
      } else if (utmSource === 'google' && isPaid) {
        trafficSource = 'Google Ads';
      } else if (utmSource === 'google' || refLower.includes('google.')) {
        trafficSource = 'Google Search';
      } else if (referrerUrl) {
        try {
          const u = new URL(referrerUrl);
          trafficSource = `Referral: ${u.hostname.replace(/^www\./, '')}`;
        } catch (e) {
          trafficSource = 'Referral';
        }
      } else {
        trafficSource = trafficSource || 'Direct';
      }
    }

    // Store pending order details
    const orderData = {
      orderId,
      customerName: name,
      customerEmail: email,
      customerPhone: cleanPhone,
      customerCountry: country || null,
      customerState: state || null,
      customerDistrict: district || null,
      customerId,
      amount,
      currency: 'INR',
      status: 'PENDING',
      trafficSource,
      utmSource,
      utmMedium,
      utmCampaign,
      utmContent,
      utmTerm,
      fbclid,
      referrerUrl,
      landingPage,
      createdAt: new Date().toISOString()
    };
    await saveOrder(orderData);

    console.log(`[HDFC Gateway] Creating order ${orderId} for ${name} (${amount} INR)`);

    // Check if real API credentials are set or fallback to Interactive Mock Gateway
    const isMockMode = config.merchantId.includes('TEST') || config.apiKey.includes('test_api_key');

    if (isMockMode) {
      console.log(`[HDFC Gateway] Running in Mock/Sandbox Mode for order ${orderId}`);
      
      const mockCheckoutUrl = `${appBaseUrl}/payment-status.html?mock_checkout=1&order_id=${orderId}&amount=${amount}&name=${encodeURIComponent(name)}&email=${encodeURIComponent(email)}&phone=${encodeURIComponent(cleanPhone)}`;

      return res.json({
        success: true,
        orderId,
        amount,
        currency: 'INR',
        paymentUrl: mockCheckoutUrl,
        isMock: true
      });
    }

    // Official HDFC SmartGateway Session API Payload & Headers
    const paymentPageClientId = config.isSandbox 
      ? 'hdfcmaster' 
      : (process.env.HDFC_CLIENT_ID && process.env.HDFC_CLIENT_ID !== 'hdfcmaster' ? process.env.HDFC_CLIENT_ID : config.merchantId);

    const payload = {
      order_id: orderId,
      amount: amount.toFixed(2),
      currency: 'INR',
      customer_id: customerId,
      customer_email: email,
      customer_phone: cleanPhone,
      customer_name: name,
      first_name: name.split(' ')[0] || name,
      payment_page_client_id: paymentPageClientId,
      action: 'paymentPage',
      return_url: returnUrl,
      description: 'FOK Academy Amazon Seller Masterclass Course Enrollment'
    };

    // Basic Auth header using HDFC API key (Base64 encoding without trailing colon as per HDFC spec)
    const rawApiKey = (config.apiKey || '').trim();
    const base64ApiKey = Buffer.from(rawApiKey).toString('base64');
    const authHeader = rawApiKey.startsWith('Basic ') ? rawApiKey : `Basic ${base64ApiKey}`;

    const headers = {
      'x-merchantid': config.merchantId,
      'x-customerid': customerId,
      'Authorization': authHeader,
      'Content-Type': 'application/json'
    };

    console.log(`[HDFC Session Request] BaseURL: ${config.baseUrl}/session, OrderID: ${orderId}, Merchant: ${config.merchantId}, ClientID: ${paymentPageClientId}`);

    const response = await axios.post(`${config.baseUrl}/session`, payload, {
      headers,
      timeout: 10000
    });

    console.log('[HDFC Session Response]:', JSON.stringify(response.data, null, 2));

    if (response.data && (response.data.payment_links?.web || response.data.payment_url || response.data.payment_links)) {
      const paymentUrl = typeof response.data.payment_links === 'string' 
        ? response.data.payment_links 
        : (response.data.payment_links?.web || response.data.payment_url);

      console.log('[HDFC Checkout URL]:', paymentUrl);

      const persistedOrder = await getStoredOrder(orderId) || orderData;
      persistedOrder.gatewayResponse = response.data;
      persistedOrder.hdfcOrderRef = response.data.id || persistedOrder.hdfcOrderRef;
      await saveOrder(persistedOrder);

      return res.json({
        success: true,
        orderId,
        amount,
        currency: 'INR',
        paymentUrl,
        sessionData: response.data
      });
    } else {
      throw new Error(response.data?.error_message || 'Invalid session response structure from HDFC SmartGateway');
    }

  } catch (error) {
    const errorDetails = error.response?.data || error.message;
    console.error('[HDFC Gateway Session Error]:', JSON.stringify(errorDetails));

    const errorMessage = error.response?.data?.error_message 
      || error.response?.data?.message 
      || (typeof error.response?.data === 'string' ? error.response.data : null)
      || error.message 
      || 'Payment session creation failed.';

    return res.status(500).json({
      success: false,
      message: errorMessage,
      error: errorDetails
    });
  }
});

/**
 * Helper: Query HDFC SmartGateway Server-to-Server (S2S) Status API and sync order state in DB
 */
const syncOrderWithHdfc = async (orderId, options = {}) => {
  const { source = 'status_api' } = options;
  if (!orderId) {
    return { success: false, message: 'orderId is required' };
  }

  let order = await getStoredOrder(orderId);
  const config = getHdfcConfig();

  // If local mock credentials, cannot query real bank gateway
  if (!config.merchantId || config.merchantId.includes('FOK_MERCHANT_TEST')) {
    return { success: false, message: 'Gateway configured in mock/test mode; S2S query skipped.', order };
  }

  try {
    const rawApiKey = (config.apiKey || '').trim();
    const base64ApiKey = Buffer.from(rawApiKey).toString('base64');
    const authHeader = rawApiKey.startsWith('Basic ') ? rawApiKey : `Basic ${base64ApiKey}`;
    const customerId = order?.customerId || `cust${(order?.customerPhone || '').replace(/\D/g, '') || '0000000000'}`;

    console.log(`[HDFC Gateway Status Request] Fetching status for order ${orderId} from: ${config.baseUrl}/orders/${orderId}`);

    const hdfcRes = await axios.get(`${config.baseUrl}/orders/${orderId}`, {
      headers: {
        'x-merchantid': config.merchantId,
        'x-customerid': customerId,
        'Authorization': authHeader,
        'Content-Type': 'application/json'
      },
      timeout: 8000
    });

    console.log(`[HDFC Gateway Status Response] Order ${orderId}:`, JSON.stringify(hdfcRes.data, null, 2));

    if (hdfcRes.data && hdfcRes.data.status) {
      if (!order) {
        order = {
          orderId: hdfcRes.data.order_id || orderId,
          amount: parseFloat(hdfcRes.data.amount || 0),
          currency: hdfcRes.data.currency || 'INR',
          customerName: hdfcRes.data.customer_name || 'Customer',
          createdAt: new Date().toISOString()
        };
      }

      const hdfcStatus = String(hdfcRes.data.status).toUpperCase();
      const paidAmount = parseFloat(hdfcRes.data.amount || 0);
      const expectedAmount = parseFloat(order.amount || 0);

      order.currency = hdfcRes.data.currency || order.currency || 'INR';
      order.customerName = hdfcRes.data.customer_name || order.customerName || '';
      order.customerEmail = hdfcRes.data.customer_email || order.customerEmail || '';
      order.customerPhone = hdfcRes.data.customer_phone || order.customerPhone || '';
      order.transactionId = hdfcRes.data.txn_id || order.transactionId || '';
      order.paymentMethodType =
        hdfcRes.data.payment_method_type ||
        hdfcRes.data.payment_method ||
        hdfcRes.data.method ||
        order.paymentMethodType ||
        '';
      order.hdfcDetails = hdfcRes.data;

      const isPaid = ['CHARGED', 'SUCCESS', 'COMPLETED'].includes(hdfcStatus);

      // Cross-verify gateway paid amount with server expected order amount to catch parameter tampering
      if (expectedAmount > 0 && paidAmount > 0 && Math.abs(paidAmount - expectedAmount) > 0.01) {
        console.error(`[SECURITY ALERT] Payment amount mismatch for order ${orderId}! Server Expected: ${expectedAmount}, Gateway Paid: ${paidAmount}`);
        order.status = 'AMOUNT_MISMATCH';
        order.verified = false;
        order.verificationSource = `${source}_mismatch`;
      } else {
        order.status = hdfcStatus;
        order.verified = isPaid && Boolean(order.transactionId || hdfcRes.data.txn_id);
        order.verificationSource = source;
        if (isPaid && !order.paidAt) {
          order.paidAt = hdfcRes.data.txn_time || hdfcRes.data.payment_time || new Date().toISOString();
        }
      }

      order.updatedAt = new Date().toISOString();
      const saved = await saveOrder(order);
      console.log(`[HDFC Status API S2S] Order ${orderId} status: ${order.status}, verified: ${order.verified}`);
      return { success: true, order: saved || order, hdfcStatus, isPaid };
    }

    return { success: false, message: 'Invalid response from gateway', order };
  } catch (hdfcErr) {
    const errMsg = hdfcErr.response?.data?.error_message || hdfcErr.response?.data?.message || hdfcErr.message;
    console.warn(`[HDFC Status Check Notice] Order ${orderId}:`, hdfcErr.response?.data || hdfcErr.message);
    return { success: false, message: errMsg, order };
  }
};

/**
 * 2. GET /api/verify-payment
 * Verifies order status by checking internal DB or calling HDFC SmartGateway Status API S2S
 */
app.get('/api/verify-payment', async (req, res) => {
  try {
    const { order_id, mock_action } = req.query;

    console.log(`[ORDER STATUS API REQUEST] order_id: ${order_id}, mock_action: ${mock_action || 'none'}`);

    if (!order_id) {
      return res.status(400).json({ success: false, message: 'order_id parameter is required.' });
    }

    let order = await getStoredOrder(order_id);

    // Handle explicit mock action triggers for local & demo testing
    if (mock_action) {
      if (!order) {
        order = {
          orderId: order_id,
          amount: parseFloat(process.env.TEST_PRICE || process.env.OFFER_PRICE || '499'),
          currency: 'INR',
          customerName: 'Student'
        };
      }
      const upperAction = String(mock_action).toUpperCase();
      if (upperAction === 'SUCCESS' || upperAction === 'CHARGED') {
        order.status = 'CHARGED';
        order.verified = true;
        order.transactionId = order.transactionId || `TXN_HDFC_${Date.now()}`;
        order.paidAt = new Date().toISOString();
        order.verificationSource = 'mock_success';
      } else if (upperAction === 'FAILURE' || upperAction === 'FAILED') {
        order.status = 'FAILED';
        order.verified = false;
        order.verificationSource = 'mock_failure';
      } else if (['CANCELLED', 'CANCEL', 'USER_DROPPED', 'ABORTED'].includes(upperAction)) {
        order.status = 'CANCELLED';
        order.verified = false;
        order.verificationSource = 'mock_cancelled';
      }
      await saveOrder(order);
    }

    if (order && !order.orderId) {
      order.orderId = order_id;
    }

    const config = getHdfcConfig();

    // Query HDFC SmartGateway S2S API if real API credentials are present
    if (!mock_action && config.merchantId && !config.merchantId.includes('FOK_MERCHANT_TEST')) {
      const syncResult = await syncOrderWithHdfc(order_id, { source: 'status_api' });
      if (syncResult && syncResult.order) {
        order = syncResult.order;
      }
    }

    if (!order) {
      order = {
        orderId: order_id,
        amount: 0,
        status: 'PENDING',
        verified: false,
        verificationSource: 'unknown'
      };
    }

    // Ensure verified flag strictly matches CHARGED or SUCCESS status
    order.verified = ['CHARGED', 'SUCCESS', 'COMPLETED'].includes(String(order.status).toUpperCase()) && Boolean(order.verified !== false);
    await saveOrder(order);

    // Send automatic confirmation / payment-assistance email via Resend
    await maybeSendOrderEmail(order);

    const batch = await getBatchSettings();
    const responsePayload = {
      success: true,
      order,
      whatsappLink: batch?.whatsappLink || DEFAULT_BATCH_SETTINGS.whatsappLink
    };
    console.log('[ORDER STATUS API RESPONSE]:', JSON.stringify(responsePayload, null, 2));

    return res.json(responsePayload);

  } catch (error) {
    console.error('[Verify Payment Error]:', error.message);
    return res.status(500).json({ success: false, message: 'Verification error' });
  }
});

/**
 * 3. ALL /api/payment-webhook & /payment-webhook
 * HDFC SmartGateway Webhook Endpoint to handle asynchronous transaction updates
 */
app.all(['/api/payment-webhook', '/payment-webhook'], async (req, res) => {
  if (req.method === 'GET' || req.method === 'HEAD') {
    return res.status(200).json({ status: 'OK', message: 'HDFC Payment Webhook endpoint is active and listening.' });
  }

  try {
    const payload = req.body || {};
    console.log('[HDFC Webhook Received]:', JSON.stringify(payload, null, 2));

    const config = getHdfcConfig();
    const signature = req.headers['x-juspay-signature'] || req.headers['x-hdfc-signature'];

    // Webhook signature verification if secret is provided and signature header sent
    if (signature && config.responseSecret) {
      const calculatedSignature = crypto
        .createHmac('sha256', config.responseSecret)
        .update(JSON.stringify(payload))
        .digest('hex');

      if (signature !== calculatedSignature) {
        console.warn(`[WEBHOOK SIGNATURE MISMATCH]: Expected: ${calculatedSignature}, Received: ${signature}`);
      }
    }

    // Juspay/HDFC sends order details nested under content.order, order, data.order, or flat at root
    const orderObj = payload.content?.order || payload.order || payload.data?.order || payload.data || payload;
    const order_id = orderObj.order_id || orderObj.orderId || payload.order_id || payload.orderId;
    const status = orderObj.status || payload.status;
    const txn_id = orderObj.txn_id || orderObj.transaction_id || payload.txn_id;
    const amount = parseFloat(orderObj.amount || payload.amount || 0);

    console.log(`[HDFC Webhook Parsed] order_id: ${order_id}, status: ${status}, txn_id: ${txn_id}`);

    if (order_id) {
      // 1. Primary: Re-verify directly with HDFC S2S API for authoritative source of truth
      const syncResult = await syncOrderWithHdfc(order_id, { source: 'webhook' });
      if (syncResult && syncResult.success) {
        console.log(`[HDFC Webhook S2S Success] Order ${order_id} verified as ${syncResult.order.status}`);
        await maybeSendOrderEmail(syncResult.order);
        return res.status(200).json({ status: 'OK', synced: true, order_id });
      }

      // 2. Fallback: If S2S API call failed or gateway unreachable, update using webhook payload directly
      let order = await getStoredOrder(order_id);
      if (order) {
        const expectedAmount = parseFloat(order.amount || 0);
        order.transactionId = txn_id || order.transactionId || `TXN_${Date.now()}`;
        order.paymentMethodType =
          orderObj.payment_method_type ||
          orderObj.payment_method ||
          orderObj.method ||
          order.paymentMethodType ||
          '';
        order.hdfcDetails = payload;
        order.verificationSource = 'webhook';
        order.updatedAt = new Date().toISOString();

        if (expectedAmount > 0 && amount > 0 && Math.abs(amount - expectedAmount) > 0.01) {
          console.error(`[SECURITY ALERT] Webhook amount mismatch for order ${order_id}! Expected: ${expectedAmount}, Webhook Amount: ${amount}`);
          order.status = 'AMOUNT_MISMATCH';
          order.verified = false;
        } else {
          const normStatus = String(status || '').toUpperCase();
          const isCharged = ['CHARGED', 'SUCCESS', 'COMPLETED'].includes(normStatus);
          order.status = normStatus || (isCharged ? 'CHARGED' : 'PENDING');
          order.verified = isCharged;
          if (isCharged && !order.paidAt) {
            order.paidAt = new Date().toISOString();
          }
        }
        await saveOrder(order);
        await maybeSendOrderEmail(order);
        console.log(`[HDFC Webhook Fallback OK] Order ${order_id} updated to ${order.status}`);
      }
    }

    // Acknowledge receipt to HDFC SmartGateway
    return res.status(200).json({ status: 'OK', order_id: order_id || null });
  } catch (error) {
    console.error('[HDFC Webhook Error]:', error.message);
    return res.status(500).json({ status: 'ERROR', message: error.message });
  }
});

app.post('/api/admin/login', async (req, res) => {
  try {
    if (!isSupabaseAuthConfigured()) {
      return res.status(500).json({ success: false, message: 'Supabase Auth is not configured.' });
    }

    const { email, password } = req.body;
    if (!email || !password) {
      return res.status(400).json({ success: false, message: 'Email and password are required.' });
    }

    const response = await axios.post(
      `${supabaseAuthUrl('/token')}?grant_type=password`,
      { email, password },
      {
        headers: supabaseAuthHeaders(),
        timeout: 10000
      }
    );

    if (!response.data?.access_token || !response.data?.user) {
      return res.status(401).json({ success: false, message: 'Invalid admin login.' });
    }

    setAdminCookie(res, response.data.access_token);

    return res.json({
      success: true,
      user: {
        id: response.data.user.id,
        email: response.data.user.email
      }
    });
  } catch (error) {
    console.error('[Admin Login Error]:', error.response?.data || error.message);
    return res.status(401).json({
      success: false,
      message: error.response?.data?.msg || error.response?.data?.message || 'Unable to sign in.'
    });
  }
});

app.get('/api/admin/me', async (req, res) => {
  const user = await getAdminUserFromRequest(req);

  if (!user) {
    return res.status(401).json({ success: false, message: 'Unauthorized' });
  }

  return res.json({
    success: true,
    user: {
      id: user.id,
      email: user.email
    }
  });
});

app.post('/api/admin/logout', async (req, res) => {
  clearAdminCookie(res);
  return res.json({ success: true });
});

app.get('/api/admin/orders', async (req, res) => {
  try {
    const user = await getAdminUserFromRequest(req);

    if (!user) {
      return res.status(401).json({ success: false, message: 'Unauthorized' });
    }

    if (!isSupabaseConfigured()) {
      return res.status(500).json({ success: false, message: 'Supabase storage is not configured.' });
    }

    const limit = Math.min(parseInt(req.query.limit, 10) || 500, 5000);
    let ordersList = [];

    try {
      // Query orders including customer location details and marketing attribution
      const fullColumns = 'order_id,customer_name,customer_email,customer_phone,customer_country,customer_state,customer_district,traffic_source,utm_source,utm_medium,utm_campaign,utm_content,utm_term,fbclid,referrer_url,landing_page,amount,currency,status,transaction_id,payment_method_type,verified,verification_source,created_at,updated_at,paid_at';
      const response = await axios.get(
        `${supabaseTableUrl()}?select=${fullColumns}&order=created_at.desc&limit=${limit}`,
        {
          headers: supabaseHeaders(),
          timeout: 10000
        }
      );
      ordersList = response.data || [];
    } catch (dbErr) {
      // Graceful fallback if attribution or location columns are not yet in Supabase schema
      const errMsg = dbErr.response?.data?.message || '';
      if (errMsg.includes('traffic_source') || errMsg.includes('customer_country') || dbErr.response?.data?.code === '42703') {
        try {
          const fallbackRes = await axios.get(
            `${supabaseTableUrl()}?select=order_id,customer_name,customer_email,customer_phone,customer_country,customer_state,customer_district,amount,currency,status,transaction_id,payment_method_type,verified,verification_source,created_at,updated_at,paid_at&order=created_at.desc&limit=${limit}`,
            { headers: supabaseHeaders(), timeout: 10000 }
          );
          ordersList = fallbackRes.data || [];
        } catch (fbErr2) {
          const fallbackRes2 = await axios.get(
            `${supabaseTableUrl()}?select=order_id,customer_name,customer_email,customer_phone,amount,currency,status,transaction_id,payment_method_type,verified,verification_source,created_at,updated_at,paid_at&order=created_at.desc&limit=${limit}`,
            { headers: supabaseHeaders(), timeout: 10000 }
          );
          ordersList = fallbackRes2.data || [];
        }
      } else {
        throw dbErr;
      }
    }

    return res.json({
      success: true,
      user: {
        id: user.id,
        email: user.email
      },
      orders: ordersList
    });
  } catch (error) {
    console.error('[Admin Orders Error]:', error.response?.data || error.message);
    return res.status(500).json({
      success: false,
      message: 'Unable to load admin orders.'
    });
  }
});

/**
 * POST /api/admin/sync-order
 * Admin endpoint to verify and sync a single order directly with HDFC SmartGateway
 */
app.post('/api/admin/sync-order', async (req, res) => {
  try {
    const user = await getAdminUserFromRequest(req);
    if (!user) {
      return res.status(401).json({ success: false, message: 'Unauthorized' });
    }

    const { orderId } = req.body;
    if (!orderId) {
      return res.status(400).json({ success: false, message: 'orderId is required.' });
    }

    console.log(`[Admin Order Sync] Admin ${user.email} triggered sync for order: ${orderId}`);
    const result = await syncOrderWithHdfc(orderId, { source: 'status_api' });

    if (!result.success) {
      return res.status(400).json({
        success: false,
        message: result.message || 'Could not verify status with HDFC SmartGateway.',
        order: result.order
      });
    }

    await maybeSendOrderEmail(result.order);

    return res.json({
      success: true,
      message: `Order ${orderId} updated to ${result.order.status}.`,
      order: result.order
    });
  } catch (error) {
    console.error('[Admin Sync Order Error]:', error.message);
    return res.status(500).json({ success: false, message: error.message || 'Order sync failed.' });
  }
});

/**
 * POST /api/admin/sync-pending
 * Admin endpoint to batch-sync recent pending orders with HDFC SmartGateway
 */
app.post('/api/admin/sync-pending', async (req, res) => {
  try {
    const user = await getAdminUserFromRequest(req);
    if (!user) {
      return res.status(401).json({ success: false, message: 'Unauthorized' });
    }

    if (!isSupabaseConfigured()) {
      return res.status(500).json({ success: false, message: 'Supabase storage is not configured.' });
    }

    const limit = Math.min(parseInt(req.body.limit, 10) || 50, 100);
    const response = await axios.get(
      `${supabaseTableUrl()}?status=eq.PENDING&order=created_at.desc&limit=${limit}`,
      { headers: supabaseHeaders(), timeout: 10000 }
    );

    const pendingOrders = response.data || [];
    console.log(`[Admin Sync Pending] Processing ${pendingOrders.length} pending orders...`);

    let checkedCount = 0;
    let updatedPaidCount = 0;
    let updatedOtherCount = 0;
    const updatedList = [];

    for (const row of pendingOrders) {
      const orderId = row.order_id;
      if (!orderId) continue;

      try {
        const syncRes = await syncOrderWithHdfc(orderId, { source: 'status_api' });
        checkedCount++;
        if (syncRes.success && syncRes.order) {
          const finalStatus = String(syncRes.order.status || '').toUpperCase();
          if (['CHARGED', 'SUCCESS', 'COMPLETED'].includes(finalStatus)) {
            updatedPaidCount++;
            updatedList.push({ orderId, status: finalStatus });
          } else if (finalStatus !== 'PENDING') {
            updatedOtherCount++;
            updatedList.push({ orderId, status: finalStatus });
          }
        }
      } catch (err) {
        console.warn(`[Sync Pending] Order ${orderId} skip:`, err.message);
      }
    }

    return res.json({
      success: true,
      message: `Checked ${checkedCount} pending orders: ${updatedPaidCount} marked as PAID, ${updatedOtherCount} updated to failed/cancelled.`,
      checkedCount,
      updatedPaidCount,
      updatedOtherCount,
      updatedList
    });
  } catch (error) {
    console.error('[Admin Sync Pending Error]:', error.message);
    return res.status(500).json({ success: false, message: error.message || 'Bulk sync failed.' });
  }
});

/**
 * GET /api/batch-dates
 * Public endpoint returning current workshop batch schedule
 */
app.get('/api/batch-dates', async (req, res) => {
  try {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
    res.setHeader('Pragma', 'no-cache');
    res.setHeader('Expires', '0');
    const batch = await getBatchSettings();
    return res.json({
      success: true,
      batch
    });
  } catch (error) {
    return res.status(500).json({
      success: false,
      message: 'Unable to fetch batch dates'
    });
  }
});

/**
 * POST /api/admin/batch-dates
 * Authenticated admin endpoint to update current workshop batch schedule
 */
app.post('/api/admin/batch-dates', async (req, res) => {
  try {
    const user = await getAdminUserFromRequest(req);
    if (!user) {
      return res.status(401).json({ success: false, message: 'Unauthorized' });
    }

    const { dates, month, timing, mode, seatsText, status, whatsappLink } = req.body;
    if (!dates || !month) {
      return res.status(400).json({ success: false, message: 'Batch dates and month are required.' });
    }

    const updated = await saveBatchSettings({
      dates: String(dates).trim(),
      month: String(month).trim(),
      timing: String(timing || '7:00 PM - 9:00 PM IST').trim(),
      mode: String(mode || 'Live on Zoom').trim(),
      seatsText: String(seatsText || 'Seats filling fast! Reserve yours today.').trim(),
      status: String(status || 'Enrollment Open').trim(),
      whatsappLink: String(whatsappLink || '').trim() || DEFAULT_BATCH_SETTINGS.whatsappLink
    });

    console.log('[Admin Batch Updated]:', updated);
    return res.json({
      success: true,
      message: 'Batch details updated successfully.',
      batch: updated
    });
  } catch (error) {
    console.error('[Admin Batch Error]:', error.message);
    return res.status(503).json({
      success: false,
      message: error.message || 'Failed to update batch dates.'
    });
  }
});

/**
 * GET /api/admin/email-settings
 * Authenticated admin endpoint returning current auto-email templates, defaults, batch context, and Resend status
 */
app.get('/api/admin/email-settings', async (req, res) => {
  try {
    const user = await getAdminUserFromRequest(req);
    if (!user) {
      return res.status(401).json({ success: false, message: 'Unauthorized' });
    }

    const [settings, batch] = await Promise.all([getEmailSettings(), getBatchSettings()]);
    const resend = getResendConfig();

    return res.json({
      success: true,
      settings,
      defaults: DEFAULT_EMAIL_SETTINGS,
      batch,
      resend: {
        configured: resend.configured,
        apiKeyConfigured: Boolean(resend.apiKey),
        fromEmailConfigured: Boolean(resend.fromEmail),
        fromEmail: resend.fromEmail || ''
      }
    });
  } catch (error) {
    console.error('[Admin Get Email Settings Error]:', error.message);
    return res.status(500).json({
      success: false,
      message: 'Unable to load email settings.'
    });
  }
});

/**
 * POST /api/admin/email-settings
 * Authenticated admin endpoint to update auto-email subject/body templates
 */
app.post('/api/admin/email-settings', async (req, res) => {
  try {
    const user = await getAdminUserFromRequest(req);
    if (!user) {
      return res.status(401).json({ success: false, message: 'Unauthorized' });
    }

    const {
      successEnabled,
      failureEnabled,
      whatsappSupportLink,
      successSubject,
      successBody,
      failureSubject,
      failureBody
    } = req.body || {};

    if (!String(successSubject || '').trim() || !String(successBody || '').trim()) {
      return res.status(400).json({
        success: false,
        message: 'Success email subject and body are required.'
      });
    }

    if (!String(failureSubject || '').trim() || !String(failureBody || '').trim()) {
      return res.status(400).json({
        success: false,
        message: 'Failure email subject and body are required.'
      });
    }

    const updated = await saveEmailSettings({
      successEnabled: successEnabled !== false,
      failureEnabled: failureEnabled !== false,
      whatsappSupportLink: String(whatsappSupportLink || '').trim() || DEFAULT_WHATSAPP_SUPPORT_LINK,
      successSubject: String(successSubject).trim(),
      successBody: String(successBody).replace(/\r\n/g, '\n').trim(),
      failureSubject: String(failureSubject).trim(),
      failureBody: String(failureBody).replace(/\r\n/g, '\n').trim()
    });

    console.log('[Admin Email Settings Updated]');
    return res.json({
      success: true,
      message: 'Email settings updated successfully.',
      settings: updated
    });
  } catch (error) {
    console.error('[Admin Save Email Settings Error]:', error.message);
    return res.status(503).json({
      success: false,
      message: error.message || 'Failed to update email settings.'
    });
  }
});

/**
 * POST /api/admin/test-email
 * Authenticated admin endpoint to send a test email using the current or draft template via Resend
 */
app.post('/api/admin/test-email', async (req, res) => {
  try {
    const user = await getAdminUserFromRequest(req);
    if (!user) {
      return res.status(401).json({ success: false, message: 'Unauthorized' });
    }

    const { type = 'SUCCESS', toEmail, sampleName, draftSettings } = req.body || {};
    const normalizedType = String(type).toUpperCase() === 'FAILURE' ? 'FAILURE' : 'SUCCESS';
    const targetEmail = String(toEmail || user.email || '').trim();

    if (!targetEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(targetEmail)) {
      return res.status(400).json({ success: false, message: 'Please enter a valid recipient email address.' });
    }

    const resend = getResendConfig();
    if (!resend.configured) {
      return res.status(400).json({
        success: false,
        message: 'RESEND_API_KEY and RESEND_FROM_EMAIL must be configured in .env before sending test emails.'
      });
    }

    const [savedSettings, batch] = await Promise.all([getEmailSettings(), getBatchSettings()]);
    const effectiveSettings = draftSettings && typeof draftSettings === 'object'
      ? { ...savedSettings, ...draftSettings }
      : savedSettings;

    const sampleOrder = {
      orderId: 'FOKTEST123456',
      customerName: String(sampleName || 'Alex Kumar').trim() || 'Participant',
      customerEmail: targetEmail,
      amount: 499
    };

    const { subject, html, text } = renderEmailContent({
      type: normalizedType,
      order: sampleOrder,
      batch,
      emailSettings: effectiveSettings
    });

    const result = await sendResendEmail({
      to: targetEmail,
      subject: `[TEST] ${subject}`,
      html,
      text
    });

    if (!result.sent) {
      return res.status(400).json({
        success: false,
        message: result.reason || 'Test email could not be sent.'
      });
    }

    return res.json({
      success: true,
      message: `Test ${normalizedType.toLowerCase()} email sent to ${targetEmail}.`,
      id: result.id
    });
  } catch (error) {
    const resendError = error.response?.data?.message || error.response?.data?.error || error.message;
    console.error('[Admin Test Email Error]:', error.response?.data || error.message);
    return res.status(502).json({
      success: false,
      message: `Resend API error: ${resendError}`
    });
  }
});

// Accept HDFC/Juspay browser returns, then redirect to the user-facing status page.
app.all('/api/payment-return', async (req, res) => {
  const body = req.body || {};
  const query = req.query || {};
  const orderId = body.order_id || body.orderId || query.order_id || query.orderId;
  const rawStatus = body.status || body.order_status || body.txn_status || body.status_id || query.status || query.order_status || query.txn_status || query.status_id;
  const txnId = body.txn_id || body.transaction_id || query.txn_id || query.transaction_id;

  if (orderId) {
    let order = await getStoredOrder(orderId);
    if (order && rawStatus) {
      const normStatus = String(rawStatus).toUpperCase();
      if (['CHARGED', 'SUCCESS', 'COMPLETED'].includes(normStatus)) {
        order.status = 'CHARGED';
        order.verified = true;
      } else if (['CANCELLED', 'USER_DROPPED', 'ABORTED', 'CANCEL', 'EXPIRED'].includes(normStatus)) {
        order.status = 'CANCELLED';
        order.verified = false;
      } else if (['FAILED', 'DECLINED', 'REJECTED', 'AUTHENTICATION_FAILED', 'FAILURE'].includes(normStatus)) {
        order.status = 'FAILED';
        order.verified = false;
      } else {
        order.status = normStatus;
        order.verified = false;
      }
      if (txnId) order.transactionId = txnId;
      await saveOrder(order);
    }

    const statusParam = rawStatus ? `&status=${encodeURIComponent(rawStatus)}` : '';
    return res.redirect(`/payment-status.html?order_id=${encodeURIComponent(orderId)}${statusParam}`);
  }

  return res.redirect('/payment-status.html');
});

// Handle direct HTTP POST and GET redirects to payment-status.html from HDFC SmartGateway
// for backward compatibility with older RETURN_URL values.
app.all('/payment-status.html', async (req, res) => {
  if (req.method === 'POST') {
    const body = req.body || {};
    const query = req.query || {};
    const orderId = body.order_id || body.orderId || query.order_id || query.orderId;
    const rawStatus = body.status || body.order_status || body.txn_status || body.status_id || query.status || query.order_status || query.txn_status || query.status_id;

    if (orderId) {
      let order = await getStoredOrder(orderId);
      if (order && rawStatus) {
        const normStatus = String(rawStatus).toUpperCase();
        if (['CHARGED', 'SUCCESS', 'COMPLETED'].includes(normStatus)) {
          order.status = 'CHARGED';
          order.verified = true;
        } else if (['CANCELLED', 'USER_DROPPED', 'ABORTED', 'CANCEL', 'EXPIRED'].includes(normStatus)) {
          order.status = 'CANCELLED';
          order.verified = false;
        } else if (['FAILED', 'DECLINED', 'REJECTED', 'AUTHENTICATION_FAILED', 'FAILURE'].includes(normStatus)) {
          order.status = 'FAILED';
          order.verified = false;
        }
        await saveOrder(order);
      }
      const statusParam = rawStatus ? `&status=${encodeURIComponent(rawStatus)}` : '';
      return res.redirect(`/payment-status.html?order_id=${encodeURIComponent(orderId)}${statusParam}`);
    }
  }
  res.sendFile(path.join(__dirname, 'public', 'payment-status.html'));
});

app.get('/admin-login', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'admin-login.html'));
});

app.get('/admin', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'admin.html'));
});

app.get('/admin-batch', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'admin-batch.html'));
});

app.get('/admin-email', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'admin-email.html'));
});

// Fallback route to serve main landing page
app.get('/', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

// Export app for Vercel serverless functions
module.exports = app;

// Start server locally when executed directly
if (require.main === module) {
  app.listen(PORT, () => {
    console.log(`==================================================`);
    console.log(`🚀 FOK Academy Server running on http://localhost:${PORT}`);
    console.log(`💳 HDFC SmartGateway Mode: ${process.env.HDFC_ENV || 'SANDBOX'}`);
    console.log(`==================================================`);
  });
}
