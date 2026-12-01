const axios = require('axios');

const DEFAULT_WHATSAPP_SUPPORT_LINK =
  'https://wa.me/918590916585?text=Hi%2C%20I%20have%20a%20query%20about%20the%20FOK%20Academy%20Amazon%20Seller%20Workshop.';

const DEFAULT_EMAIL_SETTINGS = {
  successEnabled: true,
  failureEnabled: true,
  whatsappSupportLink: DEFAULT_WHATSAPP_SUPPORT_LINK,
  successSubject: 'Enrollment Confirmed: 2-Day Amazon Seller Workshop ({{batch_title}})',
  successBody: [
    'Dear {{name}},',
    '',
    'Your payment has been successfully received, and your enrollment for the 2-Day Amazon Seller Workshop (Batch 12 - {{batch_title}}) is confirmed.',
    '',
    'Workshop Dates: {{batch_dates}}',
    'Time: {{batch_timing}}',
    'Mode: {{batch_mode}}',
    '',
    'Our team will contact you within 24 hours regarding WhatsApp group access.',
    '',
    'If you haven’t been added to the group or contacted by our team within 24 hours, please reach out to our support team using the link below.',
    '',
    'WhatsApp Support: [Message Our Team]({{whatsapp_support_link}})',
    '',
    'We look forward to seeing you at the workshop!',
    '',
    'Best Regards,',
    'Team FOK Academy',
    'www.fokacademy.com'
  ].join('\n'),
  failureSubject: 'Complete Your Enrollment: 2-Day Amazon Seller Workshop ({{batch_title}})',
  failureBody: [
    'Dear {{name}},',
    '',
    'We noticed that you may have experienced an issue while completing your payment for the 2-Day Amazon Seller Workshop (Batch 12 - {{batch_title}}).',
    '',
    'Did you face any difficulties during the payment process? If you need any assistance, our team is here to help.',
    '',
    'Need Payment Assistance?',
    '',
    'Connect with our support team through the WhatsApp link below. We’ll help you complete your enrollment.',
    '',
    'WhatsApp Support: [Message Our Team]({{whatsapp_support_link}})',
    '',
    'Workshop Details:',
    '',
    '* Dates: {{batch_dates}}',
    '* Time: {{batch_timing}}',
    '* Mode: {{batch_mode}}',
    '',
    'The workshop is approaching, so please complete your payment before the sessions begin to secure your participation.',
    '',
    'We look forward to helping you get started with your Amazon selling journey!',
    '',
    'Best Regards,',
    'Team FOK Academy',
    'www.fokacademy.com'
  ].join('\n'),
  updatedAt: new Date().toISOString()
};

const escapeHtml = (value = '') =>
  String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');

const sanitizeHttpUrl = (rawUrl = '') => {
  const trimmed = String(rawUrl).trim();
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  if (/^www\./i.test(trimmed)) return `https://${trimmed}`;
  return '';
};

const buildTemplateVariables = ({ order = {}, batch = {}, emailSettings = {} }) => {
  const customerName = String(order.customerName || '').trim() || 'Participant';
  const batchTitle = String(batch.month || '').trim() || 'Upcoming Batch';
  const batchDates = String(batch.dates || '').trim() || 'To be announced';
  const batchTiming = String(batch.timing || '').trim() || '7:30 PM – 9:00 PM IST';
  const batchMode = String(batch.mode || '').trim() || 'Live Online via Zoom';
  const whatsappSupportLink =
    String(emailSettings.whatsappSupportLink || '').trim() || DEFAULT_WHATSAPP_SUPPORT_LINK;
  const whatsappGroupLink = String(batch.whatsappLink || '').trim() || '';
  const orderId = String(order.orderId || '').trim();
  const amount = order.amount != null && order.amount !== '' ? String(order.amount) : '';

  return {
    name: customerName,
    student_name: customerName,
    participant_name: customerName,
    batch_title: batchTitle,
    batch_month: batchTitle,
    batch: batchTitle,
    batch_dates: batchDates,
    dates: batchDates,
    batch_timing: batchTiming,
    timing: batchTiming,
    time: batchTiming,
    batch_mode: batchMode,
    mode: batchMode,
    whatsapp_support_link: whatsappSupportLink,
    support_link: whatsappSupportLink,
    whatsapp_group_link: whatsappGroupLink,
    whatsapp_link: whatsappGroupLink,
    order_id: orderId,
    amount
  };
};

const interpolateTemplate = (template = '', variables = {}) =>
  String(template).replace(/\{\{\s*([a-zA-Z0-9_]+)\s*\}\}|\{\s*([a-zA-Z0-9_]+)\s*\}/g, (match, doubleKey, singleKey) => {
    const key = (doubleKey || singleKey || '').toLowerCase();
    if (Object.prototype.hasOwnProperty.call(variables, key)) {
      return variables[key];
    }
    return match;
  });

/**
 * Converts plain-text lines (with optional [label](url) links and * bullets)
 * into clean HTML fragments. Escapes all raw text first to prevent injection.
 */
const formatInlineHtml = (line) => {
  const tokens = [];
  const markdownLinkRegex = /\[([^\]]+)\]\(([^)]+)\)/g;

  let lastIndex = 0;
  let match;
  while ((match = markdownLinkRegex.exec(line)) !== null) {
    if (match.index > lastIndex) {
      tokens.push({ type: 'text', value: line.slice(lastIndex, match.index) });
    }
    const safeUrl = sanitizeHttpUrl(match[2]);
    if (safeUrl) {
      tokens.push({ type: 'link', label: match[1], url: safeUrl });
    } else {
      tokens.push({ type: 'text', value: match[0] });
    }
    lastIndex = match.index + match[0].length;
  }
  if (lastIndex < line.length) {
    tokens.push({ type: 'text', value: line.slice(lastIndex) });
  }

  return tokens
    .map((token) => {
      if (token.type === 'link') {
        const isWhatsApp = /wa\.me|whatsapp\.com/i.test(token.url);
        const color = isWhatsApp ? '#15803d' : '#1d4ed8';
        return `<a href="${escapeHtml(token.url)}" target="_blank" rel="noopener noreferrer" style="color:${color};font-weight:700;text-decoration:underline;">${escapeHtml(token.label)}</a>`;
      }

      const escaped = escapeHtml(token.value);
      return escaped.replace(/(https?:\/\/[^\s<]+|www\.fokacademy\.com)/gi, (urlMatch) => {
        const safeUrl = sanitizeHttpUrl(urlMatch);
        if (!safeUrl) return urlMatch;
        return `<a href="${escapeHtml(safeUrl)}" target="_blank" rel="noopener noreferrer" style="color:#1d4ed8;text-decoration:underline;">${urlMatch}</a>`;
      });
    })
    .join('');
};

const renderBodyHtml = (interpolatedBody) => {
  const blocks = String(interpolatedBody).replace(/\r\n/g, '\n').split(/\n{2,}/);
  const htmlParts = [];

  for (const rawBlock of blocks) {
    const lines = rawBlock.split('\n').map((l) => l.trimEnd());
    const nonEmptyLines = lines.filter((l) => l.trim() !== '');
    if (nonEmptyLines.length === 0) continue;

    // Group consecutive bullet lines vs normal lines inside the same block
    let i = 0;
    while (i < nonEmptyLines.length) {
      if (/^\*\s+/.test(nonEmptyLines[i])) {
        const listItems = [];
        while (i < nonEmptyLines.length && /^\*\s+/.test(nonEmptyLines[i])) {
          const itemText = nonEmptyLines[i].replace(/^\*\s+/, '');
          listItems.push(`<li style="margin:0 0 6px 0;">${formatInlineHtml(itemText)}</li>`);
          i++;
        }
        htmlParts.push(
          `<ul style="margin:0 0 16px 0;padding-left:20px;color:#1e293b;font-size:15px;line-height:1.65;">${listItems.join('')}</ul>`
        );
      } else {
        const paraLines = [];
        while (i < nonEmptyLines.length && !/^\*\s+/.test(nonEmptyLines[i])) {
          paraLines.push(formatInlineHtml(nonEmptyLines[i]));
          i++;
        }
        htmlParts.push(
          `<p style="margin:0 0 16px 0;color:#1e293b;font-size:15px;line-height:1.65;">${paraLines.join('<br />')}</p>`
        );
      }
    }
  }

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
</head>
<body style="margin:0;padding:0;background-color:#f4f1e8;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;">
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background-color:#f4f1e8;padding:28px 14px;">
    <tr>
      <td align="center">
        <table role="presentation" width="600" cellspacing="0" cellpadding="0" style="max-width:600px;width:100%;background-color:#ffffff;border-radius:16px;overflow:hidden;border:1px solid #e2e8f0;">
          <tr>
            <td style="background-color:#0e2135;padding:22px 28px;border-bottom:4px solid #e7a915;">
              <div style="font-size:20px;font-weight:800;letter-spacing:-0.02em;color:#ffffff;line-height:1.1;">FOK <span style="color:#e7a915;">ACADEMY</span></div>
              <div style="font-size:12px;color:#cbd5e1;margin-top:4px;">2-Day Amazon Seller Workshop</div>
            </td>
          </tr>
          <tr>
            <td style="padding:28px 28px 14px 28px;">
              ${htmlParts.join('\n              ')}
            </td>
          </tr>
          <tr>
            <td style="background-color:#f8fafc;padding:16px 28px;border-top:1px solid #e2e8f0;font-size:12px;color:#64748b;text-align:center;">
              © ${new Date().getFullYear()} FOK Academy · Practical Amazon Business Education
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;
};

const renderBodyText = (interpolatedBody) =>
  String(interpolatedBody)
    .replace(/\r\n/g, '\n')
    .replace(/\[([^\]]+)\]\(([^)]+)\)/g, '$1 ($2)');

const renderEmailContent = ({ type, order = {}, batch = {}, emailSettings = {} }) => {
  const mergedSettings = { ...DEFAULT_EMAIL_SETTINGS, ...emailSettings };
  const isSuccess = type === 'SUCCESS';

  const subjectTemplate = isSuccess
    ? mergedSettings.successSubject || DEFAULT_EMAIL_SETTINGS.successSubject
    : mergedSettings.failureSubject || DEFAULT_EMAIL_SETTINGS.failureSubject;

  const bodyTemplate = isSuccess
    ? mergedSettings.successBody || DEFAULT_EMAIL_SETTINGS.successBody
    : mergedSettings.failureBody || DEFAULT_EMAIL_SETTINGS.failureBody;

  const variables = buildTemplateVariables({ order, batch, emailSettings: mergedSettings });
  const subject = interpolateTemplate(subjectTemplate, variables).replace(/[\r\n]+/g, ' ').trim();
  const interpolatedBody = interpolateTemplate(bodyTemplate, variables);

  return {
    subject,
    text: renderBodyText(interpolatedBody),
    html: renderBodyHtml(interpolatedBody)
  };
};

const getResendConfig = () => {
  const apiKey = (process.env.RESEND_API_KEY || '').trim();
  const fromEmail = (process.env.RESEND_FROM_EMAIL || '').trim();
  return {
    apiKey,
    fromEmail,
    configured: Boolean(apiKey && fromEmail)
  };
};

const sendResendEmail = async ({ to, subject, html, text }) => {
  const { apiKey, fromEmail, configured } = getResendConfig();
  if (!configured) {
    return {
      sent: false,
      skipped: true,
      reason: 'RESEND_API_KEY or RESEND_FROM_EMAIL is missing in environment variables.'
    };
  }

  const recipient = String(to || '').trim();
  if (!recipient || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(recipient)) {
    return {
      sent: false,
      skipped: true,
      reason: 'Customer email address is missing or invalid.'
    };
  }

  const response = await axios.post(
    'https://api.resend.com/emails',
    {
      from: fromEmail,
      to: [recipient],
      subject,
      html,
      text
    },
    {
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json'
      },
      timeout: 8000
    }
  );

  return {
    sent: true,
    id: response.data?.id || null
  };
};

module.exports = {
  DEFAULT_WHATSAPP_SUPPORT_LINK,
  DEFAULT_EMAIL_SETTINGS,
  renderEmailContent,
  getResendConfig,
  sendResendEmail
};
