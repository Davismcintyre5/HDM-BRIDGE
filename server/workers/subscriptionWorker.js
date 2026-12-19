require('dotenv').config({ path: require('path').join(__dirname, '..', '.env') });

const mongoose = require('mongoose');
const cron = require('node-cron');
const connectDB = require('../config/database');
const { connectRedis, getRedisClient } = require('../config/redis');
const Subscription = require('../models/client/Subscription');
const Plan = require('../models/client/Plan');
const Invoice = require('../models/client/Invoice');
const User = require('../models/client/User');
const SmsWallet = require('../models/client/SmsWallet');
const emailService = require('../services/emailService');
const rateLimitService = require('../services/rateLimitService');
const invoiceService = require('../services/invoiceService');
const smsPricingService = require('../services/smsPricingService');
const { invalidateSubscriptionState } = require('../middleware/client/requireActiveSubscription');
const logger = require('../utils/logger');

const REMINDER_INTERVAL_MS = 3 * 24 * 60 * 60 * 1000;
const SMS_REMINDER_INTERVAL_MS = 3 * 24 * 60 * 60 * 1000;

function intervalToDays(interval) {
  return interval === 'year' ? 365 : 30;
}

async function ensureRedis() {
  try {
    const redis = getRedisClient();
    await redis.ping();
  } catch {
    await connectRedis();
  }
}

async function getFreePlanId() {
  const free = await Plan.findOne({ tier: 'free' }).select('_id').lean();
  return free?._id || null;
}

async function getOwner(organizationId) {
  return User.findOne({ organizationId, role: 'owner' })
    .select('firstName lastName email phone')
    .lean();
}

async function ensureInvoiceForSub(sub, owner) {
  let invoice = sub.renewalInvoiceId
    ? await Invoice.findById(sub.renewalInvoiceId).lean()
    : null;

  if (invoice && invoice.status !== 'failed' && invoice.status !== 'expired') {
    return { invoice, created: false };
  }

  const result = await invoiceService.generateRenewalInvoice(sub, owner);
  await Subscription.updateOne(
    { _id: sub._id },
    { $set: { renewalInvoiceId: result.invoice._id } }
  );
  return { invoice: result.invoice, created: result.created };
}

async function pass1GenerateRenewalInvoices(now, freePlanId) {
  const from = new Date(now.getTime() + 4 * 24 * 60 * 60 * 1000);
  const to = new Date(now.getTime() + 6 * 24 * 60 * 60 * 1000);

  const query = {
    status: 'active',
    currentPeriodEnd: { $gt: from, $lt: to },
    renewalInvoiceId: null,
  };
  if (freePlanId) query.planId = { $ne: freePlanId };

  const due = await Subscription.find(query).populate('planId').lean();

  if (due.length === 0) {
    logger.info('[subscriptionWorker] Pass 1: no renewal invoices due');
    return { generated: 0 };
  }

  let generated = 0;

  for (const sub of due) {
    try {
      if (!sub.planId) continue;

      const owner = await getOwner(sub.organizationId);
      const { invoice, created } = await invoiceService.generateRenewalInvoice(sub, owner);

      await Subscription.updateOne(
        { _id: sub._id },
        { $set: { renewalInvoiceId: invoice._id } }
      );

      if (created) {
        generated += 1;
        const invoiceUrl = (process.env.CLIENT_URL || '') + '/invoice/' + invoice.invoiceNumber;

        if (owner?.email) {
          await emailService.send(owner.email, 'renewalInvoice', {
            firstName: owner.firstName,
            invoiceNumber: invoice.invoiceNumber,
            planName: sub.planId.name,
            amount: invoice.total,
            currency: invoice.currency,
            dueDate: invoice.dueDate,
            invoiceUrl,
          }, {
            priority: 'high',
            source: 'system',
            organizationId: sub.organizationId,
            userId: owner._id,
          }).catch((err) => logger.error('[subscriptionWorker] renewalInvoice email failed: ' + err.message));
        }
      }
    } catch (err) {
      logger.error('[subscriptionWorker] Pass 1 failed for sub ' + sub._id + ': ' + err.message);
    }
  }

  logger.info('[subscriptionWorker] Pass 1: generated ' + generated + ' renewal invoices');
  return { generated };
}

async function pass2FreezeExpired(now, freePlanId) {
  const activeQuery = {
    status: 'active',
    currentPeriodEnd: { $lte: now },
  };
  if (freePlanId) activeQuery.planId = { $ne: freePlanId };

  const [expired, brokenFrozen] = await Promise.all([
    Subscription.find(activeQuery).populate('planId').lean(),
    Subscription.find({
      status: 'frozen',
      ...(freePlanId ? { planId: { $ne: freePlanId } } : {}),
      $or: [
        { renewalInvoiceId: null },
        { renewalInvoiceId: { $exists: false } },
      ],
    }).populate('planId').lean(),
  ]);

  const total = expired.length + brokenFrozen.length;

  if (total === 0) {
    logger.info('[subscriptionWorker] Pass 2: no expired subs to freeze, no broken frozen subs to heal');
    return { frozen: 0, healed: 0 };
  }

  let frozen = 0;
  let healed = 0;

  for (const sub of expired) {
    try {
      if (!sub.planId) continue;

      const owner = await getOwner(sub.organizationId);
      const { invoice } = await ensureInvoiceForSub(sub, owner);

      await Subscription.updateOne(
        { _id: sub._id },
        {
          $set: {
            status: 'frozen',
            frozenAt: now,
            lastRenewalReminderAt: now,
          },
        }
      );

      await rateLimitService.invalidatePlanCache(sub.organizationId.toString());
      await invalidateSubscriptionState(sub.organizationId.toString());

      if (owner?.email && invoice) {
        const invoiceUrl = (process.env.CLIENT_URL || '') + '/invoice/' + invoice.invoiceNumber;
        await emailService.send(owner.email, 'subscriptionFrozen', {
          firstName: owner.firstName,
          invoiceNumber: invoice.invoiceNumber,
          planName: sub.planId.name,
          amount: invoice.total,
          currency: invoice.currency,
          invoiceUrl,
        }, {
          priority: 'high',
          source: 'system',
          organizationId: sub.organizationId,
          userId: owner._id,
        }).catch((err) => logger.error('[subscriptionWorker] subscriptionFrozen email failed: ' + err.message));
      }

      frozen += 1;
      logger.info('[subscriptionWorker] Froze sub ' + sub._id + ' org=' + sub.organizationId);
    } catch (err) {
      logger.error('[subscriptionWorker] Pass 2 freeze failed for sub ' + sub._id + ': ' + err.message);
    }
  }

  for (const sub of brokenFrozen) {
    try {
      if (!sub.planId) continue;

      const owner = await getOwner(sub.organizationId);
      const { invoice, created } = await ensureInvoiceForSub(sub, owner);

      await rateLimitService.invalidatePlanCache(sub.organizationId.toString());
      await invalidateSubscriptionState(sub.organizationId.toString());

      if (created && owner?.email && invoice) {
        const invoiceUrl = (process.env.CLIENT_URL || '') + '/invoice/' + invoice.invoiceNumber;
        await emailService.send(owner.email, 'subscriptionFrozen', {
          firstName: owner.firstName,
          invoiceNumber: invoice.invoiceNumber,
          planName: sub.planId.name,
          amount: invoice.total,
          currency: invoice.currency,
          invoiceUrl,
        }, {
          priority: 'high',
          source: 'system',
          organizationId: sub.organizationId,
          userId: owner._id,
        }).catch((err) => logger.error('[subscriptionWorker] subscriptionFrozen email failed: ' + err.message));
      }

      healed += 1;
      logger.info('[subscriptionWorker] Healed frozen sub ' + sub._id + ' org=' + sub.organizationId);
    } catch (err) {
      logger.error('[subscriptionWorker] Pass 2 heal failed for sub ' + sub._id + ': ' + err.message);
    }
  }

  logger.info('[subscriptionWorker] Pass 2: froze ' + frozen + ', healed ' + healed);
  return { frozen, healed };
}

async function pass3RemindFrozen(now, freePlanId) {
  const cutoff = new Date(now.getTime() - REMINDER_INTERVAL_MS);

  const query = {
    status: 'frozen',
    $or: [
      { lastRenewalReminderAt: null },
      { lastRenewalReminderAt: { $exists: false } },
      { lastRenewalReminderAt: { $lt: cutoff } },
    ],
  };
  if (freePlanId) query.planId = { $ne: freePlanId };

  const frozen = await Subscription.find(query).populate('planId').lean();

  if (frozen.length === 0) {
    logger.info('[subscriptionWorker] Pass 3: no reminders due');
    return { reminded: 0 };
  }

  let reminded = 0;

  for (const sub of frozen) {
    try {
      if (!sub.planId) continue;

      const owner = await getOwner(sub.organizationId);
      const { invoice } = await ensureInvoiceForSub(sub, owner);

      if (!invoice) {
        logger.warn('[subscriptionWorker] Pass 3: could not resolve invoice for sub ' + sub._id);
        continue;
      }

      if (invoice.status === 'paid') {
        const interval = invoice.planInterval || sub.planId?.price?.interval || 'month';
        const originalEnd = sub.currentPeriodEnd ? new Date(sub.currentPeriodEnd) : null;
        const base = originalEnd && originalEnd > now ? originalEnd : now;
        const periodEnd = new Date(
          base.getTime() + intervalToDays(interval) * 24 * 60 * 60 * 1000
        );

        await Subscription.updateOne(
          { _id: sub._id },
          {
            $set: {
              status: 'active',
              frozenAt: null,
              renewalInvoiceId: null,
              lastRenewalReminderAt: null,
              currentPeriodStart: base,
              currentPeriodEnd: periodEnd,
              currentUsage: {
                monthlyEmails: 0,
                apiKeys: 0,
                domains: 0,
                templates: 0,
              },
              cancelAtPeriodEnd: false,
            },
          }
        );
        await rateLimitService.invalidatePlanCache(sub.organizationId.toString());
        await invalidateSubscriptionState(sub.organizationId.toString());
        logger.info('[subscriptionWorker] Pass 3: unfroze paid sub ' + sub._id);
        continue;
      }

      if (owner?.email) {
        const invoiceUrl = (process.env.CLIENT_URL || '') + '/invoice/' + invoice.invoiceNumber;
        await emailService.send(owner.email, 'renewalReminder', {
          firstName: owner.firstName,
          invoiceNumber: invoice.invoiceNumber,
          planName: sub.planId.name,
          amount: invoice.total,
          currency: invoice.currency,
          invoiceUrl,
        }, {
          priority: 'normal',
          source: 'system',
          organizationId: sub.organizationId,
          userId: owner._id,
        }).catch((err) => logger.error('[subscriptionWorker] renewalReminder email failed: ' + err.message));
      }

      await Subscription.updateOne(
        { _id: sub._id },
        { $set: { lastRenewalReminderAt: now } }
      );

      reminded += 1;
    } catch (err) {
      logger.error('[subscriptionWorker] Pass 3 failed for sub ' + sub._id + ': ' + err.message);
    }
  }

  logger.info('[subscriptionWorker] Pass 3: sent ' + reminded + ' reminders');
  return { reminded };
}

async function pass4RemindLowSmsBalance(now) {
  const threshold = await smsPricingService.getLowBalanceThreshold();
  const cutoff = new Date(now.getTime() - SMS_REMINDER_INTERVAL_MS);

  const wallets = await SmsWallet.find({
    balance: { $lt: threshold },
    $or: [
      { lastLowBalanceReminderAt: null },
      { lastLowBalanceReminderAt: { $exists: false } },
      { lastLowBalanceReminderAt: { $lt: cutoff } },
    ],
  }).lean();

  if (wallets.length === 0) {
    logger.info('[subscriptionWorker] Pass 4: no low-balance SMS wallets');
    return { reminded: 0 };
  }

  let reminded = 0;

  for (const w of wallets) {
    try {
      const owner = await getOwner(w.organizationId);
      if (!owner?.email) continue;

      const topupUrl = (process.env.CLIENT_URL || '') + '/sms/wallet';

      await emailService.send(
        owner.email,
        'smsLowBalance',
        {
          firstName: owner.firstName,
          balance: w.balance,
          threshold,
          topupUrl,
        },
        {
          priority: 'normal',
          source: 'system',
          organizationId: w.organizationId,
          userId: owner._id,
          tags: ['sms', 'low-balance'],
        }
      ).catch((err) =>
        logger.error('[subscriptionWorker] smsLowBalance email failed: ' + err.message)
      );

      await SmsWallet.updateOne(
        { _id: w._id },
        { $set: { lastLowBalanceReminderAt: now } }
      );

      reminded += 1;
    } catch (err) {
      logger.error('[subscriptionWorker] Pass 4 failed for wallet ' + w._id + ': ' + err.message);
    }
  }

  logger.info('[subscriptionWorker] Pass 4: sent ' + reminded + ' low-balance reminders');
  return { reminded };
}

async function runOnce() {
  const now = new Date();
  const freePlanId = await getFreePlanId();

  logger.info('[subscriptionWorker] Run started');

  const [p1, p2, p3, p4] = await Promise.all([
    pass1GenerateRenewalInvoices(now, freePlanId).catch((err) => {
      logger.error('[subscriptionWorker] Pass 1 threw: ' + err.message);
      return { generated: 0 };
    }),
    pass2FreezeExpired(now, freePlanId).catch((err) => {
      logger.error('[subscriptionWorker] Pass 2 threw: ' + err.message);
      return { frozen: 0, healed: 0 };
    }),
    pass3RemindFrozen(now, freePlanId).catch((err) => {
      logger.error('[subscriptionWorker] Pass 3 threw: ' + err.message);
      return { reminded: 0 };
    }),
    pass4RemindLowSmsBalance(now).catch((err) => {
      logger.error('[subscriptionWorker] Pass 4 threw: ' + err.message);
      return { reminded: 0 };
    }),
  ]);

  logger.info('[subscriptionWorker] Run complete: ' + JSON.stringify({
    invoices: p1.generated,
    frozen: p2.frozen,
    healed: p2.healed,
    reminded: p3.reminded,
    smsReminded: p4.reminded,
  }));

  return { p1, p2, p3, p4 };
}

let task = null;

async function startWorker() {
  try {
    if (mongoose.connection.readyState !== 1) {
      await connectDB();
    }

    await ensureRedis();

    if (task) {
      logger.warn('[subscriptionWorker] Already running');
      return;
    }

    task = cron.schedule('0 8 * * *', async () => {
      logger.info('[subscriptionWorker] Cron triggered at 08:00 Africa/Nairobi');
      try {
        await runOnce();
      } catch (err) {
        logger.error('[subscriptionWorker] Cron run failed: ' + err.message);
      }
    }, { timezone: 'Africa/Nairobi' });

    logger.info('[subscriptionWorker] Scheduled: daily at 08:00 Africa/Nairobi');
  } catch (err) {
    logger.error('[subscriptionWorker] Failed to start: ' + err.message);
  }
}

function stopWorker() {
  if (task) {
    task.stop();
    task = null;
    logger.info('[subscriptionWorker] Stopped');
  }
}

if (require.main === module) {
  startWorker().then(async () => {
    logger.info('[subscriptionWorker] Standalone mode — running once now');
    await runOnce().catch((err) =>
      logger.error('[subscriptionWorker] Initial run failed: ' + err.message)
    );
  }).catch((err) => {
    logger.error('[subscriptionWorker] Fatal: ' + err.message);
    process.exit(1);
  });
}

module.exports = { startWorker, stopWorker, runOnce };