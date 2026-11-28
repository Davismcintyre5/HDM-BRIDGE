const Sender = require('../../models/client/Sender');
const PlatformSender = require('../../models/admin/Sender');
const User = require('../../models/client/User');
const Transaction = require('../../models/client/Transaction'); // ── NEW
const { AppError } = require('../../middleware/common/errorHandler');
const { invalidateUsageCache } = require('../../middleware/client/subscriptionCheck');
const logger = require('../../utils/logger');
const emailService = require('../../services/emailService');
const senderFeeService = require('../../services/senderFeeService'); // ── NEW

// ═════════════════════════════════════════════════════════════════════
// PLATFORM SENDERS (admin-owned; unchanged)
// ═════════════════════════════════════════════════════════════════════

const getSenders = async (req, res, next) => {
  try {
    const { verificationStatus } = req.query;
    const filter = {};
    if (verificationStatus) filter.verificationStatus = verificationStatus;

    const senders = await PlatformSender.find(filter)
      .sort({ isDefault: -1, createdAt: -1 })
      .lean();

    const grouped = { verified: [], pending: [], rejected: [] };
    senders.forEach((s) => {
      if (s.verificationStatus === 'verified') grouped.verified.push(s);
      else if (s.verificationStatus === 'rejected') grouped.rejected.push(s);
      else grouped.pending.push(s);
    });

    res.status(200).json({
      success: true,
      grouped,
      defaultSender: senders.find((s) => s.isDefault) || null,
    });
  } catch (error) { next(error); }
};

const createSender = async (req, res, next) => {
  try {
    const { name, email, description, verifiedInBrevo, channels } = req.body;
    if (!name || !email) {
      return next(new AppError('Name and email are required', 400, 'VALIDATION_001'));
    }

    const normalizedEmail = email.trim().toLowerCase();
    const existing = await PlatformSender.findOne({ email: normalizedEmail });
    if (existing) {
      return next(new AppError('Platform sender already exists', 409, 'CONFLICT_001'));
    }

    const chan = Array.isArray(channels) && channels.length > 0 ? channels : ['email'];

    const sender = await PlatformSender.create({
      name,
      email: normalizedEmail,
      description,
      domain: normalizedEmail.split('@').pop(),
      channels: chan,
      verificationStatus: verifiedInBrevo ? 'verified' : 'pending',
      isVerified: !!verifiedInBrevo,
      isActive: true,
      verifiedAt: verifiedInBrevo ? new Date() : undefined,
    });

    logger.info('Platform sender created: ' + sender.email);
    res.status(201).json({ success: true, sender });
  } catch (error) { next(error); }
};

const updateSender = async (req, res, next) => {
  try {
    const { name, email, description, isActive } = req.body;
    const sender = await PlatformSender.findById(req.params.id);
    if (!sender) return next(new AppError('Sender not found', 404, 'NOT_FOUND'));

    if (name !== undefined) sender.name = name;
    if (email !== undefined) {
      const normalizedEmail = email.trim().toLowerCase();
      if (normalizedEmail !== sender.email) {
        const dup = await PlatformSender.findOne({ email: normalizedEmail, _id: { $ne: sender._id } });
        if (dup) return next(new AppError('Platform sender already exists', 409, 'CONFLICT_001'));
        sender.email = normalizedEmail;
        sender.domain = normalizedEmail.split('@').pop();
      }
    }
    if (description !== undefined) sender.description = description;
    if (isActive !== undefined) sender.isActive = isActive;

    await sender.save();
    logger.info('Platform sender updated: ' + sender.email);
    res.status(200).json({ success: true, sender });
  } catch (error) { next(error); }
};

const approveSender = async (req, res, next) => {
  try {
    const sender = await PlatformSender.findById(req.params.id);
    if (!sender) return next(new AppError('Sender not found', 404, 'NOT_FOUND'));
    if (sender.verificationStatus === 'verified') {
      return next(new AppError('Sender is already verified', 400, 'VALIDATION_001'));
    }

    const hasSms = Array.isArray(sender.channels) && sender.channels.includes('sms');
    const { atRegistered } = req.body;

    if (hasSms && atRegistered !== true) {
      return next(new AppError(
        'This platform sender is for SMS. Confirm AT registration before approving.',
        400,
        'SMS_AT_REGISTRATION_REQUIRED'
      ));
    }

    sender.verificationStatus = 'verified';
    sender.isVerified = true;
    sender.atRegistered = hasSms ? new Date() : null;
    sender.verifiedAt = new Date();
    sender.rejectionReason = undefined;
    sender.rejectedAt = undefined;
    await sender.save();

    logger.info('Platform sender approved: ' + sender.email + ' channels=' + sender.channels.join(','));
    res.status(200).json({ success: true, sender });
  } catch (error) { next(error); }
};

const rejectSender = async (req, res, next) => {
  try {
    const { reason } = req.body;
    if (!reason || !String(reason).trim()) {
      return next(new AppError('Rejection reason is required', 400, 'VALIDATION_001'));
    }

    const sender = await PlatformSender.findById(req.params.id);
    if (!sender) return next(new AppError('Sender not found', 404, 'NOT_FOUND'));

    sender.verificationStatus = 'rejected';
    sender.isVerified = false;
    sender.rejectionReason = String(reason).trim();
    sender.rejectedAt = new Date();
    await sender.save();

    logger.info('Platform sender rejected: ' + sender.email);
    res.status(200).json({ success: true, sender });
  } catch (error) { next(error); }
};

const setDefaultSender = async (req, res, next) => {
  try {
    const sender = await PlatformSender.findById(req.params.id);
    if (!sender) return next(new AppError('Sender not found', 404, 'NOT_FOUND'));
    if (sender.verificationStatus !== 'verified' || !sender.isActive) {
      return next(new AppError('Sender must be verified and active to be default', 400, 'VALIDATION_001'));
    }

    await PlatformSender.updateMany({}, { isDefault: false });
    sender.isDefault = true;
    await sender.save();

    logger.info('Default platform sender set: ' + sender.email);
    res.status(200).json({ success: true, sender });
  } catch (error) { next(error); }
};

const deleteSender = async (req, res, next) => {
  try {
    const sender = await PlatformSender.findByIdAndDelete(req.params.id);
    if (!sender) return next(new AppError('Sender not found', 404, 'NOT_FOUND'));

    logger.info('Platform sender deleted: ' + sender.email);
    res.status(200).json({ success: true, message: 'Sender deleted' });
  } catch (error) { next(error); }
};

// ═════════════════════════════════════════════════════════════════════
// CLIENT SENDERS — review queue
// ═════════════════════════════════════════════════════════════════════

// ── CHANGED: exclude unpaid SMS applications from the queue ─────────
const listClientSendersForReview = async (req, res, next) => {
  try {
    const senders = await Sender.find({
      $or: [
        { reviewStatus: 'pending', channels: 'email' },
        {
          reviewStatus: 'pending',
          channels: 'sms',
          paymentStatus: { $in: ['paid', 'waived'] },
        },
        { reviewStatus: 'rejected' },
      ],
    })
      .populate('organizationId', 'name')
      .populate('userId', 'name email firstName lastName')
      .sort({ reviewSubmittedAt: -1, createdAt: -1 })
      .lean();

    const grouped = { pending: [], rejected: [] };
    senders.forEach((s) => {
      if (s.reviewStatus === 'rejected') grouped.rejected.push(s);
      else grouped.pending.push(s);
    });

    res.status(200).json({ success: true, grouped });
  } catch (error) { next(error); }
};

const resolveRecipient = async (sender) => {
  if (sender.userId && typeof sender.userId === 'object' && sender.userId.email) {
    return {
      email: sender.userId.email,
      firstName: sender.userId.firstName || sender.userId.name || null,
    };
  }

  if (sender.userId) {
    const user = await User.findById(sender.userId)
      .select('email firstName name')
      .lean();
    if (user?.email) {
      return { email: user.email, firstName: user.firstName || user.name || null };
    }
  }

  return { email: sender.email, firstName: null };
};

const notifyClientOfSenderReview = async ({ templateKey, sender, data = {} }) => {
  try {
    const recipient = await resolveRecipient(sender);
    if (!recipient.email) {
      logger.warn('No recipient for ' + templateKey + ': ' + sender.email);
      return;
    }

    await emailService.send(
      recipient.email,
      templateKey,
      {
        firstName: recipient.firstName,
        senderName: sender.name,
        senderEmail: sender.email,
        senderId: sender.senderId,
        sendersUrl: (process.env.CLIENT_URL || 'http://localhost:3000') + '/senders',
        ...data,
      },
      {
        organizationId: sender.organizationId,
        userId: sender.userId?._id || sender.userId || null,
        source: 'system',
        tags: ['senders', templateKey],
      }
    );
  } catch (err) {
    logger.error('Failed to send ' + templateKey + ': ' + err.message);
  }
};

// ── CHANGED: gate SMS approval on paymentStatus ─────────────────────
const approveClientSender = async (req, res, next) => {
  try {
    const sender = await Sender.findOne({
      _id: req.params.id,
      reviewStatus: 'pending',
    });
    if (!sender) return next(new AppError('Pending sender not found', 404, 'NOT_FOUND'));

    const hasSms = Array.isArray(sender.channels) && sender.channels.includes('sms');
    const { atRegistered } = req.body;

    // ── NEW: SMS fee must be settled before approval ──
    if (hasSms && !['paid', 'waived'].includes(sender.paymentStatus)) {
      return next(new AppError(
        'SMS sender fee has not been paid. Confirm payment before approving.',
        400,
        'SMS_FEE_UNPAID'
      ));
    }

    if (hasSms && atRegistered !== true) {
      return next(new AppError(
        'This sender is for SMS. Confirm it is registered in Africa\'s Talking before approving.',
        400,
        'SMS_AT_REGISTRATION_REQUIRED'
      ));
    }

    sender.reviewStatus = 'approved';
    sender.isVerified = true;
    sender.atRegistered = hasSms ? new Date() : null;
    sender.reviewedAt = new Date();
    sender.reviewedBy = req.admin?._id || null;
    sender.rejectionReason = undefined;
    sender.rejectedAt = undefined;
    await sender.save();

    await invalidateUsageCache(sender.organizationId, 'senders');
    logger.info('Client sender approved: ' + sender.email + ' channels=' + sender.channels.join(','));

    const templateKey = hasSms ? 'smsSenderApproved' : 'senderApproved';
    notifyClientOfSenderReview({ templateKey, sender });

    res.status(200).json({
      success: true,
      sender,
      message: 'Sender approved and enabled for the customer.',
    });
  } catch (error) { next(error); }
};

// ── CHANGED: refund fee on rejection if paid ────────────────────────
const rejectClientSender = async (req, res, next) => {
  try {
    const { reason } = req.body;
    if (!reason || !String(reason).trim()) {
      return next(new AppError('Rejection reason is required', 400, 'VALIDATION_001'));
    }

    const sender = await Sender.findOne({
      _id: req.params.id,
      reviewStatus: 'pending',
    });
    if (!sender) return next(new AppError('Pending sender not found', 404, 'NOT_FOUND'));

    const trimmedReason = String(reason).trim();
    const hasSms = Array.isArray(sender.channels) && sender.channels.includes('sms');

    sender.reviewStatus = 'rejected';
    sender.isVerified = false;
    sender.rejectionReason = trimmedReason;
    sender.rejectedAt = new Date();
    sender.reviewedBy = req.admin?._id || null;
    await sender.save();

    // ── NEW: refund the SMS fee if it was paid ──
    let refundInfo = null;
    if (hasSms && sender.paymentStatus === 'paid') {
      const refundResult = await senderFeeService.refundSenderFee(sender, {
        reason: trimmedReason,
      });
      if (refundResult.success) {
        refundInfo = refundResult;
        logger.info('Sender fee refunded on rejection: sender=' + sender._id);
      } else {
        logger.warn(
          'Sender fee refund failed on rejection: sender=' +
            sender._id +
            ' reason=' +
            refundResult.reason
        );
      }
    }

    await invalidateUsageCache(sender.organizationId, 'senders');
    logger.info('Client sender rejected: ' + sender.email + ' — ' + trimmedReason);

    const templateKey = hasSms ? 'smsSenderRejected' : 'senderRejected';
    notifyClientOfSenderReview({
      templateKey,
      sender,
      data: {
        reason: trimmedReason,
        feeRefunded: !!refundInfo,
        applicationFee: sender.applicationFee,
        feeCurrency: sender.feeCurrency,
      },
    });

    res.status(200).json({
      success: true,
      sender,
      refunded: !!refundInfo,
      message: refundInfo
        ? 'Sender rejected and registration fee refunded. The customer has been notified.'
        : 'Sender rejected. The customer has been notified.',
    });
  } catch (error) { next(error); }
};

// ═════════════════════════════════════════════════════════════════════
// NEW: admin fee settlement (out-of-band payment / waiver)
// ═════════════════════════════════════════════════════════════════════

const markSenderFeePaid = async (req, res, next) => {
  try {
    const { reference, method = 'manual' } = req.body || {};
    if (!reference || !String(reference).trim()) {
      return next(new AppError('Payment reference is required', 400, 'VALIDATION_001'));
    }

    const sender = await Sender.findById(req.params.id);
    if (!sender) return next(new AppError('Sender not found', 404, 'NOT_FOUND'));
    if (!Array.isArray(sender.channels) || !sender.channels.includes('sms')) {
      return next(new AppError('Sender is not an SMS sender', 400, 'VALIDATION_001'));
    }
    if (['paid', 'waived'].includes(sender.paymentStatus)) {
      return next(new AppError('Sender fee is already settled', 400, 'VALIDATION_001'));
    }

    const transaction = await Transaction.create({
      organizationId: sender.organizationId,
      userId: sender.userId,
      type: 'sms_sender_fee',
      status: 'pending',
      amount: sender.applicationFee,
      currency: sender.feeCurrency || 'KES',
      paymentMethod: method,
      paymentProvider: {
        name: method,
        transactionId: String(reference).trim(),
        receiptNumber: String(reference).trim(),
      },
      description: 'SMS sender registration fee (admin mark paid)',
      metadata: {
        type: 'sms_sender_fee',
        senderId: String(sender._id),
      },
    });

    const result = await senderFeeService.completeSenderFeePayment(
      transaction,
      { reference: String(reference).trim() },
      method
    );

    if (!result.success) {
      logger.error(
        'markSenderFeePaid settlement failed: sender=' +
          sender._id +
          ' reason=' +
          result.reason
      );
      return next(
        new AppError(
          'Payment recorded but settlement failed: ' + result.reason,
          500,
          'SETTLEMENT_FAILED'
        )
      );
    }

    logger.info('Admin marked sender fee paid: sender=' + sender._id + ' ref=' + reference);
    res.status(200).json({
      success: true,
      sender: result.sender,
      message: 'Sender fee marked paid and advanced to review.',
    });
  } catch (error) { next(error); }
};

const waiveSenderFee = async (req, res, next) => {
  try {
    const { reason } = req.body || {};
    const sender = await Sender.findById(req.params.id);
    if (!sender) return next(new AppError('Sender not found', 404, 'NOT_FOUND'));
    if (!Array.isArray(sender.channels) || !sender.channels.includes('sms')) {
      return next(new AppError('Sender is not an SMS sender', 400, 'VALIDATION_001'));
    }
    if (['paid', 'waived'].includes(sender.paymentStatus)) {
      return next(new AppError('Sender fee is already settled', 400, 'VALIDATION_001'));
    }

    sender.paymentStatus = 'waived';
    if (!['approved', 'rejected'].includes(sender.reviewStatus)) {
      sender.reviewStatus = 'pending';
      sender.reviewSubmittedAt = new Date();
    }
    await sender.save();

    logger.info(
      'Sender fee waived: sender=' + sender._id + ' reason=' + (reason || '—')
    );
    res.status(200).json({
      success: true,
      sender,
      message: 'Sender fee waived and advanced to review.',
    });
  } catch (error) { next(error); }
};

module.exports = {
  // Platform senders
  getSenders,
  createSender,
  updateSender,
  approveSender,
  rejectSender,
  setDefaultSender,
  deleteSender,

  // Client senders — review
  listClientSendersForReview,
  approveClientSender,
  rejectClientSender,

  // Client senders — fee settlement (NEW)
  markSenderFeePaid,
  waiveSenderFee,
};