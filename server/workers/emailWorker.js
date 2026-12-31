const axios = require('axios');
const EmailLog = require('../models/client/EmailLog');
const SystemSetting = require('../models/admin/SystemSetting');

const BREVO_API_URL = 'https://api.brevo.com/v3/smtp/email';

const BREVO_ACCOUNTS = [
  process.env.BREVO_API_KEY,
  process.env.BREVO_API_KEY_2,
  process.env.BREVO_API_KEY_3,
].reduce((accounts, apiKey) => {
  if (apiKey) {
    accounts.push({
      id: 'account-' + (accounts.length + 1),
      apiKey,
    });
  }
  return accounts;
}, []);

async function sendWithFallback(payload) {
  if (BREVO_ACCOUNTS.length === 0) {
    throw new Error('No email provider accounts are configured');
  }

  const activeAccountSetting = await SystemSetting.findOne({ key: 'brevo_active_account_id' }).lean();
  const activeAccountId = activeAccountSetting?.value || BREVO_ACCOUNTS[0].id;
  const activeAccountIndex = BREVO_ACCOUNTS.findIndex((account) => account.id === activeAccountId);
  if (activeAccountIndex === -1) {
    throw new Error('The configured active email provider account is unavailable');
  }

  const orderedAccounts = [
    ...BREVO_ACCOUNTS.slice(activeAccountIndex),
    ...BREVO_ACCOUNTS.slice(0, activeAccountIndex),
  ];

  for (let index = 0; index < orderedAccounts.length; index++) {
    const account = orderedAccounts[index];

    try {
      const response = await axios.post(BREVO_API_URL, payload, {
        headers: { 'api-key': account.apiKey, 'Content-Type': 'application/json' },
      });
      return { response, accountId: account.id };
    } catch (error) {
      const status = error.response?.status;
      const msg = error.response?.data?.message || error.message;
      const canFallback =
        status === 402 ||
        status === 408 ||
        status === 425 ||
        status === 429 ||
        (status >= 500 && status < 600) ||
        (!error.response && Boolean(error.request)) ||
        /quota|limit/i.test(msg);

      if (!canFallback || index + 1 >= orderedAccounts.length) {
        throw error;
      }

      console.warn('Email provider account reached a limit; trying the next configured account');
    }
  }

  throw new Error('All configured email provider accounts failed');
}

async function processEmailJob(job) {
  const { emailData } = job.data;

  try {
    console.log('Processing: ' + emailData.messageId);

    await EmailLog.updateOne(
      { messageId: emailData.messageId },
      { $set: { status: 'processing' } }
    );

    const htmlBody = emailData.htmlBody || '<p></p>';
    const textBody = emailData.textBody || 'Sent via HDM BRIDGE';
    const toEmail = typeof emailData.to === 'string' ? emailData.to : emailData.to?.email;

    const payload = {
      sender: {
        name: emailData.fromName || 'HDM BRIDGE',
        email: emailData.from || process.env.SMTP_FROM_EMAIL || 'davismcintyre5@gmail.com',
      },
      to: [{ email: toEmail }],
      subject: emailData.subject || 'No Subject',
      htmlContent: htmlBody,
      textContent: textBody,
    };

    if (emailData.replyTo) {
      payload.replyTo = { email: emailData.replyTo };
    }

    const { response, accountId } = await sendWithFallback(payload);

    await EmailLog.updateOne(
      { messageId: emailData.messageId },
      {
        $set: {
          status: 'sent',
          providerAccountId: accountId,
          'deliveryDetails.smtpMessageId': response.data.messageId,
          'deliveryDetails.deliveredAt': new Date(),
        },
      }
    );

    console.log('Sent: ' + emailData.messageId);

    // Simulate delivery after 30 seconds
    setTimeout(async () => {
      try {
        const current = await EmailLog.findOne({ messageId: emailData.messageId });
        if (current && current.status === 'sent') {
          await EmailLog.updateOne(
            { messageId: emailData.messageId },
            { $set: { status: 'delivered', 'deliveryDetails.deliveredAt': new Date() } }
          );
          console.log('Delivered: ' + emailData.messageId);
        }
      } catch (err) {}
    }, 30000);

    // Simulate open after 60 seconds
    setTimeout(async () => {
      try {
        const current = await EmailLog.findOne({ messageId: emailData.messageId });
        if (current && (current.status === 'sent' || current.status === 'delivered')) {
          await EmailLog.updateOne(
            { messageId: emailData.messageId },
            {
              $set: {
                status: 'opened',
                'tracking.opened': true,
                'tracking.openedAt': new Date(),
                'tracking.openCount': 1,
              },
            }
          );
          console.log('Opened: ' + emailData.messageId);
        }
      } catch (err) {}
    }, 60000);

    return { success: true, messageId: emailData.messageId };

  } catch (error) {
    const errMsg = error.response?.data?.message || error.message;
    console.error('Failed: ' + emailData.messageId + ' - ' + errMsg);

    const currentLog = await EmailLog.findOne({ messageId: emailData.messageId });
    if (currentLog) {
      const attempts = (currentLog.deliveryDetails?.attempts || 0) + 1;
      await EmailLog.updateOne(
        { messageId: emailData.messageId },
        {
          $set: {
            status: job.attemptsMade >= 3 ? 'failed' : 'deferred',
            'deliveryDetails.attempts': attempts,
            'deliveryDetails.lastAttempt': new Date(),
            'deliveryDetails.smtpResponse': errMsg,
          },
        }
      );
    }

    throw error;
  }
}

async function startWorker() {
  try {
    if (BREVO_ACCOUNTS.length === 0) {
      console.error('❌ No BREVO_API_KEY configured');
      return;
    }

    console.log('✅ Email provider accounts: ' + BREVO_ACCOUNTS.length);

    const redisUrl = process.env.REDIS_URL || 'redis://localhost:6379';
    const isUpstash = redisUrl.includes('upstash.io');

    const Queue = require('bull');
    const emailQueue = new Queue('email-sending', redisUrl, {
      redis: {
        tls: isUpstash ? { rejectUnauthorized: false } : undefined,
        maxRetriesPerRequest: null,
        retryStrategy: (times) => {
          if (times > 10) return null;
          return Math.min(times * 500, 5000);
        },
        connectTimeout: 15000,
      },
      defaultJobOptions: {
        attempts: 3,
        backoff: { type: 'fixed', delay: 5000 },
        removeOnComplete: 50,
        removeOnFail: 200,
        timeout: 30000,
      },
      settings: {
        stalledInterval: 30000,
        lockDuration: 60000,
      },
    });

    emailQueue.process('send-email', processEmailJob);

    emailQueue.on('completed', function(job) {
      console.log('Completed: ' + job.data.emailData.messageId);
    });

    emailQueue.on('failed', function(job, err) {
      console.error('Job failed: ' + err.message);
    });

    emailQueue.on('error', function(err) {
      if (err.message.includes('ECONNRESET') || err.message.includes('ETIMEDOUT')) return;
      if (err.message.includes('max requests limit')) {
        console.warn('⚠️ Worker Redis limit reached. Auto-switching...');
        return;
      }
      console.error('Queue error:', err.message);
    });

    await emailQueue.obliterate({ force: true });
    console.log('📨 Email Worker Started (with delivery simulation)');

  } catch (error) {
    console.error('Worker start failed:', error.message);
  }
}

module.exports = startWorker;