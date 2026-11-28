const Sender = require('../models/client/Sender');
const Transaction = require('../models/client/Transaction');
const Invoice = require('../models/client/Invoice');
const User = require('../models/client/User');
const AdminUser = require('../models/admin/AdminUser');
const emailService = require('./emailService');
const paymentInstructionsService = require('./paymentInstructionsService');
const { generateInvoiceNumber } = require('./invoiceService');
const stripeService = require('./stripeService');
const paypalService = require('./paypalService');
const logger = require('../utils/logger');

// ─────────────────────────────────────────────────────────────────────
// Helpers
// ─────────────────────────────────────────────────────────────────────

function metaToObject(transaction) {
  if (!transaction?.metadata) return {};
  if (typeof transaction.metadata.get === 'function') {
    return Object.fromEntries(transaction.metadata);
  }
  return transaction.metadata;
}

async function getAdminRecipients() {
  const admins = await AdminUser.find({ isActive: true })
    .select('email firstName')
    .lean();
  const seen = new Set();
  return admins
    .filter((a) => {
      const key = String(a.email || '').toLowerCase();
      if (!key || seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .map((a) => ({ email: a.email, firstName: a.firstName || 'Admin' }));
}

async function notifyAdminsOfPaidSender(sender) {
  try {
    const admins = await getAdminRecipients();
    if (!admins.length) {
      logger.warn('No active admins to notify of paid sender ' + sender._id);
      return;
    }

    const reviewUrl =
      (process.env.ADMIN_URL || 'http://localhost:3001') + '/senders';
    const data = {
      senderName: sender.name,
      senderEmail: sender.email,
      senderId: sender.senderId,
      applicationFee: sender.applicationFee,
      feeCurrency: sender.feeCurrency,
      reviewUrl,
    };

    await Promise.allSettled(
      admins.map((admin) =>
        emailService.send(
          admin.email,
          'adminNewSenderApplication',
          { ...data, adminName: admin.firstName },
          {
            organizationId: sender.organizationId,
            userId: sender.userId,
            source: 'system',
            tags: ['senders', 'admin-alert', 'paid'],
          }
        )
      )
    );
  } catch (err) {
    logger.error(
      'notifyAdminsOfPaidSender failed for ' + sender._id + ': ' + err.message
    );
  }
}

// ─────────────────────────────────────────────────────────────────────
// 1. Create invoice for a newly-submitted SMS sender
// ─────────────────────────────────────────────────────────────────────

async function generateSenderFeeInvoice({ sender, user, dueHours = 72 }) {
  if (!sender || sender.channels?.[0] !== 'sms') {
    throw new Error('Sender is not an SMS sender');
  }
  if (sender.paymentStatus === 'paid' || sender.paymentStatus === 'waived') {
    throw new Error('Sender fee is already settled');
  }
  if (sender.applicationFee == null || sender.applicationFee <= 0) {
    throw new Error('Sender has no applicationFee snapshot');
  }

  // Idempotency — return the open invoice if one already exists.
  const existing = await Invoice.findOne({
    senderId: sender._id,
    type: 'sender_fee',
    status: 'sent',
  });
  if (existing) {
    logger.info(
      'Reusing existing sender fee invoice ' +
        existing.invoiceNumber +
        ' for sender ' +
        sender._id
    );
    return {
      invoice: existing,
      instructions: existing.paymentInstructions || [],
      existing: true,
    };
  }

  const price = Number(sender.applicationFee);
  const currency = sender.feeCurrency || 'KES';
  const invoiceNumber = generateInvoiceNumber();
  const issuedAt = new Date();
  const dueDate = new Date(issuedAt.getTime() + dueHours * 60 * 60 * 1000);

  let instructions = [];
  try {
    instructions = await paymentInstructionsService.getPaymentInstructions({
      amount: price,
      currency,
      invoiceNumber,
    });
  } catch (err) {
    logger.error('Payment instructions failed: ' + err.message);
  }

  const invoice = await Invoice.create({
    organizationId: sender.organizationId,
    userId: sender.userId,
    type: 'sender_fee',
    senderId: sender._id,
    invoiceNumber,
    items: [
      {
        name: 'SMS Sender ID registration',
        description: sender.senderId
          ? 'Sender ID: ' + sender.senderId
          : 'SMS sender application',
        qty: 1,
        unitPrice: price,
        subtotal: price,
      },
    ],
    subtotal: price,
    tax: 0,
    total: price,
    amountDue: price,
    amountPaid: 0,
    currency,
    status: 'sent',
    issuedAt,
    dueDate,
    paymentInstructions: instructions,
    customerSnapshot: user
      ? {
          name: user.firstName
            ? user.firstName + ' ' + (user.lastName || '')
            : user.email,
          email: user.email,
          phone: user.phone || null,
        }
      : {},
    notes: 'One-time SMS Sender ID registration fee.',
  });

  logger.info(
    'Sender fee invoice created: ' +
      invoiceNumber +
      ' for sender ' +
      sender._id +
      ' amount=' +
      price +
      ' ' +
      currency
  );
  return { invoice, instructions, existing: false };
}

// ─────────────────────────────────────────────────────────────────────
// 2. Post-payment settlement (called by webhook / admin confirm)
//    Mirrors smsTopupService.completeSmsTopup.
// ─────────────────────────────────────────────────────────────────────

async function completeSenderFeePayment(
  transaction,
  providerData = {},
  providerName = 'mpesa'
) {
  try {
    const meta = metaToObject(transaction);
    const senderId = meta.senderId;

    if (!senderId) {
      logger.error(
        'completeSenderFeePayment: missing senderId on tx ' + transaction._id
      );
      return { success: false, reason: 'missing_sender_id' };
    }

    const sender = await Sender.findOne({
      _id: senderId,
      organizationId: transaction.organizationId,
    });

    if (!sender) {
      logger.error('completeSenderFeePayment: sender not found ' + senderId);
      return { success: false, reason: 'sender_not_found' };
    }

    // Idempotency — duplicate webhooks must not re-flip state.
    if (sender.paymentStatus === 'paid') {
      logger.info(
        'completeSenderFeePayment: sender already paid, skipping ' + senderId
      );
      return { success: true, alreadyPaid: true, sender };
    }
    if (sender.paymentStatus === 'refunded' || sender.paymentStatus === 'waived') {
      logger.warn(
        'completeSenderFeePayment: sender in terminal state ' +
          sender.paymentStatus +
          ', skipping ' +
          senderId
      );
      return { success: false, reason: 'sender_terminal_state', sender };
    }

    // Mark transaction complete (mirrors sms_topup behaviour).
    await Transaction.findByIdAndUpdate(transaction._id, {
      status: 'completed',
      'paymentProvider.name': providerName,
      'paymentProvider.transactionId': providerData.reference || null,
      'paymentProvider.receiptNumber': providerData.receiptNumber || null,
    });

    // Settle fee + advance into review queue.
    sender.paymentStatus = 'paid';
    if (!['approved', 'rejected'].includes(sender.reviewStatus)) {
      sender.reviewStatus = 'pending';
      sender.reviewSubmittedAt = new Date();
    }
    await sender.save();

    // Mark the linked invoice paid (if any).
    const invoiceId = meta.invoiceId;
    if (invoiceId) {
      await Invoice.findOneAndUpdate(
        { _id: invoiceId, status: { $ne: 'paid' } },
        {
          status: 'paid',
          paidAt: new Date(),
          amountPaid: sender.applicationFee,
          amountDue: 0,
          paymentMethod: providerName,
          paymentRef: providerData.receiptNumber || providerData.reference || null,
          transactionId: transaction._id,
        }
      );
    }

    logger.info(
      'Sender fee paid: sender=' +
        sender._id +
        ' senderId=' +
        sender.senderId +
        ' amount=' +
        sender.applicationFee +
        ' ' +
        sender.feeCurrency +
        ' tx=' +
        transaction._id
    );

    // Email the customer.
    const user = transaction.userId
      ? await User.findById(transaction.userId).select('firstName email').lean()
      : await User.findOne({
          organizationId: transaction.organizationId,
          role: 'owner',
        })
          .select('firstName email')
          .lean();

    if (user?.email) {
      emailService
        .send(
          user.email,
          'senderFeeConfirmed',
          {
            firstName: user.firstName,
            senderName: sender.name,
            senderId: sender.senderId,
            amount: sender.applicationFee,
            currency: sender.feeCurrency,
            method: providerName === 'mpesa' ? 'M-Pesa STK Push' : providerName,
            reference:
              providerData.receiptNumber || providerData.reference || '—',
            paidAt: new Date(),
          },
          {
            priority: 'high',
            source: 'system',
            organizationId: transaction.organizationId,
            userId: user._id || transaction.userId,
            tags: ['senders', 'fee'],
          }
        )
        .catch((err) =>
          logger.error('senderFeeConfirmed email failed: ' + err.message)
        );
    }

    // Notify admins that a paid application is ready for review.
    notifyAdminsOfPaidSender(sender).catch((err) =>
      logger.error(
        'admin notify failed for sender ' + sender._id + ': ' + err.message
      )
    );

    return { success: true, sender };
  } catch (err) {
    logger.error('completeSenderFeePayment failed: ' + err.message);
    return { success: false, reason: err.message };
  }
}

// ─────────────────────────────────────────────────────────────────────
// 3. Refund (called by adminSenderController.rejectClientSender)
// ─────────────────────────────────────────────────────────────────────

async function refundSenderFee(sender, { reason = 'Sender application rejected' } = {}) {
  try {
    if (!sender || sender.paymentStatus !== 'paid') {
      return { success: false, reason: 'sender_not_paid' };
    }

    // Find the completed fee transaction for this sender.
    let transaction = await Transaction.findOne({
      'metadata.senderId': String(sender._id),
      status: 'completed',
      type: 'sms_sender_fee',
    });

    // Fallback via invoice → transactionId.
    if (!transaction) {
      const invoice = await Invoice.findOne({
        senderId: sender._id,
        type: 'sender_fee',
        status: 'paid',
      });
      if (invoice?.transactionId) {
        transaction = await Transaction.findById(invoice.transactionId);
      }
    }

    if (!transaction) {
      logger.warn(
        'refundSenderFee: no completed transaction for sender ' + sender._id
      );
      return { success: false, reason: 'no_transaction' };
    }

    if (['refunded', 'partially_refunded'].includes(transaction.status)) {
      logger.info('refundSenderFee: already refunded ' + transaction._id);
      return { success: true, alreadyRefunded: true, transaction };
    }

    const providerTxId = transaction.paymentProvider?.transactionId;
    let refundResult;

    if (transaction.paymentMethod === 'stripe' && providerTxId) {
      refundResult = await stripeService.createRefund(
        providerTxId,
        transaction.amount,
        reason
      );
    } else if (transaction.paymentMethod === 'paypal' && providerTxId) {
      refundResult = await paypalService.createRefund(
        providerTxId,
        transaction.amount,
        reason
      );
    } else {
      // M-Pesa / manual / bank / missing provider ref — admin-initiated refund.
      await Transaction.findByIdAndUpdate(transaction._id, {
        status: 'refunded',
        refundDetails: {
          refundedAt: new Date(),
          refundAmount: transaction.amount,
          reason,
        },
      });
      refundResult = { manual: true };
    }

    sender.paymentStatus = 'refunded';
    await sender.save();

    logger.info(
      'Sender fee refunded: sender=' +
        sender._id +
        ' tx=' +
        transaction._id +
        ' reason=' +
        reason
    );
    return { success: true, transaction, refund: refundResult };
  } catch (err) {
    logger.error('refundSenderFee failed: ' + err.message);
    return { success: false, reason: err.message };
  }
}

module.exports = {
  generateSenderFeeInvoice,
  completeSenderFeePayment,
  refundSenderFee,
};