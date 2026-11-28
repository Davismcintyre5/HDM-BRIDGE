const Sender = require('../../models/client/Sender');
const PlatformSender = require('../../models/admin/Sender');
const AdminUser = require('../../models/admin/AdminUser');
const Invoice = require('../../models/client/Invoice');
const { AppError } = require('../../middleware/common/errorHandler');
const { invalidateUsageCache } = require('../../middleware/client/subscriptionCheck');
const logger = require('../../utils/logger');
const emailService = require('../../services/emailService');
const pricing = require('../../config/pricing');
const senderFeeService = require('../../services/senderFeeService');

async function getAdminRecipients() {
  const admins = await AdminUser.find({ isActive: true })
    .select('email firstName lastName')
    .lean();

  const seen = new Set();
  return admins
    .filter((a) => {
      const key = String(a.email || '').toLowerCase();
      if (!key || seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .map((a) => ({
      email: a.email,
      firstName: a.firstName || 'Admin',
    }));
}

async function notifyAdminsOfSenderApplication({ sender, req }) {
  try {
    const admins = await getAdminRecipients();
    if (!admins.length) {
      logger.warn('No active admins for sender-application alert');
      return;
    }

    const templateData = {
      senderName: sender.name,
      senderEmail: sender.email,
      senderId: sender.senderId,
      domain: sender.domain,
      applicationFee: sender.applicationFee,
      feeCurrency: sender.feeCurrency,
      paymentStatus: sender.paymentStatus,
      orgName: req.organization?.name || req.organization?.companyName || '—',
      userName: req.user?.name || null,
      userEmail: req.user?.email || null,
      submittedAt: sender.reviewSubmittedAt || sender.createdAt || new Date(),
      reviewUrl: (process.env.ADMIN_URL || 'http://localhost:3001') + '/senders',
    };

    const results = await Promise.allSettled(
      admins.map((admin) =>
        emailService.send(
          admin.email,
          'adminNewSenderApplication',
          { ...templateData, adminName: admin.firstName },
          {
            organizationId: sender.organizationId,
            userId: sender.userId || req.user?._id,
            source: 'system',
            tags: ['senders', 'admin-alert'],
          }
        )
      )
    );

    const failed = results.filter((r) => r.status === 'rejected');
    if (failed.length) {
      logger.error(
        'adminNewSenderApplication: ' +
          failed.length +
          '/' +
          admins.length +
          ' failed — ' +
          failed.map((f) => f.reason?.message || 'unknown').join('; ')
      );
    }
  } catch (err) {
    logger.error('Failed to notify admins of sender application: ' + err.message);
  }
}

function translateDuplicateKeyError(error) {
  if (error?.code !== 11000) return null;
  const keyPattern = error.keyPattern || {};
  const keyValue = error.keyValue || {};

  if (keyPattern.senderId) {
    return new AppError(
      `The Sender ID "${keyValue.senderId || ''}" is already in use. Please choose another.`,
      409,
      'CONFLICT_SENDERID'
    );
  }

  if (keyPattern.email) {
    return new AppError(
      'An email sender with this address already exists for this organization.',
      409,
      'CONFLICT_EMAIL'
    );
  }

  return new AppError(
    'A sender with these details already exists.',
    409,
    'CONFLICT_001'
  );
}

const getSenders = async (req, res, next) => {
  try {
    const senders = await Sender.find({ organizationId: req.organizationId })
      .sort({ isDefault: -1, createdAt: -1 })
      .lean();
    res.status(200).json({ success: true, senders });
  } catch (error) {
    next(error);
  }
};

const getPlatformSenders = async (req, res, next) => {
  try {
    const senders = await PlatformSender.find({
      verificationStatus: 'verified',
      isActive: true,
    })
      .select('name email description isDefault channels atRegistered')
      .sort({ isDefault: -1, name: 1 })
      .lean();

    res.status(200).json({
      success: true,
      count: senders.length,
      senders,
      defaultSender: senders.find((s) => s.isDefault) || null,
    });
  } catch (error) {
    next(error);
  }
};

const getPricing = async (req, res, next) => {
  try {
    res.status(200).json({
      success: true,
      smsSender: {
        amount: pricing.smsSender.amount,
        currency: pricing.smsSender.currency,
      },
    });
  } catch (error) {
    next(error);
  }
};

const getSender = async (req, res, next) => {
  try {
    const sender = await Sender.findOne({
      _id: req.params.id,
      organizationId: req.organizationId,
    }).lean();

    if (!sender) return next(new AppError('Sender not found', 404, 'NOT_FOUND'));

    res.status(200).json({ success: true, sender });
  } catch (error) {
    next(error);
  }
};

const getSenderFeeInvoice = async (req, res, next) => {
  try {
    const sender = await Sender.findOne({
      _id: req.params.id,
      organizationId: req.organizationId,
    }).lean();

    if (!sender) return next(new AppError('Sender not found', 404, 'NOT_FOUND'));

    if (!Array.isArray(sender.channels) || !sender.channels.includes('sms')) {
      return next(new AppError('Sender is not an SMS sender', 400, 'VALIDATION_001'));
    }

    if (['paid', 'waived'].includes(sender.paymentStatus)) {
      return next(new AppError('Sender fee is already settled', 400, 'FEE_SETTLED'));
    }

    const invoice = await Invoice.findOne({
      senderId: sender._id,
      type: 'sender_fee',
      status: 'sent',
    })
      .sort({ createdAt: -1 })
      .lean();

    if (!invoice) {
      const paidInvoice = await Invoice.findOne({
        senderId: sender._id,
        type: 'sender_fee',
        status: 'paid',
      })
        .sort({ paidAt: -1 })
        .lean();

      if (paidInvoice) {
        return next(new AppError('Sender fee is already settled', 400, 'FEE_SETTLED'));
      }

      return next(new AppError('No pending fee invoice found for this sender', 404, 'NOT_FOUND'));
    }

    res.status(200).json({
      success: true,
      sender: {
        _id: sender._id,
        name: sender.name,
        senderId: sender.senderId,
        email: sender.email,
        applicationFee: sender.applicationFee,
        feeCurrency: sender.feeCurrency,
        paymentStatus: sender.paymentStatus,
      },
      invoice: {
        invoiceNumber: invoice.invoiceNumber,
        total: invoice.total,
        currency: invoice.currency,
        status: invoice.status,
        dueDate: invoice.dueDate,
        paymentInstructions: invoice.paymentInstructions || [],
      },
    });
  } catch (error) {
    next(error);
  }
};

const addSender = async (req, res, next) => {
  try {
    const { name, email, channel = 'email', senderId, costAcknowledged } = req.body;

    if (!['email', 'sms'].includes(channel)) {
      return next(new AppError('Invalid channel', 400, 'VALIDATION_001'));
    }

    if (!name || !String(name).trim()) {
      return next(new AppError('Name is required', 400, 'VALIDATION_001'));
    }

    if (!email || !String(email).trim()) {
      return next(new AppError('Email is required', 400, 'VALIDATION_001'));
    }

    const normalizedEmail = String(email).trim().toLowerCase();
    const normalizedName = String(name).trim();
    const domain = normalizedEmail.split('@').pop();

    const currentCount = await Sender.countDocuments({
      organizationId: req.organizationId,
      reviewStatus: { $ne: 'rejected' },
    });
    if (req.planLimits && currentCount >= req.planLimits.senders) {
      return next(new AppError('Sender limit reached for your plan', 429, 'LIMIT_001'));
    }

    let normalizedSenderId;
    if (channel === 'sms') {
      if (!senderId || !String(senderId).trim()) {
        return next(new AppError('Sender ID is required for SMS', 400, 'VALIDATION_001'));
      }
      normalizedSenderId = String(senderId).trim().toUpperCase();
      if (normalizedSenderId.length > 11) {
        return next(
          new AppError('Sender ID must be 11 characters or fewer', 400, 'VALIDATION_001')
        );
      }
      if (!/^[A-Z0-9]+$/.test(normalizedSenderId)) {
        return next(
          new AppError('Sender ID must be alphanumeric', 400, 'VALIDATION_001')
        );
      }
      if (costAcknowledged !== true) {
        return next(
          new AppError('You must acknowledge the registration fee', 400, 'VALIDATION_001')
        );
      }

      const dupSenderId = await Sender.findOne({
        senderId: normalizedSenderId,
        reviewStatus: { $ne: 'rejected' },
      }).lean();
      if (dupSenderId) {
        return next(
          new AppError(
            `The Sender ID "${normalizedSenderId}" is already in use. Please choose another.`,
            409,
            'CONFLICT_SENDERID'
          )
        );
      }
    }

    if (channel === 'email') {
      const dupEmail = await Sender.findOne({
        organizationId: req.organizationId,
        email: normalizedEmail,
        channels: 'email',
        reviewStatus: { $ne: 'rejected' },
      }).lean();
      if (dupEmail) {
        return next(
          new AppError(
            'An email sender with this address already exists for this organization.',
            409,
            'CONFLICT_EMAIL'
          )
        );
      }
    }

    const existing = await Sender.findOne({
      organizationId: req.organizationId,
      email: normalizedEmail,
      channels: channel,
    });

    if (existing) {
      if (existing.reviewStatus === 'rejected') {
        existing.name = normalizedName;
        existing.domain = domain;
        existing.isVerified = false;
        existing.reviewStatus = 'pending';
        existing.reviewSubmittedAt = new Date();
        existing.rejectionReason = undefined;
        existing.rejectedAt = undefined;

        if (channel === 'sms') {
          if (['not_required', 'refunded'].includes(existing.paymentStatus)) {
            existing.applicationFee = pricing.smsSender.amount;
            existing.feeCurrency = pricing.smsSender.currency;
            existing.paymentStatus = 'pending';
            existing.costAcknowledgedAt = new Date();
          }
          existing.senderId = normalizedSenderId;
        }

        await existing.save();
        await invalidateUsageCache(req.organizationId, 'senders');
        logger.info('Sender resubmitted for review: ' + existing.email);

        if (channel === 'sms' && existing.paymentStatus === 'pending') {
          const { invoice, instructions } = await senderFeeService.generateSenderFeeInvoice({
            sender: existing,
            user: req.user,
          });
          return res.status(200).json({
            success: true,
            sender: existing,
            invoice,
            paymentInstructions: instructions,
            message: 'Sender resubmitted. Pay the registration fee to enter review.',
          });
        }

        notifyAdminsOfSenderApplication({ sender: existing, req });
        return res.status(200).json({
          success: true,
          sender: existing,
          message: 'Sender resubmitted for review. We will notify you once it is approved.',
        });
      }

      return next(new AppError('Sender already exists', 409, 'CONFLICT_001'));
    }

    const doc = {
      organizationId: req.organizationId,
      userId: req.user._id,
      name: normalizedName,
      email: normalizedEmail,
      domain,
      channels: [channel],
      isVerified: false,
      reviewStatus: 'pending',
      reviewSubmittedAt: new Date(),
    };

    if (channel === 'sms') {
      doc.senderId = normalizedSenderId;
      doc.applicationFee = pricing.smsSender.amount;
      doc.feeCurrency = pricing.smsSender.currency;
      doc.paymentStatus = 'pending';
      doc.costAcknowledgedAt = new Date();
    }

    let sender;
    try {
      sender = await Sender.create(doc);
    } catch (createErr) {
      const translated = translateDuplicateKeyError(createErr);
      if (translated) return next(translated);
      throw createErr;
    }

    await invalidateUsageCache(req.organizationId, 'senders');
    logger.info('Sender submitted for review: ' + sender.email + ' channel=' + channel);

    if (channel === 'sms') {
      const { invoice, instructions } = await senderFeeService.generateSenderFeeInvoice({
        sender,
        user: req.user,
      });
      return res.status(201).json({
        success: true,
        sender,
        invoice,
        paymentInstructions: instructions,
        message: 'Sender application submitted. Pay the registration fee to enter review.',
      });
    }

    notifyAdminsOfSenderApplication({ sender, req });
    return res.status(201).json({
      success: true,
      sender,
      message: 'Sender submitted for review. We will notify you once it is approved.',
    });
  } catch (error) {
    const translated = translateDuplicateKeyError(error);
    if (translated) return next(translated);
    next(error);
  }
};

const setDefault = async (req, res, next) => {
  try {
    const sender = await Sender.findOne({
      _id: req.params.id,
      organizationId: req.organizationId,
    });
    if (!sender) return next(new AppError('Sender not found', 404, 'NOT_FOUND'));

    if (sender.reviewStatus !== 'approved' || !sender.isVerified) {
      return next(
        new AppError('Sender must be approved before it can be default', 400, 'VALIDATION_001')
      );
    }

    await Sender.updateMany(
      { organizationId: req.organizationId },
      { isDefault: false }
    );
    sender.isDefault = true;
    await sender.save();

    logger.info('Default sender set: ' + sender.email);
    res.status(200).json({ success: true, sender });
  } catch (error) {
    next(error);
  }
};

const deleteSender = async (req, res, next) => {
  try {
    const sender = await Sender.findOneAndDelete({
      _id: req.params.id,
      organizationId: req.organizationId,
    });
    if (!sender) return next(new AppError('Sender not found', 404, 'NOT_FOUND'));

    await invalidateUsageCache(req.organizationId, 'senders');
    logger.info('Sender deleted: ' + sender.email);

    res.status(200).json({ success: true, message: 'Sender deleted' });
  } catch (error) {
    next(error);
  }
};

module.exports = {
  getSenders,
  getPlatformSenders,
  getPricing,
  getSender,
  getSenderFeeInvoice,
  addSender,
  setDefault,
  deleteSender,
};